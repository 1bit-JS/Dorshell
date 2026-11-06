//! 업로드·다운로드 전송 큐.
//!
//! 항목(파일 또는 폴더) 하나가 전송 하나다. 폴더는 하위 폴더를 먼저 만들고,
//! 안의 파일을 [`PARALLEL_FILES`]개씩 함께 보낸다 (작은 파일이 많으면 왕복 시간이 대부분이라서).
//! 전송은 동시에 [`MAX_CONCURRENT`]개까지 돌리고, 나머지는 기다린다.
//! 받는 쪽에 같은 이름이 있으면 사용자에게 물어본다 ([`Resolution`]).
//! 상태가 바뀔 때마다 [`Emit`]으로 [`TransferInfo`]를 알린다.

use std::collections::HashMap;
use std::io::SeekFrom;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use anyhow::{Context, bail};
use futures::TryStreamExt;
use russh_sftp::client::SftpSession;
use russh_sftp::client::fs::Metadata;
use russh_sftp::protocol::OpenFlags;
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncSeekExt, AsyncWrite, AsyncWriteExt};
use tokio::sync::{Semaphore, oneshot};

use super::{local, numbered_name, remote};

pub const MAX_CONCURRENT: usize = 6;
/// 폴더 하나를 보낼 때 함께 보내는 파일 수. 작은 파일은 열고 닫는 왕복이 대부분이라 많이 겹칠수록 빠르다
/// (30ms 왕복에서 4KB 파일 1000개: 16개씩 11초, 64개씩 3초).
const PARALLEL_FILES: usize = 64;
const CHUNK: usize = 256 * 1024;
/// 진행률 알림 간격. 너무 자주 보내면 화면이 바빠진다.
const EMIT_INTERVAL: Duration = Duration::from_millis(150);
const SPEED_WINDOW: Duration = Duration::from_millis(700);

#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Direction {
    Upload,
    Download,
}

#[derive(Serialize, Debug, Clone, Copy, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum TransferState {
    Queued,
    Running,
    /// 같은 이름이 있어 사용자의 답을 기다린다.
    Conflict,
    Done,
    Failed,
    Cancelled,
}

impl TransferState {
    fn finished(self) -> bool {
        matches!(self, Self::Done | Self::Failed | Self::Cancelled)
    }
}

/// 같은 이름이 있을 때 어떻게 할지.
#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Resolution {
    Overwrite,
    Skip,
    /// "이름 (1).확장자"로 따로 저장한다.
    Rename,
    /// 받는 쪽 파일이 더 작으면 그 뒤부터 이어서 보낸다. 같으면 건너뛴다.
    Resume,
    Cancel,
}

/// 받는 쪽에 이미 있는 파일.
#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Conflict {
    pub path: String,
    pub source_size: u64,
    pub target_size: u64,
    pub target_modified: Option<u64>,
    /// 받는 쪽이 더 작아서 이어 보낼 수 있다.
    pub can_resume: bool,
}

/// 화면에 보여 줄 전송 하나의 상태.
#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TransferInfo {
    pub id: String,
    /// 이 전송을 시작한 창 (프런트엔드가 정한 값). 다시 시도할 때 그 창의 연결을 쓴다.
    pub owner: String,
    pub direction: Direction,
    pub name: String,
    pub local_path: String,
    pub remote_path: String,
    pub is_dir: bool,
    pub state: TransferState,
    pub total_bytes: u64,
    pub done_bytes: u64,
    pub files_total: u32,
    pub files_done: u32,
    /// 폴더를 보낼 때 지금 보내는 파일 (상대 경로).
    pub current: Option<String>,
    pub bytes_per_sec: u64,
    pub error: Option<String>,
    pub conflict: Option<Conflict>,
}

pub type Emit = Arc<dyn Fn(&TransferInfo) + Send + Sync>;

struct Job {
    info: Mutex<TransferInfo>,
    sftp: Mutex<Arc<SftpSession>>,
    cancel: AtomicBool,
    /// 이 전송 안에서 충돌이 나면 묻지 않고 쓸 답 ("모두 적용" 또는 다시 시도할 때의 이어 보내기).
    policy: Mutex<Option<Resolution>>,
    answer: Mutex<Option<oneshot::Sender<(Resolution, bool)>>>,
    /// 파일을 함께 보내다 충돌이 여럿 나도 한 번에 하나씩 묻는다.
    asking: tokio::sync::Mutex<()>,
    progress: Mutex<Progress>,
}

