import { useEffect, useRef, useState } from "react";
import { LogicalSize } from "@tauri-apps/api/dpi";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";

import { FilesIcon, PinIcon } from "./components/common/icons";
import { type FilePaneInfo, FilePanel } from "./components/files/FilePanel";
import { TerminalSearch } from "./components/terminal/TerminalSearch";
import { statusClass, statusText } from "./components/terminal/TerminalTabs";
import { TerminalView } from "./components/terminal/TerminalView";
import { TO_POPOUT, type ToPopout, listenHere, requestSnapshot, savePopoutPlace, sendToMain } from "./lib/popout";
import { type SessionStatus, TerminalSession } from "./lib/terminalSession";
import { FONT_DEFAULT, terminalSettings, updateTerminalSettings } from "./lib/terminalSettings";
import "./App.css";

/** 창 밖으로 띄운 터미널 창이 맡은 연결. 주소의 `?popout=창&conn=연결&title=제목&cwd=위치&place=이름`으로 받는다. */
export interface PopoutTarget {
  paneId: string;
  connectionId: string;
  title: string;
  /** 띄울 때의 터미널 위치. 모르면 `null`. */
  cwd: string | null;
  /** 창 위치·크기를 기억하는 이름. */
  place: string;
}

export function popoutTarget(search: string): PopoutTarget | null {
  const query = new URLSearchParams(search);
  const paneId = query.get("popout");
  const connectionId = query.get("conn");
  if (!paneId || !connectionId) return null;
  return { paneId, connectionId, title: query.get("title") ?? "", cwd: query.get("cwd"), place: query.get("place") ?? "" };
}

/**
 * 띄운 창의 터미널. React가 개발 모드에서 효과를 두 번 실행해도 연결을 두 번 넘겨받지 않도록
 * 컴포넌트 밖에서 한 번만 만든다. 이 창은 직접 접속하지 않으므로 접속 정보는 비워 둔다.
 */
