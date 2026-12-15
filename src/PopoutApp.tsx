import { useEffect, useRef, useState } from "react";
import { LogicalSize } from "@tauri-apps/api/dpi";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";

import { BroadcastIcon, FilesIcon, PinIcon, ReturnIcon, TileIcon } from "./components/common/icons";
import { type FilePaneInfo, FilePanel } from "./components/files/FilePanel";
import { type PaneInfo, PaneLayoutView } from "./components/terminal/PaneLayoutView";
import { TerminalSearch } from "./components/terminal/TerminalSearch";
import { statusClass } from "./components/terminal/TerminalTabs";
import { useDockDrag } from "./components/terminal/useDockDrag";
import {
  type Direction,
  type DropSide,
  type Layout,
  insertBeside,
  neighborPane,
  paneIds,
  paneLayout,
  removePane,
  setRatio,
} from "./lib/paneLayout";
import {
  type PopoutPaneSpec,
  type PopoutSpec,
  TO_POPOUT,
  type ToPopout,
  listenHere,
  requestSnapshot,
  savePopoutPlace,
  sendToMain,
} from "./lib/popout";
import { PasteConfirmDialog } from "./components/terminal/PasteConfirmDialog";
import { LogBadge } from "./components/terminal/LogBadge";
import { type SessionStatus, TerminalSession } from "./lib/terminalSession";
import { FONT_DEFAULT, terminalSettings, updateTerminalSettings } from "./lib/terminalSettings";
import "./App.css";
import { tr } from "./lib/i18n";

/**
 * 띄운 창의 터미널 하나. 이 창은 직접 접속하지 않으므로 접속 정보는 비워 둔다.
 * 연결 상태·다시 연결은 메인 창이 맡고, 이 창에는 그 결과만 알려 온다.
 */
