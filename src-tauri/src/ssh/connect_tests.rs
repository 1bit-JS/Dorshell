//! 프로세스 안에 띄운 russh 테스트 서버로 접속·인증·점프 서버 경유를 검증한다.

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use russh::keys::{PublicKey, load_secret_key};
use russh::server::{self, Auth as ServerAuth, Msg, Session as ServerSession};
use russh::{Channel, ChannelId, ChannelMsg, MethodKind, MethodSet};
use tokio::net::{TcpListener, TcpStream};

use super::connect::{Auth, MAX_JUMPS, Session, Target, connect, connect_with};
use super::interactive::{AuthPrompt, PendingPrompts, Prompter};
use super::host_key::{HostKeyIssue, IssueKind};
use super::known_hosts::{self, KnownHostsFiles, Source};
use crate::sftp::test_server::{LocalSftp, make_root};

const USER: &str = "tester";
pub(crate) const PASSWORD: &str = "pw";
const GREETING: &[u8] = b"hello from test server\r\n";
/// 비밀번호 방식은 받지 않고 keyboard-interactive로 비밀번호와 인증 코드를 함께 묻는 사용자.
const OTP_USER: &str = "otp";
/// 키 인증을 통과한 뒤 keyboard-interactive로 인증 코드를 더 묻는 사용자 (AuthenticationMethods).
const MFA_USER: &str = "mfa";
const OTP_CODE: &str = "123456";

fn fixture(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures")
        .join(name)
}

/// 빈 known_hosts. 사용자 `~/.ssh/known_hosts`는 보지 않는다.
fn temp_known_hosts() -> KnownHostsFiles {
    KnownHostsFiles {
        app: std::env::temp_dir()
            .join(format!("ssh-project-test-{}", uuid::Uuid::new_v4()))
            .join("known_hosts"),
        user: None,
    }
}

fn host_public_key() -> PublicKey {
    PublicKey::from_openssh(&std::fs::read_to_string(fixture("host_ed25519.pub")).unwrap()).unwrap()
}

/// 이 포트들의 테스트 서버 호스트 키를 미리 신뢰해 둔 known_hosts.
pub(crate) fn trusted(ports: &[u16]) -> KnownHostsFiles {
    let files = temp_known_hosts();
    for &port in ports {
        known_hosts::trust(&files.app, "127.0.0.1", port, &host_public_key()).unwrap();
    }
    files
}

fn host_key_issue<T>(result: anyhow::Result<T>) -> HostKeyIssue {
    match result {
        Ok(_) => panic!("호스트 키 확인이 필요해야 하는데 접속했습니다"),
        Err(e) => e
            .downcast_ref::<HostKeyIssue>()
            .unwrap_or_else(|| panic!("호스트 키 오류가 아닙니다: {e:#}"))
            .clone(),
    }
}

struct TestServer {
    /// 열린 세션 채널. SFTP 서브시스템을 요청하면 꺼내서 SFTP 서버에 넘긴다.
    /// 셸·exec로 쓰기로 하면 버린다 (아무도 읽지 않는 채널에 메시지가 쌓이지 않도록).
    channels: HashMap<ChannelId, Channel<Msg>>,
    /// SFTP 서버가 `/`로 보여 줄 로컬 폴더.
    sftp_root: PathBuf,
    sftp_modes: Arc<Mutex<HashMap<String, u32>>>,
    /// 서버 전체가 공유한다. 키 배포 스크립트가 여기에 키를 추가한다.
    authorized_keys: Arc<Mutex<Vec<PublicKey>>>,
    /// 셸(session) 채널. 터널 채널 데이터까지 에코하면 안 되므로 구분한다.
    shell_channels: HashSet<ChannelId>,
    /// `sh -s`로 연 채널과 지금까지 받은 표준 입력.
    exec_channels: HashMap<ChannelId, Vec<u8>>,
    /// 원격 포워딩으로 연 포트. 연결이 끝나면 닫는다 (OpenSSH처럼).
    forwards: Vec<tokio::task::AbortHandle>,
    /// `MFA_USER`가 이 연결에서 키 인증을 통과했다.
    key_passed: bool,
}

impl Drop for TestServer {
    fn drop(&mut self) {
        for forward in &self.forwards {
            forward.abort();
        }
    }
}

/// 연결마다 새 핸들러를 만든다. 열린 채널은 연결별이라 복사하지 않는다.
impl Clone for TestServer {
    fn clone(&self) -> Self {
        Self {
            channels: HashMap::new(),
            sftp_root: self.sftp_root.clone(),
            sftp_modes: self.sftp_modes.clone(),
            authorized_keys: self.authorized_keys.clone(),
            shell_channels: self.shell_channels.clone(),
            exec_channels: self.exec_channels.clone(),
            forwards: Vec::new(),
            key_passed: false,
        }
    }
}

/// 실제 sh 대신, 키 배포·제거 스크립트에서 공개키를 꺼내 처리한다.
fn fake_deploy(authorized: &Mutex<Vec<PublicKey>>, script: &str) -> String {
    use crate::keys::{DEPLOY_ADDED, DEPLOY_ALREADY, UNDEPLOY_NOT_FOUND, UNDEPLOY_REMOVED};
    if let Some(rest) = script.split("grep -vF '").nth(1) {
        let body = rest.split('\'').next().unwrap();
        let key = PublicKey::from_openssh(body).unwrap();
        let mut keys = authorized.lock().unwrap();
        let before = keys.len();
        keys.retain(|k| k.key_data() != key.key_data());
        return if keys.len() < before {
            format!(
                "{UNDEPLOY_REMOVED}
"
            )
        } else {
            format!(
                "{UNDEPLOY_NOT_FOUND}
"
            )
        };
    }
    let Some(rest) = script.split("printf '%s\\n' '").nth(1) else {
        return "unsupported script\n".into();
    };
    let line = rest.split("' >>").next().unwrap().replace(r"'\''", "'");
    let key = PublicKey::from_openssh(&line).unwrap();
    let mut keys = authorized.lock().unwrap();
    if keys.iter().any(|k| k.key_data() == key.key_data()) {
        format!("{DEPLOY_ALREADY}\n")
    } else {
        keys.push(key);
        format!("{DEPLOY_ADDED}\n")
    }
}

impl server::Handler for TestServer {
    type Error = russh::Error;

