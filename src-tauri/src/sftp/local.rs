//! 내 PC의 파일 목록과 파일 작업.

use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use anyhow::{Context, bail};

use super::{EntryKind, FileEntry, Listing, sort_entries};

pub fn home() -> String {
    std::env::home_dir()
        .map(|p| p.display().to_string())
        .unwrap_or_default()
}

/// 위 폴더. 드라이브 맨 위(`C:\`)의 위는 드라이브 목록(빈 문자열)이다.
pub fn parent(path: &Path) -> Option<String> {
    match path.parent() {
        Some(p) => Some(p.display().to_string()),
        None if cfg!(windows) && !path.as_os_str().is_empty() => Some(String::new()),
        None => None,
    }
}

#[cfg(windows)]
fn hidden_attr(meta: &std::fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_HIDDEN: u32 = 0x2;
    meta.file_attributes() & FILE_ATTRIBUTE_HIDDEN != 0
}

#[cfg(not(windows))]
fn hidden_attr(_: &std::fs::Metadata) -> bool {
    false
}

fn entry(path: PathBuf, name: String) -> Option<FileEntry> {
    let lmeta = std::fs::symlink_metadata(&path).ok()?;
    let symlink = lmeta.file_type().is_symlink();
    let meta = if symlink {
        std::fs::metadata(&path).unwrap_or(lmeta)
    } else {
        lmeta
    };
    let kind = if meta.is_dir() {
        EntryKind::Dir
    } else if meta.is_file() {
        EntryKind::File
    } else {
        EntryKind::Other
    };
    Some(FileEntry {
        hidden: name.starts_with('.') || hidden_attr(&meta),
        kind,
        symlink,
        size: if meta.is_file() { meta.len() } else { 0 },
        modified: meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs()),
        permissions: None,
        name,
        path: path.display().to_string(),
    })
}

/// 드라이브 목록 (`C:\`, `D:\` ...).
fn drives() -> Vec<FileEntry> {
    ('A'..='Z')
        .map(|letter| format!("{letter}:\\"))
        .filter(|root| Path::new(root).exists())
        .map(|root| FileEntry {
            name: root.trim_end_matches('\\').to_string(),
            path: root,
            kind: EntryKind::Dir,
            symlink: false,
            size: 0,
            modified: None,
            permissions: None,
            hidden: false,
        })
        .collect()
}

/// 폴더 내용. 빈 문자열이면 드라이브 목록, `~`이면 홈 폴더.
pub fn list(path: &str) -> anyhow::Result<Listing> {
    let path = path.trim();
    if path.is_empty() && cfg!(windows) {
        return Ok(Listing {
            path: String::new(),
            parent: None,
            entries: drives(),
        });
    }
    let dir = if path == "~" || path.is_empty() {
        PathBuf::from(home())
    } else if let Some(rest) = path.strip_prefix("~\\").or_else(|| path.strip_prefix("~/")) {
        PathBuf::from(home()).join(rest)
    } else {
        PathBuf::from(path)
    };
    // `C:` 처럼 끝에 구분자가 없으면 그 드라이브의 현재 폴더가 되므로 맨 위로 맞춘다.
    let dir = if dir.as_os_str().len() == 2 && path.ends_with(':') {
        PathBuf::from(format!("{path}\\"))
    } else {
        dir
    };
    let dir = std::path::absolute(&dir).unwrap_or(dir);
    let read = std::fs::read_dir(&dir)
        .with_context(|| tr!("{{dir}} 폴더를 열 수 없습니다", dir = dir.display()))?;
    let mut entries: Vec<FileEntry> = read
        .filter_map(Result::ok)
        .filter_map(|e| entry(e.path(), e.file_name().to_string_lossy().into_owned()))
        .collect();
    sort_entries(&mut entries);
    Ok(Listing {
        parent: parent(&dir),
        path: dir.display().to_string(),
        entries,
    })
}

pub fn mkdir(path: &str) -> anyhow::Result<()> {
    if Path::new(path).exists() {
        bail!(tr!("같은 이름이 이미 있습니다"));
    }
    std::fs::create_dir(path).with_context(|| tr!("{{path}} 폴더를 만들 수 없습니다", path = path))
}

pub fn rename(from: &str, to: &str) -> anyhow::Result<()> {
    if Path::new(to).exists() {
        bail!(tr!("같은 이름이 이미 있습니다"));
    }
    std::fs::rename(from, to).with_context(|| tr!("{{from}} 이름을 바꿀 수 없습니다", from = from))
}

/// 파일이나 폴더(안의 내용까지)를 지운다.
pub fn remove(path: &str) -> anyhow::Result<()> {
    let meta = std::fs::symlink_metadata(path)
        .with_context(|| tr!("{{path}}을(를) 찾을 수 없습니다", path = path))?;
    if meta.is_dir() {
        std::fs::remove_dir_all(path)
    } else {
        std::fs::remove_file(path)
    }
    .with_context(|| tr!("{{path}}을(를) 지울 수 없습니다", path = path))
}

/// 탐색기에서 이 항목을 선택한 채로 연다.
pub fn reveal(path: &str) -> anyhow::Result<()> {
    #[cfg(windows)]
    {
        std::process::Command::new("explorer")
            .arg(format!("/select,{path}"))
            .spawn()
            .context(tr!("탐색기를 열 수 없습니다"))?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        bail!(tr!("이 운영체제에서는 아직 지원하지 않습니다"))
    }
}

/// 폴더를 탐색기로 연다.
pub fn open_dir(path: &Path) -> anyhow::Result<()> {
    #[cfg(windows)]
    {
        std::process::Command::new("explorer")
            .arg(path)
            .spawn()
            .context(tr!("탐색기를 열 수 없습니다"))?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        bail!(tr!("이 운영체제에서는 아직 지원하지 않습니다"))
    }
}

/// 원격 파일 이름에 Windows에서 쓸 수 없는 글자가 있으면 `_`로 바꾼다.
pub fn safe_file_name(name: &str) -> String {
    let replaced: String = name
        .chars()
        .map(|c| {
            if "<>:\"/\\|?*".contains(c) || c.is_control() {
                '_'
            } else {
                c
            }
        })
        .collect();
    // 끝의 점·공백은 Windows가 지워 버려 다른 이름이 된다.
    let trimmed = replaced.trim_end_matches(['.', ' ']);
    if trimmed.is_empty() {
        "_".into()
    } else {
        trimmed.into()
    }
}
