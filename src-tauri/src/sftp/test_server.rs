//! 테스트·개발용 SFTP 서버 핸들러. 로컬 폴더 하나를 서버의 `/`로 보여 준다.
//! 홈 폴더는 `/home/tester`. Windows에서는 chmod가 안 되므로 권한은 메모리에만 기록한다.

use std::collections::HashMap;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::UNIX_EPOCH;

use russh_sftp::protocol::{
    Attrs, Data, File, FileAttributes, Handle, Name, OpenFlags, Packet, Status, StatusCode, Version,
};

pub const HOME: &str = "/home/tester";

enum Open {
    File(std::fs::File),
    /// 아직 보내지 않은 항목. 다 보내면 비운다.
    Dir(Option<Vec<File>>),
}

pub struct LocalSftp {
    root: PathBuf,
    handles: HashMap<String, Open>,
    next: u64,
    /// 경로별로 바꾼 권한 비트. 서버 전체(연결들)가 같이 쓴다.
    modes: Arc<Mutex<HashMap<String, u32>>>,
}

impl LocalSftp {
    pub fn new(root: PathBuf, modes: Arc<Mutex<HashMap<String, u32>>>) -> Self {
        Self {
            root,
            handles: HashMap::new(),
            next: 0,
            modes,
        }
    }

    /// `/a/../b` 같은 경로를 정리한 서버 경로.
    fn normalize(path: &str) -> String {
        let absolute = if path.starts_with('/') {
            path.to_string()
        } else {
            format!("{HOME}/{path}")
        };
        let mut parts: Vec<&str> = Vec::new();
        for part in absolute.split('/') {
            match part {
                "" | "." => {}
                ".." => {
                    parts.pop();
                }
                p => parts.push(p),
            }
        }
        format!("/{}", parts.join("/"))
    }

    /// 파일을 옮긴다 (있으면 덮어쓴다). 기록해 둔 권한도 새 이름으로 옮긴다.
    fn move_file(&self, from: &str, to: &str) -> Result<(), StatusCode> {
        std::fs::rename(self.local(from), self.local(to)).map_err(io_status)?;
        let mut modes = self.modes.lock().unwrap();
        if let Some(mode) = modes.remove(&Self::normalize(from)) {
            modes.insert(Self::normalize(to), mode);
        }
        Ok(())
    }

    fn local(&self, path: &str) -> PathBuf {
        let path = Self::normalize(path);
        path.trim_start_matches('/')
            .split('/')
            .filter(|p| !p.is_empty())
            .fold(self.root.clone(), |p, part| p.join(part))
    }

    fn attrs(&self, server_path: &str, meta: &std::fs::Metadata) -> FileAttributes {
        let mode = self
            .modes
            .lock()
            .unwrap()
            .get(&Self::normalize(server_path))
            .copied()
            .unwrap_or(if meta.is_dir() { 0o755 } else { 0o644 });
        let kind = if meta.is_dir() { 0o040000 } else { 0o100000 };
        FileAttributes {
            size: Some(meta.len()),
            uid: Some(1000),
            user: None,
            gid: Some(1000),
            group: None,
            permissions: Some(kind | mode),
            atime: None,
            mtime: meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_secs() as u32),
        }
    }

    fn stat_path(&self, path: &str) -> Result<FileAttributes, StatusCode> {
        let meta = std::fs::metadata(self.local(path)).map_err(|_| StatusCode::NoSuchFile)?;
        Ok(self.attrs(path, &meta))
    }

    fn handle(&mut self, open: Open) -> String {
        self.next += 1;
        let handle = self.next.to_string();
        self.handles.insert(handle.clone(), open);
        handle
    }
}

fn ok(id: u32) -> Status {
    Status {
        id,
        status_code: StatusCode::Ok,
        error_message: "Ok".into(),
        language_tag: "en-US".into(),
    }
}

