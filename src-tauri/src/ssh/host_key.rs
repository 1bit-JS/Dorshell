//! 서버 호스트 키 검증.
//!
//! 기록에 있는 키면 그대로 접속한다. 처음 보는 키이거나 기록과 다르면 접속을 멈추고
//! [`HostKeyIssue`]를 돌려준다. 프런트엔드가 사용자에게 지문을 보여 주고, 신뢰하면
//! [`known_hosts::trust`]로 기록한 뒤 다시 접속한다.

use anyhow::bail;
use russh::client;
use russh::keys::{HashAlg, PublicKeyOrCertificate};
use serde::Serialize;

use super::agent::{self, AgentSource};
use super::forward::RemoteForwards;
use super::known_hosts::{self, KnownHostsFiles, Lookup, Source};

#[derive(Serialize, Debug, Clone, Copy, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum IssueKind {
    /// 처음 보는 호스트.
    Unknown,
    /// 기록된 키와 다르다. 서버를 다시 설치했거나 중간자 공격일 수 있다.
    Changed,
}

/// 사용자 확인이 필요한 호스트 키.
#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct HostKeyIssue {
    pub kind: IssueKind,
    pub host: String,
    pub port: u16,
    pub algorithm: String,
    pub fingerprint: String,
    /// OpenSSH 형식 공개키. 신뢰하면 이 값을 그대로 기록한다.
    pub public_key: String,
    /// `Changed`일 때 기록에 있던 키의 지문과 그 기록이 있는 파일.
    pub previous_fingerprint: Option<String>,
    pub previous_source: Option<Source>,
}

impl std::fmt::Display for HostKeyIssue {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self.kind {
            IssueKind::Unknown => f.write_str(&tr!(
                "처음 접속하는 서버입니다. 호스트 키를 확인하세요 ({{algorithm}} {{fingerprint}})",
                algorithm = self.algorithm,
                fingerprint = self.fingerprint
            )),
            IssueKind::Changed => f.write_str(&tr!(
                "호스트 키가 변경되었습니다! 중간자 공격일 수 있어 접속을 중단합니다. 서버 지문: {{fingerprint}}",
                fingerprint = self.fingerprint
            )),
        }
    }
}

impl std::error::Error for HostKeyIssue {}

pub struct HostKeyVerifier {
    pub host: String,
    pub port: u16,
    pub files: KnownHostsFiles,
    /// 이 연결로 연 원격 포워딩. 서버가 넘겨준 연결을 목적지로 잇는다.
    pub forwards: RemoteForwards,
    /// 에이전트 포워딩을 켰으면 서버의 요청을 넘길 에이전트. 꺼져 있으면 서버가 열려는 채널을 거절한다.
    pub agent_forward: Option<AgentSource>,
}

impl client::Handler for HostKeyVerifier {
    type Error = anyhow::Error;

    async fn check_server_key(
        &mut self,
        server_key: &PublicKeyOrCertificate,
    ) -> Result<bool, Self::Error> {
        let PublicKeyOrCertificate::PublicKey { key, .. } = server_key else {
            bail!(tr!("호스트 인증서(certificate)는 아직 지원하지 않습니다"));
        };
        let lookup = known_hosts::lookup(
            &self.files.app,
            self.files.user.as_deref(),
            &self.host,
            self.port,
            key,
        )?;
        let (kind, previous_fingerprint, previous_source) = match lookup {
            Lookup::Trusted => return Ok(true),
            Lookup::Revoked => bail!(tr!("이 서버의 호스트 키는 known_hosts에 폐기(@revoked)로 표시되어 있어 접속할 수 없습니다. 서버 지문: {{fingerprint}}", fingerprint = key.fingerprint(HashAlg::Sha256))),
            Lookup::Unknown => (IssueKind::Unknown, None, None),
            Lookup::Changed { previous, source } => {
                (IssueKind::Changed, Some(previous), Some(source))
            }
        };
        Err(HostKeyIssue {
            kind,
            host: self.host.clone(),
            port: self.port,
            algorithm: key.algorithm().to_string(),
            fingerprint: key.fingerprint(HashAlg::Sha256).to_string(),
            public_key: key.to_openssh()?,
            previous_fingerprint,
            previous_source,
        }
        .into())
    }

    async fn server_channel_open_forwarded_tcpip(
        &mut self,
        channel: russh::Channel<client::Msg>,
        _connected_address: &str,
        connected_port: u32,
        _originator_address: &str,
        _originator_port: u32,
        reply: client::ChannelOpenHandle,
        _session: &mut client::Session,
    ) -> Result<(), Self::Error> {
        self.forwards.accept(channel, connected_port, reply);
        Ok(())
    }

    /// 서버(에서 실행한 ssh 등)가 이 PC의 에이전트를 쓰려고 한다. 포워딩을 켠 연결만 받는다.
    async fn server_channel_open_agent_forward(
        &mut self,
        channel: russh::Channel<client::Msg>,
        reply: client::ChannelOpenHandle,
        _session: &mut client::Session,
    ) -> Result<(), Self::Error> {
        let Some(source) = self.agent_forward.clone() else {
            reply
                .reject(russh::ChannelOpenFailure::AdministrativelyProhibited)
                .await;
            return Ok(());
        };
        tokio::spawn(async move {
            match agent::open_stream(&source).await {
                Ok(mut stream) => {
                    reply.accept().await;
                    let mut channel = channel.into_stream();
                    let _ = tokio::io::copy_bidirectional(&mut channel, &mut stream).await;
                }
                Err(_) => {
                    reply
                        .reject(russh::ChannelOpenFailure::ConnectFailed)
                        .await
                }
            }
        });
        Ok(())
    }
}
