//! 서버 접속과 인증. 점프 서버가 있으면 그 위로 터널을 열어 대상 서버에 접속한다.

use std::future::Future;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, anyhow, bail};
use russh::client;
use russh::keys::{self, HashAlg, PrivateKeyWithHashAlg, load_secret_key};
use serde::Deserialize;

use super::host_key::{HostKeyCheck, HostKeyVerifier};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);

pub type Session = client::Handle<HostKeyVerifier>;

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Auth {
    Password {
        password: String,
    },
    /// PEM(PKCS#1/PKCS#8), OpenSSH, PuTTY(.ppk) 개인키 파일.
    #[serde(rename_all = "camelCase")]
    Key {
        key_path: String,
        passphrase: Option<String>,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    pub host: String,
    pub port: u16,
    pub username: String,
    pub auth: Auth,
}

impl Target {
    fn label(&self) -> String {
        format!("{}@{}:{}", self.username, self.host, self.port)
    }
}

pub struct Connected {
    pub session: Session,
    /// 점프 서버 연결. 터널이 살아 있도록 세션이 끝날 때까지 들고 있어야 한다.
    pub jump: Option<Session>,
    /// 이번에 새로 저장한 호스트 키 (호스트, 지문).
    pub learned_host_keys: Vec<(String, String)>,
}

pub async fn connect(
    target: &Target,
    jump: Option<&Target>,
    app_known_hosts: &Path,
) -> anyhow::Result<Connected> {
    let config = Arc::new(client::Config {
        keepalive_interval: Some(Duration::from_secs(30)),
        keepalive_max: 3,
        nodelay: true,
        ..Default::default()
    });
    let mut learned_host_keys = Vec::new();
    let verifier = |t: &Target| {
        let check = HostKeyCheck::default();
        let verifier = HostKeyVerifier {
            host: t.host.clone(),
            port: t.port,
            app_known_hosts: app_known_hosts.to_path_buf(),
            result: check.clone(),
        };
        (verifier, check)
    };

    let jump_session = match jump {
        Some(j) => {
            let (v, check) = verifier(j);
            let mut session = with_timeout(client::connect(
                config.clone(),
                (j.host.as_str(), j.port),
                v,
            ))
            .await
            .with_context(|| format!("점프 서버 {} 접속 실패", j.label()))?;
            learned_host_keys.extend(check.learned().map(|fp| (j.host.clone(), fp)));
            authenticate(&mut session, j)
                .await
                .with_context(|| format!("점프 서버 {} 인증 실패", j.label()))?;
            Some(session)
        }
        None => None,
    };

    let (v, check) = verifier(target);
    let connecting = match &jump_session {
        Some(js) => {
            let tunnel = js
                .channel_open_direct_tcpip(&target.host, target.port.into(), "127.0.0.1", 0)
                .await
                .with_context(|| {
                    format!(
                        "점프 서버에서 {}:{}(으)로 연결할 수 없습니다",
                        target.host, target.port
                    )
                })?;
            with_timeout(client::connect_stream(config, tunnel.into_stream(), v)).await
        }
        None => {
            with_timeout(client::connect(
                config,
                (target.host.as_str(), target.port),
                v,
            ))
            .await
        }
    };
    let mut session = connecting.with_context(|| format!("{} 접속 실패", target.label()))?;
    learned_host_keys.extend(check.learned().map(|fp| (target.host.clone(), fp)));
    authenticate(&mut session, target)
        .await
        .with_context(|| format!("{} 인증 실패", target.label()))?;

    Ok(Connected {
        session,
        jump: jump_session,
        learned_host_keys,
    })
}

/// 키 파일에 패스프레이즈가 걸려 있는지 확인한다. 읽을 수 없는 파일이면 오류.
pub fn key_needs_passphrase(key_path: &str) -> anyhow::Result<bool> {
    match load_secret_key(key_path, None) {
        Ok(_) => Ok(false),
        Err(keys::Error::KeyIsEncrypted) => Ok(true),
        Err(e) => bail!("키 파일을 읽을 수 없습니다 ({key_path}): {e}"),
    }
}

async fn with_timeout<T>(fut: impl Future<Output = anyhow::Result<T>>) -> anyhow::Result<T> {
    tokio::time::timeout(CONNECT_TIMEOUT, fut)
        .await
        .map_err(|_| {
            anyhow!(
                "접속 시간({}초)이 초과되었습니다",
                CONNECT_TIMEOUT.as_secs()
            )
        })?
}

async fn authenticate(session: &mut Session, target: &Target) -> anyhow::Result<()> {
    let result = match &target.auth {
        Auth::Password { password } => {
            session
                .authenticate_password(&target.username, password)
                .await?
        }
        Auth::Key {
            key_path,
            passphrase,
        } => {
            let passphrase = passphrase.as_deref().filter(|p| !p.is_empty());
            let key = load_secret_key(key_path, passphrase).map_err(|e| match e {
                keys::Error::KeyIsEncrypted => {
                    anyhow!("암호가 걸린 키입니다. 패스프레이즈를 입력하세요.")
                }
                // 패스프레이즈가 틀리면 복호화 단계에서 일반 암호 오류로 나온다.
                _ if passphrase.is_some() && Path::new(key_path).is_file() => anyhow!(
                    "키 패스프레이즈가 올바르지 않습니다. 저장해 둔 값이라면 세션 편집에서 다시 입력하세요."
                ),
                e => anyhow!("키 파일을 읽을 수 없습니다 ({key_path}): {e}"),
            })?;
            let hash_alg = if key.algorithm().is_rsa() {
                // 서버가 server-sig-algs를 알려 주지 않으면 요즘 서버가 지원하는 SHA-256을 시도한다.
                session
                    .best_supported_rsa_hash()
                    .await?
                    .unwrap_or(Some(HashAlg::Sha256))
            } else {
                None
            };
            let key = PrivateKeyWithHashAlg::new(Arc::new(key), hash_alg);
            session
                .authenticate_publickey(&target.username, key)
                .await?
        }
    };
    if !result.success() {
        bail!(match target.auth {
            Auth::Password { .. } => "사용자 이름 또는 비밀번호가 올바르지 않습니다.",
            Auth::Key { .. } =>
                "서버가 이 키를 허용하지 않았습니다. 사용자 이름과 키를 확인하세요.",
        });
    }
    Ok(())
}
