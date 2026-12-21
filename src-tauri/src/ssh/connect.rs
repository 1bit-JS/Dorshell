//! 서버 접속과 인증. 점프 서버가 있으면 차례로 거쳐(ProxyJump) 대상 서버에 접속한다.

use std::future::Future;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, anyhow, bail};
use russh::client::{self, AuthResult, KeyboardInteractiveAuthResponse};
use russh::keys::{self, HashAlg, PrivateKeyWithHashAlg, load_secret_key};
use russh::{MethodKind, MethodSet};
use serde::Deserialize;

use super::agent::{self, AgentSource};
use russh::keys::agent::AgentIdentity;
use super::forward::RemoteForwards;
use super::host_key::HostKeyVerifier;
use super::interactive::{AuthPrompt, PromptField, Prompter, is_password_prompt};
use super::known_hosts::KnownHostsFiles;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);

/// 서버까지 가지 못한 접속 실패 (연결 거부, 시간 초과, 주소를 찾지 못함 등)에 붙는 표시.
/// 인증 실패와 달리 잠시 뒤 다시 시도하면 될 수 있다 (자동 재접속).
#[derive(Debug)]
pub struct Unreachable(pub String);

impl std::fmt::Display for Unreachable {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

pub type Session = client::Handle<HostKeyVerifier>;

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Auth {
    Password {
        password: String,
    },
    /// PEM(PKCS#1/PKCS#8), OpenSSH, PuTTY(.ppk) 개인키 파일.
    #[serde(rename_all = "camelCase")]
    Key {
        key_path: String,
        passphrase: Option<String>,
    },
    /// SSH 에이전트에 있는 키. `key`(`SHA256:` 지문)가 있으면 그 키만 쓰고, 없으면 차례로 시도한다.
    Agent {
        #[serde(default)]
        key: Option<String>,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    pub host: String,
    pub port: u16,
    pub username: String,
    pub auth: Auth,
    /// 쓸 SSH 에이전트 ([`AgentSource::parse`], 비우면 자동). 에이전트 인증과 포워딩에 쓴다.
    #[serde(default)]
    pub agent: Option<String>,
    /// 셸에서 이 PC의 에이전트를 쓰게 한다 (`ssh -A`). 대상 서버에만 적용한다.
    #[serde(default)]
    pub forward_agent: bool,
}

impl Target {
    fn label(&self) -> String {
        format!("{}@{}:{}", self.username, self.host, self.port)
    }
}

pub struct Connected {
    pub session: Session,
    /// 점프 서버 연결 (첫 번째부터). 터널이 살아 있도록 세션이 끝날 때까지 들고 있어야 한다.
    pub jumps: Vec<Session>,
    /// 대상 서버 연결의 원격 포워딩 목록.
    pub remote_forwards: RemoteForwards,
}

/// 한 번에 거칠 수 있는 점프 서버 수. 저장할 때도 같은 값으로 막는다.
pub const MAX_JUMPS: usize = 8;

/// keyboard-interactive 인증에서 질문을 주고받는 최대 횟수.
const MAX_PROMPT_ROUNDS: usize = 16;

/// 질문에 답할 수 없는 접속 (테스트용).
#[cfg(test)]
pub async fn connect(
    target: &Target,
    jumps: &[Target],
    known_hosts: &KnownHostsFiles,
) -> anyhow::Result<Connected> {
    connect_with(target, jumps, known_hosts, None).await
}

/// `jumps`를 첫 번째부터 차례로 거쳐 `target`에 접속한다. 각 서버의 호스트 키를 따로 확인한다.
/// 서버가 인증 중에 묻는 질문(keyboard-interactive)은 `prompter`로 사용자에게 묻는다.
pub async fn connect_with(
    target: &Target,
    jumps: &[Target],
    known_hosts: &KnownHostsFiles,
    prompter: Option<&Prompter>,
) -> anyhow::Result<Connected> {
    if jumps.len() > MAX_JUMPS {
        bail!(tr!("점프 서버는 {{max}}개까지 거칠 수 있습니다", max = MAX_JUMPS));
    }
    let config = Arc::new(client::Config {
        keepalive_interval: Some(Duration::from_secs(30)),
        keepalive_max: 3,
        nodelay: true,
        // 기본 2MB 창이면 지연이 큰 서버에서 SFTP 내려받기가 창이 비기를 기다리느라 느리다.
        // 30ms 왕복에서 2MB는 약 19MB/s, 8MB는 약 80MB/s였다 (그 이상은 차이가 없었다).
        window_size: 8 * 1024 * 1024,
        ..Default::default()
    });

    let mut opened: Vec<Session> = Vec::with_capacity(jumps.len());
    let result = async {
        for hop in jumps {
            let session = open_hop(&config, opened.last(), hop, known_hosts, true, prompter).await?;
            opened.push(session);
        }
        let mut verifier = verifier(target, known_hosts);
        if target.forward_agent {
            verifier.agent_forward = Some(AgentSource::parse(target.agent.as_deref()));
        }
        let remote_forwards = verifier.forwards.clone();
        let session = open_hop_with(&config, opened.last(), target, verifier, false, prompter).await?;
        anyhow::Ok((session, remote_forwards))
    }
    .await;
    match result {
        Ok((session, remote_forwards)) => Ok(Connected {
            session,
            jumps: opened,
            remote_forwards,
        }),
        Err(e) => {
            disconnect_jumps(opened).await;
            Err(e)
        }
    }
}

/// 점프 서버 연결을 대상 쪽(마지막)부터 끊는다.
pub async fn disconnect_jumps(jumps: Vec<Session>) {
    for jump in jumps.into_iter().rev() {
        let _ = jump
            .disconnect(russh::Disconnect::ByApplication, "", "en")
            .await;
    }
}

fn verifier(t: &Target, known_hosts: &KnownHostsFiles) -> HostKeyVerifier {
    HostKeyVerifier {
        host: t.host.clone(),
        port: t.port,
        files: known_hosts.clone(),
        forwards: RemoteForwards::default(),
        agent_forward: None,
    }
}

async fn open_hop(
    config: &Arc<client::Config>,
    via: Option<&Session>,
    hop: &Target,
    known_hosts: &KnownHostsFiles,
    is_jump: bool,
    prompter: Option<&Prompter>,
) -> anyhow::Result<Session> {
    open_hop_with(config, via, hop, verifier(hop, known_hosts), is_jump, prompter).await
}

/// `via`가 있으면 그 서버에서 `hop`으로 터널을 열어, 없으면 바로 접속해 인증까지 한다.
async fn open_hop_with(
    config: &Arc<client::Config>,
    via: Option<&Session>,
    hop: &Target,
    verifier: HostKeyVerifier,
    is_jump: bool,
    prompter: Option<&Prompter>,
) -> anyhow::Result<Session> {
    let connecting = match via {
        Some(via) => {
            let tunnel = via
                .channel_open_direct_tcpip(&hop.host, hop.port.into(), "127.0.0.1", 0)
                .await
                .with_context(|| {
                    Unreachable(tr!("점프 서버에서 {{host}}:{{port}}(으)로 연결할 수 없습니다", host = hop.host, port = hop.port))
                })?;
            with_timeout(client::connect_stream(config.clone(), tunnel.into_stream(), verifier)).await
        }
        None => {
            with_timeout(client::connect(
                config.clone(),
                (hop.host.as_str(), hop.port),
                verifier,
            ))
            .await
        }
    };
    let mut session = if is_jump {
        connecting.with_context(|| Unreachable(tr!("점프 서버 {{label}} 접속 실패", label = hop.label())))?
    } else {
        connecting.with_context(|| Unreachable(tr!("{{label}} 접속 실패", label = hop.label())))?
    };
    let authenticated = authenticate(&mut session, hop, prompter).await;
    if is_jump {
        authenticated.with_context(|| tr!("점프 서버 {{label}} 인증 실패", label = hop.label()))?;
    } else {
        authenticated.with_context(|| tr!("{{label}} 인증 실패", label = hop.label()))?;
    }
    Ok(session)
}

/// 암호가 걸린 키 파일인지 머리말로 본다. russh는 암호가 걸린 PPK를 `KeyIsEncrypted`가 아니라
/// PPK 해석 오류로 알리므로 오류 종류만으로는 알 수 없다.
fn key_file_encrypted(key_path: &str) -> bool {
    std::fs::read_to_string(key_path).is_ok_and(|text| crate::keys::looks_encrypted(&text))
}

/// 키 파일은 있지만 읽을 권한이 없다.
fn key_denied(key_path: &str) -> bool {
    crate::keys::access::check(Path::new(key_path)) == crate::keys::access::KeyAccess::Denied
}

/// 키 파일에 패스프레이즈가 걸려 있는지 확인한다. 읽을 수 없는 파일이면 오류.
pub fn key_needs_passphrase(key_path: &str) -> anyhow::Result<bool> {
    match load_secret_key(key_path, None) {
        Ok(_) => Ok(false),
        Err(keys::Error::KeyIsEncrypted) => Ok(true),
        Err(_) if key_file_encrypted(key_path) => Ok(true),
        Err(_) if key_denied(key_path) => bail!(tr!("키 파일을 읽을 권한이 없습니다 ({{key_path}}). 세션 편집의 개인키 칸에서 \"읽기 권한 주기\"를 누르세요.", key_path = key_path)),
        Err(e) => bail!(tr!("키 파일을 읽을 수 없습니다 ({{key_path}}): {{e}}", key_path = key_path, e = e)),
    }
}

async fn with_timeout<T>(fut: impl Future<Output = anyhow::Result<T>>) -> anyhow::Result<T> {
    tokio::time::timeout(CONNECT_TIMEOUT, fut)
        .await
        .map_err(|_| {
            anyhow!(tr!("접속 시간({{seconds}}초)이 초과되었습니다", seconds = CONNECT_TIMEOUT.as_secs()))
        })?
}

async fn authenticate(
    session: &mut Session,
    target: &Target,
    prompter: Option<&Prompter>,
) -> anyhow::Result<()> {
    let result = match &target.auth {
        Auth::Password { password } => {
            session
                .authenticate_password(&target.username, password)
                .await?
        }
        Auth::Key {
            key_path,
            passphrase,
        } => {
            let passphrase = passphrase.as_deref().filter(|p| !p.is_empty());
            let key = load_secret_key(key_path, passphrase).map_err(|e| match e {
                keys::Error::KeyIsEncrypted => {
                    anyhow!(tr!("암호가 걸린 키입니다. 패스프레이즈를 입력하세요."))
                }
                _ if passphrase.is_none() && key_file_encrypted(key_path) => {
                    anyhow!(tr!("암호가 걸린 키입니다. 패스프레이즈를 입력하세요."))
                }
                // 패스프레이즈가 틀리면 복호화 단계에서 일반 암호 오류로 나온다.
                _ if passphrase.is_some() && Path::new(key_path).is_file() => anyhow!(tr!("키 패스프레이즈가 올바르지 않습니다. 저장해 둔 값이라면 세션 편집에서 다시 입력하세요.")),
                _ if key_denied(key_path) => anyhow!(tr!("키 파일을 읽을 권한이 없습니다 ({{key_path}}). 세션 편집의 개인키 칸에서 \"읽기 권한 주기\"를 누르세요.", key_path = key_path)),
                e => anyhow!(tr!("키 파일을 읽을 수 없습니다 ({{key_path}}): {{e}}", key_path = key_path, e = e)),
            })?;
            let hash_alg = if key.algorithm().is_rsa() {
                // 서버가 server-sig-algs를 알려 주지 않으면 요즘 서버가 지원하는 SHA-256을 시도한다.
                session
                    .best_supported_rsa_hash()
                    .await?
                    .unwrap_or(Some(HashAlg::Sha256))
            } else {
                None
            };
            let key = PrivateKeyWithHashAlg::new(Arc::new(key), hash_alg);
            session
                .authenticate_publickey(&target.username, key)
                .await?
        }
        Auth::Agent { key } => agent_auth(session, target, key.as_deref()).await?,
    };
    let AuthResult::Failure {
        remaining_methods,
        partial_success,
    } = result
    else {
        return Ok(());
    };
    if remaining_methods.contains(&MethodKind::KeyboardInteractive) {
        if partial_success {
            // 키(또는 비밀번호)는 통과했고 서버가 인증 코드 등을 더 묻는다 (AuthenticationMethods).
            return keyboard_interactive(session, target, None, prompter).await;
        }
        if let Auth::Password { password } = &target.auth {
            // 비밀번호 방식은 받지 않고 keyboard-interactive로만 비밀번호를 묻는 서버
            // (PasswordAuthentication no), 비밀번호와 인증 코드를 함께 묻는 서버(PAM).
            return keyboard_interactive(session, target, Some(password), prompter).await;
        }
    }
    if partial_success {
        bail!(unsupported_methods(&remaining_methods));
    }
    bail!(match target.auth {
        Auth::Password { .. } => tr!("사용자 이름 또는 비밀번호가 올바르지 않습니다."),
        Auth::Key { .. } =>
            tr!("서버가 이 키를 허용하지 않았습니다. 사용자 이름과 키를 확인하세요."),
        Auth::Agent { .. } => tr!(
            "서버가 에이전트의 키를 허용하지 않았습니다. 사용자 이름을 확인하고, 에이전트에 이 서버용 키가 있는지 확인하세요."
        ),
    });
}

/// 에이전트의 키를 차례로 시도한다. 통과했거나 서버가 다음 단계(인증 코드 등)를 물으면 거기서 멈추고,
/// 모두 거절되면 마지막 결과를 돌려준다.
async fn agent_auth(
    session: &mut Session,
    target: &Target,
    key: Option<&str>,
) -> anyhow::Result<AuthResult> {
    let (mut client, identities, source) =
        agent::connect(&AgentSource::parse(target.agent.as_deref())).await?;
    let chosen: Vec<_> = identities
        .into_iter()
        .filter(|id| key.is_none_or(|k| agent::fingerprint(id) == k))
        .collect();
    if chosen.is_empty() {
        bail!(match key {
            Some(_) => tr!(
                "에이전트({{source}})에 이 세션에서 고른 키가 없습니다. 에이전트 앱에 키가 있는지 확인하거나 세션 편집에서 다시 고르세요.",
                source = source
            ),
            None => tr!("에이전트({{source}})에 키가 없습니다. 에이전트 앱에 SSH 키를 넣으세요.", source = source),
        });
    }
    let mut last = None;
    for identity in &chosen {
        let public = identity.public_key();
        let hash_alg = if public.algorithm().is_rsa() {
            session
                .best_supported_rsa_hash()
                .await?
                .unwrap_or(Some(HashAlg::Sha256))
        } else {
            None
        };
        let result = sign_in_with(session, &target.username, identity, hash_alg, &mut client).await;
        let result = result.map_err(|e| match e {
            russh::AgentAuthError::Send(_) => anyhow!(tr!(
                "서버가 연결을 끊었습니다. 에이전트에 키가 많으면 서버가 시도 횟수를 넘었다고 끊을 수 있습니다. 세션 편집에서 쓸 키를 고르세요."
            )),
            russh::AgentAuthError::Key(e) => anyhow!(tr!(
                "에이전트가 서명하지 않았습니다 (에이전트 앱에서 거절했거나 잠겨 있을 수 있습니다): {{e}}",
                e = e
            )),
        })?;
        match result {
            AuthResult::Success => return Ok(result),
            AuthResult::Failure { partial_success: true, .. } => return Ok(result),
            failure => last = Some(failure),
        }
    }
    Ok(last.expect("chosen is not empty"))
}

/// 에이전트의 키(또는 인증서) 하나로 로그인해 본다. 서명은 에이전트가 한다.
async fn sign_in_with(
    session: &mut Session,
    username: &str,
    identity: &AgentIdentity,
    hash_alg: Option<HashAlg>,
    client: &mut agent::Client,
) -> Result<AuthResult, russh::AgentAuthError> {
    match identity {
        AgentIdentity::PublicKey { key, .. } => {
            session
                .authenticate_publickey_with(username, key.clone(), hash_alg, client)
                .await
        }
        AgentIdentity::Certificate { certificate, .. } => {
            session
                .authenticate_certificate_with(username, certificate.clone(), hash_alg, client)
                .await
        }
    }
}

fn unsupported_methods(methods: &MethodSet) -> String {
    let names: Vec<&str> = methods.iter().map(<&str>::from).collect();
    tr!(
        "서버가 추가 인증을 요구하지만 앱이 지원하지 않는 방식입니다 ({{methods}}).",
        methods = names.join(", ")
    )
}

/// keyboard-interactive 인증. 비밀번호를 묻는 질문에는 `password`로 한 번 답하고,
/// 나머지 질문(인증 코드 등)은 사용자에게 묻는다.
async fn keyboard_interactive(
    session: &mut Session,
    target: &Target,
    mut password: Option<&str>,
    prompter: Option<&Prompter>,
) -> anyhow::Result<()> {
    // 비밀번호로 시작했으면 질문 없이 거절돼도 비밀번호 오류로 알린다.
    let had_password = password.is_some();
    let mut asked_user = false;
    let mut reply = session
        .authenticate_keyboard_interactive_start(&target.username, None)
        .await?;
    for _ in 0..MAX_PROMPT_ROUNDS {
        let (name, instructions, prompts) = match reply {
            KeyboardInteractiveAuthResponse::Success => return Ok(()),
            KeyboardInteractiveAuthResponse::Failure {
                remaining_methods,
                partial_success,
            } => {
                if partial_success {
                    bail!(unsupported_methods(&remaining_methods));
                }
                bail!(if asked_user {
                    tr!("서버가 입력한 값을 받아들이지 않았습니다. 비밀번호나 인증 코드를 확인하세요.")
                } else if had_password {
                    tr!("사용자 이름 또는 비밀번호가 올바르지 않습니다.")
                } else {
                    tr!("서버가 인증을 거부했습니다.")
                });
            }
            KeyboardInteractiveAuthResponse::InfoRequest {
                name,
                instructions,
                prompts,
            } => (name, instructions, prompts),
        };

        let mut answers: Vec<Option<String>> = Vec::with_capacity(prompts.len());
        for p in &prompts {
            let filled = if !p.echo && is_password_prompt(&p.prompt) {
                password.take()
            } else {
                None
            };
            answers.push(filled.map(str::to_string));
        }
        let missing: Vec<PromptField> = prompts
            .iter()
            .zip(&answers)
            .filter(|(_, a)| a.is_none())
            .map(|(p, _)| PromptField {
                prompt: p.prompt.clone(),
                echo: p.echo,
            })
            .collect();
        if !missing.is_empty() {
            let Some(prompter) = prompter else {
                bail!(tr!(
                    "서버가 추가 입력을 요구합니다: {{prompt}}",
                    prompt = missing[0].prompt.trim()
                ));
            };
            let asked = prompter(AuthPrompt {
                id: uuid::Uuid::new_v4().to_string(),
                label: target.label(),
                name,
                instructions,
                prompts: missing,
            })
            .await;
            let Some(given) = asked else {
                bail!(tr!("인증을 취소했습니다."));
            };
            asked_user = true;
            let mut given = given.into_iter();
            for answer in answers.iter_mut().filter(|a| a.is_none()) {
                *answer = Some(given.next().unwrap_or_default());
            }
        }
        let answers = answers.into_iter().map(Option::unwrap_or_default).collect();
        reply = session
            .authenticate_keyboard_interactive_respond(answers)
            .await?;
    }
    bail!(tr!("서버가 질문을 너무 많이 보냈습니다."))
}