    async fn auth_password(
        &mut self,
        user: &str,
        password: &str,
    ) -> Result<ServerAuth, Self::Error> {
        Ok(if user == USER && password == PASSWORD {
            ServerAuth::Accept
        } else if user == OTP_USER {
            ServerAuth::Reject {
                proceed_with_methods: Some(MethodSet::from(&[MethodKind::KeyboardInteractive][..])),
                partial_success: false,
            }
        } else {
            ServerAuth::reject()
        })
    }

    async fn auth_publickey(
        &mut self,
        user: &str,
        key: &PublicKey,
    ) -> Result<ServerAuth, Self::Error> {
        let authorized = self
            .authorized_keys
            .lock()
            .unwrap()
            .iter()
            .any(|k| k.key_data() == key.key_data());
        Ok(if authorized && user == USER {
            ServerAuth::Accept
        } else if authorized && user == MFA_USER {
            self.key_passed = true;
            ServerAuth::Reject {
                proceed_with_methods: Some(MethodSet::from(&[MethodKind::KeyboardInteractive][..])),
                partial_success: true,
            }
        } else {
            ServerAuth::reject()
        })
    }

    async fn auth_keyboard_interactive<'a>(
        &'a mut self,
        user: &str,
        _submethods: &str,
        response: Option<server::Response<'a>>,
    ) -> Result<ServerAuth, Self::Error> {
        use std::borrow::Cow;
        const PASSWORD_AND_CODE: &[(Cow<'static, str>, bool)] = &[
            (Cow::Borrowed("Password: "), false),
            (Cow::Borrowed("Verification code: "), true),
        ];
        const CODE: &[(Cow<'static, str>, bool)] = &[(Cow::Borrowed("Verification code: "), true)];
        let prompts = match user {
            OTP_USER => PASSWORD_AND_CODE,
            MFA_USER if self.key_passed => CODE,
            _ => return Ok(ServerAuth::reject()),
        };
        let Some(response) = response else {
            return Ok(ServerAuth::Partial {
                name: "".into(),
                instructions: "Two-factor authentication".into(),
                prompts: prompts.into(),
            });
        };
        let answers: Vec<String> = response
            .map(|b| String::from_utf8_lossy(&b).into_owned())
            .collect();
        let expected: Vec<&str> = match user {
            OTP_USER => vec![PASSWORD, OTP_CODE],
            _ => vec![OTP_CODE],
        };
        Ok(if answers == expected {
            ServerAuth::Accept
        } else {
            ServerAuth::reject()
        })
    }

    async fn channel_open_session(
        &mut self,
        channel: Channel<Msg>,
        reply: server::ChannelOpenHandle,
        _session: &mut ServerSession,
    ) -> Result<(), Self::Error> {
        self.shell_channels.insert(channel.id());
        self.channels.insert(channel.id(), channel);
        reply.accept().await;
        Ok(())
    }

    async fn shell_request(
        &mut self,
        channel: ChannelId,
        session: &mut ServerSession,
    ) -> Result<(), Self::Error> {
        self.channels.remove(&channel);
        session.data(channel, GREETING.to_vec())
    }

    /// 에이전트 포워딩 요청 (`ssh -A`): 클라이언트 쪽 에이전트를 열어 키가 몇 개인지 셸로 알린다.
    async fn agent_request(
        &mut self,
        channel: ChannelId,
        session: &mut ServerSession,
    ) -> Result<bool, Self::Error> {
        let handle = session.handle();
        tokio::spawn(async move {
            let line = match handle.channel_open_agent().await {
                Ok(agent) => {
                    let mut client = russh::keys::agent::client::AgentClient::connect(agent.into_stream());
                    match client.request_identities().await {
                        Ok(keys) => format!("agent keys: {}\r\n", keys.len()),
                        Err(e) => format!("agent error: {e}\r\n"),
                    }
                }
                Err(e) => format!("agent refused: {e}\r\n"),
            };
            let _ = handle.data(channel, line.into_bytes()).await;
        });
        Ok(true)
    }

    async fn subsystem_request(
        &mut self,
        channel_id: ChannelId,
        name: &str,
        session: &mut ServerSession,
    ) -> Result<(), Self::Error> {
        match self.channels.remove(&channel_id) {
            Some(channel) if name == "sftp" => {
                self.shell_channels.remove(&channel_id);
                session.channel_success(channel_id)?;
                let handler = LocalSftp::new(self.sftp_root.clone(), self.sftp_modes.clone());
                russh_sftp::server::run(channel.into_stream(), handler).await;
            }
            _ => session.channel_failure(channel_id)?,
        }
        Ok(())
    }

    /// 셸 채널로 받은 입력을 그대로 돌려준다.
    async fn data(
        &mut self,
        channel: ChannelId,
        data: &[u8],
        session: &mut ServerSession,
    ) -> Result<(), Self::Error> {
        if self.shell_channels.contains(&channel) && data == b"exit\r" {
            // 사용자가 셸을 끝냈다.
            session.exit_status_request(channel, 0)?;
            session.eof(channel)?;
            session.close(channel)?;
        } else if self.shell_channels.contains(&channel) {
            session.data(channel, data.to_vec())?;
        } else if let Some(input) = self.exec_channels.get_mut(&channel) {
            input.extend_from_slice(data);
        }
        Ok(())
    }

    async fn exec_request(
        &mut self,
        channel: ChannelId,
        data: &[u8],
        session: &mut ServerSession,
    ) -> Result<(), Self::Error> {
        self.channels.remove(&channel);
        if data == b"sh -s" {
            self.shell_channels.remove(&channel);
            self.exec_channels.insert(channel, Vec::new());
            session.channel_success(channel)?;
        } else {
            session.channel_failure(channel)?;
        }
        Ok(())
    }

    /// 표준 입력이 끝나면 받은 스크립트를 "실행"하고 채널을 닫는다.
    async fn channel_eof(
        &mut self,
        channel: ChannelId,
        session: &mut ServerSession,
    ) -> Result<(), Self::Error> {
        if let Some(input) = self.exec_channels.remove(&channel) {
            let output = fake_deploy(&self.authorized_keys, &String::from_utf8_lossy(&input));
            session.data(channel, output.into_bytes())?;
            session.exit_status_request(channel, 0)?;
            session.eof(channel)?;
            session.close(channel)?;
        }
        Ok(())
    }

    /// 점프 서버 역할: 요청받은 주소로 TCP 연결을 열어 채널과 이어 준다.
    async fn channel_open_direct_tcpip(
        &mut self,
        channel: Channel<Msg>,
        host_to_connect: &str,
        port_to_connect: u32,
        _originator_address: &str,
        _originator_port: u32,
        reply: server::ChannelOpenHandle,
        _session: &mut ServerSession,
    ) -> Result<(), Self::Error> {
        if let Ok(mut tcp) = TcpStream::connect((host_to_connect, port_to_connect as u16)).await {
            reply.accept().await;
            tokio::spawn(async move {
                let mut stream = channel.into_stream();
                let _ = tokio::io::copy_bidirectional(&mut stream, &mut tcp).await;
            });
        }
        Ok(())
    }

    /// 원격 포워딩: 서버 쪽 포트에서 받아 클라이언트로 채널을 연다. 주소는 늘 127.0.0.1에 묶는다.
    async fn tcpip_forward(
        &mut self,
        address: &str,
        port: &mut u32,
        session: &mut ServerSession,
    ) -> Result<bool, Self::Error> {
        let Ok(listener) = TcpListener::bind(("127.0.0.1", *port as u16)).await else {
            return Ok(false);
        };
        *port = listener.local_addr().unwrap().port().into();
        let (handle, address, bound) = (session.handle(), address.to_string(), *port);
        let task = tokio::spawn(async move {
            while let Ok((mut tcp, peer)) = listener.accept().await {
                let (handle, address) = (handle.clone(), address.clone());
                tokio::spawn(async move {
                    if let Ok(channel) = handle
                        .channel_open_forwarded_tcpip(
                            address,
                            bound,
                            peer.ip().to_string(),
                            peer.port().into(),
                        )
                        .await
                    {
                        let mut stream = channel.into_stream();
                        let _ = tokio::io::copy_bidirectional(&mut stream, &mut tcp).await;
                    }
                });
            }
        });
        self.forwards.push(task.abort_handle());
        Ok(true)
    }
}

/// 테스트 서버를 빈 포트에 띄우고 포트를 반환한다.
pub(crate) async fn spawn_server() -> u16 {
    spawn_server_on(0, temp_sftp_root()).await
}

fn temp_sftp_root() -> PathBuf {
    let dir = std::env::temp_dir().join(format!("ssh-project-sftp-{}", uuid::Uuid::new_v4()));
    make_root(&dir, false)
}

/// SFTP까지 쓰는 테스트용. (포트, SFTP 루트 폴더)
pub(crate) async fn spawn_sftp_server() -> (u16, PathBuf) {
    let root = temp_sftp_root();
    (spawn_server_on(0, root.clone()).await, root)
}

async fn spawn_server_on(port: u16, sftp_root: PathBuf) -> u16 {
    let host_key = load_secret_key(fixture("host_ed25519"), None).unwrap();
    let rsa = load_secret_key(fixture("client_rsa.pem"), None).unwrap();
    let ed = load_secret_key(fixture("client_ed25519_enc"), Some("secret")).unwrap();
    let handler = TestServer {
        authorized_keys: Arc::new(Mutex::new(vec![
            rsa.public_key().clone(),
            ed.public_key().clone(),
        ])),
        shell_channels: HashSet::new(),
        exec_channels: HashMap::new(),
        forwards: Vec::new(),
        key_passed: false,
        channels: HashMap::new(),
        sftp_root,
        sftp_modes: Arc::default(),
    };
    let config = Arc::new(server::Config {
        keys: vec![host_key],
        auth_rejection_time: Duration::ZERO,
        auth_rejection_time_initial: Some(Duration::ZERO),
        ..Default::default()
    });

    let listener = TcpListener::bind(("127.0.0.1", port)).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        while let Ok((socket, _)) = listener.accept().await {
            let (config, handler) = (config.clone(), handler.clone());
            tokio::spawn(async move {
                if let Ok(running) = server::run_stream(config, socket, handler).await {
                    let _ = running.await;
                }
            });
        }
    });
    port
}

