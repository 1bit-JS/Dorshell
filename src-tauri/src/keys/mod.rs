//! SSH 키 파일 다루기: 생성, 형식 확인, PuTTY(.ppk) 변환, 패스프레이즈 변경, 배포 스크립트.
//!
//! 키 목록(이름·경로·배포 기록)은 [`crate::storage`]에 저장하고, 여기서는 파일 내용만 다룬다.

use std::path::{Path, PathBuf};

use anyhow::{Context, anyhow};
use getrandom::SysRng;
use russh::keys::ssh_key::private::{KeypairData, RsaKeypair};
use russh::keys::ssh_key::rand_core::UnwrapErr;
use russh::keys::ssh_key::{EcdsaCurve, LineEnding};
use russh::keys::{Algorithm, HashAlg, PrivateKey, PublicKey, decode_secret_key};
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

/// 새로 만들 수 있는 키 종류.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum KeyType {
    Ed25519,
    Rsa3072,
    Rsa4096,
    EcdsaP256,
}

impl KeyType {
    /// 파일 이름에 쓰는 이름 (OpenSSH `id_<type>` 관례).
    pub fn file_stem(self) -> &'static str {
        match self {
            KeyType::Ed25519 => "id_ed25519",
            KeyType::Rsa3072 | KeyType::Rsa4096 => "id_rsa",
            KeyType::EcdsaP256 => "id_ecdsa",
        }
    }
}

/// 키 파일 형식.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum KeyFormat {
    Openssh,
    /// PKCS#1/PKCS#8 PEM.
    Pem,
    /// PuTTY.
    Ppk,
}

/// 키 파일을 읽은 결과.
pub enum Inspected {
    Key {
        public: PublicKey,
        format: KeyFormat,
        encrypted: bool,
    },
    /// 암호가 걸려 있어 공개키를 알려면 패스프레이즈가 필요하다 (PEM, PPK).
    NeedsPassphrase,
}

fn rng() -> UnwrapErr<SysRng> {
    UnwrapErr(SysRng)
}

/// 새 키를 만들어 (개인키 OpenSSH 텍스트, 공개키 한 줄)을 돌려준다. 패스프레이즈가 있으면 암호화한다.
pub fn generate(
    key_type: KeyType,
    comment: &str,
    passphrase: Option<&str>,
) -> anyhow::Result<(Zeroizing<String>, String)> {
    let mut rng = rng();
    let mut key = match key_type {
        KeyType::Ed25519 => PrivateKey::random(&mut rng, Algorithm::Ed25519)?,
        KeyType::EcdsaP256 => PrivateKey::random(
            &mut rng,
            Algorithm::Ecdsa {
                curve: EcdsaCurve::NistP256,
            },
        )?,
        KeyType::Rsa3072 | KeyType::Rsa4096 => {
            let bits = if key_type == KeyType::Rsa3072 {
                3072
            } else {
                4096
            };
            let keypair = RsaKeypair::random(&mut rng, bits)?;
            PrivateKey::new(KeypairData::from(keypair), comment)?
        }
    };
    key.set_comment(comment);
    let public = key.public_key().to_openssh()?;
    let key = match passphrase.filter(|p| !p.is_empty()) {
        Some(p) => key.encrypt(&mut rng, p)?,
        None => key,
    };
    Ok((key.to_openssh(LineEnding::LF)?, public))
}

fn read_text(path: &Path) -> anyhow::Result<Zeroizing<String>> {
    let text = std::fs::read_to_string(path)
        .with_context(|| tr!("키 파일을 읽을 수 없습니다: {{path}}", path = path.display()))?;
    Ok(Zeroizing::new(text))
}

fn is_ppk(text: &str) -> bool {
    text.trim_start().starts_with("PuTTY-User-Key-File-")
}

/// 암호가 걸린 PEM·PPK인지 (복호화하지 않고 머리말만 본다).
pub(crate) fn looks_encrypted(text: &str) -> bool {
    if is_ppk(text) {
        return text
            .lines()
            .find_map(|l| l.strip_prefix("Encryption:"))
            .is_some_and(|v| v.trim() != "none");
    }
    text.contains("ENCRYPTED")
}

