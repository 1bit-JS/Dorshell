//! SSH 연결과 PTY 셸 세션 관리.

mod connect;
mod host_key;

#[cfg(test)]
mod connect_tests;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use anyhow::Context;
use russh::{ChannelMsg, Disconnect};
use serde::Serialize;
use tauri::ipc::{Channel, InvokeResponseBody};
use tokio::sync::mpsc;

use connect::Connected;
pub use connect::{Target, key_needs_passphrase};

/// 셸 세션 태스크로 보내는 명령.
enum Command {
    Input(Vec<u8>),
    Resize { cols: u32, rows: u32 },
    Close,
}

/// 터미널 출력 외에 프런트엔드로 보내는 세션 이벤트.
#[derive(Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SessionEvent {
    /// 처음 보는 호스트의 키를 저장했을 때.
    HostKeyLearned { host: String, fingerprint: String },
    /// 세션 종료. `exit_status`는 원격 셸이 알려준 경우에만 있다.
    #[serde(rename_all = "camelCase")]
    Closed {
        exit_status: Option<u32>,
        error: Option<String>,
    },
}

pub struct ConnectParams {
    pub target: Target,
    pub jump: Option<Target>,
    pub cols: u32,
    pub rows: u32,
}

/// 원격에서 실행한 명령의 결과.
pub struct ScriptOutput {
    pub exit_status: Option<u32>,
    pub stdout: String,
    pub stderr: String,
}

const SCRIPT_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);

async fn run_on(session: &connect::Session, script: &str) -> anyhow::Result<ScriptOutput> {
    let mut channel = session.channel_open_session().await?;
    channel.exec(true, "sh -s").await?;
    channel.data(script.as_bytes()).await?;
    channel.eof().await?;

    let collect = async {
        let (mut stdout, mut stderr, mut exit_status) = (Vec::new(), Vec::new(), None);
        loop {
            match channel.wait().await {
                Some(ChannelMsg::Data { data }) => stdout.extend_from_slice(&data),
                Some(ChannelMsg::ExtendedData { data, .. }) => stderr.extend_from_slice(&data),
                Some(ChannelMsg::ExitStatus { exit_status: code }) => exit_status = Some(code),
                Some(ChannelMsg::Close) | None => break,
                Some(_) => {}
            }
        }
        ScriptOutput {
            exit_status,
            stdout: String::from_utf8_lossy(&stdout).into_owned(),
            stderr: String::from_utf8_lossy(&stderr).into_owned(),
        }
    };
    tokio::time::timeout(SCRIPT_TIMEOUT, collect)
        .await
        .map_err(|_| {
            anyhow::anyhow!(
                "원격 명령이 {}초 안에 끝나지 않았습니다",
                SCRIPT_TIMEOUT.as_secs()
            )
        })
}

pub struct SshManager {
    sessions: Arc<Mutex<HashMap<String, mpsc::UnboundedSender<Command>>>>,
    app_known_hosts: PathBuf,
}

impl SshManager {
    pub fn new(app_known_hosts: PathBuf) -> Self {
        Self {
            sessions: Arc::default(),
            app_known_hosts,
        }
    }

    /// 접속·인증 후 PTY 셸을 열고 세션 ID를 반환한다.
    /// 출력은 `on_data`(raw 바이트), 상태 변화는 `on_event`로 전달된다.
    pub async fn connect(
        &self,
        params: ConnectParams,
        on_data: Channel<InvokeResponseBody>,
        on_event: Channel<SessionEvent>,
    ) -> anyhow::Result<String> {
        let Connected {
            session,
            jump,
            learned_host_keys,
        } = connect::connect(&params.target, params.jump.as_ref(), &self.app_known_hosts).await?;
        for (host, fingerprint) in learned_host_keys {
            let _ = on_event.send(SessionEvent::HostKeyLearned { host, fingerprint });
        }

        let mut channel = session.channel_open_session().await?;
        channel
            .request_pty(false, "xterm-256color", params.cols, params.rows, 0, 0, &[])
            .await?;
        channel.request_shell(false).await?;

        let id = uuid::Uuid::new_v4().to_string();
        let (tx, mut rx) = mpsc::unbounded_channel();
        self.sessions.lock().unwrap().insert(id.clone(), tx);

        let sessions = self.sessions.clone();
        let session_id = id.clone();
        tokio::spawn(async move {
            let mut exit_status = None;
            let mut error = None;
            loop {
                tokio::select! {
                    msg = channel.wait() => match msg {
                        Some(ChannelMsg::Data { data }) | Some(ChannelMsg::ExtendedData { data, .. }) => {
                            if on_data.send(InvokeResponseBody::Raw(data.to_vec())).is_err() {
                                break;
                            }
                        }
                        Some(ChannelMsg::ExitStatus { exit_status: code }) => exit_status = Some(code),
                        Some(ChannelMsg::Eof | ChannelMsg::Close) | None => break,
                        Some(_) => {}
                    },
                    cmd = rx.recv() => {
                        let result = match cmd {
                            Some(Command::Input(bytes)) => channel.data(&bytes[..]).await,
                            Some(Command::Resize { cols, rows }) => channel.window_change(cols, rows, 0, 0).await,
                            Some(Command::Close) | None => {
                                let _ = channel.close().await;
                                break;
                            }
                        };
                        if let Err(e) = result {
                            error = Some(e.to_string());
                            break;
                        }
                    }
                }
            }

            sessions.lock().unwrap().remove(&session_id);
            let _ = session
                .disconnect(Disconnect::ByApplication, "", "en")
                .await;
            if let Some(jump) = jump {
                let _ = jump.disconnect(Disconnect::ByApplication, "", "en").await;
            }
            let _ = on_event.send(SessionEvent::Closed { exit_status, error });
        });

        Ok(id)
    }

    /// 접속해서 `sh -s`에 스크립트를 표준 입력으로 넣어 실행하고 결과를 돌려준다.
    /// 사용자 로그인 셸이 무엇이든(bash, zsh, fish 등) 같은 스크립트가 돌도록 sh를 직접 띄운다.
    pub async fn run_script(
        &self,
        target: &Target,
        jump: Option<&Target>,
        script: &str,
    ) -> anyhow::Result<ScriptOutput> {
        let Connected { session, jump, .. } =
            connect::connect(target, jump, &self.app_known_hosts).await?;
        let result = run_on(&session, script).await;
        let _ = session
            .disconnect(Disconnect::ByApplication, "", "en")
            .await;
        if let Some(jump) = jump {
            let _ = jump.disconnect(Disconnect::ByApplication, "", "en").await;
        }
        result
    }

    pub fn write(&self, id: &str, data: Vec<u8>) -> anyhow::Result<()> {
        self.send(id, Command::Input(data))
    }

    pub fn resize(&self, id: &str, cols: u32, rows: u32) -> anyhow::Result<()> {
        self.send(id, Command::Resize { cols, rows })
    }

    pub fn disconnect(&self, id: &str) -> anyhow::Result<()> {
        self.send(id, Command::Close)
    }

    fn send(&self, id: &str, cmd: Command) -> anyhow::Result<()> {
        let sessions = self.sessions.lock().unwrap();
        let tx = sessions.get(id).context("세션이 존재하지 않습니다")?;
        tx.send(cmd).ok().context("세션이 이미 종료되었습니다")
    }
}