fn io_status(e: std::io::Error) -> StatusCode {
    match e.kind() {
        std::io::ErrorKind::NotFound => StatusCode::NoSuchFile,
        std::io::ErrorKind::PermissionDenied => StatusCode::PermissionDenied,
        _ => StatusCode::Failure,
    }
}

impl russh_sftp::server::Handler for LocalSftp {
    type Error = StatusCode;

    fn unimplemented(&self) -> Self::Error {
        StatusCode::OpUnsupported
    }

    async fn init(
        &mut self,
        _version: u32,
        _ext: HashMap<String, String>,
    ) -> Result<Version, Self::Error> {
        let mut version = Version::new();
        version
            .extensions
            .insert(super::text::POSIX_RENAME.to_string(), "1".to_string());
        Ok(version)
    }

    async fn extended(
        &mut self,
        id: u32,
        request: String,
        data: Vec<u8>,
    ) -> Result<Packet, Self::Error> {
        if request != super::text::POSIX_RENAME {
            return Err(self.unimplemented());
        }
        let take = |at: usize| -> Option<(String, usize)> {
            let len = u32::from_be_bytes(data.get(at..at + 4)?.try_into().ok()?) as usize;
            let text = String::from_utf8(data.get(at + 4..at + 4 + len)?.to_vec()).ok()?;
            Some((text, at + 4 + len))
        };
        let (from, next) = take(0).ok_or(StatusCode::BadMessage)?;
        let (to, _) = take(next).ok_or(StatusCode::BadMessage)?;
        self.move_file(&from, &to)?;
        Ok(Packet::Status(ok(id)))
    }

    async fn realpath(&mut self, id: u32, path: String) -> Result<Name, Self::Error> {
        Ok(Name {
            id,
            files: vec![File::dummy(Self::normalize(&path))],
        })
    }

    async fn stat(&mut self, id: u32, path: String) -> Result<Attrs, Self::Error> {
        Ok(Attrs {
            id,
            attrs: self.stat_path(&path)?,
        })
    }

    async fn lstat(&mut self, id: u32, path: String) -> Result<Attrs, Self::Error> {
        Ok(Attrs {
            id,
            attrs: self.stat_path(&path)?,
        })
    }

    async fn fstat(&mut self, id: u32, handle: String) -> Result<Attrs, Self::Error> {
        match self.handles.get(&handle) {
            Some(Open::File(f)) => {
                let meta = f.metadata().map_err(io_status)?;
                Ok(Attrs {
                    id,
                    attrs: self.attrs("", &meta),
                })
            }
            _ => Err(StatusCode::Failure),
        }
    }

    async fn setstat(
        &mut self,
        id: u32,
        path: String,
        attrs: FileAttributes,
    ) -> Result<Status, Self::Error> {
        self.stat_path(&path)?;
        if let Some(mode) = attrs.permissions {
            self.modes
                .lock()
                .unwrap()
                .insert(Self::normalize(&path), mode & 0o7777);
        }
        Ok(ok(id))
    }

    async fn open(
        &mut self,
        id: u32,
        filename: String,
        pflags: OpenFlags,
        _attrs: FileAttributes,
    ) -> Result<Handle, Self::Error> {
        let path = self.local(&filename);
        let file = std::fs::OpenOptions::new()
            .read(pflags.contains(OpenFlags::READ))
            .write(pflags.contains(OpenFlags::WRITE) || pflags.contains(OpenFlags::APPEND))
            .append(pflags.contains(OpenFlags::APPEND))
            .create(pflags.contains(OpenFlags::CREATE))
            .create_new(pflags.contains(OpenFlags::CREATE) && pflags.contains(OpenFlags::EXCLUDE))
            .truncate(pflags.contains(OpenFlags::TRUNCATE))
            .open(path)
            .map_err(io_status)?;
        Ok(Handle {
            id,
            handle: self.handle(Open::File(file)),
        })
    }