function startPane({ id: paneId, connectionId, cwd, status: initial, title }: PopoutPaneSpec) {
  let status: SessionStatus = initial;
  /** 다시 연결된 출력을 넘겨받는 중에 또 끊기면, 넘겨받은 뒤 연결됨으로 바꾸지 않는다. */
  let takeovers = 0;
  const statusListeners = new Set<(s: SessionStatus) => void>();
  const setStatus = (next: SessionStatus) => {
    status = next;
    statusListeners.forEach((listener) => listener(next));
  };
  const session = new TerminalSession(
    { target: { host: "", port: 0, username: "", auth: { type: "password", password: "" } }, jumps: [], tunnels: [] },
    setStatus,
  );
  // 세션 로그는 메인 창과 같은 창 ID로 맡겨 둔다 (기록 시작·중지를 이 창에서도 할 수 있다).
  session.logKey = paneId;
  session.logName = title;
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
  // 끊긴 창이거나 그사이 연결이 끊겼으면 넘겨받을 출력이 없으니 화면만 가져온다 (끊김 알림은 메인 창이 따로 보낸다).
  const takeOver = () =>
    (ready ??= session
      .takeOutput(connectionId, fetchSnapshot)
      .catch(() => session.takeOutput(null, fetchSnapshot)));

  function handle(msg: ToPopout) {
    if (msg.type === "snapshot-request") {
      // 되돌릴 때 메인 창이 이 창의 화면을 가져간다.
      session.snapshot().then(
        (data) => sendToMain({ paneId, type: "snapshot", data }),
        () => sendToMain({ paneId, type: "snapshot", data: null }),
      );
    } else if (msg.type === "status") {
      const next = msg.status;
      if (next.state === "closed") {
        takeovers++;
        if (next.lost) session.cwd = null;
        // 연결 종료 알림은 메인 창으로 온다. 이 창 화면에도 똑같이 알린다.
        // 이미 끊긴 뒤에 오는 것은 자동 재접속 진행 상황이다.
        if (status.state !== "closed") session.closed(next.exitStatus, next.error, next.lost);
        else setStatus(next);
      } else if (next.state === "connecting") {
        // 다시 연결하는 중. 셸이 다시 알려 줄 때까지 현재 폴더를 모른다.
        session.cwd = null;
        setStatus(next);
      } else if (status.state !== "connected" && msg.connectionId) {
        // 메인 창이 다시 연결했다 (직접 또는 자동으로). 새 연결의 출력을 넘겨받고,
        // 그때까지 메인 창이 보낸 출력 뒤에 잇는다.
        const token = ++takeovers;
        const flushed = () =>
          requestSnapshot(TO_POPOUT, paneId, () => sendToMain({ paneId, type: "flush-request" }));
        session.takeOutput(msg.connectionId, flushed).then(
          () => {
            if (token === takeovers) setStatus(next);
          },
          () => {},
        );
      }
    } else if (msg.type === "output") {
      // 다시 연결하는 동안 메인 창이 대신 받은 출력 (접속 안내, 서버 인사말).
      session.term.write(typeof msg.data === "string" ? msg.data : Uint8Array.from(msg.data));
    }
  }

  return {
    id: paneId,
    session,
    takeOver,
    handle,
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

type PopPane = ReturnType<typeof startPane>;

/** 원래 자리로 돌려놓아 달라고 메인 창에 알린다. 메인 창이 화면을 가져간 뒤 이 창을 닫는다. */
function requestReturn(spec: PopoutSpec) {
  return spec.kind === "tab"
    ? sendToMain({ type: "return-tab", tabId: spec.key })
    : sendToMain({ paneId: spec.key, type: "return" });
}

/**
 * 띄운 창의 터미널들. React가 개발 모드에서 효과를 두 번 실행해도 연결을 두 번 넘겨받지 않도록
 * 컴포넌트 밖에서 한 번만 만든다.
 */
function startWindow(spec: PopoutSpec) {
  const panes = new Map<string, PopPane>(spec.panes.map((p) => [p.id, startPane(p)]));
  void listenHere<ToPopout>(TO_POPOUT, (msg) => {
    if (msg.paneId) panes.get(msg.paneId)?.handle(msg);
  });
  // 창을 닫아도 연결은 끊지 않고 원래 자리로 돌려보낸다.
  void getCurrentWebviewWindow().onCloseRequested((e) => {
    e.preventDefault();
    void requestReturn(spec);
  });
  return panes;
}

let started: Map<string, PopPane> | null = null;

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

export function PopoutApp({ spec }: { spec: PopoutSpec }) {
  started ??= startWindow(spec);
  const panes = started;
  const infos = new Map(spec.panes.map((p) => [p.id, p]));
  const [layout, setLayout] = useState<Layout>(spec.layout);
  const [activeId, setActiveId] = useState(spec.activePaneId);
  /** 동기 입력: 한 창에 친 내용을 이 창의 다른 창에도 보낸다. */
  const [broadcast, setBroadcast] = useState(spec.broadcast);
  const [excluded, setExcluded] = useState<string[]>(spec.broadcastExcluded);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const activeRef = useRef(activeId);
  activeRef.current = activeId;
  const active = panes.get(activeId) ?? panes.values().next().value!;
  const session = active.session;
  const status = active.status();
  // 창마다의 상태·현재 폴더가 바뀌면 다시 그린다.
  const [, setTick] = useState(0);
  useEffect(() => {
    const redraw = () => setTick((n) => n + 1);
    const stops = [...panes.values()].flatMap((p) => [p.onStatus(redraw), p.onCwd(redraw)]);
    return () => stops.forEach((stop) => stop());
  }, [panes]);

  /** 이 창에 붙인 파일 패널. 창마다 따로이고 처음에는 꺼져 있다. 탭이면 고른 창을 따라간다. */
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
  /** 지금 띄워 둔 창 수. 2개 이상이면 모으기 단추를 보여 준다. */
  const [popoutCount, setPopoutCount] = useState(1);
  const label = getCurrentWebviewWindow().label;
  useEffect(() => {
    const stop = listenHere<ToPopout>(TO_POPOUT, (msg) => {
      if (msg.type === "popouts") setPopoutCount(msg.count);
    });
    void sendToMain({ type: "popouts-request", label });
    return () => void stop.then((unlisten) => unlisten());
  }, [label]);
  const [fontToast, setFontToast] = useState<number | null>(null);
  const fontToastTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const returnToApp = () => void requestReturn(spec);
  /** 다시 연결은 메인 창이 한다 (저장된 비밀번호, 잠금 해제, 호스트 키 확인). */
  const reconnect = (paneId: string) => void sendToMain({ paneId, type: "reconnect" });
  const cancelRetry = (paneId: string) => void sendToMain({ paneId, type: "cancel-reconnect" });

  // 탭을 통째로 띄웠으면 배치·고른 창·동기 입력을 메인 창에도 알려 둔다 (되돌릴 때 그대로 쓴다).
  useEffect(() => {
    if (spec.kind !== "tab") return;
    const timer = setTimeout(
      () =>
        void sendToMain({
          type: "layout",
          tabId: spec.key,
          layout,
          activePaneId: activeId,
          broadcast,
          broadcastExcluded: excluded,
        }),
      200,
    );
    return () => clearTimeout(timer);
  }, [spec, layout, activeId, broadcast, excluded]);

  // 동기 입력: 켜져 있으면 함께 받는 창에 친 내용을 그 창들 모두에 보낸다 (뺀 창은 따로 입력).
  const ids = paneIds(layout).filter((id) => panes.has(id));
  const members = broadcast && ids.length > 1 ? ids.filter((id) => !excluded.includes(id)) : [];
  const membersKey = members.join(",");
  useEffect(() => {
    const list = membersKey ? membersKey.split(",") : [];
    for (const pane of panes.values()) {
      pane.session.onInput =
        list.length > 1 && list.includes(pane.id)
          ? (data) => list.forEach((id) => panes.get(id)?.session.send(data))
          : null;
    }
  }, [panes, membersKey]);

  function toggleBroadcast() {
    if (ids.length < 2) return;
    setBroadcast((on) => !on);
    setExcluded([]);
  }

  function toggleBroadcastPane(id: string) {
    setExcluded((list) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]));
  }

  /** 창을 닫는다. 연결을 끊는 것은 메인 창이 하고(탭 배치에서도 뺀다), 이 창에서는 터미널만 없앤다. */
  function closePane(id: string) {
    const next = removePane(layoutRef.current, id);
    void sendToMain({ paneId: id, type: "close-pane" });
    // 마지막 창이면 메인 창이 이 창을 닫는다.
    if (!next) return;
    const order = paneIds(layoutRef.current);
    const remaining = paneIds(next);
    if (activeRef.current === id) setActiveId(remaining[Math.min(order.indexOf(id), remaining.length - 1)]);
    setLayout(next);
    setExcluded((list) => list.filter((x) => x !== id));
    panes.get(id)?.session.release();
  }

  /** 창을 다른 창 옆으로 옮긴다 (이 창 안에서 배치 바꾸기). */
  function movePane(id: string, target: string, side: DropSide) {
    if (id === target) return;
    const rest = removePane(layoutRef.current, id);
    const next = rest && insertBeside(rest, [target], paneLayout(id), side);
    if (!next) return;
    setLayout(next);
    setActiveId(id);
  }

  function moveFocus(dir: Direction) {
    const next = neighborPane(layoutRef.current, activeRef.current, dir);
    if (next) setActiveId(next);
  }

  const dock = useDockDrag({
    canDropOnPane: (source, paneId) => source.kind === "pane" && source.paneId !== paneId,
    onHoverTab: () => {},
    onDrop: (source, target) => {
      if (source.kind === "pane" && target.kind === "pane") movePane(source.paneId, target.paneId, target.side);
    },
    label: (source) => (source.kind === "tab" ? "" : (infos.get(source.paneId)?.title ?? "")),
  });

  async function toggleOnTop() {
    const next = !onTop;
    try {
      await getCurrentWebviewWindow().setAlwaysOnTop(next);
      setOnTop(next);
    } catch (e) {
      setError(tr("항상 위에 두기를 바꾸지 못했습니다: {{e}}", { e }));
    }
    session.focus();
  }

  // 창을 옮기거나 크기를 바꾸면 기억해 둔다. 다음에 같은 대상을 띄우면 그 자리에서 열린다.
  // 최소화·최대화한 상태는 기억하지 않고, 파일 패널 때문에 키운 높이는 키우기 전 높이로 기억한다.
  useEffect(() => {
    if (!spec.place) return;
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
          savePopoutPlace(spec.place, {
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
  }, [spec.place]);

  const filePane = (pane: PopPane): FilePaneInfo => {
    const connected = pane.status().state === "connected";
    return {
      id: pane.id,
      title: infos.get(pane.id)?.title ?? "",
      connId: connected ? pane.session.connectionId : null,
      cwd: connected ? pane.session.cwd : null,
    };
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
  // 단축키 처리기는 한 번만 등록하므로 최신 함수를 ref로 본다.
  const actionsRef = useRef({ toggleBroadcast, closePane, moveFocus });
  actionsRef.current = { toggleBroadcast, closePane, moveFocus };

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
    // 창들이 터미널을 붙인 다음 프레임에 넘겨받는다.
    const frame = requestAnimationFrame(() => {
      for (const pane of panes.values()) {
        pane.takeOver().then(
          () => {
            if (pane.id === spec.activePaneId) pane.session.focus();
          },
          (e) => setError(tr("이 창으로 가져오지 못했습니다: {{e}}", { e })),
        );
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [panes, spec.activePaneId]);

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
      // 창 단축키 (메인 창과 같다): 동기 입력 Alt+Shift+I, 창 닫기 Ctrl+Shift+W, 창 사이 이동 Alt+방향키.
      const arrows: Record<string, Direction> = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down" };
      const paneKey =
        e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && e.code === "KeyI"
          ? () => actionsRef.current.toggleBroadcast()
          : e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && e.code === "KeyW"
            ? () => actionsRef.current.closePane(activeRef.current)
            : e.altKey && !e.shiftKey && !e.ctrlKey && !e.metaKey && arrows[e.key]
              ? () => actionsRef.current.moveFocus(arrows[e.key])
              : null;
      if (paneKey) {
        e.preventDefault();
        e.stopPropagation();
        if (!document.querySelector(".modal")) paneKey();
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

  const views = new Map<string, PaneInfo>(
    paneIds(layout)
      .filter((id) => panes.has(id))
      .map((id) => {
        const info = infos.get(id);
        const pane = panes.get(id)!;
        return [
          id,
          {
            id,
            title: info?.title ?? "",
            tooltip: info?.tooltip ?? "",
            session: pane.session,
            status: pane.status(),
            broadcast: broadcast && ids.length > 1 ? !excluded.includes(id) : undefined,
          },
        ];
      }),
  );
  const count = views.size;
  // 탭을 통째로 띄웠으면 제목도 메인 창 탭처럼 "고른 창 +나머지 수"로 (창을 닫으면 바뀐다).
  const activeTitle = infos.get(active.id)?.title ?? "";
  const title = spec.kind === "tab" ? (count > 1 ? `${activeTitle} +${count - 1}` : activeTitle) : spec.title;
  useEffect(() => {
    void getCurrentWebviewWindow()
      .setTitle(`${title} - Dorshell`)
      .catch(() => {});
  }, [title]);

  return (
    <div className="popout workspace">
      <div className="popout-header">
        <span className={`status-dot ${statusClass(status)}`} />
        <span className="popout-title" title={title}>
          {title}
          {count > 1 && <span className="hint">{" "}{tr("· 창 {{count}}개", { count })}</span>}
          <LogBadge keys={[...views.keys()]} />
        </span>
        {count > 1 && (
          <button
            type="button"
            className={`popout-pin ${broadcast ? "on broadcast" : ""}`}
            aria-pressed={broadcast}
            title={tr("동기 입력 {{value}} (Alt+Shift+I) · 이 창의 모든 창에 같은 내용을 입력", { value: broadcast ? tr("끄기") : tr("켜기") })}
            onClick={() => {
              toggleBroadcast();
              session.focus();
            }}
          >
            <BroadcastIcon />
          </button>
        )}
        {popoutCount > 1 && (
          <button
            type="button"
            className="popout-pin"
            title={tr("띄운 창 하나로 모으기 · 띄운 창 {{popoutCount}}개를 이 창 자리 근처에 분할 창 하나로 묶습니다", { popoutCount })}
            onClick={() => void sendToMain({ type: "merge", label })}
          >
            <TileIcon />
          </button>
        )}
        <button
          type="button"
          className={`popout-pin ${filesOpen ? "on" : ""}`}
          aria-pressed={filesOpen}
          title={tr("파일 패널 {{value}} (Alt+Shift+F) · {{value2}} 서버와 내 PC 사이 파일 전송", { value: filesOpen ? tr("닫기") : tr("열기"), value2: count > 1 ? tr("고른 창의") : tr("이 창의") })}
          onClick={() => void toggleFiles()}
        >
          <FilesIcon />
        </button>
        <button
          type="button"
          className={`popout-pin ${onTop ? "on" : ""}`}
          aria-pressed={onTop}
          title={onTop ? tr("항상 위에 두기 끄기") : tr("항상 위에 두기 · 다른 프로그램을 써도 이 창이 위에 보입니다")}
          onClick={() => void toggleOnTop()}
        >
          <PinIcon />
        </button>
        <button
          type="button"
          className="secondary popout-return"
          title={tr("앱 안의 원래 자리로 돌려놓습니다 (창을 닫아도 같습니다)")}
          onClick={returnToApp}
        >
          <ReturnIcon />
          <span className="popout-return-label">{tr("원래 자리로")}</span>
        </button>
      </div>
      {error && <div className="popout-error">{error}</div>}
      <div className="popout-body">
        <PaneLayoutView
          layout={layout}
          panes={views}
          activePaneId={active.id}
          onFocusPane={setActiveId}
          onReconnect={reconnect}
          onCancelRetry={cancelRetry}
          onResize={(path, ratio) => setLayout((l) => setRatio(l, path, ratio))}
          onClosePane={closePane}
          onToggleBroadcast={toggleBroadcastPane}
          onHeaderPointerDown={(paneId, e) => dock.begin(e, { kind: "pane", paneId })}
        />
      </div>
      {dock.overlay}
      {searchOpen && (
        <TerminalSearch
          key={active.id}
          session={session}
          onClose={() => {
            setSearchOpen(false);
            session.focus();
          }}
        />
      )}
      {filesOpen && (
        <FilePanel
          pane={filePane(active)}
          paneInfo={(id) => {
            const pane = panes.get(id);
            return pane ? filePane(pane) : null;
          }}
          height={Math.max(180, Math.min(filesHeight, windowHeight - TERMINAL_MIN))}
          onResize={resizeFiles}
          onClose={() => void toggleFiles(false)}
        />
      )}
      {fontToast !== null && <div className="font-toast">{tr("글꼴 {{fontToast}}", { fontToast })}</div>}
      <PasteConfirmDialog />
    </div>
  );
}
