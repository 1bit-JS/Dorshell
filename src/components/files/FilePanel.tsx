import { getCurrentWebview } from "@tauri-apps/api/webview";
import { readText as readClipboard } from "@tauri-apps/plugin-clipboard-manager";
import { type PointerEvent as ReactPointerEvent, useCallback, useEffect, useRef, useState } from "react";

import {
  type FileEntry,
  type IntegrationStatus,
  type Listing,
  type Side,
  type TransferInfo,
  cancelTransfer,
  clearTransfers,
  dirName,
  downloadFiles,
  installIntegration,
  integrationStatus,
  joinPath,
  listTransfers,
  localHome,
  localList,
  localMkdir,
  localRemove,
  localRename,
  localReveal,
  onTransfer,
  remoteChmod,
  remoteList,
  remoteMkdir,
  remoteRemove,
  remoteRename,
  removeIntegration,
  resolveTransfer,
  retryTransfer,
  uploadFiles,
} from "../../lib/files";
import { FollowIcon } from "../common/icons";
import { EditorDialog, type EditorTarget } from "../editor/EditorDialog";
import { type BrowserRequest, FileBrowser } from "./FileBrowser";
import { ConflictDialog, DeleteDialog, NameDialog, PermissionsDialog } from "./FileDialogs";
import { TransferList } from "./TransferList";

/** 파일 패널이 알아야 하는 창 정보. */
export interface FilePaneInfo {
  id: string;
  title: string;
  /** 연결되어 있지 않으면 `null`. */
  connId: string | null;
  /** 셸 연동으로 알게 된 터미널의 현재 폴더. 모르면 `null`. */
  cwd: string | null;
}

interface Props {
  /** 지금 보고 있는 창. 원격 목록은 이 창의 연결을 쓴다. */
  pane: FilePaneInfo | null;
  /** 전송을 시작한 창의 지금 정보 (다시 시도·이름 표시). 닫혔으면 `null`. */
  paneInfo: (id: string) => FilePaneInfo | null;
  height: number;
  onResize: (height: number) => void;
  onClose: () => void;
  /** 그 창의 터미널에 입력을 보낸다 (셸 연동을 지금 창에 바로 적용할 때). */
  onRunInTerminal: (paneId: string, command: string) => void;
}

interface SideState {
  listing: Listing | null;
  loading: boolean;
  error: string | null;
}

const emptySide: SideState = { listing: null, loading: false, error: null };
const HIDDEN_KEY = "files.showHidden";
const FOLLOW_KEY = "files.follow";

function loadFlag(key: string, fallback: boolean) {
  try {
    const value = localStorage.getItem(key);
    return value === null ? fallback : value === "1";
  } catch {
    return fallback;
  }
}

function saveFlag(key: string, value: boolean) {
  try {
    localStorage.setItem(key, value ? "1" : "0");
  } catch {
    // 저장하지 못해도 이번 실행 동안은 유지된다.
  }
}

type Dialog = { side: Side; request: BrowserRequest } | null;

interface Drag {
  side: Side;
  entries: FileEntry[];
  x: number;
  y: number;
}

/** 끌어 놓은 곳: 그 위치의 목록 쪽과, 폴더 줄 위면 그 폴더. */
function dropTarget(x: number, y: number): { side: Side; dir: string | null } | null {
  const el = document.elementFromPoint(x, y);
  const browser = el?.closest<HTMLElement>("[data-drop-side]");
  if (!browser) return null;
  const row = el?.closest<HTMLElement>("[data-path]");
  return {
    side: browser.dataset.dropSide as Side,
    dir: row?.dataset.kind === "dir" ? (row.dataset.path ?? null) : null,
  };
}