pub(crate) fn target(port: u16, auth: Auth) -> Target {
    Target {
        host: "127.0.0.1".into(),
        port,
        username: USER.into(),
        auth,
        agent: None,
        forward_agent: false,
    }
}

pub(crate) fn password(pw: &str) -> Auth {
    Auth::Password {
        password: pw.into(),
    }
}

fn key(name: &str, passphrase: Option<&str>) -> Auth {
    Auth::Key {
        key_path: fixture(name).to_string_lossy().into_owned(),
        passphrase: passphrase.map(Into::into),
    }
}

/// 셸을 열어 인사말을 받고, 입력이 그대로 돌아오는지 확인한다.
async fn assert_shell_works(session: &Session) {
    let mut channel = session.channel_open_session().await.unwrap();
    channel.request_shell(false).await.unwrap();
    assert_eq!(next_data(&mut channel).await, GREETING);
    channel.data(&b"ping"[..]).await.unwrap();
    assert_eq!(next_data(&mut channel).await, b"ping");
}

async fn next_data(channel: &mut Channel<russh::client::Msg>) -> Vec<u8> {
    let wait = async {
        loop {
            match channel.wait().await {
                Some(ChannelMsg::Data { data }) => return data.to_vec(),
                Some(_) => {}
                None => panic!("채널이 닫혔습니다"),
            }
        }
    };
    tokio::time::timeout(Duration::from_secs(5), wait)
        .await
        .expect("데이터를 받지 못했습니다")
}

fn error_text<T>(result: anyhow::Result<T>) -> String {
    match result {
        Ok(_) => panic!("실패해야 하는데 성공했습니다"),
        Err(e) => format!("{e:#}"),
    }
}

#[tokio::test]
async fn unknown_host_needs_confirmation() {
    let port = spawn_server().await;
    let files = temp_known_hosts();

    let issue = host_key_issue(connect(&target(port, password(PASSWORD)), &[], &files).await);
    assert_eq!(issue.kind, IssueKind::Unknown);
    assert_eq!((issue.host.as_str(), issue.port), ("127.0.0.1", port));
    let expected = host_public_key();
    assert_eq!(
        issue.fingerprint,
        expected
            .fingerprint(russh::keys::HashAlg::Sha256)
            .to_string()
    );

    // 사용자가 신뢰하면 그 키로 기록하고 다시 접속한다.
    let key = PublicKey::from_openssh(&issue.public_key).unwrap();
    known_hosts::trust(&files.app, &issue.host, issue.port, &key).unwrap();
    let connected = connect(&target(port, password(PASSWORD)), &[], &files)
        .await
        .unwrap();
    assert_shell_works(&connected.session).await;
}

