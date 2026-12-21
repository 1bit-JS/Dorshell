//! 설정 파일의 호스트를 세션으로 만든다. `ProxyJump`는 점프 서버 세션으로 이어 준다.
//! PuTTY 세션 가져오기도 같은 흐름을 쓴다 ([`HostSource`]).

use std::collections::{HashMap, HashSet};
use std::path::Path;

use anyhow::bail;
use serde::Serialize;

use super::{Config, HostSettings, local_username, parse_jump};
use crate::storage::{AuthType, SavedSession, Store};

/// `IdentityFile`이 공개키(`.pub`)를 가리키거나 개인키 없이 공개키만 있으면, 에이전트에서 고를 그 키의 지문.
fn agent_key_of(path: &str) -> Option<String> {
    let public = if path.to_ascii_lowercase().ends_with(".pub") {
        path.to_string()
    } else if !Path::new(path).is_file() {
        format!("{path}.pub")
    } else {
        return None;
    };
    let text = std::fs::read_to_string(public).ok()?;
    let key = russh::keys::PublicKey::from_openssh(text.trim()).ok()?;
    Some(key.fingerprint(russh::keys::HashAlg::Sha256).to_string())
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportReport {
    /// 새로 만든 세션 이름. 점프 서버로 쓰려고 만든 세션도 들어간다.
    pub created: Vec<String>,
    /// 같은 이름의 세션이 이미 있어서 건너뛴 호스트.
    pub skipped: Vec<String>,
    /// 가져오면서 생긴 문제 (가져오지 못한 호스트, 바꿔서 가져온 설정).
    pub warnings: Vec<String>,
}

/// 가져올 호스트를 이름으로 찾아 주는 곳: OpenSSH 설정 파일, PuTTY 세션 목록.
pub trait HostSource {
    /// 이 이름의 호스트가 있다 (점프 서버로 이름만 적었을 때 그 호스트를 쓴다).
    fn has_alias(&self, name: &str) -> bool;
    /// 이름의 설정. 없는 이름이면 그 이름을 주소로 쓰는 기본값.
    fn settings(&self, name: &str) -> HostSettings;
}

impl HostSource for Config {
    fn has_alias(&self, name: &str) -> bool {
        Config::has_alias(self, name)
    }
    fn settings(&self, name: &str) -> HostSettings {
        Config::settings(self, name)
    }
}

/// 가져오기 화면에서 다시 고른 키 파일로 호스트의 키를 바꿔 읽는다 (이름 → 키 경로).
/// 원래 키 파일을 옮겼거나 지웠을 때 쓴다.
pub struct WithKeys<'a> {
    pub source: &'a dyn HostSource,
    pub keys: &'a HashMap<String, String>,
}

impl HostSource for WithKeys<'_> {
    fn has_alias(&self, name: &str) -> bool {
        self.source.has_alias(name)
    }
    fn settings(&self, name: &str) -> HostSettings {
        let mut settings = self.source.settings(name);
        if let Some(key) = self.keys.get(name).filter(|k| !k.trim().is_empty()) {
            settings.identity_file = Some(key.trim().to_string());
        }
        settings
    }
}

/// `aliases`(설정 파일의 `Host` 이름)를 세션으로 저장한다. 같은 이름의 세션이 있으면 건너뛴다.
pub fn import(
    store: &Store,
    config: &dyn HostSource,
    aliases: &[String],
    group: Option<String>,
) -> anyhow::Result<ImportReport> {
    let mut importer = Importer {
        store,
        config,
        group: group.map(|g| g.trim().to_string()).filter(|g| !g.is_empty()),
        sessions: store.list_sessions()?,
        created: HashSet::new(),
        resolving: Vec::new(),
        report: ImportReport::default(),
    };
    for alias in aliases {
        if importer.created.contains(alias) {
            continue;
        }
        if importer.by_name(alias).is_some() {
            importer.report.skipped.push(alias.clone());
            continue;
        }
        if let Err(e) = importer.ensure_alias(alias) {
            importer.report.warnings.push(format!("{alias}: {e:#}"));
        }
    }
    Ok(importer.report)
}

