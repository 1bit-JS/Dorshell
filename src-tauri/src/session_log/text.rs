//! "글자만" 형식: 터미널 제어 문자를 지우고 사람이 읽을 글자만 남긴다.
//!
//! 한 줄을 터미널처럼 고쳐 가며 모았다가 줄바꿈이 오면 내보낸다. 그래서 `\r`로 같은 줄을 고쳐 쓰는 진행률 표시는
//! 마지막 모습만 남고, 셸이 줄을 고칠 때 쓰는 커서 이동·지우기(`ESC [ K`, `ESC [ P` 등)도 반영된다.
//! 색, OSC 신호(창 제목, 셸 연동의 1337·7), DCS 같은 나머지 제어 문자는 버린다.
//! vim·htop 같은 전체 화면 프로그램이 대체 화면에 그리는 내용은 읽을 수 있는 글자가 되지 않으므로 남기지 않는다.
//!
//! 출력은 아무 데서나 끊겨 오므로 제어 문자나 UTF-8 글자가 두 덩어리로 나뉘어도 이어서 처리한다.

/// 커서 이동으로 늘릴 수 있는 줄 길이. 이상한 출력이 메모리를 끝없이 쓰지 않도록 막는다.
const MAX_LINE: usize = 16 * 1024;
/// CSI 인자로 모으는 바이트 수.
const MAX_PARAMS: usize = 64;

#[derive(Clone, Copy, PartialEq, Eq)]
enum State {
    Ground,
    Esc,
    /// `ESC (` 처럼 중간 바이트가 있는 이스케이프. 끝 바이트 하나를 더 버린다.
    EscIntermediate,
    Csi,
    /// OSC: BEL이나 `ESC \`까지.
    Osc,
    OscEsc,
    /// DCS·SOS·PM·APC: `ESC \`까지.
    Str,
    StrEsc,
}

pub struct TextLog {
    state: State,
    line: Vec<char>,
    cursor: usize,
    /// 아직 다 오지 않은 UTF-8 글자의 바이트와 전체 길이.
    utf8: Vec<u8>,
    utf8_len: usize,
    params: Vec<u8>,
    /// 대체 화면(전체 화면 프로그램)을 쓰는 중.
    alt_screen: bool,
    /// 줄마다 붙일 시각을 만든다. `None`이면 붙이지 않는다.
    clock: Option<Box<dyn Fn() -> String + Send>>,
    /// 지금 줄에 첫 글자가 들어온 시각.
    line_time: Option<String>,
}

impl TextLog {
    pub fn new(clock: Option<Box<dyn Fn() -> String + Send>>) -> Self {
        Self {
            state: State::Ground,
            line: Vec::new(),
            cursor: 0,
            utf8: Vec::new(),
            utf8_len: 0,
            params: Vec::new(),
            alt_screen: false,
            clock,
            line_time: None,
        }
    }

    /// 받은 출력을 처리하고, 끝난 줄을 `out`에 쓴다.
    pub fn feed(&mut self, data: &[u8], out: &mut Vec<u8>) {
        for &b in data {
            self.byte(b, out);
        }
    }

    /// 표시 줄(연결이 끊겼다 등)을 쓴다. 쓰던 줄은 먼저 끝내고, 제어 문자 상태는 처음으로 돌린다.
    pub fn marker(&mut self, text: &str, out: &mut Vec<u8>) {
        self.finish(out);
        self.state = State::Ground;
        self.alt_screen = false;
        self.utf8.clear();
        out.extend_from_slice(text.as_bytes());
        out.extend_from_slice(b"\r\n");
    }

    /// 기록을 끝낸다. 줄바꿈 없이 남은 글자(마지막 프롬프트 등)도 쓴다.
    pub fn finish(&mut self, out: &mut Vec<u8>) {
        if !self.line.is_empty() {
            self.end_line(out);
        }
        self.line.clear();
        self.cursor = 0;
        self.line_time = None;
    }

