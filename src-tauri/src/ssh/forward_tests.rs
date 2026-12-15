//! 포트 포워딩: 테스트 서버를 거쳐 에코 서버까지 데이터가 오가는지 확인한다.

use std::sync::Arc;
use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

use super::connect::connect;
use super::connect_tests::{PASSWORD, password, spawn_server, target, trusted};
use super::forward::{SocksRequest, TunnelKind, TunnelSpec, Tunnels, socks_handshake};

/// 받은 것을 그대로 돌려주는 TCP 서버. 포트를 반환한다.
async fn echo_server() -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        while let Ok((mut tcp, _)) = listener.accept().await {
            tokio::spawn(async move {
                let (mut r, mut w) = tcp.split();
                let _ = tokio::io::copy(&mut r, &mut w).await;
            });
        }
    });
    port
}

async fn tunnels() -> Tunnels {
    let port = spawn_server().await;
    let known = trusted(&[port]);
    let connected = connect(&target(port, password(PASSWORD)), &[], &known)
        .await
        .unwrap();
    Tunnels::new(Arc::new(connected.session), connected.remote_forwards)
}

fn spec(kind: TunnelKind, bind_port: u16, dest_port: u16) -> TunnelSpec {
    TunnelSpec {
        kind,
        bind_host: String::new(),
        bind_port,
        dest_host: "127.0.0.1".into(),
        dest_port,
    }
}

async fn assert_echo(tcp: &mut TcpStream, message: &[u8]) {
    tcp.write_all(message).await.unwrap();
    let mut buf = vec![0u8; message.len()];
    tokio::time::timeout(Duration::from_secs(5), tcp.read_exact(&mut buf))
        .await
        .expect("에코를 받지 못했습니다")
        .unwrap();
    assert_eq!(buf, message);
}

#[tokio::test]
async fn local_forward_reaches_destination() {
    let echo = echo_server().await;
    let tunnels = tunnels().await;
    let info = tunnels
        .open(spec(TunnelKind::Local, 0, echo))
        .await
        .unwrap();
    assert_eq!(info.error, None);
    let port = info.bound_port.unwrap();

    let mut tcp = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    assert_echo(&mut tcp, b"through the tunnel").await;
    assert_eq!(tunnels.list().await[0].connections, 1);
    drop(tcp);

    // 닫으면 더 이상 받지 않는다.
    tunnels.close(&info.id).await.unwrap();
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert!(TcpStream::connect(("127.0.0.1", port)).await.is_err());
    assert!(tunnels.list().await.is_empty());
}

#[tokio::test]
async fn busy_port_is_reported_and_can_be_retried() {
    let echo = echo_server().await;
    let busy = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = busy.local_addr().unwrap().port();
    let tunnels = tunnels().await;

    let info = tunnels
        .open(spec(TunnelKind::Local, port, echo))
        .await
        .unwrap();
    assert_eq!(info.bound_port, None);
    assert!(info.error.is_some());
    assert_eq!(tunnels.list().await.len(), 1);

    drop(busy);
    let retried = tunnels.retry(&info.id).await.unwrap();
    assert_eq!(retried.bound_port, Some(port));
    assert_eq!(retried.error, None);
    let mut tcp = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    assert_echo(&mut tcp, b"retried").await;
}

#[tokio::test]
async fn dynamic_forward_speaks_socks5() {
    let echo = echo_server().await;
    let tunnels = tunnels().await;
    let info = tunnels.open(spec(TunnelKind::Dynamic, 0, 0)).await.unwrap();
    assert_eq!(info.spec.dest_host, "");
    let mut tcp = TcpStream::connect(("127.0.0.1", info.bound_port.unwrap()))
        .await
        .unwrap();

    tcp.write_all(&[5, 1, 0]).await.unwrap();
    let mut greeting = [0u8; 2];
    tcp.read_exact(&mut greeting).await.unwrap();
    assert_eq!(greeting, [5, 0]);
    let host = b"127.0.0.1";
    let mut request = vec![5, 1, 0, 3, host.len() as u8];
    request.extend_from_slice(host);
    request.extend_from_slice(&echo.to_be_bytes());
    tcp.write_all(&request).await.unwrap();
    let mut reply = [0u8; 10];
    tcp.read_exact(&mut reply).await.unwrap();
    assert_eq!(reply[1], 0, "SOCKS5 연결 실패: {reply:?}");

    assert_echo(&mut tcp, b"via socks").await;
}

#[tokio::test]
async fn remote_forward_comes_back_to_local_destination() {
    let echo = echo_server().await;
    let tunnels = tunnels().await;
    let info = tunnels
        .open(spec(TunnelKind::Remote, 0, echo))
        .await
        .unwrap();
    assert_eq!(info.error, None);
    let server_port = info.bound_port.unwrap();
    assert_ne!(server_port, 0);

    let mut tcp = TcpStream::connect(("127.0.0.1", server_port))
        .await
        .unwrap();
    assert_echo(&mut tcp, b"reverse").await;
    assert_eq!(tunnels.list().await[0].connections, 1);
}

