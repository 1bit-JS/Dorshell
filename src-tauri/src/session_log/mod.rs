//! 세션 로그: 터미널 창에 나온 셸 출력을 파일로 남긴다.
//!
//! 기록은 연결이 아니라 창(프런트엔드의 pane ID)마다 둔다. 다시 연결하면 새 연결이 생기지만 같은 창이면
//! 같은 파일에 이어 쓰고, 끊긴 시각과 다시 연결된 시각을 한 줄씩 남긴다. 앱 밖으로 띄운 창도 연결은 그대로라
//! 따로 할 일이 없다.
//!
//! 셸 출력 루프는 받은 바이트를 넘기기만 하고, 변환과 파일 쓰기는 창마다 따로 도는 스레드가 맡는다.
//! 디스크가 느리거나 오류가 나도 터미널은 멈추지 않는다. 오류가 나면 그 창의 기록만 멈추고 한 번 알린다.

mod text;

use std::collections::{HashMap, HashSet};
use std::fs::{File, OpenOptions};
use std::io::{BufWriter, ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, SystemTime};

use anyhow::Context;
use chrono::{DateTime, Local};
use serde::{Deserialize, Serialize};
use tokio::sync::mpsc;

use text::TextLog;

/// 한 번에 모아 쓰는 최대 크기. 이보다 많이 쌓이면 중간에 한 번 쓴다.
const BATCH_BYTES: usize = 1024 * 1024;
/// 파일 이름에 넣는 세션 이름 길이 (글자 수).
const MAX_NAME_CHARS: usize = 80;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LogFormat {
    /// 제어 문자를 지운 글자만.
    Text,
    /// 받은 바이트 그대로 (다시 재생할 수 있다).
    Raw,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogOptions {
    /// 로그 폴더. 비우면 기본 폴더 (`문서\Dorshell\logs`).
    #[serde(default)]
    pub dir: Option<String>,
    /// 파일 이름에 쓸 세션 이름.
    pub name: String,
    pub format: LogFormat,
    /// 줄마다 시각을 붙인다 (글자만 형식에서만).
    #[serde(default)]
    pub timestamps: bool,
}

/// 창 하나의 기록 상태. 바뀔 때마다 모든 창에 알린다.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogState {
    pub key: String,
    /// 기록 중인 파일. 기록하지 않으면 `None`.
    pub path: Option<String>,
    /// 오류로 기록을 멈췄으면 그 이유.
    pub error: Option<String>,
}

/// 로그 폴더가 차지하는 용량 (이 앱이 만든 로그 파일만 센다).
#[derive(Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogUsage {
    pub dir: String,
    pub files: u64,
    pub bytes: u64,
}

type Notify = Arc<dyn Fn(LogState) + Send + Sync>;

/// 모든 창의 기록.
pub struct SessionLogs {
    panes: Mutex<HashMap<String, Arc<PaneLog>>>,
    default_dir: PathBuf,
    notify: Notify,
}

impl SessionLogs {
    pub fn new(default_dir: PathBuf, notify: impl Fn(LogState) + Send + Sync + 'static) -> Self {
        Self {
            panes: Mutex::default(),
            default_dir,
            notify: Arc::new(notify),
        }
    }

    pub fn default_dir(&self) -> &Path {
        &self.default_dir
    }

    /// 쓸 폴더. 비어 있으면 기본 폴더.
    pub fn dir(&self, dir: Option<&str>) -> PathBuf {
        match dir.map(str::trim).filter(|d| !d.is_empty()) {
            Some(dir) => PathBuf::from(dir),
            None => self.default_dir.clone(),
        }
    }

    /// 이 창의 기록. 없으면 만든다 (기록은 하지 않는 상태로). 셸 출력 루프가 접속할 때 받아 간다.
    pub fn pane(&self, key: &str) -> Arc<PaneLog> {
        self.panes
            .lock()
            .unwrap()
            .entry(key.to_string())
            .or_insert_with(|| {
                Arc::new(PaneLog {
                    key: key.to_string(),
                    inner: Mutex::default(),
                })
            })
            .clone()
    }

