import { readText as readClipboard, writeText as writeClipboard } from "@tauri-apps/plugin-clipboard-manager";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { SerializeAddon } from "@xterm/addon-serialize";
import { WebglAddon } from "@xterm/addon-webgl";
import { Terminal } from "@xterm/xterm";

import { UnreachableError, withHostKeyCheck } from "./hostKeys";
import { LogHighlighter } from "./logHighlight";
import { confirmPaste, pasteMayRun, sanitizePaste } from "./pasteGuard";
import { type TerminalSettings, onTerminalSettings, terminalSettings } from "./terminalSettings";
import { fontFamilyCss, themeById } from "./terminalThemes";
import { type ConnectParams, sshConnect, sshDisconnect, sshRedirect, sshResize, sshWrite } from "./ssh";
import { startLog, stopLog } from "./sessionLog";
import { tr } from "./i18n";

/** 자동 재접속이 진행 중인 상황. */
export interface RetryState {
  /** 몇 번째 시도인지 (1부터). */
  attempt: number;
  /** 다음 시도 시각 (`Date.now()` 기준). 지금 시도하는 중이면 `null`. */
  at: number | null;
  /** 지난 시도가 실패한 이유. */
  lastError: string | null;
}

export type SessionStatus =
  | { state: "connecting" }
  | { state: "connected" }
  | {
      state: "closed";
      exitStatus: number | null;
      error: string | null;
      /** 셸이 끝나지 않았는데 연결이 끊겼다 (네트워크 단절, 서버 응답 없음). */
      lost?: boolean;
      /** 자동으로 다시 연결하는 중이면 그 진행 상황. */
      retry?: RetryState;
    };

