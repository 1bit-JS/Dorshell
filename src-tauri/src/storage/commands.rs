//! 자주 쓰는 명령어 기록.
//!
//! 셸 연동이 "이 명령이 성공했다"고 알려 줄 때마다 횟수를 더한다. 실패한 명령(오타 등)은 오지 않는다.
//! 고정한 명령은 횟수와 상관없이 위에 두고, 기록이 너무 많아지면 오래되고 덜 쓴 것부터 지운다.

use std::time::{SystemTime, UNIX_EPOCH};

use anyhow::bail;
use rusqlite::params;
use serde::Serialize;

use super::Store;

/// 고정하지 않은 기록은 이만큼만 남긴다.
const MAX_UNPINNED: i64 = 500;
/// 너무 긴 명령(붙여 넣은 스크립트 등)은 기록하지 않는다.
const MAX_LEN: usize = 2000;

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandStat {
    pub command: String,
    pub count: i64,
    pub last_used_at: i64,
    pub pinned: bool,
    /// 마지막으로 실행한 서버 (사용자@호스트).
    pub last_host: Option<String>,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

/// 기록할 만한 명령인지. 너무 흔한 이동·확인 명령, 비밀번호가 들어 있어 보이는 명령은 뺀다.
pub fn worth_recording(command: &str) -> bool {
    let command = command.trim();
    if command.is_empty() || command.len() > MAX_LEN {
        return false;
    }
    const TRIVIAL: [&str; 12] = [
        "ls", "ll", "la", "l", "pwd", "clear", "exit", "logout", "history", "cd", "cd ..", "cd -",
    ];
    if TRIVIAL.contains(&command) {
        return false;
    }
    let lower = command.to_lowercase();
    let secret = [
        "password=",
        "passwd=",
        "token=",
        "secret=",
        "api_key=",
        "apikey=",
        "-p'",
        "-p\"",
    ];
    !secret.iter().any(|s| lower.contains(s))
}

impl Store {
    pub fn list_commands(&self) -> anyhow::Result<Vec<CommandStat>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT command, count, last_used_at, pinned, last_host FROM commands
             ORDER BY pinned DESC, count DESC, last_used_at DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(CommandStat {
                command: r.get(0)?,
                count: r.get(1)?,
                last_used_at: r.get(2)?,
                pinned: r.get::<_, i64>(3)? != 0,
                last_host: r.get(4)?,
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// 성공한 명령을 한 번 더한다. 기록할 만하지 않으면 무시하고 `false`.
    pub fn record_command(&self, command: &str, host: Option<&str>) -> anyhow::Result<bool> {
        let command = command.trim();
        if !worth_recording(command) {
            return Ok(false);
        }
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO commands (command, count, last_used_at, pinned, last_host) VALUES (?1, 1, ?2, 0, ?3)
             ON CONFLICT(command) DO UPDATE SET count = count + 1, last_used_at = ?2,
                 last_host = COALESCE(?3, last_host)",
            params![command, now_ms(), host],
        )?;
        conn.execute(
            "DELETE FROM commands WHERE pinned = 0 AND command NOT IN (
                SELECT command FROM commands WHERE pinned = 0
                ORDER BY count DESC, last_used_at DESC LIMIT ?1
             )",
            [MAX_UNPINNED],
        )?;
        Ok(true)
    }

    /// 직접 추가한 명령은 고정해 둔다.
    pub fn add_command(&self, command: &str) -> anyhow::Result<()> {
        let command = command.trim();
        if command.is_empty() {
            bail!("명령을 입력하세요");
        }
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO commands (command, count, last_used_at, pinned) VALUES (?1, 0, ?2, 1)
             ON CONFLICT(command) DO UPDATE SET pinned = 1",
            params![command, now_ms()],
        )?;
        Ok(())
    }

    pub fn pin_command(&self, command: &str, pinned: bool) -> anyhow::Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE commands SET pinned = ?2 WHERE command = ?1",
            params![command, pinned as i64],
        )?;
        Ok(())
    }

    pub fn delete_command(&self, command: &str) -> anyhow::Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM commands WHERE command = ?1", [command])?;
        Ok(())
    }

    /// 고정하지 않은 기록을 모두 지운다.
    pub fn clear_commands(&self) -> anyhow::Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM commands WHERE pinned = 0", [])?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn records_counts_pins_and_skips_trivial_or_secret() {
        let store = Store::open_in_memory().unwrap();
        assert!(store.record_command("docker ps", Some("u@a")).unwrap());
        assert!(store.record_command("  docker ps ", Some("u@b")).unwrap());
        assert!(
            store
                .record_command("tail -f /var/log/syslog", None)
                .unwrap()
        );
        assert!(!store.record_command("ls", None).unwrap());
        assert!(
            !store
                .record_command("mysql -uroot -p'hunter2'", None)
                .unwrap()
        );
        assert!(!store.record_command("curl -H token=abc", None).unwrap());

        let list = store.list_commands().unwrap();
        assert_eq!(list.len(), 2);
        assert_eq!((list[0].command.as_str(), list[0].count), ("docker ps", 2));
        assert_eq!(list[0].last_host.as_deref(), Some("u@b"));

        // 고정하면 횟수가 적어도 위에 온다. 직접 추가한 명령은 고정된다.
        store.pin_command("tail -f /var/log/syslog", true).unwrap();
        store.add_command("systemctl restart nginx").unwrap();
        let list = store.list_commands().unwrap();
        assert!(
            list[0].pinned && list[1].pinned && !list[2].pinned,
            "{list:?}"
        );

        store.clear_commands().unwrap();
        assert_eq!(store.list_commands().unwrap().len(), 2);
        store.delete_command("systemctl restart nginx").unwrap();
        assert_eq!(store.list_commands().unwrap().len(), 1);
    }
}
