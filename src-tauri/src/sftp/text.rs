//! 원격 텍스트 파일 편집 (앱 안의 편집기)과 셸 연동 설치.
//!
//! 터미널(nano, `cat <<EOF`)로 붙여 넣으면 자동 들여쓰기·변수 치환·CRLF 때문에 깨지기 쉬워서,
//! 편집기 내용을 SFTP로 그대로 쓴다.

use anyhow::{Context, bail};
use russh_sftp::client::SftpSession;
use serde::Serialize;
use tokio::io::AsyncWriteExt;

use super::remote;

/// 편집기로 여는 파일의 최대 크기.
pub const MAX_EDIT_SIZE: u64 = 5 * 1024 * 1024;
const BOM: &str = "\u{feff}";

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
        .with_context(|| format!("{path}을(를) 찾을 수 없습니다"))?;
    if !remote::is_file(&meta) {
        bail!("파일이 아니라서 편집할 수 없습니다");
    }
    let size = meta.size.unwrap_or(0);
    if size > MAX_EDIT_SIZE {
        bail!(
            "파일이 너무 큽니다 ({}MB까지 편집할 수 있습니다). 내려받아서 여세요.",
            MAX_EDIT_SIZE / 1024 / 1024
        );
    }
    let data = sftp
        .read(path)
        .await
        .with_context(|| format!("{path}을(를) 읽을 수 없습니다"))?;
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
        bail!("텍스트 파일이 아닙니다 (바이너리 파일은 편집할 수 없습니다)");
    }
    String::from_utf8(data).map_err(|_| {
        anyhow::anyhow!(
            "UTF-8 텍스트가 아니라서 편집할 수 없습니다. 깨지지 않도록 열지 않았습니다."
        )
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

pub async fn write(
    sftp: &SftpSession,
    path: &str,
    content: &str,
    opts: SaveOptions,
) -> anyhow::Result<SaveResult> {
    let current = remote::stat(sftp, path).await;
    match &current {
        Some(_) if opts.create_new => return Ok(SaveResult::Exists),
        Some(meta) if !remote::is_file(meta) => bail!("같은 이름의 폴더가 있어 저장할 수 없습니다"),
        Some(meta) => {
            let now = meta.mtime.map(u64::from);
            if opts.expected_modified.is_some() && now != opts.expected_modified {
                return Ok(SaveResult::Changed { modified: now });
            }
        }
        None => {}
    }

    // 기존 파일을 그대로 열어 덮어써서 소유자·권한을 유지한다.
    let mut file = sftp.create(path).await.with_context(|| {
        format!("{path}에 쓸 수 없습니다. 이 사용자에게 쓰기 권한이 있는지 확인하세요.")
    })?;
    file.write_all(&encode(content, opts.crlf, opts.bom))
        .await?;
    file.shutdown().await?;
    if let Some(mode) = opts.mode {
        remote::chmod(sftp, path, mode).await?;
    }
    let meta = remote::stat(sftp, path)
        .await
        .context("저장한 파일을 확인할 수 없습니다")?;
    Ok(SaveResult::Saved {
        modified: meta.mtime.map(u64::from),
        size: meta.size.unwrap_or(0),
    })
}

// ---- 셸 연동: 터미널의 현재 폴더를 파일 패널이 알 수 있게 한다 ----

/// 서버에 두는 스크립트. 프롬프트가 뜰 때마다 OSC 7(`ESC ] 7 ; file://호스트/경로 ESC \`)로 현재 폴더를 알린다.
/// Windows Terminal·VS Code도 같은 신호를 쓴다. 여러 번 불러도 한 번만 등록된다.
pub const INTEGRATION_SCRIPT: &str = r#"# SSH Project shell integration: reports the current directory (OSC 7)
# so the file panel can follow `cd`. Safe to delete; also remove the line in ~/.bashrc / ~/.zshrc.
__ssh_project_osc7() { printf '\033]7;file://%s%s\033\\' "${HOSTNAME:-}" "$PWD"; }
if [ -n "${ZSH_VERSION:-}" ]; then
  autoload -Uz add-zsh-hook 2>/dev/null && add-zsh-hook precmd __ssh_project_osc7
elif [ -n "${BASH_VERSION:-}" ]; then
  case ";${PROMPT_COMMAND:-};" in
    *";__ssh_project_osc7;"*) ;;
    *) PROMPT_COMMAND="__ssh_project_osc7${PROMPT_COMMAND:+;$PROMPT_COMMAND}" ;;
  esac
