//! 포트 포워딩(터널). 셸 세션과 같은 SSH 연결을 쓰고, 연결이 끝나면 함께 닫힌다.
//!
//! - 로컬(-L): 내 PC의 포트로 들어온 연결을 서버를 거쳐 목적지로 보낸다.
//! - 원격(-R): 서버의 포트로 들어온 연결을 내 PC를 거쳐 목적지로 보낸다.
//! - 동적(-D): 내 PC에 SOCKS4/5 프록시를 열고, 요청받은 주소로 서버를 거쳐 보낸다.

use std::collections::HashMap;
use std::net::{Ipv4Addr, Ipv6Addr};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};

use anyhow::{Context, bail};
use russh::client::Msg;
use russh::{Channel, ChannelOpenFailure};
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::task::JoinHandle;

use super::connect::Session;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TunnelKind {
    Local,
    Remote,
    Dynamic,
}

/// 터널 설정 하나. 세션에 저장해 두면 접속할 때 연다.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TunnelSpec {
    pub kind: TunnelKind,
    /// 받을 주소. 비우면 로컬·동적은 `127.0.0.1`, 원격은 서버의 `localhost`.
    #[serde(default)]
    pub bind_host: String,
    /// 받을 포트. 0이면 남는 포트를 아무거나 쓴다.
    pub bind_port: u16,
    /// 보낼 곳. 동적 터널은 쓰지 않는다.
    #[serde(default)]
    pub dest_host: String,
    #[serde(default)]
    pub dest_port: u16,
}

impl TunnelSpec {
    /// 앞뒤 공백을 지우고 빠진 값이 없는지 확인한다.
    pub fn normalized(mut self) -> anyhow::Result<Self> {
        self.bind_host = self.bind_host.trim().to_string();
        self.dest_host = self.dest_host.trim().to_string();
        match self.kind {
            TunnelKind::Dynamic => {
                self.dest_host.clear();
                self.dest_port = 0;
            }
            TunnelKind::Local | TunnelKind::Remote => {
                if self.dest_host.is_empty() || self.dest_port == 0 {
                    bail!(tr!("포워딩할 목적지 주소와 포트를 입력하세요"));
                }
            }
        }
        Ok(self)
    }

    pub fn bind_host_or_default(&self) -> &str {
        match (self.bind_host.as_str(), self.kind) {
            ("", TunnelKind::Remote) => "localhost",
            ("", _) => "127.0.0.1",
            (host, _) => host,
        }
    }
}

/// 한 줄 설명. 예) "내 PC 127.0.0.1:5432 → 서버 → db:5432". 프런트엔드 `tunnelSummary`와 같다.
pub fn summary(spec: &TunnelSpec, bound_port: Option<u16>) -> String {
    let port = bound_port.unwrap_or(spec.bind_port);
    let bind = if port == 0 {
        format!("{}:{}", spec.bind_host_or_default(), tr!("자동"))
    } else {
        format!("{}:{port}", spec.bind_host_or_default())
    };
    let dest = format!("{}:{}", spec.dest_host, spec.dest_port);
    match spec.kind {
        TunnelKind::Local => tr!("내 PC {{bind}} → 서버 → {{dest}}", bind = bind, dest = dest),
        TunnelKind::Remote => tr!("서버 {{bind}} → 내 PC → {{dest}}", bind = bind, dest = dest),
        TunnelKind::Dynamic => tr!("내 PC {{bind}} (SOCKS 프록시)", bind = bind),
    }
}

/// 접속할 때 터미널에 알리는 줄 (회색, 실패는 빨간색).
pub fn status_line(info: &TunnelInfo) -> String {
    match &info.error {
        Some(error) => failure_line(&info.spec, error),
        None => format!(
            "\x1b[90m{}\x1b[0m\r\n",
            tr!(
                "포트 포워딩: {{summary}}",
                summary = summary(&info.spec, info.bound_port)
            )
        ),
    }
}

