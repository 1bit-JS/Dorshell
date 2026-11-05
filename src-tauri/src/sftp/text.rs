//! 원격 텍스트 파일 편집 (앱 안의 편집기)과 예전 셸 연동 파일 정리.
//!
//! 터미널(nano, `cat <<EOF`)로 붙여 넣으면 자동 들여쓰기·변수 치환·CRLF 때문에 깨지기 쉬워서,
//! 편집기 내용을 SFTP로 그대로 쓴다.

use anyhow::{Context, bail};
use russh_sftp::client::fs::Metadata;
use russh_sftp::client::{RawSftpSession, SftpSession};
use russh_sftp::protocol::{FileAttributes, OpenFlags, Packet, StatusCode};
use serde::Serialize;
use tokio::io::AsyncWriteExt;

use super::remote;

/// 편집기로 여는 파일의 최대 크기.
pub const MAX_EDIT_SIZE: u64 = 5 * 1024 * 1024;
const BOM: &str = "\u{feff}";
/// 대상이 있어도 한 번에 바꿔치기하는 OpenSSH 확장. 기본 SFTP rename은 대상이 있으면 실패한다.
pub const POSIX_RENAME: &str = "posix-rename@openssh.com";

/// 편집기로 연 파일. 줄바꿈은 `\n`으로 맞춰서 주고, 원래 형식은 따로 알려 준다.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TextFile {
    pub content: String,
    /// 원래 줄바꿈이 CRLF였다. 저장할 때 그대로 되돌린다.
    pub crlf: bool,
    /// UTF-8 BOM이 있었다.
    pub bom: bool,
    pub modified: Option<u64>,
    pub size: u64,
    pub permissions: Option<u32>,
}

/// 저장 결과. 덮어쓰기 전에 확인이 필요하면 저장하지 않고 알려 준다.
#[derive(Serialize, Debug, PartialEq)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SaveResult {
    #[serde(rename_all = "camelCase")]
    Saved { modified: Option<u64>, size: u64 },
    /// 새 파일로 저장하려는데 같은 이름이 있다.
    Exists,
    /// 연 뒤에 다른 곳에서 파일이 바뀌었다.
    #[serde(rename_all = "camelCase")]
    Changed { modified: Option<u64> },
}

pub struct SaveOptions {
    pub crlf: bool,
    pub bom: bool,
    /// 열 때의 수정 시각. 서버 파일이 그 뒤에 바뀌었으면 [`SaveResult::Changed`].
    pub expected_modified: Option<u64>,
    /// 새 파일: 같은 이름이 있으면 [`SaveResult::Exists`].
    pub create_new: bool,
    /// 저장한 뒤 바꿀 권한 (실행 권한 주기 등).
    pub mode: Option<u32>,
}

pub async fn read(sftp: &SftpSession, path: &str) -> anyhow::Result<TextFile> {
    let meta = remote::stat(sftp, path)
        .await
        .with_context(|| tr!("{{path}}을(를) 찾을 수 없습니다", path = path))?;
    if !remote::is_file(&meta) {
        bail!(tr!("파일이 아니라서 편집할 수 없습니다"));
    }
    let size = meta.size.unwrap_or(0);
    if size > MAX_EDIT_SIZE {
        bail!(tr!("파일이 너무 큽니다 ({{mb}}MB까지 편집할 수 있습니다). 내려받아서 여세요.", mb = MAX_EDIT_SIZE / 1024 / 1024));
    }
    let data = sftp
        .read(path)
        .await
        .with_context(|| tr!("{{path}}을(를) 읽을 수 없습니다", path = path))?;
    let text = decode(data)?;
    let bom = text.starts_with(BOM);
    let text = text.strip_prefix(BOM).unwrap_or(&text);
    Ok(TextFile {
        crlf: text.contains("\r\n"),
        content: text.replace("\r\n", "\n"),
        bom,
        modified: meta.mtime.map(u64::from),
        size,
        permissions: meta.permissions.map(|p| p & 0o7777),
    })
}

/// 텍스트로 열 수 있는지 확인하고 UTF-8로 읽는다. 바이너리나 다른 인코딩을 편집기로 열었다가 저장하면 깨진다.
fn decode(data: Vec<u8>) -> anyhow::Result<String> {
    if data.iter().take(8192).any(|&b| b == 0) {
        bail!(tr!("텍스트 파일이 아닙니다 (바이너리 파일은 편집할 수 없습니다)"));
    }
    String::from_utf8(data).map_err(|_| {
        anyhow::anyhow!(tr!("UTF-8 텍스트가 아니라서 편집할 수 없습니다. 깨지지 않도록 열지 않았습니다."))
    })
}

