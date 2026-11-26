//! SSH 에이전트(키를 대신 보관하고 서명해 주는 프로그램)와 이야기한다.
//!
//! 에이전트끼리 쓰는 말(프로토콜)은 같고, Windows에서는 통로가 두 가지다.
//! - OpenSSH 이름 있는 파이프: Windows OpenSSH Agent, Bitwarden, 1Password, KeePassXC 등
//! - Pageant: PuTTY Pageant, KeeAgent, gpg4win(PuTTY 지원) 등
//!
//! 어느 통로를 쓸지는 세션마다 고른다 ([`AgentSource`]). 고르지 않으면 `SSH_AUTH_SOCK`,
//! OpenSSH 기본 파이프, Pageant 순서로 찾는다.

use anyhow::{Context, anyhow};
use russh::keys::HashAlg;
use russh::keys::agent::AgentIdentity;
use russh::keys::agent::client::{AgentClient, AgentStream};
use serde::Serialize;

/// Windows OpenSSH와 같은 기본 파이프. Bitwarden·1Password도 이 이름을 쓴다.
pub const DEFAULT_PIPE: &str = r"\\.\pipe\openssh-ssh-agent";
/// 세션에 저장하는 값: Pageant를 쓴다.
pub const PAGEANT: &str = "pageant";

pub type Stream = Box<dyn AgentStream + Send + Unpin>;
pub type Client = AgentClient<Stream>;

/// 쓸 에이전트.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum AgentSource {
    /// `SSH_AUTH_SOCK` → OpenSSH 기본 파이프 → Pageant 순서로 찾는다.
    Auto,
    Pageant,
    /// 이름 있는 파이프 경로 (`\\.\pipe\...`). 유닉스에서는 소켓 경로.
    Pipe(String),
}

impl AgentSource {
    /// 세션에 저장한 값. 비어 있으면 자동.
    pub fn parse(value: Option<&str>) -> Self {
        match value.map(str::trim).filter(|v| !v.is_empty()) {
            None => Self::Auto,
            Some(v) if v.eq_ignore_ascii_case(PAGEANT) => Self::Pageant,
            Some(v) => Self::Pipe(v.to_string()),
        }
    }
}

/// 에이전트에 들어 있는 키 하나 (세션 편집에서 고르는 목록).
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AgentKey {
    /// `SHA256:...`. 세션에는 이 값을 저장해 쓸 키를 고른다.
    pub fingerprint: String,
    pub algorithm: String,
    pub comment: String,
    /// OpenSSH 인증서면 `true`.
    pub certificate: bool,
    /// `authorized_keys`에 넣을 공개키 한 줄 (`ssh-ed25519 AAAA... 주석`). 인증서면 그 안의 키.
    pub public_key: String,
}

/// 찾은 에이전트에 들어 있는 키 목록과, 어느 에이전트였는지.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AgentKeys {
    pub source: String,
    pub keys: Vec<AgentKey>,
}

pub fn fingerprint(identity: &AgentIdentity) -> String {
    identity.public_key().fingerprint(HashAlg::Sha256).to_string()
}

pub fn describe(identity: &AgentIdentity) -> AgentKey {
    let mut key = identity.public_key().into_owned();
    // 서버의 authorized_keys에서 어느 키인지 알아볼 수 있게 에이전트의 주석을 붙인다.
    key.set_comment(identity.comment());
    AgentKey {
        fingerprint: key.fingerprint(HashAlg::Sha256).to_string(),
        algorithm: key.algorithm().to_string(),
        comment: identity.comment().to_string(),
        certificate: matches!(identity, AgentIdentity::Certificate { .. }),
        public_key: key.to_openssh().unwrap_or_default(),
    }
}

/// 에이전트에 이어 키 목록을 받는다. (에이전트, 키 목록, 어느 에이전트였는지)
pub async fn connect(source: &AgentSource) -> anyhow::Result<(Client, Vec<AgentIdentity>, String)> {
    let candidates: Vec<AgentSource> = match source {
        AgentSource::Auto => {
            let mut list = Vec::new();
            if let Some(sock) = std::env::var("SSH_AUTH_SOCK").ok().filter(|s| !s.trim().is_empty()) {
                list.push(AgentSource::Pipe(sock));
            }
            list.push(AgentSource::Pipe(DEFAULT_PIPE.to_string()));
            #[cfg(windows)]
            list.push(AgentSource::Pageant);
            list.dedup();
            list
        }
        other => vec![other.clone()],
    };
    let mut errors = Vec::new();
    for candidate in candidates {
        let label = label(&candidate);
        let attempt = async {
            let mut client = AgentClient::connect(open(&candidate).await?);
            let identities = client
                .request_identities()
                .await
                .context(tr!("에이전트가 응답하지 않습니다"))?;
            anyhow::Ok((client, identities))
        };
        match attempt.await {
            Ok((client, identities)) => return Ok((client, identities, label)),
            Err(e) => errors.push(format!("{label}: {e:#}")),
        }
    }
    Err(anyhow!(tr!(
        "SSH 에이전트를 찾을 수 없습니다. Bitwarden·1Password 같은 앱의 SSH 에이전트를 켰는지, 또는 OpenSSH Agent나 Pageant가 실행 중인지 확인하세요. ({{details}})",
        details = errors.join("; ")
    )))
}

/// 에이전트에 들어 있는 키 목록 (세션 편집에서 쓸 키를 고른다).
pub async fn list_keys(source: &AgentSource) -> anyhow::Result<AgentKeys> {
    let (_, identities, source) = connect(source).await?;
    Ok(AgentKeys {
        source,
        keys: identities.iter().map(describe).collect(),
    })
}

/// 에이전트 포워딩에 쓸 날것의 통로. 서버가 보낸 요청을 그대로 넘긴다.
pub async fn open_stream(source: &AgentSource) -> anyhow::Result<Stream> {
    match source {
        AgentSource::Auto => Ok(connect(source).await?.0.into_inner()),
        other => open(other).await,
    }
}

fn label(source: &AgentSource) -> String {
    match source {
        AgentSource::Auto => tr!("자동"),
        AgentSource::Pageant => "Pageant".to_string(),
        AgentSource::Pipe(path) => path.clone(),
    }
}

#[cfg(windows)]
async fn open(source: &AgentSource) -> anyhow::Result<Stream> {
    match source {
        AgentSource::Auto => unreachable!("Auto is expanded into candidates by connect()"),
        AgentSource::Pageant => Ok(AgentClient::connect_pageant()
            .await
            .map_err(|e| anyhow!(tr!("Pageant에 연결할 수 없습니다: {{e}}", e = e)))?
            .into_inner()),
        AgentSource::Pipe(path) => Ok(AgentClient::connect_named_pipe(path)
            .await
            .map_err(|e| anyhow!(tr!("에이전트 파이프를 열 수 없습니다: {{e}}", e = e)))?
            .into_inner()),
    }
}

#[cfg(unix)]
async fn open(source: &AgentSource) -> anyhow::Result<Stream> {
    match source {
        AgentSource::Auto => unreachable!("Auto is expanded into candidates by connect()"),
        AgentSource::Pageant => anyhow::bail!(tr!("Pageant는 Windows에서만 쓸 수 있습니다")),
        AgentSource::Pipe(path) => Ok(AgentClient::connect_uds(path)
            .await
            .map_err(|e| anyhow!(tr!("에이전트 소켓을 열 수 없습니다: {{e}}", e = e)))?
            .into_inner()),
    }
}