pub fn failure_line(spec: &TunnelSpec, error: &str) -> String {
    format!(
        "\x1b[31m{}\x1b[0m\r\n",
        tr!(
            "포트 포워딩 실패: {{summary}} — {{error}}",
            summary = summary(spec, None),
            error = error
        )
    )
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TunnelInfo {
    pub id: String,
    pub spec: TunnelSpec,
    /// 실제로 받고 있는 포트 (받을 포트를 0으로 두면 여기서 알 수 있다). 열지 못했으면 `None`.
    pub bound_port: Option<u16>,
    /// 열지 못한 이유.
    pub error: Option<String>,
    /// 지금 이어져 있는 연결 수.
    pub connections: u32,
}

/// 원격 포워딩: 서버가 연 포트 → 보낼 곳. 서버가 연결을 넘겨줄 때 [`super::host_key::HostKeyVerifier`]가 찾아본다.
#[derive(Clone, Default)]
pub struct RemoteForwards(Arc<Mutex<HashMap<u32, RemoteRoute>>>);

#[derive(Clone)]
struct RemoteRoute {
    dest_host: String,
    dest_port: u16,
    active: Arc<AtomicU32>,
}

impl RemoteForwards {
    /// 서버가 `port`로 들어온 연결을 채널로 넘겨줬다. 등록된 포워딩이면 목적지로 잇는다.
    pub fn accept(
        &self,
        channel: Channel<Msg>,
        port: u32,
        reply: russh::client::ChannelOpenHandle,
    ) {
        let Some(route) = self.0.lock().unwrap().get(&port).cloned() else {
            // 놓으면 거절된다.
            return;
        };
        tokio::spawn(async move {
            let Ok(mut tcp) = TcpStream::connect((route.dest_host.as_str(), route.dest_port)).await
            else {
                reply.reject(ChannelOpenFailure::ConnectFailed).await;
                return;
            };
            let _ = tcp.set_nodelay(true);
            reply.accept().await;
            let _guard = Active::enter(&route.active);
            let mut stream = channel.into_stream();
            let _ = tokio::io::copy_bidirectional(&mut stream, &mut tcp).await;
        });
    }
}

/// 이어져 있는 연결 수를 세고, 끝나면 뺀다.
struct Active(Arc<AtomicU32>);

impl Active {
    fn enter(counter: &Arc<AtomicU32>) -> Self {
        counter.fetch_add(1, Ordering::Relaxed);
        Self(counter.clone())
    }
}

impl Drop for Active {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::Relaxed);
    }
}

struct Tunnel {
    id: String,
    spec: TunnelSpec,
    bound_port: Option<u16>,
    error: Option<String>,
    active: Arc<AtomicU32>,
    /// 로컬·동적 터널의 받는 태스크. 멈추면 새 연결을 받지 않는다 (이어진 연결은 SSH 연결이 끝날 때까지 둔다).
    listener: Option<JoinHandle<()>>,
}

impl Tunnel {
    fn info(&self) -> TunnelInfo {
        TunnelInfo {
            id: self.id.clone(),
            spec: self.spec.clone(),
            bound_port: self.bound_port,
            error: self.error.clone(),
            connections: self.active.load(Ordering::Relaxed),
        }
    }
}

/// 한 SSH 연결의 터널 목록.
pub struct Tunnels {
    session: Arc<Session>,
    remote: RemoteForwards,
    list: tokio::sync::Mutex<Vec<Tunnel>>,
}

impl Tunnels {
    pub fn new(session: Arc<Session>, remote: RemoteForwards) -> Self {
        Self {
            session,
            remote,
            list: tokio::sync::Mutex::new(Vec::new()),
        }
    }

    pub async fn list(&self) -> Vec<TunnelInfo> {
        self.list.lock().await.iter().map(Tunnel::info).collect()
    }

