//! 등록된 SSH 키 목록과 서버별 배포 기록.
//!
//! 키 파일 자체는 디스크에 있고, 여기에는 이름·경로·공개키만 저장한다.

use std::time::{SystemTime, UNIX_EPOCH};

use anyhow::{Context, bail};
use rusqlite::{OptionalExtension, Row, params};
use serde::Serialize;

use super::Store;

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyRecord {
    pub id: String,
    pub name: String,
    /// 개인키 파일 경로.
    pub path: String,
    /// OpenSSH 공개키 한 줄. 암호가 걸린 PEM·PPK도 등록할 때 한 번 읽어 두면 이후에는 묻지 않는다.
    pub public_key: String,
    /// 앱이 만든(또는 변환해 저장한) 키 파일인지. 이런 키는 삭제할 때 파일도 지울 수 있다.
    pub managed: bool,
    pub created_at: i64,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyDeployment {
    pub session_id: String,
    pub deployed_at: i64,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

const COLUMNS: &str = "id, name, path, public_key, managed, created_at";

fn from_row(row: &Row) -> rusqlite::Result<KeyRecord> {
    Ok(KeyRecord {
        id: row.get(0)?,
        name: row.get(1)?,
        path: row.get(2)?,
        public_key: row.get(3)?,
        managed: row.get(4)?,
        created_at: row.get(5)?,
    })
}

impl Store {
    /// 이름 순으로 정렬된 키와 각 키의 배포 기록.
    pub fn list_keys(&self) -> anyhow::Result<Vec<(KeyRecord, Vec<KeyDeployment>)>> {
        let conn = self.conn.lock().unwrap();
        let keys: Vec<KeyRecord> = conn
            .prepare(&format!(
                "SELECT {COLUMNS} FROM keys ORDER BY name COLLATE NOCASE, created_at"
            ))?
            .query_map([], from_row)?
            .collect::<Result<_, _>>()?;
        let mut stmt = conn.prepare(
            "SELECT session_id, deployed_at FROM key_deployments WHERE key_id = ?1 ORDER BY deployed_at",
        )?;
        keys.into_iter()
            .map(|key| {
                let deployments = stmt
                    .query_map([&key.id], |r| {
                        Ok(KeyDeployment {
                            session_id: r.get(0)?,
                            deployed_at: r.get(1)?,
                        })
                    })?
                    .collect::<Result<_, _>>()?;
                Ok((key, deployments))
            })
            .collect()
    }

    pub fn get_key(&self, id: &str) -> anyhow::Result<KeyRecord> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            &format!("SELECT {COLUMNS} FROM keys WHERE id = ?1"),
            [id],
            from_row,
        )
        .optional()?
        .context(tr!("키가 존재하지 않습니다"))
    }

    /// 같은 경로가 이미 등록되어 있으면 그 키의 ID.
    pub fn key_id_by_path(&self, path: &str) -> anyhow::Result<Option<String>> {
        let conn = self.conn.lock().unwrap();
        Ok(conn
            .query_row("SELECT id FROM keys WHERE path = ?1", [path], |r| r.get(0))
            .optional()?)
    }

    pub fn add_key(
        &self,
        name: &str,
        path: &str,
        public_key: &str,
        managed: bool,
    ) -> anyhow::Result<KeyRecord> {
        let name = name.trim();
        if name.is_empty() {
            bail!(tr!("키 이름을 입력하세요"));
        }
        if self.key_id_by_path(path)?.is_some() {
            bail!(tr!("이미 등록된 키 파일입니다: {{path}}", path = path));
        }
        let record = KeyRecord {
            id: uuid::Uuid::new_v4().to_string(),
            name: name.to_string(),
            path: path.to_string(),
            public_key: public_key.to_string(),
            managed,
            created_at: now_ms(),
        };
        let conn = self.conn.lock().unwrap();
        conn.execute(
            &format!("INSERT INTO keys ({COLUMNS}) VALUES (?1, ?2, ?3, ?4, ?5, ?6)"),
            params![
                record.id,
                record.name,
                record.path,
                record.public_key,
                record.managed,
                record.created_at
            ],
        )?;
        Ok(record)
    }

    pub fn rename_key(&self, id: &str, name: &str) -> anyhow::Result<()> {
        let name = name.trim();
        if name.is_empty() {
            bail!(tr!("키 이름을 입력하세요"));
        }
        let conn = self.conn.lock().unwrap();
        let n = conn.execute("UPDATE keys SET name = ?1 WHERE id = ?2", params![name, id])?;
        (n == 1).then_some(()).context(tr!("키가 존재하지 않습니다"))
    }

    /// 목록에서 지운다. 배포 기록도 함께 지워진다. 파일은 건드리지 않는다.
    pub fn remove_key(&self, id: &str) -> anyhow::Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM keys WHERE id = ?1", [id])?;
        Ok(())
    }

    /// 키를 세션의 서버에 배포했다고 기록한다 (다시 배포하면 시각만 바뀐다).
    pub fn record_deployment(&self, key_id: &str, session_id: &str) -> anyhow::Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO key_deployments (key_id, session_id, deployed_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(key_id, session_id) DO UPDATE SET deployed_at = excluded.deployed_at",
            params![key_id, session_id, now_ms()],
        )?;
        Ok(())
    }
}