/// 편집기 내용(`\n` 줄바꿈)을 원래 형식으로 되돌린 바이트.
/// 마지막 줄 끝에 줄바꿈이 없으면 붙인다 (nano·vim과 같다). 없으면 `cat` 결과 뒤에 프롬프트가 붙는다.
fn encode(content: &str, crlf: bool, bom: bool) -> Vec<u8> {
    let mut normalized = content.replace("\r\n", "\n");
    if !normalized.is_empty() && !normalized.ends_with('\n') {
        normalized.push('\n');
    }
    let body = if crlf {
        normalized.replace('\n', "\r\n")
    } else {
        normalized
    };
    let mut out = String::with_capacity(body.len() + 3);
    if bom {
        out.push_str(BOM);
    }
    out.push_str(&body);
    out.into_bytes()
}

/// 파일을 저장한다. 있는 파일은 되도록 [`replace_atomically`]로 바꿔서, 저장 중에 연결이 끊겨도
/// 원본이 잘리지 않게 한다. `replacer`는 [`POSIX_RENAME`]을 지원하는 서버에서만 온다.
pub async fn write(
    sftp: &SftpSession,
    replacer: Option<&RawSftpSession>,
    path: &str,
    content: &str,
    opts: SaveOptions,
) -> anyhow::Result<SaveResult> {
    let current = remote::stat(sftp, path).await;
    match &current {
        Some(_) if opts.create_new => return Ok(SaveResult::Exists),
        Some(meta) if !remote::is_file(meta) => bail!(tr!("같은 이름의 폴더가 있어 저장할 수 없습니다")),
        Some(meta) => {
            let now = meta.mtime.map(u64::from);
            if opts.expected_modified.is_some() && now != opts.expected_modified {
                return Ok(SaveResult::Changed { modified: now });
            }
        }
        None => {}
    }

    let data = encode(content, opts.crlf, opts.bom);
    let replaced = match (&current, replacer) {
        (Some(meta), Some(raw)) => {
            replace_atomically(sftp, raw, path, &data, meta, opts.mode).await?
        }
        _ => false,
    };
    if !replaced {
        // 새 파일이거나 바꿔치기할 수 없는 경우. 기존 파일이면 그 자리에 덮어써서 소유자·권한을 유지한다.
        let mut file = sftp.create(path).await.with_context(|| {
            tr!("{{path}}에 쓸 수 없습니다. 이 사용자에게 쓰기 권한이 있는지 확인하세요.", path = path)
        })?;
        file.write_all(&data).await?;
        file.shutdown().await?;
        if let Some(mode) = opts.mode {
            remote::chmod(sftp, path, mode).await?;
        }
    }
    let meta = remote::stat(sftp, path)
        .await
        .context(tr!("저장한 파일을 확인할 수 없습니다"))?;
    Ok(SaveResult::Saved {
        modified: meta.mtime.map(u64::from),
        size: meta.size.unwrap_or(0),
    })
}

/// 같은 폴더의 임시 파일에 다 쓴 뒤 한 번에 바꿔치기한다. 바꿔치기한 뒤에야 원본이 사라진다.
///
/// `Ok(false)`면 원본을 건드리지 않았고 그 자리에 덮어써야 한다: 폴더에 쓸 수 없거나, 소유자를
/// 유지할 수 없거나(다른 사람 파일을 그룹 권한으로 고칠 때), 바꿔치기가 거부된 경우다.
/// 임시 파일에 쓰다 실패하면(디스크 부족, 연결 끊김) 덮어쓰지 않고 오류를 돌려준다.
async fn replace_atomically(
    sftp: &SftpSession,
    raw: &RawSftpSession,
    path: &str,
    data: &[u8],
    current: &Metadata,
    mode: Option<u32>,
) -> anyhow::Result<bool> {
    let Some(mode) = mode.or(current.permissions) else {
        return Ok(false);
    };
    // 링크 자체를 파일로 바꾸지 않도록 가리키는 파일을 바꾼다.
    let is_link = sftp
        .symlink_metadata(path)
        .await
        .is_ok_and(|meta| remote::is_symlink(&meta));
    let target = if is_link {
        match sftp.canonicalize(path).await {
            Ok(target) => target,
            Err(_) => return Ok(false),
        }
    } else {
        path.to_string()
    };
    let Some(dir) = remote::parent(&target) else {
        return Ok(false);
    };
    let temp = remote::join(
        &dir,
        &format!(
            ".{}.{}.tmp",
            remote::file_name(&target),
            uuid::Uuid::new_v4().simple()
        ),
    );
    // 내용이 잠깐이라도 남에게 보이지 않게 소유자만 읽을 수 있게 만들고, 있던 파일·링크는 따라가지 않는다.
    let private = FileAttributes {
        permissions: Some(0o600),
        ..FileAttributes::empty()
    };
    let Ok(file) = sftp
        .open_with_flags_and_attributes(
            temp.as_str(),
            OpenFlags::CREATE | OpenFlags::EXCLUDE | OpenFlags::WRITE,
            private,
        )
        .await
    else {
        return Ok(false);
    };
    let result = fill_and_swap(sftp, raw, file, &temp, &target, data, current, mode).await;
    if !matches!(result, Ok(true)) {
        let _ = sftp.remove_file(temp.as_str()).await;
    }
    result
}