#[tokio::test]
async fn wrong_password_is_rejected() {
    let port = spawn_server().await;
    let err = error_text(connect(&target(port, password("nope")), &[], &trusted(&[port])).await);
    assert!(err.contains("인증 실패"), "{err}");
    // 서버가 keyboard-interactive도 받지만 이 사용자에게는 바로 거절한다.
    assert!(err.contains("비밀번호가 올바르지 않습니다"), "{err}");
}

#[tokio::test]
async fn pem_rsa_key_login() {
    let port = spawn_server().await;
    let connected = connect(
        &target(port, key("client_rsa.pem", None)),
        &[],
        &trusted(&[port]),
    )
    .await
    .unwrap();
    assert_shell_works(&connected.session).await;
}

#[tokio::test]
async fn encrypted_key_needs_passphrase() {
    let port = spawn_server().await;
    let known_hosts = trusted(&[port]);

    let err = error_text(
        connect(
            &target(port, key("client_ed25519_enc", None)),
            &[],
            &known_hosts,
        )
        .await,
    );
    assert!(err.contains("패스프레이즈"), "{err}");

    let err = error_text(
        connect(
            &target(port, key("client_ed25519_enc", Some("wrong"))),
            &[],
            &known_hosts,
        )
        .await,
    );
    assert!(err.contains("패스프레이즈가 올바르지 않습니다"), "{err}");

    let connected = connect(
        &target(port, key("client_ed25519_enc", Some("secret"))),
        &[],
        &known_hosts,
    )
    .await
    .unwrap();
    assert_shell_works(&connected.session).await;
}

#[tokio::test]
async fn unknown_key_is_rejected() {
    let port = spawn_server().await;
    // 호스트 키는 서버에 등록된 클라이언트 키가 아니다.
    let err = error_text(
        connect(
            &target(port, key("host_ed25519", None)),
            &[],
            &trusted(&[port]),
        )
        .await,
    );
    assert!(err.contains("허용하지 않았습니다"), "{err}");
}

/// 질문을 기록하고 정해 둔 답을 돌려주는 Prompter. 답이 `None`이면 취소한다.
fn answering(answers: Option<Vec<&str>>) -> (Prompter, Arc<Mutex<Vec<AuthPrompt>>>) {
    let asked = Arc::new(Mutex::new(Vec::new()));
    let pending = PendingPrompts::default();
    let answer_with = pending.clone();
    let log = asked.clone();
    let answers: Option<Vec<String>> = answers.map(|a| a.into_iter().map(String::from).collect());
    let prompter = pending.prompter(move |prompt| {
        log.lock().unwrap().push(prompt.clone());
        assert!(answer_with.answer(&prompt.id, answers.clone()));
        Ok(())
    });
    (prompter, asked)
}

fn user_target(port: u16, user: &str, auth: Auth) -> Target {
    Target {
        username: user.into(),
        ..target(port, auth)
    }
}

#[tokio::test]
async fn keyboard_interactive_fills_password_and_asks_for_code() {
    let port = spawn_server().await;
    let (prompter, asked) = answering(Some(vec![OTP_CODE]));
    let connected = connect_with(
        &user_target(port, OTP_USER, password(PASSWORD)),
        &[],
        &trusted(&[port]),
        Some(&prompter),
    )
    .await
    .unwrap();
    assert_shell_works(&connected.session).await;
    // 비밀번호는 세션 값으로 채우고, 인증 코드만 묻는다.
    let asked = asked.lock().unwrap();
    assert_eq!(asked.len(), 1);
    assert_eq!(asked[0].prompts.len(), 1);
    assert_eq!(asked[0].prompts[0].prompt, "Verification code: ");
    assert!(asked[0].prompts[0].echo);
    assert_eq!(asked[0].instructions, "Two-factor authentication");
    assert!(asked[0].label.starts_with("otp@127.0.0.1:"), "{}", asked[0].label);
}

#[tokio::test]
async fn keyboard_interactive_wrong_code_and_cancel() {
    let port = spawn_server().await;
    let (prompter, _) = answering(Some(vec!["000000"]));
    let err = error_text(
        connect_with(&user_target(port, OTP_USER, password(PASSWORD)), &[], &trusted(&[port]), Some(&prompter)).await,
    );
    assert!(err.contains("받아들이지 않았습니다"), "{err}");

    let (prompter, _) = answering(None);
    let err = error_text(
        connect_with(&user_target(port, OTP_USER, password(PASSWORD)), &[], &trusted(&[port]), Some(&prompter)).await,
    );
    assert!(err.contains("취소"), "{err}");

    // 물어볼 수 없으면 무엇을 요구하는지 알린다.
    let err = error_text(connect(&user_target(port, OTP_USER, password(PASSWORD)), &[], &trusted(&[port])).await);
    assert!(err.contains("Verification code"), "{err}");

    // 비밀번호가 틀리면 비밀번호 오류로 알린다 (인증 코드는 맞아도).
    let (prompter, _) = answering(Some(vec![OTP_CODE]));
    let err = error_text(
        connect_with(&user_target(port, OTP_USER, password("nope")), &[], &trusted(&[port]), Some(&prompter)).await,
    );
    assert!(err.contains("받아들이지 않았습니다"), "{err}");
}

#[tokio::test]
async fn key_then_verification_code() {
    let port = spawn_server().await;
    let (prompter, asked) = answering(Some(vec![OTP_CODE]));
    let connected = connect_with(
        &user_target(port, MFA_USER, key("client_rsa.pem", None)),
        &[],
        &trusted(&[port]),
        Some(&prompter),
    )
    .await
    .unwrap();
    assert_shell_works(&connected.session).await;
    assert_eq!(asked.lock().unwrap().len(), 1);

    // 키가 없으면 인증 코드를 묻지 않고 거절된다.
    let (prompter, asked) = answering(Some(vec![OTP_CODE]));
    let err = error_text(
        connect_with(&user_target(port, MFA_USER, password(PASSWORD)), &[], &trusted(&[port]), Some(&prompter)).await,
    );
    assert!(err.contains("인증 실패"), "{err}");
    assert!(asked.lock().unwrap().is_empty());
}

