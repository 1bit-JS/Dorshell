import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";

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
    this.term.onData((data) => {
      if (this.id) sshWrite(this.id, data).catch(() => {});
    });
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

  focus() {
    this.term.focus();
  }

  fit() {
    if (this.term.element?.isConnected) this.fitAddon.fit();
  }

  async connect() {
    const { target, jump } = this.params;
    const via = jump ? ` (점프 서버 ${jump.username}@${jump.host}:${jump.port} 경유)` : "";
    this.onStatus({ state: "connecting" });
    this.term.writeln(
      `\x1b[90m${target.username}@${target.host}:${target.port}${via} 에 접속하는 중...\x1b[0m`,
    );
    try {
      const id = await sshConnect(
        { ...this.params, cols: this.term.cols, rows: this.term.rows },
        (data) => {
          if (!this.disposed) this.term.write(data);
        },
        (event) => {
          if (this.disposed) return;
          if (event.type === "hostKeyLearned") {
            this.term.writeln(`\x1b[33m${event.host}의 새 호스트 키를 저장했습니다: ${event.fingerprint}\x1b[0m`);
          } else {
            this.id = null;
            const reason = event.error ?? (event.exitStatus != null ? `종료 코드 ${event.exitStatus}` : "");
            this.term.writeln(`\r\n\x1b[90m[연결 종료${reason ? `: ${reason}` : ""}]\x1b[0m`);
            this.onStatus({ state: "closed", exitStatus: event.exitStatus, error: event.error });
          }
        },
      );
      // 접속하는 동안 세션이 닫혔다면 방금 연 연결을 바로 끊는다.
      if (this.disposed) {
        sshDisconnect(id).catch(() => {});
        return;
      }
      this.id = id;
      this.onStatus({ state: "connected" });
      // 접속하는 동안 창 크기가 바뀌었을 수 있으니 한 번 맞춰 준다.
      sshResize(this.id, this.term.cols, this.term.rows).catch(() => {});
    } catch (e) {
      if (this.disposed) return;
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
