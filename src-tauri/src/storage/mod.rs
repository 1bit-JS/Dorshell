//! SQLite에 저장하는 앱 데이터.
//!
//! 비밀번호·패스프레이즈는 사용자가 원할 때만 마스터 비밀번호로 암호화해 저장한다 ([`vault`]).

mod commands;
mod credentials;
mod groups;
mod keys;
mod os_protect;
mod sessions;
mod vault;

use std::path::Path;
use std::sync::Mutex;

use anyhow::Context;
use rusqlite::Connection;
use zeroize::Zeroizing;

pub use commands::{CommandStat, ExcludeRules};
pub use credentials::Credential;
pub use keys::{KeyDeployment, KeyRecord};
pub use sessions::{AuthType, SavedSession};
pub use vault::VaultStatus;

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
    // 2: 비밀 정보 저장소
    "CREATE TABLE vault (
        id               INTEGER PRIMARY KEY CHECK (id = 1),
        kdf_salt         BLOB NOT NULL,
        kdf_m_cost       INTEGER NOT NULL,
        kdf_t_cost       INTEGER NOT NULL,
        kdf_p_cost       INTEGER NOT NULL,
        check_nonce      BLOB NOT NULL,
        check_ciphertext BLOB NOT NULL
    );
    CREATE TABLE session_secrets (
        session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
        nonce      BLOB NOT NULL,
        ciphertext BLOB NOT NULL
    );",
    // 3: 자동 잠금 해제
    "ALTER TABLE vault ADD COLUMN os_wrapped_key BLOB;",
    // 4: SSH 키 목록과 배포 기록
    "CREATE TABLE keys (
        id         TEXT PRIMARY KEY,
        name       TEXT NOT NULL,
        path       TEXT NOT NULL UNIQUE,
        public_key TEXT NOT NULL,
        managed    INTEGER NOT NULL,
        created_at INTEGER NOT NULL
    );
    CREATE TABLE key_deployments (
        key_id      TEXT NOT NULL REFERENCES keys(id) ON DELETE CASCADE,
        session_id  TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        deployed_at INTEGER NOT NULL,
        PRIMARY KEY (key_id, session_id)
    );",
    // 5: 자주 쓰는 명령어. 셸 연동이 성공(종료 코드 0)한 명령만 알려 온다.
    "CREATE TABLE commands (
        command      TEXT PRIMARY KEY,
        count        INTEGER NOT NULL,
        last_used_at INTEGER NOT NULL,
        pinned       INTEGER NOT NULL DEFAULT 0,
        last_host    TEXT
    );",
    // 6: 자주 쓰는 명령어 제외 규칙 (.gitignore처럼 한 줄에 하나). 예전에 코드에 박혀 있던 흔한 명령을 기본값으로 둔다.
    "CREATE TABLE command_rules (
        id   INTEGER PRIMARY KEY CHECK (id = 1),
        text TEXT NOT NULL
    );
    INSERT INTO command_rules (id, text) VALUES (1,
'ls
ll
la
l
pwd
clear
exit
logout
history
cd
cd ..
cd -
');",
    // 7: 6의 첫 판이 넣던 설명 주석을 뺀다 (좁은 사이드바에서 줄이 접혀 읽기 어려웠다. 설명은 편집기 아래에 있다).
    "UPDATE command_rules SET text = replace(text,
'# 자주 쓰는 명령어에 모으지 않을 명령. 한 줄에 하나씩 적는다.
# *는 아무 글자(없어도 됨), ?는 한 글자. !로 시작하면 위 규칙의 예외.
# 예) cd *   → cd로 시작하는 모든 이동
', '');",
    // 8: 계정 (사용자 이름 + 비밀번호 또는 키). 여러 세션이 같은 계정을 쓰면 비밀번호를 한 곳에서 바꾼다.
    "CREATE TABLE credentials (
        id         TEXT PRIMARY KEY,
        name       TEXT NOT NULL,
        username   TEXT NOT NULL,
        auth_type  TEXT NOT NULL,
        key_path   TEXT,
        created_at INTEGER NOT NULL
    );
    CREATE TABLE credential_secrets (
        credential_id TEXT PRIMARY KEY REFERENCES credentials(id) ON DELETE CASCADE,
        nonce         BLOB NOT NULL,
        ciphertext    BLOB NOT NULL
    );
    ALTER TABLE sessions ADD COLUMN credential_id TEXT REFERENCES credentials(id) ON DELETE SET NULL;",
    // 9: 접속할 때 여는 포트 포워딩 ([`crate::ssh::TunnelSpec`]의 JSON 배열).
    "ALTER TABLE sessions ADD COLUMN tunnels TEXT NOT NULL DEFAULT '[]';",
    // 10: SSH 에이전트 (인증에 쓸 키, 쓸 에이전트, 에이전트 포워딩).
    "ALTER TABLE sessions ADD COLUMN agent_key TEXT;
    ALTER TABLE sessions ADD COLUMN agent_path TEXT;
    ALTER TABLE sessions ADD COLUMN forward_agent INTEGER NOT NULL DEFAULT 0;",
    // 11: 세션 목록 맨 위에 모아 보는 즐겨찾기.
    "ALTER TABLE sessions ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0;",
    // 12: 접속하면 셸 출력을 파일로 기록한다 (세션 로그).
    "ALTER TABLE sessions ADD COLUMN log_always INTEGER NOT NULL DEFAULT 0;",
    // 13: 세션 폴더. 빈 폴더도 남도록 따로 둔다. 세션에 쓰인 폴더를 옮겨 온다.
    "CREATE TABLE session_groups (name TEXT PRIMARY KEY);
    INSERT OR IGNORE INTO session_groups (name) SELECT group_name FROM sessions WHERE group_name IS NOT NULL;",
];

pub struct Store {
    conn: Mutex<Connection>,
    /// 잠금을 푼 동안의 저장소 키.
    vault_key: Mutex<Option<Zeroizing<[u8; 32]>>>,
}

impl Store {
    pub fn open(path: &Path) -> anyhow::Result<Self> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let conn = Connection::open(path)
            .with_context(|| tr!("데이터베이스를 열 수 없습니다: {{path}}", path = path.display()))?;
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
            anyhow::bail!(tr!("더 새로운 버전의 앱에서 만든 데이터베이스입니다 (스키마 {{version}})", version = version));
        }
        let tx = conn.transaction()?;
        for sql in &MIGRATIONS[version..] {
            tx.execute_batch(sql)?;
        }
        tx.pragma_update(None, "user_version", MIGRATIONS.len() as u32)?;
        tx.commit()?;
        Ok(Self {
            conn: Mutex::new(conn),
            vault_key: Mutex::new(None),
        })
    }
}
