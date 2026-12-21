//! 프런트엔드에서 `invoke`로 호출하는 Tauri 명령.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use anyhow::Context;
use russh::keys::PublicKey;
use serde::Serialize;
use tauri::{AppHandle, Emitter, State};
use tauri::ipc::{Channel, InvokeResponseBody};

use crate::keys::manage::{self, ImportResult, KeyInfo};
use crate::keys::{self, KeyType};

use crate::sftp::text::{self, SaveOptions, SaveResult, TextFile};
use crate::sftp::transfer::{Resolution, TransferInfo, TransferManager};
use crate::sftp::{Listing, local, remote};
use crate::ssh::known_hosts::{self, KnownHost};
use crate::ssh::{
    self, ConnectParams, Prompter, ScriptOutput, SessionEvent, SshManager, Target, TunnelInfo,
    TunnelSpec,
};
use crate::session_log::{LogOptions, LogState, LogUsage, SessionLogs};
use crate::putty;
use crate::ssh_config;
use crate::storage::{CommandStat, Credential, ExcludeRules, SavedSession, Store, VaultStatus};

type CmdResult<T> = Result<T, String>;

fn to_message(e: anyhow::Error) -> String {
    format!("{e:#}")
}

/// 서버에 접속하는 명령의 오류. 호스트 키 확인이 필요하면 프런트엔드가 사용자에게 물어볼 수 있게 따로 보낸다.
#[derive(Serialize)]
#[serde(untagged)]
pub enum ConnectError {
    HostKey {
        #[serde(rename = "hostKey")]
        host_key: Box<ssh::HostKeyIssue>,
    },
    /// 서버까지 가지 못했다 (연결 거부, 시간 초과 등). 잠시 뒤 다시 시도할 수 있다.
    Unreachable { unreachable: String },
    Message(String),
}

impl From<anyhow::Error> for ConnectError {
    fn from(e: anyhow::Error) -> Self {
        match e.downcast_ref::<ssh::HostKeyIssue>() {
            Some(issue) => Self::HostKey {
                host_key: Box::new(issue.clone()),
            },
            None if e.downcast_ref::<ssh::Unreachable>().is_some() => Self::Unreachable {
                unreachable: to_message(e),
            },
            None => Self::Message(to_message(e)),
        }
    }
}

type ConnectResult<T> = Result<T, ConnectError>;

/// 서버가 인증 중에 묻는 질문을 메인 창에 알리는 이벤트 (`ssh::AuthPrompt`).
const AUTH_PROMPT_EVENT: &str = "ssh-auth-prompt";

/// 질문을 이벤트로 알리고 `ssh_auth_answer`로 온 답을 기다린다.
fn prompter(ssh: &SshManager, app: AppHandle) -> Prompter {
    ssh.prompts()
        .prompter(move |prompt| Ok(app.emit(AUTH_PROMPT_EVENT, prompt)?))
}

/// 서버가 묻는 질문에 답한다. `answers`가 없으면 취소해서 접속을 그만둔다.
#[tauri::command]
pub fn ssh_auth_answer(ssh: State<'_, SshManager>, id: String, answers: Option<Vec<String>>) {
    ssh.prompts().answer(&id, answers);
}