fi
__ssh_project_osc7
"#;

pub const SCRIPT_DIR: &str = ".ssh-project";
pub const SCRIPT_NAME: &str = "shell-integration.sh";
/// 대화형 셸 설정(.bashrc, .zshrc)과 bash 로그인 설정.
/// SSH 접속은 로그인 셸이라 `.bash_profile`이 있으면 그것만 읽고 `.profile`은 건너뛴다.
/// 그 파일이 `.bashrc`를 불러오지 않는 서버도 있어서, 있는 파일에는 모두 넣는다.
/// (스크립트는 여러 번 읽혀도 한 번만 등록된다.)
const RC_FILES: [&str; 5] = [
    ".bashrc",
    ".zshrc",
    ".bash_profile",
    ".bash_login",
    ".profile",
];
const LOGIN_FILES: [&str; 3] = [".bash_profile", ".bash_login", ".profile"];
const MARKER: &str = "# ssh-project shell integration";

/// 셸 설정 파일에 넣는 한 줄. 지금 창에 바로 적용할 때 터미널에 치는 명령도 같은 파일을 읽는다.
pub fn source_line() -> String {
    format!("[ -f ~/{SCRIPT_DIR}/{SCRIPT_NAME} ] && . ~/{SCRIPT_DIR}/{SCRIPT_NAME}  {MARKER}")
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct IntegrationStatus {
    /// 연동 줄이 들어 있는 설정 파일 (`.bashrc` 등).
    pub installed_in: Vec<String>,
    /// 지금 창에 바로 적용할 때 터미널에 칠 명령.
    pub apply_command: String,
}

async fn read_lossy(sftp: &SftpSession, path: &str) -> Option<String> {
    sftp.read(path)
        .await
        .ok()
        .map(|d| String::from_utf8_lossy(&d).into_owned())
}

async fn status_in(sftp: &SftpSession, home: &str) -> IntegrationStatus {
    let mut installed_in = Vec::new();
    for rc in RC_FILES {
        if let Some(text) = read_lossy(sftp, &remote::join(home, rc)).await
            && text.contains(MARKER)
        {
            installed_in.push(rc.to_string());
        }
    }
    IntegrationStatus {
        installed_in,
        apply_command: format!(". ~/{SCRIPT_DIR}/{SCRIPT_NAME}"),
    }
}

pub async fn integration_status(sftp: &SftpSession) -> anyhow::Result<IntegrationStatus> {
    let home = remote::resolve(sftp, "~").await?;
    Ok(status_in(sftp, &home).await)
}

/// 스크립트를 `~/.ssh-project/`에 두고, 있는 셸 설정 파일([`RC_FILES`])에 읽는 줄을 더한다.
/// 대화형 설정이 하나도 없으면 `.bashrc`를, 로그인 설정이 하나도 없으면 `.profile`을 만든다.
pub async fn install_integration(sftp: &SftpSession) -> anyhow::Result<IntegrationStatus> {
    let home = remote::resolve(sftp, "~").await?;
    let dir = remote::join(&home, SCRIPT_DIR);
    remote::ensure_dir(sftp, &dir).await?;
    let script = remote::join(&dir, SCRIPT_NAME);
    let mut file = sftp
        .create(script.as_str())
        .await
        .context("셸 연동 스크립트를 쓸 수 없습니다")?;
    file.write_all(INTEGRATION_SCRIPT.as_bytes()).await?;
    file.shutdown().await?;

    let mut targets = Vec::new();
    for rc in RC_FILES {
        let path = remote::join(&home, rc);
        if let Some(text) = read_lossy(sftp, &path).await {
            targets.push((path, text));
        }
    }
    let exists = |name: &str| {
        targets
            .iter()
            .any(|(p, _)| p.ends_with(&format!("/{name}")))
    };
    let missing_interactive = !exists(".bashrc") && !exists(".zshrc");
    let missing_login = !LOGIN_FILES.iter().any(|f| exists(f));
    if missing_interactive {
        targets.push((remote::join(&home, ".bashrc"), String::new()));
    }
    if missing_login {
        targets.push((remote::join(&home, ".profile"), String::new()));
    }
    for (path, text) in targets {
        if text.contains(MARKER) {
            continue;
        }
        let mut updated = text;
        if !updated.is_empty() && !updated.ends_with('\n') {
            updated.push('\n');
        }
        updated.push_str(&source_line());
        updated.push('\n');
        let mut file = sftp
            .create(path.as_str())
            .await
            .with_context(|| format!("{path}에 쓸 수 없습니다"))?;
        file.write_all(updated.as_bytes()).await?;
        file.shutdown().await?;
    }
    Ok(status_in(sftp, &home).await)
}

/// 설정 파일에서 연동 줄을 빼고 스크립트를 지운다.
pub async fn remove_integration(sftp: &SftpSession) -> anyhow::Result<IntegrationStatus> {
    let home = remote::resolve(sftp, "~").await?;
    for rc in RC_FILES {
        let path = remote::join(&home, rc);
        let Some(text) = read_lossy(sftp, &path).await else {
            continue;
        };
        if !text.contains(MARKER) {
            continue;
        }
        let kept: Vec<&str> = text.lines().filter(|l| !l.contains(MARKER)).collect();
        let mut updated = kept.join("\n");
        if !updated.is_empty() {
            updated.push('\n');
        }
        let mut file = sftp
            .create(path.as_str())
            .await
            .with_context(|| format!("{path}에 쓸 수 없습니다"))?;
        file.write_all(updated.as_bytes()).await?;
        file.shutdown().await?;
    }
    let script = remote::join(&remote::join(&home, SCRIPT_DIR), SCRIPT_NAME);
    if remote::stat(sftp, &script).await.is_some() {
        remote::remove(sftp, &script).await?;
    }
    Ok(status_in(sftp, &home).await)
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

    /// 실제 bash로 스크립트를 읽어 OSC 7이 나오는지, 여러 번 읽어도 한 번만 등록되는지 본다.
    #[test]
    fn integration_script_reports_cwd_in_bash() {
        let candidates = [
            std::path::PathBuf::from("/bin/bash"),
            std::path::PathBuf::from(r"C:\Program Files\Git\usr\bin\bash.exe"),
            std::path::PathBuf::from(r"C:\Program Files\Git\bin\bash.exe"),
        ];
        let Some(bash) = candidates.into_iter().find(|p| p.exists()) else {
            eprintln!("bash가 없어 건너뜁니다");
            return;
        };
        let dir = std::env::temp_dir().join(format!("ssh-project-osc7-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let script = dir.join("integration.sh");
        std::fs::write(&script, INTEGRATION_SCRIPT).unwrap();
        let script = script.display().to_string().replace('\\', "/");
        let out = std::process::Command::new(bash)
            .arg("-c")
            .arg(format!(
                "cd /tmp && HOSTNAME=box; . '{script}' >/dev/null; . '{script}' >/dev/null; printf '%s|' \"$PROMPT_COMMAND\"; __ssh_project_osc7"
            ))
            .output()
            .unwrap();
        let out = String::from_utf8_lossy(&out.stdout);
        let (prompt, osc) = out.split_once('|').unwrap();
        assert_eq!(prompt, "__ssh_project_osc7");
        assert_eq!(osc, "\x1b]7;file://box/tmp\x1b\\");
    }
}
