//! 계정: 사용자 이름과 인증 수단(비밀번호 또는 키)을 묶어 이름 붙인 것.
//!
//! 여러 세션이 같은 계정을 쓰면 비밀번호를 한 곳에서 바꾼다. 같은 사용자 이름으로 계정을 여러 개 둘 수 있다
//! (예: root / 운영 서버용, root / 개발 서버용). 비밀번호는 세션 것과 같이 저장소에 암호화해 둔다 ([`super::vault`]).

use std::time::{SystemTime, UNIX_EPOCH};

use anyhow::{Context, bail};
use rusqlite::{OptionalExtension, Row, Transaction, params};
use serde::{Deserialize, Serialize};

use super::Store;
use super::sessions::AuthType;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Credential {
    /// 새 계정을 저장할 때는 비워서 보낸다.
    #[serde(default)]
    pub id: String,
    /// 구분용 이름 (예: 운영 서버용). 비워 두면 사용자 이름.
    pub name: String,
    pub username: String,
    pub auth_type: AuthType,
    pub key_path: Option<String>,
    /// 비밀번호·패스프레이즈가 저장되어 있는지. 저장할 때 보낸 값은 무시한다.
    #[serde(default)]
    pub has_secret: bool,
    /// 이 계정을 쓰는 세션. 저장할 때 보낸 값은 무시한다 ([`Store::set_credential_sessions`]로 바꾼다).
    #[serde(default)]
    pub session_ids: Vec<String>,
}

const COLUMNS: &str = "id, name, username, auth_type, key_path,
     EXISTS(SELECT 1 FROM credential_secrets WHERE credential_id = credentials.id),
     (SELECT group_concat(id, char(31)) FROM sessions WHERE credential_id = credentials.id)";

