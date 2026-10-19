//! SFTP로 원격 파일 목록과 파일 작업.

use std::future::Future;
use std::pin::Pin;

use anyhow::{Context, bail};
use russh_sftp::client::SftpSession;
use russh_sftp::client::fs::Metadata;
use russh_sftp::protocol::FileAttributes;

use super::{EntryKind, FileEntry, Listing, sort_entries};

/// 권한 비트만 (파일 종류 비트 제외).
const PERMISSION_BITS: u32 = 0o7777;

pub fn join(dir: &str, name: &str) -> String {
    if dir.ends_with('/') {
        format!("{dir}{name}")
    } else {
        format!("{dir}/{name}")
    }
}

/// 위 폴더. `/`의 위는 없다.
pub fn parent(path: &str) -> Option<String> {
    let trimmed = path.trim_end_matches('/');
    if trimmed.is_empty() {
        return None;
    }
    match trimmed.rfind('/') {
        Some(0) => Some("/".into()),
        Some(i) => Some(trimmed[..i].into()),
        None => None,
    }
}

pub fn file_name(path: &str) -> &str {
    path.trim_end_matches('/')
        .rsplit('/')
        .next()
        .unwrap_or(path)
}

/// 파일 종류 비트. russh-sftp의 `is_regular()` 등은 비트를 포함하는지만 봐서
/// 심볼릭 링크(0o120000)도 일반 파일(0o100000)로 판단하므로 직접 비교한다.
const TYPE_BITS: u32 = 0o170000;

fn type_bits(meta: &Metadata) -> u32 {
    meta.permissions.unwrap_or(0) & TYPE_BITS
}

pub fn is_dir(meta: &Metadata) -> bool {
    type_bits(meta) == 0o040000
}

pub fn is_file(meta: &Metadata) -> bool {
    type_bits(meta) == 0o100000
}

fn is_symlink(meta: &Metadata) -> bool {
    type_bits(meta) == 0o120000
}

fn kind_of(meta: &Metadata) -> EntryKind {
    if is_dir(meta) {
        EntryKind::Dir
    } else if is_file(meta) {
        EntryKind::File
    } else {
        EntryKind::Other
    }
}

/// 경로를 서버 기준 절대 경로로 바꾼다. `~`로 시작하면 홈 폴더 기준.
pub async fn resolve(sftp: &SftpSession, path: &str) -> anyhow::Result<String> {
    let path = path.trim();
    let path = if path.is_empty() || path == "~" {
        ".".to_string()
    } else if let Some(rest) = path.strip_prefix("~/") {
        format!("./{rest}")
    } else {
        path.to_string()
    };
    sftp.canonicalize(path.as_str())
        .await
        .with_context(|| format!("{path} 경로를 찾을 수 없습니다"))
}

pub async fn list(sftp: &SftpSession, path: &str) -> anyhow::Result<Listing> {
    let path = resolve(sftp, path).await?;
    let mut entries = Vec::new();
    let dir = sftp
        .read_dir(path.as_str())
        .await
        .with_context(|| format!("{path} 폴더를 열 수 없습니다"))?;
    for entry in dir {
        let name = entry.file_name();
        if name == "." || name == ".." {
            continue;
        }
        let full = join(&path, &name);
        let lmeta = entry.metadata();
        let symlink = is_symlink(&lmeta);
        // 링크면 가리키는 대상을 본다. 대상이 없는 링크는 그대로 둔다.
        // 목록에 파일 종류를 안 실어 보내는 서버도 있어서, 그때도 따로 물어본다.
        let meta = if symlink || type_bits(&lmeta) == 0 {
            sftp.metadata(full.as_str()).await.unwrap_or(lmeta)
        } else {
            lmeta
        };
        entries.push(FileEntry {
            hidden: name.starts_with('.'),
            kind: kind_of(&meta),
            symlink,
            size: meta.size.unwrap_or(0),
            modified: meta.mtime.map(u64::from),
            permissions: meta.permissions.map(|p| p & PERMISSION_BITS),
            name,
            path: full,
        });
    }
    sort_entries(&mut entries);
    Ok(Listing {
        parent: parent(&path),
        path,
        entries,
    })
}

/// 경로의 정보. 없으면 `None`.
pub async fn stat(sftp: &SftpSession, path: &str) -> Option<Metadata> {
    sftp.metadata(path).await.ok()
}

pub async fn mkdir(sftp: &SftpSession, path: &str) -> anyhow::Result<()> {
    sftp.create_dir(path)
        .await
        .with_context(|| format!("{path} 폴더를 만들 수 없습니다"))
}

/// 폴더가 이미 있으면 그대로 둔다. 같은 이름의 파일이 있으면 오류.
pub async fn ensure_dir(sftp: &SftpSession, path: &str) -> anyhow::Result<()> {
    match stat(sftp, path).await {
        Some(meta) if is_dir(&meta) => Ok(()),
        Some(_) => bail!("{path}: 같은 이름의 파일이 있어 폴더를 만들 수 없습니다"),
        None => mkdir(sftp, path).await,
    }
}

pub async fn rename(sftp: &SftpSession, from: &str, to: &str) -> anyhow::Result<()> {
    if stat(sftp, to).await.is_some() {
        bail!("{}: 같은 이름이 이미 있습니다", file_name(to));
    }
    sftp.rename(from, to)
        .await
        .with_context(|| format!("{} 이름을 바꿀 수 없습니다", file_name(from)))
}

/// 파일이나 폴더(안의 내용까지)를 지운다. 링크는 링크만 지운다.
pub fn remove<'a>(
    sftp: &'a SftpSession,
    path: &'a str,
) -> Pin<Box<dyn Future<Output = anyhow::Result<()>> + Send + 'a>> {
    Box::pin(async move {
        let meta = sftp
            .symlink_metadata(path)
            .await
            .with_context(|| format!("{path}을(를) 찾을 수 없습니다"))?;
        if is_dir(&meta) {
            for entry in sftp.read_dir(path).await? {
                let name = entry.file_name();
                if name != "." && name != ".." {
                    remove(sftp, &join(path, &name)).await?;
                }
            }
            sftp.remove_dir(path)
                .await
                .with_context(|| format!("{path} 폴더를 지울 수 없습니다"))
        } else {
            sftp.remove_file(path)
                .await
                .with_context(|| format!("{path}을(를) 지울 수 없습니다"))
        }
    })
}

pub async fn chmod(sftp: &SftpSession, path: &str, mode: u32) -> anyhow::Result<()> {
    let attrs = FileAttributes {
        permissions: Some(mode & PERMISSION_BITS),
        ..FileAttributes::empty()
    };
    sftp.set_metadata(path, attrs)
        .await
        .with_context(|| format!("{} 권한을 바꿀 수 없습니다", file_name(path)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn path_helpers() {
        assert_eq!(join("/", "a"), "/a");
        assert_eq!(join("/home/u", "a"), "/home/u/a");
        assert_eq!(parent("/home/u"), Some("/home".into()));
        assert_eq!(parent("/home"), Some("/".into()));
        assert_eq!(parent("/"), None);
        assert_eq!(file_name("/home/u/a.txt"), "a.txt");
        assert_eq!(file_name("/home/u/"), "u");
    }
}
