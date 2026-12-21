//! PuTTY(KiTTY 포함)에 저장된 세션을 읽어 세션으로 가져온다.
//!
//! PuTTY는 세션을 레지스트리 `HKCU\Software\SimonTatham\PuTTY\Sessions\<이름>`에 둔다
//! (KiTTY는 `HKCU\Software\9bis.com\KiTTY\Sessions`). 값은 이름마다 문자열이나 DWORD 하나다.
//! 읽은 세션은 [`HostSettings`]로 바꿔 `~/.ssh/config` 가져오기와 같은 흐름으로 저장한다.
//! 비밀번호는 PuTTY가 저장하지 않으므로 가져올 것이 없다.

use std::collections::HashMap;

use serde::Serialize;

use crate::ssh::{TunnelKind, TunnelSpec};
use crate::ssh_config::{HostSettings, HostSource, split_host_port};

/// 레지스트리 값 하나.
#[derive(Debug, Clone, PartialEq)]
pub enum Value {
    Str(String),
    Dword(u32),
}

/// 세션 하나의 값들 (값 이름 → 값).
pub type RawValues = HashMap<String, Value>;

/// 가져올 수 없는 세션과 그 이유.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Skipped {
    pub name: String,
    pub reason: String,
}

/// 읽어 들인 PuTTY 세션 목록.
#[derive(Debug, Default)]
pub struct Sessions {
    /// 가져올 수 있는 세션 (PuTTY 목록 순서). `alias`가 세션 이름이다.
    pub hosts: Vec<HostSettings>,
    /// SSH가 아니거나 주소가 없어 가져올 수 없는 세션.
    pub skipped: Vec<Skipped>,
}

/// PuTTY가 새 세션의 기본값을 두는 항목. 세션이 아니다.
const DEFAULT_SETTINGS: &str = "Default Settings";

impl Sessions {
    /// 레지스트리에서 읽은 (키 이름, 값) 목록을 세션으로 바꾼다. 키 이름은 PuTTY가 인코딩한 그대로다.
    /// 같은 이름이 또 나오면 (PuTTY와 KiTTY 양쪽에 있으면) 처음 것만 쓴다.
    pub fn from_raw(raw: Vec<(String, RawValues)>) -> Self {
        let decoded: Vec<(String, RawValues)> = raw.into_iter().map(|(key, values)| (decode_name(&key), values)).collect();
        let names: Vec<&str> = decoded.iter().map(|(name, _)| name.as_str()).collect();
        let mut sessions = Sessions::default();
        let mut seen: Vec<&str> = Vec::new();
        for (name, values) in &decoded {
            if name == DEFAULT_SETTINGS {
                continue;
            }
            if seen.contains(&name.as_str()) {
                sessions.skipped.push(Skipped {
                    name: name.clone(),
                    reason: tr!("같은 이름의 세션을 이미 읽었습니다 (PuTTY와 KiTTY 양쪽에 있음)"),
                });
                continue;
            }
            seen.push(name);
            match session_settings(name, values, &names) {
                Ok(settings) => sessions.hosts.push(settings),
                Err(reason) => sessions.skipped.push(Skipped { name: name.clone(), reason }),
            }
        }
        sessions
    }
}

impl HostSource for Sessions {
    fn has_alias(&self, name: &str) -> bool {
        self.hosts.iter().any(|h| h.alias == name)
    }

    fn settings(&self, name: &str) -> HostSettings {
        self.hosts.iter().find(|h| h.alias == name).cloned().unwrap_or_else(|| HostSettings {
            alias: name.to_string(),
            host: name.to_string(),
            port: 22,
            ..Default::default()
        })
    }
}

