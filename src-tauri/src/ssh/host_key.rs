//! 서버 호스트 키 검증.
//!
//! 사용자의 `~/.ssh/known_hosts`는 읽기만 하고, 새로 신뢰한 키는 앱 전용 known_hosts 파일에 기록한다.
//! 처음 보는 호스트는 자동으로 신뢰(TOFU)한다.
// TODO: 처음 보는 호스트는 지문을 보여 주고 사용자 확인을 받은 뒤 저장하도록 바꾼다.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use anyhow::bail;
use russh::client;
use russh::keys::known_hosts::learn_known_hosts_path;
use russh::keys::{
    self, HashAlg, PublicKeyOrCertificate, check_known_hosts, check_known_hosts_path,
};

/// 검증 결과를 핸들러 밖에서 읽기 위한 공유 상태.
#[derive(Clone, Default)]
pub struct HostKeyCheck(Arc<Mutex<Option<String>>>);

impl HostKeyCheck {
    /// 이번 접속에서 새로 저장한 호스트 키의 지문.
    pub fn learned(&self) -> Option<String> {
        self.0.lock().unwrap().clone()
    }
}

pub struct HostKeyVerifier {
    pub host: String,
    pub port: u16,
    pub app_known_hosts: PathBuf,
    pub result: HostKeyCheck,
}

impl client::Handler for HostKeyVerifier {
    type Error = anyhow::Error;

    async fn check_server_key(
        &mut self,
        server_key: &PublicKeyOrCertificate,
    ) -> Result<bool, Self::Error> {
        let PublicKeyOrCertificate::PublicKey { key, .. } = server_key else {
            bail!("호스트 인증서(certificate)는 아직 지원하지 않습니다");
        };
        let fingerprint = key.fingerprint(HashAlg::Sha256).to_string();

        let checks = [
            (
                "~/.ssh/known_hosts",
                check_known_hosts(&self.host, self.port, key),
            ),
            (
                "앱 known_hosts",
                check_known_hosts_path(&self.host, self.port, key, &self.app_known_hosts),
            ),
        ];
        for (source, check) in checks {
            match check {
                Ok(true) => return Ok(true),
                Ok(false) => {}
                Err(keys::Error::KeyChanged { line }) => bail!(
                    "호스트 키가 변경되었습니다! 중간자 공격일 수 있어 접속을 중단합니다.\n\
                     서버 지문: {fingerprint}\n기존 기록: {source} {line}번째 줄"
                ),
                // 파일을 읽을 수 없는 경우 등은 '기록 없음'으로 취급한다.
                Err(_) => {}
            }
        }

        learn_known_hosts_path(&self.host, self.port, key, &self.app_known_hosts)?;
        *self.result.0.lock().unwrap() = Some(fingerprint);
        Ok(true)
    }
}