    fn byte(&mut self, b: u8, out: &mut Vec<u8>) {
        match self.state {
            State::Ground => self.ground(b, out),
            State::Esc => self.escape(b, out),
            State::EscIntermediate => {
                if !(0x20..=0x2f).contains(&b) {
                    self.state = State::Ground;
                }
            }
            State::Csi => match b {
                0x30..=0x3f => {
                    if self.params.len() < MAX_PARAMS {
                        self.params.push(b);
                    }
                }
                0x20..=0x2f => {}
                0x40..=0x7e => {
                    self.state = State::Ground;
                    self.csi(b, out);
                }
                0x1b => self.state = State::Esc,
                // 그 밖의 제어 문자는 버리고 계속 읽는다.
                _ => {}
            },
            State::Osc => match b {
                0x07 => self.state = State::Ground,
                0x1b => self.state = State::OscEsc,
                _ => {}
            },
            State::Str => {
                if b == 0x1b {
                    self.state = State::StrEsc;
                }
            }
            State::OscEsc | State::StrEsc => {
                if b == b'\\' {
                    self.state = State::Ground;
                } else {
                    // 끝 표시 없이 새 이스케이프가 시작됐다.
                    self.state = State::Esc;
                    self.escape(b, out);
                }
            }
        }
    }

    fn ground(&mut self, b: u8, out: &mut Vec<u8>) {
        if b >= 0x80 {
            return self.utf8_byte(b);
        }
        // 다 오지 않은 UTF-8 글자 뒤에 다른 글자가 오면 그 글자는 버린다.
        self.utf8.clear();
        match b {
            0x1b => self.state = State::Esc,
            b'\n' => self.end_line(out),
            b'\r' => self.cursor = 0,
            0x08 => self.cursor = self.cursor.saturating_sub(1),
            b'\t' => self.put('\t'),
            0x20..=0x7e => self.put(b as char),
            _ => {}
        }
    }

    fn utf8_byte(&mut self, b: u8) {
        let len = match b {
            0xc0..=0xdf => 2,
            0xe0..=0xef => 3,
            0xf0..=0xf7 => 4,
            _ => 0,
        };
        if len > 0 {
            self.utf8.clear();
            self.utf8.push(b);
            self.utf8_len = len;
            return;
        }
        // 이어지는 바이트 (0x80..=0xbf). 앞 바이트 없이 온 것은 버린다.
        if self.utf8.is_empty() || !(0x80..=0xbf).contains(&b) {
            self.utf8.clear();
            return;
        }
        self.utf8.push(b);
        if self.utf8.len() == self.utf8_len {
            let c = std::str::from_utf8(&self.utf8)
                .ok()
                .and_then(|s| s.chars().next())
                .unwrap_or(char::REPLACEMENT_CHARACTER);
            self.utf8.clear();
            self.put(c);
        }
    }

    fn escape(&mut self, b: u8, _out: &mut Vec<u8>) {
        self.state = match b {
            b'[' => {
                self.params.clear();
                State::Csi
            }
            b']' => State::Osc,
            b'P' | b'X' | b'^' | b'_' => State::Str,
            0x20..=0x2f => State::EscIntermediate,
            0x1b => State::Esc,
            // ESC 7, ESC 8, ESC =, ESC M 등 글자 하나로 끝나는 것.
            _ => State::Ground,
        };
    }

