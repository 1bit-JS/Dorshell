//! OpenSSH 설정 파일(`~/.ssh/config`)을 읽어 세션으로 가져온다.
//!
//! OpenSSH처럼 위에서부터 맞는 `Host` 블록을 차례로 보고, 같은 항목은 처음 나온 값을 쓴다.
//! `Match` 블록은 조건을 판단할 수 없어 건너뛴다. `Include`는 따라 들어간다.

mod import;

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use anyhow::Context;
use serde::Serialize;

use crate::ssh::{TunnelKind, TunnelSpec};

pub use import::{HostSource, ImportReport, WithKeys, import};

/// `Include`를 따라 들어가는 깊이 한도 (OpenSSH와 같다).
const MAX_INCLUDE_DEPTH: usize = 16;

/// 설정 파일의 블록 하나. `patterns`가 비어 있으면 첫 `Host` 앞의 전역 설정이다.
#[derive(Debug, Default)]
struct Block {
    patterns: Vec<String>,
    /// `Match` 블록. 조건을 알 수 없으므로 어떤 호스트에도 적용하지 않는다.
    is_match: bool,
    /// (소문자 키워드, 값) — 나온 순서대로.
    options: Vec<(String, String)>,
}

/// 읽어 들인 설정 파일.
#[derive(Debug, Default)]
pub struct Config {
    blocks: Vec<Block>,
    /// 설정 파일에 이름으로 적힌 호스트 (와일드카드·부정 패턴 제외), 나온 순서대로.
    aliases: Vec<String>,
    /// 읽다가 생긴 문제 (Include 파일을 못 읽음 등).
    pub warnings: Vec<String>,
}

/// 호스트 하나에 적용되는 설정.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostSettings {
    /// 설정 파일의 `Host` 이름.
    pub alias: String,
    /// 실제 접속 주소 (`HostName`, 없으면 이름 그대로).
    pub host: String,
    pub port: u16,
    /// `User`. 없으면 `None` (가져올 때 이 PC의 사용자 이름을 쓴다).
    pub user: Option<String>,
    /// 첫 번째 `IdentityFile` (`~` 등을 풀어 쓴 경로).
    pub identity_file: Option<String>,
    /// `IdentityAgent`로 고른 에이전트 (파이프 경로). 없거나 `SSH_AUTH_SOCK`이면 `None` (자동).
    pub identity_agent: Option<String>,
    /// `IdentityAgent none`: 에이전트를 쓰지 않는다.
    pub agent_disabled: bool,
    /// `ForwardAgent yes` (또는 에이전트 경로).
    pub forward_agent: bool,
    /// `ProxyJump` 목록 (첫 번째 서버부터). `none`이면 비어 있다.
    pub proxy_jump: Vec<String>,
    /// `LocalForward`·`RemoteForward`·`DynamicForward`.
    pub tunnels: Vec<TunnelSpec>,
    /// 가져올 수 없는 설정 (ProxyCommand 등).
    pub warnings: Vec<String>,
}

impl Config {
    /// 기본 위치(`~/.ssh/config`).
    pub fn default_path() -> Option<PathBuf> {
        std::env::home_dir().map(|home| home.join(".ssh").join("config"))
    }

    pub fn load(path: &Path) -> anyhow::Result<Self> {
        let text = std::fs::read_to_string(path)
            .with_context(|| tr!("설정 파일을 읽을 수 없습니다 ({{path}})", path = path.display()))?;
        let base = path.parent().map(Path::to_path_buf).unwrap_or_default();
        let mut config = Config::default();
        config.read(&text, &base, 0);
        Ok(config)
    }

    /// 문자열에서 읽는다. `Include`의 상대 경로는 `base` 기준이다.
    #[cfg(test)]
    pub fn parse(text: &str, base: &Path) -> Self {
        let mut config = Config::default();
        config.read(text, base, 0);
        config
    }

    fn read(&mut self, text: &str, base: &Path, depth: usize) {
        for line in text.lines() {
            let Some((key, args)) = split_line(line) else { continue };
            match key.as_str() {
                "host" => {
                    for pattern in &args {
                        let concrete = !pattern.contains(['*', '?', '!']);
                        if concrete && !self.aliases.iter().any(|a| a == pattern) {
                            self.aliases.push(pattern.clone());
                        }
                    }
                    self.blocks.push(Block {
                        patterns: args,
                        ..Default::default()
                    });
                }
                "match" => self.blocks.push(Block {
                    is_match: true,
                    ..Default::default()
                }),
                "include" => {
                    if depth >= MAX_INCLUDE_DEPTH {
                        self.warnings
                            .push(tr!("Include가 너무 깊게 이어져 더 읽지 않았습니다"));
                        continue;
                    }
                    for arg in args {
                        self.include(&arg, base, depth);
                    }
                }
                _ => {
                    if self.blocks.is_empty() {
                        self.blocks.push(Block::default());
                    }
                    let value = args.join(" ");
                    self.blocks.last_mut().unwrap().options.push((key, value));
                }
            }
        }
    }

