//! known_hosts 파일 읽기·쓰기.
//!
//! 사용자 `~/.ssh/known_hosts`는 읽기만 하고, 앱에서 신뢰한 키는 앱 전용 파일에 기록한다.
//! 앱 파일은 이 모듈만 쓰므로 해시하지 않은 `호스트 키종류 키` 형식만 다룬다.

use std::path::{Path, PathBuf};

use anyhow::Context;
use russh::keys::{self, HashAlg, PublicKey};
use serde::Serialize;

/// 파일에 기록된 호스트 키 한 줄.
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct KnownHost {
    /// 해시된 호스트(`|1|...`)면 `None`.
    pub host: Option<String>,
    pub port: u16,
    pub algorithm: String,
    pub fingerprint: String,
}

/// 기록과 서버 키를 비교한 결과.
#[derive(Debug, PartialEq)]
pub enum Lookup {
    Trusted,
    Unknown,
    /// `@revoked`로 표시된 키. 사용자가 신뢰할 수 없고 접속을 거부한다.
    Revoked,
    /// 같은 종류의 다른 키가 기록되어 있다.
    Changed {
        previous: String,
        source: Source,
    },
}

#[derive(Serialize, Debug, Clone, Copy, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Source {
    App,
    User,
}

/// 접속할 때 확인하는 두 파일.
#[derive(Clone, Debug)]
pub struct KnownHostsFiles {
    /// 앱이 기록하는 파일.
    pub app: PathBuf,
    /// 사용자 `~/.ssh/known_hosts`. 읽기만 한다.
    pub user: Option<PathBuf>,
}

impl KnownHostsFiles {
    pub fn new(app: PathBuf) -> Self {
        let user = std::env::home_dir().map(|home| home.join(".ssh").join("known_hosts"));
        Self { app, user }
    }
}

/// known_hosts에 쓰는 호스트 표기. 22번이 아닌 포트는 `[호스트]:포트`.
fn host_pattern(host: &str, port: u16) -> String {
    if port == 22 {
        host.to_string()
    } else {
        format!("[{host}]:{port}")
    }
}

fn parse_host(entry: &str) -> (String, u16) {
    if let Some(rest) = entry.strip_prefix('[')
        && let Some((host, port)) = rest.split_once("]:")
        && let Ok(port) = port.parse()
    {
        return (host.to_string(), port);
    }
    (entry.to_string(), 22)
}

/// 주석·빈 줄·`@cert-authority` 같은 표시가 붙은 줄·읽을 수 없는 키는 `None`.
fn parse_line(line: &str) -> Option<(&str, PublicKey)> {
    let line = line.trim();
    if line.is_empty() || line.starts_with('#') || line.starts_with('@') {
        return None;
    }
    let mut fields = line.split_whitespace();
    let hosts = fields.next()?;
    let algorithm = fields.next()?;
    let body = fields.next()?;
    let key = PublicKey::from_openssh(&format!("{algorithm} {body}")).ok()?;
    Some((hosts, key))
}

/// `@revoked` 줄에 이 키가 있는가. 호스트 칸은 보지 않는다: 폐기된 키는 어느 호스트에서 보여도
/// 믿을 이유가 없고, 그래서 해시된 호스트 칸을 풀지 않아도 된다.
/// russh의 known_hosts 읽기는 이 표시를 호스트 이름으로 읽어 그냥 지나치므로 따로 찾는다.
fn is_revoked(text: &str, key: &PublicKey) -> bool {
    text.lines().any(|line| {
        let mut fields = line.split_whitespace();
        if fields.next() != Some("@revoked") {
            return false;
        }
        let (Some(_hosts), Some(algorithm), Some(body)) =
            (fields.next(), fields.next(), fields.next())
        else {
            return false;
        };
        PublicKey::from_openssh(&format!("{algorithm} {body}"))
            .is_ok_and(|revoked| revoked.key_data() == key.key_data())
    })
}

fn fingerprint(key: &PublicKey) -> String {
    key.fingerprint(HashAlg::Sha256).to_string()
}

fn read(path: &Path) -> anyhow::Result<String> {
    match std::fs::read_to_string(path) {
        Ok(text) => Ok(text),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(e) => Err(e).with_context(|| tr!("{{path}}을(를) 읽을 수 없습니다", path = path.display())),
    }
}

/// 파일의 모든 호스트 키. 한 줄에 호스트가 여럿이면 호스트마다 하나씩 나온다.
pub fn list(path: &Path) -> anyhow::Result<Vec<KnownHost>> {
    let text = read(path)?;
    let mut hosts = Vec::new();
    for (patterns, key) in text.lines().filter_map(parse_line) {
        for entry in patterns.split(',') {
            let (host, port) = if entry.starts_with("|1|") {
                (None, 22)
            } else {
                let (host, port) = parse_host(entry);
                (Some(host), port)
            };
            hosts.push(KnownHost {
                host,
                port,
                algorithm: key.algorithm().to_string(),
                fingerprint: fingerprint(&key),
            });
        }
    }
    Ok(hosts)
}