struct Importer<'a> {
    store: &'a Store,
    config: &'a dyn HostSource,
    group: Option<String>,
    /// 저장된 세션. 만들 때마다 늘어난다.
    sessions: Vec<SavedSession>,
    /// 이번에 만든 세션 이름.
    created: HashSet<String>,
    /// 지금 따라가고 있는 호스트 (ProxyJump 고리를 찾는다).
    resolving: Vec<String>,
    report: ImportReport,
}

impl Importer<'_> {
    fn by_name(&self, name: &str) -> Option<&SavedSession> {
        self.sessions.iter().find(|s| s.name == name)
    }

    /// 설정 파일의 호스트를 세션으로 만든다 (이미 있으면 그 세션). 세션 ID를 돌려준다.
    fn ensure_alias(&mut self, alias: &str) -> anyhow::Result<String> {
        if let Some(s) = self.by_name(alias) {
            return Ok(s.id.clone());
        }
        let settings = self.config.settings(alias);
        let jump_id = self.follow(alias, |me| me.jump_chain(&settings.proxy_jump))?;
        self.create(alias.to_string(), &settings, None, None, jump_id)
    }

    /// `ProxyJump` 목록을 점프 서버 세션으로 만들고, 대상 서버가 쓸 마지막 점프 서버를 돌려준다.
    /// `a,b`면 b의 점프 서버는 a다 (`ssh -J a,b`와 같다).
    fn jump_chain(&mut self, hops: &[String]) -> anyhow::Result<Option<String>> {
        let mut previous: Option<String> = None;
        for (i, hop) in hops.iter().enumerate() {
            let forced = (i > 0).then(|| previous.clone());
            previous = Some(self.ensure_hop(hop, forced)?);
        }
        Ok(previous)
    }

    /// `ProxyJump` 항목 하나를 세션으로 만든다. `forced`가 있으면 그 점프 서버를 거친다.
    fn ensure_hop(&mut self, hop: &str, forced: Option<Option<String>>) -> anyhow::Result<String> {
        let Some(spec) = parse_jump(hop) else {
            bail!(tr!("ProxyJump 항목을 읽을 수 없습니다: {{hop}}", hop = hop));
        };
        // 이름만 적었고 설정 파일에 있는 호스트면 그 호스트의 세션을 쓴다.
        let is_alias = spec.user.is_none() && spec.port.is_none() && self.config.has_alias(&spec.host);
        let existing = if is_alias {
            self.by_name(&spec.host).cloned()
        } else {
            let settings = self.config.settings(&spec.host);
            let user = spec.user.clone().or(settings.user.clone()).unwrap_or_else(local_username);
            let port = spec.port.unwrap_or(settings.port);
            self.sessions
                .iter()
                .find(|s| s.host == settings.host && s.port == port && s.username == user)
                .cloned()
        };
        if let Some(existing) = existing {
            if let Some(jump) = forced
                && existing.jump_id != jump
            {
                // 이번에 점프 서버 없이 만든 세션이면 이 경로의 점프 서버를 붙인다
                // (`Host mid`에는 ProxyJump가 없고 `ProxyJump bastion,mid`로만 거치는 경우).
                if existing.jump_id.is_none() && self.created.contains(&existing.name) {
                    let saved = self.store.save_session(SavedSession {
                        jump_id: jump,
                        ..existing.clone()
                    })?;
                    let id = saved.id.clone();
                    if let Some(slot) = self.sessions.iter_mut().find(|s| s.id == id) {
                        *slot = saved;
                    }
                    return Ok(id);
                }
                self.report.warnings.push(tr!(
                    "\"{{name}}\" 세션은 이미 있어서 점프 서버 설정을 바꾸지 않았습니다. 접속 경로가 설정 파일과 다를 수 있습니다.",
                    name = existing.name
                ));
            }
            return Ok(existing.id);
        }

        let settings = self.config.settings(&spec.host);
        let jump_id = match forced {
            Some(jump) => jump,
            None => self.follow(&spec.host, |me| me.jump_chain(&settings.proxy_jump))?,
        };
        let name = if is_alias {
            spec.host.clone()
        } else {
            let user = spec.user.clone().or(settings.user.clone()).unwrap_or_else(local_username);
            let port = spec.port.unwrap_or(settings.port);
            if port == 22 {
                format!("{user}@{}", settings.host)
            } else {
                format!("{user}@{}:{port}", settings.host)
            }
        };
        self.create(name, &settings, spec.user, spec.port, jump_id)
    }

    /// 고리를 막으면서 `name`의 점프 서버를 따라간다.
    fn follow<T>(&mut self, name: &str, f: impl FnOnce(&mut Self) -> anyhow::Result<T>) -> anyhow::Result<T> {
        if self.resolving.iter().any(|n| n == name) {
            bail!(tr!("ProxyJump를 따라가면 {{name}}(으)로 다시 돌아옵니다", name = name));
        }
        if self.resolving.len() > crate::ssh::MAX_JUMPS {
            bail!(tr!("점프 서버는 {{max}}개까지 거칠 수 있습니다", max = crate::ssh::MAX_JUMPS));
        }
        self.resolving.push(name.to_string());
        let result = f(self);
        self.resolving.pop();
        result
    }

    fn create(
        &mut self,
        name: String,
        settings: &HostSettings,
        user: Option<String>,
        port: Option<u16>,
        jump_id: Option<String>,
    ) -> anyhow::Result<String> {
        let username = user.or(settings.user.clone()).unwrap_or_else(local_username);
        let agent_key = settings
            .identity_file
            .as_deref()
            .filter(|_| !settings.agent_disabled)
            .and_then(agent_key_of);
        let (auth_type, key_path) = match &settings.identity_file {
            // 공개키만 있으면 개인키는 에이전트에 있다 (Bitwarden·1Password가 권하는 설정).
            Some(_) if agent_key.is_some() => (AuthType::Agent, None),
            // 에이전트를 쓰지 않는데 공개키를 가리키면, 옆에 있는 개인키를 쓴다.
            Some(path) if path.to_ascii_lowercase().ends_with(".pub") && Path::new(&path[..path.len() - 4]).is_file() => {
                (AuthType::Key, Some(path[..path.len() - 4].to_string()))
            }
            Some(path) if Path::new(path).is_file() && !path.to_ascii_lowercase().ends_with(".pub") => {
                (AuthType::Key, Some(path.clone()))
            }
            _ if settings.identity_agent.is_some() => (AuthType::Agent, None),
            Some(path) => {
                self.report.warnings.push(tr!(
                    "{{name}}: 키 파일이 없어 비밀번호 인증으로 만들었습니다 ({{path}})",
                    name = name,
                    path = path
                ));
                (AuthType::Password, None)
            }
            None => (AuthType::Password, None),
        };
        for warning in &settings.warnings {
            self.report.warnings.push(format!("{name}: {warning}"));
        }
        let saved = self.store.save_session(SavedSession {
            id: String::new(),
            name: name.clone(),
            group: self.group.clone(),
            host: settings.host.clone(),
            port: port.unwrap_or(settings.port),
            username,
            auth_type,
            key_path,
            jump_id,
            last_connected_at: None,
            has_secret: false,
            credential_id: None,
            tunnels: settings.tunnels.clone(),
            agent_key: if auth_type == AuthType::Agent { agent_key } else { None },
            agent_path: settings.identity_agent.clone(),
            forward_agent: settings.forward_agent,
            favorite: false,
            log_always: false,
        })?;
        let id = saved.id.clone();
        self.sessions.push(saved);
        self.created.insert(name.clone());
        self.report.created.push(name);
        Ok(id)
    }
}