/// SSH 에이전트에 들어 있는 키 목록. `agent`가 비어 있으면 자동으로 찾는다.
#[tauri::command]
pub async fn agent_keys(agent: Option<String>) -> CmdResult<ssh::agent::AgentKeys> {
    ssh::agent::list_keys(&ssh::agent::AgentSource::parse(agent.as_deref()))
        .await
        .map_err(to_message)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn ssh_connect(
    app: AppHandle,
    ssh: State<'_, SshManager>,
    logs: State<'_, SessionLogs>,
    target: Target,
    jumps: Option<Vec<Target>>,
    tunnels: Option<Vec<TunnelSpec>>,
    cols: u32,
    rows: u32,
    // `false`면 서버가 묻는 질문(인증 코드 등)을 사용자에게 묻지 않고 접속을 그만둔다 (자동 재접속).
    interactive: Option<bool>,
    // 이 연결을 보여 주는 창 (세션 로그를 창마다 둔다). 다시 연결해도 같은 값이다.
    log_key: Option<String>,
    on_data: Channel<InvokeResponseBody>,
    on_event: Channel<SessionEvent>,
) -> ConnectResult<String> {
    let params = ConnectParams {
        target,
        jumps: jumps.unwrap_or_default(),
        tunnels: tunnels.unwrap_or_default(),
        cols,
        rows,
        prompter: interactive.unwrap_or(true).then(|| prompter(&ssh, app)),
        log: log_key.map(|key| logs.pane(&key)),
    };
    Ok(ssh.connect(params, on_data, on_event).await?)
}

/// 이 창의 셸 출력을 파일로 기록하기 시작한다. 이미 기록 중이면 그 파일을 그대로 쓴다.
#[tauri::command]
pub fn session_log_start(logs: State<'_, SessionLogs>, key: String, options: LogOptions) -> CmdResult<LogState> {
    logs.start(&key, &options).map_err(to_message)
}

#[tauri::command]
pub fn session_log_stop(logs: State<'_, SessionLogs>, key: String) {
    logs.stop(&key);
}

/// 창을 닫았다: 기록을 멈추고 잊는다.
#[tauri::command]
pub fn session_log_forget(logs: State<'_, SessionLogs>, key: String) {
    logs.forget(&key);
}

/// 지금 기록 중인 창들.
#[tauri::command]
pub fn session_log_active(logs: State<'_, SessionLogs>) -> Vec<LogState> {
    logs.active()
}

#[tauri::command]
pub fn session_log_default_dir(logs: State<'_, SessionLogs>) -> String {
    logs.default_dir().display().to_string()
}

#[tauri::command]
pub async fn session_log_usage(logs: State<'_, SessionLogs>, dir: Option<String>) -> CmdResult<LogUsage> {
    logs.usage(dir.as_deref()).map_err(to_message)
}

/// `days`일보다 오래된 로그 파일을 지운다. 지운 파일 수.
#[tauri::command]
pub async fn session_log_cleanup(logs: State<'_, SessionLogs>, dir: Option<String>, days: u32) -> CmdResult<u32> {
    logs.cleanup(dir.as_deref(), days).map_err(to_message)
}

/// 로그 파일을 탐색기에서 보여 준다. 아직 출력이 없어 파일이 없으면 그 폴더를 연다.
#[tauri::command]
pub fn session_log_reveal(path: String) -> CmdResult<()> {
    let file = Path::new(&path);
    match file.parent() {
        Some(dir) if !file.exists() => local::open_dir(dir),
        _ => local::reveal(&path),
    }
    .map_err(to_message)
}

/// 로그 폴더를 탐색기로 연다. 없으면 만든다.
#[tauri::command]
pub fn session_log_open_dir(logs: State<'_, SessionLogs>, dir: Option<String>) -> CmdResult<()> {
    let dir = logs.dir(dir.as_deref());
    std::fs::create_dir_all(&dir)
        .with_context(|| tr!("로그 폴더를 만들 수 없습니다: {{path}}", path = dir.display()))
        .and_then(|()| local::open_dir(&dir))
        .map_err(to_message)
}

#[tauri::command]
pub fn ssh_write(ssh: State<'_, SshManager>, id: String, data: String) -> CmdResult<()> {
    ssh.write(&id, data.into_bytes()).map_err(to_message)
}

#[tauri::command]
pub fn ssh_resize(ssh: State<'_, SshManager>, id: String, cols: u32, rows: u32) -> CmdResult<()> {
    ssh.resize(&id, cols, rows).map_err(to_message)
}

/// 세션 출력을 이 채널(보통 다른 창)로 돌린다. 바뀐 뒤에 돌아온다.
#[tauri::command]
pub async fn ssh_redirect(
    ssh: State<'_, SshManager>,
    id: String,
    on_data: Channel<InvokeResponseBody>,
) -> CmdResult<()> {
    ssh.redirect(&id, on_data).await.map_err(to_message)
}

#[tauri::command]
pub fn ssh_disconnect(ssh: State<'_, SshManager>, id: String) -> CmdResult<()> {
    ssh.disconnect(&id).map_err(to_message)
}

#[tauri::command]
pub async fn tunnels_list(ssh: State<'_, SshManager>, id: String) -> CmdResult<Vec<TunnelInfo>> {
    ssh.tunnels_list(&id).await.map_err(to_message)
}

#[tauri::command]
pub async fn tunnel_open(
    ssh: State<'_, SshManager>,
    id: String,
    spec: TunnelSpec,
) -> CmdResult<TunnelInfo> {
    ssh.tunnel_open(&id, spec).await.map_err(to_message)
}

#[tauri::command]
pub async fn tunnel_retry(
    ssh: State<'_, SshManager>,
    id: String,
    tunnel_id: String,
) -> CmdResult<TunnelInfo> {
    ssh.tunnel_retry(&id, &tunnel_id).await.map_err(to_message)
}

#[tauri::command]
pub async fn tunnel_close(
    ssh: State<'_, SshManager>,
    id: String,
    tunnel_id: String,
) -> CmdResult<()> {
    ssh.tunnel_close(&id, &tunnel_id).await.map_err(to_message)
}

/// 키 파일을 읽을 수 있는지 (`ok`, `missing`, `denied`).
#[tauri::command]
pub fn key_file_access(path: String) -> keys::access::KeyAccess {
    keys::access::check(Path::new(&path))
}

/// 읽을 권한이 없는 키 파일에 이 PC 사용자의 읽기 권한을 준다.
#[tauri::command]
pub fn key_file_grant_read(path: String) -> CmdResult<()> {
    keys::access::grant_read(Path::new(&path)).map_err(to_message)
}

#[tauri::command]
pub fn key_needs_passphrase(key_path: String) -> CmdResult<bool> {
    ssh::key_needs_passphrase(&key_path).map_err(to_message)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SshConfigListing {
    path: String,
    /// 파일이 없으면 `false` (오류가 아니다).
    exists: bool,
    hosts: Vec<SshConfigHost>,
    warnings: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SshConfigHost {
    #[serde(flatten)]
    settings: ssh_config::HostSettings,
    /// 같은 이름의 세션이 이미 있다 (가져오면 건너뛴다).
    exists: bool,
    /// 키 파일이 없다 (옮겼거나 지웠다). 가져오면 비밀번호 인증으로 만든다.
    key_missing: bool,
    /// 키 파일은 있지만 읽을 권한이 없다.
    key_denied: bool,
}

impl SshConfigHost {
    fn new(settings: ssh_config::HostSettings, sessions: &[crate::storage::SavedSession]) -> Self {
        let key_missing = settings.identity_file.as_deref().is_some_and(|path| {
            // 공개키(.pub)만 있으면 에이전트 로그인이라 빠진 것이 아니다.
            !PathBuf::from(path).is_file() && !PathBuf::from(format!("{path}.pub")).is_file()
        });
        let key_denied = settings
            .identity_file
            .as_deref()
            .is_some_and(|path| keys::access::check(Path::new(path)) == keys::access::KeyAccess::Denied);
        SshConfigHost {
            exists: sessions.iter().any(|s| s.name == settings.alias),
            key_missing,
            key_denied,
            settings,
        }
    }
}

fn ssh_config_path(path: Option<String>) -> anyhow::Result<PathBuf> {
    match path.filter(|p| !p.trim().is_empty()) {
        Some(p) => Ok(p.into()),
        None => ssh_config::Config::default_path().context(tr!("홈 폴더를 찾을 수 없습니다")),
    }
}

/// OpenSSH 설정 파일의 호스트 목록. `path`가 없으면 `~/.ssh/config`.
#[tauri::command]
pub fn ssh_config_read(store: State<'_, Store>, path: Option<String>) -> CmdResult<SshConfigListing> {
    let read = || {
        let path = ssh_config_path(path)?;
        let display = path.to_string_lossy().into_owned();
        if !path.is_file() {
            return anyhow::Ok(SshConfigListing { path: display, exists: false, hosts: Vec::new(), warnings: Vec::new() });
        }
        let config = ssh_config::Config::load(&path)?;
        let sessions = store.list_sessions()?;
        let hosts = config
            .aliases()
            .iter()
            .map(|alias| SshConfigHost::new(config.settings(alias), &sessions))
            .collect();
        Ok(SshConfigListing { path: display, exists: true, hosts, warnings: config.warnings })
    };
    read().map_err(to_message)
}

/// PuTTY(KiTTY 포함)에 저장된 세션 목록.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PuttyListing {
    /// PuTTY·KiTTY의 세션 목록이 레지스트리에 없으면 `false`.
    found: bool,
    hosts: Vec<SshConfigHost>,
    /// SSH가 아니거나 주소가 없어 가져올 수 없는 세션.
    skipped: Vec<putty::Skipped>,
}

#[tauri::command]
pub fn putty_read(store: State<'_, Store>) -> CmdResult<PuttyListing> {
    let read = || {
        let Some(found) = putty::load()? else {
            return anyhow::Ok(PuttyListing { found: false, hosts: Vec::new(), skipped: Vec::new() });
        };
        let sessions = store.list_sessions()?;
        let hosts = found
            .hosts
            .iter()
            .map(|settings| SshConfigHost::new(settings.clone(), &sessions))
            .collect();
        Ok(PuttyListing { found: true, hosts, skipped: found.skipped })
    };
    read().map_err(to_message)
}

/// PuTTY 세션을 골라 세션으로 가져온다. 목록은 다시 읽는다.
#[tauri::command]
pub fn putty_import(
    store: State<'_, Store>,
    names: Vec<String>,
    group: Option<String>,
    keys: Option<HashMap<String, String>>,
) -> CmdResult<ssh_config::ImportReport> {
    let run = || {
        let sessions = putty::load()?.unwrap_or_default();
        let keys = keys.unwrap_or_default();
        ssh_config::import(&store, &ssh_config::WithKeys { source: &sessions, keys: &keys }, &names, group)
    };
    run().map_err(to_message)
}

/// 설정 파일의 호스트를 세션으로 가져온다.
#[tauri::command]
pub fn ssh_config_import(
    store: State<'_, Store>,
    path: Option<String>,
    aliases: Vec<String>,
    group: Option<String>,
    keys: Option<HashMap<String, String>>,
) -> CmdResult<ssh_config::ImportReport> {
    let run = || {
        let config = ssh_config::Config::load(&ssh_config_path(path)?)?;
        let keys = keys.unwrap_or_default();
        ssh_config::import(&store, &ssh_config::WithKeys { source: &config, keys: &keys }, &aliases, group)
    };
    run().map_err(to_message)
}

#[tauri::command]
pub fn sessions_list(store: State<'_, Store>) -> CmdResult<Vec<SavedSession>> {
    store.list_sessions().map_err(to_message)
}

#[tauri::command]
pub fn session_save(store: State<'_, Store>, session: SavedSession) -> CmdResult<SavedSession> {
    store.save_session(session).map_err(to_message)
}

#[tauri::command]
pub fn session_delete(store: State<'_, Store>, id: String) -> CmdResult<()> {
    store.delete_session(&id).map_err(to_message)
}

#[tauri::command]
pub fn session_set_favorite(store: State<'_, Store>, id: String, favorite: bool) -> CmdResult<()> {
    store.set_session_favorite(&id, favorite).map_err(to_message)
}

#[tauri::command]
pub fn session_groups_list(store: State<'_, Store>) -> CmdResult<Vec<String>> {
    store.list_groups().map_err(to_message)
}

#[tauri::command]
pub fn session_group_create(store: State<'_, Store>, name: String) -> CmdResult<String> {
    store.create_group(&name).map_err(to_message)
}

#[tauri::command]
pub fn session_group_rename(store: State<'_, Store>, old: String, new: String) -> CmdResult<String> {
    store.rename_group(&old, &new).map_err(to_message)
}

#[tauri::command]
pub fn session_group_delete(store: State<'_, Store>, name: String) -> CmdResult<()> {
    store.delete_group(&name).map_err(to_message)
}

#[tauri::command]
pub fn sessions_move(store: State<'_, Store>, ids: Vec<String>, group: Option<String>) -> CmdResult<()> {
    store.move_sessions(&ids, group.as_deref()).map_err(to_message)
}

#[tauri::command]
pub fn session_touch(store: State<'_, Store>, id: String) -> CmdResult<()> {
    store.touch_session(&id).map_err(to_message)
}

#[tauri::command]
pub fn vault_status(store: State<'_, Store>) -> CmdResult<VaultStatus> {
    store.vault_status().map_err(to_message)
}

// 키 유도(Argon2id)는 수백 ms 걸리므로 메인 스레드가 아닌 곳에서 실행한다.
#[tauri::command(async)]
pub fn vault_setup(store: State<'_, Store>, password: String, remember: bool) -> CmdResult<()> {
    store.vault_setup(&password, remember).map_err(to_message)
}

#[tauri::command(async)]
pub fn vault_unlock(store: State<'_, Store>, password: String, remember: bool) -> CmdResult<()> {
    store.vault_unlock(&password, remember).map_err(to_message)
}

#[tauri::command]
pub fn vault_set_remember(store: State<'_, Store>, remember: bool) -> CmdResult<()> {
    store.vault_set_remember(remember).map_err(to_message)
}

#[tauri::command]
pub fn vault_lock(store: State<'_, Store>) {
    store.vault_lock();
}

#[tauri::command(async)]
pub fn vault_change_password(
    store: State<'_, Store>,
    current: String,
    new: String,
) -> CmdResult<()> {
    store
        .vault_change_password(&current, &new)
        .map_err(to_message)
}

#[tauri::command]
pub fn vault_reset(store: State<'_, Store>) -> CmdResult<()> {
    store.vault_reset().map_err(to_message)
}

#[tauri::command]
pub fn session_secret_get(store: State<'_, Store>, id: String) -> CmdResult<Option<String>> {
    store.session_secret(&id).map_err(to_message)
}

#[tauri::command]
pub fn session_secret_set(
    store: State<'_, Store>,
    id: String,
    secret: Option<String>,
) -> CmdResult<()> {
    store
        .set_session_secret(&id, secret.as_deref())
        .map_err(to_message)
}

#[tauri::command]
pub fn credentials_list(store: State<'_, Store>) -> CmdResult<Vec<Credential>> {
    store.list_credentials().map_err(to_message)
}

#[tauri::command]
pub fn credential_save(store: State<'_, Store>, credential: Credential) -> CmdResult<Credential> {
    store.save_credential(credential).map_err(to_message)
}

#[tauri::command]
pub fn credential_delete(store: State<'_, Store>, id: String) -> CmdResult<()> {
    store.delete_credential(&id).map_err(to_message)
}

#[tauri::command]
pub fn credential_set_sessions(
    store: State<'_, Store>,
    id: String,
    session_ids: Vec<String>,
) -> CmdResult<Credential> {
    store
        .set_credential_sessions(&id, &session_ids)
        .map_err(to_message)
}

#[tauri::command]
pub fn credential_from_session(
    store: State<'_, Store>,
    session_id: String,
    name: String,
) -> CmdResult<String> {
    store
        .credential_from_session(&session_id, &name)
        .map_err(to_message)
}

#[tauri::command]
pub fn credential_secret_get(store: State<'_, Store>, id: String) -> CmdResult<Option<String>> {
    store.credential_secret(&id).map_err(to_message)
}

#[tauri::command]
pub fn credential_secret_set(
    store: State<'_, Store>,
    id: String,
    secret: Option<String>,
) -> CmdResult<()> {
    store
        .set_credential_secret(&id, secret.as_deref())
        .map_err(to_message)
}

/// 계정에 저장된 비밀번호·패스프레이즈를 보여 준다. 마스터 비밀번호를 다시 확인한다.
#[tauri::command(async)]
pub fn credential_reveal_secret(
    store: State<'_, Store>,
    credential_id: String,
    password: String,
) -> CmdResult<Option<String>> {
    store
        .reveal_credential_secret(&credential_id, &password)
        .map_err(to_message)
}

/// 앱이 만든 키를 저장하는 폴더.
pub struct KeysDir(pub PathBuf);

#[tauri::command]
pub fn keys_list(store: State<'_, Store>) -> CmdResult<Vec<KeyInfo>> {
    manage::list(&store).map_err(to_message)
}

// RSA 키 생성과 패스프레이즈 암호화(bcrypt-pbkdf)는 오래 걸리므로 메인 스레드가 아닌 곳에서 실행한다.
#[tauri::command(async)]
pub fn key_create(
    store: State<'_, Store>,
    dir: State<'_, KeysDir>,
    name: String,
    key_type: KeyType,
    comment: String,
    passphrase: Option<String>,
) -> CmdResult<KeyInfo> {
    manage::create(
        &store,
        &dir.0,
        &name,
        key_type,
        &comment,
        passphrase.as_deref(),
    )
    .map_err(to_message)
}

#[tauri::command(async)]
pub fn key_import(
    store: State<'_, Store>,
    dir: State<'_, KeysDir>,
    path: String,
    name: String,
    passphrase: Option<String>,
) -> CmdResult<ImportResult> {
    manage::import(
        &store,
        &dir.0,
        Path::new(&path),
        &name,
        passphrase.as_deref(),
    )
    .map_err(to_message)
}

#[tauri::command]
pub fn key_rename(store: State<'_, Store>, id: String, name: String) -> CmdResult<()> {
    store.rename_key(&id, &name).map_err(to_message)
}

#[tauri::command]
pub fn key_remove(store: State<'_, Store>, id: String, delete_files: bool) -> CmdResult<()> {
    manage::remove(&store, &id, delete_files).map_err(to_message)
}

#[tauri::command(async)]
pub fn key_change_passphrase(
    store: State<'_, Store>,
    id: String,
    current: Option<String>,
    new: Option<String>,
) -> CmdResult<KeyInfo> {
    manage::change_passphrase(&store, &id, current.as_deref(), new.as_deref()).map_err(to_message)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeployResult {
    /// 서버에 이미 같은 키가 있었다.
    already_present: bool,
}

/// 원격 스크립트 출력에서 결과 표시를 찾는다. 둘 다 없으면 서버 오류로 본다.
fn script_outcome(output: &ScriptOutput, yes: &str, no: &str, what: &str) -> anyhow::Result<bool> {
    if output.stdout.contains(yes) {
        return Ok(true);
    }
    if output.stdout.contains(no) {
        return Ok(false);
    }
    let no_output = tr!("출력 없음");
    let detail = [output.stderr.trim(), output.stdout.trim()]
        .into_iter()
        .find(|s| !s.is_empty())
        .unwrap_or(&no_output);
    anyhow::bail!(tr!("서버에서 {{what}} 못했습니다 (종료 코드 {{code}}): {{detail}}", what = what, code = output.exit_status.map_or(tr!("없음"), |c| c.to_string()), detail = detail))
}

/// 배포할 공개키: 등록한 키(`key_id`)면 저장해 둔 공개키, 아니면 넘겨받은 한 줄 (에이전트에 있는 키).
fn deploy_public_key(store: &Store, key_id: Option<&str>, public_key: Option<&str>) -> anyhow::Result<PublicKey> {
    match (key_id, public_key) {
        (Some(id), _) => {
            let record = store.get_key(id)?;
            PublicKey::from_openssh(&record.public_key).context(tr!("저장된 공개키가 올바르지 않습니다"))
        }
        (None, Some(line)) => PublicKey::from_openssh(line.trim()).context(tr!("공개키가 올바르지 않습니다")),
        (None, None) => anyhow::bail!(tr!("배포할 키를 고르세요")),
    }
}

/// 공개키를 서버의 `~/.ssh/authorized_keys`에 추가한다. 등록한 키(`key_id`)나 에이전트에 있는 키의 공개키(`public_key`)를 넘긴다.
/// 등록한 키이고 `session_id`가 있으면 배포 기록을 남긴다.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn key_deploy(
    app: AppHandle,
    ssh: State<'_, SshManager>,
    store: State<'_, Store>,
    key_id: Option<String>,
    public_key: Option<String>,
    target: Target,
    jumps: Option<Vec<Target>>,
    session_id: Option<String>,
) -> ConnectResult<DeployResult> {
    let deploy = async {
        let public = deploy_public_key(&store, key_id.as_deref(), public_key.as_deref())?;
        let prompter = prompter(&ssh, app);
        let script = keys::deploy_script(&public)?;
        let output = ssh
            .run_script(&target, jumps.as_deref().unwrap_or_default(), &script, Some(&prompter))
            .await?;
        let already_present = script_outcome(
            &output,
            keys::DEPLOY_ALREADY,
            keys::DEPLOY_ADDED,
            &tr!("공개키를 추가하지"),
        )?;
        // 배포 기록은 등록한 키만 남긴다. 에이전트의 키는 저장해 두지 않는다.
        if let (Some(key_id), Some(session_id)) = (&key_id, &session_id) {
            store.record_deployment(key_id, session_id)?;
        }
        anyhow::Ok(DeployResult { already_present })
    };
    Ok(deploy.await?)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UndeployResult {
    /// 서버에 키가 있어서 지웠다. `false`면 원래 없었다.
    was_present: bool,
}

/// 서버의 `~/.ssh/authorized_keys`에서 이 공개키 줄을 지운다. `session_id`가 있으면 배포 기록도 지운다.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn key_undeploy(
    app: AppHandle,
    ssh: State<'_, SshManager>,
    store: State<'_, Store>,
    key_id: Option<String>,
    public_key: Option<String>,
    target: Target,
    jumps: Option<Vec<Target>>,
    session_id: Option<String>,
) -> ConnectResult<UndeployResult> {
    let undeploy = async {
        let public = deploy_public_key(&store, key_id.as_deref(), public_key.as_deref())?;
        let prompter = prompter(&ssh, app);
        let script = keys::undeploy_script(&public)?;
        let output = ssh
            .run_script(&target, jumps.as_deref().unwrap_or_default(), &script, Some(&prompter))
            .await?;
        let was_present = script_outcome(
            &output,
            keys::UNDEPLOY_REMOVED,
            keys::UNDEPLOY_NOT_FOUND,
            &tr!("공개키를 지우지"),
        )?;
        if let (Some(key_id), Some(session_id)) = (&key_id, &session_id) {
            store.remove_deployment(key_id, session_id)?;
        }
        anyhow::Ok(UndeployResult { was_present })
    };
    Ok(undeploy.await?)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KnownHostsList {
    app: Vec<KnownHost>,
    /// 사용자 `~/.ssh/known_hosts`. 앱에서 고치지 않는다.
    user: Vec<KnownHost>,
    user_path: Option<String>,
}

#[tauri::command]
pub fn known_hosts_list(ssh: State<'_, SshManager>) -> CmdResult<KnownHostsList> {
    let files = ssh.known_hosts();
    let list = || -> anyhow::Result<KnownHostsList> {
        let user = match &files.user {
            // 사용자 파일을 못 읽어도 앱 목록은 보여 준다.
            Some(path) => known_hosts::list(path).unwrap_or_default(),
            None => Vec::new(),
        };
        Ok(KnownHostsList {
            app: known_hosts::list(&files.app)?,
            user,
            user_path: files.user.as_ref().map(|p| p.display().to_string()),
        })
    };
    list().map_err(to_message)
}

/// 사용자가 확인한 호스트 키를 앱 known_hosts에 기록한다. 같은 종류의 기존 기록은 바꾼다.
#[tauri::command]
pub fn known_hosts_trust(
    ssh: State<'_, SshManager>,
    host: String,
    port: u16,
    public_key: String,
) -> CmdResult<()> {
    let trust = || -> anyhow::Result<()> {
        let key =
            PublicKey::from_openssh(&public_key).context(tr!("공개키 형식이 올바르지 않습니다"))?;
        known_hosts::trust(&ssh.known_hosts().app, &host, port, &key)
    };
    trust().map_err(to_message)
}

#[tauri::command]
pub fn known_hosts_remove(
    ssh: State<'_, SshManager>,
    host: String,
    port: u16,
    algorithm: String,
) -> CmdResult<bool> {
    known_hosts::remove(&ssh.known_hosts().app, &host, port, &algorithm).map_err(to_message)
}

// ---- 파일 브라우저 ----

/// 내 PC 쪽 작업은 느린 드라이브(네트워크 등)에서 화면이 멈추지 않도록 따로 돌린다.
async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> anyhow::Result<T> + Send + 'static,
) -> CmdResult<T> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| e.to_string())?
        .map_err(to_message)
}