/// 키 파일의 형식·공개키·암호 여부를 알아낸다.
/// OpenSSH 형식은 암호가 걸려 있어도 공개키를 읽을 수 있지만, PEM·PPK는 패스프레이즈가 있어야 한다.
pub fn inspect(path: &Path, passphrase: Option<&str>) -> anyhow::Result<Inspected> {
    let text = read_text(path)?;
    if let Ok(key) = PrivateKey::from_openssh(text.as_bytes()) {
        let mut public = key.public_key().clone();
        // 주석은 개인키 쪽에 들어 있다 (암호가 걸려 있으면 읽을 수 없다).
        if !key.is_encrypted() {
            public.set_comment(key.comment().clone());
        }
        return Ok(Inspected::Key {
            public,
            format: KeyFormat::Openssh,
            encrypted: key.is_encrypted(),
        });
    }
    let format = if is_ppk(&text) {
        KeyFormat::Ppk
    } else {
        KeyFormat::Pem
    };
    let encrypted = looks_encrypted(&text);
    let passphrase = passphrase.filter(|p| !p.is_empty());
    if encrypted && passphrase.is_none() {
        return Ok(Inspected::NeedsPassphrase);
    }
    let key = decode_secret_key(&text, passphrase).map_err(|e| {
        if encrypted {
            anyhow!(tr!("패스프레이즈가 올바르지 않습니다"))
        } else {
            anyhow!(tr!("지원하지 않는 키 파일입니다: {{e}}", e = e))
        }
    })?;
    Ok(Inspected::Key {
        public: key.public_key().clone(),
        format,
        encrypted,
    })
}

/// PuTTY 키를 OpenSSH 형식으로 바꾼다. 패스프레이즈가 있으면 같은 패스프레이즈로 다시 암호화한다.
pub fn ppk_to_openssh(path: &Path, passphrase: Option<&str>) -> anyhow::Result<Zeroizing<String>> {
    let text = read_text(path)?;
    let passphrase = passphrase.filter(|p| !p.is_empty());
    let key = PrivateKey::from_ppk(text.as_str(), passphrase.map(Into::into))
        .map_err(|e| anyhow!(tr!("PuTTY 키를 읽을 수 없습니다: {{e}}", e = e)))?;
    let key = match passphrase {
        Some(p) => key.encrypt(&mut rng(), p)?,
        None => key,
    };
    Ok(key.to_openssh(LineEnding::LF)?)
}

/// OpenSSH 형식 키의 패스프레이즈를 바꾼다. `new`가 없으면 암호를 푼다.
pub fn change_passphrase(
    path: &Path,
    current: Option<&str>,
    new: Option<&str>,
) -> anyhow::Result<()> {
    let text = read_text(path)?;
    let key = PrivateKey::from_openssh(text.as_bytes())
        .map_err(|_| anyhow!(tr!("OpenSSH 형식 키만 패스프레이즈를 바꿀 수 있습니다")))?;
    let key = if key.is_encrypted() {
        let current = current
            .filter(|p| !p.is_empty())
            .context(tr!("현재 패스프레이즈를 입력하세요"))?;
        key.decrypt(current)
            .map_err(|_| anyhow!(tr!("현재 패스프레이즈가 올바르지 않습니다")))?
    } else {
        key
    };
    let key = match new.filter(|p| !p.is_empty()) {
        Some(p) => key.encrypt(&mut rng(), p)?,
        None => key,
    };
    write_private(path, &key.to_openssh(LineEnding::LF)?)
}

/// 개인키 파일을 쓴다. 쓰는 도중 실패해도 기존 파일이 깨지지 않게 임시 파일에 쓴 뒤 바꾼다.
pub fn write_private(path: &Path, contents: &str) -> anyhow::Result<()> {
    let tmp = path.with_extension("tmp-ssh-project");
    std::fs::write(&tmp, contents)
        .with_context(|| tr!("키 파일을 쓸 수 없습니다: {{tmp}}", tmp = tmp.display()))?;
    std::fs::rename(&tmp, path)
        .with_context(|| tr!("키 파일을 바꿀 수 없습니다: {{path}}", path = path.display()))?;
    Ok(())
}

/// `dir` 안에서 `stem`으로 시작하는, 개인키·공개키 모두 쓰이지 않은 파일 경로.
pub fn unused_path(dir: &Path, stem: &str) -> PathBuf {
    let stem: String = stem
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || "-_.".contains(c) {
                c
            } else {
                '_'
            }
        })
        .collect();
    let stem = if stem.trim_matches('_').is_empty() {
        "key".to_string()
    } else {
        stem
    };
    (1..)
        .map(|n| match n {
            1 => dir.join(&stem),
            n => dir.join(format!("{stem}_{n}")),
        })
        .find(|p| !p.exists() && !public_path(p).exists())
        .expect("무한 반복자") // i18n-ignore
}