export function FilePanel({ pane, paneInfo, height, onResize, onClose, onRunInTerminal }: Props) {
  const [local, setLocal] = useState<SideState>(emptySide);
  const [remote, setRemote] = useState<SideState>(emptySide);
  const [home, setHome] = useState("");
  const [showHidden, setShowHidden] = useState(() => loadFlag(HIDDEN_KEY, false));
  /** 터미널에서 cd 하면 서버 목록도 그 폴더로 따라간다 (셸 연동이 있는 서버). */
  const [follow, setFollow] = useState(() => loadFlag(FOLLOW_KEY, true));
  /** 연결별 셸 연동 설치 상태. */
  const [integration, setIntegration] = useState<Record<string, IntegrationStatus | "loading" | "error">>({});
  const [integrationBusy, setIntegrationBusy] = useState(false);
  /** "지금 창에 적용"을 보낸 창 ID. 시간 안에 응답이 없으면 `창ID:timeout`. */
  const [applyWaiting, setApplyWaiting] = useState<string | null>(null);
  const [transfers, setTransfers] = useState<TransferInfo[]>([]);
  const transfersRef = useRef(transfers);
  transfersRef.current = transfers;
  const [dialog, setDialog] = useState<Dialog>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  /** 탐색기에서 끌어 오는 중이면 놓일 쪽. */
  const [osDropSide, setOsDropSide] = useState<Side | null>(null);
  /** 창마다 마지막으로 본 원격 폴더. */
  const remotePaths = useRef(new Map<string, string>());
  const loadSeq = useRef({ local: 0, remote: 0 });
  const state = useRef({ local, remote, pane });
  state.current = { local, remote, pane };

  const connId = pane?.connId ?? null;

  const loadLocal = useCallback(async (path: string) => {
    const seq = ++loadSeq.current.local;
    setLocal((s) => ({ ...s, loading: true, error: null }));
    try {
      const listing = await localList(path);
      if (seq === loadSeq.current.local) setLocal({ listing, loading: false, error: null });
    } catch (e) {
      if (seq === loadSeq.current.local) setLocal((s) => ({ ...s, loading: false, error: String(e) }));
    }
  }, []);

  const loadRemote = useCallback(async (paneId: string, conn: string, path: string) => {
    const seq = ++loadSeq.current.remote;
    setRemote((s) => ({ ...s, loading: true, error: null }));
    try {
      const listing = await remoteList(conn, path);
      if (seq !== loadSeq.current.remote) return;
      remotePaths.current.set(paneId, listing.path);
      setRemote({ listing, loading: false, error: null });
    } catch (e) {
      if (seq === loadSeq.current.remote) setRemote((s) => ({ ...s, loading: false, error: String(e) }));
    }
  }, []);

  // 처음 열 때 내 PC는 홈 폴더에서 시작한다.
  useEffect(() => {
    localHome().then((h) => {
      setHome(h);
      loadLocal(h);
    });
  }, [loadLocal]);

  // 보고 있는 창이 바뀌거나 다시 연결되면 그 창의 원격 폴더를 다시 읽는다.
  const paneId = pane?.id ?? null;
  useEffect(() => {
    if (!paneId || !connId) {
      loadSeq.current.remote++;
      setRemote(emptySide);
      return;
    }
    setRemote(emptySide);
    const cwd = state.current.pane?.cwd;
    loadRemote(paneId, connId, (followRef.current && cwd) || remotePaths.current.get(paneId) || "~");
  }, [paneId, connId, loadRemote]);

  // 터미널에서 cd 하면 따라간다.
  const followRef = useRef(follow);
  followRef.current = follow;
  const cwd = pane?.cwd ?? null;
  useEffect(() => {
    if (!follow || !paneId || !connId || !cwd) return;
    if (state.current.remote.listing?.path === cwd) return;
    loadRemote(paneId, connId, cwd);
  }, [follow, paneId, connId, cwd, loadRemote]);

  // 따라가기를 켰는데 터미널 위치를 모르면, 이 서버에 셸 연동이 있는지 알아본다.
  useEffect(() => {
    if (!follow || !connId || cwd || integration[connId]) return;
    setIntegration((m) => ({ ...m, [connId]: "loading" }));
    integrationStatus(connId).then(
      (status) => setIntegration((m) => ({ ...m, [connId]: status })),
      () => setIntegration((m) => ({ ...m, [connId]: "error" })),
    );
  }, [follow, connId, cwd, integration]);

  function toggleFollow() {
    const next = !follow;
    setFollow(next);
    saveFlag(FOLLOW_KEY, next);
  }

  async function changeIntegration(install: boolean) {
    if (!connId || !pane) return;
    setIntegrationBusy(true);
    try {
      const status = await (install ? installIntegration(connId) : removeIntegration(connId));
      setIntegration((m) => ({ ...m, [connId]: status }));
      if (install) applyIntegration(status);
    } catch (e) {
      setError("remote", String(e));
    } finally {
      setIntegrationBusy(false);
    }
  }

  /** 설치한 스크립트를 지금 창의 셸에서 읽게 한다. 앞의 공백은 셸 기록에 남지 않게 한다 (HISTCONTROL=ignorespace). */
  function applyIntegration(status: IntegrationStatus) {
    if (!pane) return;
    onRunInTerminal(pane.id, ` ${status.applyCommand}\r`);
    // 몇 초 안에 셸이 위치를 알려 오지 않으면 안내를 바꾼다.
    const paneId = pane.id;
    setApplyWaiting(paneId);
    setTimeout(() => setApplyWaiting((w) => (w === paneId ? `${paneId}:timeout` : w)), 4000);
  }

  const status = connId ? integration[connId] : undefined;
  const followNotice =
    follow && connId && !cwd && status && status !== "loading" ? (
      status === "error" ? null : status.installedIn.length === 0 ? (
        <>
          <span>터미널 cd를 따라가려면 서버에 셸 연동이 필요합니다.</span>
          <button type="button" onClick={() => changeIntegration(true)} disabled={integrationBusy}>
            셸 연동 켜기
          </button>
          <button type="button" className="secondary" onClick={toggleFollow}>
            따라가지 않기
          </button>
        </>
      ) : (
        <>
          <span>
            {applyWaiting === `${pane?.id}:timeout`
              ? "적용 명령을 보냈지만 셸에서 위치 신호가 오지 않았습니다. 셸 프롬프트가 떠 있을 때 다시 누르거나 창을 다시 연결해 보세요. (bash·zsh만 지원)"
              : applyWaiting === pane?.id
                ? "셸에 적용하는 중..."
                : `셸 연동은 설치되어 있지만(${status.installedIn.join(", ")}) 이 창의 셸에는 아직 적용되지 않았습니다.`}
          </span>
          <button
            type="button"
            onClick={() => applyIntegration(status)}
            title={`터미널에 "${status.applyCommand}"을(를) 입력합니다. 셸 프롬프트가 떠 있을 때 누르세요.`}
          >
            지금 창에 적용
          </button>
        </>
      )
    ) : null;

  // 전송 목록: 처음 한 번 읽고, 이후에는 바뀔 때마다 알림을 받는다.
  useEffect(() => {
    listTransfers().then(setTransfers, () => {});
    return onTransfer((info) => {
      const prev = transfersRef.current.find((t) => t.id === info.id);
      if (info.state === "done" && prev?.state !== "done") refreshAfter(info);
      setTransfers((list) => {
        const i = list.findIndex((t) => t.id === info.id);
        if (i < 0) return [...list, info];
        const next = [...list];
        next[i] = info;
        return next;
      });
    });
    // refreshAfter는 ref만 본다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** 전송이 끝나면 받은 쪽 목록이 그 폴더를 보고 있을 때 다시 읽는다. */
  function refreshAfter(t: TransferInfo) {
    const { local, remote, pane } = state.current;
    if (t.direction === "download" && local.listing && local.listing.path === dirName("local", t.localPath)) {
      loadLocal(local.listing.path);
    }
    if (
      t.direction === "upload" &&
      pane?.connId &&
      t.owner === pane.id &&
      remote.listing &&
      remote.listing.path === dirName("remote", t.remotePath)
    ) {
      loadRemote(pane.id, pane.connId, remote.listing.path);
    }
  }

  function toggleHidden() {
    setShowHidden((v) => {
      saveFlag(HIDDEN_KEY, !v);
      return !v;
    });
  }

  function refresh(side: Side) {
    if (side === "local") loadLocal(local.listing?.path ?? home);
    else if (pane && connId) loadRemote(pane.id, connId, remote.listing?.path ?? "~");
  }

  function setError(side: Side, error: string) {
    (side === "local" ? setLocal : setRemote)((s) => ({ ...s, error }));
  }

  /** 항목을 반대쪽으로 보낸다. `targetDir`이 없으면 반대쪽이 보고 있는 폴더로. */
  async function send(from: Side, entries: FileEntry[], targetDir?: string | null) {
    const items = entries.filter((e) => e.kind !== "other");
    if (items.length === 0 || !pane) return;
    if (!connId) return setError("remote", "연결된 창이 없습니다.");
    try {
      if (from === "local") {
        const dir = targetDir ?? remote.listing?.path;
        if (!dir) return setError("remote", "올릴 서버 폴더를 먼저 여세요.");
        await uploadFiles(connId, pane.id, items.map((e) => e.path), dir);
      } else {
        const dir = targetDir ?? local.listing?.path;
        if (!dir) return setError("local", "받을 폴더를 먼저 여세요. 드라이브 목록에는 받을 수 없습니다.");
        await downloadFiles(connId, pane.id, items.map((e) => e.path), dir);
      }
    } catch (e) {
      setError(from === "local" ? "remote" : "local", String(e));
    }
  }

  // ---- 목록 사이 끌어 놓기 ----

  function startDrag(side: Side, entries: FileEntry[], x: number, y: number) {
    setDrag({ side, entries, x, y });
  }

  useEffect(() => {
    if (!drag) return;
    const move = (e: PointerEvent) => setDrag((d) => d && { ...d, x: e.clientX, y: e.clientY });
    const up = (e: PointerEvent) => {
      const target = dropTarget(e.clientX, e.clientY);
      const current = drag;
      setDrag(null);
      if (target && target.side !== current.side) send(current.side, current.entries, target.dir);
    };
    const cancel = (e: KeyboardEvent) => e.key === "Escape" && setDrag(null);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("keydown", cancel);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("keydown", cancel);
    };
    // 끌기 시작할 때 한 번만 건다. 위치는 setDrag로 갱신한다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drag?.side, drag?.entries]);

  const dragOver = drag ? dropTarget(drag.x, drag.y) : null;
  const dropSide = drag ? (dragOver && dragOver.side !== drag.side ? dragOver.side : null) : osDropSide;

  // ---- 탐색기에서 끌어 오기 (서버 목록에 놓으면 올린다) ----

  const sendRef = useRef(send);
  sendRef.current = send;
  useEffect(() => {
    const unlisten = getCurrentWebview().onDragDropEvent((event) => {
      const p = event.payload;
      if (p.type === "leave") return setOsDropSide(null);
      const scale = window.devicePixelRatio || 1;
      const target = dropTarget(p.position.x / scale, p.position.y / scale);
      if (p.type === "over" || p.type === "enter") {
        setOsDropSide(target?.side === "remote" ? "remote" : null);
      } else if (p.type === "drop") {
        setOsDropSide(null);
        if (target?.side !== "remote") return;
        const entries: FileEntry[] = p.paths.map((path) => ({
          name: path.split("\\").pop() ?? path,
          path,
          kind: "file",
          symlink: false,
          size: 0,
          modified: null,
          permissions: null,
          hidden: false,
        }));
        sendRef.current("local", entries, target.dir);
      }
    });
    return () => {
      unlisten.then((stop) => stop());
    };
  }, []);

  // ---- 대화상자 ----

  const [editor, setEditor] = useState<EditorTarget | null>(null);

  async function request(side: Side, req: BrowserRequest) {
    if (req.kind === "edit") return setEditor({ kind: "open", path: req.entry.path });
    if (req.kind === "newFile") {
      const dir = remote.listing?.path;
      if (!dir) return;
      let content = "";
      if (req.clipboard) {
        try {
          // WebView의 navigator.clipboard는 읽을 때마다 권한 창을 띄워서 Tauri 플러그인으로 읽는다.
          content = await readClipboard();
        } catch {
          setError("remote", "클립보드를 읽을 수 없습니다. 편집기에서 Ctrl+V로 붙여 넣으세요.");
        }
      }
      return setEditor({ kind: "new", dir, content });
    }
    setDialog({ side, request: req });
  }

  async function runAndReload(side: Side, action: () => Promise<unknown>) {
    await action();
    setDialog(null);
    refresh(side);
  }

  function renderDialog() {
    if (!dialog) return null;
    const { side, request } = dialog;
    const listing = side === "local" ? local.listing : remote.listing;
    const close = () => setDialog(null);
    const where = side === "local" ? "내 PC" : "서버";
    if (!listing?.path) return null;
    if (side === "remote" && !connId) return null;
    const conn = connId!;
    switch (request.kind) {
      case "mkdir":
        return (
          <NameDialog
            title="새 폴더"
            label="폴더 이름"
            initial=""
            submitLabel="만들기"
            onClose={close}
            onSubmit={(name) => {
              const path = joinPath(side, listing.path, name);
              return runAndReload(side, () => (side === "local" ? localMkdir(path) : remoteMkdir(conn, path)));
            }}
          />
        );
      case "rename": {
        const entry = request.entry;
        return (
          <NameDialog
            title="이름 바꾸기"
            label="새 이름"
            initial={entry.name}
            submitLabel="바꾸기"
            onClose={close}
            onSubmit={(name) => {
              const to = joinPath(side, dirName(side, entry.path), name);
              return runAndReload(side, () =>
                side === "local" ? localRename(entry.path, to) : remoteRename(conn, entry.path, to),
              );
            }}
          />
        );
      }
      case "delete": {
        const paths = request.entries.map((e) => e.path);
        return (
          <DeleteDialog
            entries={request.entries}
            where={where}
            onClose={close}
            onConfirm={() => runAndReload(side, () => (side === "local" ? localRemove(paths) : remoteRemove(conn, paths)))}
          />
        );
      }
      case "chmod":
        return (
          <PermissionsDialog
            entries={request.entries}
            onClose={close}
            onSubmit={(mode) =>
              runAndReload(side, async () => {
                for (const e of request.entries) await remoteChmod(conn, e.path, mode);
              })
            }
          />
        );
    }
  }

  // ---- 전송 목록 ----

  async function retry(t: TransferInfo) {
    const owner = paneInfo(t.owner);
    if (!owner?.connId) {
      setTransfers((list) =>
        list.map((x) => (x.id === t.id ? { ...x, error: "이 전송을 시작한 창이 닫혔거나 연결이 끊겼습니다." } : x)),
      );
      return;
    }
    await retryTransfer(t.id, owner.connId).catch((e) =>
      setTransfers((list) => list.map((x) => (x.id === t.id ? { ...x, error: String(e) } : x))),
    );
  }

  async function removeTransfer(t: TransferInfo) {
    await clearTransfers([t.id]);
    setTransfers((list) => list.filter((x) => x.id !== t.id));
  }

  async function clearFinished() {
    await clearTransfers();
    setTransfers((list) => list.filter((x) => x.state !== "done" && x.state !== "cancelled"));
  }

  const conflict = transfers.find((t) => t.state === "conflict" && t.conflict);

  // ---- 패널 높이 조절 ----

  function startResize(e: ReactPointerEvent<HTMLDivElement>) {
    e.preventDefault();
    const startY = e.clientY;
    const startHeight = height;
    const move = (ev: PointerEvent) => {
      const max = window.innerHeight - 160;
      onResize(Math.max(180, Math.min(max, startHeight + (startY - ev.clientY))));
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  const remotePlaceholder = !pane
    ? "열린 창이 없습니다."
    : !connId
      ? "이 창은 연결되어 있지 않습니다. 다시 연결하면 서버 파일을 볼 수 있습니다."
      : undefined;

  return (
    <div className="file-panel" style={{ height }}>
      <div className="file-panel-bar" onPointerDown={startResize} title="끌어서 높이 조절">
        <span className="file-panel-title">파일</span>
        <span className="hint">반대쪽으로 끌어다 놓거나 더블클릭해서 전송</span>
        <button
          type="button"
          className="pane-close"
          title="파일 패널 닫기 (Alt+Shift+F)"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={onClose}
        >
          ×
        </button>
      </div>
      <div className="file-panel-body">
        <div className="file-browsers">
          <FileBrowser
            side="local"
            title="내 PC"
            listing={local.listing}
            loading={local.loading}
            error={local.error}
            showHidden={showHidden}
            onToggleHidden={toggleHidden}
            onNavigate={loadLocal}
            onRefresh={() => refresh("local")}
            onSend={(entries) => send("local", entries)}
            onRequest={(req) => request("local", req)}
            onDragStart={(entries, x, y) => startDrag("local", entries, x, y)}
            dropActive={dropSide === "local"}
            homePath={home}
            onReveal={(entry) => localReveal(entry.path).catch((e) => setError("local", String(e)))}
            listDir={(path) => localList(path).then((l) => l.entries)}
          />
          <FileBrowser
            side="remote"
            title={pane?.title ?? "서버"}
            listing={remote.listing}
            loading={remote.loading}
            error={remote.error}
            placeholder={remotePlaceholder}
            showHidden={showHidden}
            onToggleHidden={toggleHidden}
            onNavigate={(path) => pane && connId && loadRemote(pane.id, connId, path)}
            onRefresh={() => refresh("remote")}
            onSend={(entries) => send("remote", entries)}
            onRequest={(req) => request("remote", req)}
            onDragStart={(entries, x, y) => startDrag("remote", entries, x, y)}
            dropActive={dropSide === "remote"}
            notice={followNotice}
            extraTools={
              <button
                type="button"
                className={`file-tool ${follow ? "on" : ""}`}
                aria-pressed={follow}
                onClick={toggleFollow}
                title={
                  follow
                    ? `터미널 따라가기 켜짐${cwd ? ` · 터미널 위치: ${cwd}` : " · 터미널 위치를 아직 모릅니다"}`
                    : "터미널 따라가기 (터미널에서 cd 하면 이 목록도 이동)"
                }
              >
                <FollowIcon />
              </button>
            }
            extraMenu={
              connId
                ? [
                    ...(cwd ? [{ label: "터미널 위치로 이동", onSelect: () => pane && loadRemote(pane.id, connId, cwd) }] : []),
                    status && status !== "loading" && status !== "error" && status.installedIn.length > 0
                      ? { label: "셸 연동 제거", onSelect: () => changeIntegration(false) }
                      : { label: "셸 연동 켜기 (cd 따라가기)", onSelect: () => changeIntegration(true) },
                  ]
                : undefined
            }
            listDir={(path) => (connId ? remoteList(connId, path).then((l) => l.entries) : Promise.resolve([]))}
          />
        </div>
        <TransferList
          transfers={transfers}
          ownerTitle={(owner) => paneInfo(owner)?.title ?? null}
          onCancel={(t) => cancelTransfer(t.id).catch(() => {})}
          onRetry={retry}
          onRemove={removeTransfer}
          onClearFinished={clearFinished}
        />
      </div>

      {drag && (
        <div className="drag-ghost" style={{ left: drag.x + 14, top: drag.y + 10 }}>
          {drag.entries.length === 1 ? drag.entries[0].name : `${drag.entries.length}개 항목`}
          <span className="hint">
            {dropSide ? (drag.side === "local" ? " → 업로드" : " → 다운로드") : ""}
            {dropSide && dragOver?.dir ? ` (${dragOver.dir.split(/[\\/]/).pop()} 폴더에)` : ""}
          </span>
        </div>
      )}
      {renderDialog()}
      {editor && connId && (
        <EditorDialog
          connId={connId}
          serverTitle={pane?.title ?? "서버"}
          target={editor}
          onClose={() => setEditor(null)}
          onSaved={(path) => {
            const dir = dirName("remote", path);
            if (pane && remote.listing?.path === dir) loadRemote(pane.id, connId, dir);
          }}
        />
      )}
      {conflict && (
        <ConflictDialog
          key={`${conflict.id}:${conflict.conflict!.path}`}
          transfer={conflict}
          onAnswer={(resolution, applyAll) => resolveTransfer(conflict.id, resolution, applyAll).catch(() => {})}
        />
      )}
    </div>
  );
}