#[tauri::command]
pub async fn sftp_list(
    ssh: State<'_, SshManager>,
    conn_id: String,
    path: String,
) -> CmdResult<Listing> {
    let list = async {
        let sftp = ssh.sftp(&conn_id).await?;
        remote::list(&sftp, &path).await
    };
    list.await.map_err(to_message)
}

#[tauri::command]
pub async fn sftp_mkdir(
    ssh: State<'_, SshManager>,
    conn_id: String,
    path: String,
) -> CmdResult<()> {
    let mkdir = async { remote::mkdir(&*ssh.sftp(&conn_id).await?, &path).await };
    mkdir.await.map_err(to_message)
}

#[tauri::command]
pub async fn sftp_rename(
    ssh: State<'_, SshManager>,
    conn_id: String,
    from: String,
    to: String,
) -> CmdResult<()> {
    let rename = async { remote::rename(&*ssh.sftp(&conn_id).await?, &from, &to).await };
    rename.await.map_err(to_message)
}

#[tauri::command]
pub async fn sftp_remove(
    ssh: State<'_, SshManager>,
    conn_id: String,
    paths: Vec<String>,
) -> CmdResult<()> {
    let remove = async {
        let sftp = ssh.sftp(&conn_id).await?;
        for path in &paths {
            remote::remove(&sftp, path).await?;
        }
        anyhow::Ok(())
    };
    remove.await.map_err(to_message)
}