struct Progress {
    last_emit: Instant,
    window_start: Instant,
    window_bytes: u64,
}

impl Job {
    fn snapshot(&self) -> TransferInfo {
        self.info.lock().unwrap().clone()
    }

    fn update(&self, f: impl FnOnce(&mut TransferInfo)) -> TransferInfo {
        let mut info = self.info.lock().unwrap();
        f(&mut info);
        info.clone()
    }

    fn cancelled(&self) -> bool {
        self.cancel.load(Ordering::Relaxed)
    }
}

/// 사용자가 취소했다.
#[derive(Debug)]
struct Cancelled;

impl std::fmt::Display for Cancelled {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&tr!("취소했습니다"))
    }
}

impl std::error::Error for Cancelled {}

/// 보낼 항목 하나 (폴더 안의 상대 경로).
struct Item {
    rel: Vec<String>,
    dir: bool,
    size: u64,
}

struct Inner {
    jobs: Mutex<Vec<Arc<Job>>>,
    permits: Arc<Semaphore>,
    /// "모든 충돌에 적용"으로 고른 답. 큐가 비면 잊는다.
    global_policy: Mutex<Option<Resolution>>,
    emit: Emit,
}

#[derive(Clone)]
pub struct TransferManager {
    inner: Arc<Inner>,
}

impl TransferManager {
    pub fn new(emit: Emit) -> Self {
        Self {
            inner: Arc::new(Inner {
                jobs: Mutex::default(),
                permits: Arc::new(Semaphore::new(MAX_CONCURRENT)),
                global_policy: Mutex::default(),
                emit,
            }),
        }
    }

    pub fn list(&self) -> Vec<TransferInfo> {
        self.inner
            .jobs
            .lock()
            .unwrap()
            .iter()
            .map(|j| j.snapshot())
            .collect()
    }

    fn job(&self, id: &str) -> anyhow::Result<Arc<Job>> {
        self.inner
            .jobs
            .lock()
            .unwrap()
            .iter()
            .find(|j| j.info.lock().unwrap().id == id)
            .cloned()
            .context(tr!("전송 항목을 찾을 수 없습니다"))
    }

