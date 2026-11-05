//! 키 목록(Store)과 키 파일 작업을 묶은 동작: 생성, 가져오기, 삭제, 패스프레이즈 변경, 화면용 정보.

use std::path::{Path, PathBuf};

use anyhow::{Context, bail};
use russh::keys::PublicKey;
use serde::Serialize;

use super::{
    Inspected, KeyFormat, KeyType, algorithm_label, fingerprint, generate, inspect, ppk_to_openssh,
    public_path, unused_path, write_private,
};
use crate::storage::{KeyDeployment, KeyRecord, Store};

/// 화면에 보여 줄 키 정보.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyInfo {
    #[serde(flatten)]
    pub record: KeyRecord,
    pub algorithm: String,
    pub fingerprint: String,
    pub comment: String,
    /// 파일을 읽을 수 없으면 `None`.
    pub format: Option<KeyFormat>,
    pub encrypted: bool,
    /// 등록된 경로에 파일이 없다 (옮겨졌거나 지워졌다).
    pub file_missing: bool,
    pub deployments: Vec<KeyDeployment>,
}

/// 가져오기 결과. 암호가 걸린 PEM·PPK는 패스프레이즈를 받아 다시 시도해야 한다.
#[derive(Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum ImportResult {
    Imported { key: Box<KeyInfo> },
    NeedsPassphrase,
}

fn describe(record: KeyRecord, deployments: Vec<KeyDeployment>) -> KeyInfo {
    let public = PublicKey::from_openssh(&record.public_key).ok();
    let path = Path::new(&record.path);
    let file_missing = !path.exists();
    let (format, encrypted) = if file_missing {
        (None, false)
    } else {
        match inspect(path, None) {
            Ok(Inspected::Key {
                format, encrypted, ..
            }) => (Some(format), encrypted),
            Ok(Inspected::NeedsPassphrase) => (Some(guess_format(path)), true),
            Err(_) => (None, false),
        }
    };
    KeyInfo {
        algorithm: public.as_ref().map(algorithm_label).unwrap_or_default(),
        fingerprint: public.as_ref().map(fingerprint).unwrap_or_default(),
        comment: public
            .as_ref()
            .map(|k| k.comment().to_string())
            .unwrap_or_default(),
        record,
        format,
        encrypted,
        file_missing,
        deployments,
    }
}

fn guess_format(path: &Path) -> KeyFormat {
    let is_ppk = std::fs::read_to_string(path)
        .map(|t| t.trim_start().starts_with("PuTTY-User-Key-File-"))
        .unwrap_or(false);
    if is_ppk {
        KeyFormat::Ppk
    } else {
        KeyFormat::Pem
    }
}

pub fn list(store: &Store) -> anyhow::Result<Vec<KeyInfo>> {
    Ok(store
        .list_keys()?
        .into_iter()
        .map(|(record, deployments)| describe(record, deployments))
        .collect())
}

fn info(store: &Store, id: &str) -> anyhow::Result<KeyInfo> {
    list(store)?
        .into_iter()
        .find(|k| k.record.id == id)
        .context(tr!("키가 존재하지 않습니다"))
}

fn path_string(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

/// 새 키를 앱 키 폴더에 만들고 등록한다.
pub fn create(
    store: &Store,
    keys_dir: &Path,
    name: &str,
    key_type: KeyType,
    comment: &str,
    passphrase: Option<&str>,
) -> anyhow::Result<KeyInfo> {
    if name.trim().is_empty() {
        bail!(tr!("키 이름을 입력하세요"));
    }
    std::fs::create_dir_all(keys_dir)
        .with_context(|| tr!("키 폴더를 만들 수 없습니다: {{keys_dir}}", keys_dir = keys_dir.display()))?;
    let (private, public) = generate(key_type, comment.trim(), passphrase)?;
    let path = unused_path(keys_dir, key_type.file_stem());
    write_private(&path, &private)?;
    std::fs::write(public_path(&path), format!("{public}\n"))?;
    let record = store.add_key(name, &path_string(&path), &public, true)?;
    info(store, &record.id)
}

/// 기존 키 파일을 등록한다. PuTTY 키는 OpenSSH 형식으로 바꿔 앱 키 폴더에 저장하고 그것을 등록한다.
pub fn import(
    store: &Store,
    keys_dir: &Path,
    path: &Path,
    name: &str,
    passphrase: Option<&str>,
) -> anyhow::Result<ImportResult> {
    let (public, format) = match inspect(path, passphrase)? {
        Inspected::NeedsPassphrase => return Ok(ImportResult::NeedsPassphrase),
        Inspected::Key { public, format, .. } => (public, format),
    };
    let name = match name.trim() {
        "" => path
            .file_stem()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| tr!("키")),
        n => n.to_string(),
    };
    let public_line = public.to_openssh()?;

    let (registered, managed): (PathBuf, bool) = if format == KeyFormat::Ppk {
        std::fs::create_dir_all(keys_dir)?;
        let stem = path
            .file_stem()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| "imported".into());
        let target = unused_path(keys_dir, &stem);
        write_private(&target, &ppk_to_openssh(path, passphrase)?)?;
        std::fs::write(public_path(&target), format!("{public_line}\n"))?;
        (target, true)
    } else {
        let canonical = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
        (strip_verbatim(canonical), false)
    };

    let path = path_string(&registered);
    if let Some(existing) = store.key_id_by_path(&path)? {
        bail!(tr!("이미 등록된 키입니다 ({{name}})", name = store.get_key(&existing)?.name));
    }
    let record = store.add_key(&name, &path, &public_line, managed)?;
    Ok(ImportResult::Imported {
        key: Box::new(info(store, &record.id)?),
    })
}

