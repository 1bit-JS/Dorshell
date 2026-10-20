import { readText as readClipboard, writeText as writeClipboard } from "@tauri-apps/plugin-clipboard-manager";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { Terminal } from "@xterm/xterm";

import { withHostKeyCheck } from "./hostKeys";
import { LogHighlighter } from "./logHighlight";
import { type TerminalSettings, onTerminalSettings, terminalSettings } from "./terminalSettings";
import { type ConnectParams, sshConnect, sshDisconnect, sshResize, sshWrite } from "./ssh";

export type SessionStatus =
  | { state: "connecting" }
  | { state: "connected" }
  | { state: "closed"; exitStatus: number | null; error: string | null };

/**
 * xterm.js 터미널 하나와 SSH 세션 하나를 묶는다.
 * React 렌더링 주기와 무관하게 살아 있어야 해서 컴포넌트 밖의 객체로 둔다.
 */
export class TerminalSession {
  readonly term: Terminal;
  private readonly fitAddon = new FitAddon();
  private id: string | null = null;
  private disposed = false;
  /** 접속을 시작할 때마다 늘어난다. 이전 접속의 늦은 알림을 걸러 낸다. */
  private generation = 0;
  /** 키보드 입력을 가로챈다 (동기 입력). 없으면 이 세션에만 보낸다. */
  onInput: ((data: string) => void) | null = null;
  /** 셸이 알려 준 현재 폴더 (OSC 7). 셸 연동이 없는 서버는 `null`. */
  cwd: string | null = null;
  onCwd: ((cwd: string) => void) | null = null;
  /** 셸 연동이 알려 온, 방금 끝난 명령과 종료 코드. */
  onCommand: ((command: string, exitCode: number) => void) | null = null;
  readonly search = new SearchAddon();
  private readonly highlighter: LogHighlighter;
  private readonly stopSettings: () => void;

  constructor(
    /** 다시 연결하기 전에 바꿀 수 있다 (저장된 비밀번호를 다시 꺼낸 경우 등). */
    public params: ConnectParams,
    private readonly onStatus: (status: SessionStatus) => void,
  ) {
    const settings = terminalSettings();
    this.term = new Terminal({
      cursorBlink: true,
      fontFamily: '"Cascadia Mono", Consolas, "D2Coding", monospace',
      fontSize: settings.fontSize,
      scrollback: settings.scrollback,
      theme: { background: "#1e1f22" },
      // 로그 강조와 검색 결과 표시는 장식(decoration) API를 쓴다.
      allowProposedApi: true,
    });
    this.term.loadAddon(this.fitAddon);
    this.term.loadAddon(this.search);
    this.highlighter = new LogHighlighter(this.term);
    this.highlighter.setEnabled(settings.highlight);
    this.stopSettings = onTerminalSettings((s) => this.applySettings(s));
    // 셸 연동: 명령이 끝날 때마다 `ESC ] 1337 ; SshProjectCommand=<종료 코드>;<명령 base64> ESC \`
    this.term.parser.registerOscHandler(1337, (data) => {
      const match = /^SshProjectCommand=(\d+);([A-Za-z0-9+/=]*)$/.exec(data);
      if (!match) return false;
      try {
        const bytes = Uint8Array.from(atob(match[2]), (c) => c.charCodeAt(0));
        this.onCommand?.(new TextDecoder().decode(bytes), Number(match[1]));
      } catch {
        // 깨진 신호는 버린다.
      }
      return true;
    });
    // 셸 연동: 프롬프트마다 `ESC ] 7 ; file://호스트/경로 ESC \`로 현재 폴더를 알려 온다.
    this.term.parser.registerOscHandler(7, (data) => {
      const match = /^file:\/\/[^/]*(\/.*)$/.exec(data);
      if (match) {
        let path = match[1];
        try {
          // 다른 셸 연동(VS Code 등)은 경로를 %로 인코딩해서 보낸다.
          path = decodeURIComponent(path);
        } catch {
          // 인코딩하지 않은 `%`가 들어 있으면 그대로 쓴다.
        }
        if (path !== this.cwd) {
          this.cwd = path;
          this.onCwd?.(path);
        }
      }
      return true;
    });
    this.term.attachCustomKeyEventHandler((e) => this.clipboardKey(e));
    this.term.onData((data) => (this.onInput ? this.onInput(data) : this.send(data)));
    this.term.onResize(({ cols, rows }) => {
      if (this.id) sshResize(this.id, cols, rows).catch(() => {});
    });
  }

  /** DOM 요소에 터미널을 붙인다. 다시 호출하면 요소만 옮긴다. 포커스는 `focus()`로 따로 준다. */
  attach(container: HTMLElement) {
    if (this.term.element) container.appendChild(this.term.element);
    else this.term.open(container);
    this.fit();
  }

  /** 지금 연결의 ID (백엔드 셸 세션). 연결되어 있지 않으면 `null`. 같은 연결로 SFTP를 연다. */
  get connectionId() {
    return this.id;
  }

  /** 서버로 입력을 보낸다. 연결되어 있지 않으면 버린다. */
  send(data: string) {
    if (this.id) sshWrite(this.id, data).catch(() => {});
  }

  focus() {
    this.term.focus();
  }

