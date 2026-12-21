//! 저장된 접속 세션.

use std::time::{SystemTime, UNIX_EPOCH};

use anyhow::{Context, bail};
use rusqlite::{OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};

use super::Store;
use crate::ssh::{MAX_JUMPS, TunnelSpec};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AuthType {
    Password,
    Key,
    /// SSH 에이전트 (Bitwarden, 1Password, OpenSSH Agent, Pageant 등). 저장할 비밀 정보가 없다.
    Agent,
}

impl AuthType {
    pub(super) fn as_str(self) -> &'static str {
        match self {
            AuthType::Password => "password",
            AuthType::Key => "key",
            AuthType::Agent => "agent",
        }
    }

    pub(super) fn parse(s: &str) -> Self {
        match s {
            "key" => AuthType::Key,
            "agent" => AuthType::Agent,
            _ => AuthType::Password,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedSession {
    /// 새 세션을 저장할 때는 비워서 보낸다.
    #[serde(default)]
    pub id: String,
    pub name: String,
    pub group: Option<String>,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub auth_type: AuthType,
    pub key_path: Option<String>,
    /// 점프 서버로 쓸 다른 세션의 ID.
    pub jump_id: Option<String>,
    /// 유닉스 시간(ms). 저장할 때 보낸 값은 무시한다.
    #[serde(default)]
    pub last_connected_at: Option<i64>,
    /// 암호화된 비밀번호·패스프레이즈가 저장되어 있는지. 저장할 때 보낸 값은 무시한다.
    /// 계정을 쓰는 세션이면 계정에 저장되어 있는지.
    #[serde(default)]
    pub has_secret: bool,
    /// 쓰는 계정 ([`super::Credential`]). 있으면 사용자 이름·인증 방식·키·비밀번호는 계정의 것을 쓴다
    /// (목록에도 계정의 값으로 나온다).
    #[serde(default)]
    pub credential_id: Option<String>,
    /// 접속할 때 여는 포트 포워딩.
    #[serde(default)]
    pub tunnels: Vec<TunnelSpec>,
    /// 에이전트 인증에서 쓸 키의 지문 (`SHA256:...`). 비우면 에이전트의 키를 차례로 시도한다.
    #[serde(default)]
    pub agent_key: Option<String>,
    /// 쓸 에이전트: `pageant` 또는 파이프 경로. 비우면 자동으로 찾는다. 에이전트 포워딩에도 쓴다.
    #[serde(default)]
    pub agent_path: Option<String>,
    /// 셸에서 이 PC의 에이전트를 쓰게 한다 (`ssh -A`).
    #[serde(default)]
    pub forward_agent: bool,
    /// 즐겨찾기 (세션 목록 맨 위에 모아 보여 준다). [`Store::set_session_favorite`]로 바꾸고, 저장할 때 보낸 값은 무시한다.
    #[serde(default)]
    pub favorite: bool,
    /// 접속하면 바로 셸 출력을 파일로 기록한다.
    #[serde(default)]
    pub log_always: bool,
}

/// 계정을 쓰는 세션은 사용자 이름·인증 방식·키를 계정에서 가져온다.
const COLUMNS: &str = "s.id, s.name, s.group_name, s.host, s.port,
     COALESCE(c.username, s.username), COALESCE(c.auth_type, s.auth_type),
     CASE WHEN c.id IS NULL THEN s.key_path ELSE c.key_path END,
     s.jump_id, s.last_connected_at,
     CASE WHEN c.id IS NULL
          THEN EXISTS(SELECT 1 FROM session_secrets WHERE session_id = s.id)
          ELSE EXISTS(SELECT 1 FROM credential_secrets WHERE credential_id = c.id) END,
     s.credential_id, s.tunnels, s.agent_key, s.agent_path, s.forward_agent, s.favorite, s.log_always";

const FROM: &str = "sessions s LEFT JOIN credentials c ON c.id = s.credential_id";

fn from_row(row: &Row) -> rusqlite::Result<SavedSession> {
    Ok(SavedSession {
        id: row.get(0)?,
        name: row.get(1)?,
        group: row.get(2)?,
        host: row.get(3)?,
        port: row.get(4)?,
        username: row.get(5)?,
        auth_type: AuthType::parse(&row.get::<_, String>(6)?),
        key_path: row.get(7)?,
        jump_id: row.get(8)?,
        last_connected_at: row.get(9)?,
        has_secret: row.get(10)?,
        credential_id: row.get(11)?,
        // 읽을 수 없는 값이면 터널 없이 접속한다 (세션 목록 전체가 막히지 않도록).
        tunnels: serde_json::from_str(&row.get::<_, String>(12)?).unwrap_or_default(),
        agent_key: row.get(13)?,
        agent_path: row.get(14)?,
        forward_agent: row.get(15)?,
        favorite: row.get(16)?,
        log_always: row.get(17)?,
    })
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

/// 앞뒤 공백을 지우고, 빈 문자열은 `None`으로 바꾼다.
fn non_empty(s: Option<String>) -> Option<String> {
    s.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

impl Store {
    /// 그룹, 이름 순으로 정렬된 전체 세션.
    pub fn list_sessions(&self) -> anyhow::Result<Vec<SavedSession>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(&format!(
            "SELECT {COLUMNS} FROM {FROM}
             ORDER BY s.group_name IS NOT NULL, s.group_name COLLATE NOCASE, s.name COLLATE NOCASE"
        ))?;
        let rows = stmt.query_map([], from_row)?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    #[cfg(test)]
    pub fn get_session(&self, id: &str) -> anyhow::Result<Option<SavedSession>> {
        use rusqlite::OptionalExtension;
        let conn = self.conn.lock().unwrap();
        let session = conn
            .query_row(
                &format!("SELECT {COLUMNS} FROM {FROM} WHERE s.id = ?1"),
                [id],
                from_row,
            )
            .optional()?;
        Ok(session)
    }

    /// 새 세션이면 ID를 붙여 추가하고, 있으면 고친다. 저장된 결과를 반환한다.
    pub fn save_session(&self, mut s: SavedSession) -> anyhow::Result<SavedSession> {
        s.credential_id = non_empty(s.credential_id);
        // 계정을 쓰면 사용자 이름·인증 방식·키는 계정의 값으로 맞춰 둔다.
        // 나중에 계정을 지우거나 연결을 끊어도 그 값으로 계속 접속할 수 있다.
        if let Some(id) = &s.credential_id {
            let (username, auth_type, key_path) = self
                .credential_auth(id)?
                .context(tr!("고른 계정이 없습니다. 계정 목록을 새로 고친 뒤 다시 고르세요."))?;
            s.username = username;
            s.auth_type = auth_type;
            s.key_path = key_path;
        }
        s.name = s.name.trim().to_string();
        s.host = s.host.trim().to_string();
        s.username = s.username.trim().to_string();
        s.group = non_empty(s.group);
        s.key_path = non_empty(s.key_path);
        s.jump_id = non_empty(s.jump_id);
        s.agent_key = non_empty(s.agent_key);
        s.agent_path = non_empty(s.agent_path);
        if s.host.is_empty() || s.username.is_empty() {
            bail!(tr!("호스트와 사용자 이름을 입력하세요"));
        }
        if s.name.is_empty() {
            s.name = format!("{}@{}", s.username, s.host);
        }
        if s.port == 0 {
            bail!(tr!("포트가 올바르지 않습니다"));
        }
        match s.auth_type {
            AuthType::Key if s.key_path.is_none() => bail!(tr!("개인키 파일을 선택하세요")),
            AuthType::Password => s.key_path = None,
            AuthType::Key => {}
            AuthType::Agent => s.key_path = None,
        }
        if s.auth_type != AuthType::Agent {
            s.agent_key = None;
        }
        if s.id.is_empty() {
            s.id = uuid::Uuid::new_v4().to_string();
        }
        s.tunnels = s
            .tunnels
            .into_iter()
            .map(TunnelSpec::normalized)
            .collect::<anyhow::Result<_>>()?;
        let tunnels = serde_json::to_string(&s.tunnels)?;
        if s.jump_id.as_deref() == Some(s.id.as_str()) {
            bail!(tr!("자기 자신을 점프 서버로 지정할 수 없습니다"));
        }

        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        if let Some(jump_id) = &s.jump_id {
            let exists: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM sessions WHERE id = ?1)",
                [jump_id],
                |r| r.get(0),
            )?;
            if !exists {
                bail!(tr!("점프 서버로 지정한 세션이 없습니다"));
            }
            // 점프 서버의 점프 서버를 따라가며 고리와 단계 수를 확인한다.
            let mut seen = std::collections::HashSet::from([s.id.clone()]);
            let mut next = Some(jump_id.clone());
            let mut hops = 0;
            while let Some(id) = next {
                if !seen.insert(id.clone()) {
                    bail!(tr!("점프 서버를 따라가면 이 세션으로 다시 돌아옵니다. 다른 점프 서버를 고르세요."));
                }
                hops += 1;
                if hops > MAX_JUMPS {
                    bail!(tr!("점프 서버는 {{max}}개까지 거칠 수 있습니다", max = MAX_JUMPS));
                }
                next = tx
                    .query_row("SELECT jump_id FROM sessions WHERE id = ?1", [&id], |r| {
                        r.get::<_, Option<String>>(0)
                    })
                    .optional()?
                    .flatten();
            }
        }
        // 인증 방식이나 키가 바뀌면 저장된 비밀번호·패스프레이즈는 더 이상 맞지 않는다.
        // 계정을 쓰거나 계정을 바꾸면 세션에 따로 저장해 둔 값도 쓰지 않으므로 지운다.
        tx.execute(
            "DELETE FROM session_secrets WHERE session_id = ?1 AND EXISTS(
                SELECT 1 FROM sessions WHERE id = ?1
                AND (auth_type <> ?2 OR key_path IS NOT ?3 OR ?4 IS NOT NULL OR credential_id IS NOT NULL))",
            params![s.id, s.auth_type.as_str(), s.key_path, s.credential_id],
        )?;
        tx.execute(
            "INSERT INTO sessions (id, name, group_name, host, port, username, auth_type, key_path, jump_id, created_at, credential_id, tunnels,
                                   agent_key, agent_path, forward_agent, log_always)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)
             ON CONFLICT(id) DO UPDATE SET
                name = excluded.name, group_name = excluded.group_name, host = excluded.host,
                port = excluded.port, username = excluded.username, auth_type = excluded.auth_type,
                key_path = excluded.key_path, jump_id = excluded.jump_id, credential_id = excluded.credential_id,
                tunnels = excluded.tunnels, agent_key = excluded.agent_key, agent_path = excluded.agent_path,
                forward_agent = excluded.forward_agent, log_always = excluded.log_always",
            params![
                s.id,
                s.name,
                s.group,
                s.host,
                s.port,
                s.username,
                s.auth_type.as_str(),
                s.key_path,
                s.jump_id,
                now_ms(),
                s.credential_id,
                tunnels,
                s.agent_key,
                s.agent_path,
                s.forward_agent,
                s.log_always,
            ],
        )?;
        if let Some(group) = &s.group {
            super::groups::ensure_group(&tx, group)?;
        }
        let saved = tx.query_row(
            &format!("SELECT {COLUMNS} FROM {FROM} WHERE s.id = ?1"),
            [&s.id],
            from_row,
        )?;
        tx.commit()?;
        Ok(saved)
    }

    /// 세션을 지운다. 이 세션을 점프 서버로 쓰던 세션은 점프 설정이 해제된다.
    pub fn delete_session(&self, id: &str) -> anyhow::Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM sessions WHERE id = ?1", [id])?;
        Ok(())
    }

    pub fn set_session_favorite(&self, id: &str, favorite: bool) -> anyhow::Result<()> {
        let conn = self.conn.lock().unwrap();
        let n = conn.execute("UPDATE sessions SET favorite = ?1 WHERE id = ?2", params![favorite, id])?;
        (n == 1).then_some(()).context(tr!("세션이 존재하지 않습니다"))
    }

    /// 접속에 성공한 시각을 기록한다 (최근 접속 목록).
    pub fn touch_session(&self, id: &str) -> anyhow::Result<()> {
        let conn = self.conn.lock().unwrap();
        let n = conn.execute(
            "UPDATE sessions SET last_connected_at = ?1 WHERE id = ?2",
            params![now_ms(), id],
        )?;
        (n == 1).then_some(()).context(tr!("세션이 존재하지 않습니다"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn session(name: &str, group: Option<&str>) -> SavedSession {
        SavedSession {
            id: String::new(),
            name: name.into(),
            group: group.map(Into::into),
            host: "example.com".into(),
            port: 22,
            username: "ec2-user".into(),
            auth_type: AuthType::Password,
            key_path: None,
            jump_id: None,
            last_connected_at: None,
            has_secret: false,
            credential_id: None,
            tunnels: Vec::new(),
            agent_key: None,
            agent_path: None,
            forward_agent: false,
            favorite: false,
            log_always: false,
        }
    }

    #[test]
    fn save_assigns_id_and_updates_in_place() {
        let store = Store::open_in_memory().unwrap();
        let mut saved = store.save_session(session("web", None)).unwrap();
        assert!(!saved.id.is_empty());

        saved.host = "  10.0.0.5 ".into();
        let updated = store.save_session(saved.clone()).unwrap();
        assert_eq!(updated.id, saved.id);
        assert_eq!(updated.host, "10.0.0.5");
        assert_eq!(store.list_sessions().unwrap(), vec![updated]);
    }

    #[test]
    fn list_is_sorted_by_group_then_name_with_ungrouped_first() {
        let store = Store::open_in_memory().unwrap();
        for (name, group) in [
            ("b", Some("prod")),
            ("a", Some("prod")),
            ("z", None),
            ("c", Some("dev")),
        ] {
            store.save_session(session(name, group)).unwrap();
        }
        let names: Vec<_> = store
            .list_sessions()
            .unwrap()
            .into_iter()
            .map(|s| s.name)
            .collect();
        assert_eq!(names, ["z", "c", "a", "b"]);
    }

    #[test]
    fn blank_name_defaults_to_user_at_host_and_blank_group_is_none() {
        let store = Store::open_in_memory().unwrap();
        let saved = store.save_session(session(" ", Some("  "))).unwrap();
        assert_eq!(saved.name, "ec2-user@example.com");
        assert_eq!(saved.group, None);
    }

    #[test]
    fn key_auth_requires_key_path() {
        let store = Store::open_in_memory().unwrap();
        let mut s = session("k", None);
        s.auth_type = AuthType::Key;
        assert!(store.save_session(s.clone()).is_err());
        s.key_path = Some("C:\\keys\\a.pem".into());
        assert!(store.save_session(s).is_ok());
    }

    #[test]
    fn deleting_jump_session_clears_reference() {
        let store = Store::open_in_memory().unwrap();
        let bastion = store.save_session(session("bastion", None)).unwrap();
        let mut inner = session("inner", None);
        inner.jump_id = Some(bastion.id.clone());
        let inner = store.save_session(inner).unwrap();

        store.delete_session(&bastion.id).unwrap();
        assert_eq!(store.get_session(&inner.id).unwrap().unwrap().jump_id, None);
    }

    #[test]
    fn rejects_unknown_or_self_jump() {
        let store = Store::open_in_memory().unwrap();
        let mut s = session("x", None);
        s.jump_id = Some("missing".into());
        assert!(store.save_session(s).is_err());

        let saved = store.save_session(session("y", None)).unwrap();
        let mut looped = saved.clone();
        looped.jump_id = Some(saved.id.clone());
        assert!(store.save_session(looped).is_err());
    }

    #[test]
    fn jump_chains_are_saved_but_loops_are_refused() {
        let store = Store::open_in_memory().unwrap();
        let first = store.save_session(session("first", None)).unwrap();
        let mut second = session("second", None);
        second.jump_id = Some(first.id.clone());
        let second = store.save_session(second).unwrap();
        let mut inner = session("inner", None);
        inner.jump_id = Some(second.id.clone());
        let inner = store.save_session(inner).unwrap();

        // first → inner로 바꾸면 inner → second → first → inner로 돌아온다.
        let mut looped = first.clone();
        looped.jump_id = Some(inner.id.clone());
        let err = store.save_session(looped).unwrap_err().to_string();
        assert!(err.contains("다시 돌아옵니다"), "{err}");
        assert_eq!(store.get_session(&first.id).unwrap().unwrap().jump_id, None);
    }

    #[test]
    fn jump_chain_length_is_limited() {
        let store = Store::open_in_memory().unwrap();
        let mut previous: Option<String> = None;
        for i in 0..MAX_JUMPS {
            let mut s = session(&format!("hop{i}"), None);
            s.jump_id = previous.clone();
            previous = Some(store.save_session(s).unwrap().id);
        }
        let mut last = session("last", None);
        last.jump_id = previous.clone();
        assert!(store.save_session(last).is_ok());
        let mut too_far = session("too-far", None);
        too_far.jump_id = Some(store.list_sessions().unwrap().iter().find(|s| s.name == "last").unwrap().id.clone());
        let err = store.save_session(too_far).unwrap_err().to_string();
        assert!(err.contains("까지 거칠 수 있습니다"), "{err}");
    }

    #[test]
    fn tunnels_are_saved_and_checked() {
        use crate::ssh::TunnelKind;
        let store = Store::open_in_memory().unwrap();
        let mut s = session("t", None);
        s.tunnels = vec![TunnelSpec {
            kind: TunnelKind::Local,
            bind_host: " ".into(),
            bind_port: 5432,
            dest_host: " db.internal ".into(),
            dest_port: 5432,
        }];
        let saved = store.save_session(s.clone()).unwrap();
        assert_eq!(saved.tunnels[0].dest_host, "db.internal");
        assert_eq!(saved.tunnels[0].bind_host, "");
        assert_eq!(store.list_sessions().unwrap()[0].tunnels, saved.tunnels);

        s.tunnels[0].dest_port = 0;
        assert!(store.save_session(s).is_err());
    }

    #[test]
    fn touch_sets_last_connected() {
        let store = Store::open_in_memory().unwrap();
        let saved = store.save_session(session("t", None)).unwrap();
        store.touch_session(&saved.id).unwrap();
        assert!(
            store
                .get_session(&saved.id)
                .unwrap()
                .unwrap()
                .last_connected_at
                .is_some()
        );
        assert!(store.touch_session("missing").is_err());
    }

    #[test]
    fn reopening_keeps_schema_version() {
        let dir = std::env::temp_dir().join(format!("ssh-project-db-{}", uuid::Uuid::new_v4()));
        let path = dir.join("sessions.db");
        let id = Store::open(&path)
            .unwrap()
            .save_session(session("p", None))
            .unwrap()
            .id;
        let reopened = Store::open(&path).unwrap();
        assert!(reopened.get_session(&id).unwrap().is_some());
    }

    #[test]
    fn favorite_is_set_separately_and_kept_when_saving() {
        let store = Store::open_in_memory().unwrap();
        let saved = store.save_session(session("f", None)).unwrap();
        assert!(!saved.favorite);
        store.set_session_favorite(&saved.id, true).unwrap();
        // 세션 편집에서 저장해도 즐겨찾기는 그대로다 (보낸 값은 무시한다).
        let edited = store
            .save_session(SavedSession { name: "renamed".into(), favorite: false, ..saved.clone() })
            .unwrap();
        assert!(edited.favorite);
        // 새로 만드는 세션(복제 등)은 즐겨찾기가 아니다.
        let copy = store
            .save_session(SavedSession { id: String::new(), favorite: true, ..saved.clone() })
            .unwrap();
        assert!(!copy.favorite);
        store.set_session_favorite(&saved.id, false).unwrap();
        assert!(!store.get_session(&saved.id).unwrap().unwrap().favorite);
        assert!(store.set_session_favorite("missing", true).is_err());
    }

    /// 즐겨찾기 칸이 없던 저장소(스키마 10)를 열면 칸이 생기고, 있던 세션은 즐겨찾기가 아니다.
    #[test]
    fn favorite_column_is_added_to_older_databases() {
        let dir = std::env::temp_dir().join(format!("ssh-project-db-{}", uuid::Uuid::new_v4()));
        let path = dir.join("sessions.db");
        let id = Store::open(&path)
            .unwrap()
            .save_session(session("old", None))
            .unwrap()
            .id;
        {
            let conn = rusqlite::Connection::open(&path).unwrap();
            conn.execute_batch(
                "DROP TABLE session_groups; ALTER TABLE sessions DROP COLUMN log_always; ALTER TABLE sessions DROP COLUMN favorite; PRAGMA user_version = 10;",
            )
                .unwrap();
        }
        let reopened = Store::open(&path).unwrap();
        let old = reopened.get_session(&id).unwrap().unwrap();
        assert!(!old.favorite);
        reopened.set_session_favorite(&id, true).unwrap();
        drop(reopened);
        assert!(Store::open(&path).unwrap().get_session(&id).unwrap().unwrap().favorite);
    }

    /// 기록 칸이 없던 저장소(스키마 11)를 열면 칸이 생기고, 있던 세션은 기록하지 않는다. 저장하면 값이 남는다.
    #[test]
    fn log_always_column_is_added_and_saved() {
        let dir = std::env::temp_dir().join(format!("ssh-project-db-{}", uuid::Uuid::new_v4()));
        let path = dir.join("sessions.db");
        let id = Store::open(&path)
            .unwrap()
            .save_session(session("old", None))
            .unwrap()
            .id;
        {
            let conn = rusqlite::Connection::open(&path).unwrap();
            conn.execute_batch("DROP TABLE session_groups; ALTER TABLE sessions DROP COLUMN log_always; PRAGMA user_version = 11;")
                .unwrap();
        }
        let reopened = Store::open(&path).unwrap();
        let old = reopened.get_session(&id).unwrap().unwrap();
        assert!(!old.log_always);
        let logged = reopened
            .save_session(SavedSession { log_always: true, ..old })
            .unwrap();
        assert!(logged.log_always);
        drop(reopened);
        assert!(Store::open(&path).unwrap().get_session(&id).unwrap().unwrap().log_always);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn agent_settings_are_saved_and_cleared_with_the_auth_type() {
        let store = Store::open_in_memory().unwrap();
        let agent = SavedSession {
            auth_type: AuthType::Agent,
            key_path: Some("C:\\leftover".into()),
            agent_key: Some("SHA256:abc".into()),
            agent_path: Some("pageant".into()),
            forward_agent: true,
            ..session("agent", None)
        };
        let saved = store.save_session(agent).unwrap();
        assert_eq!(saved.auth_type, AuthType::Agent);
        assert_eq!(saved.key_path, None);
        assert_eq!(saved.agent_key.as_deref(), Some("SHA256:abc"));
        assert_eq!(saved.agent_path.as_deref(), Some("pageant"));
        assert!(saved.forward_agent);

        // 비밀번호로 바꾸면 쓸 키는 지우고, 포워딩에 쓰는 에이전트는 남긴다.
        let changed = store
            .save_session(SavedSession { auth_type: AuthType::Password, ..saved })
            .unwrap();
        assert_eq!(changed.agent_key, None);
        assert_eq!(changed.agent_path.as_deref(), Some("pageant"));
        assert!(changed.forward_agent);
    }

    #[test]
    fn agent_sessions_cannot_become_accounts() {
        let store = Store::open_in_memory().unwrap();
        let saved = store
            .save_session(SavedSession { auth_type: AuthType::Agent, ..session("agent", None) })
            .unwrap();
        assert!(store.create_credential_for_session(&saved.id, "").is_err());
    }
}
