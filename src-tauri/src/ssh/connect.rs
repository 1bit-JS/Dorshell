//! 서버 접속과 인증. 점프 서버가 있으면 차례로 거쳐(ProxyJump) 대상 서버에 접속한다.

use std::future::Future;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, anyhow, bail};
use russh::client;
use russh::keys::{self, HashAlg, PrivateKeyWithHashAlg, load_secret_key};
use serde::Deserialize;

use super::forward::RemoteForwards;
use super::host_key::HostKeyVerifier;
use super::known_hosts::KnownHostsFiles;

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
    /// 점프 서버 연결 (첫 번째부터). 터널이 살아 있도록 세션이 끝날 때까지 들고 있어야 한다.
    pub jumps: Vec<Session>,
    /// 대상 서버 연결의 원격 포워딩 목록.
    pub remote_forwards: RemoteForwards,
}

/// 한 번에 거칠 수 있는 점프 서버 수. 저장할 때도 같은 값으로 막는다.
pub const MAX_JUMPS: usize = 8;

/// `jumps`를 첫 번째부터 차례로 거쳐 `target`에 접속한다. 각 서버의 호스트 키를 따로 확인한다.
pub async fn connect(
    target: &Target,
    jumps: &[Target],
    known_hosts: &KnownHostsFiles,
) -> anyhow::Result<Connected> {
    if jumps.len() > MAX_JUMPS {
        bail!(tr!("점프 서버는 {{max}}개까지 거칠 수 있습니다", max = MAX_JUMPS));
    }
    let config = Arc::new(client::Config {
        keepalive_interval: Some(Duration::from_secs(30)),
        keepalive_max: 3,
        nodelay: true,
        // 기본 2MB 창이면 지연이 큰 서버에서 SFTP 내려받기가 창이 비기를 기다리느라 느리다.
        // 30ms 왕복에서 2MB는 약 19MB/s, 8MB는 약 80MB/s였다 (그 이상은 차이가 없었다).
        window_size: 8 * 1024 * 1024,
        ..Default::default()
    });

    let mut opened: Vec<Session> = Vec::with_capacity(jumps.len());
    let result = async {
        for hop in jumps {
            let session = open_hop(&config, opened.last(), hop, known_hosts, true).await?;
            opened.push(session);
        }
        let verifier = verifier(target, known_hosts);
        let remote_forwards = verifier.forwards.clone();
        let session = open_hop_with(&config, opened.last(), target, verifier, false).await?;
        anyhow::Ok((session, remote_forwards))
    }
    .await;
    match result {
        Ok((session, remote_forwards)) => Ok(Connected {
            session,
            jumps: opened,
            remote_forwards,
        }),
        Err(e) => {
            disconnect_jumps(opened).await;
            Err(e)
        }
    }
}

/// 점프 서버 연결을 대상 쪽(마지막)부터 끊는다.
pub async fn disconnect_jumps(jumps: Vec<Session>) {
    for jump in jumps.into_iter().rev() {
        let _ = jump
            .disconnect(russh::Disconnect::ByApplication, "", "en")
            .await;
    }
}

fn verifier(t: &Target, known_hosts: &KnownHostsFiles) -> HostKeyVerifier {
    HostKeyVerifier {
        host: t.host.clone(),
        port: t.port,
        files: known_hosts.clone(),
        forwards: RemoteForwards::default(),
    }
}

async fn open_hop(
    config: &Arc<client::Config>,
    via: Option<&Session>,
    hop: &Target,
    known_hosts: &KnownHostsFiles,
    is_jump: bool,
) -> anyhow::Result<Session> {
    open_hop_with(config, via, hop, verifier(hop, known_hosts), is_jump).await
}

/// `via`가 있으면 그 서버에서 `hop`으로 터널을 열어, 없으면 바로 접속해 인증까지 한다.
async fn open_hop_with(
    config: &Arc<client::Config>,
    via: Option<&Session>,
    hop: &Target,
    verifier: HostKeyVerifier,
    is_jump: bool,
) -> anyhow::Result<Session> {
    let connecting = match via {
        Some(via) => {
            let tunnel = via
                .channel_open_direct_tcpip(&hop.host, hop.port.into(), "127.0.0.1", 0)
                .await
                .with_context(|| {
                    tr!("점프 서버에서 {{host}}:{{port}}(으)로 연결할 수 없습니다", host = hop.host, port = hop.port)
                })?;
            with_timeout(client::connect_stream(config.clone(), tunnel.into_stream(), verifier)).await
        }
        None => {
            with_timeout(client::connect(
                config.clone(),
                (hop.host.as_str(), hop.port),
                verifier,
            ))
            .await
        }
    };
    let mut session = if is_jump {
        connecting.with_context(|| tr!("점프 서버 {{label}} 접속 실패", label = hop.label()))?
    } else {
        connecting.with_context(|| tr!("{{label}} 접속 실패", label = hop.label()))?
    };
    let authenticated = authenticate(&mut session, hop).await;
    if is_jump {
        authenticated.with_context(|| tr!("점프 서버 {{label}} 인증 실패", label = hop.label()))?;
    } else {
        authenticated.with_context(|| tr!("{{label}} 인증 실패", label = hop.label()))?;
    }
    Ok(session)
}

/// 키 파일에 패스프레이즈가 걸려 있는지 확인한다. 읽을 수 없는 파일이면 오류.
pub fn key_needs_passphrase(key_path: &str) -> anyhow::Result<bool> {
    match load_secret_key(key_path, None) {
        Ok(_) => Ok(false),
        Err(keys::Error::KeyIsEncrypted) => Ok(true),
        Err(e) => bail!(tr!("키 파일을 읽을 수 없습니다 ({{key_path}}): {{e}}", key_path = key_path, e = e)),
    }
}

async fn with_timeout<T>(fut: impl Future<Output = anyhow::Result<T>>) -> anyhow::Result<T> {
    tokio::time::timeout(CONNECT_TIMEOUT, fut)
        .await
        .map_err(|_| {
            anyhow!(tr!("접속 시간({{seconds}}초)이 초과되었습니다", seconds = CONNECT_TIMEOUT.as_secs()))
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
                    anyhow!(tr!("암호가 걸린 키입니다. 패스프레이즈를 입력하세요."))
                }
                // 패스프레이즈가 틀리면 복호화 단계에서 일반 암호 오류로 나온다.
                _ if passphrase.is_some() && Path::new(key_path).is_file() => anyhow!(tr!("키 패스프레이즈가 올바르지 않습니다. 저장해 둔 값이라면 세션 편집에서 다시 입력하세요.")),
                e => anyhow!(tr!("키 파일을 읽을 수 없습니다 ({{key_path}}): {{e}}", key_path = key_path, e = e)),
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
            Auth::Password { .. } => tr!("사용자 이름 또는 비밀번호가 올바르지 않습니다."),
            Auth::Key { .. } =>
                tr!("서버가 이 키를 허용하지 않았습니다. 사용자 이름과 키를 확인하세요."),
        });
    }
    Ok(())
}