/** 접속 결과. `retryable`: 서버까지 가지 못해 실패했다 (잠시 뒤 다시 시도할 만하다). */
export type ConnectOutcome = { ok: true } | { ok: false; error: string; retryable: boolean };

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
  /** 셸이 끝나지 않았는데 연결이 끊겼다 (자동 재접속을 시작한다). */
  onLost: (() => void) | null = null;
  /**
   * 접속하는 동안의 출력을 이 터미널 대신 받는다. 앱 밖으로 띄운 창에서 다시 연결할 때
   * 그 창이 출력을 넘겨받기 전까지(접속 안내, 서버 인사말, 첫 프롬프트) 그 창으로 보낸다.
   */
  outputHook: ((data: string | Uint8Array) => void) | null = null;
  /**
   * 세션 로그를 맡기는 창 ID. 다시 연결해도, 앱 밖으로 띄워도 같은 값이라 같은 파일에 이어 쓴다.
   * `null`이면 기록하지 않는다.
   */
  logKey: string | null = null;
  /** 로그 파일 이름에 쓸 세션 이름. */
  logName = "";
  readonly search = new SearchAddon();
  /** 창 밖으로 띄울 때 화면·스크롤 기록을 옮긴다. */
  private readonly serializer = new SerializeAddon();
  private readonly highlighter: LogHighlighter;
  /** 지금 쓰는 테마 id (바뀌었을 때만 색을 다시 넣는다). */
  private themeId: string;
  /** WebGL 렌더러. 끄거나, 붙이지 못했거나, GPU 컨텍스트를 잃으면 `null` (기본 DOM 렌더러로 그린다). */
  private webgl: WebglAddon | null = null;
  /** 마지막으로 본 GPU 렌더링 설정. 설정이 꺼짐→켜짐으로 바뀔 때만 다시 붙인다. */
  private gpuSetting = terminalSettings().gpu;
  /**
   * 붙이지 못했거나 컨텍스트를 잃었다. 다른 설정이 바뀌거나 창을 옮길 때마다 다시 붙이면
   * 컨텍스트 한도를 넘은 창끼리 서로 빼앗는 일이 생기므로, 설정을 껐다 켤 때까지 기본 렌더러로 둔다.
   */
  private gpuFailed = false;
  private readonly stopSettings: () => void;
  /** 마지막으로 알린 상태. */
  private current: SessionStatus = { state: "connecting" };

  constructor(
    /** 다시 연결하기 전에 바꿀 수 있다 (저장된 비밀번호를 다시 꺼낸 경우 등). */
    public params: ConnectParams,
    private readonly notify: (status: SessionStatus) => void,
  ) {
    const settings = terminalSettings();
    const theme = themeById(settings.theme);
    this.themeId = settings.theme;
    this.term = new Terminal({
      cursorBlink: true,
      fontFamily: fontFamilyCss(settings.fontFamily),
      fontSize: settings.fontSize,
      scrollback: settings.scrollback,
      theme: theme.colors,
      minimumContrastRatio: theme.minimumContrastRatio ?? 1,
      // 로그 강조와 검색 결과 표시는 장식(decoration) API를 쓴다.
      allowProposedApi: true,
    });
    this.term.loadAddon(this.fitAddon);
    this.term.loadAddon(this.search);
    this.term.loadAddon(this.serializer);
    this.highlighter = new LogHighlighter(this.term, theme.highlight);
    this.highlighter.setEnabled(settings.highlight);
    this.stopSettings = onTerminalSettings((s) => this.applySettings(s));
    // 셸 연동: 명령이 끝날 때마다 `ESC ] 1337 ; SshProjectCommand=<연결 ID>;<종료 코드>;<명령 base64> ESC \`
    // 로그 파일 내용 등 화면에 찍히는 글자로 가짜 명령을 넣지 못하게, 이 연결의 ID가 맞는 신호만 받는다.
    this.term.parser.registerOscHandler(1337, (data) => {
      const match = /^SshProjectCommand=([^;]*);(\d+);([A-Za-z0-9+/=]*)$/.exec(data);
      if (!match) return false;
      if (match[1] !== this.id) return true;
      try {
        const bytes = Uint8Array.from(atob(match[3]), (c) => c.charCodeAt(0));
        this.onCommand?.(new TextDecoder().decode(bytes), Number(match[2]));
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
        this.reportCwd(path);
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
    // WebGL 렌더러는 터미널을 DOM에 연 뒤에만 붙일 수 있다.
    if (!this.gpuFailed) this.useGpu(this.gpuSetting);
    this.fit();
  }

  /** 지금 WebGL(GPU)로 그리는지. */
  get gpuRendering() {
    return this.webgl !== null;
  }

  /**
   * WebGL 렌더러를 붙이거나 뗀다. 붙이지 못하면 기본 렌더러로 그린다.
   * 창이 많으면 브라우저가 오래된 WebGL 컨텍스트부터 거둬 가는데(16개 안팎), 그러면 그 창만 기본 렌더러로 돌아간다.
   */
  private useGpu(enabled: boolean) {
    if (!enabled) {
      this.webgl?.dispose();
      this.webgl = null;
      return;
    }
    if (this.webgl || !this.term.element || this.disposed) return;
    try {
      const addon = new WebglAddon();
      addon.onContextLoss(() => {
        if (this.webgl !== addon) return;
        this.webgl = null;
        this.gpuFailed = true;
        addon.dispose();
      });
      this.term.loadAddon(addon);
      this.webgl = addon;
    } catch {
      // WebGL2를 쓸 수 없는 환경: 기본 렌더러로 그린다.
      this.webgl = null;
      this.gpuFailed = true;
    }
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
    await this.pasteGuarded(text);
  }

  /** 제어 문자를 지우고, 줄바꿈이 바로 실행될 수 있으면 물어본 뒤에 붙여 넣는다. */
  async pasteGuarded(raw: string) {
    const text = sanitizePaste(raw);
    if (!text) return this.term.focus();
    const broadcast = this.onInput !== null;
    if (pasteMayRun(text, this.term.modes.bracketedPasteMode, broadcast) && !(await confirmPaste({ text, broadcast }))) {
      return this.term.focus();
    }
    if (this.disposed) return;
    this.term.paste(text);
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
    if (this.themeId !== s.theme) {
      this.themeId = s.theme;
      const theme = themeById(s.theme);
      // 렌더러(WebGL 포함)가 글자를 새 색으로 다시 그린다.
      this.term.options.theme = theme.colors;
      this.term.options.minimumContrastRatio = theme.minimumContrastRatio ?? 1;
      this.highlighter.setColors(theme.highlight);
    }
    const fontFamily = fontFamilyCss(s.fontFamily);
    if (this.term.options.fontFamily !== fontFamily || this.term.options.fontSize !== s.fontSize) {
      this.term.options.fontFamily = fontFamily;
      this.term.options.fontSize = s.fontSize;
      this.fit();
    }
    if (this.term.options.scrollback !== s.scrollback) this.term.options.scrollback = s.scrollback;
    this.highlighter.setEnabled(s.highlight);
    // 설정을 바꿨을 때만: 끄면 떼고, 켜면 다시 붙인다 (컨텍스트를 잃었던 창도 이때 다시 시도한다).
    if (s.gpu !== this.gpuSetting) {
      this.gpuSetting = s.gpu;
      this.gpuFailed = false;
      this.useGpu(s.gpu);
    }
  }

  private onStatus(status: SessionStatus) {
    this.current = status;
    this.notify(status);
  }

  get status() {
    return this.current;
  }

  /** 끊긴 창의 자동 재접속 진행 상황을 바꾼다. `error`를 주면 끊긴 이유도 바꾼다 (재접속을 그만둔 이유). */
  setRetry(retry: RetryState | null, error?: string) {
    const status = this.current;
    if (status.state !== "closed") return;
    const { retry: _old, ...rest } = status;
    this.onStatus({ ...rest, ...(retry ? { retry } : {}), ...(error !== undefined ? { error } : {}) });
  }

  /**
   * 접속한다. 이미 연결되어 있으면 그 연결을 끊고 지금 `params`로 다시 접속한다.
   * 이전 연결에서 늦게 도착한 출력·종료 알림은 무시한다.
   *
   * `auto`(자동 재접속)면 아무것도 묻지 않는다: 서버가 인증 코드를 묻거나 호스트 키를 확인해야 하면 실패로 끝난다.
   * 실패해도 화면과 상태는 그대로 두고(끊긴 채) 결과만 돌려준다.
   */
  async connect({ auto = false }: { auto?: boolean } = {}): Promise<ConnectOutcome> {
    const generation = ++this.generation;
    this.cwd = null;
    const current = () => !this.disposed && generation === this.generation;
    if (this.id) {
      sshDisconnect(this.id).catch(() => {});
      this.id = null;
      this.output("\r\n");
    }

    const { target, jumps } = this.params;
    const via =
      jumps.length > 0
        ? tr(" (점프 서버 {{servers}} 경유)", { servers: jumps.map((j) => `${j.username}@${j.host}:${j.port}`).join(" → ") })
        : "";
    if (!auto) {
      this.onStatus({ state: "connecting" });
      this.output(tr("\u001b[90m{{username}}@{{host}}:{{port}}{{via}} 에 접속하는 중...\u001b[0m\r\n", { username: target.username, host: target.host, port: target.port, via }));
    }
    try {
      const id = await withHostKeyCheck(
        () =>
          sshConnect(
            { ...this.params, cols: this.term.cols, rows: this.term.rows, interactive: !auto, logKey: this.logKey },
            (data) => {
              if (current()) this.output(data);
            },
            (event) => {
              if (current()) this.closed(event.exitStatus, event.error, event.lost);
            },
          ),
        { ask: !auto },
      );
      // 접속하는 동안 창이 닫혔거나 다른 접속을 시작했다면 방금 연 연결을 바로 끊는다.
      if (!current()) {
        sshDisconnect(id).catch(() => {});
        return { ok: false, error: "", retryable: false };
      }
      this.id = id;
      this.onStatus({ state: "connected" });
      // 접속하는 동안 창 크기가 바뀌었을 수 있으니 한 번 맞춰 준다.
      sshResize(this.id, this.term.cols, this.term.rows).catch(() => {});
      return { ok: true };
    } catch (e) {
      const error = String(e);
      if (current() && !auto) {
        this.output(`\x1b[31m${error}\x1b[0m\r\n`);
        this.onStatus({ state: "closed", exitStatus: null, error });
      }
      return { ok: false, error, retryable: e instanceof UnreachableError };
    }
  }

  /**
   * 이 창의 셸 출력을 파일로 기록하기 시작한다. 시작·중지·오류 알림은 터미널 밖(`LogToast`)에 띄운다.
   * 터미널에 글자로 쓰면 셸 프롬프트와 입력 위치가 어긋난다.
   */
  async startLog() {
    if (this.logKey) await startLog(this.logKey, this.logName);
  }

  stopLog() {
    if (this.logKey) stopLog(this.logKey).catch(() => {});
  }

  private output(data: string | Uint8Array) {
    if (this.outputHook) this.outputHook(data);
    else this.term.write(data);
  }

  /** 현재 폴더가 바뀌었으면 알린다. 셸 연동 신호(OSC 7)나, 띄운 창이 대신 받은 신호로 불린다. */
  reportCwd(path: string) {
    if (path === this.cwd) return;
    this.cwd = path;
    this.onCwd?.(path);
  }

  /**
   * 연결이 끝났다. 화면에 알리고 상태를 바꾼다. 띄운 창은 연결 종료 알림을 메인 창을 거쳐 받으므로
   * 그때도 이것을 부른다.
   */
  closed(exitStatus: number | null, error: string | null, lost = false) {
    this.id = null;
    const reason = error ?? (exitStatus != null ? tr("종료 코드 {{exitStatus}}", { exitStatus }) : "");
    const value = reason ? `: ${reason}` : "";
    this.term.writeln(
      lost
        ? tr("\r\n\u001b[90m[연결이 끊겼습니다{{value}}]\u001b[0m", { value })
        : tr("\r\n\u001b[90m[연결 종료{{value}}]\u001b[0m", { value }),
    );
    this.onStatus({ state: "closed", exitStatus, error, lost });
    if (lost) this.onLost?.();
  }

  /**
   * 다른 창이 보여 주던 이 연결을 이 터미널로 가져온다 (창 밖으로 띄우기·되돌리기).
   * 서버 출력이 이 창으로 오게 바꾼 다음, 그때까지의 화면을 `fetchSnapshot`으로 받아 그리고
   * 그사이 온 출력을 이어 붙인다. 화면을 못 받으면(`null`) 지금 화면에 이어 붙인다.
   * 연결이 이미 끊겼으면(`connectionId`가 `null`) 화면만 가져온다.
   */
  async takeOutput(connectionId: string | null, fetchSnapshot: () => Promise<string | null>) {
    // 같은 연결이라 접속 차수는 그대로 둔다 (올리면 이 연결의 종료 알림을 버리게 된다).
    const generation = this.generation;
    const current = () => !this.disposed && generation === this.generation;
    let queue: Uint8Array[] | null = [];
    if (connectionId) {
      await sshRedirect(connectionId, (data) => {
        if (!current()) return;
        if (queue) queue.push(data);
        else this.term.write(data);
      });
      this.id = connectionId;
    }
    let snapshot: string | null = null;
    try {
      snapshot = await fetchSnapshot();
    } finally {
      if (current()) {
        if (snapshot !== null) {
          this.term.reset();
          this.term.write(snapshot);
        }
        for (const data of queue) this.term.write(data);
      }
      queue = null;
    }
    // 서버의 터미널 크기를 이 창 크기로 맞춘다 (크기가 그대로면 resize 알림이 오지 않는다).
    if (current() && connectionId) sshResize(connectionId, this.term.cols, this.term.rows).catch(() => {});
  }

  /** 지금 화면과 스크롤 기록을 글자(이스케이프 포함)로. 아직 그리지 않은 출력까지 반영한다. */
  async snapshot() {
    await new Promise<void>((resolve) => this.term.write("", resolve));
    return this.serializer.serialize({ scrollback: this.term.options.scrollback });
  }

  /** 연결은 두고 이 터미널만 없앤다 (다른 창이 연결을 넘겨받은 뒤). */
  release() {
    this.id = null;
    this.dispose();
  }

  dispose() {
    this.disposed = true;
    this.stopSettings();
    this.highlighter.dispose();
    this.webgl = null;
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
