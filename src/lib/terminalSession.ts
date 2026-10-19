import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";

import { withHostKeyCheck } from "./hostKeys";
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

  constructor(
    /** 다시 연결하기 전에 바꿀 수 있다 (저장된 비밀번호를 다시 꺼낸 경우 등). */
    public params: ConnectParams,
    private readonly onStatus: (status: SessionStatus) => void,
  ) {
    this.term = new Terminal({
      cursorBlink: true,
      fontFamily: '"Cascadia Mono", Consolas, "D2Coding", monospace',
      fontSize: 14,
      scrollback: 10000,
      theme: { background: "#1e1f22" },
    });
    this.term.loadAddon(this.fitAddon);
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

  fit() {
    if (this.term.element?.isConnected) this.fitAddon.fit();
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
    if (this.id) sshDisconnect(this.id).catch(() => {});
    this.id = null;
    this.term.dispose();
  }
}