impl Store {
    /// 서버에서 키를 지웠을 때 배포 기록도 지운다.
    pub fn remove_deployment(&self, key_id: &str, session_id: &str) -> anyhow::Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "DELETE FROM key_deployments WHERE key_id = ?1 AND session_id = ?2",
            params![key_id, session_id],
        )?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::SavedSession;
    use crate::storage::sessions::AuthType;

    fn session(store: &Store) -> SavedSession {
        store
            .save_session(SavedSession {
                id: String::new(),
                name: "web".into(),
                group: None,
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
            })
            .unwrap()
    }

    #[test]
    fn add_list_rename_remove() {
        let store = Store::open_in_memory().unwrap();
        let b = store
            .add_key("b", "C:\\k\\b", "ssh-ed25519 AAAA b", true)
            .unwrap();
        let a = store
            .add_key(" a ", "C:\\k\\a", "ssh-ed25519 AAAA a", false)
            .unwrap();
        assert_eq!(a.name, "a");
        assert!(store.add_key("dup", "C:\\k\\a", "x", false).is_err());
        assert!(store.add_key("  ", "C:\\k\\c", "x", false).is_err());

        let names: Vec<_> = store
            .list_keys()
            .unwrap()
            .into_iter()
            .map(|(k, _)| k.name)
            .collect();
        assert_eq!(names, ["a", "b"]);

        store.rename_key(&b.id, "z").unwrap();
        assert_eq!(store.get_key(&b.id).unwrap().name, "z");
        assert_eq!(
            store.key_id_by_path("C:\\k\\b").unwrap(),
            Some(b.id.clone())
        );

        store.remove_key(&b.id).unwrap();
        assert!(store.get_key(&b.id).is_err());
    }

    #[test]
    fn deployments_follow_key_and_session_lifetimes() {
        let store = Store::open_in_memory().unwrap();
        let key = store
            .add_key("k", "C:\\k\\k", "ssh-ed25519 AAAA", true)
            .unwrap();
        let s = session(&store);
        store.record_deployment(&key.id, &s.id).unwrap();
        store.record_deployment(&key.id, &s.id).unwrap();
        let (_, deployments) = store.list_keys().unwrap().remove(0);
        assert_eq!(deployments.len(), 1);
        assert_eq!(deployments[0].session_id, s.id);

        store.remove_deployment(&key.id, &s.id).unwrap();
        assert!(store.list_keys().unwrap()[0].1.is_empty());
        store.record_deployment(&key.id, &s.id).unwrap();

        // 세션을 지우면 배포 기록도 사라진다.
        store.delete_session(&s.id).unwrap();
        assert!(store.list_keys().unwrap()[0].1.is_empty());
        assert!(store.record_deployment(&key.id, "missing").is_err());
    }
}