/// Windows의 `canonicalize`가 붙이는 `\\?\` 접두사를 뗀다.
fn strip_verbatim(path: PathBuf) -> PathBuf {
    let s = path.to_string_lossy();
    match s.strip_prefix(r"\\?\") {
        Some(rest) if !rest.starts_with("UNC\\") => PathBuf::from(rest),
        _ => path,
    }
}

/// 목록에서 지운다. 앱이 만든 키이고 `delete_files`이면 키 파일(.pub 포함)도 지운다.
pub fn remove(store: &Store, id: &str, delete_files: bool) -> anyhow::Result<()> {
    let record = store.get_key(id)?;
    if delete_files && record.managed {
        let path = Path::new(&record.path);
        for p in [path.to_path_buf(), public_path(path)] {
            match std::fs::remove_file(&p) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => {
                    return Err(e)
                        .with_context(|| tr!("파일을 지울 수 없습니다: {{path}}", path = p.display()));
                }
            }
        }
    }
    store.remove_key(id)
}

pub fn change_passphrase(
    store: &Store,
    id: &str,
    current: Option<&str>,
    new: Option<&str>,
) -> anyhow::Result<KeyInfo> {
    let record = store.get_key(id)?;
    super::change_passphrase(Path::new(&record.path), current, new)?;
    info(store, id)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(name: &str) -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures")
            .join(name)
    }

    fn keys_dir() -> PathBuf {
        std::env::temp_dir().join(format!("ssh-project-keydir-{}", uuid::Uuid::new_v4()))
    }

    fn imported(result: ImportResult) -> KeyInfo {
        match result {
            ImportResult::Imported { key } => *key,
            ImportResult::NeedsPassphrase => panic!("패스프레이즈가 필요하다고 나왔습니다"),
        }
    }

    #[test]
    fn create_writes_files_and_registers() {
        let store = Store::open_in_memory().unwrap();
        let dir = keys_dir();
        let key = create(
            &store,
            &dir,
            "업무용",
            KeyType::Ed25519,
            "me@pc",
            Some("pw"),
        )
        .unwrap();
        assert_eq!(key.algorithm, "ED25519");
        assert!(key.encrypted && key.record.managed && !key.file_missing);
        assert_eq!(key.comment, "me@pc");
        assert!(key.fingerprint.starts_with("SHA256:"));
        let pub_file = std::fs::read_to_string(public_path(Path::new(&key.record.path))).unwrap();
        assert_eq!(pub_file.trim(), key.record.public_key);

        // 같은 종류를 또 만들면 다른 파일 이름을 쓴다.
        let second = create(&store, &dir, "두번째", KeyType::Ed25519, "", None).unwrap();
        assert_ne!(second.record.path, key.record.path);

        remove(&store, &key.record.id, true).unwrap();
        assert!(!Path::new(&key.record.path).exists());
        assert_eq!(list(&store).unwrap().len(), 1);
    }

    #[test]
    fn import_registers_in_place_or_converts_ppk() {
        let store = Store::open_in_memory().unwrap();
        let dir = keys_dir();

        let pem = imported(import(&store, &dir, &fixture("client_rsa.pem"), "", None).unwrap());
        assert_eq!(pem.record.name, "client_rsa");
        assert!(!pem.record.managed);
        assert_eq!(pem.format, Some(KeyFormat::Pem));
        assert!(Path::new(&pem.record.path).ends_with("client_rsa.pem"));
        assert!(import(&store, &dir, &fixture("client_rsa.pem"), "again", None).is_err());

        let enc = fixture("client_rsa_enc.ppk");
        assert!(matches!(
            import(&store, &dir, &enc, "putty", None).unwrap(),
            ImportResult::NeedsPassphrase
        ));
        let ppk = imported(import(&store, &dir, &enc, "putty", Some("secret")).unwrap());
        assert!(ppk.record.managed && ppk.encrypted);
        assert_eq!(ppk.format, Some(KeyFormat::Openssh));
        assert!(Path::new(&ppk.record.path).starts_with(&dir));
        assert_eq!(ppk.fingerprint, pem.fingerprint);

        // 가져온(앱이 만들지 않은) 키는 파일을 지우지 않는다.
        remove(&store, &pem.record.id, true).unwrap();
        assert!(fixture("client_rsa.pem").exists());
    }

    #[test]
    fn missing_file_is_reported() {
        let store = Store::open_in_memory().unwrap();
        let dir = keys_dir();
        let key = create(&store, &dir, "k", KeyType::Ed25519, "", None).unwrap();
        std::fs::remove_file(&key.record.path).unwrap();
        let listed = list(&store).unwrap().remove(0);
        assert!(listed.file_missing);
        assert_eq!(listed.algorithm, "ED25519");
    }
}
