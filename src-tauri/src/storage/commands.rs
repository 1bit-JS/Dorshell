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

/// 기록할 만한 명령인지. 너무 긴 명령, 비밀번호가 들어 있어 보이는 명령은 뺀다.
/// (흔한 명령은 사용자가 고칠 수 있는 [`ExcludeRules`]로 뺀다.)
pub fn worth_recording(command: &str) -> bool {
    let command = command.trim();
    if command.is_empty() || command.len() > MAX_LEN {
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

/// 자주 쓰는 명령어에 모으지 않을 명령 규칙. `.gitignore`처럼 한 줄에 하나:
/// - `*`는 아무 글자(없어도 됨, 공백 포함), `?`는 한 글자. 명령 전체(앞뒤 공백 제외)와 맞춰 본다.
/// - `!`로 시작하면 예외: 앞 규칙으로 빠진 명령도 다시 모은다. 뒤에 있는 규칙이 이긴다.
/// - 빈 줄과 `#`로 시작하는 줄은 무시한다.
pub struct ExcludeRules {
    rules: Vec<(bool, Vec<char>)>,
}

impl ExcludeRules {
    pub fn parse(text: &str) -> Self {
        let rules = text
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty() && !l.starts_with('#'))
            .filter_map(|l| match l.strip_prefix('!') {
                Some(rest) => {
                    (!rest.trim().is_empty()).then(|| (true, rest.trim().chars().collect()))
                }
                None => Some((false, l.chars().collect())),
            })
            .collect();
        Self { rules }
    }

    pub fn excludes(&self, command: &str) -> bool {
        let command: Vec<char> = command.trim().chars().collect();
        let mut excluded = false;
        for (negated, pattern) in &self.rules {
            if glob_match(pattern, &command) {
                excluded = !negated;
            }
        }
        excluded
    }
}

/// `*`와 `?`만 있는 글로브. 되돌아가기 한 번짜리 방식이라 길어도 빠르다.
fn glob_match(pattern: &[char], text: &[char]) -> bool {
    let (mut p, mut t) = (0, 0);
    let mut star: Option<(usize, usize)> = None;
    while t < text.len() {
        match pattern.get(p) {
            Some('*') => {
                star = Some((p, t));
                p += 1;
            }
            Some(&c) if c == '?' || c == text[t] => {
                p += 1;
                t += 1;
            }
            _ => match star {
                Some((sp, st)) => {
                    p = sp + 1;
                    t = st + 1;
                    star = Some((sp, st + 1));
                }
                None => return false,
            },
        }
    }
    pattern[p..].iter().all(|&c| c == '*')
}

impl Store {
    pub fn command_rules(&self) -> anyhow::Result<String> {
        let conn = self.conn.lock().unwrap();
        Ok(
            conn.query_row("SELECT text FROM command_rules WHERE id = 1", [], |r| {
                r.get(0)
            })?,
        )
    }

    /// 지금 기록 중 이 규칙으로 빠질 것 (고정한 명령은 남으므로 빼고).
    pub fn commands_excluded_by(&self, rules: &str) -> anyhow::Result<Vec<String>> {
        let rules = ExcludeRules::parse(rules);
        Ok(self
            .list_commands()?
            .into_iter()
            .filter(|c| !c.pinned && rules.excludes(&c.command))
            .map(|c| c.command)
            .collect())
    }

    /// 규칙을 저장하고, 지금 기록 중 규칙에 걸리는 것(고정한 명령 제외)을 지운다. 지운 개수.
    pub fn set_command_rules(&self, text: &str) -> anyhow::Result<usize> {
        let removed = self.commands_excluded_by(text)?;
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        tx.execute(
            "INSERT INTO command_rules (id, text) VALUES (1, ?1)
             ON CONFLICT(id) DO UPDATE SET text = ?1",
            [text],
        )?;
        for command in &removed {
            tx.execute(
                "DELETE FROM commands WHERE command = ?1 AND pinned = 0",
                [command],
            )?;
        }
        tx.commit()?;
        Ok(removed.len())
    }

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
        if !worth_recording(command)
            || ExcludeRules::parse(&self.command_rules()?).excludes(command)
        {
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
            bail!(tr!("명령을 입력하세요"));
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
    fn exclude_rules_work_like_gitignore() {
        let rules = ExcludeRules::parse(
            "# 주석\n\ncd\ncd *\nsudo systemctl status ?*\n!cd /var/log/*\n  ls  \n",
        );
        assert!(rules.excludes("cd"));
        assert!(rules.excludes("cd workspace/"));
        assert!(rules.excludes("  cd ../a b  "));
        assert!(!rules.excludes("cdk deploy"));
        assert!(rules.excludes("ls"));
        assert!(!rules.excludes("ls -al"));
        assert!(rules.excludes("sudo systemctl status nginx"));
        assert!(!rules.excludes("sudo systemctl status "));
        // 예외: 뒤의 !규칙이 이긴다.
        assert!(!rules.excludes("cd /var/log/nginx"));
        assert!(!rules.excludes("# 주석"));

        assert!(ExcludeRules::parse("cd*").excludes("cdk deploy"));
        assert!(ExcludeRules::parse("*").excludes("anything at all"));
        assert!(ExcludeRules::parse("*log*").excludes("journalctl -u myapp -f | grep log"));
        assert!(!ExcludeRules::parse("a*b*c").excludes("aXbY"));
        assert!(ExcludeRules::parse("a*b*c").excludes("a b  c"));
    }

    /// 규칙 창의 "쓰는 법" 예 (CommandRulesDialog.tsx의 SYNTAX)가 실제로 그렇게 동작하는지.
    #[test]
    fn help_examples_hold() {
        let cases: [(&str, &[&str], &[&str]); 5] = [
            ("ls", &["ls"], &["ls -al"]),
            ("cd *", &["cd /var/www", "cd .."], &["cdk deploy"]),
            (
                "git * --help",
                &["git log --help", "git commit --help"],
                &["git log"],
            ),
            (
                "kill -9 ????",
                &["kill -9 1234"],
                &["kill -9 12345", "kill -9 12"],
            ),
            ("cd *\n!cd /var/log/*", &["cd /etc"], &["cd /var/log/nginx"]),
        ];
        for (rules, out, kept) in cases {
            let rules_parsed = ExcludeRules::parse(rules);
            for c in out {
                assert!(rules_parsed.excludes(c), "{rules:?} should exclude {c:?}");
            }
            for c in kept {
                assert!(!rules_parsed.excludes(c), "{rules:?} should keep {c:?}");
            }
        }
    }

    #[test]
    fn rules_are_stored_and_purge_matching_unpinned_records() {
        let store = Store::open_in_memory().unwrap();
        // 기본 규칙: 흔한 명령은 처음부터 빠진다.
        assert!(store.command_rules().unwrap().contains("\ncd ..\n"));
        assert!(!store.record_command("pwd", None).unwrap());
        assert!(store.record_command("cd workspace/", None).unwrap());
        assert!(store.record_command("cd /etc", None).unwrap());
        assert!(store.record_command("docker ps", None).unwrap());
        store.add_command("cd /srv/app").unwrap();

        let rules = format!("{}cd *\n", store.command_rules().unwrap());
        let mut preview = store.commands_excluded_by(&rules).unwrap();
        preview.sort();
        assert_eq!(preview, ["cd /etc", "cd workspace/"]);
        assert_eq!(store.set_command_rules(&rules).unwrap(), 2);
        assert_eq!(store.command_rules().unwrap(), rules);
        // 고정(직접 추가)한 것은 남는다. 새로 실행해도 모이지 않는다.
        let left: Vec<String> = store
            .list_commands()
            .unwrap()
            .into_iter()
            .map(|c| c.command)
            .collect();
        assert_eq!(left, ["cd /srv/app", "docker ps"]);
        assert!(!store.record_command("cd /tmp", None).unwrap());
    }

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
