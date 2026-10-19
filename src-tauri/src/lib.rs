mod commands;
mod keys;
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
            app.manage(ssh::SshManager::new(
                ssh::known_hosts::KnownHostsFiles::new(data_dir.join("known_hosts")),
            ));
            let store = storage::Store::open(&data_dir.join("sessions.db"))?;
            store.vault_auto_unlock()?;
            app.manage(store);
            app.manage(commands::KeysDir(data_dir.join("keys")));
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
            commands::session_secret_get,
            commands::session_secret_set,
            commands::vault_status,
            commands::vault_setup,
            commands::vault_unlock,
            commands::vault_lock,
            commands::vault_set_remember,
            commands::vault_change_password,
            commands::vault_reset,
            commands::keys_list,
            commands::key_create,
            commands::key_import,
            commands::key_rename,
            commands::key_remove,
            commands::key_change_passphrase,
            commands::key_deploy,
            commands::key_undeploy,
            commands::known_hosts_list,
            commands::known_hosts_trust,
            commands::known_hosts_remove,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