#[tokio::test]
async fn jump_server_can_ask_for_a_code() {
    let jump_port = spawn_server().await;
    let target_port = spawn_server().await;
    let (prompter, asked) = answering(Some(vec![OTP_CODE]));
    let connected = connect_with(
        &target(target_port, password(PASSWORD)),
        &[user_target(jump_port, OTP_USER, password(PASSWORD))],
        &trusted(&[jump_port, target_port]),
        Some(&prompter),
    )
    .await
    .unwrap();
    assert_shell_works(&connected.session).await;
    assert!(asked.lock().unwrap()[0].label.contains(&jump_port.to_string()));
}

#[tokio::test]
async fn login_through_jump_server() {
    let jump_port = spawn_server().await;
    let target_port = spawn_server().await;

    let connected = connect(
        &target(target_port, key("client_rsa.pem", None)),
        &[target(jump_port, password(PASSWORD))],
        &trusted(&[jump_port, target_port]),
    )
    .await
    .unwrap();
    assert!(connected.jumps.len() == 1);
    assert_shell_works(&connected.session).await;
}

#[tokio::test]
async fn jump_server_auth_failure_is_reported() {
    let jump_port = spawn_server().await;
    let target_port = spawn_server().await;

    let err = error_text(
        connect(
            &target(target_port, password(PASSWORD)),
            &[target(jump_port, password("nope"))],
            &trusted(&[jump_port, target_port]),
        )
        .await,
    );
    assert!(
        err.contains("점프 서버") && err.contains("인증 실패"),
        "{err}"
    );
}

#[tokio::test]
async fn jump_and_target_host_keys_are_checked_separately() {
    let jump_port = spawn_server().await;
    let target_port = spawn_server().await;
    let via_jump = || {
        (
            target(target_port, password(PASSWORD)),
            target(jump_port, password(PASSWORD)),
        )
    };

    // 점프 서버만 신뢰하면 대상 서버 키를 묻는다.
    let files = trusted(&[jump_port]);
    let (t, j) = via_jump();
    let issue = host_key_issue(connect(&t, std::slice::from_ref(&j), &files).await);
    assert_eq!(issue.port, target_port);

    // 아무것도 신뢰하지 않았으면 점프 서버부터 묻는다.
    let issue = host_key_issue(connect(&t, std::slice::from_ref(&j), &temp_known_hosts()).await);
    assert_eq!(issue.port, jump_port);
}

#[tokio::test]
async fn login_through_two_jump_servers() {
    let first = spawn_server().await;
    let second = spawn_server().await;
    let target_port = spawn_server().await;

    let connected = connect(
        &target(target_port, key("client_rsa.pem", None)),
        &[target(first, password(PASSWORD)), target(second, password(PASSWORD))],
        &trusted(&[first, second, target_port]),
    )
    .await
    .unwrap();
    assert_eq!(connected.jumps.len(), 2);
    assert_shell_works(&connected.session).await;
}

#[tokio::test]
async fn second_jump_failure_names_that_server() {
    let first = spawn_server().await;
    let second = spawn_server().await;
    let target_port = spawn_server().await;

    let err = error_text(
        connect(
            &target(target_port, password(PASSWORD)),
            &[target(first, password(PASSWORD)), target(second, password("nope"))],
            &trusted(&[first, second, target_port]),
        )
        .await,
    );
    assert!(
        err.contains("점프 서버") && err.contains(&format!(":{second}")) && err.contains("인증 실패"),
        "{err}"
    );

    // 가운데 서버의 키를 신뢰하지 않았으면 그 서버의 키를 묻는다.
    let issue = host_key_issue(
        connect(
            &target(target_port, password(PASSWORD)),
            &[target(first, password(PASSWORD)), target(second, password(PASSWORD))],
            &trusted(&[first, target_port]),
        )
        .await,
    );
    assert_eq!(issue.port, second);
}

#[tokio::test]
async fn too_many_jumps_are_refused() {
    let hops: Vec<Target> = (0..=MAX_JUMPS).map(|_| target(1, password(PASSWORD))).collect();
    let err = error_text(connect(&target(1, password(PASSWORD)), &hops, &temp_known_hosts()).await);
    assert!(err.contains("점프 서버는"), "{err}");
}

#[tokio::test]
async fn changed_host_key_is_refused() {
    let port = spawn_server().await;
    let files = temp_known_hosts();
    // 다른 키를 같은 종류(ed25519)로 같은 호스트에 기록해 둔다.
    let other = std::fs::read_to_string(fixture("client_ed25519_enc.pub")).unwrap();
    let other = PublicKey::from_openssh(&other).unwrap();
    known_hosts::trust(&files.app, "127.0.0.1", port, &other).unwrap();

    let issue = host_key_issue(connect(&target(port, password(PASSWORD)), &[], &files).await);
    assert_eq!(issue.kind, IssueKind::Changed);
    assert_eq!(issue.previous_source, Some(Source::App));
    assert_eq!(
        issue.previous_fingerprint.as_deref(),
        Some(
            other
                .fingerprint(russh::keys::HashAlg::Sha256)
                .to_string()
                .as_str()
        )
    );
    // 오류 문구로도 알 수 있어야 한다.
    let err = error_text(connect(&target(port, password(PASSWORD)), &[], &files).await);
    assert!(err.contains("호스트 키가 변경"), "{err}");
}

