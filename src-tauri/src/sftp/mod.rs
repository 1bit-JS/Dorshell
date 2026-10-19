//! 파일 브라우저: 원격(SFTP)과 로컬 파일 목록·작업, 전송 큐.
//!
//! 원격 경로는 서버 기준 POSIX 경로 문자열(`/home/user/a.txt`), 로컬 경로는 Windows 경로다.

pub mod local;
pub mod remote;
pub mod text;
pub mod transfer;

#[cfg(test)]
pub mod test_server;
#[cfg(test)]
mod tests;

use serde::Serialize;

#[derive(Serialize, Debug, Clone, Copy, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum EntryKind {
    Dir,
    File,
    /// 장치·소켓 등. 전송하지 않는다.
    Other,
}

/// 파일 목록의 한 줄.
#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct FileEntry {
    pub name: String,
    pub path: String,
    /// 심볼릭 링크는 가리키는 대상의 종류.
    pub kind: EntryKind,
    pub symlink: bool,
    pub size: u64,
    /// 유닉스 시간(초).
    pub modified: Option<u64>,
    /// 원격 파일의 권한 비트 (`0o755` 등). 로컬은 없다.
    pub permissions: Option<u32>,
    /// 점으로 시작하거나 Windows 숨김 속성이 있다.
    pub hidden: bool,
}

/// 폴더 하나의 내용.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Listing {
    /// 실제로 연 경로 (`~`, `.`, `..` 등을 풀어 쓴 것). 로컬에서 빈 문자열이면 드라이브 목록이다.
    pub path: String,
    /// 위 폴더. 맨 위면 `None`.
    pub parent: Option<String>,
    pub entries: Vec<FileEntry>,
}

/// 폴더 먼저, 그다음 이름순 (대소문자 무시).
fn sort_entries(entries: &mut [FileEntry]) {
    entries.sort_by(|a, b| {
        (a.kind != EntryKind::Dir)
            .cmp(&(b.kind != EntryKind::Dir))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
}

/// 다른 쪽에 같은 이름이 있을 때 "이름 (1).확장자" 식으로 바꾼 이름.
pub fn numbered_name(name: &str, n: u32) -> String {
    // 점으로 시작하는 이름(.bashrc)이나 확장자가 없는 이름은 끝에 붙인다.
    match name.rfind('.') {
        Some(dot) if dot > 0 => format!("{} ({n}){}", &name[..dot], &name[dot..]),
        _ => format!("{name} ({n})"),
    }
}
