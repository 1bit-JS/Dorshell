//! SSH 연결과 PTY 셸 세션 관리.

pub mod agent;
mod connect;
mod forward;
mod host_key;
mod interactive;
pub mod known_hosts;
mod shell_integration;

#[cfg(test)]
pub(crate) mod connect_tests;
#[cfg(test)]
mod forward_tests;

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use anyhow::Context;
use russh::{ChannelMsg, Disconnect};
use russh_sftp::client::{RawSftpSession, SftpSession};
use serde::Serialize;
use tauri::ipc::{Channel, InvokeResponseBody};
use tokio::sync::mpsc;

use connect::Connected;
pub use connect::{MAX_JUMPS, Target, Unreachable, key_needs_passphrase};
pub use forward::TunnelKind;
use forward::Tunnels;
pub use forward::{TunnelInfo, TunnelSpec};
pub use host_key::HostKeyIssue;
pub use interactive::{PendingPrompts, Prompter};
use known_hosts::KnownHostsFiles;
use shell_integration::{Action, Boot};

use crate::session_log::PaneLog;

/// 셸 세션 태스크로 보내는 명령.
enum Command {
    Input(Vec<u8>),
    Resize { cols: u32, rows: u32 },
    /// 이후 출력을 다른 창(채널)으로 보낸다. 바꾼 뒤 `done`으로 알린다.
    Redirect {
        on_data: Channel<InvokeResponseBody>,
        done: tokio::sync::oneshot::Sender<()>,
    },
    Close,
}

/// 터미널 출력 외에 프런트엔드로 보내는 세션 이벤트.
#[derive(Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SessionEvent {
    /// 세션 종료. `exit_status`는 원격 셸이 알려준 경우에만 있다.
    /// `lost`는 서버가 셸을 끝내지 않았는데 연결이 끊긴 경우 (네트워크 단절, 응답 없음).
    /// 셸이 끝났거나(exit) 앱이 끊었으면 `false`.
    #[serde(rename_all = "camelCase")]
    Closed {
        exit_status: Option<u32>,
        error: Option<String>,
        lost: bool,
    },
}

pub struct ConnectParams {
    pub target: Target,
    /// 거쳐 갈 점프 서버 (첫 번째부터).
    pub jumps: Vec<Target>,
    /// 셸을 열기 전에 여는 포트 포워딩.
    pub tunnels: Vec<TunnelSpec>,
    pub cols: u32,
    pub rows: u32,
    /// 서버가 인증 중에 묻는 질문(인증 코드 등)을 사용자에게 묻는다.
    pub prompter: Option<Prompter>,
    /// 이 창의 세션 로그. 셸 출력을 넘겨준다 (기록하지 않는 동안에는 버린다).
    pub log: Option<Arc<PaneLog>>,
}

/// SFTP 요청을 응답 없이 한꺼번에 몇 개까지 보낼지. 왕복 시간이 길수록 이 값이 속도를 정한다.
/// 쓰기 크기는 32KB로 둔다: 더 크게 보내면 조금 빠르지만 큰 쓰기를 받지 않는 서버가 있다.
/// 32KB × 64 = 2MB는 OpenSSH 서버의 채널 창 크기라서 이보다 많이 보내도 크게 빨라지지 않는다.
fn sftp_config() -> russh_sftp::client::Config {
    russh_sftp::client::Config {
        max_concurrent_reads: 32,
        max_concurrent_writes: 64,
        ..Default::default()
    }
}

/// 원격에서 실행한 명령의 결과.
pub struct ScriptOutput {
    pub exit_status: Option<u32>,
    pub stdout: String,
    pub stderr: String,
}

const SCRIPT_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);
/// 로그인 셸을 알아보는 데 이보다 오래 걸리면 셸 연동 없이 연다.
const PROBE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(3);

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
            anyhow::anyhow!(tr!("원격 명령이 {{seconds}}초 안에 끝나지 않았습니다", seconds = SCRIPT_TIMEOUT.as_secs()))
        })
}

