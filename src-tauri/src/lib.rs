mod commands;
mod ssh;
mod storage;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            // 개발·테스트 때 실제 사용 중인 데이터와 섞이지 않도록 위치를 바꿀 수 있다.
            let data_dir = match std::env::var_os("SSH_PROJECT_DATA_DIR") {
                Some(dir) => dir.into(),
                None => app.path().app_data_dir()?,
            };
            app.manage(ssh::SshManager::new(data_dir.join("known_hosts")));
            app.manage(storage::Store::open(&data_dir.join("sessions.db"))?);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::ssh_connect,
            commands::ssh_write,
            commands::ssh_resize,
            commands::ssh_disconnect,
            commands::key_needs_passphrase,
            commands::sessions_list,
            commands::session_save,
            commands::session_delete,
            commands::session_touch,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
