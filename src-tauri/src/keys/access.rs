//! 키 파일을 읽을 수 있는지 확인하고, 권한이 없으면 이 PC 사용자에게 읽기 권한을 준다.
//!
//! OpenSSH의 "권한이 너무 열려 있다" 경고를 고치려고 상속을 끊다 보면 본인 권한까지 지워져
//! 아무도 읽을 수 없는 키 파일이 생긴다. 소유자는 권한을 다시 줄 수 있으므로 관리자 권한 없이 고친다.

use std::io::ErrorKind;
use std::path::Path;

use serde::Serialize;

/// 키 파일을 읽을 수 있는지.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum KeyAccess {
    Ok,
    /// 파일이 없다.
    Missing,
    /// 파일은 있지만 읽을 권한이 없다.
    Denied,
}

pub fn check(path: &Path) -> KeyAccess {
    match std::fs::File::open(path) {
        Ok(_) => KeyAccess::Ok,
        Err(e) if e.kind() == ErrorKind::PermissionDenied => KeyAccess::Denied,
        Err(_) if path.is_file() => KeyAccess::Denied,
        Err(_) => KeyAccess::Missing,
    }
}

/// 이 PC 사용자에게 읽기 권한을 준다. 다른 사용자의 권한은 늘리지 않는다 (OpenSSH가 경고하지 않는 상태).
#[cfg(windows)]
pub fn grant_read(path: &Path) -> anyhow::Result<()> {
    use std::os::windows::process::CommandExt;

    use anyhow::bail;

    /// 콘솔 창을 띄우지 않는다.
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let user = match (std::env::var("USERDOMAIN"), std::env::var("USERNAME")) {
        (Ok(domain), Ok(name)) if !domain.is_empty() => format!("{domain}\\{name}"),
        (_, Ok(name)) => name,
        _ => bail!(tr!("이 PC의 사용자 이름을 알 수 없습니다")),
    };
    let output = std::process::Command::new("icacls")
        .arg(path)
        .arg("/grant")
        .arg(format!("{user}:R"))
        .creation_flags(CREATE_NO_WINDOW)
        .output()?;
    if !output.status.success() || check(path) != KeyAccess::Ok {
        bail!(tr!(
            "키 파일의 권한을 고치지 못했습니다. 파일 소유자가 다른 계정이면 그 계정이나 관리자가 고쳐야 합니다 ({{path}})",
            path = path.display()
        ));
    }
    Ok(())
}

#[cfg(not(windows))]
pub fn grant_read(path: &Path) -> anyhow::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
    Ok(())
}