#[tauri::command]
pub async fn sftp_chmod(
    ssh: State<'_, SshManager>,
    conn_id: String,
    path: String,
    mode: u32,
) -> CmdResult<()> {
    let chmod = async { remote::chmod(&*ssh.sftp(&conn_id).await?, &path, mode).await };
    chmod.await.map_err(to_message)
}

#[tauri::command]
pub async fn local_list(path: String) -> CmdResult<Listing> {
    blocking(move || local::list(&path)).await
}

#[tauri::command]
pub fn local_home() -> String {
    local::home()
}

#[tauri::command]
pub async fn local_mkdir(path: String) -> CmdResult<()> {
    blocking(move || local::mkdir(&path)).await
}

#[tauri::command]
pub async fn local_rename(from: String, to: String) -> CmdResult<()> {
    blocking(move || local::rename(&from, &to)).await
}

#[tauri::command]
pub async fn local_remove(paths: Vec<String>) -> CmdResult<()> {
    blocking(move || paths.iter().try_for_each(|p| local::remove(p))).await
}

#[tauri::command]
pub fn local_reveal(path: String) -> CmdResult<()> {
    local::reveal(&path).map_err(to_message)
}

#[tauri::command]
pub async fn transfer_upload(
    ssh: State<'_, SshManager>,
    transfers: State<'_, TransferManager>,
    conn_id: String,
    owner: String,
    local_paths: Vec<String>,
    remote_dir: String,
) -> CmdResult<Vec<String>> {
    let sftp = ssh.sftp(&conn_id).await.map_err(to_message)?;
    Ok(local_paths
        .iter()
        .map(|p| transfers.upload(&owner, sftp.clone(), p, &remote_dir))
        .collect())
}