    /// 터널을 연다. 열지 못해도 목록에 남겨서(오류와 함께) 다시 시도할 수 있게 한다.
    pub async fn open(&self, spec: TunnelSpec) -> anyhow::Result<TunnelInfo> {
        let spec = spec.normalized()?;
        let mut tunnel = Tunnel {
            id: uuid::Uuid::new_v4().to_string(),
            spec,
            bound_port: None,
            error: None,
            active: Arc::default(),
            listener: None,
        };
        self.start(&mut tunnel).await;
        let info = tunnel.info();
        self.list.lock().await.push(tunnel);
        Ok(info)
    }

    /// 열지 못했던 터널을 다시 연다.
    pub async fn retry(&self, id: &str) -> anyhow::Result<TunnelInfo> {
        let mut list = self.list.lock().await;
        let tunnel = list
            .iter_mut()
            .find(|t| t.id == id)
            .context(tr!("터널이 없습니다"))?;
        if tunnel.bound_port.is_none() {
            self.start(tunnel).await;
        }
        Ok(tunnel.info())
    }

    /// 터널을 닫고 목록에서 뺀다.
    pub async fn close(&self, id: &str) -> anyhow::Result<()> {
        let mut list = self.list.lock().await;
        let index = list
            .iter()
            .position(|t| t.id == id)
            .context(tr!("터널이 없습니다"))?;
        let mut tunnel = list.remove(index);
        self.stop(&mut tunnel).await;
        Ok(())
    }

    /// 모든 터널을 닫는다 (SSH 연결이 끝날 때).
    pub async fn close_all(&self) {
        let mut list = std::mem::take(&mut *self.list.lock().await);
        for tunnel in &mut list {
            if let Some(listener) = tunnel.listener.take() {
                listener.abort();
            }
        }
        self.remote.0.lock().unwrap().clear();
    }

    async fn start(&self, tunnel: &mut Tunnel) {
        let result = match tunnel.spec.kind {
            TunnelKind::Local | TunnelKind::Dynamic => self.listen(tunnel).await,
            TunnelKind::Remote => self.forward_remote(tunnel).await,
        };
        match result {
            Ok(port) => {
                tunnel.bound_port = Some(port);
                tunnel.error = None;
            }
            Err(e) => {
                tunnel.bound_port = None;
                tunnel.error = Some(format!("{e:#}"));
            }
        }
    }

    async fn stop(&self, tunnel: &mut Tunnel) {
        if let Some(listener) = tunnel.listener.take() {
            listener.abort();
        }
        if tunnel.spec.kind == TunnelKind::Remote
            && let Some(port) = tunnel.bound_port.take()
        {
            self.remote.0.lock().unwrap().remove(&u32::from(port));
            let _ = self
                .session
                .cancel_tcpip_forward(tunnel.spec.bind_host_or_default(), port.into())
                .await;
        }
    }

    async fn listen(&self, tunnel: &mut Tunnel) -> anyhow::Result<u16> {
        let host = tunnel.spec.bind_host_or_default().to_string();
        // 다시 연결할 때는 이전 연결의 터널이 막 닫히는 중일 수 있어서, 포트가 쓰이는 중이면 잠깐 기다려 본다.
        let mut attempts = 0;
        let bound = loop {
            match TcpListener::bind((host.as_str(), tunnel.spec.bind_port)).await {
                Err(e) if e.kind() == std::io::ErrorKind::AddrInUse && attempts < 5 => {
                    attempts += 1;
                    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
                }
                result => break result,
            }
        };
        let listener = bound.map_err(|e| {
            anyhow::anyhow!(tr!(
                "내 PC의 {{host}}:{{port}}에서 받을 수 없습니다: {{e}}",
                host = host,
                port = tunnel.spec.bind_port,
                e = e
            ))
        })?;
        let port = listener.local_addr()?.port();
        let session = self.session.clone();
        let spec = tunnel.spec.clone();
        let active = tunnel.active.clone();
        tunnel.listener = Some(tokio::spawn(async move {
            while let Ok((tcp, peer)) = listener.accept().await {
                let (session, spec, active) = (session.clone(), spec.clone(), active.clone());
                tokio::spawn(async move {
                    let _ = tcp.set_nodelay(true);
                    let _guard = Active::enter(&active);
                    let origin = (peer.ip().to_string(), u32::from(peer.port()));
                    let _ = match spec.kind {
                        TunnelKind::Dynamic => socks(tcp, &session, origin).await,
                        _ => relay(tcp, &session, &spec.dest_host, spec.dest_port, origin).await,
                    };
                });
            }
        }));
        Ok(port)
    }