/// 열려 있는 셸 세션 하나.
struct Entry {
    tx: mpsc::UnboundedSender<Command>,
    /// 같은 연결로 SFTP 채널을 열 때 쓴다.
    handle: Arc<connect::Session>,
    /// 처음 파일 목록을 볼 때 연다. 셸 세션이 끝나면 같이 사라진다.
    sftp: tokio::sync::Mutex<Option<Arc<SftpSession>>>,
    /// [`SshManager::sftp_replacer`]의 결과. 바깥 `None`은 아직 알아보지 않았다는 뜻이다.
    replacer: tokio::sync::Mutex<Option<Option<Arc<RawSftpSession>>>>,
    /// 이 연결로 연 포트 포워딩. 셸 세션이 끝나면 같이 닫힌다.
    tunnels: Arc<Tunnels>,
}

pub struct SshManager {
    sessions: Arc<Mutex<HashMap<String, Arc<Entry>>>>,
    known_hosts: KnownHostsFiles,
    prompts: PendingPrompts,
}

impl SshManager {
    pub fn new(known_hosts: KnownHostsFiles) -> Self {
        Self {
            sessions: Arc::default(),
            known_hosts,
            prompts: PendingPrompts::default(),
        }
    }

    pub fn known_hosts(&self) -> &KnownHostsFiles {
        &self.known_hosts
    }

    /// 접속 중에 서버가 묻는 질문과 그 답.
    pub fn prompts(&self) -> &PendingPrompts {
        &self.prompts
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
            jumps,
            remote_forwards,
        } = connect::connect_with(
            &params.target,
            &params.jumps,
            &self.known_hosts,
            params.prompter.as_ref(),
        )
        .await?;

        // 로그인 셸이 bash·zsh면 첫 프롬프트에서 셸 연동 코드를 넣는다 (서버에는 아무것도 남기지 않는다).
        let integrate =
            tokio::time::timeout(PROBE_TIMEOUT, run_on(&session, shell_integration::PROBE))
                .await
                .is_ok_and(|out| out.is_ok_and(|out| shell_integration::probe_ok(&out.stdout)));

        // 셸 출력보다 먼저 터미널에 결과를 알리도록 셸을 열기 전에 연다.
        let session = Arc::new(session);
        let tunnels = Arc::new(Tunnels::new(session.clone(), remote_forwards));
        // 로그에는 셸이 열린 뒤에 (다시 연결됨 표시 다음에) 남긴다.
        let mut tunnel_lines = Vec::new();
        for spec in params.tunnels {
            let line = match tunnels.open(spec.clone()).await {
                Ok(info) => forward::status_line(&info),
                Err(e) => forward::failure_line(&spec, &format!("{e:#}")),
            };
            tunnel_lines.extend_from_slice(line.as_bytes());
            let _ = on_data.send(InvokeResponseBody::Raw(line.into_bytes()));
        }

        let mut channel = session.channel_open_session().await?;
        if params.target.forward_agent {
            channel.agent_forward(false).await?;
        }
        channel
            .request_pty(false, "xterm-256color", params.cols, params.rows, 0, 0, &[])
            .await?;
        channel.request_shell(false).await?;

        let log = params.log;
        if let Some(log) = &log {
            log.connected();
            log.write(&tunnel_lines);
        }

        let id = uuid::Uuid::new_v4().to_string();
        let (tx, mut rx) = mpsc::unbounded_channel();
        self.sessions.lock().unwrap().insert(
            id.clone(),
            Arc::new(Entry {
                tx,
                handle: session.clone(),
                sftp: tokio::sync::Mutex::new(None),
                replacer: tokio::sync::Mutex::new(None),
                tunnels: tunnels.clone(),
            }),
        );