    /// 내 PC의 파일·폴더를 원격 폴더로 올린다.
    pub fn upload(
        &self,
        owner: &str,
        sftp: Arc<SftpSession>,
        local_path: &str,
        remote_dir: &str,
    ) -> String {
        let name = Path::new(local_path)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| local_path.to_string());
        let remote_path = remote::join(remote_dir, &name);
        self.enqueue(
            owner,
            Direction::Upload,
            sftp,
            name,
            local_path.into(),
            remote_path,
        )
    }

    /// 원격 파일·폴더를 내 PC의 폴더로 내려받는다.
    pub fn download(
        &self,
        owner: &str,
        sftp: Arc<SftpSession>,
        remote_path: &str,
        local_dir: &str,
    ) -> String {
        let name = remote::file_name(remote_path).to_string();
        let local_path = Path::new(local_dir).join(local::safe_file_name(&name));
        self.enqueue(
            owner,
            Direction::Download,
            sftp,
            name,
            local_path.display().to_string(),
            remote_path.into(),
        )
    }

    fn enqueue(
        &self,
        owner: &str,
        direction: Direction,
        sftp: Arc<SftpSession>,
        name: String,
        local_path: String,
        remote_path: String,
    ) -> String {
        let id = uuid::Uuid::new_v4().to_string();
        let now = Instant::now();
        let job = Arc::new(Job {
            info: Mutex::new(TransferInfo {
                id: id.clone(),
                owner: owner.into(),
                direction,
                name,
                local_path,
                remote_path,
                is_dir: false,
                state: TransferState::Queued,
                total_bytes: 0,
                done_bytes: 0,
                files_total: 0,
                files_done: 0,
                current: None,
                bytes_per_sec: 0,
                error: None,
                conflict: None,
            }),
            sftp: Mutex::new(sftp),
            cancel: AtomicBool::new(false),
            policy: Mutex::default(),
            answer: Mutex::default(),
            asking: tokio::sync::Mutex::default(),
            progress: Mutex::new(Progress {
                last_emit: now,
                window_start: now,
                window_bytes: 0,
            }),
        });
        self.inner.jobs.lock().unwrap().push(job.clone());
        (self.inner.emit)(&job.snapshot());
        tokio::spawn(run(self.inner.clone(), job));
        id
    }

    pub fn cancel(&self, id: &str) -> anyhow::Result<()> {
        let job = self.job(id)?;
        job.cancel.store(true, Ordering::Relaxed);
        // 답을 기다리던 중이면 깨운다.
        if let Some(tx) = job.answer.lock().unwrap().take() {
            let _ = tx.send((Resolution::Cancel, false));
        }
        Ok(())
    }

    /// 실패하거나 취소한 전송을 다시 시작한다. 받는 쪽에 이미 받은 만큼은 이어서 보낸다.
    pub fn retry(&self, id: &str, sftp: Arc<SftpSession>) -> anyhow::Result<()> {
        let job = self.job(id)?;
        let info = job.snapshot();
        if !matches!(info.state, TransferState::Failed | TransferState::Cancelled) {
            bail!(tr!("진행 중인 전송은 다시 시작할 수 없습니다"));
        }
        *job.sftp.lock().unwrap() = sftp;
        *job.policy.lock().unwrap() = Some(Resolution::Resume);
        job.cancel.store(false, Ordering::Relaxed);
        let info = job.update(|i| {
            i.state = TransferState::Queued;
            i.done_bytes = 0;
            i.files_done = 0;
            i.error = None;
            i.current = None;
            i.bytes_per_sec = 0;
        });
        (self.inner.emit)(&info);
        tokio::spawn(run(self.inner.clone(), job));
        Ok(())
    }

    pub fn resolve(&self, id: &str, resolution: Resolution, apply_all: bool) -> anyhow::Result<()> {
        let job = self.job(id)?;
        let tx = job
            .answer
            .lock()
            .unwrap()
            .take()
            .context(tr!("답을 기다리는 전송이 아닙니다"))?;
        let _ = tx.send((resolution, apply_all));
        Ok(())
    }

    /// 끝난 전송을 목록에서 지운다. `ids`가 없으면 완료·취소된 것을 모두 지운다 (실패는 남긴다).
    pub fn clear(&self, ids: Option<Vec<String>>) {
        self.inner.jobs.lock().unwrap().retain(|j| {
            let info = j.info.lock().unwrap();
            match &ids {
                Some(ids) => !(info.state.finished() && ids.contains(&info.id)),
                None => !matches!(info.state, TransferState::Done | TransferState::Cancelled),
            }
        });
    }
}

async fn run(inner: Arc<Inner>, job: Arc<Job>) {
    let permit = inner.permits.clone().acquire_owned().await;
    let result = if job.cancelled() {
        Err(Cancelled.into())
    } else {
        let info = job.update(|i| i.state = TransferState::Running);
        (inner.emit)(&info);
        execute(&inner, &job).await
    };
    drop(permit);

    let info = job.update(|i| {
        i.bytes_per_sec = 0;
        i.current = None;
        i.conflict = None;
        match result {
            Ok(()) => i.state = TransferState::Done,
            Err(e) if e.downcast_ref::<Cancelled>().is_some() => i.state = TransferState::Cancelled,
            Err(e) => {
                i.state = TransferState::Failed;
                i.error = Some(format!("{e:#}"));
            }
        }
    });
    (inner.emit)(&info);

    // 모든 전송이 끝나면 "모든 충돌에 적용"으로 고른 답을 잊는다.
    let idle = inner
        .jobs
        .lock()
        .unwrap()
        .iter()
        .all(|j| j.info.lock().unwrap().state.finished());
    if idle {
        *inner.global_policy.lock().unwrap() = None;
    }
}