#[tauri::command]
pub async fn transfer_download(
    ssh: State<'_, SshManager>,
    transfers: State<'_, TransferManager>,
    conn_id: String,
    owner: String,
    remote_paths: Vec<String>,
    local_dir: String,
) -> CmdResult<Vec<String>> {
    let sftp = ssh.sftp(&conn_id).await.map_err(to_message)?;
    Ok(remote_paths
        .iter()
        .map(|p| transfers.download(&owner, sftp.clone(), p, &local_dir))
        .collect())
}

#[tauri::command]
pub fn transfer_list(transfers: State<'_, TransferManager>) -> Vec<TransferInfo> {
    transfers.list()
}

#[tauri::command]
pub fn transfer_cancel(transfers: State<'_, TransferManager>, id: String) -> CmdResult<()> {
    transfers.cancel(&id).map_err(to_message)
}

/// 실패·취소한 전송을 다시 시작한다. `conn_id`는 그 창의 지금 연결 (다시 연결했을 수 있다).
#[tauri::command]
pub async fn transfer_retry(
    ssh: State<'_, SshManager>,
    transfers: State<'_, TransferManager>,
    id: String,
    conn_id: String,
) -> CmdResult<()> {
    let sftp = ssh.sftp(&conn_id).await.map_err(to_message)?;
    transfers.retry(&id, sftp).map_err(to_message)
}