  /**
   * 복사·붙여넣기 단축키 (Windows Terminal과 같다).
   * - 복사: 선택한 글자가 있을 때 Ctrl+C (없으면 평소처럼 중단 신호), Ctrl+Shift+C, Ctrl+Insert
   * - 붙여넣기: Ctrl+V, Ctrl+Shift+V, Shift+Insert
   * 한글 입력 상태에서도 되도록 글자(`key`) 대신 자판 위치(`code`)를 본다.
   */
  private clipboardKey(e: KeyboardEvent): boolean {
    if (e.type !== "keydown" || e.altKey || e.metaKey) return true;
    const copy =
      (e.ctrlKey && e.code === "KeyC" && (e.shiftKey || this.term.hasSelection())) ||
      (e.ctrlKey && !e.shiftKey && e.code === "Insert");
    const paste = (e.ctrlKey && e.code === "KeyV") || (e.shiftKey && !e.ctrlKey && e.code === "Insert");
    if (!copy && !paste) return true;
    e.preventDefault();
    if (copy) void this.copySelection();
    else void this.pasteClipboard();
    return false;
  }

  /**
   * 선택한 글자를 클립보드에 넣고 선택을 푼다 (다음 Ctrl+C는 다시 중단 신호). 선택이 없으면 `false`.
   * 터미널은 빈 칸도 글자라서, 줄 끝 공백과 끝의 빈 줄(모두 선택하면 커서 아래 빈 화면)은 뺀다.
   */
  async copySelection() {
    const text = tidySelection(this.term.getSelection());
    if (!text) {
      this.term.clearSelection();
      return false;
    }
    await writeClipboard(text);
    this.term.clearSelection();
    return true;
  }

  /** 클립보드 글자를 붙여 넣는다. 사용자가 친 것처럼 보내서 동기 입력 중이면 다른 창에도 간다. */
  async pasteClipboard() {
    // WebView의 navigator.clipboard는 읽을 때마다 권한 창을 띄워서 Tauri 플러그인으로 읽는다.
    const text = await readClipboard().catch(() => "");
    if (text) this.term.paste(text);
    this.term.focus();
  }

  /** 우클릭 메뉴에서 쓴다. */
  hasSelection() {
    return this.term.hasSelection();
  }

  /** 글자가 있는 마지막 줄까지만 고른다 (커서 아래 빈 화면은 빼고). */
  selectAll() {
    const buffer = this.term.buffer.active;
    let last = buffer.length - 1;
    while (last > 0 && !buffer.getLine(last)?.translateToString(true).trim()) last--;
    this.term.selectLines(0, last);
  }

  /** 화면에 보이는 줄만 남기고 스크롤 기록을 지운다. */
  clearScrollback() {
    this.term.clear();
  }

  fit() {
    if (this.term.element?.isConnected) this.fitAddon.fit();
  }

  private applySettings(s: TerminalSettings) {
    if (this.term.options.fontSize !== s.fontSize) {
      this.term.options.fontSize = s.fontSize;
      this.fit();
    }
    if (this.term.options.scrollback !== s.scrollback) this.term.options.scrollback = s.scrollback;
    this.highlighter.setEnabled(s.highlight);
  }

  /**
   * 접속한다. 이미 연결되어 있으면 그 연결을 끊고 지금 `params`로 다시 접속한다.
   * 이전 연결에서 늦게 도착한 출력·종료 알림은 무시한다.
   */
  async connect() {
    const generation = ++this.generation;
    this.cwd = null;
    const current = () => !this.disposed && generation === this.generation;
    if (this.id) {
      sshDisconnect(this.id).catch(() => {});
      this.id = null;
      this.term.writeln("");
    }

    const { target, jump } = this.params;
    const via = jump ? ` (점프 서버 ${jump.username}@${jump.host}:${jump.port} 경유)` : "";
    this.onStatus({ state: "connecting" });
    this.term.writeln(
      `\x1b[90m${target.username}@${target.host}:${target.port}${via} 에 접속하는 중...\x1b[0m`,
    );
    try {
      const id = await withHostKeyCheck(() =>
        sshConnect(
          { ...this.params, cols: this.term.cols, rows: this.term.rows },
          (data) => {
            if (current()) this.term.write(data);
          },
          (event) => {
            if (!current()) return;
            this.id = null;
            const reason = event.error ?? (event.exitStatus != null ? `종료 코드 ${event.exitStatus}` : "");
            this.term.writeln(`\r\n\x1b[90m[연결 종료${reason ? `: ${reason}` : ""}]\x1b[0m`);
            this.onStatus({ state: "closed", exitStatus: event.exitStatus, error: event.error });
          },
        ),
      );
      // 접속하는 동안 창이 닫혔거나 다른 접속을 시작했다면 방금 연 연결을 바로 끊는다.
      if (!current()) {
        sshDisconnect(id).catch(() => {});
        return;
      }
      this.id = id;
      this.onStatus({ state: "connected" });
      // 접속하는 동안 창 크기가 바뀌었을 수 있으니 한 번 맞춰 준다.
      sshResize(this.id, this.term.cols, this.term.rows).catch(() => {});
    } catch (e) {
      if (!current()) return;
      const error = String(e);
      this.term.writeln(`\x1b[31m${error}\x1b[0m`);
      this.onStatus({ state: "closed", exitStatus: null, error });
    }
  }

  dispose() {
    this.disposed = true;
    this.stopSettings();
    this.highlighter.dispose();
    if (this.id) sshDisconnect(this.id).catch(() => {});
    this.id = null;
    this.term.dispose();
  }
}

/** 복사할 글자를 다듬는다: 줄마다 끝 공백을 빼고, 앞뒤의 빈 줄을 뺀다. */
export function tidySelection(text: string) {
  return text
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/^\n+|\n+$/g, "");
}