    /// `Include` 파일을 읽어 지금 블록 위치에 이어 붙인다. 파일 이름의 `*`·`?`를 지원한다.
    fn include(&mut self, arg: &str, base: &Path, depth: usize) {
        let expanded = expand_tilde(arg);
        let path = if Path::new(&expanded).is_absolute() {
            PathBuf::from(&expanded)
        } else {
            base.join(&expanded)
        };
        let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let files: Vec<PathBuf> = if name.contains(['*', '?']) {
            let dir = path.parent().map(Path::to_path_buf).unwrap_or_default();
            let mut found: Vec<PathBuf> = std::fs::read_dir(&dir)
                .map(|entries| {
                    entries
                        .filter_map(Result::ok)
                        .filter(|e| glob_match(&name, &e.file_name().to_string_lossy()))
                        .map(|e| e.path())
                        .filter(|p| p.is_file())
                        .collect()
                })
                .unwrap_or_default();
            found.sort();
            found
        } else {
            vec![path]
        };
        // Include한 파일 안의 Host는 그 파일 안에서만 블록을 이룬다. 끝나면 원래 블록으로 돌아온다.
        let resume = match self.blocks.last() {
            Some(b) => Block {
                patterns: b.patterns.clone(),
                is_match: b.is_match,
                options: Vec::new(),
            },
            None => Block::default(),
        };
        for file in files {
            match std::fs::read_to_string(&file) {
                Ok(text) => {
                    let base = file.parent().map(Path::to_path_buf).unwrap_or_default();
                    self.read(&text, &base, depth + 1);
                }
                Err(e) => self.warnings.push(tr!(
                    "Include 파일을 읽을 수 없습니다 ({{path}}): {{e}}",
                    path = file.display(),
                    e = e
                )),
            }
        }
        self.blocks.push(resume);
    }

    /// 설정 파일에 이름으로 적힌 호스트.
    pub fn aliases(&self) -> &[String] {
        &self.aliases
    }

    /// 설정 파일에 이름으로 적힌 호스트인지.
    pub fn has_alias(&self, name: &str) -> bool {
        self.aliases.iter().any(|a| a == name)
    }