    async fn forward_remote(&self, tunnel: &mut Tunnel) -> anyhow::Result<u16> {
        let host = tunnel.spec.bind_host_or_default().to_string();
        let requested = u32::from(tunnel.spec.bind_port);
        if requested != 0 && self.remote.0.lock().unwrap().contains_key(&requested) {
            bail!(tr!(
                "서버의 {{port}} 포트는 이미 다른 터널이 쓰고 있습니다",
                port = requested
            ));
        }
        // 다시 연결할 때는 서버가 이전 연결의 포트를 아직 놓지 않았을 수 있어서 잠깐 기다려 본다.
        let mut attempts = 0;
        let granted = loop {
            match self.session.tcpip_forward(host.as_str(), requested).await {
                Err(russh::Error::RequestDenied) if requested != 0 && attempts < 5 => {
                    attempts += 1;
                    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
                }
                result => break result,
            }
        };
        let port = granted
            .ok()
            .filter(|&p| p != 0 || requested != 0)
            .map(|p| if p == 0 { requested } else { p })
            .ok_or_else(|| {
                anyhow::anyhow!(tr!("서버가 {{host}}:{{port}}에서 받기를 거절했습니다 (이미 쓰는 포트이거나 서버 설정에서 막혀 있을 수 있습니다)", host = host, port = requested))
            })?;
        self.remote.0.lock().unwrap().insert(
            port,
            RemoteRoute {
                dest_host: tunnel.spec.dest_host.clone(),
                dest_port: tunnel.spec.dest_port,
                active: tunnel.active.clone(),
            },
        );
        Ok(u16::try_from(port).unwrap_or(0))
    }
}

/// 받은 TCP 연결을 서버를 거쳐 `host:port`로 잇는다.
async fn relay(
    mut tcp: TcpStream,
    session: &Session,
    host: &str,
    port: u16,
    origin: (String, u32),
) -> anyhow::Result<()> {
    let channel = session
        .channel_open_direct_tcpip(host, port.into(), origin.0, origin.1)
        .await?;
    let mut stream = channel.into_stream();
    tokio::io::copy_bidirectional(&mut tcp, &mut stream).await?;
    Ok(())
}

/// SOCKS 요청을 받아 서버를 거쳐 요청한 주소로 잇는다.
async fn socks(mut tcp: TcpStream, session: &Session, origin: (String, u32)) -> anyhow::Result<()> {
    let request = socks_handshake(&mut tcp).await?;
    match session
        .channel_open_direct_tcpip(
            request.host.as_str(),
            request.port.into(),
            origin.0,
            origin.1,
        )
        .await
    {
        Ok(channel) => {
            tcp.write_all(&request.reply(true)).await?;
            let mut stream = channel.into_stream();
            tokio::io::copy_bidirectional(&mut tcp, &mut stream).await?;
        }
        Err(_) => tcp.write_all(&request.reply(false)).await?,
    }
    Ok(())
}

#[derive(Debug, PartialEq)]
pub(crate) struct SocksRequest {
    pub version: u8,
    pub host: String,
    pub port: u16,
}

