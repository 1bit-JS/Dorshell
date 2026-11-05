//! 셸 연동: 터미널의 현재 폴더와 방금 끝난 명령을 앱이 알 수 있게 한다.
//!
//! 서버에 파일을 두거나 설정 파일을 고치지 않는다. 접속해서 첫 프롬프트가 뜨면 연동 코드를
//! 셸에 한 줄로 입력하고(`eval`), 그 입력과 셸이 다시 그리는 화면은 터미널에 보여 주지 않는다.
//! 코드는 그 셸의 메모리에만 있고 접속을 끊으면 사라진다. 그 줄은 셸 기록에서도 지운다.

use std::time::{Duration, Instant};

use base64::Engine;

/// 셸에 넣는 코드. 프롬프트가 뜰 때마다 두 가지를 알린다.
/// - OSC 7 (`ESC ] 7 ; file://호스트/경로 ESC \`): 현재 폴더. Windows Terminal·VS Code도 같은 신호를 쓴다.
/// - OSC 1337 `SshProjectCommand=<토큰>;<종료 코드>;<명령 base64>`: 방금 끝난 명령. 앱이 성공한 명령만 "자주 쓰는 명령어"에 더한다.
///
/// 토큰은 연결마다 다른 무작위 값(연결 ID)이다. 터미널에 찍히는 글자는 누구나 넣을 수 있으므로(`cat`으로 본
/// 로그 파일 등), 토큰이 없으면 가짜 명령을 목록에 넣어 사용자가 실행하게 만들 수 있다. 토큰은 셸 메모리에만
/// 있고 환경 변수로 내보내지 않아서 자식 프로세스나 화면에 나오는 내용으로는 알 수 없다.
///
/// bash는 명령을 셸 기록(`history 1`)에서 꺼내고, 실행했는지는 PS0(bash 4.4+)으로 안다.
/// 같은 명령을 다시 실행하면 기록 번호가 그대로라서(HISTCONTROL=ignoredups) 번호만으로는 알 수 없다.
/// zsh는 preexec가 실행하는 줄을 넘겨준다. 빈 줄에서 Enter만 누른 것과 앞에 공백을 붙인 명령은 빠진다.
/// 여러 번 읽어도 한 번만 등록된다. zsh에서는 `$status`가 읽기 전용이라 다른 이름을 쓴다.
///
/// 끝에서 [`READY`]를 알리고, 이 코드를 넣느라 다시 그려질 프롬프트 자리를 비운다.
pub const SCRIPT: &str = r#"# SSH Project shell integration
__ssh_project_b64=
command -v base64 >/dev/null 2>&1 && __ssh_project_b64=1
__ssh_project_ran=
__ssh_project_report() {
  [ -n "$__ssh_project_b64" ] && [ -n "$2" ] || return 0
  printf '\033]1337;SshProjectCommand=%s;%s;%s\033\\' "$__ssh_project_token" "$1" "$(printf '%s' "$2" | base64 | tr -d '\n')"
}
__ssh_project_preexec() {
  case "$1" in
    ' '*) __ssh_project_ran= ;;
    *) __ssh_project_ran=1; __ssh_project_cmd=$1 ;;
  esac
}
__ssh_project_prompt() {
  local __ec=$? __entry __num __cmd
  if [ -n "${ZSH_VERSION:-}" ]; then
    [ -n "$__ssh_project_ran" ] && [ "${1:-}" != init ] && __ssh_project_report "$__ec" "$__ssh_project_cmd"
  else
    __entry=$(HISTTIMEFORMAT= builtin history 1 2>/dev/null)
    __entry=${__entry#"${__entry%%[![:space:]]*}"}
    __num=${__entry%%[[:space:]]*}
    __cmd=${__entry#"$__num"}
    __cmd=${__cmd#"${__cmd%%[![:space:]]*}"}
    __num=${__num%\*}
    if [ "${1:-}" = init ]; then
      :
    elif [ -n "${__ssh_project_ps0:-}" ]; then
      if [ -n "$__ssh_project_ran" ]; then
        if [ "$__num" != "${__ssh_project_last:-}" ]; then
          __ssh_project_report "$__ec" "$__cmd"
        else
          case "${HISTCONTROL:-}" in
            *ignoredups*|*ignoreboth*|*erasedups*) __ssh_project_report "$__ec" "$__cmd" ;;
          esac
        fi
      fi
    elif [ -n "${__ssh_project_last:-}" ] && [ "$__num" != "$__ssh_project_last" ]; then
      __ssh_project_report "$__ec" "$__cmd"
    fi
    __ssh_project_last=$__num
  fi
  __ssh_project_ran=
  printf '\033]7;file://%s%s\033\\' "${HOSTNAME:-}" "$PWD"
  return $__ec
}
__ssh_project_osc7() { :; }
if [ -n "${ZSH_VERSION:-}" ]; then
  autoload -Uz add-zsh-hook 2>/dev/null && {
    add-zsh-hook preexec __ssh_project_preexec
    add-zsh-hook precmd __ssh_project_prompt
  }
elif [ -n "${BASH_VERSION:-}" ]; then
  case ";${PROMPT_COMMAND:-};" in
    *";__ssh_project_prompt;"*) ;;
    *) PROMPT_COMMAND="__ssh_project_prompt${PROMPT_COMMAND:+;$PROMPT_COMMAND}" ;;
  esac
  if [ "${BASH_VERSINFO[0]}" -gt 4 ] || { [ "${BASH_VERSINFO[0]}" -eq 4 ] && [ "${BASH_VERSINFO[1]}" -ge 4 ]; }; then
    __ssh_project_ps0=1
    case "${PS0:-}" in
      *__ssh_project_ran*) ;;
      *) PS0="${PS0:-}"'${__ssh_project_nop[__ssh_project_ran=1]-}' ;;
    esac
  fi
  __ssh_project_e=$(HISTTIMEFORMAT= builtin history 1 2>/dev/null)
  case "$__ssh_project_e" in
    *__ssh_project_boot=1*)
      __ssh_project_e=${__ssh_project_e#"${__ssh_project_e%%[![:space:]]*}"}
      builtin history -d "${__ssh_project_e%%[!0-9]*}" 2>/dev/null ;;
  esac
  unset __ssh_project_e
fi
__ssh_project_prompt init
printf '\033]1337;SshProjectReady\033\\'
__ssh_project_p=
if [ -n "${ZSH_VERSION:-}" ]; then
  eval '__ssh_project_p=${(%)PS1}'
elif [ -n "${__ssh_project_ps0:-}" ]; then
  eval '__ssh_project_p=${PS1@P}'
fi
printf '\r\033[K'
while :; do
  case "$__ssh_project_p" in
    *"
"*) __ssh_project_p=${__ssh_project_p#*"
"}; printf '\033[A\033[K' ;;
    *) break ;;
  esac