    fn csi(&mut self, final_byte: u8, out: &mut Vec<u8>) {
        let private = self.params.first() == Some(&b'?');
        let numbers: Vec<usize> = self
            .params
            .split(|&b| b == b';')
            .map(|p| {
                p.iter()
                    .filter(|b| b.is_ascii_digit())
                    .fold(0usize, |n, b| {
                        n.saturating_mul(10).saturating_add((b - b'0') as usize)
                    })
            })
            .collect();
        let first = numbers.first().copied().unwrap_or(0);
        let count = first.max(1);
        if private {
            if matches!(final_byte, b'h' | b'l')
                && numbers.iter().any(|n| matches!(n, 47 | 1047 | 1049))
            {
                let enter = final_byte == b'h';
                if enter && !self.alt_screen && !self.line.is_empty() {
                    self.end_line(out);
                }
                self.alt_screen = enter;
                self.line.clear();
                self.cursor = 0;
                self.line_time = None;
            }
            return;
        }
        if self.alt_screen {
            return;
        }
        match final_byte {
            // 줄 지우기: 0 커서부터 끝까지, 1 처음부터 커서까지, 2 줄 전체.
            b'K' => match first {
                0 => self.line.truncate(self.cursor),
                1 => {
                    let end = (self.cursor + 1).min(self.line.len());
                    self.line[..end].fill(' ');
                }
                _ => self.line.clear(),
            },
            b'C' => self.cursor = self.cursor.saturating_add(count).min(MAX_LINE),
            b'D' => self.cursor = self.cursor.saturating_sub(count),
            b'G' => self.cursor = (count - 1).min(MAX_LINE),
            // 글자 지우기 (뒤 글자가 당겨진다).
            b'P' if self.cursor < self.line.len() => {
                let end = self.cursor.saturating_add(count).min(self.line.len());
                self.line.drain(self.cursor..end);
            }
            // 빈칸 넣기 (뒤 글자가 밀린다).
            b'@' if self.cursor <= self.line.len() => {
                let n = count.min(MAX_LINE.saturating_sub(self.line.len()));
                self.line
                    .splice(self.cursor..self.cursor, std::iter::repeat_n(' ', n));
            }
            // 글자를 빈칸으로 바꾸기.
            b'X' if self.cursor < self.line.len() => {
                let end = self.cursor.saturating_add(count).min(self.line.len());
                self.line[self.cursor..end].fill(' ');
            }
            _ => {}
        }
    }

    fn put(&mut self, c: char) {
        if self.alt_screen || self.cursor >= MAX_LINE {
            return;
        }
        if self.line_time.is_none()
            && let Some(clock) = &self.clock
        {
            self.line_time = Some(clock());
        }
        if self.cursor < self.line.len() {
            self.line[self.cursor] = c;
        } else {
            self.line.resize(self.cursor, ' ');
            self.line.push(c);
        }
        self.cursor += 1;
    }