async fn execute(inner: &Inner, job: &Job) -> anyhow::Result<()> {
    let sftp = job.sftp.lock().unwrap().clone();
    let info = job.snapshot();
    let items = match info.direction {
        Direction::Upload => plan_local(Path::new(&info.local_path))?,
        Direction::Download => plan_remote(&sftp, &info.remote_path).await?,
    };
    let is_dir = items.first().is_some_and(|i| i.rel.is_empty() && i.dir);
    let files: Vec<&Item> = items.iter().filter(|i| !i.dir).collect();
    let total: u64 = files.iter().map(|i| i.size).sum();
    let info = job.update(|i| {
        i.is_dir = is_dir;
        i.total_bytes = total;
        i.files_total = files.len() as u32;
    });
    (inner.emit)(&info);

    let local_of = |item: &Item| {
        item.rel
            .iter()
            .fold(PathBuf::from(&info.local_path), |p, part| {
                p.join(local::safe_file_name(part))
            })
    };
    let remote_of = |item: &Item| {
        item.rel
            .iter()
            .fold(info.remote_path.clone(), |p, part| remote::join(&p, part))
    };

    // 폴더를 먼저 만든다 (목록에서 위 폴더가 언제나 먼저 나온다).
    // 올릴 때는 받는 쪽에 무엇이 있는지 폴더마다 한 번만 읽어 두고, 파일마다 따로 묻지 않는다.
    let mut existing: Option<Existing> = None;
    if is_dir && info.direction == Direction::Upload {
        let mut known = Existing::default();
        for item in items.iter().filter(|i| i.dir) {
            if job.cancelled() {
                return Err(Cancelled.into());
            }
            prepare_remote_dir(&sftp, &remote_of(item), item.rel.is_empty(), &mut known).await?;
        }
        existing = Some(known);
    } else {
        for item in items.iter().filter(|i| i.dir) {
            let local = local_of(item);
            std::fs::create_dir_all(&local)
                .with_context(|| tr!("{{local}} 폴더를 만들 수 없습니다", local = local.display()))?;
        }
    }

    let existing = existing.as_ref();
    futures::stream::iter(files.iter().map(Ok::<_, anyhow::Error>))
        .try_for_each_concurrent(PARALLEL_FILES, |item| {
            let (local, remote) = (local_of(item), remote_of(item));
            let sftp = &sftp;
            async move {
                if job.cancelled() {
                    return Err(Cancelled.into());
                }
                // 함께 보내는 중에는 가장 최근에 시작한 파일을 보여 준다.
                let current = (!item.rel.is_empty()).then(|| item.rel.join("/"));
                let info = job.update(|i| i.current = current);
                (inner.emit)(&info);
                transfer_file(
                    inner,
                    job,
                    sftp,
                    info.direction,
                    &local,
                    &remote,
                    item.size,
                    existing,
                )
                .await?;
                let info = job.update(|i| i.files_done += 1);
                (inner.emit)(&info);
                Ok(())
            }
        })
        .await
}

/// 올리는 폴더 안에서 받는 쪽에 이미 있는 항목 (원격 전체 경로 → 정보).
/// 새로 만든 폴더 안은 비어 있으니 읽지 않는다.
#[derive(Default)]
struct Existing {
    entries: HashMap<String, Metadata>,
    /// 이번에 새로 만든 폴더.
    created: std::collections::HashSet<String>,
}

/// 올릴 폴더 하나를 받는 쪽에 준비한다. 없으면 만들고, 있으면 안에 무엇이 있는지 읽어 둔다.
async fn prepare_remote_dir(
    sftp: &SftpSession,
    path: &str,
    root: bool,
    known: &mut Existing,
) -> anyhow::Result<()> {
    let parent_created = remote::parent(path).is_some_and(|p| known.created.contains(&p));
    let meta = if parent_created {
        None
    } else if root {
        remote::stat(sftp, path).await
    } else {
        match known.entries.get(path) {
            // 링크는 가리키는 대상을 본다.
            Some(m) if !remote::is_dir(m) && !remote::is_file(m) => remote::stat(sftp, path).await,
            other => other.cloned(),
        }
    };
    match meta {
        Some(m) if remote::is_dir(&m) => {
            for entry in sftp
                .read_dir(path)
                .await
                .with_context(|| tr!("{{path}} 폴더를 읽을 수 없습니다", path = path))?
            {
                let name = entry.file_name();
                if name != "." && name != ".." {
                    known.entries.insert(remote::join(path, &name), entry.metadata());
                }
            }
        }
        Some(_) => bail!(tr!("{{path}}: 같은 이름의 파일이 있어 폴더를 만들 수 없습니다", path = path)),
        None => {
            remote::mkdir(sftp, path).await?;
            known.created.insert(path.to_string());
        }
    }
    Ok(())
}