done
unset __ssh_project_p
"#;

/// 연동 코드가 다 읽혔다는 신호. 이 앞의 출력은 터미널에 보여 주지 않는다.
pub const READY: &[u8] = b"\x1b]1337;SshProjectReady\x1b\\";

/// 셸에 입력하는 한 줄. 앞의 공백과 `__ssh_project_boot=1` 표시로 셸 기록에 남지 않게 한다
/// (공백은 HISTCONTROL=ignorespace·zsh hist_ignore_space용, 표시는 bash가 기록에서 지울 때 찾는다).
/// `token`은 [`SCRIPT`]가 명령을 알릴 때 붙이는 값으로, 셸에서 따옴표 없이 안전한 글자만 넣는다.
pub fn boot_line(token: &str) -> Vec<u8> {
    let code: Vec<&str> = SCRIPT
        .lines()
        .filter(|l| !l.trim_start().starts_with('#'))
        .collect();
    let code = format!("__ssh_project_token={token}\n{}", code.join("\n"));
    let b64 = base64::engine::general_purpose::STANDARD.encode(code);
    format!(" __ssh_project_boot=1 eval \"$(printf %s '{b64}' | base64 -d)\"\r").into_bytes()
}

/// 접속한 계정의 로그인 셸이 연동할 수 있는지 알아보는 스크립트 (`sh -s`로 돈다).
pub const PROBE: &str =
    "printf '%s\\n' \"${SHELL##*/}\"; command -v base64 >/dev/null 2>&1 && echo base64-ok\n";

