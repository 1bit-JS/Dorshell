//! 프런트엔드에서 `invoke`로 호출하는 Tauri 명령.

use tauri::State;
use tauri::ipc::{Channel, InvokeResponseBody};

use crate::ssh::{ConnectParams, SessionEvent, SshManager};

type CmdResult<T> = Result<T, String>;

fn to_message(e: anyhow::Error) -> String {
    format!("{e:#}")
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn ssh_connect(
    ssh: State<'_, SshManager>,
    host: String,
    port: u16,
    username: String,
    password: String,
    cols: u32,
    rows: u32,
    on_data: Channel<InvokeResponseBody>,
    on_event: Channel<SessionEvent>,
) -> CmdResult<String> {
    let params = ConnectParams {
        host,
        port,
        username,
        password,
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