    /// `name`으로 접속할 때 적용되는 설정을 모은다.
    pub fn settings(&self, name: &str) -> HostSettings {
        let mut first: HashMap<&str, &str> = HashMap::new();
        let mut identity_files: Vec<&str> = Vec::new();
        let mut forwards: Vec<(&str, &str)> = Vec::new();
        for block in &self.blocks {
            if block.is_match || !(block.patterns.is_empty() || matches_patterns(&block.patterns, name)) {
                continue;
            }
            for (key, value) in &block.options {
                match key.as_str() {
                    "identityfile" => identity_files.push(value),
                    "localforward" | "remoteforward" | "dynamicforward" => forwards.push((key, value)),
                    _ => {
                        first.entry(key).or_insert(value);
                    }
                }
            }
        }

        let mut warnings = Vec::new();
        let host_name = first.get("hostname").map(|h| h.replace("%h", name));
        let host = host_name.unwrap_or_else(|| name.to_string());
        let port = match first.get("port") {
            Some(p) => p.parse().unwrap_or_else(|_| {
                warnings.push(tr!("Port 값이 올바르지 않아 22를 씁니다: {{value}}", value = p));
                22
            }),
            None => 22,
        };
        let user = first.get("user").map(|u| u.to_string());
        let identity_file = identity_files
            .first()
            .map(|f| expand_tokens(f, name, &host, port, user.as_deref()));
        let agent_path = |v: &str| {
            let v = v.trim().trim_matches('"');
            // `SSH_AUTH_SOCK`, `$SSH_AUTH_SOCK`: 환경 변수에 적힌 에이전트 = 자동으로 찾는 것과 같다.
            (!v.trim_start_matches('$').eq_ignore_ascii_case("SSH_AUTH_SOCK"))
                .then(|| expand_tokens(v, name, &host, port, user.as_deref()))
        };
        let (mut identity_agent, mut agent_disabled) = (None, false);
        match first.get("identityagent") {
            Some(v) if v.eq_ignore_ascii_case("none") => agent_disabled = true,
            Some(v) => identity_agent = agent_path(v),
            None => {}
        }
        let forward_agent = match first.get("forwardagent").map(|v| v.trim()) {
            None => false,
            Some(v) if ["no", "none"].iter().any(|n| v.eq_ignore_ascii_case(n)) => false,
            Some(v) if v.eq_ignore_ascii_case("yes") => true,
            // 경로를 적으면 그 에이전트를 넘긴다. 쓸 에이전트가 따로 없으면 그것을 쓴다.
            Some(v) => {
                if identity_agent.is_none() && !agent_disabled {
                    identity_agent = agent_path(v);
                }
                true
            }
        };
        let proxy_jump = match first.get("proxyjump") {
            Some(v) if v.eq_ignore_ascii_case("none") => Vec::new(),
            Some(v) => v.split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect(),
            None => Vec::new(),
        };
        if proxy_jump.is_empty()
            && let Some(command) = first.get("proxycommand")
            && !command.eq_ignore_ascii_case("none")
        {
            warnings.push(tr!("ProxyCommand는 지원하지 않아 건너뜁니다: {{command}}", command = command));
        }
        let mut tunnels = Vec::new();
        for (key, value) in forwards {
            match parse_forward(key, value) {
                Some(spec) => tunnels.push(spec),
                None => warnings.push(tr!("가져올 수 없는 포트 포워딩: {{line}}", line = format!("{key} {value}"))),
            }
        }
        HostSettings {
            alias: name.to_string(),
            host,
            port,
            user,
            identity_file,
            identity_agent,
            agent_disabled,
            forward_agent,
            proxy_jump,
            tunnels,
            warnings,
        }
    }
}

/// 한 줄을 (소문자 키워드, 인자)로 나눈다. 빈 줄·주석이면 `None`.
fn split_line(line: &str) -> Option<(String, Vec<String>)> {
    let line = line.trim();
    if line.is_empty() || line.starts_with('#') {
        return None;
    }
    // `Key value`, `Key=value`, `Key = value` 모두 된다.
    let split = line.find(|c: char| c.is_whitespace() || c == '=')?;
    let key = line[..split].to_ascii_lowercase();
    let rest = line[split..].trim_start();
    let rest = rest.strip_prefix('=').unwrap_or(rest).trim_start();
    let args = split_args(rest);
    if args.is_empty() {
        return None;
    }
    Some((key, args))
}

/// 공백으로 나누되 따옴표 안은 한 덩어리로 둔다.
fn split_args(s: &str) -> Vec<String> {
    let mut args = Vec::new();
    let mut current = String::new();
    let mut quoted = false;
    let mut has = false;
    for c in s.chars() {
        match c {
            '"' => {
                quoted = !quoted;
                has = true;
            }
            c if c.is_whitespace() && !quoted => {
                if has {
                    args.push(std::mem::take(&mut current));
                    has = false;
                }
            }
            c => {
                current.push(c);
                has = true;
            }
        }
    }
    if has {
        args.push(current);
    }
    args
}

/// `Host` 패턴 목록에 맞는지. `!`로 시작하는 패턴에 맞으면 다른 패턴에 맞아도 아니다.
fn matches_patterns(patterns: &[String], name: &str) -> bool {
    let mut matched = false;
    for pattern in patterns {
        match pattern.strip_prefix('!') {
            Some(negated) if glob_match(negated, name) => return false,
            Some(_) => {}
            None if glob_match(pattern, name) => matched = true,
            None => {}
        }
    }
    matched
}

/// `*`(0자 이상)와 `?`(한 글자)만 있는 패턴. 호스트 이름은 대소문자를 가리지 않는다.
fn glob_match(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.to_lowercase().chars().collect();
    let t: Vec<char> = text.to_lowercase().chars().collect();
    let (mut pi, mut ti) = (0, 0);
    let mut star: Option<(usize, usize)> = None;
    while ti < t.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == t[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star = Some((pi, ti));
            pi += 1;
        } else if let Some((sp, st)) = star {
            pi = sp + 1;
            ti = st + 1;
            star = Some((sp, st + 1));
        } else {
            return false;
        }
    }
    p[pi..].iter().all(|&c| c == '*')
}