    /// 이 창의 기록을 시작한다. 이미 기록 중이면 그 파일을 그대로 쓴다.
    pub fn start(&self, key: &str, options: &LogOptions) -> anyhow::Result<LogState> {
        let pane = self.pane(key);
        let dir = self.dir(options.dir.as_deref());
        let (path, started) = pane.start(&dir, options, self.notify.clone(), Local::now())?;
        let state = LogState {
            key: key.to_string(),
            path: Some(path.display().to_string()),
            error: None,
        };
        if started {
            (self.notify)(state.clone());
        }
        Ok(state)
    }

    /// 이 창의 기록을 멈춘다. 다시 시작하면 새 파일에 쓴다.
    pub fn stop(&self, key: &str) {
        let pane = self.panes.lock().unwrap().get(key).cloned();
        if pane.is_some_and(|p| p.stop()) {
            (self.notify)(LogState {
                key: key.to_string(),
                path: None,
                error: None,
            });
        }
    }

    /// 창을 닫았다. 기록을 멈추고 잊는다.
    pub fn forget(&self, key: &str) {
        self.stop(key);
        self.panes.lock().unwrap().remove(key);
    }

    /// 지금 기록 중인 창들 (나중에 열린 창이 처음 상태를 알 때 쓴다).
    pub fn active(&self) -> Vec<LogState> {
        let panes = self.panes.lock().unwrap();
        panes
            .values()
            .filter_map(|p| {
                p.path().map(|path| LogState {
                    key: p.key.clone(),
                    path: Some(path.display().to_string()),
                    error: None,
                })
            })
            .collect()
    }

    fn active_paths(&self) -> Vec<PathBuf> {
        let panes = self.panes.lock().unwrap();
        panes.values().filter_map(|p| p.path()).collect()
    }

    /// 폴더의 로그 파일 수와 크기.
    pub fn usage(&self, dir: Option<&str>) -> anyhow::Result<LogUsage> {
        let dir = self.dir(dir);
        let mut usage = LogUsage {
            dir: dir.display().to_string(),
            ..LogUsage::default()
        };
        for (_, meta) in log_files(&dir)? {
            usage.files += 1;
            usage.bytes += meta.len();
        }
        Ok(usage)
    }

    /// `days`일보다 오래된 로그 파일을 지운다. 지운 파일 수를 돌려준다.
    /// 이 앱이 만든 이름의 파일만 지우고, 지금 기록 중인 파일은 건드리지 않는다.
    pub fn cleanup(&self, dir: Option<&str>, days: u32) -> anyhow::Result<u32> {
        if days == 0 {
            return Ok(0);
        }
        let dir = self.dir(dir);
        let cutoff = SystemTime::now() - Duration::from_secs(u64::from(days) * 24 * 60 * 60);
        let active = self.active_paths();
        let mut removed = 0;
        for (path, meta) in log_files(&dir)? {
            let old = meta.modified().is_ok_and(|t| t < cutoff);
            if old && !active.contains(&path) && std::fs::remove_file(&path).is_ok() {
                removed += 1;
            }
        }
        Ok(removed)
    }
}

/// 창 하나의 기록.
pub struct PaneLog {
    key: String,
    inner: Mutex<Inner>,
}

#[derive(Default)]
struct Inner {
    /// 지금 연결되어 있다.
    connected: bool,
    writer: Option<Writer>,
}

struct Writer {
    id: u64,
    tx: mpsc::UnboundedSender<Msg>,
    path: PathBuf,
    /// 이 파일에 기록하는 동안 연결된 적이 있다. 그 뒤에 다시 연결되면 표시 줄을 남긴다.
    seen_connection: bool,
}

enum Msg {
    Data(Vec<u8>),
    Marker(String),
}

static WRITER_IDS: AtomicU64 = AtomicU64::new(1);

/// 기록 중인 창들이 정해 둔 파일 경로. 파일은 출력이 처음 올 때 만들므로, 같은 초에 시작한 창끼리
/// 같은 이름을 고르지 않도록 쓰기 스레드가 끝날 때까지 여기에 둔다.
static RESERVED: Mutex<Option<HashSet<PathBuf>>> = Mutex::new(None);

