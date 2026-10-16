//! 프런트엔드에서 `invoke`로 호출하는 Tauri 명령.

use tauri::State;
use tauri::ipc::{Channel, InvokeResponseBody};

use crate::ssh::{self, ConnectParams, SessionEvent, SshManager, Target};
use crate::storage::{SavedSession, Store};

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