#[allow(clippy::too_many_arguments)]
async fn fill_and_swap(
    sftp: &SftpSession,
    raw: &RawSftpSession,
    mut file: russh_sftp::client::fs::File,
    temp: &str,
    target: &str,
    data: &[u8],
    current: &Metadata,
    mode: u32,
) -> anyhow::Result<bool> {
    file.write_all(data)
        .await
        .with_context(|| tr!("{{target}}을(를) 저장할 수 없습니다. 원본은 그대로입니다.", target = target))?;
    // 서버가 지원하면 디스크에 내린 뒤에 바꾼다 (전원이 나가도 빈 파일로 바뀌지 않게).
    file.sync_all()
        .await
        .with_context(|| tr!("{{target}}을(를) 저장할 수 없습니다. 원본은 그대로입니다.", target = target))?;
    file.shutdown()
        .await
        .with_context(|| tr!("{{target}}을(를) 저장할 수 없습니다. 원본은 그대로입니다.", target = target))?;

    let written = remote::stat(sftp, temp)
        .await
        .context(tr!("임시 파일을 확인할 수 없습니다. 원본은 그대로입니다."))?;
    if written.size != Some(data.len() as u64) {
        bail!(tr!("{{target}}을(를) 끝까지 쓰지 못했습니다. 원본은 그대로입니다.", target = target));
    }
    if (written.uid, written.gid) != (current.uid, current.gid) {
        let owner = FileAttributes {
            uid: current.uid,
            gid: current.gid,
            ..FileAttributes::empty()
        };
        let _ = sftp.set_metadata(temp, owner).await;
        let owned = remote::stat(sftp, temp).await;
        if !owned.is_some_and(|m| (m.uid, m.gid) == (current.uid, current.gid)) {
            return Ok(false);
        }
    }
    // 소유자를 바꾸면 setuid 비트가 지워지므로 권한은 그다음에 준다.
    remote::chmod(sftp, temp, mode).await?;
    Ok(posix_rename(raw, temp, target).await)
}

fn posix_rename_request(from: &str, to: &str) -> Vec<u8> {
    let mut data = Vec::with_capacity(from.len() + to.len() + 8);
    for part in [from, to] {
        data.extend_from_slice(&(part.len() as u32).to_be_bytes());
        data.extend_from_slice(part.as_bytes());
    }
    data
}

async fn posix_rename(raw: &RawSftpSession, from: &str, to: &str) -> bool {
    matches!(
        raw.extended(POSIX_RENAME, posix_rename_request(from, to)).await,
        Ok(Packet::Status(status)) if status.status_code == StatusCode::Ok
    )
}

// ---- 예전 셸 연동 정리 ----
// 예전에는 `~/.ssh-project/shell-integration.sh`를 두고 셸 설정 파일에 읽는 줄을 더했다.
// 지금은 접속할 때 셸 메모리에만 넣으므로(`ssh::shell_integration`), 남아 있는 것을 지운다.

const SCRIPT_DIR: &str = ".ssh-project";
const SCRIPT_NAME: &str = "shell-integration.sh";
const RC_FILES: [&str; 5] = [
    ".bashrc",
    ".zshrc",
    ".bash_profile",
    ".bash_login",
    ".profile",
];
const MARKER: &str = "# ssh-project shell integration";

/// 예전 버전이 셸 설정 파일에 넣은 줄인지. 그 버전이 쓴 표시와 스크립트 경로가 둘 다 있어야 한다.
fn is_legacy_line(line: &[u8]) -> bool {
    let has = |needle: &[u8]| line.windows(needle.len()).any(|w| w == needle);
    has(MARKER.as_bytes()) && has(format!("{SCRIPT_DIR}/{SCRIPT_NAME}").as_bytes())
}