/// 올릴 항목 목록. 첫 항목이 맨 위 (폴더면 `dir`, 파일이면 그 파일).
fn plan_local(path: &Path) -> anyhow::Result<Vec<Item>> {
    let meta = std::fs::metadata(path)
        .with_context(|| tr!("{{path}}을(를) 찾을 수 없습니다", path = path.display()))?;
    let mut items = Vec::new();
    if meta.is_dir() {
        items.push(Item {
            rel: vec![],
            dir: true,
            size: 0,
        });
        walk_local(path, &mut vec![], &mut items)?;
    } else {
        items.push(Item {
            rel: vec![],
            dir: false,
            size: meta.len(),
        });
    }
    Ok(items)
}

fn walk_local(dir: &Path, rel: &mut Vec<String>, items: &mut Vec<Item>) -> anyhow::Result<()> {
    let mut entries: Vec<_> = std::fs::read_dir(dir)
        .with_context(|| tr!("{{dir}} 폴더를 읽을 수 없습니다", dir = dir.display()))?
        .filter_map(Result::ok)
        .collect();
    entries.sort_by_key(|e| e.file_name());
    for entry in entries {
        let name = entry.file_name().to_string_lossy().into_owned();
        let Ok(meta) = std::fs::metadata(entry.path()) else {
            continue;
        };
        rel.push(name);
        if meta.is_dir() {
            items.push(Item {
                rel: rel.clone(),
                dir: true,
                size: 0,
            });
            walk_local(&entry.path(), rel, items)?;
        } else if meta.is_file() {
            items.push(Item {
                rel: rel.clone(),
                dir: false,
                size: meta.len(),
            });
        }
        rel.pop();
    }
    Ok(())
}

async fn plan_remote(sftp: &SftpSession, path: &str) -> anyhow::Result<Vec<Item>> {
    let meta = remote::stat(sftp, path)
        .await
        .with_context(|| tr!("{{path}}을(를) 찾을 수 없습니다", path = path))?;
    let mut items = Vec::new();
    if remote::is_dir(&meta) {
        items.push(Item {
            rel: vec![],
            dir: true,
            size: 0,
        });
        // 재귀 대신 쌓아 두고 차례로 연다.
        let mut stack = vec![(path.to_string(), Vec::<String>::new())];
        while let Some((dir, rel)) = stack.pop() {
            let mut entries: Vec<_> = sftp
                .read_dir(dir.as_str())
                .await
                .with_context(|| tr!("{{dir}} 폴더를 읽을 수 없습니다", dir = dir))?
                .collect();
            entries.sort_by_key(|e| e.file_name());
            for entry in entries {
                let name = entry.file_name();
                if name == "." || name == ".." {
                    continue;
                }
                let full = remote::join(&dir, &name);
                let mut child = rel.clone();
                child.push(name);
                let lmeta = entry.metadata();
                if remote::is_dir(&lmeta) {
                    items.push(Item {
                        rel: child.clone(),
                        dir: true,
                        size: 0,
                    });
                    stack.push((full, child));
                } else if remote::is_file(&lmeta) {
                    items.push(Item {
                        rel: child,
                        dir: false,
                        size: lmeta.size.unwrap_or(0),
                    });
                } else if let Some(target) = remote::stat(sftp, &full).await
                    && remote::is_file(&target)
                {
                    // 파일을 가리키는 링크는 내용을 받는다. 폴더 링크는 따라가지 않는다 (순환 방지).
                    items.push(Item {
                        rel: child,
                        dir: false,
                        size: target.size.unwrap_or(0),
                    });
                }
            }
        }
    } else {
        items.push(Item {
            rel: vec![],
            dir: false,
            size: meta.size.unwrap_or(0),
        });
    }
    Ok(items)
}