    fn end_line(&mut self, out: &mut Vec<u8>) {
        if self.alt_screen {
            return;
        }
        if let Some(clock) = &self.clock {
            let time = self.line_time.take().unwrap_or_else(clock);
            out.push(b'[');
            out.extend_from_slice(time.as_bytes());
            out.extend_from_slice(b"] ");
        }
        let text: String = self.line.iter().collect();
        out.extend_from_slice(text.trim_end().as_bytes());
        out.extend_from_slice(b"\r\n");
        self.line.clear();
        self.cursor = 0;
        self.line_time = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(chunks: &[&[u8]]) -> String {
        let mut log = TextLog::new(None);
        let mut out = Vec::new();
        for chunk in chunks {
            log.feed(chunk, &mut out);
        }
        log.finish(&mut out);
        String::from_utf8(out).unwrap()
    }

    #[test]
    fn colors_and_titles_are_removed() {
        assert_eq!(
            text(&[
                b"\x1b]0;user@host: ~\x07\x1b[01;32muser@host\x1b[00m:\x1b[01;34m~\x1b[00m$ ls\r\n"
            ]),
            "user@host:~$ ls\r\n"
        );
    }

    #[test]
    fn shell_integration_signals_are_removed() {
        assert_eq!(
            text(&[b"a\x1b]1337;SshProjectCommand=id;0;bHM=\x1b\\b\x1b]7;file://host/home\x07c\n"]),
            "abc\r\n"
        );
    }

    #[test]
    fn sequences_split_across_chunks_are_joined() {
        assert_eq!(
            text(&[b"red \x1b[3", b"1mERROR\x1b", b"[0m done\n"]),
            "red ERROR done\r\n"
        );
        assert_eq!(text(&[b"x\x1b]0;tit", b"le\x1b", b"\\y\n"]), "xy\r\n");
    }

    #[test]
    fn utf8_split_across_chunks_is_joined() {
        let bytes = "한글 로그\n".as_bytes();
        assert_eq!(
            text(&[&bytes[..1], &bytes[1..4], &bytes[4..]]),
            "한글 로그\r\n"
        );
    }

    #[test]
    fn carriage_return_keeps_the_last_state_of_a_line() {
        assert_eq!(text(&[b"10%\r20%\r100% done\r\n"]), "100% done\r\n");
        assert_eq!(text(&[b"abcdef\rXY\n"]), "XYcdef\r\n");
        // 진행률 표시에서 흔한 모양: 처음으로 가서 줄을 지우고 다시 쓴다.
        assert_eq!(text(&[b"downloading 50%\r\x1b[Kdone\n"]), "done\r\n");
    }

    #[test]
    fn line_editing_is_applied() {
        // 백스페이스로 지운 글자와 readline이 지운 글자.
        assert_eq!(text(&[b"$ lss\x08\x1b[K -l\r\n"]), "$ ls -l\r\n");
        // 커서를 왼쪽으로 옮겨 한 글자 지우기 (ESC [ P).
        assert_eq!(text(&[b"$ echo abc\x1b[2D\x1b[P\n"]), "$ echo ac\r\n");
        // 빈칸 넣기.
        assert_eq!(text(&[b"$ ac\x08\x1b[@b\n"]), "$ abc\r\n");
    }

    #[test]
    fn full_screen_programs_are_left_out() {
        assert_eq!(
            text(&[b"$ vim a.txt\r\n\x1b[?1049h\x1b[H\x1b[2Jfile contents\r\n~\r\n\x1b[?1049l$ exit\r\n"]),
            "$ vim a.txt\r\n$ exit\r\n"
        );
    }

    #[test]
    fn unfinished_line_is_written_when_finished() {
        assert_eq!(
            text(&[b"line\r\nuser@host:~$ "]),
            "line\r\nuser@host:~$\r\n"
        );
    }

    #[test]
    fn markers_end_the_current_line_and_reset_state() {
        let mut log = TextLog::new(None);
        let mut out = Vec::new();
        log.feed(b"partial\x1b[?1049h\x1b]0;half", &mut out);
        log.marker("--- lost ---", &mut out);
        log.feed(b"after\n", &mut out);
        assert_eq!(
            String::from_utf8(out).unwrap(),
            "partial\r\n--- lost ---\r\nafter\r\n"
        );
    }

    #[test]
    fn timestamps_use_the_time_of_the_first_character() {
        let tick = std::sync::Arc::new(std::sync::atomic::AtomicU32::new(0));
        let clock = {
            let tick = tick.clone();
            Box::new(move || {
                format!(
                    "t{}",
                    tick.fetch_add(1, std::sync::atomic::Ordering::SeqCst)
                )
            })
        };
        let mut log = TextLog::new(Some(clock));
        let mut out = Vec::new();
        log.feed(b"first", &mut out);
        log.feed(b" line\n\nthird\n", &mut out);
        assert_eq!(
            String::from_utf8(out).unwrap(),
            "[t0] first line\r\n[t1] \r\n[t2] third\r\n"
        );
    }

    #[test]
    fn stray_bytes_do_not_break_the_line() {
        // 잘린 UTF-8, 이상한 커서 이동 값, 끝나지 않은 CSI 인자.
        assert_eq!(text(&[b"a\xe2\x82b\x1b[3Cc\n"]), "ab   c\r\n");
        // 줄 길이 한도를 넘는 곳에는 쓰지 않는다.
        assert_eq!(text(&[b"ab\x1b[99999999999999999999Cc\n"]), "ab\r\n");
    }
}
