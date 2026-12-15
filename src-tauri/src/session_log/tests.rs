use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

use super::*;

struct Fixture {
    dir: PathBuf,
    logs: SessionLogs,
    events: Arc<Mutex<Vec<LogState>>>,
}

impl Fixture {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("dorshell-log-{}", uuid::Uuid::new_v4()));
        let events = Arc::new(Mutex::new(Vec::new()));
        let sink = events.clone();
        let logs = SessionLogs::new(dir.clone(), move |state| sink.lock().unwrap().push(state));
        Self { dir, logs, events }
    }

    fn options(&self, format: LogFormat) -> LogOptions {
        LogOptions {
            dir: None,
            name: "web/prod".into(),
            format,
            timestamps: false,
        }
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

/// 쓰기 스레드가 따로 돌므로 내용이 원하는 모양이 될 때까지 기다린다.
fn wait_for(path: &str, done: impl Fn(&str) -> bool) -> String {
    let start = Instant::now();
    loop {
        let text = std::fs::read_to_string(path).unwrap_or_default();
        if done(&text) || start.elapsed() > Duration::from_secs(10) {
            return text;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
}

#[test]
fn file_stem_replaces_unsafe_names() {
    assert_eq!(file_stem("web/db: prod"), "web_db_ prod");
    assert_eq!(file_stem("  trailing. "), "trailing");
    assert_eq!(file_stem(""), "_");
    assert_eq!(file_stem("con"), "_con");
    assert_eq!(file_stem("CON.backup"), "_CON.backup");
    assert_eq!(file_stem("com1"), "_com1");
    assert_eq!(file_stem("console"), "console");
    assert_eq!(file_stem(&"가".repeat(200)).chars().count(), MAX_NAME_CHARS);
}

#[test]
fn only_names_made_by_the_app_count_as_logs() {
    assert!(is_log_file_name("web_20261215-140211.log"));
    assert!(is_log_file_name("web_20261215-140211.raw.log"));
    assert!(is_log_file_name("a_b_20261215-140211_3.log"));
    assert!(!is_log_file_name("_20261215-140211.log"));
    assert!(!is_log_file_name("server.log"));
    assert!(!is_log_file_name("web_20261215-1402.log"));
    assert!(!is_log_file_name("web_20261215-140211.txt"));
    assert!(!is_log_file_name("web_20261215-140211_.log"));
}

#[test]
fn records_output_and_reconnect_markers_in_one_file() {
    let f = Fixture::new();
    let pane = f.logs.pane("pane-1");
    let state = f.logs.start("pane-1", &f.options(LogFormat::Text)).unwrap();
    let path = state.path.clone().unwrap();
    assert!(path.contains("web_prod_"), "{path}");
    assert!(path.ends_with(".log") && !path.ends_with(".raw.log"));

    // 기록을 켠 뒤 처음 연결: 표시 줄 없음.
    pane.connected();
    pane.write(b"\x1b[32mhello\x1b[0m\r\n$ ");
    pane.disconnected(true);
    // 다시 연결: 새 연결이지만 같은 창이라 같은 파일에 이어 쓴다.
    pane.connected();
    pane.write(b"again\r\n");
    pane.disconnected(false);
    f.logs.stop("pane-1");

    let text = wait_for(&path, |t| t.contains("연결 종료"));
    let lines: Vec<&str> = text.split("\r\n").collect();
    assert!(
        lines[0].starts_with("=== Dorshell 세션 로그: web/prod · "),
        "{text}"
    );
    assert_eq!(lines[1], "hello");
    assert_eq!(lines[2], "$");
    assert!(lines[3].starts_with("--- 연결이 끊겼습니다 ("), "{text}");
    assert!(lines[4].starts_with("--- 다시 연결됨 ("), "{text}");
    assert_eq!(lines[5], "again");
    assert!(lines[6].starts_with("--- 연결 종료 ("), "{text}");

    let events = f.events.lock().unwrap().clone();
    assert_eq!(
        events,
        vec![
            LogState {
                key: "pane-1".into(),
                path: Some(path.clone()),
                error: None
            },
            LogState {
                key: "pane-1".into(),
                path: None,
                error: None
            },
        ]
    );
}

#[test]
fn starting_while_connected_marks_the_next_connection_as_a_reconnect() {
    let f = Fixture::new();
    let pane = f.logs.pane("p");
    pane.connected();
    let path = f
        .logs
        .start("p", &f.options(LogFormat::Text))
        .unwrap()
        .path
        .unwrap();
    pane.write(b"one\n");
    pane.disconnected(true);
    pane.connected();
    f.logs.stop("p");
    let text = wait_for(&path, |t| t.contains("다시 연결됨"));
    assert!(text.contains("one\r\n--- 연결이 끊겼습니다"), "{text}");
}

#[test]
fn starting_twice_keeps_the_same_file_and_restarting_makes_a_new_one() {
    let f = Fixture::new();
    let first = f.logs.start("p", &f.options(LogFormat::Text)).unwrap().path;
    let again = f.logs.start("p", &f.options(LogFormat::Text)).unwrap().path;
    assert_eq!(first, again);
    assert_eq!(f.events.lock().unwrap().len(), 1);
    f.logs.pane("p").write(b"x\n");
    f.logs.stop("p");
    let next = f.logs.start("p", &f.options(LogFormat::Text)).unwrap().path;
    assert_ne!(first, next);
    f.logs.forget("p");
    assert!(f.logs.active().is_empty());
}

#[test]
fn panes_started_in_the_same_second_get_their_own_files() {
    let f = Fixture::new();
    std::fs::create_dir_all(&f.dir).unwrap();
    let now = Local::now();
    // 아직 파일이 없어도 다른 창이 정해 둔 이름은 쓰지 않는다.
    let a = reserve_log_path(&f.dir, "same", LogFormat::Text, now).unwrap();
    let b = reserve_log_path(&f.dir, "same", LogFormat::Text, now).unwrap();
    let raw = reserve_log_path(&f.dir, "same", LogFormat::Raw, now).unwrap();
    assert_ne!(a, b);
    assert!(b.to_str().unwrap().ends_with("_2.log"));
    assert!(raw.to_str().unwrap().ends_with(".raw.log"));
    // 이미 있는 파일 이름도 쓰지 않는다.
    std::fs::write(f.dir.join(format!("other_{}.log", now.format("%Y%m%d-%H%M%S"))), b"").unwrap();
    let other = reserve_log_path(&f.dir, "other", LogFormat::Text, now).unwrap();
    assert!(other.to_str().unwrap().ends_with("_2.log"));
    for p in [&a, &b, &raw, &other] {
        assert!(is_log_file_name(p.file_name().unwrap().to_str().unwrap()));
        release_path(p);
    }
}

/// 기록을 켰다 꺼도 그사이 셸 출력이 없으면 파일을 만들지 않는다 (연결 표시 줄만 있어도 마찬가지).
#[test]
fn no_file_is_made_without_output() {
    let f = Fixture::new();
    let pane = f.logs.pane("p");
    pane.connected();
    let path = f.logs.start("p", &f.options(LogFormat::Text)).unwrap().path.unwrap();
    pane.write(b"\x1b[?2004h");
    pane.disconnected(true);
    pane.connected();
    f.logs.stop("p");
    wait_released(&path);
    assert!(!Path::new(&path).exists(), "{path}");
    assert!(f.dir.exists(), "폴더는 시작할 때 만든다");

    // 출력이 오면 그때 만들고, 그 앞의 표시 줄도 함께 남긴다.
    let path = f.logs.start("p", &f.options(LogFormat::Text)).unwrap().path.unwrap();
    pane.disconnected(true);
    pane.connected();
    pane.write(b"$ ls\r\n");
    f.logs.stop("p");
    let text = wait_for(&path, |t| t.contains("$ ls"));
    assert!(text.contains("다시 연결됨"), "{text}");
}

fn wait_released(path: &str) {
    let start = Instant::now();
    while RESERVED.lock().unwrap().as_ref().is_some_and(|s| s.contains(Path::new(path))) {
        assert!(start.elapsed() < Duration::from_secs(10), "쓰기 스레드가 끝나지 않았습니다");
        std::thread::sleep(Duration::from_millis(10));
    }
}

#[test]
fn raw_format_keeps_every_byte() {
    let f = Fixture::new();
    let pane = f.logs.pane("p");
    let path = f
        .logs
        .start("p", &f.options(LogFormat::Raw))
        .unwrap()
        .path
        .unwrap();
    assert!(path.ends_with(".raw.log"));
    pane.connected();
    pane.write(b"\x1b[31mred\x1b[0m\r50%\r100%\r\n");
    f.logs.stop("p");
    let text = wait_for(&path, |t| t.contains("100%"));
    assert!(
        text.ends_with("\x1b[31mred\x1b[0m\r50%\r100%\r\n"),
        "{text:?}"
    );
}

#[test]
fn timestamps_are_added_to_each_line() {
    let f = Fixture::new();
    let pane = f.logs.pane("p");
    let options = LogOptions {
        timestamps: true,
        ..f.options(LogFormat::Text)
    };
    let path = f.logs.start("p", &options).unwrap().path.unwrap();
    pane.write(b"stamped\n");
    f.logs.stop("p");
    let text = wait_for(&path, |t| t.contains("stamped"));
    let line = text.split("\r\n").nth(1).unwrap();
    // [YYYY-MM-DD HH:MM:SS] stamped
    assert_eq!(line.len(), "[2026-12-15 14:02:11] stamped".len(), "{line}");
    assert!(
        line.starts_with('[') && line.ends_with("] stamped"),
        "{line}"
    );
}

/// `seq 1 100000`만큼 출력해도 빠지는 줄 없이 남는다.
#[test]
fn large_output_is_written_completely() {
    let f = Fixture::new();
    let pane = f.logs.pane("p");
    let path = f
        .logs
        .start("p", &f.options(LogFormat::Text))
        .unwrap()
        .path
        .unwrap();
    let all: Vec<u8> = (1..=100_000)
        .flat_map(|n| format!("{n}\r\n").into_bytes())
        .collect();
    let started = Instant::now();
    // 셸 출력처럼 크기가 제각각인 덩어리로 나눠 보낸다.
    for chunk in all.chunks(4093) {
        pane.write(chunk);
    }
    // 넘기는 쪽은 디스크를 기다리지 않는다.
    assert!(
        started.elapsed() < Duration::from_secs(2),
        "{:?}",
        started.elapsed()
    );
    f.logs.stop("p");
    let text = wait_for(&path, |t| t.ends_with("100000\r\n"));
    let numbers: Vec<&str> = text
        .split("\r\n")
        .skip(1)
        .filter(|l| !l.is_empty())
        .collect();
    assert_eq!(numbers.len(), 100_000);
    assert_eq!(numbers[0], "1");
    assert_eq!(numbers[99_999], "100000");
}

#[test]
fn usage_and_cleanup_only_touch_log_files() {
    let f = Fixture::new();
    std::fs::create_dir_all(&f.dir).unwrap();
    let old = SystemTime::now() - Duration::from_secs(10 * 24 * 60 * 60);
    let make = |name: &str, age: SystemTime| {
        let path = f.dir.join(name);
        std::fs::write(&path, b"12345").unwrap();
        File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(age)
            .unwrap();
        path
    };
    let old_log = make("a_20261201-000000.log", old);
    let new_log = make("b_20261215-000000.raw.log", SystemTime::now());
    let other = make("server.log", old);
    // 기록 중인 파일은 오래됐어도 지우지 않는다.
    let active = f
        .logs
        .start("p", &f.options(LogFormat::Text))
        .unwrap()
        .path
        .unwrap();
    f.logs.pane("p").write(b"out\n");
    wait_for(&active, |t| t.contains("out"));
    File::options()
        .write(true)
        .open(&active)
        .unwrap()
        .set_modified(old)
        .unwrap();

    let usage = f.logs.usage(None).unwrap();
    assert_eq!(usage.files, 3);
    assert!(usage.bytes >= 10);

    assert_eq!(f.logs.cleanup(None, 0).unwrap(), 0);
    assert_eq!(f.logs.cleanup(None, 7).unwrap(), 1);
    assert!(!old_log.exists());
    assert!(new_log.exists() && other.exists() && Path::new(&active).exists());
    f.logs.stop("p");

    // 없는 폴더는 비어 있는 것으로 본다.
    let missing = f.dir.join("missing");
    assert_eq!(f.logs.usage(missing.to_str()).unwrap().files, 0);
    assert_eq!(f.logs.cleanup(missing.to_str(), 7).unwrap(), 0);
}

#[test]
fn folder_that_cannot_be_made_is_an_error() {
    let f = Fixture::new();
    std::fs::create_dir_all(&f.dir).unwrap();
    let blocker = f.dir.join("file");
    std::fs::write(&blocker, b"").unwrap();
    let options = LogOptions {
        dir: Some(blocker.join("logs").display().to_string()),
        ..f.options(LogFormat::Text)
    };
    assert!(f.logs.start("p", &options).is_err());
    assert!(f.logs.active().is_empty());
    assert!(f.events.lock().unwrap().is_empty());
}