/// PuTTY가 레지스트리 키 이름에 쓰는 인코딩을 푼다. 공백·`%`·`*`·`?`·`\`와 ASCII 밖의 바이트가 `%XX`로 적혀 있다.
/// 바이트는 PuTTY가 쓰던 코드 페이지(한국어 Windows는 CP949)이고, UTF-8이면 UTF-8로 읽는다.
pub fn decode_name(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%'
            && i + 2 < bytes.len()
            && let Some(byte) = std::str::from_utf8(&bytes[i + 1..i + 3]).ok().and_then(|h| u8::from_str_radix(h, 16).ok())
        {
            out.push(byte);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    match String::from_utf8(out) {
        Ok(s) => s,
        Err(e) => ansi_to_string(e.as_bytes()),
    }
}

/// 시스템 ANSI 코드 페이지의 바이트를 문자열로 바꾼다.
#[cfg(windows)]
fn ansi_to_string(bytes: &[u8]) -> String {
    use windows_sys::Win32::Globalization::{CP_ACP, MultiByteToWideChar};
    let Ok(len) = i32::try_from(bytes.len()) else {
        return String::from_utf8_lossy(bytes).into_owned();
    };
    // SAFETY: 입력과 출력 버퍼의 길이를 그대로 넘긴다. 출력 길이를 먼저 물은 뒤 그만큼 잡는다.
    unsafe {
        let need = MultiByteToWideChar(CP_ACP, 0, bytes.as_ptr(), len, std::ptr::null_mut(), 0);
        if need <= 0 {
            return String::from_utf8_lossy(bytes).into_owned();
        }
        let mut wide = vec![0u16; need as usize];
        let written = MultiByteToWideChar(CP_ACP, 0, bytes.as_ptr(), len, wide.as_mut_ptr(), need);
        String::from_utf16_lossy(&wide[..written.max(0) as usize])
    }
}

#[cfg(not(windows))]
fn ansi_to_string(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).into_owned()
}

fn text<'a>(values: &'a RawValues, key: &str) -> &'a str {
    match values.get(key) {
        Some(Value::Str(s)) => s.trim(),
        _ => "",
    }
}

fn number(values: &RawValues, key: &str) -> Option<u32> {
    match values.get(key) {
        Some(Value::Dword(n)) => Some(*n),
        Some(Value::Str(s)) => s.trim().parse().ok(),
        None => None,
    }
}

/// 세션 하나를 [`HostSettings`]로 바꾼다. 가져올 수 없으면 그 이유. `names`는 같은 목록의 세션 이름이다.
fn session_settings(name: &str, values: &RawValues, names: &[&str]) -> Result<HostSettings, String> {
    let protocol = text(values, "Protocol");
    if !protocol.is_empty() && !protocol.eq_ignore_ascii_case("ssh") {
        return Err(tr!("SSH 세션이 아닙니다 ({{protocol}})", protocol = protocol));
    }
    let mut host = text(values, "HostName").to_string();
    let mut user = text(values, "UserName").to_string();
    // PuTTY는 호스트 칸에 `user@host`도 받는다.
    if let Some((u, h)) = host.rsplit_once('@').map(|(u, h)| (u.to_string(), h.to_string())) {
        if user.is_empty() {
            user = u;
        }
        host = h;
    }
    if host.is_empty() {
        return Err(tr!("호스트 이름이 없습니다"));
    }
    let port = number(values, "PortNumber").and_then(|p| u16::try_from(p).ok()).filter(|p| *p != 0).unwrap_or(22);

    let mut warnings = Vec::new();
    if user.is_empty() {
        warnings.push(tr!("사용자 이름이 없어 이 PC의 사용자 이름으로 만듭니다. 세션 편집에서 고치세요."));
    }
    let (tunnels, bad) = parse_forwardings(text(values, "PortForwardings"));
    for entry in bad {
        warnings.push(tr!("포트 포워딩 항목을 읽을 수 없어 건너뛰었습니다: {{entry}}", entry = entry));
    }

    let mut proxy_jump = Vec::new();
    match number(values, "ProxyMethod").unwrap_or(0) {
        0 => {}
        // SSH 프록시 (PuTTY 0.77부터): 점프 서버로 옮긴다.
        6 => match proxy_hop(values, names) {
            Some(hop) => proxy_jump.push(hop),
            None => warnings.push(tr!("SSH 프록시의 주소가 없어 점프 서버를 설정하지 않았습니다")),
        },
        method => {
            let kind = match method {
                1 => "SOCKS 4",
                2 => "SOCKS 5",
                3 => "HTTP",
                4 => "Telnet",
                _ => "local",
            };
            warnings.push(tr!("프록시({{kind}})는 가져오지 않았습니다", kind = kind));
        }
    }

    let key = text(values, "PublicKeyFile");
    Ok(HostSettings {
        alias: name.to_string(),
        host,
        port,
        user: (!user.is_empty()).then_some(user),
        identity_file: (!key.is_empty()).then(|| key.to_string()),
        identity_agent: None,
        agent_disabled: false,
        forward_agent: number(values, "AgentFwd").unwrap_or(0) != 0,
        proxy_jump,
        tunnels,
        warnings,
    })
}