/// 받는 쪽에 이미 있는 파일의 크기와 수정 시각. 없으면 `None`.
async fn target_info(
    sftp: &SftpSession,
    direction: Direction,
    local: &Path,
    remote: &str,
    existing: Option<&Existing>,
) -> Option<(u64, Option<u64>)> {
    match direction {
        Direction::Upload => {
            let meta = match existing {
                // 폴더를 읽어 둔 목록에 없으면 없는 것이다. 링크면 대상을 따로 본다.
                Some(known) => match known.entries.get(remote) {
                    None => return None,
                    Some(m) if remote::is_file(m) || remote::is_dir(m) => m.clone(),
                    Some(_) => remote::stat(sftp, remote).await?,
                },
                None => remote::stat(sftp, remote).await?,
            };
            Some((meta.size.unwrap_or(0), meta.mtime.map(u64::from)))
        }
        Direction::Download => {
            let meta = std::fs::metadata(local).ok()?;
            let modified = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs());
            Some((meta.len(), modified))
        }
    }
}

/// 충돌을 어떻게 처리할지. 정해 둔 답이 없으면 사용자에게 묻는다.
async fn decide(inner: &Inner, job: &Job, conflict: Conflict) -> anyhow::Result<Resolution> {
    // 앞의 질문에 "모두 적용"으로 답했으면 그 답을 쓴다.
    let _asking = job.asking.lock().await;
    let preset = *job.policy.lock().unwrap();
    if let Some(r) = preset.or(*inner.global_policy.lock().unwrap()) {
        return Ok(r);
    }
    let (tx, rx) = oneshot::channel();
    *job.answer.lock().unwrap() = Some(tx);
    // 답을 기다리는 사이 취소됐으면 바로 끝낸다.
    if job.cancelled() {
        job.answer.lock().unwrap().take();
        return Err(Cancelled.into());
    }
    let info = job.update(|i| {
        i.state = TransferState::Conflict;
        i.conflict = Some(conflict);
        i.bytes_per_sec = 0;
    });
    (inner.emit)(&info);
    let (resolution, apply_all) = rx.await.unwrap_or((Resolution::Cancel, false));
    let info = job.update(|i| {
        i.state = TransferState::Running;
        i.conflict = None;
    });
    (inner.emit)(&info);
    if resolution == Resolution::Cancel {
        return Err(Cancelled.into());
    }
    if apply_all {
        *job.policy.lock().unwrap() = Some(resolution);
        *inner.global_policy.lock().unwrap() = Some(resolution);
    }
    Ok(resolution)
}

async fn transfer_file(
    inner: &Inner,
    job: &Job,
    sftp: &SftpSession,
    direction: Direction,
    local: &Path,
    remote: &str,
    size: u64,
    existing: Option<&Existing>,
) -> anyhow::Result<()> {
    let (mut local, mut remote) = (local.to_path_buf(), remote.to_string());
    let mut offset = 0;
    if let Some((target_size, target_modified)) =
        target_info(sftp, direction, &local, &remote, existing).await
    {
        let conflict = Conflict {
            path: match direction {
                Direction::Upload => remote.clone(),
                Direction::Download => local.display().to_string(),
            },
            source_size: size,
            target_size,
            target_modified,
            can_resume: target_size < size,
        };
        match decide(inner, job, conflict).await? {
            Resolution::Overwrite => {}
            Resolution::Skip => return skip(inner, job, size),
            Resolution::Resume if target_size == size => return skip(inner, job, size),
            Resolution::Resume if target_size < size => offset = target_size,
            // 받는 쪽이 더 크면 이어 보낼 수 없으니 덮어쓴다.
            Resolution::Resume => {}
            Resolution::Rename => match direction {
                Direction::Upload => remote = free_remote_name(sftp, &remote).await,
                Direction::Download => local = free_local_name(&local),
            },
            Resolution::Cancel => return Err(Cancelled.into()),
        }
    }
    if offset > 0 {
        add_progress(inner, job, offset);
    }

    match direction {
        Direction::Upload => {
            let mut src = tokio::fs::File::open(&local)
                .await
                .with_context(|| tr!("{{local}}을(를) 열 수 없습니다", local = local.display()))?;
            let mut dst = if offset > 0 {
                let mut f = sftp
                    .open_with_flags(remote.as_str(), OpenFlags::WRITE)
                    .await
                    .with_context(|| tr!("{{remote}}에 쓸 수 없습니다", remote = remote))?;
                f.seek(SeekFrom::Start(offset)).await?;
                f
            } else {
                sftp.create(remote.as_str())
                    .await
                    .with_context(|| tr!("{{remote}}에 쓸 수 없습니다", remote = remote))?
            };
            src.seek(SeekFrom::Start(offset)).await?;
            copy(inner, job, &mut src, &mut dst).await?;
            dst.shutdown().await?;
        }
        Direction::Download => {
            let mut src = sftp
                .open(remote.as_str())
                .await
                .with_context(|| tr!("{{remote}}을(를) 열 수 없습니다", remote = remote))?;
            let mut dst = if offset > 0 {
                let mut f = tokio::fs::OpenOptions::new()
                    .write(true)
                    .open(&local)
                    .await?;
                f.seek(SeekFrom::Start(offset)).await?;
                f
            } else {
                tokio::fs::File::create(&local)
                    .await
                    .with_context(|| tr!("{{local}}에 쓸 수 없습니다", local = local.display()))?
            };
            src.seek(SeekFrom::Start(offset)).await?;
            copy(inner, job, &mut src, &mut dst).await?;
            dst.flush().await?;
        }
    }
    Ok(())
}