fn release_path(path: &Path) {
    if let Some(set) = RESERVED.lock().unwrap().as_mut() {
        set.remove(path);
    }
}

fn time_text(at: DateTime<Local>) -> String {
    at.format("%Y-%m-%d %H:%M:%S").to_string()
}

impl PaneLog {
    /// 셸 출력. 기록하지 않으면 버린다.
    pub fn write(&self, data: &[u8]) {
        if data.is_empty() {
            return;
        }
        if let Some(writer) = &self.inner.lock().unwrap().writer {
            let _ = writer.tx.send(Msg::Data(data.to_vec()));
        }
    }

    /// 셸이 열렸다. 같은 파일에 기록하는 중에 다시 연결된 것이면 표시 줄을 남긴다.
    pub fn connected(&self) {
        let mut inner = self.inner.lock().unwrap();
        inner.connected = true;
        if let Some(writer) = &mut inner.writer {
            if writer.seen_connection {
                let time = time_text(Local::now());
                let _ = writer.tx.send(Msg::Marker(tr!(
                    "--- 다시 연결됨 ({{time}}) ---",
                    time = time
                )));
            }
            writer.seen_connection = true;
        }
    }

    /// 연결이 끝났다. `lost`: 셸이 끝나지 않았는데 끊겼다.
    pub fn disconnected(&self, lost: bool) {
        let mut inner = self.inner.lock().unwrap();
        inner.connected = false;
        if let Some(writer) = &inner.writer {
            let time = time_text(Local::now());
            let line = if lost {
                tr!("--- 연결이 끊겼습니다 ({{time}}) ---", time = time)
            } else {
                tr!("--- 연결 종료 ({{time}}) ---", time = time)
            };
            let _ = writer.tx.send(Msg::Marker(line));
        }
    }

    fn path(&self) -> Option<PathBuf> {
        self.inner
            .lock()
            .unwrap()
            .writer
            .as_ref()
            .map(|w| w.path.clone())
    }

    /// 기록을 시작한다. 새로 시작했으면 `true`와 함께 파일 경로를 돌려준다.
    /// 파일은 출력이 처음 올 때 만든다. 끝까지 출력이 없으면 만들지 않는다.
    fn start(
        self: &Arc<Self>,
        dir: &Path,
        options: &LogOptions,
        notify: Notify,
        now: DateTime<Local>,
    ) -> anyhow::Result<(PathBuf, bool)> {
        let mut inner = self.inner.lock().unwrap();
        if let Some(writer) = &inner.writer {
            return Ok((writer.path.clone(), false));
        }
        std::fs::create_dir_all(dir).with_context(|| {
            tr!(
                "로그 폴더를 만들 수 없습니다: {{path}}",
                path = dir.display()
            )
        })?;
        let path = reserve_log_path(dir, &options.name, options.format, now)?;
        let header = tr!(
            "=== Dorshell 세션 로그: {{name}} · {{time}} ===",
            name = options.name.trim(),
            time = time_text(now)
        );
        let converter = match options.format {
            LogFormat::Raw => Converter::Raw,
            LogFormat::Text => {
                Converter::Text(Box::new(TextLog::new(options.timestamps.then(|| {
                    Box::new(|| time_text(Local::now())) as Box<dyn Fn() -> String + Send>
                }))))
            }
        };
        let (tx, rx) = mpsc::unbounded_channel();
        let id = WRITER_IDS.fetch_add(1, Ordering::Relaxed);
        let pane = Arc::downgrade(self);
        let file = LazyFile {
            path: path.clone(),
            header,
            out: None,
        };
        if let Err(e) = std::thread::Builder::new()
            .name("session-log".into())
            .spawn(move || run_writer(file, rx, converter, pane, id, notify))
        {
            release_path(&path);
            return Err(e).context(tr!("로그 기록을 시작할 수 없습니다"));
        }
        inner.writer = Some(Writer {
            id,
            tx,
            path: path.clone(),
            seen_connection: inner.connected,
        });
        Ok((path, true))
    }

