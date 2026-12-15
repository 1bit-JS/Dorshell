//! 테스트 SSH 서버에 셸 세션을 열고, 같은 연결로 SFTP 파일 작업과 전송 큐를 확인한다.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use tauri::ipc::Channel;

use super::transfer::{Resolution, TransferInfo, TransferManager, TransferState};
use super::{EntryKind, local, remote};
use crate::ssh::connect_tests::{PASSWORD, password, spawn_sftp_server, target, trusted};
use crate::ssh::{ConnectParams, SshManager};

struct Fixture {
    manager: SshManager,
    id: String,
    /// 서버의 `/`에 해당하는 로컬 폴더.
    root: PathBuf,
    /// 이 테스트가 쓰는 내 PC 쪽 폴더.
    local: PathBuf,
}

async fn connect() -> Fixture {
    let (port, root) = spawn_sftp_server().await;
    let manager = SshManager::new(trusted(&[port]));
    let params = ConnectParams {
        target: target(port, password(PASSWORD)),
        jumps: Vec::new(),
        tunnels: Vec::new(),
        cols: 80,
        rows: 24,
        prompter: None,
        log: None,
    };
    let id = manager
        .connect(params, Channel::new(|_| Ok(())), Channel::new(|_| Ok(())))
        .await
        .unwrap();
    let local = std::env::temp_dir().join(format!("ssh-project-local-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&local).unwrap();
    Fixture {
        manager,
        id,
        root,
        local,
    }
}

fn server_path(root: &Path, path: &str) -> PathBuf {
    path.trim_start_matches('/')
        .split('/')
        .fold(root.to_path_buf(), |p, part| p.join(part))
}

#[tokio::test]
async fn browse_and_edit_remote_files() {
    let f = connect().await;
    let sftp = f.manager.sftp(&f.id).await.unwrap();
    // 같은 셸 세션이면 SFTP 세션도 하나를 같이 쓴다.
    assert!(Arc::ptr_eq(&sftp, &f.manager.sftp(&f.id).await.unwrap()));

    let home = remote::list(&sftp, "~").await.unwrap();
    assert_eq!(home.path, "/home/tester");
    assert_eq!(home.parent.as_deref(), Some("/home"));
    assert!(home.entries.is_empty());

    remote::mkdir(&sftp, "/home/tester/work").await.unwrap();
    std::fs::write(server_path(&f.root, "/home/tester/work/a.txt"), b"hello").unwrap();
    std::fs::write(server_path(&f.root, "/home/tester/.hidden"), b"").unwrap();
    remote::chmod(&sftp, "/home/tester/work/a.txt", 0o600)
        .await
        .unwrap();
    remote::rename(&sftp, "/home/tester/work/a.txt", "/home/tester/work/b.txt")
        .await
        .unwrap();

    let home = remote::list(&sftp, "/home/tester").await.unwrap();
    let names: Vec<_> = home
        .entries
        .iter()
        .map(|e| (e.name.as_str(), e.kind, e.hidden))
        .collect();
    // 폴더가 먼저 온다.
    assert_eq!(
        names,
        [
            ("work", EntryKind::Dir, false),
            (".hidden", EntryKind::File, true)
        ]
    );
    let work = remote::list(&sftp, "~/work").await.unwrap();
    assert_eq!(work.entries[0].name, "b.txt");
    assert_eq!(work.entries[0].size, 5);
    assert_eq!(work.entries[0].permissions, Some(0o600 & 0o7777));

    // 이름이 겹치면 바꾸지 않는다.
    remote::mkdir(&sftp, "/home/tester/work/c").await.unwrap();
    let err = remote::rename(&sftp, "/home/tester/work/b.txt", "/home/tester/work/c")
        .await
        .unwrap_err();
    assert!(format!("{err:#}").contains("이미 있습니다"), "{err:#}");

    // 폴더는 안의 내용까지 지운다.
    remote::remove(&sftp, "/home/tester/work").await.unwrap();
    assert!(!server_path(&f.root, "/home/tester/work").exists());

    // 셸 세션을 끊으면 SFTP도 더 쓸 수 없다.
    f.manager.disconnect(&f.id).unwrap();
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    assert!(f.manager.sftp(&f.id).await.is_err());
}

#[test]
fn local_listing_and_names() {
    let dir = std::env::temp_dir().join(format!("ssh-project-locallist-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(dir.join("sub")).unwrap();
    std::fs::write(dir.join("b.txt"), b"12345").unwrap();
    let listing = local::list(&dir.display().to_string()).unwrap();
    let names: Vec<_> = listing
        .entries
        .iter()
        .map(|e| (e.name.as_str(), e.kind, e.size))
        .collect();
    assert_eq!(
        names,
        [("sub", EntryKind::Dir, 0), ("b.txt", EntryKind::File, 5)]
    );
    assert_eq!(
        listing.parent,
        dir.parent().map(|p| p.display().to_string())
    );
    local::rename(
        &dir.join("b.txt").display().to_string(),
        &dir.join("c.txt").display().to_string(),
    )
    .unwrap();
    local::remove(&dir.display().to_string()).unwrap();
    assert!(!dir.exists());

    assert_eq!(local::safe_file_name("a:b?.txt"), "a_b_.txt");
    assert_eq!(local::safe_file_name("trailing. "), "trailing");
    assert_eq!(super::numbered_name("a.tar.gz", 1), "a.tar (1).gz");
    assert_eq!(super::numbered_name(".bashrc", 2), ".bashrc (2)");
    #[cfg(windows)]
    {
        let drives = local::list("").unwrap();
        assert!(
            drives.entries.iter().any(|e| e.path == "C:\\"),
            "{:?}",
            drives.entries
        );
        assert_eq!(local::parent(Path::new("C:\\")), Some(String::new()));
    }
}

fn manager() -> (TransferManager, Arc<Mutex<Vec<TransferInfo>>>) {
    let events = Arc::new(Mutex::new(Vec::new()));
    let sink = events.clone();
    (
        TransferManager::new(Arc::new(move |i: &TransferInfo| {
            sink.lock().unwrap().push(i.clone())
        })),
        events,
    )
}

#[tokio::test]
async fn upload_and_download_folders() {
    let f = connect().await;
    let sftp = f.manager.sftp(&f.id).await.unwrap();
    let (transfers, events) = manager();

    // 올릴 폴더: project/{a.txt, src/main.rs, empty/}
    let project = f.local.join("project");
    std::fs::create_dir_all(project.join("src")).unwrap();
    std::fs::create_dir_all(project.join("empty")).unwrap();
    std::fs::write(project.join("a.txt"), b"alpha").unwrap();
    std::fs::write(project.join("src").join("main.rs"), vec![1u8; 600 * 1024]).unwrap();

    let id = transfers.upload(
        "pane",
        sftp.clone(),
        &project.display().to_string(),
        "/home/tester",
    );
    let done = transfers.wait_finished(&id).await;
    assert_eq!(done.state, TransferState::Done, "{:?}", done.error);
    assert!(done.is_dir);
    assert_eq!((done.files_done, done.files_total), (2, 2));
    assert_eq!(done.total_bytes, 5 + 600 * 1024);
    assert_eq!(done.done_bytes, done.total_bytes);
    let uploaded = server_path(&f.root, "/home/tester/project");
    assert_eq!(std::fs::read(uploaded.join("a.txt")).unwrap(), b"alpha");
    assert_eq!(
        std::fs::read(uploaded.join("src").join("main.rs"))
            .unwrap()
            .len(),
        600 * 1024
    );
    assert!(uploaded.join("empty").is_dir());
    assert!(
        events
            .lock()
            .unwrap()
            .iter()
            .any(|e| e.state == TransferState::Running)
    );

    // 내려받기: 다른 폴더로
    let down = f.local.join("down");
    std::fs::create_dir_all(&down).unwrap();
    let id = transfers.download(
        "pane",
        sftp.clone(),
        "/home/tester/project",
        &down.display().to_string(),
    );
    let done = transfers.wait_finished(&id).await;
    assert_eq!(done.state, TransferState::Done, "{:?}", done.error);
    assert_eq!(
        std::fs::read(down.join("project").join("a.txt")).unwrap(),
        b"alpha"
    );
    assert!(down.join("project").join("empty").is_dir());

    // 끝난 항목 지우기
    transfers.clear(None);
    assert!(transfers.list().is_empty());
}

#[tokio::test]
async fn conflicts_are_asked_and_can_resume() {
    let f = connect().await;
    let sftp = f.manager.sftp(&f.id).await.unwrap();
    let (transfers, _) = manager();
    let data: Vec<u8> = (0..300_000u32).map(|i| (i % 251) as u8).collect();
    let file = f.local.join("data.bin");
    std::fs::write(&file, &data).unwrap();
    let target = server_path(&f.root, "/home/tester/data.bin");

    // 받는 쪽에 앞부분만 있다 → 이어 보낼 수 있다.
    std::fs::write(&target, &data[..100_000]).unwrap();
    let id = transfers.upload(
        "pane",
        sftp.clone(),
        &file.display().to_string(),
        "/home/tester",
    );
    let asked = transfers.wait_state(&id, TransferState::Conflict).await;
    let conflict = asked.conflict.unwrap();
    assert_eq!(conflict.path, "/home/tester/data.bin");
    assert_eq!(
        (conflict.source_size, conflict.target_size),
        (300_000, 100_000)
    );
    assert!(conflict.can_resume);
    transfers.resolve(&id, Resolution::Resume, false).unwrap();
    let done = transfers.wait_finished(&id).await;
    assert_eq!(done.state, TransferState::Done, "{:?}", done.error);
    assert_eq!(std::fs::read(&target).unwrap(), data);

    // 이름 바꿔 저장: 원래 파일은 그대로, "data (1).bin"이 생긴다.
    let id = transfers.upload(
        "pane",
        sftp.clone(),
        &file.display().to_string(),
        "/home/tester",
    );
    transfers.wait_state(&id, TransferState::Conflict).await;
    transfers.resolve(&id, Resolution::Rename, false).unwrap();
    assert_eq!(
        transfers.wait_finished(&id).await.state,
        TransferState::Done
    );
    assert_eq!(
        std::fs::read(server_path(&f.root, "/home/tester/data (1).bin")).unwrap(),
        data
    );

    // "모두 적용"으로 건너뛰기를 고르면 같은 큐의 다음 충돌은 묻지 않는다.
    let id = transfers.upload(
        "pane",
        sftp.clone(),
        &file.display().to_string(),
        "/home/tester",
    );
    let second = transfers.upload(
        "pane",
        sftp.clone(),
        &file.display().to_string(),
        "/home/tester",
    );
    transfers.wait_state(&id, TransferState::Conflict).await;
    transfers.resolve(&id, Resolution::Skip, true).unwrap();
    // 두 번째가 이미 물어보는 중이었으면 같은 답을 준다.
    if transfers
        .list()
        .iter()
        .any(|t| t.id == second && t.state == TransferState::Conflict)
    {
        transfers.resolve(&second, Resolution::Skip, false).unwrap();
    }
    assert_eq!(
        transfers.wait_finished(&id).await.state,
        TransferState::Done
    );
    assert_eq!(
        transfers.wait_finished(&second).await.state,
        TransferState::Done
    );

    // 묻는 중에 취소하면 끝난다.
    let id = transfers.upload(
        "pane",
        sftp.clone(),
        &file.display().to_string(),
        "/home/tester",
    );
    transfers.wait_state(&id, TransferState::Conflict).await;
    transfers.cancel(&id).unwrap();
    assert_eq!(
        transfers.wait_finished(&id).await.state,
        TransferState::Cancelled
    );
}

#[tokio::test]
async fn folder_with_many_files_is_sent_together_and_asks_once() {
    let f = connect().await;
    let sftp = f.manager.sftp(&f.id).await.unwrap();
    let (transfers, events) = manager();

    // build/{index.html, static/js/0..29.js, static/css/a.css}
    let build = f.local.join("build");
    std::fs::create_dir_all(build.join("static").join("js")).unwrap();
    std::fs::create_dir_all(build.join("static").join("css")).unwrap();
    std::fs::write(build.join("index.html"), b"<html>").unwrap();
    std::fs::write(build.join("static").join("css").join("a.css"), b"a{}").unwrap();
    for i in 0..30 {
        let body = vec![b'x'; 1000 + i * 3000];
        std::fs::write(build.join("static").join("js").join(format!("{i}.js")), body).unwrap();
    }
    let up = |t: &TransferManager| t.upload("pane", sftp.clone(), &build.display().to_string(), "/home/tester");

    let id = up(&transfers);
    let done = transfers.wait_finished(&id).await;
    assert_eq!(done.state, TransferState::Done, "{:?}", done.error);
    assert_eq!((done.files_done, done.files_total), (32, 32));
    assert_eq!(done.done_bytes, done.total_bytes);
    let uploaded = server_path(&f.root, "/home/tester/build");
    for i in 0..30 {
        let got = std::fs::read(uploaded.join("static").join("js").join(format!("{i}.js"))).unwrap();
        assert_eq!(got.len(), 1000 + i * 3000);
    }

    // 다시 올리면 이미 있는 파일마다 충돌이 나는데, 한 번에 하나씩만 묻는다.
    // 첫 질문에 "모두 덮어쓰기"로 답하면 나머지는 묻지 않는다.
    std::fs::write(build.join("index.html"), b"<html>v2").unwrap();
    events.lock().unwrap().clear();
    let id = up(&transfers);
    transfers.wait_state(&id, TransferState::Conflict).await;
    transfers.resolve(&id, Resolution::Overwrite, true).unwrap();
    let done = transfers.wait_finished(&id).await;
    assert_eq!(done.state, TransferState::Done, "{:?}", done.error);
    assert_eq!((done.files_done, done.files_total), (32, 32));
    assert_eq!(std::fs::read(uploaded.join("index.html")).unwrap(), b"<html>v2");
    // 묻는 동안에도 다른 파일은 계속 보내므로 진행 알림이 여럿일 수 있다. 질문(파일)으로 센다.
    let asked: std::collections::HashSet<String> = events
        .lock()
        .unwrap()
        .iter()
        .filter_map(|e| e.conflict.as_ref().map(|c| c.path.clone()))
        .collect();
    assert_eq!(asked.len(), 1, "{asked:?}");
}

#[tokio::test]
async fn cancelled_download_resumes_on_retry() {
    let f = connect().await;
    let sftp = f.manager.sftp(&f.id).await.unwrap();
    let (transfers, _) = manager();
    let data: Vec<u8> = (0..6_000_000u32).map(|i| (i % 253) as u8).collect();
    std::fs::write(server_path(&f.root, "/home/tester/big.bin"), &data).unwrap();

    let id = transfers.download(
        "pane",
        sftp.clone(),
        "/home/tester/big.bin",
        &f.local.display().to_string(),
    );
    // 조금 받은 뒤 취소한다.
    loop {
        let info = transfers.list().into_iter().find(|t| t.id == id).unwrap();
        if info.done_bytes > 0 || info.state == TransferState::Done {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    }
    transfers.cancel(&id).unwrap();
    let cancelled = transfers.wait_finished(&id).await;
    let local = f.local.join("big.bin");
    if cancelled.state == TransferState::Cancelled {
        assert!(std::fs::metadata(&local).unwrap().len() < data.len() as u64);
        // 다시 시도하면 받은 만큼은 이어 받는다.
        transfers.retry(&id, sftp.clone()).unwrap();
        let done = transfers.wait_finished(&id).await;
        assert_eq!(done.state, TransferState::Done, "{:?}", done.error);
    }
    assert_eq!(std::fs::read(&local).unwrap(), data);
}

#[tokio::test]
async fn edit_text_files_and_remove_legacy_shell_integration() {
    use super::text::{self, SaveOptions, SaveResult};
    let f = connect().await;
    let sftp = f.manager.sftp(&f.id).await.unwrap();
    let opts = |create_new, expected_modified, mode| SaveOptions {
        crlf: false,
        bom: false,
        expected_modified,
        create_new,
        mode,
    };

    // 붙여 넣은 내용(CRLF 섞임)으로 새 스크립트를 만들고 실행 권한을 준다.
    let path = "/home/tester/deploy.sh";
    let pasted = "#!/bin/sh\r\necho \"$HOME\" `date`\r\n\tindented\n";
    let saved = text::write(&sftp, None, path, pasted, opts(true, None, Some(0o755)))
        .await
        .unwrap();
    assert!(matches!(saved, SaveResult::Saved { .. }), "{saved:?}");
    let on_disk = std::fs::read(server_path(&f.root, path)).unwrap();
    assert_eq!(on_disk, b"#!/bin/sh\necho \"$HOME\" `date`\n\tindented\n");
    // 같은 이름으로 다시 새로 만들려고 하면 묻는다.
    let again = text::write(&sftp, None, path, "x", opts(true, None, None))
        .await
        .unwrap();
    assert_eq!(again, SaveResult::Exists);

    let opened = text::read(&sftp, path).await.unwrap();
    assert_eq!(
        opened.content,
        "#!/bin/sh\necho \"$HOME\" `date`\n\tindented\n"
    );
    assert!(!opened.crlf);
    assert_eq!(opened.permissions, Some(0o755));

    // CRLF·BOM 파일은 그 형식 그대로 저장한다.
    std::fs::write(
        server_path(&f.root, "/home/tester/win.txt"),
        "\u{feff}a\r\nb\r\n",
    )
    .unwrap();
    let win = text::read(&sftp, "/home/tester/win.txt").await.unwrap();
    assert_eq!(
        (win.content.as_str(), win.crlf, win.bom),
        ("a\nb\n", true, true)
    );
    let opts_win = SaveOptions {
        crlf: true,
        bom: true,
        expected_modified: win.modified,
        create_new: false,
        mode: None,
    };
    text::write(&sftp, None, "/home/tester/win.txt", "a\nb\nc\n", opts_win)
        .await
        .unwrap();
    assert_eq!(
        std::fs::read(server_path(&f.root, "/home/tester/win.txt")).unwrap(),
        "\u{feff}a\r\nb\r\nc\r\n".as_bytes()
    );

    // 연 뒤에 다른 곳에서 바뀌었으면 덮어쓰지 않는다.
    let stale = text::write(&sftp, None, path, "new", opts(false, Some(1), None))
        .await
        .unwrap();
    assert!(matches!(stale, SaveResult::Changed { .. }), "{stale:?}");

    // 바이너리는 열지 않는다.
    std::fs::write(server_path(&f.root, "/home/tester/bin.dat"), [0u8, 1, 2]).unwrap();
    assert!(text::read(&sftp, "/home/tester/bin.dat").await.is_err());

    // 예전 셸 연동: 설정 파일의 연동 줄과 스크립트, 빈 폴더를 지운다. 다른 줄은 그대로.
    let rc_line = "[ -f ~/.ssh-project/shell-integration.sh ] && . ~/.ssh-project/shell-integration.sh  # ssh-project shell integration";
    std::fs::write(
        server_path(&f.root, "/home/tester/.bashrc"),
        format!("alias ll='ls -l'\n{rc_line}\n"),
    )
    .unwrap();
    std::fs::write(
        server_path(&f.root, "/home/tester/.bash_profile"),
        format!("export PATH=$HOME/bin:$PATH\n{rc_line}\n"),
    )
    .unwrap();
    std::fs::create_dir_all(server_path(&f.root, "/home/tester/.ssh-project")).unwrap();
    std::fs::write(
        server_path(&f.root, "/home/tester/.ssh-project/shell-integration.sh"),
        "# old\n",
    )
    .unwrap();
    let removed = text::remove_legacy_integration(&sftp).await.unwrap();
    assert_eq!(
        removed,
        [
            ".bashrc",
            ".bash_profile",
            ".ssh-project/shell-integration.sh"
        ]
    );
    assert_eq!(
        std::fs::read_to_string(server_path(&f.root, "/home/tester/.bashrc")).unwrap(),
        "alias ll='ls -l'\n"
    );
    assert_eq!(
        std::fs::read_to_string(server_path(&f.root, "/home/tester/.bash_profile")).unwrap(),
        "export PATH=$HOME/bin:$PATH\n"
    );
    assert!(!server_path(&f.root, "/home/tester/.ssh-project").exists());
    // 없으면 아무것도 하지 않는다.
    assert!(
        text::remove_legacy_integration(&sftp)
            .await
            .unwrap()
            .is_empty()
    );
}

#[tokio::test]
async fn saving_swaps_the_file_in_one_step_and_keeps_its_permissions() {
    use super::text::{self, SaveOptions};
    let f = connect().await;
    let sftp = f.manager.sftp(&f.id).await.unwrap();
    let raw = f
        .manager
        .sftp_replacer(&f.id)
        .await
        .expect("테스트 서버는 posix-rename을 지원한다");
    let opts = |mode| SaveOptions {
        crlf: false,
        bom: false,
        expected_modified: None,
        create_new: false,
        mode,
    };

    let path = "/home/tester/app.conf";
    let on_disk = server_path(&f.root, path);
    std::fs::write(&on_disk, "old\n").unwrap();
    super::remote::chmod(&sftp, path, 0o640).await.unwrap();
    // 하드 링크는 바꿔치기 전 파일을 계속 가리키므로, 원본에 덮어썼는지 알 수 있다.
    let original = server_path(&f.root, "/home/tester/app.conf.original");
    std::fs::hard_link(&on_disk, &original).unwrap();

    text::write(&sftp, Some(&raw), path, "new\n", opts(None))
        .await
        .unwrap();
    assert_eq!(std::fs::read(&on_disk).unwrap(), b"new\n");
    assert_eq!(std::fs::read(&original).unwrap(), b"old\n");
    assert_eq!(
        text::read(&sftp, path).await.unwrap().permissions,
        Some(0o640)
    );

    // 저장할 때 고른 권한이 있으면 그 권한이 된다.
    text::write(&sftp, Some(&raw), path, "new\n", opts(Some(0o755)))
        .await
        .unwrap();
    assert_eq!(
        text::read(&sftp, path).await.unwrap().permissions,
        Some(0o755)
    );

    // 임시 파일이 남지 않는다.
    let leftovers: Vec<_> = std::fs::read_dir(on_disk.parent().unwrap())
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .filter(|name| name.ends_with(".tmp"))
        .collect();
    assert!(leftovers.is_empty(), "{leftovers:?}");

    // 바꿔치기를 못 하는 서버에서는 그 자리에 덮어쓴다 (하드 링크 쪽 내용도 바뀐다).
    std::fs::remove_file(&original).unwrap();
    std::fs::hard_link(&on_disk, &original).unwrap();
    text::write(&sftp, None, path, "in place\n", opts(None))
        .await
        .unwrap();
    assert_eq!(std::fs::read(&original).unwrap(), b"in place\n");
}