fn from_row(row: &Row) -> rusqlite::Result<Credential> {
    let sessions: Option<String> = row.get(6)?;
    Ok(Credential {
        id: row.get(0)?,
        name: row.get(1)?,
        username: row.get(2)?,
        auth_type: AuthType::parse(&row.get::<_, String>(3)?),
        key_path: row.get(4)?,
        has_secret: row.get(5)?,
        session_ids: sessions
            .map(|s| s.split('\u{1f}').map(String::from).collect())
            .unwrap_or_default(),
    })
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

fn get(tx: &Transaction, id: &str) -> anyhow::Result<Credential> {
    tx.query_row(
        &format!("SELECT {COLUMNS} FROM credentials WHERE id = ?1"),
        [id],
        from_row,
    )
    .optional()?
    .context(tr!("계정이 존재하지 않습니다"))
}

/// 계정을 쓰던 세션의 연결을 끊는다. 세션은 계정의 사용자 이름·인증 방식·키를 그대로 갖고,
/// 비밀번호는 접속할 때 묻는다.
fn detach(tx: &Transaction, credential_id: &str, session_ids: Option<&[String]>) -> anyhow::Result<()> {
    let sql = "UPDATE sessions SET credential_id = NULL,
                   username = c.username, auth_type = c.auth_type, key_path = c.key_path
               FROM (SELECT username, auth_type, key_path FROM credentials WHERE id = ?1) AS c
               WHERE sessions.credential_id = ?1";
    match session_ids {
        None => {
            tx.execute(sql, [credential_id])?;
        }
        Some(ids) => {
            for id in ids {
                tx.execute(&format!("{sql} AND sessions.id = ?2"), params![credential_id, id])?;
            }
        }
    }
    Ok(())
}

impl Store {
    /// 사용자 이름, 이름 순으로 정렬된 계정.
    pub fn list_credentials(&self) -> anyhow::Result<Vec<Credential>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(&format!(
            "SELECT {COLUMNS} FROM credentials
             ORDER BY username COLLATE NOCASE, name COLLATE NOCASE, created_at"
        ))?;
        let rows = stmt.query_map([], from_row)?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// 세션을 저장할 때 쓸 계정의 사용자 이름·인증 방식·키. 계정이 없으면 `None`.
    pub(super) fn credential_auth(
        &self,
        id: &str,
    ) -> anyhow::Result<Option<(String, AuthType, Option<String>)>> {
        let conn = self.conn.lock().unwrap();
        let found = conn
            .query_row(
                "SELECT username, auth_type, key_path FROM credentials WHERE id = ?1",
                [id],
                |r| Ok((r.get(0)?, AuthType::parse(&r.get::<_, String>(1)?), r.get(2)?)),
            )
            .optional()?;
        Ok(found)
    }

    /// 새 계정이면 ID를 붙여 추가하고, 있으면 고친다. 인증 방식이나 키가 바뀌면 저장된 비밀번호는 지운다.
    pub fn save_credential(&self, mut c: Credential) -> anyhow::Result<Credential> {
        c.name = c.name.trim().to_string();
        c.username = c.username.trim().to_string();
        c.key_path = c
            .key_path
            .map(|k| k.trim().to_string())
            .filter(|k| !k.is_empty());
        if c.username.is_empty() {
            bail!(tr!("사용자 이름을 입력하세요"));
        }
        if c.name.is_empty() {
            c.name = c.username.clone();
        }
        match c.auth_type {
            AuthType::Key if c.key_path.is_none() => bail!(tr!("개인키 파일을 선택하세요")),
            AuthType::Password => c.key_path = None,
            AuthType::Key => {}
            AuthType::Agent => bail!(tr!("계정에는 비밀번호나 키 파일만 쓸 수 있습니다. SSH 에이전트는 세션에서 고르세요.")),
        }
        if c.id.is_empty() {
            c.id = uuid::Uuid::new_v4().to_string();
        }
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        tx.execute(
            "DELETE FROM credential_secrets WHERE credential_id = ?1 AND EXISTS(
                SELECT 1 FROM credentials WHERE id = ?1 AND (auth_type <> ?2 OR key_path IS NOT ?3))",
            params![c.id, c.auth_type.as_str(), c.key_path],
        )?;
        tx.execute(
            "INSERT INTO credentials (id, name, username, auth_type, key_path, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(id) DO UPDATE SET
                name = excluded.name, username = excluded.username,
                auth_type = excluded.auth_type, key_path = excluded.key_path",
            params![c.id, c.name, c.username, c.auth_type.as_str(), c.key_path, now_ms()],
        )?;
        // 세션에도 값을 맞춰 둔다 (계정을 지우거나 연결을 끊은 뒤에도 같은 값으로 접속하도록).
        tx.execute(
            "UPDATE sessions SET username = ?2, auth_type = ?3, key_path = ?4 WHERE credential_id = ?1",
            params![c.id, c.username, c.auth_type.as_str(), c.key_path],
        )?;
        let saved = get(&tx, &c.id)?;
        tx.commit()?;
        Ok(saved)
    }

    /// 계정을 지운다. 쓰던 세션은 계정의 사용자 이름·인증 방식·키를 그대로 갖고, 비밀번호는 접속할 때 묻는다.
    pub fn delete_credential(&self, id: &str) -> anyhow::Result<()> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        detach(&tx, id, None)?;
        tx.execute("DELETE FROM credentials WHERE id = ?1", [id])?;
        tx.commit()?;
        Ok(())
    }

    /// 이 계정을 쓸 세션을 정한다. 목록에서 빠진 세션은 연결을 끊고, 새로 들어간 세션은
    /// 계정의 값으로 바꾸며 그 세션에 따로 저장해 둔 비밀번호는 지운다.
    pub fn set_credential_sessions(&self, id: &str, session_ids: &[String]) -> anyhow::Result<Credential> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        let current = get(&tx, id)?;
        let removed: Vec<String> = current
            .session_ids
            .iter()
            .filter(|s| !session_ids.contains(s))
            .cloned()
            .collect();
        detach(&tx, id, Some(&removed))?;
        for session_id in session_ids {
            let n = tx.execute(
                "UPDATE sessions SET credential_id = ?1, username = c.username, auth_type = c.auth_type, key_path = c.key_path
                 FROM (SELECT username, auth_type, key_path FROM credentials WHERE id = ?1) AS c
                 WHERE sessions.id = ?2",
                params![id, session_id],
            )?;
            if n != 1 {
                bail!(tr!("세션이 존재하지 않습니다"));
            }
            tx.execute("DELETE FROM session_secrets WHERE session_id = ?1", [session_id])?;
        }
        let saved = get(&tx, id)?;
        tx.commit()?;
        Ok(saved)
    }

    /// 세션의 사용자 이름·인증 방식·키로 계정을 만들고 그 세션이 쓰게 한다. 세션에 있던 비밀번호는 지운다
    /// (옮기는 것은 [`Store::credential_from_session`]이 한다).
    pub(super) fn create_credential_for_session(&self, session_id: &str, name: &str) -> anyhow::Result<String> {
        let id = uuid::Uuid::new_v4().to_string();
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        let agent: bool = tx
            .query_row(
                "SELECT auth_type = 'agent' FROM sessions WHERE id = ?1",
                [session_id],
                |r| r.get(0),
            )
            .optional()?
            .unwrap_or(false);
        if agent {
            bail!(tr!("SSH 에이전트로 접속하는 세션은 계정으로 만들 수 없습니다. 저장할 비밀번호가 없습니다."));
        }
        let n = tx.execute(
            "INSERT INTO credentials (id, name, username, auth_type, key_path, created_at)
             SELECT ?1, CASE WHEN trim(?2) = '' THEN username ELSE trim(?2) END, username, auth_type, key_path, ?3
             FROM sessions WHERE id = ?4 AND credential_id IS NULL",
            params![id, name, now_ms(), session_id],
        )?;
        if n != 1 {
            bail!(tr!("세션이 없거나 이미 계정을 쓰고 있습니다"));
        }
        tx.execute(
            "UPDATE sessions SET credential_id = ?1 WHERE id = ?2",
            params![id, session_id],
        )?;
        tx.execute("DELETE FROM session_secrets WHERE session_id = ?1", [session_id])?;
        tx.commit()?;
        Ok(id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::SavedSession;

    const PW: &str = "correct horse";

    fn session(store: &Store, name: &str) -> SavedSession {
        store
            .save_session(SavedSession {
                id: String::new(),
                name: name.into(),
                group: None,
                host: format!("{name}.example.com"),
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
            })
            .unwrap()
    }

    fn credential(store: &Store, name: &str, username: &str) -> Credential {
        store
            .save_credential(Credential {
                id: String::new(),
                name: name.into(),
                username: username.into(),
                auth_type: AuthType::Password,
                key_path: None,
                has_secret: false,
                session_ids: vec![],
            })
            .unwrap()
    }

    #[test]
    fn sessions_use_the_credential_values_and_secret() {
        let store = Store::open_in_memory().unwrap();
        store.vault_setup(PW, false).unwrap();
        let prod = credential(&store, "운영 서버용", "root");
        store.set_credential_secret(&prod.id, Some("prod-pw")).unwrap();
        let a = session(&store, "a");
        let b = session(&store, "b");
        store.set_session_secret(&a.id, Some("old-a")).unwrap();

        // 연결하면 사용자 이름은 계정 것, 세션에 따로 있던 비밀번호는 지워진다.
        let linked = store.set_credential_sessions(&prod.id, &[a.id.clone(), b.id.clone()]).unwrap();
        assert_eq!(linked.session_ids.len(), 2);
        let a = store.get_session(&a.id).unwrap().unwrap();
        assert_eq!((a.username.as_str(), a.has_secret), ("root", true));
        assert_eq!(store.session_secret(&a.id).unwrap().as_deref(), Some("prod-pw"));
        assert_eq!(store.session_secret(&b.id).unwrap().as_deref(), Some("prod-pw"));

        // 계정에서 바꾸면 두 세션 모두에 반영된다. 세션 쪽에서 저장해도 계정이 바뀐다.
        store.set_credential_secret(&prod.id, Some("new-pw")).unwrap();
        assert_eq!(store.session_secret(&b.id).unwrap().as_deref(), Some("new-pw"));
        store.set_session_secret(&a.id, Some("from-session")).unwrap();
        assert_eq!(store.credential_secret(&prod.id).unwrap().as_deref(), Some("from-session"));
        let count: i64 = store
            .conn
            .lock()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM session_secrets", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 0);

        // 계정 사용자 이름을 바꾸면 세션 목록에도 바로 나온다.
        store.save_credential(Credential { username: "admin".into(), ..prod.clone() }).unwrap();
        assert_eq!(store.get_session(&b.id).unwrap().unwrap().username, "admin");

        // 세션 편집 창이 보낸 값보다 계정의 값이 우선한다.
        let edited = store
            .save_session(SavedSession { username: "typed".into(), name: "b2".into(), ..store.get_session(&b.id).unwrap().unwrap() })
            .unwrap();
        assert_eq!((edited.username.as_str(), edited.has_secret), ("admin", true));

        // 목록에서 빼면 값은 그대로 두고 비밀번호는 묻게 된다.
        store.set_credential_sessions(&prod.id, &[b.id.clone()]).unwrap();
        let a = store.get_session(&a.id).unwrap().unwrap();
        assert_eq!((a.credential_id.as_deref(), a.username.as_str(), a.has_secret), (None, "admin", false));
    }

    #[test]
    fn same_username_can_have_several_credentials_and_delete_keeps_sessions() {
        let store = Store::open_in_memory().unwrap();
        store.vault_setup(PW, false).unwrap();
        let dev = credential(&store, "개발 서버용", "root");
        let prod = credential(&store, "운영 서버용", "root");
        let deploy = credential(&store, "", "deploy");
        assert_eq!(deploy.name, "deploy");
        let names: Vec<_> = store.list_credentials().unwrap().into_iter().map(|c| c.name).collect();
        assert_eq!(names, ["deploy", "개발 서버용", "운영 서버용"]);

        let s = session(&store, "web");
        store.set_credential_sessions(&prod.id, &[s.id.clone()]).unwrap();
        store.set_credential_secret(&prod.id, Some("pw")).unwrap();
        store.delete_credential(&prod.id).unwrap();
        let s = store.get_session(&s.id).unwrap().unwrap();
        assert_eq!((s.credential_id, s.username.as_str(), s.has_secret), (None, "root", false));
        assert_eq!(store.list_credentials().unwrap().len(), 2);
        let _ = dev;
    }

    #[test]
    fn auth_change_drops_secret_and_key_needs_path() {
        let store = Store::open_in_memory().unwrap();
        store.vault_setup(PW, false).unwrap();
        let c = credential(&store, "x", "root");
        store.set_credential_secret(&c.id, Some("pw")).unwrap();
        let renamed = store.save_credential(Credential { name: "y".into(), ..c.clone() }).unwrap();
        assert!(renamed.has_secret);
        assert!(store.save_credential(Credential { auth_type: AuthType::Key, ..c.clone() }).is_err());
        let keyed = store
            .save_credential(Credential { auth_type: AuthType::Key, key_path: Some("C:\\k\\a.pem".into()), ..c })
            .unwrap();
        assert!(!keyed.has_secret);
    }

    #[test]
    fn session_can_be_turned_into_a_credential() {
        let store = Store::open_in_memory().unwrap();
        store.vault_setup(PW, false).unwrap();
        let s = session(&store, "web");
        store.set_session_secret(&s.id, Some("moved")).unwrap();
        let id = store.credential_from_session(&s.id, "웹 서버").unwrap();
        let c = store.list_credentials().unwrap().pop().unwrap();
        assert_eq!((c.id.as_str(), c.name.as_str(), c.username.as_str(), c.has_secret), (id.as_str(), "웹 서버", "ec2-user", true));
        assert_eq!(c.session_ids, [s.id.clone()]);
        assert_eq!(store.session_secret(&s.id).unwrap().as_deref(), Some("moved"));
        assert!(store.credential_from_session(&s.id, "again").is_err());

        // 비밀번호를 바꾸거나 저장소를 비우면 계정 것도 함께 처리된다.
        store.vault_change_password(PW, "new password").unwrap();
        assert_eq!(store.credential_secret(&id).unwrap().as_deref(), Some("moved"));
        assert!(store.reveal_credential_secret(&id, PW).is_err());
        assert_eq!(store.reveal_credential_secret(&id, "new password").unwrap().as_deref(), Some("moved"));
        store.vault_reset().unwrap();
        assert!(!store.list_credentials().unwrap()[0].has_secret);
    }

    #[test]
    fn credential_rows_cannot_be_swapped_with_session_rows() {
        let store = Store::open_in_memory().unwrap();
        store.vault_setup(PW, false).unwrap();
        let s = session(&store, "web");
        let c = credential(&store, "x", "root");
        store.set_session_secret(&s.id, Some("session-pw")).unwrap();
        {
            let conn = store.conn.lock().unwrap();
            conn.execute(
                "INSERT INTO credential_secrets (credential_id, nonce, ciphertext)
                 SELECT ?1, nonce, ciphertext FROM session_secrets WHERE session_id = ?2",
                params![c.id, s.id],
            )
            .unwrap();
        }
        assert!(store.credential_secret(&c.id).is_err());
    }
}