/// [`PROBE`] 결과로 연동 코드를 넣을지 정한다. bash·zsh이고 base64가 있어야 한다.
pub fn probe_ok(stdout: &str) -> bool {
    let lines: Vec<&str> = stdout.lines().map(str::trim).collect();
    lines.contains(&"base64-ok") && lines.iter().any(|l| *l == "bash" || *l == "zsh")
}

/// 첫 프롬프트를 기다렸다가 연동 코드를 넣고, 셸이 다 읽을 때까지 그 사이 출력을 숨긴다.
/// 그동안 사용자가 친 키는 [`Boot::holds_input`]이 참인 동안 모아 두었다가 끝나면 보낸다.
pub struct Boot {
    state: State,
    /// 프롬프트인지 볼 때 쓰는 최근 출력.
    tail: Vec<u8>,
    /// 명령을 알릴 때 붙이게 할 토큰 ([`boot_line`]).
    token: String,
}

enum State {
    /// 첫 프롬프트를 기다린다. 출력이 멈추면 프롬프트로 본다.
    Waiting {
        started: Instant,
        last_output: Option<Instant>,
    },
    /// 코드를 넣었다. [`READY`]가 올 때까지 출력을 모은다.
    Hiding {
        since: Instant,
        buf: Vec<u8>,
    },
    Done,
}

/// 출력이 이만큼 멈추면 프롬프트가 떴다고 본다.
const QUIET: Duration = Duration::from_millis(350);
/// 이 안에 프롬프트가 뜨지 않으면 연동하지 않는다.
const PROMPT_TIMEOUT: Duration = Duration::from_secs(8);
/// 코드를 넣은 뒤 이 안에 신호가 오지 않으면 숨긴 출력을 그대로 보여 주고 그만둔다.
const READY_TIMEOUT: Duration = Duration::from_secs(5);

/// 타이머가 울렸을 때 할 일.
#[derive(Debug, PartialEq)]
pub enum Action {
    /// 셸에 이 입력을 보낸다.
    Send(Vec<u8>),
    /// 숨기던 출력을 보여 주고 끝낸다.
    Flush(Vec<u8>),
    /// 연동하지 않고 끝낸다.
    GiveUp,
}

impl Boot {
    pub fn new(now: Instant, token: String) -> Self {
        Self {
            state: State::Waiting {
                started: now,
                last_output: None,
            },
            tail: Vec::new(),
            token,
        }
    }

    pub fn done() -> Self {
        Self {
            state: State::Done,
            tail: Vec::new(),
            token: String::new(),
        }
    }

    pub fn is_done(&self) -> bool {
        matches!(self.state, State::Done)
    }

    /// 사용자 입력을 셸에 보내지 않고 모아 둘 때. 코드를 넣기 전에 친 글자가 그 줄에 섞이면 안 된다.
    pub fn holds_input(&self) -> bool {
        !self.is_done()
    }