#[test]
fn spec_needs_destination_except_for_dynamic() {
    assert!(spec(TunnelKind::Local, 8080, 0).normalized().is_err());
    let mut s = spec(TunnelKind::Remote, 8080, 80);
    s.dest_host = "  ".into();
    assert!(s.normalized().is_err());

    let dynamic = spec(TunnelKind::Dynamic, 1080, 22).normalized().unwrap();
    assert_eq!((dynamic.dest_host.as_str(), dynamic.dest_port), ("", 0));
    assert_eq!(dynamic.bind_host_or_default(), "127.0.0.1");
    assert_eq!(
        spec(TunnelKind::Remote, 1, 1).bind_host_or_default(),
        "localhost"
    );
}

async fn handshake(input: &[u8]) -> (anyhow::Result<SocksRequest>, Vec<u8>) {
    let (mut client, mut server) = tokio::io::duplex(1024);
    client.write_all(input).await.unwrap();
    let result = socks_handshake(&mut server).await;
    drop(server);
    let mut written = Vec::new();
    client.read_to_end(&mut written).await.unwrap();
    (result, written)
}

#[tokio::test]
async fn socks4a_reads_domain_name() {
    let mut input = vec![4, 1, 0, 80, 0, 0, 0, 1];
    input.extend_from_slice(b"user\0example.com\0");
    let (result, written) = handshake(&input).await;
    let request = result.unwrap();
    assert_eq!(
        request,
        SocksRequest {
            version: 4,
            host: "example.com".into(),
            port: 80
        }
    );
    assert!(written.is_empty());
    assert_eq!(request.reply(true)[1], 0x5a);
}

#[tokio::test]
async fn socks5_ipv4_and_rejections() {
    let (result, written) = handshake(&[5, 1, 0, 5, 1, 0, 1, 10, 0, 0, 7, 0x1f, 0x90]).await;
    assert_eq!(
        result.unwrap(),
        SocksRequest {
            version: 5,
            host: "10.0.0.7".into(),
            port: 8080
        }
    );
    assert_eq!(written, [5, 0]);

    // 사용자 이름·비밀번호 인증만 되는 클라이언트는 거절한다.
    let (result, written) = handshake(&[5, 1, 2]).await;
    assert!(result.is_err());
    assert_eq!(written, [5, 0xff]);

    // UDP ASSOCIATE 같은 다른 명령은 거절한다.
    let (result, written) = handshake(&[5, 1, 0, 5, 3, 0, 1, 0, 0, 0, 0, 0, 0]).await;
    assert!(result.is_err());
    assert_eq!(&written[..4], [5, 0, 5, 7]);
}

/// 세션에 저장된 터널은 셸보다 먼저 열리고, 결과가 터미널 출력 맨 앞에 온다. 연결을 끊으면 함께 닫힌다.
#[tokio::test]
async fn session_tunnels_open_before_shell_and_close_with_it() {
    use std::sync::Mutex;

    use tauri::ipc::{Channel, InvokeResponseBody};

    use super::{ConnectParams, SshManager};

    let echo = echo_server().await;
    let port = spawn_server().await;
    let manager = SshManager::new(trusted(&[port]));
    let output = Arc::new(Mutex::new(Vec::<u8>::new()));
    let sink = output.clone();
    let on_data = Channel::new(move |body| {
        if let InvokeResponseBody::Raw(bytes) = body {
            sink.lock().unwrap().extend_from_slice(&bytes);
        }
        Ok(())
    });
    let params = ConnectParams {
        target: target(port, password(PASSWORD)),
        jumps: Vec::new(),
        tunnels: vec![spec(TunnelKind::Local, 0, echo)],
        cols: 80,
        rows: 24,
        prompter: None,
        log: None,
    };
    let id = manager
        .connect(params, on_data, Channel::new(|_| Ok(())))
        .await
        .unwrap();

    let first = String::from_utf8_lossy(&output.lock().unwrap()).into_owned();
    assert!(
        first.starts_with("\x1b[90m"),
        "터널 결과가 맨 앞에 와야 합니다: {first:?}"
    );
    let list = manager.tunnels_list(&id).await.unwrap();
    let bound = list[0].bound_port.unwrap();
    assert!(first.contains(&format!("127.0.0.1:{bound}")), "{first:?}");

    let mut tcp = TcpStream::connect(("127.0.0.1", bound)).await.unwrap();
    assert_echo(&mut tcp, b"session tunnel").await;

    manager.disconnect(&id).unwrap();
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(TcpStream::connect(("127.0.0.1", bound)).await.is_err());
    assert!(manager.tunnels_list(&id).await.is_err());
}