#[tauri::command]
pub fn transfer_resolve(
    transfers: State<'_, TransferManager>,
    id: String,
    resolution: Resolution,
    apply_all: bool,
) -> CmdResult<()> {
    transfers
        .resolve(&id, resolution, apply_all)
        .map_err(to_message)
}

#[tauri::command]
pub fn transfer_clear(transfers: State<'_, TransferManager>, ids: Option<Vec<String>>) {
    transfers.clear(ids);
}

// ---- 편집기 ----

#[tauri::command]
pub async fn sftp_read_text(
    ssh: State<'_, SshManager>,
    conn_id: String,
    path: String,
) -> CmdResult<TextFile> {
    let read = async { text::read(&*ssh.sftp(&conn_id).await?, &path).await };
    read.await.map_err(to_message)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn sftp_write_text(
    ssh: State<'_, SshManager>,
    conn_id: String,
    path: String,
    content: String,
    crlf: bool,
    bom: bool,
    expected_modified: Option<u64>,
    create_new: bool,
    mode: Option<u32>,
) -> CmdResult<SaveResult> {
    let opts = SaveOptions {
        crlf,
        bom,
        expected_modified,
        create_new,
        mode,
    };
    let write = async {
        let sftp = ssh.sftp(&conn_id).await?;
        let replacer = ssh.sftp_replacer(&conn_id).await;
        text::write(&sftp, replacer.as_deref(), &path, &content, opts).await
    };
    write.await.map_err(to_message)
}

/// 예전 방식으로 서버에 설치한 셸 연동 파일이 있으면 지운다. 지운 것의 목록.
#[tauri::command]
pub async fn shell_integration_cleanup(
    ssh: State<'_, SshManager>,
    conn_id: String,
) -> CmdResult<Vec<String>> {
    let cleanup = async { text::remove_legacy_integration(&*ssh.sftp(&conn_id).await?).await };
    cleanup.await.map_err(to_message)
}

// ---- 자주 쓰는 명령어 ----

#[tauri::command]
pub fn command_rules(store: State<'_, Store>) -> CmdResult<String> {
    store.command_rules().map_err(to_message)
}

/// 이 규칙을 저장하면 지금 기록에서 빠질 명령 (미리 보기).
#[tauri::command]
pub fn command_rules_preview(store: State<'_, Store>, rules: String) -> CmdResult<Vec<String>> {
    store.commands_excluded_by(&rules).map_err(to_message)
}

/// 이 규칙에서 명령 하나가 빠지는지 (규칙 편집 창의 "확인해 보기").
#[tauri::command]
pub fn command_rules_check(rules: String, command: String) -> bool {
    ExcludeRules::parse(&rules).excludes(&command)
}

/// 규칙을 저장하고 걸리는 기록을 지운다. 지운 개수.
#[tauri::command]
pub fn command_rules_save(store: State<'_, Store>, rules: String) -> CmdResult<usize> {
    store.set_command_rules(&rules).map_err(to_message)
}

#[tauri::command]
pub fn commands_list(store: State<'_, Store>) -> CmdResult<Vec<CommandStat>> {
    store.list_commands().map_err(to_message)
}

/// 셸 연동이 알려 온 성공한 명령. 기록했으면 `true`.
#[tauri::command]
pub fn command_record(
    store: State<'_, Store>,
    command: String,
    host: Option<String>,
) -> CmdResult<bool> {
    store
        .record_command(&command, host.as_deref())
        .map_err(to_message)
}

#[tauri::command]
pub fn command_add(store: State<'_, Store>, command: String) -> CmdResult<()> {
    store.add_command(&command).map_err(to_message)
}

#[tauri::command]
pub fn command_pin(store: State<'_, Store>, command: String, pinned: bool) -> CmdResult<()> {
    store.pin_command(&command, pinned).map_err(to_message)
}

#[tauri::command]
pub fn command_delete(store: State<'_, Store>, command: String) -> CmdResult<()> {
    store.delete_command(&command).map_err(to_message)
}

#[tauri::command]
pub fn commands_clear(store: State<'_, Store>) -> CmdResult<()> {
    store.clear_commands().map_err(to_message)
}

/// 저장된 비밀번호·패스프레이즈를 보여 준다. 마스터 비밀번호를 다시 확인한다.
#[tauri::command]
pub fn vault_reveal_secret(
    store: State<'_, Store>,
    session_id: String,
    password: String,
) -> CmdResult<Option<String>> {
    store
        .reveal_session_secret(&session_id, &password)
        .map_err(to_message)
}