/// 앱 파일에서 서버 키를 찾는다.
fn lookup_app(path: &Path, host: &str, port: u16, key: &PublicKey) -> anyhow::Result<Lookup> {
    let pattern = host_pattern(host, port);
    let text = read(path)?;
    let mut result = Lookup::Unknown;
    for (patterns, recorded) in text.lines().filter_map(parse_line) {
        if !patterns.split(',').any(|p| p == pattern) || recorded.algorithm() != key.algorithm() {
            continue;
        }
        if recorded.key_data() == key.key_data() {
            return Ok(Lookup::Trusted);
        }
        result = Lookup::Changed {
            previous: fingerprint(&recorded),
            source: Source::App,
        };
    }
    Ok(result)
}

/// 사용자 파일에서 찾는다. 해시된 호스트도 russh가 맞춰 본다. 읽을 수 없으면 기록이 없는 것으로 본다.
fn lookup_user(path: &Path, host: &str, port: u16, key: &PublicKey) -> Lookup {
    match keys::check_known_hosts_path(host, port, key, path) {
        Ok(true) => Lookup::Trusted,
        Err(keys::Error::KeyChanged { .. }) => {
            let previous = keys::known_hosts::known_host_keys_path(host, port, path)
                .unwrap_or_default()
                .into_iter()
                .find(|(_, k)| k.algorithm() == key.algorithm())
                .map(|(_, k)| fingerprint(&k))
                .unwrap_or_default();
            Lookup::Changed {
                previous,
                source: Source::User,
            }
        }
        _ => Lookup::Unknown,
    }
}

/// 앱 파일을 먼저 본다. 사용자 파일의 옛 기록을 앱에서 새 키로 바꿔 신뢰했을 수 있기 때문이다.
pub fn lookup(
    app_path: &Path,
    user_path: Option<&Path>,
    host: &str,
    port: u16,
    key: &PublicKey,
) -> anyhow::Result<Lookup> {
    // 폐기가 가장 먼저다. 예전에 앱에서 신뢰한 키여도 지금 폐기됐으면 접속하지 않는다.
    let user_text = user_path.and_then(|p| read(p).ok()).unwrap_or_default();
    if is_revoked(&read(app_path)?, key) || is_revoked(&user_text, key) {
        return Ok(Lookup::Revoked);
    }
    let app = lookup_app(app_path, host, port, key)?;
    if app != Lookup::Unknown {
        return Ok(app);
    }
    Ok(user_path.map_or(Lookup::Unknown, |p| lookup_user(p, host, port, key)))
}

/// 앱 파일에서 이 호스트·키 종류의 줄을 지우고, `append`가 있으면 새 줄로 넣는다. 지운 줄이 있었는지 돌려준다.
fn rewrite(
    path: &Path,
    host: &str,
    port: u16,
    algorithm: &str,
    append: Option<&PublicKey>,
) -> anyhow::Result<bool> {
    let pattern = host_pattern(host, port);
    let text = read(path)?;
    let mut removed = false;
    let mut lines: Vec<String> = Vec::new();
    for line in text.lines() {
        let matches = parse_line(line).is_some_and(|(patterns, key)| {
            key.algorithm().as_str() == algorithm && patterns.split(',').any(|p| p == pattern)
        });
        if matches {
            removed = true;
        } else {
            lines.push(line.to_string());
        }
    }
    if let Some(key) = append {
        lines.push(format!("{pattern} {}", key.to_openssh()?));
    }

    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let mut out = lines.join("\n");
    if !out.is_empty() {
        out.push('\n');
    }
    // 쓰다가 끊겨도 기존 파일이 깨지지 않도록 임시 파일에 쓰고 바꾼다.
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, out)?;
    std::fs::rename(&tmp, path).with_context(|| tr!("{{path}}에 쓸 수 없습니다", path = path.display()))?;
    Ok(removed)
}

/// 이 키를 신뢰한다. 같은 호스트의 같은 종류 키 기록은 바꾼다.
pub fn trust(path: &Path, host: &str, port: u16, key: &PublicKey) -> anyhow::Result<()> {
    rewrite(path, host, port, key.algorithm().as_str(), Some(key)).map(|_| ())
}