    /// 셸 출력을 받는다. 터미널에 보여 줄 부분을 돌려준다.
    pub fn on_output(&mut self, data: &[u8], now: Instant) -> Vec<u8> {
        match &mut self.state {
            State::Waiting { last_output, .. } => {
                *last_output = Some(now);
                self.tail.extend_from_slice(data);
                let keep = self.tail.len().saturating_sub(512);
                self.tail.drain(..keep);
                data.to_vec()
            }
            State::Hiding { buf, .. } => {
                buf.extend_from_slice(data);
                match find(buf, READY) {
                    Some(at) => {
                        let rest = buf[at + READY.len()..].to_vec();
                        self.state = State::Done;
                        rest
                    }
                    None => Vec::new(),
                }
            }
            State::Done => data.to_vec(),
        }
    }

    /// 다음에 [`Boot::on_timer`]를 부를 때.
    pub fn deadline(&self) -> Option<Instant> {
        match &self.state {
            State::Waiting {
                started,
                last_output,
            } => Some(match last_output {
                Some(t) => (*t + QUIET).min(*started + PROMPT_TIMEOUT),
                None => *started + PROMPT_TIMEOUT,
            }),
            State::Hiding { since, .. } => Some(*since + READY_TIMEOUT),
            State::Done => None,
        }
    }

    pub fn on_timer(&mut self, now: Instant) -> Option<Action> {
        match &mut self.state {
            State::Waiting {
                started,
                last_output,
            } => {
                let quiet = last_output.is_some_and(|t| now >= t + QUIET);
                if quiet && looks_like_prompt(&self.tail) {
                    self.state = State::Hiding {
                        since: now,
                        buf: Vec::new(),
                    };
                    return Some(Action::Send(boot_line(&self.token)));
                }
                if now >= *started + PROMPT_TIMEOUT {
                    self.state = State::Done;
                    return Some(Action::GiveUp);
                }
                // 프롬프트가 아니었다. 출력이 더 오거나 시간이 다 될 때까지 기다린다.
                if quiet {
                    *last_output = None;
                }
                None
            }
            State::Hiding { since, buf } => {
                if now < *since + READY_TIMEOUT {
                    return None;
                }
                let shown = std::mem::take(buf);
                self.state = State::Done;
                Some(Action::Flush(shown))
            }
            State::Done => None,
        }
    }
}

fn find(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|w| w == needle)
}

/// 마지막 줄이 셸 프롬프트처럼 끝나는지. 비밀번호 바꾸기 같은 물음(`...: `)에 코드를 넣지 않으려는 것.
fn looks_like_prompt(tail: &[u8]) -> bool {
    let text = strip_escapes(&String::from_utf8_lossy(tail));
    let line = text.rsplit(['\n', '\r']).next().unwrap_or("").trim_end();
    line.chars()
        .last()
        .is_some_and(|c| "$#%>❯➜λ»)]~".contains(c))
}

