#[macro_use]
mod i18n;

mod commands;
mod keys;
mod session_log;
mod sftp;
mod ssh;
mod putty;
mod ssh_config;
mod storage;

use std::sync::Arc;

use tauri::{Emitter, Manager};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .setup(|app| {
            if let Some(window) = app.get_webview_window("main") {
                fit_to_screen(&window);
                let _ = window.show();
            }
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
            // 세션 로그 기본 폴더: 문서\Dorshell\logs (문서 폴더를 모르면 데이터 폴더 아래).
            let log_dir = app
                .path()
                .document_dir()
                .map(|d| d.join("Dorshell").join("logs"))
                .unwrap_or_else(|_| data_dir.join("logs"));
            let handle = app.handle().clone();
            app.manage(session_log::SessionLogs::new(log_dir, move |state| {
                let _ = handle.emit("session-log", state);
            }));
            let handle = app.handle().clone();
            app.manage(sftp::transfer::TransferManager::new(Arc::new(
                move |info| {
                    let _ = handle.emit("transfer", info);
                },
            )));
            Ok(())
        })
        // 메인 창을 닫으면 밖으로 띄운 터미널 창도 같이 닫고 끝낸다.
        .on_window_event(|window, event| {
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                window.app_handle().exit(0);
            }
        })
        .invoke_handler(tauri::generate_handler![
            i18n::set_language,
            commands::ssh_connect,
            commands::ssh_auth_answer,
            commands::agent_keys,
            commands::ssh_config_read,
            commands::ssh_config_import,
            commands::putty_read,
            commands::putty_import,
            commands::ssh_write,
            commands::session_log_start,
            commands::session_log_stop,
            commands::session_log_forget,
            commands::session_log_active,
            commands::session_log_default_dir,
            commands::session_log_usage,
            commands::session_log_cleanup,
            commands::session_log_open_dir,
            commands::session_log_reveal,
            commands::ssh_resize,
            commands::ssh_disconnect,
            commands::ssh_redirect,
            commands::tunnels_list,
            commands::tunnel_open,
            commands::tunnel_retry,
            commands::tunnel_close,
            commands::key_needs_passphrase,
            commands::key_file_access,
            commands::key_file_grant_read,
            commands::sessions_list,
            commands::session_save,
            commands::session_delete,
            commands::session_touch,
            commands::session_set_favorite,
            commands::session_groups_list,
            commands::session_group_create,
            commands::session_group_rename,
            commands::session_group_delete,
            commands::sessions_move,
            commands::session_secret_get,
            commands::session_secret_set,
            commands::credentials_list,
            commands::credential_save,
            commands::credential_delete,
            commands::credential_set_sessions,
            commands::credential_from_session,
            commands::credential_secret_get,
            commands::credential_secret_set,
            commands::credential_reveal_secret,
            commands::vault_status,
            commands::vault_setup,
            commands::vault_unlock,
            commands::vault_lock,
            commands::vault_set_remember,
            commands::vault_change_password,
            commands::vault_reset,
            commands::vault_reveal_secret,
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
            commands::sftp_list,
            commands::sftp_mkdir,
            commands::sftp_rename,
            commands::sftp_remove,
            commands::sftp_chmod,
            commands::local_list,
            commands::local_home,
            commands::local_mkdir,
            commands::local_rename,
            commands::local_remove,
            commands::local_reveal,
            commands::transfer_upload,
            commands::transfer_download,
            commands::transfer_list,
            commands::transfer_cancel,
            commands::transfer_retry,
            commands::transfer_resolve,
            commands::transfer_clear,
            commands::sftp_read_text,
            commands::sftp_write_text,
            commands::shell_integration_cleanup,
            commands::commands_list,
            commands::command_rules,
            commands::command_rules_preview,
            commands::command_rules_check,
            commands::command_rules_save,
            commands::command_record,
            commands::command_add,
            commands::command_pin,
            commands::command_delete,
            commands::commands_clear,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

/// 기본 창 크기(설정 파일의 1280×800)가 화면 작업 영역(작업 표시줄 제외)보다 크면 줄이고 가운데에 둔다.
/// 배율 125%인 1080p 화면에서는 800px 높이가 1000px이 되어 아래가 가려진다.
/// 창은 숨긴 채로 만들어졌다가 크기를 맞춘 뒤 보인다.
fn fit_to_screen(window: &tauri::WebviewWindow) {
    let Ok(Some(monitor)) = window.current_monitor() else {
        return;
    };
    let area = monitor.work_area().size;
    let (Ok(outer), Ok(inner)) = (window.outer_size(), window.inner_size()) else {
        return;
    };
    // 제목 표시줄·테두리 몫. 창 크기를 정할 때는 안쪽 크기 기준이다.
    let frame_w = outer.width.saturating_sub(inner.width);
    let frame_h = outer.height.saturating_sub(inner.height);
    if outer.width <= area.width && outer.height <= area.height {
        return;
    }
    // 작업 영역의 95%까지만 쓴다.
    let width = (outer.width.min(area.width * 95 / 100)).saturating_sub(frame_w);
    let height = (outer.height.min(area.height * 95 / 100)).saturating_sub(frame_h);
    let _ = window.set_size(tauri::PhysicalSize::new(width, height));
    let _ = window.center();
}
