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
            let data_dir = app.path().app_data_dir()?;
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