    /// 기록을 멈춘다. 기록 중이었으면 `true`. 남은 출력은 쓰기 스레드가 마저 쓰고 파일을 닫는다.
    fn stop(&self) -> bool {
        self.inner.lock().unwrap().writer.take().is_some()
    }
}

enum Converter {
    Text(Box<TextLog>),
    Raw,
}

impl Converter {
    fn handle(&mut self, msg: Msg, out: &mut Vec<u8>) {
        match (self, msg) {
            (Converter::Text(log), Msg::Data(data)) => log.feed(&data, out),
            (Converter::Text(log), Msg::Marker(line)) => log.marker(&line, out),
            (Converter::Raw, Msg::Data(data)) => out.extend_from_slice(&data),
            (Converter::Raw, Msg::Marker(line)) => {
                // 색·글자 상태를 처음으로 돌리고 새 줄에 쓴다.
                out.extend_from_slice(b"\x1b[0m\r\n");
                out.extend_from_slice(line.as_bytes());
                out.extend_from_slice(b"\r\n");
            }
        }
    }

    /// [`Self::handle`]와 같고, 셸 출력이 글자를 남겼으면 `content`를 켠다.
    fn handle_tracked(&mut self, msg: Msg, out: &mut Vec<u8>, content: &mut bool) {
        let data = matches!(msg, Msg::Data(_));
        let before = out.len();
        self.handle(msg, out);
        *content |= data && out.len() > before;
    }

    fn finish(&mut self, out: &mut Vec<u8>) {
        if let Converter::Text(log) = self {
            log.finish(out);
        }
    }
}

/// 처음 쓸 때 만드는 로그 파일. 만들 때 머리글을 먼저 쓴다.
struct LazyFile {
    path: PathBuf,
    header: String,
    out: Option<BufWriter<File>>,
}

impl LazyFile {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<()> {
        let out = match &mut self.out {
            Some(out) => out,
            None => {
                let file = OpenOptions::new()
                    .append(true)
                    .create(true)
                    .open(&self.path)?;
                let mut out = BufWriter::with_capacity(64 * 1024, file);
                out.write_all(self.header.as_bytes())?;
                out.write_all(b"\r\n")?;
                self.out.insert(out)
            }
        };
        out.write_all(bytes)
    }

    fn flush(&mut self) -> std::io::Result<()> {
        match &mut self.out {
            Some(out) => out.flush(),
            None => Ok(()),
        }
    }
}

fn run_writer(
    mut file: LazyFile,
    mut rx: mpsc::UnboundedReceiver<Msg>,
    mut converter: Converter,
    pane: Weak<PaneLog>,
    id: u64,
    notify: Notify,
) {
    let mut buf = Vec::new();
    // 셸 출력이 한 글자라도 남았다. 그전까지는 표시 줄(연결 끊김 등)만 모아 두고 파일을 만들지 않는다.
    let mut content = false;
    let result = (|| -> std::io::Result<()> {
        while let Some(msg) = rx.blocking_recv() {
            converter.handle_tracked(msg, &mut buf, &mut content);
            // 그사이 쌓인 것을 모아서 한 번에 쓴다.
            while let Ok(msg) = rx.try_recv() {
                converter.handle_tracked(msg, &mut buf, &mut content);
                if content && buf.len() >= BATCH_BYTES {
                    file.write(&buf)?;
                    buf.clear();
                }
            }
            if content {
                file.write(&buf)?;
                buf.clear();
                // 앱이 갑자기 끝나도 받은 만큼은 남도록 모을 것이 없으면 바로 내려 쓴다.
                file.flush()?;
            }
        }
        // 줄바꿈 없이 남은 글자(마지막 프롬프트 등).
        let before = buf.len();
        converter.finish(&mut buf);
        content |= buf.len() > before;
        if content {
            file.write(&buf)?;
            file.flush()?;
        }
        Ok(())
    })();
    release_path(&file.path);
    if let Err(e) = result
        && let Some(pane) = pane.upgrade()
    {
        let mut inner = pane.inner.lock().unwrap();
        if inner.writer.as_ref().is_some_and(|w| w.id == id) {
            inner.writer = None;
            drop(inner);
            notify(LogState {
                key: pane.key.clone(),
                path: None,
                error: Some(tr!(
                    "로그 파일에 쓰지 못해 기록을 멈췄습니다: {{error}}",
                    error = e
                )),
            });
        }
    }
}

