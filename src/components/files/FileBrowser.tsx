import { type KeyboardEvent, type PointerEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";

import { type FileEntry, type Listing, type Side, formatMode, formatSize, formatTime } from "../../lib/files";
import { ContextMenu, type MenuEntry } from "../common/ContextMenu";
import { PathInput } from "./PathInput";
import {
  DriveIcon,
  EyeIcon,
  FileIcon,
  FolderIcon,
  HomeIcon,
  NewFileIcon,
  NewFolderIcon,
  RefreshIcon,
  UpIcon,
} from "../common/icons";
import { tr } from "../../lib/i18n";

/** 파일 브라우저에서 사용자에게 무언가 물어봐야 하는 작업. 대화상자는 FilePanel이 띄운다. */
export type BrowserRequest =
  | { kind: "mkdir" }
  | { kind: "rename"; entry: FileEntry }
  | { kind: "delete"; entries: FileEntry[] }
  | { kind: "chmod"; entries: FileEntry[] }
  /** 서버 파일을 편집기로 연다. */
  | { kind: "edit"; entry: FileEntry }
  /** 새 파일을 편집기로 만든다. `clipboard`면 클립보드 내용으로 시작. */
  | { kind: "newFile"; clipboard: boolean };

interface Props {
  side: Side;
  /** 머리줄 제목 (내 PC, 서버 이름). */
  title: string;
  listing: Listing | null;
  loading: boolean;
  error: string | null;
  /** 연결이 없을 때 등, 목록 대신 보여 줄 안내. */
  placeholder?: string;
  showHidden: boolean;
  onToggleHidden: () => void;
  onNavigate: (path: string) => void;
  onRefresh: () => void;
  /** 다른 쪽(업로드·다운로드)으로 보낸다. */
  onSend: (entries: FileEntry[]) => void;
  onRequest: (request: BrowserRequest) => void;
  /** 끌기 시작. 놓을 곳은 FilePanel이 찾는다. */
  onDragStart: (entries: FileEntry[], x: number, y: number) => void;
  /** 다른 쪽에서 끌어 온 항목을 이 목록 위에 놓을 수 있는 중이다. */
  dropActive: boolean;
  /** 로컬: 홈 폴더로 가기. */
  homePath?: string;
  /** 도구 막대 끝에 더할 버튼 (터미널 따라가기 등). */
  extraTools?: ReactNode;
  /** 목록 위에 보여 줄 안내 줄. */
  notice?: ReactNode;
  /** 빈 곳 우클릭 메뉴 끝에 더할 항목. */
  extraMenu?: MenuEntry[];
  onReveal?: (entry: FileEntry) => void;
  /** 경로 자동 완성용 폴더 내용. */
  listDir: (path: string) => Promise<FileEntry[]>;
}

type SortKey = "name" | "size" | "modified";

const DRAG_THRESHOLD = 5;

function rowTooltip(entry: FileEntry, remote: boolean) {
  const lines = [entry.name];
  if (entry.kind === "file") lines.push(tr("{{size}} · 더블클릭: {{value}}", { size: formatSize(entry.size), value: remote ? tr("다운로드") : tr("업로드") }));
  if (entry.symlink) lines.push(tr("심볼릭 링크"));
  return lines.join("\n");
}

export function FileBrowser(props: Props) {
  const { side, listing, showHidden } = props;
  const remote = side === "remote";
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [anchor, setAnchor] = useState<string | null>(null);
  const [sort, setSort] = useState<{ key: SortKey; asc: boolean }>({ key: "name", asc: true });
  const [pathInput, setPathInput] = useState("");
  const [menu, setMenu] = useState<{ x: number; y: number; entry: FileEntry | null } | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  /** 누른 줄. 끌기는 마우스가 지나가는 줄이 아니라 처음 누른 줄 기준이다. */
  const press = useRef<{ entry: FileEntry; x: number; y: number; started: boolean } | null>(null);

  // 다른 폴더로 가면 선택을 비우고 주소 칸을 맞춘다.
  // 주소 칸에서 `…/workspace/`처럼 끝에 구분자를 붙여 들어왔으면 구분자를 남겨,
  // 이어서 Tab을 누르면 그 폴더 안에서 찾게 한다.
  useEffect(() => {
    setSelected(new Set());
    setAnchor(null);
    const path = listing?.path ?? "";
    const sep = side === "remote" ? "/" : "\\";
    setPathInput((prev) => (path && /[\\/]$/.test(prev) && !path.endsWith(sep) ? `${path}${sep}` : path));
  }, [listing?.path, side]);

  const entries = useMemo(() => {
    const visible = (listing?.entries ?? []).filter((e) => showHidden || !e.hidden);
    const dir = sort.asc ? 1 : -1;
    return [...visible].sort((a, b) => {
      // 폴더는 언제나 위에 둔다.
      if ((a.kind === "dir") !== (b.kind === "dir")) return a.kind === "dir" ? -1 : 1;
      const cmp =
        sort.key === "size"
          ? a.size - b.size
          : sort.key === "modified"
            ? (a.modified ?? 0) - (b.modified ?? 0)
            : a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
      return cmp * dir || a.name.localeCompare(b.name);
    });
  }, [listing, showHidden, sort]);

  const selectedEntries = entries.filter((e) => selected.has(e.path));
  const hiddenCount = (listing?.entries.length ?? 0) - (listing?.entries.filter((e) => !e.hidden).length ?? 0);

  function open(entry: FileEntry) {
    if (entry.kind === "dir") props.onNavigate(entry.path);
    else if (entry.kind === "file") props.onSend([entry]);
  }

  function select(entry: FileEntry, e: { ctrlKey: boolean; shiftKey: boolean }) {
    if (e.shiftKey && anchor) {
      const a = entries.findIndex((x) => x.path === anchor);
      const b = entries.findIndex((x) => x.path === entry.path);
      const [from, to] = a < b ? [a, b] : [b, a];
      const range = entries.slice(from, to + 1).map((x) => x.path);
      setSelected(new Set(e.ctrlKey ? [...selected, ...range] : range));
      return;
    }
    if (e.ctrlKey) {
      const next = new Set(selected);
      if (next.has(entry.path)) next.delete(entry.path);
      else next.add(entry.path);
      setSelected(next);
    } else {
      setSelected(new Set([entry.path]));
    }
    setAnchor(entry.path);
  }

  function onRowPointerDown(entry: FileEntry, e: PointerEvent) {
    if (e.button !== 0) return;
    listRef.current?.focus();
    // 이미 선택된 항목을 누르면 여러 개를 함께 끌 수 있도록 선택을 그대로 둔다.
    if (!selected.has(entry.path) || e.ctrlKey || e.shiftKey) select(entry, e);
    press.current = { entry, x: e.clientX, y: e.clientY, started: false };
  }

  function onListPointerMove(e: PointerEvent) {
    const p = press.current;
    if (!p || p.started || e.buttons !== 1) return;
    if (Math.abs(e.clientX - p.x) + Math.abs(e.clientY - p.y) < DRAG_THRESHOLD) return;
    p.started = true;
    // 이미 선택돼 있던 줄을 눌렀으면 선택한 것 모두, 아니면 누른 줄 하나.
    const dragged = selected.has(p.entry.path) ? selectedEntries : [p.entry];
    if (dragged.some((d) => d.kind !== "other")) props.onDragStart(dragged, e.clientX, e.clientY);
  }

  function onRowPointerUp(entry: FileEntry, e: PointerEvent) {
    const p = press.current;
    press.current = null;
    // 끌지 않고 뗐으면, 여러 개 중 하나를 눌렀을 때 그것만 남긴다.
    if (p && !p.started && !e.ctrlKey && !e.shiftKey && selected.size > 1) select(entry, e);
  }

  function moveCursor(delta: number, extend: boolean) {
    if (entries.length === 0) return;
    const current = entries.findIndex((x) => x.path === anchor);
    const next = entries[Math.max(0, Math.min(entries.length - 1, current < 0 ? 0 : current + delta))];
    if (extend) select(next, { ctrlKey: false, shiftKey: true });
    else {
      setSelected(new Set([next.path]));
      setAnchor(next.path);
    }
    listRef.current?.querySelector(`[data-path="${CSS.escape(next.path)}"]`)?.scrollIntoView({ block: "nearest" });
  }

  function onKeyDown(e: KeyboardEvent) {
    const single = selectedEntries.length === 1 ? selectedEntries[0] : null;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      moveCursor(e.key === "ArrowDown" ? 1 : -1, e.shiftKey);
    } else if (e.key === "Enter" && single) {
      e.preventDefault();
      open(single);
    } else if (e.key === "Backspace" && listing?.parent != null) {
      e.preventDefault();
      props.onNavigate(listing.parent);
    } else if (e.key === "Delete" && selectedEntries.length > 0 && listing?.path) {
      e.preventDefault();
      props.onRequest({ kind: "delete", entries: selectedEntries });
    } else if (e.key === "F4" && remote && single?.kind === "file") {
      e.preventDefault();
      props.onRequest({ kind: "edit", entry: single });
    } else if (e.key === "F2" && single && listing?.path) {
      e.preventDefault();
      props.onRequest({ kind: "rename", entry: single });
    } else if (e.key === "F5") {
      e.preventDefault();
      props.onRefresh();
    } else if (e.key === "a" && e.ctrlKey) {
      e.preventDefault();
      setSelected(new Set(entries.map((x) => x.path)));
    }
  }

  function menuItems(entry: FileEntry | null): MenuEntry[] {
    const targets = entry ? (selected.has(entry.path) ? selectedEntries : [entry]) : [];
    const one = targets.length === 1 ? targets[0] : null;
    // 드라이브 목록에서는 파일 작업을 하지 않는다.
    const editable = !!listing?.path;
    const sendable = targets.filter((t) => t.kind !== "other");
    const items: MenuEntry[] = [];
    if (one?.kind === "dir") items.push({ label: tr("열기"), onSelect: () => props.onNavigate(one.path) });
    if (remote && one?.kind === "file") {
      items.push({ label: tr("편집"), shortcut: "F4", onSelect: () => props.onRequest({ kind: "edit", entry: one }) });
    }
    if (sendable.length > 0) {
      items.push({
        label: `${remote ? tr("다운로드") : tr("업로드")}${sendable.length > 1 ? tr(" ({{count}}개)", { count: sendable.length }) : ""}`,
        onSelect: () => props.onSend(sendable),
      });
    }
    if (targets.length > 0 && editable) {
      items.push(null);
      if (one) items.push({ label: tr("이름 바꾸기"), shortcut: "F2", onSelect: () => props.onRequest({ kind: "rename", entry: one }) });
      if (remote) items.push({ label: tr("권한 변경..."), onSelect: () => props.onRequest({ kind: "chmod", entries: targets }) });
      items.push({ label: tr("삭제"), shortcut: "Del", danger: true, onSelect: () => props.onRequest({ kind: "delete", entries: targets }) });
    }
    if (one) {
      items.push(null);
      items.push({ label: tr("경로 복사"), onSelect: () => navigator.clipboard.writeText(one.path).catch(() => {}) });
      if (props.onReveal) items.push({ label: tr("탐색기에서 보기"), onSelect: () => props.onReveal!(one) });
    }
    if (items.length > 0) items.push(null);
    if (editable && remote) {
      items.push({ label: tr("새 파일..."), onSelect: () => props.onRequest({ kind: "newFile", clipboard: false }) });
      items.push({ label: tr("클립보드로 새 파일..."), onSelect: () => props.onRequest({ kind: "newFile", clipboard: true }) });
    }
    if (editable) items.push({ label: tr("새 폴더"), onSelect: () => props.onRequest({ kind: "mkdir" }) });
    items.push({ label: tr("새로 고침"), shortcut: "F5", onSelect: props.onRefresh });
    if (!entry && props.extraMenu?.length) items.push(null, ...props.extraMenu);
    return items.filter((item, i, all) => item !== null || (i > 0 && all[i - 1] !== null && i < all.length - 1));
  }

  function header(key: SortKey, label: string, className: string) {
    const active = sort.key === key;
    return (
      <button
        type="button"
        className={`file-col ${className} ${active ? "sorted" : ""}`}
        onClick={() => setSort({ key, asc: active ? !sort.asc : true })}
      >
        {label}
        {active && <span className="sort-mark">{sort.asc ? "▲" : "▼"}</span>}
      </button>
    );
  }

  const totalSelected = selectedEntries.reduce((sum, e) => sum + (e.kind === "file" ? e.size : 0), 0);

  return (
    <section className={`file-browser ${props.dropActive ? "drop-active" : ""}`} data-drop-side={side}>
      <div className="file-browser-title">
        <span className={`file-side-badge ${side}`}>{remote ? tr("서버") : tr("로컬")}</span>
        <span className="file-browser-name" title={props.title}>
          {props.title}
        </span>
      </div>
      <div className="file-toolbar">
        <button
          type="button"
          className="file-tool"
          title={tr("위 폴더 (Backspace)")}
          disabled={listing?.parent == null}
          onClick={() => listing?.parent != null && props.onNavigate(listing.parent)}
        >
          <UpIcon />
        </button>
        {props.homePath !== undefined && (
          <>
            <button type="button" className="file-tool" title={tr("홈 폴더")} onClick={() => props.onNavigate(props.homePath!)}>
              <HomeIcon />
            </button>
            <button type="button" className="file-tool" title={tr("드라이브 목록")} onClick={() => props.onNavigate("")}>
              <DriveIcon />
            </button>
          </>
        )}
        {remote && (
          <button type="button" className="file-tool" title={tr("홈 폴더")} onClick={() => props.onNavigate("~")}>
            <HomeIcon />
          </button>
        )}
        <PathInput
          side={side}
          value={pathInput}
          onChange={setPathInput}
          onSubmit={props.onNavigate}
          onRevert={() => setPathInput(listing?.path ?? "")}
          currentPath={listing?.path ?? ""}
          listDir={props.listDir}
          showHidden={showHidden}
          placeholder={remote ? "/home/user" : tr("드라이브 목록")}
          disabled={!!props.placeholder}
        />
        <button type="button" className="file-tool" title={tr("새로 고침 (F5)")} onClick={props.onRefresh} disabled={!!props.placeholder}>
          <RefreshIcon />
        </button>
        {remote && (
          <button
            type="button"
            className="file-tool"
            title={tr("새 파일 (편집기에 붙여 넣고 저장)")}
            onClick={() => props.onRequest({ kind: "newFile", clipboard: false })}
            disabled={!listing?.path || !!props.placeholder}
          >
            <NewFileIcon />
          </button>
        )}
        <button
          type="button"
          className="file-tool"
          title={tr("새 폴더")}
          onClick={() => props.onRequest({ kind: "mkdir" })}
          disabled={!listing?.path || !!props.placeholder}
        >
          <NewFolderIcon />
        </button>
        <button
          type="button"
          className={`file-tool ${showHidden ? "on" : ""}`}
          title={showHidden ? tr("숨김 파일 감추기") : tr("숨김 파일 보기")}
          aria-pressed={showHidden}
          onClick={props.onToggleHidden}
        >
          <EyeIcon off={!showHidden} />
        </button>
        {props.extraTools}
      </div>

      {props.notice && !props.placeholder && <div className="file-notice">{props.notice}</div>}
      {props.placeholder ? (
        <div className="file-placeholder">{props.placeholder}</div>
      ) : (
        <>
          <div className={`file-header ${remote ? "remote" : ""}`}>
            {header("name", tr("이름"), "name")}
            {header("size", tr("크기"), "size")}
            {header("modified", tr("수정한 날짜"), "modified")}
            {remote && <span className="file-col perms">{tr("권한")}</span>}
          </div>
          <div
            ref={listRef}
            className="file-list"
            tabIndex={0}
            onKeyDown={onKeyDown}
            onContextMenu={(e) => {
              e.preventDefault();
              setMenu({ x: e.clientX, y: e.clientY, entry: null });
            }}
            onPointerDown={(e) => {
              if (e.target === e.currentTarget && e.button === 0) setSelected(new Set());
            }}
            onPointerMove={onListPointerMove}
            onPointerLeave={onListPointerMove}
          >
            {listing?.parent != null && (
              <div className={`file-row ${remote ? "remote" : ""}`} onDoubleClick={() => props.onNavigate(listing.parent!)}>
                <span className="file-col name">
                  <span className="file-icon dir">
                    <FolderIcon />
                  </span>
                  ..
                </span>
              </div>
            )}
            {entries.map((entry) => (
              <div
                key={entry.path}
                data-path={entry.path}
                data-kind={entry.kind}
                className={`file-row ${remote ? "remote" : ""} ${selected.has(entry.path) ? "selected" : ""} ${entry.hidden ? "hidden-file" : ""}`}
                onPointerDown={(e) => onRowPointerDown(entry, e)}
                onPointerUp={(e) => onRowPointerUp(entry, e)}
                onDoubleClick={() => open(entry)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  if (!selected.has(entry.path)) select(entry, { ctrlKey: false, shiftKey: false });
                  setMenu({ x: e.clientX, y: e.clientY, entry });
                }}
                // 이름이 길어 잘려도 마우스를 올리면 전체 이름을 볼 수 있다.
                title={rowTooltip(entry, remote)}
              >
                <span className="file-col name">
                  <span className={`file-icon ${entry.kind}`}>{entry.kind === "dir" ? <FolderIcon /> : <FileIcon />}</span>
                  <span className="file-name">{entry.name}</span>
                  {entry.symlink && <span className="file-link" title={tr("심볼릭 링크")}>↪</span>}
                </span>
                <span className="file-col size">{entry.kind === "file" ? formatSize(entry.size) : ""}</span>
                <span className="file-col modified">{formatTime(entry.modified)}</span>
                {remote && <span className="file-col perms mono">{formatMode(entry.permissions)}</span>}
              </div>
            ))}
            {listing && entries.length === 0 && (
              <div className="file-empty">
                {hiddenCount > 0 ? tr("숨김 파일 {{hiddenCount}}개만 있습니다.", { hiddenCount }) : tr("빈 폴더입니다.")}
              </div>
            )}
            {props.loading && !listing && <div className="file-empty">{tr("불러오는 중...")}</div>}
          </div>
        </>
      )}

      <div className="file-status">
        {props.error ? (
          <span className="file-error" title={props.error}>
            {props.error}
          </span>
        ) : props.placeholder ? (
          <span />
        ) : (
          <span>
            {tr("{{count}}개 항목", { count: entries.length })}
            {selectedEntries.length > 0 &&
              tr(" · {{count}}개 선택{{value}}", { count: selectedEntries.length, value: totalSelected > 0 ? ` (${formatSize(totalSelected)})` : "" })}
          </span>
        )}
        {props.loading && listing && <span className="file-loading">{tr("불러오는 중...")}</span>}
      </div>

      {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems(menu.entry)} onClose={() => setMenu(null)} />}
    </section>
  );
}