function startPopout({ paneId, connectionId, cwd }: PopoutTarget) {
  let status: SessionStatus = { state: "connected" };
  const statusListeners = new Set<(s: SessionStatus) => void>();
  const setStatus = (next: SessionStatus) => {
    status = next;
    statusListeners.forEach((listener) => listener(next));
  };
  const session = new TerminalSession(
    { target: { host: "", port: 0, username: "", auth: { type: "password", password: "" } }, jump: null },
    setStatus,
  );
  // 셸 연동 신호는 이 창의 터미널이 받는다. 이 창의 파일 패널이 따라가고,
  // 되돌린 뒤에도 이어지도록 메인 창에도 전해 준다. 자주 쓰는 명령어는 메인 창이 맡는다.
  session.cwd = cwd;
  const cwdListeners = new Set<(cwd: string) => void>();
  session.onCwd = (cwd) => {
    cwdListeners.forEach((listener) => listener(cwd));
    void sendToMain({ paneId, type: "cwd", cwd });
  };
  session.onCommand = (command, exitCode) => void sendToMain({ paneId, type: "command", command, exitCode });

  const fetchSnapshot = () => requestSnapshot(TO_POPOUT, paneId, () => sendToMain({ paneId, type: "snapshot-request" }));
  let ready: Promise<void> | null = null;
  // 터미널이 화면에 붙어 크기가 정해진 다음 출력을 넘겨받는다.
  // 그사이 연결이 끊겼으면 넘겨받을 출력이 없으니 화면만 가져온다 (끊김 알림은 메인 창이 따로 보낸다).
  const takeOver = () =>
    (ready ??= session
      .takeOutput(connectionId, fetchSnapshot)
      .catch(() => session.takeOutput(null, fetchSnapshot)));

  void listenHere<ToPopout>(TO_POPOUT, (msg) => {
    if (msg.paneId !== paneId) return;
    if (msg.type === "snapshot-request") {
      // 되돌릴 때 메인 창이 이 창의 화면을 가져간다.
      session.snapshot().then(
        (data) => sendToMain({ paneId, type: "snapshot", data }),
        () => sendToMain({ paneId, type: "snapshot", data: null }),
      );
    } else if (msg.type === "status") {
      const next = msg.status;
      if (next.state === "closed") {
        // 연결 종료 알림은 메인 창으로 온다. 이 창 화면에도 똑같이 알린다.
        if (status.state !== "closed") session.closed(next.exitStatus, next.error);
      } else if (next.state === "connecting") {
        // 다시 연결하는 중. 셸이 다시 알려 줄 때까지 현재 폴더를 모른다.
        session.cwd = null;
        setStatus(next);
      } else if (status.state === "connecting" && msg.connectionId) {
        // 메인 창이 다시 연결했다. 새 연결의 출력을 넘겨받고, 그때까지 메인 창이 보낸 출력 뒤에 잇는다.
        const flushed = () =>
          requestSnapshot(TO_POPOUT, paneId, () => sendToMain({ paneId, type: "flush-request" }));
        session.takeOutput(msg.connectionId, flushed).then(
          () => {
            if (status.state === "connecting") setStatus(next);
          },
          () => {},
        );
      }
    } else if (msg.type === "output") {
      // 다시 연결하는 동안 메인 창이 대신 받은 출력 (접속 안내, 서버 인사말).
      session.term.write(typeof msg.data === "string" ? msg.data : Uint8Array.from(msg.data));
    }
  });
  // 창을 닫아도 연결은 끊지 않고 원래 자리로 돌려보낸다. 메인 창이 화면을 가져간 뒤 이 창을 닫는다.
  void getCurrentWebviewWindow().onCloseRequested((e) => {
    e.preventDefault();
    void sendToMain({ paneId, type: "return" });
  });
  return {
    session,
    takeOver,
    status: () => status,
    onStatus: (listener: (s: SessionStatus) => void) => {
      statusListeners.add(listener);
      return () => void statusListeners.delete(listener);
    },
    onCwd: (listener: (cwd: string) => void) => {
      cwdListeners.add(listener);
      return () => void cwdListeners.delete(listener);
    },
  };
}

let started: ReturnType<typeof startPopout> | null = null;

const FILES_HEIGHT_KEY = "popout.files.height";
/** 파일 패널을 켰을 때 터미널에 남겨 둘 최소 높이. */
const TERMINAL_MIN = 160;

function loadFilesHeight() {
  try {
    return Number(localStorage.getItem(FILES_HEIGHT_KEY)) || 280;
  } catch {
    return 280;
  }
}