/// 앱 파일에서 기록을 지운다. 지운 줄이 있었는지 돌려준다.
pub fn remove(path: &Path, host: &str, port: u16, algorithm: &str) -> anyhow::Result<bool> {
    rewrite(path, host, port, algorithm, None)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture_key(name: &str) -> PublicKey {
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures")
            .join(name);
        PublicKey::from_openssh(&std::fs::read_to_string(path).unwrap()).unwrap()
    }

    fn temp_file() -> PathBuf {
        std::env::temp_dir()
            .join(format!("ssh-project-kh-{}", uuid::Uuid::new_v4()))
            .join("known_hosts")
    }

    #[test]
    fn trust_lookup_replace_remove() {
        let path = temp_file();
        let a = fixture_key("client_ed25519_enc.pub");
        let b = fixture_key("host_ed25519.pub");
        let rsa = fixture_key("client_rsa.pem.pub");

        assert_eq!(
            lookup(&path, None, "srv", 2222, &a).unwrap(),
            Lookup::Unknown
        );
        trust(&path, "srv", 2222, &a).unwrap();
        trust(&path, "srv", 22, &rsa).unwrap();
        assert_eq!(
            lookup(&path, None, "srv", 2222, &a).unwrap(),
            Lookup::Trusted
        );
        // 포트가 다르면 다른 호스트다.
        assert_eq!(lookup(&path, None, "srv", 22, &a).unwrap(), Lookup::Unknown);
        assert_eq!(
            lookup(&path, None, "srv", 22, &rsa).unwrap(),
            Lookup::Trusted
        );

        assert_eq!(
            lookup(&path, None, "srv", 2222, &b).unwrap(),
            Lookup::Changed {
                previous: fingerprint(&a),
                source: Source::App
            }
        );
        trust(&path, "srv", 2222, &b).unwrap();
        assert_eq!(
            lookup(&path, None, "srv", 2222, &b).unwrap(),
            Lookup::Trusted
        );

        let listed = list(&path).unwrap();
        assert_eq!(listed.len(), 2, "{listed:?}");
        assert_eq!(listed[1].host.as_deref(), Some("srv"));
        assert_eq!(listed[1].port, 2222);
        assert_eq!(listed[1].fingerprint, fingerprint(&b));

        assert!(remove(&path, "srv", 2222, "ssh-ed25519").unwrap());
        assert!(!remove(&path, "srv", 2222, "ssh-ed25519").unwrap());
        assert_eq!(
            lookup(&path, None, "srv", 2222, &b).unwrap(),
            Lookup::Unknown
        );
        assert_eq!(list(&path).unwrap().len(), 1);
    }

    #[test]
    fn revoked_key_wins_over_every_trust_record() {
        let app = temp_file();
        let user = temp_file();
        std::fs::create_dir_all(user.parent().unwrap()).unwrap();
        let revoked = fixture_key("host_ed25519.pub");
        let other = fixture_key("client_ed25519_enc.pub");
        trust(&app, "srv", 22, &revoked).unwrap();
        trust(&app, "srv", 22, &other).unwrap();
        std::fs::write(
            &user,
            format!(
                "srv {key}\n@revoked *.example.com {key} comment\n",
                key = revoked.to_openssh().unwrap()
            ),
        )
        .unwrap();

        assert_eq!(
            lookup(&app, Some(&user), "srv", 22, &revoked).unwrap(),
            Lookup::Revoked
        );
        // 호스트 칸이 달라도, 처음 보는 호스트여도 거부한다.
        assert_eq!(
            lookup(&app, Some(&user), "new-host", 22, &revoked).unwrap(),
            Lookup::Revoked
        );
        // 다른 키에는 영향이 없다.
        assert_ne!(
            lookup(&app, Some(&user), "new-host", 22, &other).unwrap(),
            Lookup::Revoked
        );
        // 탭으로 띄운 줄도 알아본다.
        std::fs::write(
            &user,
            format!(
                "@revoked\t*\t{}\n",
                revoked.to_openssh().unwrap().replacen(' ', "\t", 1)
            ),
        )
        .unwrap();
        assert_eq!(
            lookup(&app, Some(&user), "srv", 22, &revoked).unwrap(),
            Lookup::Revoked
        );
    }

    #[test]
    fn app_record_overrides_user_file() {
        let app = temp_file();
        let user = temp_file();
        std::fs::create_dir_all(user.parent().unwrap()).unwrap();
        let old = fixture_key("client_ed25519_enc.pub");
        let new = fixture_key("host_ed25519.pub");
        std::fs::write(
            &user,
            format!(
                "# comment\n@cert-authority * {}\n[srv]:2222 {}\n",
                old.to_openssh().unwrap(),
                old.to_openssh().unwrap()
            ),
        )
        .unwrap();

        assert_eq!(
            lookup(&app, Some(&user), "srv", 2222, &new).unwrap(),
            Lookup::Changed {
                previous: fingerprint(&old),
                source: Source::User
            }
        );
        trust(&app, "srv", 2222, &new).unwrap();
        assert_eq!(
            lookup(&app, Some(&user), "srv", 2222, &new).unwrap(),
            Lookup::Trusted
        );
        // 표시가 붙은 줄은 목록에서 뺀다.
        assert_eq!(list(&user).unwrap().len(), 1);
    }
}