impl SocksRequest {
    /// 연결 결과 응답. 묶인 주소는 알 수 없으므로 0으로 보낸다 (클라이언트들은 쓰지 않는다).
    pub(crate) fn reply(&self, ok: bool) -> Vec<u8> {
        if self.version == 4 {
            vec![0, if ok { 0x5a } else { 0x5b }, 0, 0, 0, 0, 0, 0]
        } else {
            // 0x05: 연결 거부
            vec![5, if ok { 0 } else { 5 }, 0, 1, 0, 0, 0, 0, 0, 0]
        }
    }
}

/// SOCKS4·4a·5(인증 없음, CONNECT만) 요청을 읽는다. 지원하지 않는 요청이면 알맞은 거절을 보내고 오류.
pub(crate) async fn socks_handshake<S: AsyncRead + AsyncWrite + Unpin>(
    s: &mut S,
) -> anyhow::Result<SocksRequest> {
    match s.read_u8().await? {
        4 => {
            let command = s.read_u8().await?;
            let port = s.read_u16().await?;
            let mut ip = [0u8; 4];
            s.read_exact(&mut ip).await?;
            read_cstring(s).await?; // 사용자 ID
            // 4a: 0.0.0.x(x≠0)이면 뒤에 도메인 이름이 온다.
            let host = if ip[..3] == [0, 0, 0] && ip[3] != 0 {
                read_cstring(s).await?
            } else {
                Ipv4Addr::from(ip).to_string()
            };
            let request = SocksRequest {
                version: 4,
                host,
                port,
            };
            if command != 1 {
                s.write_all(&request.reply(false)).await?;
                bail!("SOCKS4 command {command} is not supported");
            }
            Ok(request)
        }
        5 => {
            let count = s.read_u8().await?;
            let mut methods = vec![0u8; count.into()];
            s.read_exact(&mut methods).await?;
            if !methods.contains(&0) {
                s.write_all(&[5, 0xff]).await?;
                bail!("SOCKS5 client requires authentication");
            }
            s.write_all(&[5, 0]).await?;

            let mut head = [0u8; 4];
            s.read_exact(&mut head).await?;
            let [version, command, _, address_type] = head;
            if version != 5 {
                bail!("bad SOCKS5 request");
            }
            let host = match address_type {
                1 => {
                    let mut ip = [0u8; 4];
                    s.read_exact(&mut ip).await?;
                    Ipv4Addr::from(ip).to_string()
                }
                3 => {
                    let len = s.read_u8().await?;
                    let mut name = vec![0u8; len.into()];
                    s.read_exact(&mut name).await?;
                    String::from_utf8(name).context("bad SOCKS5 host name")?
                }
                4 => {
                    let mut ip = [0u8; 16];
                    s.read_exact(&mut ip).await?;
                    Ipv6Addr::from(ip).to_string()
                }
                _ => {
                    // 0x08: 지원하지 않는 주소 형식
                    s.write_all(&[5, 8, 0, 1, 0, 0, 0, 0, 0, 0]).await?;
                    bail!("SOCKS5 address type {address_type} is not supported");
                }
            };
            let port = s.read_u16().await?;
            if command != 1 {
                // 0x07: 지원하지 않는 명령 (BIND, UDP ASSOCIATE)
                s.write_all(&[5, 7, 0, 1, 0, 0, 0, 0, 0, 0]).await?;
                bail!("SOCKS5 command {command} is not supported");
            }
            Ok(SocksRequest {
                version: 5,
                host,
                port,
            })
        }
        v => bail!("unknown SOCKS version {v}"),
    }
}

async fn read_cstring<S: AsyncRead + Unpin>(s: &mut S) -> anyhow::Result<String> {
    let mut bytes = Vec::new();
    loop {
        match s.read_u8().await? {
            0 => break,
            b if bytes.len() < 255 => bytes.push(b),
            _ => bail!("SOCKS4 field too long"),
        }
    }
    Ok(String::from_utf8(bytes)?)
}