/// 개인키 옆의 `.pub` 파일 경로.
pub fn public_path(private: &Path) -> PathBuf {
    let mut name = private.as_os_str().to_owned();
    name.push(".pub");
    PathBuf::from(name)
}

/// 화면에 보일 알고리즘 이름. 예: "ED25519", "RSA 4096", "ECDSA P-256".
pub fn algorithm_label(key: &PublicKey) -> String {
    let data = key.key_data();
    if let Some(rsa) = data.rsa() {
        return format!("RSA {}", rsa.key_size());
    }
    if let Some(ecdsa) = data.ecdsa() {
        return match ecdsa.curve() {
            EcdsaCurve::NistP256 => "ECDSA P-256".into(),
            EcdsaCurve::NistP384 => "ECDSA P-384".into(),
            EcdsaCurve::NistP521 => "ECDSA P-521".into(),
        };
    }
    match key.algorithm() {
        Algorithm::Ed25519 => "ED25519".into(),
        other => other.as_str().to_uppercase(),
    }
}

pub fn fingerprint(key: &PublicKey) -> String {
    key.fingerprint(HashAlg::Sha256).to_string()
}

/// `authorized_keys`에 쓰는 한 줄 (주석 포함).
pub fn authorized_line(key: &PublicKey) -> anyhow::Result<String> {
    Ok(key.to_openssh()?)
}

/// 원격 서버의 `~/.ssh/authorized_keys`에 공개키를 추가하는 sh 스크립트.
/// 사용자 로그인 셸과 상관없이 동작하도록 `sh -s`의 표준 입력으로 보낸다.
/// 이미 같은 키(종류+키 본문)가 있으면 추가하지 않는다. 출력 마지막 줄이 결과 표시다.
pub fn deploy_script(key: &PublicKey) -> anyhow::Result<String> {
    let line = authorized_line(key)?;
    let body = key_body(&line);
    Ok(format!(
        r#"set -e
umask 077
mkdir -p "$HOME/.ssh"
f="$HOME/.ssh/authorized_keys"
touch "$f"
chmod 700 "$HOME/.ssh"
chmod 600 "$f"
if grep -qF {body} "$f"; then
  echo {ALREADY}
else
  if [ -s "$f" ] && [ -n "$(tail -c 1 "$f")" ]; then echo >> "$f"; fi
  printf '%s\n' {line} >> "$f"
  echo {ADDED}
fi
"#,
        body = quote(&body),
        line = quote(&line),
        ALREADY = DEPLOY_ALREADY,
        ADDED = DEPLOY_ADDED,
    ))
}

/// 원격 서버의 `~/.ssh/authorized_keys`에서 이 공개키 줄을 지우는 sh 스크립트.
/// 같은 키(종류+키 본문)가 들어 있는 줄만 지우고 다른 줄은 그대로 둔다.
/// 파일을 새로 만들지 않고 내용만 바꿔 써서 권한·소유자·심볼릭 링크를 유지한다.
pub fn undeploy_script(key: &PublicKey) -> anyhow::Result<String> {
    let body = key_body(&authorized_line(key)?);
    Ok(format!(
        r#"set -e
umask 077
f="$HOME/.ssh/authorized_keys"
if [ ! -f "$f" ] || ! grep -qF {body} "$f"; then
  echo {NOT_FOUND}
else
  tmp="$f.ssh-project.$$"
  grep -vF {body} "$f" > "$tmp" || true
  cat "$tmp" > "$f"
  rm -f "$tmp"
  echo {REMOVED}
fi
"#,
        body = quote(&body),
        NOT_FOUND = UNDEPLOY_NOT_FOUND,
        REMOVED = UNDEPLOY_REMOVED,
    ))
}

/// 주석을 뺀 "종류 본문". 같은 키인지 비교할 때 쓴다.
fn key_body(line: &str) -> String {
    let mut parts = line.split_whitespace();
    format!(
        "{} {}",
        parts.next().unwrap_or_default(),
        parts.next().unwrap_or_default()
    )
}

/// sh 작은따옴표 인용.
fn quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', r"'\''"))
}

pub const DEPLOY_ALREADY: &str = "SSH_PROJECT_KEY_ALREADY_PRESENT";
pub const DEPLOY_ADDED: &str = "SSH_PROJECT_KEY_ADDED";
pub const UNDEPLOY_REMOVED: &str = "SSH_PROJECT_KEY_REMOVED";
pub const UNDEPLOY_NOT_FOUND: &str = "SSH_PROJECT_KEY_NOT_FOUND";

pub mod access;
pub mod manage;

#[cfg(test)]
mod tests;