/// 로그 파일 경로를 정해 둔다: `{세션 이름}_{YYYYMMDD-HHmmss}.log` (원본 형식은 `.raw.log`).
/// 같은 이름의 파일이 있거나 다른 창이 정해 두었으면 `_2`, `_3`을 붙인다. 파일은 아직 만들지 않는다.
fn reserve_log_path(
    dir: &Path,
    name: &str,
    format: LogFormat,
    now: DateTime<Local>,
) -> anyhow::Result<PathBuf> {
    let base = format!("{}_{}", file_stem(name), now.format("%Y%m%d-%H%M%S"));
    let ext = match format {
        LogFormat::Text => "log",
        LogFormat::Raw => "raw.log",
    };
    let mut reserved = RESERVED.lock().unwrap();
    let reserved = reserved.get_or_insert_with(HashSet::new);
    for n in 1..1000 {
        let file_name = if n == 1 {
            format!("{base}.{ext}")
        } else {
            format!("{base}_{n}.{ext}")
        };
        let path = dir.join(file_name);
        if !reserved.contains(&path) && !path.exists() {
            reserved.insert(path.clone());
            return Ok(path);
        }
    }
    anyhow::bail!(tr!(
        "로그 파일을 만들 수 없습니다: {{path}}",
        path = dir.join(base).display()
    ))
}

/// 파일 이름에 쓸 세션 이름. 쓸 수 없는 글자는 `_`로 바꾸고, `CON` 같은 예약된 이름은 앞에 `_`를 붙인다.
pub fn file_stem(name: &str) -> String {
    let short: String = name.trim().chars().take(MAX_NAME_CHARS).collect();
    let mut stem = crate::sftp::local::safe_file_name(&short);
    // Windows는 첫 점 앞 부분이 예약된 이름이면 확장자가 있어도 장치로 본다.
    let device = stem
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_uppercase();
    let reserved = matches!(device.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (device.len() == 4
            && (device.starts_with("COM") || device.starts_with("LPT"))
            && device.as_bytes()[3].is_ascii_digit());
    if reserved {
        stem.insert(0, '_');
    }
    stem
}

/// 이 앱이 만든 로그 파일 이름인지: `…_YYYYMMDD-HHmmss[_N].log` 또는 `.raw.log`.
fn is_log_file_name(name: &str) -> bool {
    let Some(stem) = name
        .strip_suffix(".raw.log")
        .or_else(|| name.strip_suffix(".log"))
    else {
        return false;
    };
    let stamped = |s: &str| {
        let b = s.as_bytes();
        b.len() > 16 && {
            let tail = &b[b.len() - 16..];
            tail[0] == b'_'
                && tail[1..9].iter().all(u8::is_ascii_digit)
                && tail[9] == b'-'
                && tail[10..].iter().all(u8::is_ascii_digit)
        }
    };
    if stamped(stem) {
        return true;
    }
    // 같은 초에 만든 파일에 붙인 `_2`, `_3`.
    match stem.rsplit_once('_') {
        Some((rest, n)) if !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()) => stamped(rest),
        _ => false,
    }
}

/// 폴더 안(하위 폴더 제외)의 로그 파일. 폴더가 없으면 빈 목록.
fn log_files(dir: &Path) -> anyhow::Result<Vec<(PathBuf, std::fs::Metadata)>> {
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => {
            return Err(e).with_context(|| {
                tr!(
                    "로그 폴더를 읽을 수 없습니다: {{path}}",
                    path = dir.display()
                )
            });
        }
    };
    Ok(entries
        .flatten()
        .filter(|e| e.file_name().to_str().is_some_and(is_log_file_name))
        .filter_map(|e| {
            let meta = e.metadata().ok()?;
            meta.is_file().then(|| (e.path(), meta))
        })
        .collect())
}

#[cfg(test)]
mod tests;