fn skip(inner: &Inner, job: &Job, size: u64) -> anyhow::Result<()> {
    add_progress(inner, job, size);
    Ok(())
}

async fn free_remote_name(sftp: &SftpSession, path: &str) -> String {
    let dir = remote::parent(path).unwrap_or_else(|| "/".into());
    let name = remote::file_name(path);
    for n in 1.. {
        let candidate = remote::join(&dir, &numbered_name(name, n));
        if remote::stat(sftp, &candidate).await.is_none() {
            return candidate;
        }
    }
    unreachable!()
}

fn free_local_name(path: &Path) -> PathBuf {
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    (1..)
        .map(|n| path.with_file_name(numbered_name(&name, n)))
        .find(|p| !p.exists())
        .unwrap()
}

async fn copy<R, W>(inner: &Inner, job: &Job, src: &mut R, dst: &mut W) -> anyhow::Result<()>
where
    R: AsyncRead + Unpin,
    W: AsyncWrite + Unpin,
{
    let mut buf = vec![0u8; CHUNK];
    loop {
        if job.cancelled() {
            return Err(Cancelled.into());
        }
        let n = src.read(&mut buf).await?;
        if n == 0 {
            return Ok(());
        }
        dst.write_all(&buf[..n]).await?;
        add_progress(inner, job, n as u64);
    }
}

/// 보낸 바이트를 더하고, 너무 잦지 않게 알린다.
fn add_progress(inner: &Inner, job: &Job, bytes: u64) {
    let now = Instant::now();
    let (emit, speed) = {
        let mut p = job.progress.lock().unwrap();
        p.window_bytes += bytes;
        let elapsed = now - p.window_start;
        let speed = (elapsed >= SPEED_WINDOW).then(|| {
            let speed = (p.window_bytes as f64 / elapsed.as_secs_f64()) as u64;
            p.window_start = now;
            p.window_bytes = 0;
            speed
        });
        let emit = now - p.last_emit >= EMIT_INTERVAL;
        if emit {
            p.last_emit = now;
        }
        (emit, speed)
    };
    let info = job.update(|i| {
        i.done_bytes += bytes;
        if let Some(speed) = speed {
            i.bytes_per_sec = speed;
        }
    });
    if emit {
        (inner.emit)(&info);
    }
}

/// 테스트에서 전송이 끝나기를 기다릴 때 쓴다.
#[cfg(test)]
impl TransferManager {
    pub async fn wait_finished(&self, id: &str) -> TransferInfo {
        loop {
            let info = self.job(id).unwrap().snapshot();
            if info.state.finished() {
                return info;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    pub async fn wait_state(&self, id: &str, state: TransferState) -> TransferInfo {
        loop {
            let info = self.job(id).unwrap().snapshot();
            if info.state == state {
                return info;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }
}
