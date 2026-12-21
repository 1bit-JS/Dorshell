//! 세션 폴더(그룹). 세션이 하나도 없는 빈 폴더도 남도록 세션과 따로 저장한다.

use anyhow::bail;
use rusqlite::{Transaction, params};

use super::Store;

/// 앞뒤 공백을 지운 폴더 이름. 비어 있으면 오류.
fn folder_name(name: &str) -> anyhow::Result<String> {
    let name = name.trim();
    if name.is_empty() {
        bail!(tr!("폴더 이름을 입력하세요"));
    }
    Ok(name.to_string())
}

/// 폴더가 없으면 만든다.
pub(super) fn ensure_group(tx: &Transaction, name: &str) -> rusqlite::Result<()> {
    tx.execute("INSERT OR IGNORE INTO session_groups (name) VALUES (?1)", [name])?;
    Ok(())
}

impl Store {
    /// 이름 순으로 정렬된 전체 폴더 (빈 폴더 포함).
    pub fn list_groups(&self) -> anyhow::Result<Vec<String>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare("SELECT name FROM session_groups ORDER BY name COLLATE NOCASE, name")?;
        let rows = stmt.query_map([], |r| r.get(0))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// 빈 폴더를 만든다. 만든 이름(앞뒤 공백을 지운 것)을 돌려준다.
    pub fn create_group(&self, name: &str) -> anyhow::Result<String> {
        let name = folder_name(name)?;
        let conn = self.conn.lock().unwrap();
        let added = conn.execute("INSERT OR IGNORE INTO session_groups (name) VALUES (?1)", [&name])?;
        if added == 0 {
            bail!(tr!("같은 이름의 폴더가 이미 있습니다"));
        }
        Ok(name)
    }

    /// 폴더 이름을 바꾼다. 이미 있는 폴더 이름이면 두 폴더를 합친다. 바뀐 이름을 돌려준다.
    pub fn rename_group(&self, old: &str, new: &str) -> anyhow::Result<String> {
        let new = folder_name(new)?;
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        if new != old {
            ensure_group(&tx, &new)?;
            tx.execute("UPDATE sessions SET group_name = ?1 WHERE group_name = ?2", params![new, old])?;
            tx.execute("DELETE FROM session_groups WHERE name = ?1", [old])?;
        }
        tx.commit()?;
        Ok(new)
    }

    /// 폴더를 지운다. 안에 있던 세션은 지우지 않고 폴더 밖으로 꺼낸다.
    pub fn delete_group(&self, name: &str) -> anyhow::Result<()> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        tx.execute("UPDATE sessions SET group_name = NULL WHERE group_name = ?1", [name])?;
        tx.execute("DELETE FROM session_groups WHERE name = ?1", [name])?;
        tx.commit()?;
        Ok(())
    }

    /// 세션들을 폴더로 옮긴다. `None`이나 빈 이름이면 폴더 밖으로 꺼낸다. 없는 폴더면 만든다.
    pub fn move_sessions(&self, ids: &[String], group: Option<&str>) -> anyhow::Result<()> {
        let group = group.map(str::trim).filter(|g| !g.is_empty());
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        if let Some(group) = group {
            ensure_group(&tx, group)?;
        }
        for id in ids {
            tx.execute("UPDATE sessions SET group_name = ?1 WHERE id = ?2", params![group, id])?;
        }
        tx.commit()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::super::{SavedSession, Store};
    use crate::storage::AuthType;

    fn session(name: &str, group: Option<&str>) -> SavedSession {
        SavedSession {
            id: String::new(),
            name: name.into(),
            group: group.map(Into::into),
            host: "example.test".into(),
            port: 22,
            username: "user".into(),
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

    fn groups_of(store: &Store) -> Vec<(String, Option<String>)> {
        store.list_sessions().unwrap().into_iter().map(|s| (s.name, s.group)).collect()
    }

    #[test]
    fn empty_folders_are_kept() {
        let store = Store::open_in_memory().unwrap();
        assert_eq!(store.create_group("  web  ").unwrap(), "web");
        assert!(store.create_group("web").is_err());
        assert!(store.create_group("   ").is_err());
        store.create_group("Db").unwrap();
        assert_eq!(store.list_groups().unwrap(), ["Db", "web"]);
    }

    #[test]
    fn saving_a_session_adds_its_folder_and_deleting_it_keeps_the_folder() {
        let store = Store::open_in_memory().unwrap();
        let saved = store.save_session(session("a", Some("prod"))).unwrap();
        assert_eq!(store.list_groups().unwrap(), ["prod"]);
        store.delete_session(&saved.id).unwrap();
        assert_eq!(store.list_groups().unwrap(), ["prod"]);
    }

    #[test]
    fn renaming_moves_the_sessions_and_merges_into_an_existing_folder() {
        let store = Store::open_in_memory().unwrap();
        store.save_session(session("a", Some("old"))).unwrap();
        store.save_session(session("b", Some("other"))).unwrap();
        assert_eq!(store.rename_group("old", " new ").unwrap(), "new");
        assert_eq!(store.list_groups().unwrap(), ["new", "other"]);
        assert!(store.rename_group("new", "").is_err());

        store.rename_group("new", "other").unwrap();
        assert_eq!(store.list_groups().unwrap(), ["other"]);
        assert_eq!(
            groups_of(&store),
            [("a".into(), Some("other".into())), ("b".into(), Some("other".into()))]
        );
    }

    #[test]
    fn deleting_a_folder_keeps_its_sessions() {
        let store = Store::open_in_memory().unwrap();
        store.save_session(session("a", Some("gone"))).unwrap();
        store.delete_group("gone").unwrap();
        assert!(store.list_groups().unwrap().is_empty());
        assert_eq!(groups_of(&store), [("a".into(), None)]);
    }

    #[test]
    fn moving_sessions_creates_the_folder_or_takes_them_out() {
        let store = Store::open_in_memory().unwrap();
        let a = store.save_session(session("a", None)).unwrap();
        let b = store.save_session(session("b", Some("x"))).unwrap();
        store.move_sessions(&[a.id.clone(), b.id.clone()], Some(" y ")).unwrap();
        assert_eq!(groups_of(&store), [("a".into(), Some("y".into())), ("b".into(), Some("y".into()))]);
        // 비운 폴더도 남는다.
        assert_eq!(store.list_groups().unwrap(), ["x", "y"]);
        store.move_sessions(&[b.id], None).unwrap();
        assert_eq!(groups_of(&store), [("b".into(), None), ("a".into(), Some("y".into()))]);
    }

    /// 폴더 표가 없던 저장소(스키마 12)를 열면, 세션에 쓰인 폴더가 표에 들어간다.
    #[test]
    fn existing_folders_are_carried_over() {
        let dir = std::env::temp_dir().join(format!("ssh-project-db-{}", uuid::Uuid::new_v4()));
        let path = dir.join("sessions.db");
        {
            let store = Store::open(&path).unwrap();
            store.save_session(session("a", Some("kept"))).unwrap();
            store.save_session(session("b", None)).unwrap();
        }
        {
            let conn = rusqlite::Connection::open(&path).unwrap();
            conn.execute_batch("DROP TABLE session_groups; PRAGMA user_version = 12;").unwrap();
        }
        assert_eq!(Store::open(&path).unwrap().list_groups().unwrap(), ["kept"]);
        let _ = std::fs::remove_dir_all(dir);
    }
}