fn expand_tilde(path: &str) -> String {
    match (path.strip_prefix("~/").or_else(|| path.strip_prefix("~\\")), std::env::home_dir()) {
        (Some(rest), Some(home)) => home.join(rest).to_string_lossy().into_owned(),
        _ if path == "~" => std::env::home_dir()
            .map(|h| h.to_string_lossy().into_owned())
            .unwrap_or_else(|| path.to_string()),
        _ => path.to_string(),
    }
}

/// `IdentityFile`에 쓰는 `~`와 `%d %h %n %p %r %u %%`를 푼다.
fn expand_tokens(path: &str, alias: &str, host: &str, port: u16, user: Option<&str>) -> String {
    let home = std::env::home_dir().map(|h| h.to_string_lossy().into_owned()).unwrap_or_default();
    let local_user = local_username();
    let mut out = String::new();
    let mut chars = expand_tilde(path).chars().collect::<Vec<_>>().into_iter().peekable();
    while let Some(c) = chars.next() {
        if c != '%' {
            out.push(c);
            continue;
        }
        match chars.next() {
            Some('d') => out.push_str(&home),
            Some('h') => out.push_str(host),
            Some('n') => out.push_str(alias),
            Some('p') => out.push_str(&port.to_string()),
            Some('r') => out.push_str(user.unwrap_or(&local_user)),
            Some('u') => out.push_str(&local_user),
            Some('%') => out.push('%'),
            Some(other) => {
                out.push('%');
                out.push(other);
            }
            None => out.push('%'),
        }
    }
    out
}

/// 이 PC의 사용자 이름. `User`가 없을 때 OpenSSH처럼 이 이름으로 접속한다.
pub fn local_username() -> String {
    std::env::var("USERNAME")
        .or_else(|_| std::env::var("USER"))
        .unwrap_or_default()
}

/// `LocalForward [bind:]port host:hostport` 등을 터널로 바꾼다. 유닉스 소켓은 지원하지 않는다.
fn parse_forward(key: &str, value: &str) -> Option<TunnelSpec> {
    let args = split_args(value);
    let (bind_host, bind_port) = split_host_port(args.first()?, true)?;
    let spec = match key {
        "dynamicforward" => TunnelSpec {
            kind: TunnelKind::Dynamic,
            bind_host,
            bind_port,
            dest_host: String::new(),
            dest_port: 0,
        },
        _ => {
            let (dest_host, dest_port) = split_host_port(args.get(1)?, false)?;
            TunnelSpec {
                kind: if key == "localforward" { TunnelKind::Local } else { TunnelKind::Remote },
                bind_host,
                bind_port,
                dest_host,
                dest_port,
            }
        }
    };
    spec.normalized().ok()
}

/// `port`, `host:port`, `[v6]:port`, `host/port`. `port_only_ok`이면 포트만 있어도 된다 (받을 곳).
pub(crate) fn split_host_port(s: &str, port_only_ok: bool) -> Option<(String, u16)> {
    if let Some(rest) = s.strip_prefix('[') {
        let (host, port) = rest.split_once("]:")?;
        return Some((host.to_string(), port.parse().ok()?));
    }
    if let Ok(port) = s.parse::<u16>() {
        return port_only_ok.then(|| (String::new(), port));
    }
    let (host, port) = s.rsplit_once(':').or_else(|| s.rsplit_once('/'))?;
    let host = if host == "*" { "0.0.0.0" } else { host };
    Some((host.to_string(), port.parse().ok()?))
}

/// `ProxyJump`의 한 항목 `[user@]host[:port]`.
#[derive(Debug, PartialEq)]
pub struct JumpSpec {
    pub user: Option<String>,
    pub host: String,
    pub port: Option<u16>,
}

pub fn parse_jump(s: &str) -> Option<JumpSpec> {
    let s = s.strip_prefix("ssh://").unwrap_or(s);
    let (user, rest) = match s.rsplit_once('@') {
        Some((u, r)) => (Some(u.to_string()), r),
        None => (None, s),
    };
    let (host, port) = if let Some(inner) = rest.strip_prefix('[') {
        let (host, after) = inner.split_once(']')?;
        let port = match after.strip_prefix(':') {
            Some(p) => Some(p.parse().ok()?),
            None => None,
        };
        (host.to_string(), port)
    } else {
        match rest.rsplit_once(':') {
            Some((h, p)) if !h.contains(':') => (h.to_string(), Some(p.parse().ok()?)),
            _ => (rest.to_string(), None),
        }
    };
    if host.is_empty() {
        return None;
    }
    Some(JumpSpec { user, host, port })
}

#[cfg(test)]
mod tests;
