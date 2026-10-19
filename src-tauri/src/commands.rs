//! 프런트엔드에서 `invoke`로 호출하는 Tauri 명령.

use tauri::State;
use tauri::ipc::{Channel, InvokeResponseBody};

use crate::ssh::{self, ConnectParams, SessionEvent, SshManager, Target};
use crate::storage::{SavedSession, Store, VaultStatus};

type CmdResult<T> = Result<T, String>;

fn to_message(e: anyhow::Error) -> String {
    format!("{e:#}")
}

#[tauri::command]
pub async fn ssh_connect(
    ssh: State<'_, SshManager>,
    target: Target,
    jump: Option<Target>,
    cols: u32,
    rows: u32,
    on_data: Channel<InvokeResponseBody>,
    on_event: Channel<SessionEvent>,
) -> CmdResult<String> {
    let params = ConnectParams {
        target,
        jump,
        cols,
        rows,
    };
    ssh.connect(params, on_data, on_event)
        .await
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

#[tauri::command]
pub fn ssh_disconnect(ssh: State<'_, SshManager>, id: String) -> CmdResult<()> {
    ssh.disconnect(&id).map_err(to_message)
}

#[tauri::command]
pub fn key_needs_passphrase(key_path: String) -> CmdResult<bool> {
    ssh::key_needs_passphrase(&key_path).map_err(to_message)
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