/// 그 줄만 뺀 내용. 다른 줄은 바이트 그대로 둔다 (인코딩·줄바꿈 형식·마지막 줄바꿈 유무 모두).
/// 뺄 줄이 없으면 `None`.
fn without_legacy_lines(data: &[u8]) -> Option<Vec<u8>> {
    let lines: Vec<&[u8]> = data.split_inclusive(|&b| b == b'\n').collect();
    let kept: Vec<&[u8]> = lines
        .iter()
        .copied()
        .filter(|l| !is_legacy_line(l))
        .collect();
    (kept.len() != lines.len()).then(|| kept.concat())
}

/// 셸 설정 파일에서 예전 연동 줄을 빼고 스크립트와 (비었으면) 폴더를 지운다.
/// 무엇을 지웠는지 돌려준다 (`.bashrc`, `.ssh-project/shell-integration.sh` 등). 없었으면 빈 목록.
pub async fn remove_legacy_integration(sftp: &SftpSession) -> anyhow::Result<Vec<String>> {
    let home = remote::resolve(sftp, "~").await?;
    let mut removed = Vec::new();
    for rc in RC_FILES {
        let path = remote::join(&home, rc);
        let Ok(data) = sftp.read(path.as_str()).await else {
            continue;
        };
        let Some(updated) = without_legacy_lines(&data) else {
            continue;
        };
        let mut file = sftp
            .create(path.as_str())
            .await
            .with_context(|| tr!("{{path}}에 쓸 수 없습니다", path = path))?;
        file.write_all(&updated).await?;
        file.shutdown().await?;
        removed.push(rc.to_string());
    }
    let dir = remote::join(&home, SCRIPT_DIR);
    let script = remote::join(&dir, SCRIPT_NAME);
    if remote::stat(sftp, &script).await.is_some() {
        remote::remove(sftp, &script).await?;
        removed.push(format!("{SCRIPT_DIR}/{SCRIPT_NAME}"));
    }
    if remote::stat(sftp, &dir).await.is_some()
        && sftp
            .read_dir(dir.as_str())
            .await
            .is_ok_and(|d| d.count() == 0)
    {
        let _ = sftp.remove_dir(dir.as_str()).await;
    }
    Ok(removed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encode_restores_line_endings_and_bom() {
        assert_eq!(encode("a\nb\n", false, false), b"a\nb\n");
        assert_eq!(encode("a\nb\n", true, false), b"a\r\nb\r\n");
        // 붙여 넣은 내용에 CRLF가 섞여 있어도 한 가지로 맞춘다.
        assert_eq!(encode("a\r\nb\n", false, false), b"a\nb\n");
        assert_eq!(encode("x", false, true), "\u{feff}x\n".as_bytes());
        // 끝 줄바꿈이 없으면 붙인다. 빈 파일은 그대로.
        assert_eq!(encode("hello world", false, false), b"hello world\n");
        assert_eq!(encode("a\nb", true, false), b"a\r\nb\r\n");
        assert_eq!(encode("", false, false), b"");
    }

    /// 예전 연동 줄만 빼고 나머지는 바이트 그대로 둔다 (EUC-KR 주석, CRLF, 마지막 줄바꿈 없음).
    #[test]
    fn legacy_lines_are_removed_byte_exactly() {
        let line = b"[ -f ~/.ssh-project/shell-integration.sh ] && . ~/.ssh-project/shell-integration.sh  # ssh-project shell integration\n";
        let mut data = b"# \xc7\xd1\xb1\xdb comment\r\nalias ll='ls -l'\r\n".to_vec();
        data.extend_from_slice(line);
        data.extend_from_slice(b"export A=1");
        assert_eq!(
            without_legacy_lines(&data).unwrap(),
            b"# \xc7\xd1\xb1\xdb comment\r\nalias ll='ls -l'\r\nexport A=1"
        );
        // 표시만 있고 경로가 없는 줄, 연동 줄이 없는 파일은 건드리지 않는다.
        assert_eq!(
            without_legacy_lines(b"echo '# ssh-project shell integration'\n"),
            None
        );
        assert_eq!(without_legacy_lines(b"alias ll='ls -l'\n"), None);
    }

    #[test]
    fn posix_rename_request_is_two_ssh_strings() {
        assert_eq!(
            posix_rename_request("/a", "/bc"),
            [0, 0, 0, 2, b'/', b'a', 0, 0, 0, 3, b'/', b'b', b'c']
        );
    }

    #[test]
    fn binary_and_non_utf8_are_refused() {
        assert!(decode(b"ok\n".to_vec()).is_ok());
        assert!(
            decode(vec![b'a', 0, b'b'])
                .unwrap_err()
                .to_string()
                .contains("바이너리")
        );
        assert!(
            decode(vec![0xC0, 0xC1])
                .unwrap_err()
                .to_string()
                .contains("UTF-8")
        );
    }
}