#[tokio::test]
async fn deployed_key_can_log_in() {
    use crate::keys::{
        DEPLOY_ADDED, DEPLOY_ALREADY, KeyType, deploy_script, generate, write_private,
    };
    use crate::ssh::SshManager;

    let port = spawn_server().await;
    let files = trusted(&[port]);
    let dir = files.app.parent().unwrap().to_path_buf();
    let (private, public) = generate(KeyType::Ed25519, "it's new", None).unwrap();
    let key_path = dir.join("id_ed25519");
    write_private(&key_path, &private).unwrap();
    let with_new_key = || {
        target(
            port,
            Auth::Key {
                key_path: key_path.to_string_lossy().into_owned(),
                passphrase: None,
            },
        )
    };

    // 배포 전에는 거절된다.
    let err = error_text(connect(&with_new_key(), &[], &files).await);
    assert!(err.contains("허용하지 않았습니다"), "{err}");

    let manager = SshManager::new(files.clone());
    let script = deploy_script(&PublicKey::from_openssh(&public).unwrap()).unwrap();
    let out = manager
        .run_script(&target(port, password(PASSWORD)), &[], &script, None)
        .await
        .unwrap();
    assert_eq!(out.exit_status, Some(0));
    assert!(out.stdout.contains(DEPLOY_ADDED), "{}", out.stdout);
    let again = manager
        .run_script(&target(port, password(PASSWORD)), &[], &script, None)
        .await
        .unwrap();
    assert!(again.stdout.contains(DEPLOY_ALREADY), "{}", again.stdout);

    let connected = connect(&with_new_key(), &[], &files).await.unwrap();
    assert_shell_works(&connected.session).await;

    // 제거하면 다시 거절된다. 이미 없으면 그렇다고 알려 준다.
    let undeploy =
        crate::keys::undeploy_script(&PublicKey::from_openssh(&public).unwrap()).unwrap();
    let out = manager
        .run_script(&with_new_key(), &[], &undeploy, None)
        .await
        .unwrap();
    assert!(
        out.stdout.contains(crate::keys::UNDEPLOY_REMOVED),
        "{}",
        out.stdout
    );
    let err = error_text(connect(&with_new_key(), &[], &files).await);
    assert!(err.contains("허용하지 않았습니다"), "{err}");
    let again = manager
        .run_script(&target(port, password(PASSWORD)), &[], &undeploy, None)
        .await
        .unwrap();
    assert!(
        again.stdout.contains(crate::keys::UNDEPLOY_NOT_FOUND),
        "{}",
        again.stdout
    );
}

#[tokio::test]
async fn refused_connection_is_unreachable() {
    // 아무도 듣지 않는 포트.
    let port = TcpListener::bind(("127.0.0.1", 0)).await.unwrap().local_addr().unwrap().port();
    let err = connect(&target(port, password(PASSWORD)), &[], &trusted(&[port]))
        .await
        .err()
        .expect("실패해야 합니다");
    assert!(err.downcast_ref::<super::Unreachable>().is_some(), "{err:#}");

    let port = spawn_server().await;
    let err = connect(&target(port, password("nope")), &[], &trusted(&[port]))
        .await
        .err()
        .expect("실패해야 합니다");
    assert!(err.downcast_ref::<super::Unreachable>().is_none(), "인증 실패는 다시 시도하지 않습니다: {err:#}");
}

/// `listener`로 들어온 연결을 `port`로 이어 준다. 돌려준 송신기를 버리면 이어진 연결을 모두 끊는다.
async fn relay(port: u16) -> (u16, tokio::sync::oneshot::Sender<()>) {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let relay_port = listener.local_addr().unwrap().port();
    let (stop, stopped) = tokio::sync::oneshot::channel::<()>();
    tokio::spawn(async move {
        let (mut client, _) = listener.accept().await.unwrap();
        let mut server = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        tokio::select! {
            _ = tokio::io::copy_bidirectional(&mut client, &mut server) => {}
            _ = stopped => {}
        }
    });
    (relay_port, stop)
}

/// 셸 세션을 열고 종료 알림을 기다릴 수 있게 한다. (관리자, 연결 ID, 종료 알림)
async fn open_shell(port: u16, known: &[u16]) -> (super::SshManager, String, Events) {
    open_shell_logged(port, known, None).await
}

/// [`open_shell`]과 같고, 셸 출력을 `log`에도 넘긴다.
async fn open_shell_logged(
    port: u16,
    known: &[u16],
    log: Option<std::sync::Arc<crate::session_log::PaneLog>>,
) -> (super::SshManager, String, Events) {
    use tauri::ipc::{Channel as IpcChannel, InvokeResponseBody};

    let manager = super::SshManager::new(trusted(known));
    let (tx, events) = tokio::sync::mpsc::unbounded_channel();
    let (data_tx, mut data) = tokio::sync::mpsc::unbounded_channel::<Vec<u8>>();
    let on_data = IpcChannel::new(move |body| {
        if let InvokeResponseBody::Raw(bytes) = body {
            let _ = data_tx.send(bytes);
        }
        Ok(())
    });
    let on_event = IpcChannel::new(move |body| {
        if let InvokeResponseBody::Json(json) = body {
            let _ = tx.send(serde_json::from_str::<serde_json::Value>(&json).unwrap());
        }
        Ok(())
    });
    let params = super::ConnectParams {
        target: target(port, password(PASSWORD)),
        jumps: Vec::new(),
        tunnels: Vec::new(),
        cols: 80,
        rows: 24,
        prompter: None,
        log,
    };
    let id = manager.connect(params, on_data, on_event).await.unwrap();
    // 셸이 열려 인사말이 올 때까지 기다린다.
    let mut seen = Vec::new();
    tokio::time::timeout(Duration::from_secs(10), async {
        while !seen.windows(GREETING.len()).any(|w| w == GREETING) {
            seen.extend(data.recv().await.unwrap());
        }
    })
    .await
    .expect("인사말을 받지 못했습니다");
    (manager, id, events)
}

type Events = tokio::sync::mpsc::UnboundedReceiver<serde_json::Value>;

/// 종료 알림의 (종료 코드, 끊김 여부).
async fn closed_event(events: &mut Events) -> (Option<u64>, bool) {
    let event = tokio::time::timeout(Duration::from_secs(10), events.recv())
        .await
        .expect("종료 알림이 오지 않았습니다")
        .unwrap();
    assert_eq!(event["type"], "closed", "{event}");
    (event["exitStatus"].as_u64(), event["lost"].as_bool().unwrap())
}

#[tokio::test]
async fn shell_exit_is_not_a_lost_connection() {
    let port = spawn_server().await;
    let (manager, id, mut events) = open_shell(port, &[port]).await;
    manager.write(&id, b"exit\r".to_vec()).unwrap();
    assert_eq!(closed_event(&mut events).await, (Some(0), false));
}

#[tokio::test]
async fn dropped_connection_is_lost() {
    let port = spawn_server().await;
    let (relay_port, stop) = relay(port).await;
    let (_manager, _id, mut events) = open_shell(relay_port, &[relay_port]).await;
    drop(stop);
    assert_eq!(closed_event(&mut events).await, (None, true));
}