export function PopoutApp({ target }: { target: PopoutTarget }) {
  started ??= startPopout(target);
  const popout = started;
  const { session, takeOver } = popout;
  const [status, setStatus] = useState(popout.status);
  const [cwd, setCwd] = useState(session.cwd);
  /** 이 창에 붙인 파일 패널. 창마다 따로이고 처음에는 꺼져 있다. */
  const [filesOpen, setFilesOpen] = useState(false);
  const [filesHeight, setFilesHeight] = useState(loadFilesHeight);
  /** 파일 패널을 켜면서 창을 키웠으면 키우기 전 높이. 끌 때 되돌린다. */
  const grownFrom = useRef<number | null>(null);
  const [windowHeight, setWindowHeight] = useState(window.innerHeight);
  useEffect(() => {
    const onResize = () => setWindowHeight(window.innerHeight);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const [error, setError] = useState<string | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  /** 다른 프로그램 위에 띄워 두기 (로그를 보면서 다른 일을 할 때). */
  const [onTop, setOnTop] = useState(false);
  const [fontToast, setFontToast] = useState<number | null>(null);
  const fontToastTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const returnToApp = () => void sendToMain({ paneId: target.paneId, type: "return" });
  /** 다시 연결은 메인 창이 한다 (저장된 비밀번호, 잠금 해제, 호스트 키 확인). */
  const reconnect = () => void sendToMain({ paneId: target.paneId, type: "reconnect" });

  async function toggleOnTop() {
    const next = !onTop;
    try {
      await getCurrentWebviewWindow().setAlwaysOnTop(next);
      setOnTop(next);
    } catch (e) {
      setError(`항상 위에 두기를 바꾸지 못했습니다: ${e}`);
    }
    session.focus();
  }

  useEffect(() => popout.onStatus(setStatus), [popout]);
  useEffect(() => popout.onCwd(setCwd), [popout]);

  // 창을 옮기거나 크기를 바꾸면 기억해 둔다. 다음에 같은 대상을 띄우면 그 자리에서 열린다.
  // 최소화·최대화한 상태는 기억하지 않고, 파일 패널 때문에 키운 높이는 키우기 전 높이로 기억한다.
  useEffect(() => {
    if (!target.place) return;
    const win = getCurrentWebviewWindow();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const save = () => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        try {
          if ((await win.isMinimized()) || (await win.isMaximized())) return;
          const scale = await win.scaleFactor();
          const position = await win.outerPosition();
          const size = await win.innerSize();
          savePopoutPlace(target.place, {
            x: Math.round(position.x / scale),
            y: Math.round(position.y / scale),
            width: Math.round(size.width / scale),
            height: Math.round(grownFrom.current ?? size.height / scale),
          });
        } catch {
          // 위치를 읽지 못하면 이번에는 기억하지 않는다.
        }
      }, 400);
    };
    save();
    const stops = [win.onMoved(save), win.onResized(save)];
    return () => {
      clearTimeout(timer);
      stops.forEach((stop) => void stop.then((unlisten) => unlisten()));
    };
  }, [target.place]);

  const connected = status.state === "connected";
  const filePane: FilePaneInfo = {
    id: target.paneId,
    title: target.title,
    connId: connected ? session.connectionId : null,
    cwd: connected ? cwd : null,
  };

  /** 파일 패널 켜고 끄기. 창이 낮으면 패널이 들어가도록 키우고, 끌 때 원래 높이로 돌린다. */
  async function toggleFiles(open = !filesOpen) {
    setFilesOpen(open);
    const win = getCurrentWebviewWindow();
    const width = window.innerWidth;
    const height = window.innerHeight;
    try {
      if (open) {
        const need = filesHeight + TERMINAL_MIN + 40;
        if (height < need) {
          grownFrom.current = height;
          await win.setSize(new LogicalSize(width, need));
        }
      } else if (grownFrom.current !== null) {
        const from = grownFrom.current;
        grownFrom.current = null;
        await win.setSize(new LogicalSize(width, Math.min(height, from)));
      }
    } catch {
      // 창 크기를 못 바꿔도 패널은 쓸 수 있다.
    }
    if (!open) session.focus();
  }
  const toggleFilesRef = useRef(toggleFiles);
  toggleFilesRef.current = toggleFiles;

  function resizeFiles(height: number) {
    setFilesHeight(height);
    // 직접 높이를 맞췄으면 끌 때 창 높이를 되돌리지 않는다.
    grownFrom.current = null;
    try {
      localStorage.setItem(FILES_HEIGHT_KEY, String(Math.round(height)));
    } catch {
      // 저장하지 못해도 이번에는 유지된다.
    }
  }

  useEffect(() => {
    // TerminalView가 터미널을 붙인 다음 프레임에 넘겨받는다.
    const frame = requestAnimationFrame(() =>
      takeOver().then(
        () => session.focus(),
        (e) => setError(`이 창으로 가져오지 못했습니다: ${e}`),
      ),
    );
    return () => cancelAnimationFrame(frame);
  }, [session, takeOver]);

  // 메인 창과 같은 터미널 단축키: 글꼴 크기(Ctrl+= / Ctrl+- / Ctrl+0, Ctrl+휠), 찾기(Ctrl+Shift+F).
  useEffect(() => {
    const changeFontSize = (next: number) => {
      updateTerminalSettings({ fontSize: next });
      setFontToast(terminalSettings().fontSize);
      clearTimeout(fontToastTimer.current);
      fontToastTimer.current = setTimeout(() => setFontToast(null), 900);
    };
    const onKey = (e: KeyboardEvent) => {
      // 새로 고침하면 이 창의 화면이 처음부터 다시 그려져서 막는다.
      if (e.key === "F5" || (e.ctrlKey && e.code === "KeyR" && !e.altKey)) {
        e.preventDefault();
        return;
      }
      if (e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && e.code === "KeyF") {
        e.preventDefault();
        e.stopPropagation();
        void toggleFilesRef.current();
        return;
      }
      if (!e.ctrlKey || e.altKey || e.metaKey) return;
      const inInput = !!document.activeElement?.matches("input, textarea:not(.xterm-helper-textarea), select");
      const size = terminalSettings().fontSize;
      if (!e.shiftKey && !inInput && ["Equal", "NumpadAdd"].includes(e.code)) changeFontSize(size + 1);
      else if (!e.shiftKey && !inInput && ["Minus", "NumpadSubtract"].includes(e.code)) changeFontSize(size - 1);
      else if (!e.shiftKey && !inInput && ["Digit0", "Numpad0"].includes(e.code)) changeFontSize(FONT_DEFAULT);
      else if (e.shiftKey && e.code === "KeyF") setSearchOpen(true);
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey || !(e.target as Element | null)?.closest?.(".popout-body")) return;
      e.preventDefault();
      changeFontSize(terminalSettings().fontSize + (e.deltaY < 0 ? 1 : -1));
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("wheel", onWheel);
    };
  }, []);

  return (
    <div className="popout workspace">
      <div className="popout-header">
        <span className={`status-dot ${statusClass(status)}`} />
        <span className="popout-title" title={target.title}>
          {target.title}
        </span>
        <button
          type="button"
          className={`popout-pin ${filesOpen ? "on" : ""}`}
          aria-pressed={filesOpen}
          title={`파일 패널 ${filesOpen ? "닫기" : "열기"} (Alt+Shift+F) · 이 창의 서버와 내 PC 사이 파일 전송`}
          onClick={() => void toggleFiles()}
        >
          <FilesIcon />
        </button>
        <button
          type="button"
          className={`popout-pin ${onTop ? "on" : ""}`}
          aria-pressed={onTop}
          title={onTop ? "항상 위에 두기 끄기" : "항상 위에 두기 · 다른 프로그램을 써도 이 창이 위에 보입니다"}
          onClick={() => void toggleOnTop()}
        >
          <PinIcon />
        </button>
        <button
          type="button"
          className="secondary popout-return"
          title="앱 안의 원래 자리로 돌려놓습니다 (창을 닫아도 같습니다)"
          onClick={returnToApp}
        >
          <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
            <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.3" />
            <path d="M10 6.5H6v4M6 10.5l4.5-4.5" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
          </svg>
          <span className="popout-return-label">원래 자리로</span>
        </button>
      </div>
      {error && <div className="popout-error">{error}</div>}
      {status.state === "closed" && (
        <div className={`session-notice ${status.error ? "error" : ""}`}>
          <span>
            {statusText(status)}
            {status.error && `: ${status.error}`}
          </span>
          <button type="button" onClick={reconnect}>
            다시 연결
          </button>
        </div>
      )}
      <div className="popout-body">
        <TerminalView session={session} focused={!searchOpen} />
      </div>
      {searchOpen && (
        <TerminalSearch
          session={session}
          onClose={() => {
            setSearchOpen(false);
            session.focus();
          }}
        />
      )}
      {filesOpen && (
        <FilePanel
          pane={filePane}
          paneInfo={(id) => (id === target.paneId ? filePane : null)}
          height={Math.max(180, Math.min(filesHeight, windowHeight - TERMINAL_MIN))}
          onResize={resizeFiles}
          onClose={() => void toggleFiles(false)}
        />
      )}
      {fontToast !== null && <div className="font-toast">글꼴 {fontToast}</div>}
    </div>
  );
}