        let sessions = self.sessions.clone();
        let session_id = id.clone();
        let mut on_data = on_data;
        tokio::spawn(async move {
            let mut exit_status = None;
            let mut error = None;
            let mut lost = false;
            let mut boot = if integrate {
                Boot::new(std::time::Instant::now(), session_id.clone())
            } else {
                Boot::done()
            };
            // 연동 코드를 넣는 동안 사용자가 친 키. 끝나면 보낸다.
            let mut held: Vec<u8> = Vec::new();
            loop {
                let deadline = boot.deadline();
                let timer = async {
                    match deadline {
                        Some(at) => tokio::time::sleep_until(at.into()).await,
                        None => std::future::pending().await,
                    }
                };
                let mut send: Option<Vec<u8>> = None;
                tokio::select! {
                    msg = channel.wait() => match msg {
                        Some(ChannelMsg::Data { data }) | Some(ChannelMsg::ExtendedData { data, .. }) => {
                            let shown = boot.on_output(&data, std::time::Instant::now());
                            // 화면에 보이는 것만 남긴다 (셸 연동 코드를 넣는 부분은 빠진다).
                            if let Some(log) = &log {
                                log.write(&shown);
                            }
                            if !shown.is_empty() && on_data.send(InvokeResponseBody::Raw(shown)).is_err() {
                                break;
                            }
                        }
                        Some(ChannelMsg::ExitStatus { exit_status: code }) => exit_status = Some(code),
                        Some(ChannelMsg::Eof | ChannelMsg::Close) => break,
                        // 서버가 채널을 닫지 않았는데 연결이 사라졌다 (keep-alive 응답 없음, TCP 끊김).
                        None => {
                            lost = exit_status.is_none();
                            break;
                        }
                        Some(_) => {}
                    },
                    () = timer => match boot.on_timer(std::time::Instant::now()) {
                        Some(Action::Send(line)) => send = Some(line),
                        Some(Action::Flush(shown)) => {
                            if let Some(log) = &log {
                                log.write(&shown);
                            }
                            if !shown.is_empty() && on_data.send(InvokeResponseBody::Raw(shown)).is_err() {
                                break;
                            }
                        }
                        Some(Action::GiveUp) | None => {}
                    },
                    cmd = rx.recv() => {
                        let result = match cmd {
                            Some(Command::Input(bytes)) if boot.holds_input() => {
                                held.extend_from_slice(&bytes);
                                Ok(())
                            }
                            Some(Command::Input(bytes)) => channel.data(&bytes[..]).await,
                            Some(Command::Resize { cols, rows }) => channel.window_change(cols, rows, 0, 0).await,
                            Some(Command::Redirect { on_data: next, done }) => {
                                on_data = next;
                                let _ = done.send(());
                                Ok(())
                            }
                            Some(Command::Close) | None => {
                                let _ = channel.close().await;
                                break;
                            }
                        };
                        if let Err(e) = result {
                            error = Some(e.to_string());
                            lost = true;
                            break;
                        }
                    }
                }
                if boot.is_done() && !held.is_empty() {
                    send = Some(match send {
                        Some(mut line) => {
                            line.append(&mut held);
                            line
                        }
                        None => std::mem::take(&mut held),
                    });
                }
                if let Some(bytes) = send
                    && let Err(e) = channel.data(&bytes[..]).await
                {
                    error = Some(e.to_string());
                    lost = true;
                    break;
                }
            }

            sessions.lock().unwrap().remove(&session_id);
            if let Some(log) = &log {
                log.disconnected(lost);
            }
            tunnels.close_all().await;
            let _ = session
                .disconnect(Disconnect::ByApplication, "", "en")
                .await;
            connect::disconnect_jumps(jumps).await;
            let _ = on_event.send(SessionEvent::Closed { exit_status, error, lost });
        });

