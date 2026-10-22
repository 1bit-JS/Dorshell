import { useEffect, useRef, useState } from "react";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";

import { PinIcon } from "./components/common/icons";
import { TerminalSearch } from "./components/terminal/TerminalSearch";
import { statusClass, statusText } from "./components/terminal/TerminalTabs";
import { TerminalView } from "./components/terminal/TerminalView";
import { TO_POPOUT, type ToPopout, listenHere, requestSnapshot, sendToMain } from "./lib/popout";
import { type SessionStatus, TerminalSession } from "./lib/terminalSession";
import { FONT_DEFAULT, terminalSettings, updateTerminalSettings } from "./lib/terminalSettings";
import "./App.css";

/** 창 밖으로 띄운 터미널 창이 맡은 연결. 주소의 `?popout=창&conn=연결&title=제목`으로 받는다. */
export interface PopoutTarget {
  paneId: string;
  connectionId: string;
  title: string;
}

export function popoutTarget(search: string): PopoutTarget | null {
  const query = new URLSearchParams(search);
  const paneId = query.get("popout");
  const connectionId = query.get("conn");
  if (!paneId || !connectionId) return null;
  return { paneId, connectionId, title: query.get("title") ?? "" };
}

/**
 * 띄운 창의 터미널. React가 개발 모드에서 효과를 두 번 실행해도 연결을 두 번 넘겨받지 않도록
 * 컴포넌트 밖에서 한 번만 만든다. 이 창은 직접 접속하지 않으므로 접속 정보는 비워 둔다.
 */
function startPopout({ paneId, connectionId }: PopoutTarget) {
  let status: SessionStatus = { state: "connected" };
  const statusListeners = new Set<(s: SessionStatus) => void>();
  const session = new TerminalSession(
    { target: { host: "", port: 0, username: "", auth: { type: "password", password: "" } }, jump: null },
    (next) => {
      status = next;
      statusListeners.forEach((listener) => listener(next));
    },
  );
  // 셸 연동 신호는 이 창의 터미널이 받는다. cd 따라가기와 자주 쓰는 명령어는 메인 창이 맡으니 전해 준다.
  session.onCwd = (cwd) => void sendToMain({ paneId, type: "cwd", cwd });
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
    } else if (msg.type === "status" && msg.status.state === "closed" && status.state !== "closed") {
      // 연결 종료 알림은 메인 창으로 온다. 이 창 화면에도 똑같이 알린다.
      session.closed(msg.status.exitStatus, msg.status.error);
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
  };
}

let started: ReturnType<typeof startPopout> | null = null;

export function PopoutApp({ target }: { target: PopoutTarget }) {
  started ??= startPopout(target);
  const popout = started;
  const { session, takeOver } = popout;
  const [status, setStatus] = useState(popout.status);
  const [error, setError] = useState<string | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  /** 다른 프로그램 위에 띄워 두기 (로그를 보면서 다른 일을 할 때). */
  const [onTop, setOnTop] = useState(false);
  const [fontToast, setFontToast] = useState<number | null>(null);
  const fontToastTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const returnToApp = () => void sendToMain({ paneId: target.paneId, type: "return" });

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
          <span className="hint">원래 자리로 돌려놓으면 다시 연결할 수 있습니다</span>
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
      {fontToast !== null && <div className="font-toast">글꼴 {fontToast}</div>}
    </div>
  );
}