/// CSI(`ESC [ ... 문자`)와 OSC(`ESC ] ... BEL|ESC \`)를 뺀다.
fn strip_escapes(s: &str) -> String {
    let mut out = String::new();
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c != '\x1b' {
            if c != '\x07' {
                out.push(c);
            }
            continue;
        }
        match chars.next() {
            Some('[') => {
                for c in chars.by_ref() {
                    if ('@'..='~').contains(&c) {
                        break;
                    }
                }
            }
            Some(']') => {
                while let Some(c) = chars.next() {
                    if c == '\x07' {
                        break;
                    }
                    if c == '\x1b' {
                        chars.next();
                        break;
                    }
                }
            }
            _ => {}
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prompt_detection() {
        assert!(looks_like_prompt(
            b"Last login: x\r\n\x1b[01;32muser@box\x1b[00m:\x1b[01;34m~\x1b[00m$ "
        ));
        assert!(looks_like_prompt(b"[root@centos ~]# "));
        assert!(looks_like_prompt("~/work ❯ ".as_bytes()));
        assert!(looks_like_prompt(b"\x1b]0;title\x07box% "));
        assert!(!looks_like_prompt(b"(current) UNIX password: "));
        assert!(!looks_like_prompt(b"Welcome to Ubuntu\r\n"));
    }

    #[test]
    fn probe_needs_bash_or_zsh_and_base64() {
        assert!(probe_ok("bash\nbase64-ok\n"));
        assert!(probe_ok("motd noise\nzsh\nbase64-ok\n"));
        assert!(!probe_ok("fish\nbase64-ok\n"));
        assert!(!probe_ok("bash\n"));
    }

    /// 프롬프트가 뜨면 코드를 넣고, 신호 전까지의 출력(입력한 줄의 메아리 등)은 숨긴다.
    #[test]
    fn boot_hides_output_until_ready() {
        let t0 = Instant::now();
        let mut boot = Boot::new(t0, TOKEN.into());
        assert_eq!(
            boot.on_output(b"Welcome\r\nuser@box:~$ ", t0),
            b"Welcome\r\nuser@box:~$ "
        );
        assert!(boot.holds_input());
        // 아직 조용하지 않다.
        assert_eq!(boot.on_timer(t0 + Duration::from_millis(100)), None);
        let Some(Action::Send(line)) = boot.on_timer(t0 + QUIET) else {
            panic!("코드를 넣어야 한다");
        };
        assert!(line.starts_with(b" __ssh_project_boot=1 eval "));
        assert!(line.ends_with(b"\r"));
        assert!(
            boot.on_output(b" __ssh_project_boot=1 eval ...\r\n", t0)
                .is_empty()
        );
        let shown = boot.on_output(
            b"x\x1b]1337;SshProjectReady\x1b\\\r\x1b[K\x1b]7;file://box/home\x1b\\user@box:~$ ",
            t0,
        );
        assert_eq!(shown, b"\r\x1b[K\x1b]7;file://box/home\x1b\\user@box:~$ ");
        assert!(boot.is_done() && !boot.holds_input());
        assert_eq!(boot.on_output(b"ls\r\n", t0), b"ls\r\n");
    }

    #[test]
    fn boot_gives_up_without_a_prompt_and_flushes_without_ready() {
        let t0 = Instant::now();
        let mut boot = Boot::new(t0, TOKEN.into());
        boot.on_output(b"Password: ", t0);
        assert_eq!(boot.on_timer(t0 + QUIET), None);
        assert_eq!(boot.on_timer(t0 + PROMPT_TIMEOUT), Some(Action::GiveUp));
        assert!(boot.is_done());

        let mut boot = Boot::new(t0, TOKEN.into());
        boot.on_output(b"$ ", t0);
        assert!(matches!(boot.on_timer(t0 + QUIET), Some(Action::Send(_))));
        assert!(boot.on_output(b"echoed", t0).is_empty());
        assert_eq!(boot.deadline(), Some(t0 + QUIET + READY_TIMEOUT));
        assert_eq!(
            boot.on_timer(t0 + QUIET + READY_TIMEOUT),
            Some(Action::Flush(b"echoed".to_vec()))
        );
    }

    const TOKEN: &str = "0f0e0d0c-1234-4abc-8def-00112233aabb";

    fn bash() -> Option<std::path::PathBuf> {
        [
            std::path::PathBuf::from("/bin/bash"),
            std::path::PathBuf::from(r"C:\Program Files\Git\usr\bin\bash.exe"),
            std::path::PathBuf::from(r"C:\Program Files\Git\bin\bash.exe"),
        ]
        .into_iter()
        .find(|p| p.exists())
    }

    /// 대화형 bash에 `input`을 넣고 표준 출력을 돌려준다. 첫 줄에 [`boot_line`]을 넣는다.
    fn run_bash(histcontrol: &str, input: &str) -> Option<String> {
        use std::io::Write;
        let Some(bash) = bash() else {
            eprintln!("bash가 없어 건너뜁니다");
            return None;
        };
        let history =
            std::env::temp_dir().join(format!("ssh-project-history-{}", uuid::Uuid::new_v4()));
        let mut child = std::process::Command::new(bash)
            .args(["--norc", "--noprofile", "-i"])
            // 사용자의 셸 기록 파일을 건드리지 않는다.
            .env("HISTFILE", &history)
            .env("HISTCONTROL", histcontrol)
            .env("HOSTNAME", "box")
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::null())
            .spawn()
            .unwrap();
        let mut stdin = child.stdin.take().unwrap();
        // 파이프로는 \r이 줄바꿈이 아니다.
        let mut boot = boot_line(TOKEN);
        *boot.last_mut().unwrap() = b'\n';
        stdin.write_all(&boot).unwrap();
        stdin
            .write_all(format!("{input}exit\n").as_bytes())
            .unwrap();
        drop(stdin);
        let out = child.wait_with_output().unwrap();
        let _ = std::fs::remove_file(&history);
        Some(String::from_utf8_lossy(&out.stdout).into_owned())
    }

    fn command_reports(out: &str) -> Vec<(String, String)> {
        out.split("\x1b]1337;SshProjectCommand=")
            .skip(1)
            .map(|part| {
                let body = part.split("\x1b\\").next().unwrap();
                let (token, rest) = body.split_once(';').unwrap();
                assert_eq!(token, TOKEN);
                let (code, b64) = rest.split_once(';').unwrap();
                let cmd = base64::engine::general_purpose::STANDARD
                    .decode(b64)
                    .unwrap();
                (code.to_string(), String::from_utf8(cmd).unwrap())
            })
            .collect()
    }

    fn pairs(reports: &[(String, String)]) -> Vec<(&str, &str)> {
        reports
            .iter()
            .map(|(a, b)| (a.as_str(), b.as_str()))
            .collect()
    }

    /// 넣은 줄이 신호를 보내고 위치를 알린다. 셸 기록에는 남지 않는다 (공백을 무시하지 않는 설정에서도).
    #[test]
    fn boot_line_reports_ready_and_leaves_no_history() {
        let Some(out) = run_bash("", "cd /tmp\nhistory\n") else {
            return;
        };
        assert!(out.contains("\x1b]1337;SshProjectReady\x1b\\"), "{out:?}");
        assert!(out.contains("\x1b]7;file://box/tmp\x1b\\"), "{out:?}");
        assert!(!out.contains("__ssh_project_boot"), "{out:?}");
        assert!(out.contains("cd /tmp"), "{out:?}");
        // 넣은 줄 자체는 명령으로 알리지 않는다.
        assert_eq!(
            pairs(&command_reports(&out)),
            [("0", "cd /tmp"), ("0", "history")]
        );
    }

    /// 명령마다 종료 코드와 명령이 온다. 빈 줄과 앞에 공백을 둔 명령은 오지 않는다.
    #[test]
    fn reports_commands_with_exit_codes() {
        let Some(out) = run_bash(
            "ignorespace",
            "echo first\nnosuchcmd_xyz 2>/dev/null\n\nfalse\n echo secret\necho 'two words' | cat\n",
        ) else {
            return;
        };
        assert_eq!(
            pairs(&command_reports(&out)),
            [
                ("0", "echo first"),
                ("127", "nosuchcmd_xyz 2>/dev/null"),
                ("1", "false"),
                ("0", "echo 'two words' | cat"),
            ]
        );
    }

    /// HISTCONTROL=ignoredups면 같은 명령을 다시 실행해도 기록 번호가 그대로다. 그래도 매번 와야 한다.
    #[test]
    fn reports_repeated_commands() {
        let Some(out) = run_bash(
            "ignoreboth",
            "echo again\necho again\n\necho again\nfalse\n",
        ) else {
            return;
        };
        assert_eq!(
            pairs(&command_reports(&out)),
            [
                ("0", "echo again"),
                ("0", "echo again"),
                ("0", "echo again"),
                ("1", "false"),
            ]
        );
    }
}