/// 셸 출력이 세션 로그에 남고, 다시 연결해도 같은 파일에 이어지며 끊긴 시각과 다시 연결된 시각이 남는다.
#[tokio::test]
async fn shell_output_is_logged_across_reconnects() {
    use crate::session_log::{LogFormat, LogOptions, SessionLogs};

    let dir = std::env::temp_dir().join(format!("dorshell-log-{}", uuid::Uuid::new_v4()));
    let logs = SessionLogs::new(dir.clone(), |_| {});
    let options = LogOptions { dir: None, name: "test".into(), format: LogFormat::Text, timestamps: false };
    let path = logs.start("pane", &options).unwrap().path.unwrap();

    let port = spawn_server().await;
    let (relay_port, stop) = relay(port).await;
    let (_manager, _id, mut events) = open_shell_logged(relay_port, &[relay_port], Some(logs.pane("pane"))).await;
    drop(stop);
    assert_eq!(closed_event(&mut events).await, (None, true));

    let (manager, id, mut events) = open_shell_logged(port, &[port], Some(logs.pane("pane"))).await;
    manager.write(&id, b"exit\r".to_vec()).unwrap();
    closed_event(&mut events).await;
    logs.stop("pane");

    let greeting = std::str::from_utf8(GREETING).unwrap().trim();
    let started = std::time::Instant::now();
    let text = loop {
        let text = std::fs::read_to_string(&path).unwrap_or_default();
        if text.contains("연결 종료") || started.elapsed() > Duration::from_secs(10) {
            break text;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    };
    let _ = std::fs::remove_dir_all(dir);
    let lost = text.find("--- 연결이 끊겼습니다").expect(&text);
    let again = text.find("--- 다시 연결됨").expect(&text);
    let ended = text.find("--- 연결 종료").expect(&text);
    assert!(lost < again && again < ended, "{text}");
    assert_eq!(text.matches(greeting).count(), 2, "{text}");
    assert!(!text.contains('\x1b'), "{text:?}");
}

#[tokio::test]
async fn app_disconnect_is_not_lost() {
    let port = spawn_server().await;
    let (manager, id, mut events) = open_shell(port, &[port]).await;
    manager.disconnect(&id).unwrap();
    assert!(!closed_event(&mut events).await.1);
}

/// 테스트용 SSH 에이전트를 이름 있는 파이프에 띄우고 `keys`를 넣는다. 파이프 경로를 돌려준다.
#[cfg(windows)]
async fn spawn_agent(keys: &[russh::keys::PrivateKey]) -> String {
    use russh::keys::agent::client::AgentClient;
    use tokio::net::windows::named_pipe::ServerOptions;

    #[derive(Clone)]
    struct TestAgent;
    impl russh::keys::agent::server::Agent for TestAgent {}

    let name = format!(r"\\.\pipe\dorshell-test-agent-{}", uuid::Uuid::new_v4());
    let first = ServerOptions::new()
        .first_pipe_instance(true)
        .create(&name)
        .unwrap();
    // 연결을 하나 받을 때마다 다음 연결을 받을 파이프를 미리 만들어 둔다.
    let listener = futures::stream::unfold((first, name.clone()), |(server, name)| async move {
        server.connect().await.ok()?;
        let next = ServerOptions::new().create(&name).ok()?;
        Some((Ok::<_, std::io::Error>(server), (next, name)))
    });
    tokio::spawn(russh::keys::agent::server::serve(Box::pin(listener), TestAgent));
    let mut client = AgentClient::connect_named_pipe(&name).await.unwrap();
    for key in keys {
        client.add_identity(key, &[]).await.unwrap();
    }
    name
}

/// 서버에 등록된 클라이언트 키.
fn authorized_key() -> russh::keys::PrivateKey {
    load_secret_key(fixture("client_ed25519_enc"), Some("secret")).unwrap()
}

/// 서버가 모르는 새 키.
fn stranger_key() -> russh::keys::PrivateKey {
    let (text, _) = crate::keys::generate(crate::keys::KeyType::Ed25519, "stranger", None).unwrap();
    russh::keys::PrivateKey::from_openssh(text.as_str()).unwrap()
}

fn agent_target(port: u16, agent: &str, key: Option<String>) -> Target {
    Target {
        agent: Some(agent.to_string()),
        ..target(port, Auth::Agent { key })
    }
}

fn fingerprint_of(key: &russh::keys::PrivateKey) -> String {
    key.public_key().fingerprint(russh::keys::HashAlg::Sha256).to_string()
}

#[cfg(windows)]
#[tokio::test]
async fn agent_login_with_chosen_key() {
    let port = spawn_server().await;
    let key = authorized_key();
    let agent = spawn_agent(&[stranger_key(), key.clone()]).await;
    let connected = connect(&agent_target(port, &agent, Some(fingerprint_of(&key))), &[], &trusted(&[port]))
        .await
        .unwrap();
    assert_shell_works(&connected.session).await;
}

#[cfg(windows)]
#[tokio::test]
async fn agent_tries_keys_in_turn() {
    let port = spawn_server().await;
    let agent = spawn_agent(&[stranger_key(), authorized_key()]).await;
    let connected = connect(&agent_target(port, &agent, None), &[], &trusted(&[port]))
        .await
        .unwrap();
    assert_shell_works(&connected.session).await;
}

#[cfg(windows)]
#[tokio::test]
async fn agent_failures_explain_what_to_check() {
    let port = spawn_server().await;
    let known = trusted(&[port]);

    let agent = spawn_agent(&[stranger_key()]).await;
    let err = error_text(connect(&agent_target(port, &agent, None), &[], &known).await);
    assert!(err.contains("에이전트의 키를 허용하지 않았습니다"), "{err}");

    let missing = Some(fingerprint_of(&authorized_key()));
    let err = error_text(connect(&agent_target(port, &agent, missing), &[], &known).await);
    assert!(err.contains("고른 키가 없습니다"), "{err}");

    let empty = spawn_agent(&[]).await;
    let err = error_text(connect(&agent_target(port, &empty, None), &[], &known).await);
    assert!(err.contains("키가 없습니다"), "{err}");

    let nowhere = format!(r"\\.\pipe\dorshell-no-agent-{}", uuid::Uuid::new_v4());
    let err = error_text(connect(&agent_target(port, &nowhere, None), &[], &known).await);
    assert!(err.contains("SSH 에이전트를 찾을 수 없습니다"), "{err}");
}

#[cfg(windows)]
#[tokio::test]
async fn agent_keys_are_listed() {
    let key = authorized_key();
    let agent = spawn_agent(std::slice::from_ref(&key)).await;
    let listed = super::agent::list_keys(&super::agent::AgentSource::parse(Some(&agent)))
        .await
        .unwrap();
    assert_eq!(listed.source, agent);
    assert_eq!(listed.keys.len(), 1);
    assert_eq!(listed.keys[0].fingerprint, fingerprint_of(&key));
}

#[test]
fn agent_source_is_parsed_from_saved_value() {
    use super::agent::AgentSource;
    assert_eq!(AgentSource::parse(None), AgentSource::Auto);
    assert_eq!(AgentSource::parse(Some("  ")), AgentSource::Auto);
    assert_eq!(AgentSource::parse(Some("Pageant")), AgentSource::Pageant);
    assert_eq!(
        AgentSource::parse(Some(r"\\.\pipe\x")),
        AgentSource::Pipe(r"\\.\pipe\x".into())
    );
}

/// 셸 출력에 `needle`이 나올 때까지 모은다.
async fn wait_output(data: &mut tokio::sync::mpsc::UnboundedReceiver<Vec<u8>>, needle: &str) -> String {
    let mut seen = Vec::new();
    let found = tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            if String::from_utf8_lossy(&seen).contains(needle) {
                return;
            }
            match data.recv().await {
                Some(bytes) => seen.extend(bytes),
                None => return,
            }
        }
    })
    .await;
    let text = String::from_utf8_lossy(&seen).into_owned();
    assert!(found.is_ok(), "{needle:?}가 나오지 않았습니다: {text:?}");
    text
}