    async fn read(
        &mut self,
        id: u32,
        handle: String,
        offset: u64,
        len: u32,
    ) -> Result<Data, Self::Error> {
        let Some(Open::File(f)) = self.handles.get_mut(&handle) else {
            return Err(StatusCode::Failure);
        };
        f.seek(SeekFrom::Start(offset)).map_err(io_status)?;
        let mut data = vec![0; len as usize];
        let n = f.read(&mut data).map_err(io_status)?;
        if n == 0 {
            return Err(StatusCode::Eof);
        }
        data.truncate(n);
        Ok(Data { id, data })
    }

    async fn write(
        &mut self,
        id: u32,
        handle: String,
        offset: u64,
        data: Vec<u8>,
    ) -> Result<Status, Self::Error> {
        let Some(Open::File(f)) = self.handles.get_mut(&handle) else {
            return Err(StatusCode::Failure);
        };
        f.seek(SeekFrom::Start(offset)).map_err(io_status)?;
        f.write_all(&data).map_err(io_status)?;
        Ok(ok(id))
    }

    async fn close(&mut self, id: u32, handle: String) -> Result<Status, Self::Error> {
        self.handles.remove(&handle);
        Ok(ok(id))
    }

    async fn opendir(&mut self, id: u32, path: String) -> Result<Handle, Self::Error> {
        let server = Self::normalize(&path);
        let dir = self.local(&server);
        let mut files = Vec::new();
        for entry in std::fs::read_dir(&dir).map_err(io_status)?.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            let Ok(meta) = entry.metadata() else { continue };
            let attrs = self.attrs(&format!("{server}/{name}"), &meta);
            files.push(File::new(name, attrs));
        }
        Ok(Handle {
            id,
            handle: self.handle(Open::Dir(Some(files))),
        })
    }

    async fn readdir(&mut self, id: u32, handle: String) -> Result<Name, Self::Error> {
        match self.handles.get_mut(&handle) {
            Some(Open::Dir(files)) => match files.take() {
                Some(files) => Ok(Name { id, files }),
                None => Err(StatusCode::Eof),
            },
            _ => Err(StatusCode::Failure),
        }
    }

    async fn mkdir(
        &mut self,
        id: u32,
        path: String,
        _attrs: FileAttributes,
    ) -> Result<Status, Self::Error> {
        std::fs::create_dir(self.local(&path)).map_err(io_status)?;
        Ok(ok(id))
    }

    async fn rmdir(&mut self, id: u32, path: String) -> Result<Status, Self::Error> {
        std::fs::remove_dir(self.local(&path)).map_err(io_status)?;
        Ok(ok(id))
    }

    async fn remove(&mut self, id: u32, filename: String) -> Result<Status, Self::Error> {
        std::fs::remove_file(self.local(&filename)).map_err(io_status)?;
        Ok(ok(id))
    }

    async fn rename(
        &mut self,
        id: u32,
        oldpath: String,
        newpath: String,
    ) -> Result<Status, Self::Error> {
        self.move_file(&oldpath, &newpath)?;
        Ok(ok(id))
    }
}

/// 서버 루트로 쓸 폴더를 만든다. `seed`면 둘러볼 만한 파일을 몇 개 넣어 둔다.
pub fn make_root(dir: &Path, seed: bool) -> PathBuf {
    let home = dir.join("home").join("tester");
    std::fs::create_dir_all(&home).unwrap();
    if seed {
        let docs = home.join("docs");
        std::fs::create_dir_all(docs.join("notes")).unwrap();
        std::fs::write(
            docs.join("readme.txt"),
            "Dorshell 개발용 SFTP 서버입니다.\n",
        )
        .unwrap();
        std::fs::write(docs.join("notes").join("todo.md"), "- 파일 전송 확인\n").unwrap();
        std::fs::write(home.join(".bashrc"), "export PS1='$ '\n").unwrap();
        std::fs::write(home.join("big.bin"), vec![7u8; 8 * 1024 * 1024]).unwrap();
        std::fs::create_dir_all(dir.join("var").join("log")).unwrap();
        std::fs::write(dir.join("var").join("log").join("syslog"), "boot ok\n").unwrap();
    }
    dir.to_path_buf()
}