        Ok(id)
    }

    /// 접속해서 `sh -s`에 스크립트를 표준 입력으로 넣어 실행하고 결과를 돌려준다.
    /// 사용자 로그인 셸이 무엇이든(bash, zsh, fish 등) 같은 스크립트가 돌도록 sh를 직접 띄운다.
    pub async fn run_script(
        &self,
        target: &Target,
        jumps: &[Target],
        script: &str,
        prompter: Option<&Prompter>,
    ) -> anyhow::Result<ScriptOutput> {
        let Connected { session, jumps, .. } =
            connect::connect_with(target, jumps, &self.known_hosts, prompter).await?;
        let result = run_on(&session, script).await;
        let _ = session
            .disconnect(Disconnect::ByApplication, "", "en")
            .await;
        connect::disconnect_jumps(jumps).await;
        result
    }

    pub fn write(&self, id: &str, data: Vec<u8>) -> anyhow::Result<()> {
        self.send(id, Command::Input(data))
    }

    pub fn resize(&self, id: &str, cols: u32, rows: u32) -> anyhow::Result<()> {
        self.send(id, Command::Resize { cols, rows })
    }

    /// 이 세션의 터미널 출력을 `on_data`로 보내도록 바꾼다 (터미널을 다른 창으로 옮길 때).
    /// 돌아오면 이전 채널로는 더 이상 출력이 가지 않는다.
    pub async fn redirect(&self, id: &str, on_data: Channel<InvokeResponseBody>) -> anyhow::Result<()> {
        let (done, applied) = tokio::sync::oneshot::channel();
        self.send(id, Command::Redirect { on_data, done })?;
        applied.await.ok().context(tr!("세션이 이미 종료되었습니다"))
    }

    pub fn disconnect(&self, id: &str) -> anyhow::Result<()> {
        self.send(id, Command::Close)
    }

    fn send(&self, id: &str, cmd: Command) -> anyhow::Result<()> {
        let sessions = self.sessions.lock().unwrap();
        let entry = sessions.get(id).context(tr!("세션이 존재하지 않습니다"))?;
        entry
            .tx
            .send(cmd)
            .ok()
            .context(tr!("세션이 이미 종료되었습니다"))
    }

    fn tunnels(&self, id: &str) -> anyhow::Result<Arc<Tunnels>> {
        let sessions = self.sessions.lock().unwrap();
        let entry = sessions
            .get(id)
            .context(tr!("연결이 끊긴 창입니다. 다시 연결한 뒤 시도하세요."))?;
        Ok(entry.tunnels.clone())
    }

    pub async fn tunnels_list(&self, id: &str) -> anyhow::Result<Vec<TunnelInfo>> {
        Ok(self.tunnels(id)?.list().await)
    }

    /// 이 연결로 터널을 연다. 열지 못하면 오류를 담은 채로 목록에 남는다.
    pub async fn tunnel_open(&self, id: &str, spec: TunnelSpec) -> anyhow::Result<TunnelInfo> {
        self.tunnels(id)?.open(spec).await
    }

    pub async fn tunnel_retry(&self, id: &str, tunnel_id: &str) -> anyhow::Result<TunnelInfo> {
        self.tunnels(id)?.retry(tunnel_id).await
    }

    pub async fn tunnel_close(&self, id: &str, tunnel_id: &str) -> anyhow::Result<()> {
        self.tunnels(id)?.close(tunnel_id).await
    }

    /// 이 셸 세션과 같은 연결로 연 SFTP 세션. 처음 부르면 연다.
    pub async fn sftp(&self, id: &str) -> anyhow::Result<Arc<SftpSession>> {
        let entry = self
            .sessions
            .lock()
            .unwrap()
            .get(id)
            .cloned()
            .context(tr!("연결이 끊긴 창입니다. 다시 연결한 뒤 시도하세요."))?;
        let mut sftp = entry.sftp.lock().await;
        if let Some(sftp) = sftp.as_ref() {
            return Ok(sftp.clone());
        }
        let channel = entry.handle.channel_open_session().await?;
        channel
            .request_subsystem(true, "sftp")
            .await
            .context(tr!("SFTP를 열 수 없습니다"))?;
        let session = SftpSession::new_with_config(channel.into_stream(), sftp_config())
            .await
            .context(tr!("서버가 SFTP를 지원하지 않습니다"))?;
        let session = Arc::new(session);
        *sftp = Some(session.clone());
        Ok(session)
    }

    /// 파일을 한 번에 바꿔치기할 때 쓰는 SFTP 채널. 서버가 지원하지 않거나 열 수 없으면 `None`.
    /// `SftpSession`은 확장 요청을 내보내지 않아서 저수준 세션을 따로 연다. 처음 저장할 때만 연다.
    pub async fn sftp_replacer(&self, id: &str) -> Option<Arc<RawSftpSession>> {
        let entry = self.sessions.lock().unwrap().get(id).cloned()?;
        let mut replacer = entry.replacer.lock().await;
        if let Some(known) = replacer.as_ref() {
            return known.clone();
        }
        let opened = async {
            let channel = entry.handle.channel_open_session().await.ok()?;
            channel.request_subsystem(true, "sftp").await.ok()?;
            let raw = RawSftpSession::new(channel.into_stream());
            let version = raw.init().await.ok()?;
            let supported = version
                .extensions
                .get(crate::sftp::text::POSIX_RENAME)
                .is_some_and(|v| v == "1");
            supported.then(|| Arc::new(raw))
        }
        .await;
        *replacer = Some(opened.clone());
        opened
    }
}
