//! SQLite에 저장하는 앱 데이터.
//!
//! 비밀번호·패스프레이즈 같은 비밀 정보는 저장하지 않는다 (암호화 저장은 v0.2).

mod sessions;

use std::path::Path;
use std::sync::Mutex;

use anyhow::Context;
use rusqlite::Connection;

pub use sessions::SavedSession;

/// 스키마 버전별 마이그레이션. 순서대로 한 번씩만 실행된다 (`PRAGMA user_version`).
const MIGRATIONS: &[&str] = &[
    // 1: 세션
    "CREATE TABLE sessions (
        id                TEXT PRIMARY KEY,
        name              TEXT NOT NULL,
        group_name        TEXT,
        host              TEXT NOT NULL,
        port              INTEGER NOT NULL,
        username          TEXT NOT NULL,
        auth_type         TEXT NOT NULL,
        key_path          TEXT,
        jump_id           TEXT REFERENCES sessions(id) ON DELETE SET NULL,
        created_at        INTEGER NOT NULL,
        last_connected_at INTEGER
    );",
];

pub struct Store {
    conn: Mutex<Connection>,
}

impl Store {
    pub fn open(path: &Path) -> anyhow::Result<Self> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let conn = Connection::open(path)
            .with_context(|| format!("데이터베이스를 열 수 없습니다: {}", path.display()))?;
        Self::init(conn)
    }

    #[cfg(test)]
    pub fn open_in_memory() -> anyhow::Result<Self> {
        Self::init(Connection::open_in_memory()?)
    }

    fn init(mut conn: Connection) -> anyhow::Result<Self> {
        conn.pragma_update(None, "foreign_keys", true)?;
        let version: u32 = conn.pragma_query_value(None, "user_version", |r| r.get(0))?;
        let version = version as usize;
        if version > MIGRATIONS.len() {
            anyhow::bail!("더 새로운 버전의 앱에서 만든 데이터베이스입니다 (스키마 {version})");
        }
        let tx = conn.transaction()?;
        for sql in &MIGRATIONS[version..] {
            tx.execute_batch(sql)?;
        }
        tx.pragma_update(None, "user_version", MIGRATIONS.len() as u32)?;
        tx.commit()?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }
}