/// SSH 프록시를 점프 서버 항목(`ProxyJump` 형식)으로 바꾼다. 저장된 세션 이름이면 그 세션을 거친다.
fn proxy_hop(values: &RawValues, names: &[&str]) -> Option<String> {
    let host = text(values, "ProxyHost");
    if host.is_empty() {
        return None;
    }
    let user = text(values, "ProxyUsername");
    let port = number(values, "ProxyPort").and_then(|p| u16::try_from(p).ok()).filter(|p| *p != 0);
    // PuTTY는 프록시 주소 칸에 저장된 세션 이름을 적으면 그 세션 설정으로 접속한다.
    if names.contains(&host) && !host.contains(['@', ':']) {
        return Some(host.to_string());
    }
    let host = if host.contains(':') { format!("[{host}]") } else { host.to_string() };
    let mut hop = if user.is_empty() { host } else { format!("{user}@{host}") };
    if let Some(port) = port.filter(|p| *p != 22) {
        hop.push_str(&format!(":{port}"));
    }
    Some(hop)
}

/// `PortForwardings` 값: 쉼표로 나눈 `L8080=host:80`, `R2222=localhost:22`, `D1080` 항목.
/// 앞에 `4`·`6`(IP 버전)이 붙을 수 있고, 받을 곳은 `주소:포트`일 수 있다.
/// 읽은 터널과 읽지 못한 항목을 돌려준다.
pub fn parse_forwardings(value: &str) -> (Vec<TunnelSpec>, Vec<String>) {
    let mut tunnels = Vec::new();
    let mut bad = Vec::new();
    for entry in value.split(',').map(str::trim).filter(|e| !e.is_empty()) {
        match parse_forwarding(entry) {
            Some(spec) => tunnels.push(spec),
            None => bad.push(entry.to_string()),
        }
    }
    (tunnels, bad)
}

fn parse_forwarding(entry: &str) -> Option<TunnelSpec> {
    let entry = entry.strip_prefix(['4', '6']).unwrap_or(entry);
    let mut chars = entry.chars();
    let kind = match chars.next()? {
        'L' => TunnelKind::Local,
        'R' => TunnelKind::Remote,
        'D' => TunnelKind::Dynamic,
        _ => return None,
    };
    let rest = chars.as_str();
    let (source, dest) = match rest.split_once('=') {
        Some((s, d)) => (s, d.trim()),
        None => (rest, ""),
    };
    let (bind_host, bind_port) = split_host_port(source.trim(), true)?;
    let (dest_host, dest_port) = match kind {
        TunnelKind::Dynamic => (String::new(), 0),
        _ => split_host_port(dest, false)?,
    };
    TunnelSpec { kind, bind_host, bind_port, dest_host, dest_port }.normalized().ok()
}

/// 레지스트리에서 PuTTY와 KiTTY 세션을 읽는다. 둘 다 없으면 `None`.
#[cfg(windows)]
pub fn load() -> anyhow::Result<Option<Sessions>> {
    use winreg::RegKey;
    use winreg::enums::{HKEY_CURRENT_USER, KEY_READ};
    use winreg::types::FromRegValue;

    const ROOTS: [&str; 2] = [r"Software\SimonTatham\PuTTY\Sessions", r"Software\9bis.com\KiTTY\Sessions"];
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let mut raw = Vec::new();
    let mut found = false;
    for root in ROOTS {
        let Ok(sessions) = hkcu.open_subkey_with_flags(root, KEY_READ) else { continue };
        found = true;
        for name in sessions.enum_keys().flatten() {
            let Ok(key) = sessions.open_subkey_with_flags(&name, KEY_READ) else { continue };
            let mut values = RawValues::new();
            for (value_name, value) in key.enum_values().flatten() {
                if let Ok(n) = u32::from_reg_value(&value) {
                    values.insert(value_name, Value::Dword(n));
                } else if let Ok(s) = String::from_reg_value(&value) {
                    values.insert(value_name, Value::Str(s));
                }
            }
            raw.push((name, values));
        }
    }
    Ok(found.then(|| Sessions::from_raw(raw)))
}

#[cfg(not(windows))]
pub fn load() -> anyhow::Result<Option<Sessions>> {
    Ok(None)
}

#[cfg(test)]
mod tests;