/// 셸 세션을 연다 (출력을 받는다).
async fn shell_with(target: Target, port: u16) -> (super::SshManager, tokio::sync::mpsc::UnboundedReceiver<Vec<u8>>) {
    use tauri::ipc::{Channel as IpcChannel, InvokeResponseBody};

    let manager = super::SshManager::new(trusted(&[port]));
    let (tx, data) = tokio::sync::mpsc::unbounded_channel();
    let on_data = IpcChannel::new(move |body| {
        if let InvokeResponseBody::Raw(bytes) = body {
            let _ = tx.send(bytes);
        }
        Ok(())
    });
    let params = super::ConnectParams {
        target,
        jumps: Vec::new(),
        tunnels: Vec::new(),
        cols: 80,
        rows: 24,
        prompter: None,
        log: None,
    };
    manager.connect(params, on_data, IpcChannel::new(|_| Ok(()))).await.unwrap();
    (manager, data)
}

#[cfg(windows)]
#[tokio::test]
async fn agent_forwarding_lets_the_server_use_the_local_agent() {
    let port = spawn_server().await;
    let agent = spawn_agent(&[authorized_key(), stranger_key()]).await;
    let forwarded = Target {
        agent: Some(agent),
        forward_agent: true,
        ..target(port, password(PASSWORD))
    };
    let (_manager, mut data) = shell_with(forwarded, port).await;
    wait_output(&mut data, "agent keys: 2").await;
}

#[tokio::test]
async fn agent_is_not_forwarded_unless_asked() {
    let port = spawn_server().await;
    let (_manager, mut data) = shell_with(target(port, password(PASSWORD)), port).await;
    let text = wait_output(&mut data, std::str::from_utf8(GREETING).unwrap()).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    while let Ok(more) = data.try_recv() {
        assert!(!String::from_utf8_lossy(&more).contains("agent"), "{text:?}");
    }
}

/// 앱을 직접 띄워 확인할 때 쓰는 개발용 서버. 기본 테스트에서는 실행되지 않는다.
/// `cargo test dev_server -- --ignored --nocapture`
/// 사용자 `tester`, 비밀번호 `pw`, 또는 `tests/fixtures`의 클라이언트 키.
#[tokio::test]
#[ignore]
async fn dev_server() {
    let port = std::env::var("DEV_SSH_PORT").map_or(2222, |p| p.parse().unwrap());
    let root = std::env::var_os("DEV_SFTP_ROOT")
        .map(PathBuf::from)
        .unwrap_or_else(|| std::env::temp_dir().join("ssh-project-dev-sftp"));
    let seed = !root.exists();
    spawn_server_on(port, make_root(&root, seed)).await;
    println!("dev SSH server listening on 127.0.0.1:{port}");
    println!("SFTP root: {}", root.display());
    tokio::time::sleep(Duration::from_secs(30 * 60)).await;
}

/// 에이전트에 있는 키는 목록의 공개키로 배포하고, 배포한 뒤에는 에이전트로 들어간다.
#[cfg(windows)]
#[tokio::test]
async fn agent_key_can_be_deployed_then_used() {
    use crate::keys::{DEPLOY_ADDED, deploy_script};
    use crate::ssh::SshManager;

    let port = spawn_server().await;
    let files = trusted(&[port]);
    let (text, _) = crate::keys::generate(crate::keys::KeyType::Ed25519, "bitwarden key", None).unwrap();
    let key = russh::keys::PrivateKey::from_openssh(text.as_str()).unwrap();
    let agent = spawn_agent(std::slice::from_ref(&key)).await;
    let with_agent = || agent_target(port, &agent, Some(fingerprint_of(&key)));

    let err = error_text(connect(&with_agent(), &[], &files).await);
    assert!(err.contains("에이전트의 키를 허용하지 않았습니다"), "{err}");

    let listed = super::agent::list_keys(&super::agent::AgentSource::parse(Some(&agent)))
        .await
        .unwrap();
    let line = &listed.keys[0].public_key;
    assert!(line.starts_with("ssh-ed25519 "), "{line}");
    let public = PublicKey::from_openssh(line).unwrap();
    assert_eq!(public.fingerprint(russh::keys::HashAlg::Sha256).to_string(), fingerprint_of(&key));

    let out = SshManager::new(files.clone())
        .run_script(&target(port, password(PASSWORD)), &[], &deploy_script(&public).unwrap(), None)
        .await
        .unwrap();
    assert!(out.stdout.contains(DEPLOY_ADDED), "{}", out.stdout);

    let connected = connect(&with_agent(), &[], &files).await.unwrap();
    assert_shell_works(&connected.session).await;
}
