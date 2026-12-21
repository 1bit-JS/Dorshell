import { type KeyboardEvent, type PointerEvent, useEffect, useRef, useState } from "react";

import { type SavedSession, folderNames, recentSessions, sessionAddress } from "../../lib/sessions";
import type { ImportSource } from "../../lib/sshConfig";
import type { SessionStatus } from "../../lib/terminalSession";
import { ContextMenu, type MenuEntry } from "../common/ContextMenu";
import { Chevron, ClockIcon, FolderIcon, ImportIcon, KeyIcon, NewFolderIcon, StarIcon } from "../common/icons";
import { statusClass, statusText } from "../terminal/TerminalTabs";
import { tr } from "../../lib/i18n";

/** 저장된 세션 하나에 대해 열려 있는 탭 요약. */
export interface OpenState {
  /** 가장 좋은 상태 (연결됨 > 접속 중 > 종료). */
  status: SessionStatus;
  tabCount: number;
  /** 지금 보고 있는 탭이 이 세션인지. */
  active: boolean;
}

interface Props {
  sessions: SavedSession[];
  /** 저장된 폴더 이름 (빈 폴더 포함). */
  groups: string[];
  open: Map<string, OpenState>;
  onConnect: (session: SavedSession) => void;
  /** 지금 보고 있는 창 옆에 분할해서 연다. 열린 창이 없으면 없다. */
  onSplit?: (session: SavedSession) => void;
  /** 이미 열린 세션을 클릭했을 때 그 탭으로 이동한다. */
  onShowTab: (session: SavedSession) => void;
  /** 새 세션. 폴더에서 만들면 그 폴더에 넣는다. */
  onNew: (group?: string) => void;
  /** 다른 곳(`~/.ssh/config`, PuTTY)에서 세션 가져오기. */
  onImport: (source: ImportSource) => void;
  onEdit: (session: SavedSession) => void;
  onDuplicate: (session: SavedSession) => void;
  onDelete: (session: SavedSession) => void;
  onToggleFavorite: (session: SavedSession) => void;
  /** 빈 폴더를 만든다. 실패하면 거부된다 (입력 칸에 오류를 보여 준다). */
  onCreateGroup: (name: string) => Promise<unknown>;
  /** 폴더 이름을 바꾼다. 바뀐 이름으로 이행된다. */
  onRenameGroup: (old: string, name: string) => Promise<string>;
  /** 폴더를 지운다. 안의 세션은 폴더 밖으로 나온다. */
  onDeleteGroup: (name: string) => void;
  /** 세션들을 폴더로 옮긴다. `null`이면 폴더 밖으로. 없는 폴더면 만든다. */
  onMoveSessions: (ids: string[], group: string | null) => Promise<unknown>;
}

/** 최근 접속 묶음에 보여 줄 세션 수. */
export const RECENT_LIMIT = 5;

/** 즐겨찾기·최근 접속 묶음의 접힘 상태를 그룹과 같은 곳에 저장할 때 쓰는 이름 (그룹 이름과 겹치지 않게). */
const FAVORITES_KEY = "\u0001favorites";
const RECENT_KEY = "\u0001recent";

/** 이만큼 움직여야 끌기로 본다 (px). */
const DRAG_THRESHOLD = 5;

/** 끌어 놓을 수 있는 곳: 폴더 이름, 폴더 밖이면 `null`. */
type DropTarget = string | null;

/** 화면 위치 아래의 놓을 곳. 없으면 `undefined`. */
function dropTargetAt(x: number, y: number): DropTarget | undefined {
  const el = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-drop-group]");
  if (!el) return undefined;
  return el.dataset.dropGroup || null;
}

function matches(s: SavedSession, query: string) {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [s.name, s.host, s.username, s.group ?? ""].some((v) => v.toLowerCase().includes(q));
}

/** 폴더 이름 입력 칸 (새 폴더, 이름 바꾸기). Enter로 저장, Esc로 취소. 비운 채 벗어나면 취소. */
function FolderNameInput({
  initial = "",
  existing,
  onSubmit,
  onCancel,
}: {
  initial?: string;
  /** 다른 폴더 이름. 같은 이름을 넣으면 합쳐진다고 알려 준다. */
  existing: string[];
  onSubmit: (name: string) => Promise<unknown>;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);
  const name = value.trim();
  const merges = name !== initial && existing.includes(name);

  function submit() {
    if (busy.current) return;
    if (!name || name === initial) return onCancel();
    busy.current = true;
    onSubmit(name).then(
      () => {
        busy.current = false;
      },
      (e) => {
        busy.current = false;
        setError(String(e));
      },
    );
  }

  return (
    <div className="folder-name-input">
      <FolderIcon />
      <div className="folder-name-field">
        <input
          value={value}
          autoFocus
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => {
            setValue(e.target.value);
            setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              submit();
            } else if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              onCancel();
            }
          }}
          onBlur={() => (name ? submit() : onCancel())}
          placeholder={tr("폴더 이름")}
          aria-label={tr("폴더 이름")}
        />
        {error ? (
          <p className="error">{error}</p>
        ) : (
          merges && <p className="hint">{tr("이미 있는 폴더입니다. 두 폴더가 합쳐집니다.")}</p>
        )}
      </div>
    </div>
  );
}

const COLLAPSED_KEY = "ssh-project.collapsedGroups";

function loadCollapsed(): Set<string> {
  try {
    const saved = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? "[]");
    return new Set(Array.isArray(saved) ? saved : []);
  } catch {
    return new Set();
  }
}

function saveCollapsed(groups: Set<string>) {
  try {
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...groups]));
  } catch {
    // 저장하지 못해도 이번 실행 동안은 유지된다.
  }
}

/** 그룹 전체 접기(위쪽 화살표 두 개) / 펼치기(아래쪽 화살표 두 개). */
function CollapseAllIcon({ collapse }: { collapse: boolean }) {
  const d = collapse ? "M4.5 8.5L8 5l3.5 3.5M4.5 12.5L8 9l3.5 3.5" : "M4.5 3.5L8 7l3.5-3.5M4.5 7.5L8 11l3.5-3.5";
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path d={d} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

const SECTION_COLLAPSED_KEY = "ssh-project.sessionsCollapsed";

function loadSectionCollapsed() {
  try {
    return localStorage.getItem(SECTION_COLLAPSED_KEY) === "1";
  } catch {
    return false;
  }
}

export function SessionList({
  sessions,
  groups: savedGroups,
  open,
  onConnect,
  onSplit,
  onShowTab,
  onNew,
  onImport,
  onEdit,
  onDuplicate,
  onDelete,
  onToggleFavorite,
  onCreateGroup,
  onRenameGroup,
  onDeleteGroup,
  onMoveSessions,
}: Props) {
  const [query, setQuery] = useState("");
  const [menu, setMenu] = useState<{ x: number; y: number; session: SavedSession } | null>(null);
  /** 폴더 머리의 우클릭 메뉴. */
  const [folderMenu, setFolderMenu] = useState<{ x: number; y: number; name: string } | null>(null);
  /** "폴더로 옮기기" 메뉴: 옮길 세션들. */
  const [moveMenu, setMoveMenu] = useState<{ x: number; y: number; ids: string[] } | null>(null);
  /** "가져오기" 단추의 메뉴 위치. */
  const [importMenu, setImportMenu] = useState<{ x: number; y: number } | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [confirmDeleteGroup, setConfirmDeleteGroup] = useState<string | null>(null);
  /** 새 폴더 입력 칸. `moveIds`가 있으면 만든 폴더로 그 세션들을 옮긴다. */
  const [creating, setCreating] = useState<{ moveIds: string[] } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  /** Ctrl+클릭으로 고른 세션 (함께 끌어 옮긴다). */
  const [selected, setSelected] = useState<Set<string>>(new Set());
  /** 끌고 있는 세션과 포인터 위치, 그 아래의 놓을 곳. */
  const [drag, setDrag] = useState<{ ids: string[]; label: string; x: number; y: number; target?: DropTarget } | null>(null);
  const press = useRef<{ ids: string[]; label: string; x: number; y: number } | null>(null);
  /** 끌기를 막 끝냈다: 뒤따르는 클릭을 무시한다. */
  const dragged = useRef(false);
  const [collapsed, setCollapsed] = useState(loadCollapsed);
  const [sectionCollapsed, setSectionCollapsed] = useState(loadSectionCollapsed);
  const byId = new Map(sessions.map((s) => [s.id, s]));
  // 검색 중에는 접힌 폴더도 펼쳐서 결과를 보여 주고, 결과가 없는 폴더는 숨긴다.
  const searching = query.trim() !== "";
  const visible = sessions.filter((s) => matches(s, query));
  const groupNames = folderNames(savedGroups, sessions);
  const loose = visible.filter((s) => !s.group);
  const folders = groupNames
    .map((name) => ({ name, items: visible.filter((s) => s.group === name) }))
    .filter((f) => !searching || f.items.length > 0 || f.name.toLowerCase().includes(query.trim().toLowerCase()));
  const anyGroupExpanded = groupNames.some((g) => !collapsed.has(g));
  // 즐겨찾기와 최근 접속은 검색 중에는 숨긴다 (검색 결과는 아래 그룹에 나온다).
  const favorites = searching ? [] : sessions.filter((s) => s.favorite);
  const recent = searching ? [] : recentSessions(sessions, RECENT_LIMIT);
  const nothingFound = searching && loose.length === 0 && folders.length === 0;

  function updateCollapsed(next: Set<string>) {
    saveCollapsed(next);
    setCollapsed(next);
  }

  function toggleGroup(name: string) {
    const next = new Set(collapsed);
    if (!next.delete(name)) next.add(name);
    updateCollapsed(next);
  }

  /** 하나라도 펼쳐져 있으면 모두 접고, 모두 접혀 있으면 모두 편다. 즐겨찾기·최근 접속은 그대로 둔다. */
  function toggleAllGroups() {
    const next = new Set<string>([...collapsed].filter((key) => key === FAVORITES_KEY || key === RECENT_KEY));
    if (anyGroupExpanded) for (const name of groupNames) next.add(name);
    updateCollapsed(next);
  }

  function toggleSection() {
    const next = !sectionCollapsed;
    setSectionCollapsed(next);
    try {
      localStorage.setItem(SECTION_COLLAPSED_KEY, next ? "1" : "0");
    } catch {
      // 저장하지 못해도 이번 실행 동안은 유지된다.
    }
  }

  /** 옮긴 곳이 접혀 있으면 펴서 옮긴 세션이 보이게 한다. */
  function move(ids: string[], group: DropTarget) {
    const moving = ids.filter((id) => (byId.get(id)?.group ?? null) !== group);
    if (moving.length === 0) return Promise.resolve();
    setSelected(new Set());
    if (group && collapsed.has(group)) {
      const next = new Set(collapsed);
      next.delete(group);
      updateCollapsed(next);
    }
    return onMoveSessions(moving, group);
  }

  function rename(old: string, name: string) {
    return onRenameGroup(old, name).then((renamed) => {
      setRenaming(null);
      // 접힘 상태도 새 이름으로 옮긴다.
      if (collapsed.has(old)) {
        const next = new Set(collapsed);
        next.delete(old);
        next.add(renamed);
        updateCollapsed(next);
      }
    });
  }

  function createFolder(name: string) {
    const ids = creating?.moveIds ?? [];
    const done = ids.length > 0 ? move(ids, name) : onCreateGroup(name);
    return done.then(() => setCreating(null));
  }

  /** 끌어 옮길 세션: 고른 세션 가운데 하나를 잡았으면 고른 것 모두, 아니면 잡은 것 하나. */
  function dragSet(s: SavedSession) {
    if (!selected.has(s.id) || selected.size < 2) return { ids: [s.id], label: s.name };
    const ids = sessions.filter((x) => selected.has(x.id)).map((x) => x.id);
    return { ids, label: tr("세션 {{count}}개", { count: ids.length }) };
  }

  function onItemPointerDown(s: SavedSession, e: PointerEvent) {
    if (e.button !== 0 || (e.target as HTMLElement).closest("button, input")) return;
    press.current = { ...dragSet(s), x: e.clientX, y: e.clientY };
  }

  // 끌기는 창 전체에서 포인터를 따라간다 (목록 밖으로 나가도 놓을 때까지).
  useEffect(() => {
    const moveTo = (e: globalThis.PointerEvent) => {
      const p = press.current;
      if (!p) return;
      if (!drag) {
        if (e.buttons !== 1) {
          press.current = null;
          return;
        }
        if (Math.abs(e.clientX - p.x) + Math.abs(e.clientY - p.y) < DRAG_THRESHOLD) return;
      }
      setDrag({ ids: p.ids, label: p.label, x: e.clientX, y: e.clientY, target: dropTargetAt(e.clientX, e.clientY) });
    };
    const up = (e: globalThis.PointerEvent) => {
      press.current = null;
      if (!drag) return;
      setDrag(null);
      dragged.current = true;
      setTimeout(() => (dragged.current = false));
      const target = dropTargetAt(e.clientX, e.clientY);
      if (target !== undefined) void move(drag.ids, target);
    };
    const cancel = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (drag) {
        press.current = null;
        setDrag(null);
      } else if (selected.size > 0) setSelected(new Set());
    };
    window.addEventListener("pointermove", moveTo);
    window.addEventListener("pointerup", up);
    window.addEventListener("keydown", cancel);
    return () => {
      window.removeEventListener("pointermove", moveTo);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("keydown", cancel);
    };
  });

  // 지워진 세션은 고른 목록에서 뺀다.
  useEffect(() => {
    if ([...selected].some((id) => !byId.has(id))) setSelected(new Set([...selected].filter((id) => byId.has(id))));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessions]);

  /** 대상에 가까운 점프 서버부터의 이름. 고리가 있어도 멈춘다. */
  function jumpNames(s: SavedSession) {
    const names: string[] = [];
    const seen = new Set([s.id]);
    for (let j = s.jumpId ? byId.get(s.jumpId) : undefined; j && !seen.has(j.id); j = j.jumpId ? byId.get(j.jumpId) : undefined) {
      seen.add(j.id);
      names.push(j.name);
    }
    return names;
  }

  function menuItems(s: SavedSession, x: number, y: number): MenuEntry[] {
    const { ids } = dragSet(s);
    return [
      { label: tr("접속"), onSelect: () => onConnect(s) },
      ...(onSplit ? [{ label: tr("분할해서 열기"), onSelect: () => onSplit(s) }] : []),
      null,
      { label: s.favorite ? tr("즐겨찾기 해제") : tr("즐겨찾기에 추가"), onSelect: () => onToggleFavorite(s) },
      { label: tr("편집"), onSelect: () => onEdit(s) },
      { label: tr("복제"), onSelect: () => onDuplicate(s) },
      {
        label: ids.length > 1 ? tr("고른 세션 {{count}}개를 폴더로 옮기기...", { count: ids.length }) : tr("폴더로 옮기기..."),
        onSelect: () => setMoveMenu({ x, y, ids }),
      },
      null,
      { label: tr("삭제"), onSelect: () => setConfirmDeleteId(s.id), danger: true },
    ];
  }

  function moveMenuItems(ids: string[]): MenuEntry[] {
    const groupsOf = new Set(ids.map((id) => byId.get(id)?.group ?? null));
    const onlyIn = (g: string | null) => groupsOf.size === 1 && groupsOf.has(g);
    return [
      ...groupNames.map((name) => ({ label: name, onSelect: () => void move(ids, name), disabled: onlyIn(name) })),
      ...(groupNames.length > 0 ? [null] : []),
      { label: tr("새 폴더 만들어 옮기기..."), onSelect: () => setCreating({ moveIds: ids }) },
      { label: tr("폴더 밖으로 꺼내기"), onSelect: () => void move(ids, null), disabled: onlyIn(null) },
    ];
  }

  function folderMenuItems(name: string): MenuEntry[] {
    return [
      { label: tr("이 폴더에 새 세션"), onSelect: () => onNew(name) },
      { label: tr("이름 바꾸기"), onSelect: () => setRenaming(name), shortcut: "F2" },
      null,
      { label: tr("폴더 삭제"), onSelect: () => setConfirmDeleteGroup(name), shortcut: "Del", danger: true },
    ];
  }

  function onFolderKeyDown(name: string, e: KeyboardEvent) {
    if (e.key === "F2") {
      e.preventDefault();
      setRenaming(name);
    } else if (e.key === "Delete") {
      e.preventDefault();
      setConfirmDeleteGroup(name);
    }
  }

  /** 세션 하나. 같은 세션이 즐겨찾기·최근 접속·그룹에 함께 나오므로 `where`로 구분한다. */
  function renderSession(s: SavedSession, where = "") {
    const jumps = jumpNames(s);
    const state = open.get(s.id);
    const isDragged = drag?.ids.includes(s.id);
    return (
      <div
        key={`${where}${s.id}`}
        className={`session-item ${state?.active ? "active" : ""} ${selected.has(s.id) ? "selected" : ""} ${isDragged ? "dragging" : ""}`}
        tabIndex={0}
        // 좁은 패널에서 이름·주소가 잘려도 올려 두면 전체가 보이게 맨 앞에 둔다.
        title={`${s.name}\n${sessionAddress(s)}${jumps.length > 0 ? ` ← ${jumps.join(" ← ")}` : ""}\n\n${
          state
            ? tr("{{statusText}} · 열린 탭 {{tabCount}}개 (클릭: 탭으로 이동, 더블클릭: 새 탭으로 접속)", { statusText: statusText(state.status), tabCount: state.tabCount })
            : tr("더블클릭하거나 Enter를 눌러 접속")
        }`}
        onPointerDown={(e) => onItemPointerDown(s, e)}
        onClick={(e) => {
          if (dragged.current || (e.target as HTMLElement).closest("button")) return;
          // Ctrl+클릭: 여러 세션을 골라 함께 옮긴다.
          if (e.ctrlKey || e.metaKey) {
            const next = new Set(selected);
            if (!next.delete(s.id)) next.add(s.id);
            setSelected(next);
            return;
          }
          if (selected.size > 0) setSelected(new Set());
          if (state) onShowTab(s);
        }}
        onDoubleClick={(e) => !e.ctrlKey && !e.metaKey && onConnect(s)}
        onKeyDown={(e) => e.key === "Enter" && e.target === e.currentTarget && onConnect(s)}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY, session: s });
        }}
      >
        <button
          type="button"
          className={`favorite-toggle ${s.favorite ? "on" : ""}`}
          onClick={() => onToggleFavorite(s)}
          onDoubleClick={(e) => e.stopPropagation()}
          title={s.favorite ? tr("즐겨찾기 해제") : tr("즐겨찾기에 추가")}
          aria-pressed={s.favorite}
        >
          <StarIcon filled={s.favorite} />
        </button>
        <div className="session-item-text">
          <span className="session-name">
            {state && <span className={`status-dot ${statusClass(state.status)}`} />}
            <span className="session-name-text">{s.name}</span>
            {s.hasSecret && (
              <span className="saved-secret-icon">
                <KeyIcon title={tr("비밀번호 저장됨")} />
              </span>
            )}
            {state && state.tabCount > 1 && <span className="tab-count">{state.tabCount}</span>}
          </span>
          <span className="session-address">
            {sessionAddress(s)}
            {jumps.length > 0 && ` ← ${jumps.join(" ← ")}`}
          </span>
        </div>
        <div className="session-actions">
          {confirmDeleteId === s.id ? (
            <>
              <button type="button" className="danger" onClick={() => onDelete(s)}>
                {tr("삭제")}
              </button>
              <button type="button" onClick={() => setConfirmDeleteId(null)}>
                {tr("취소")}
              </button>
            </>
          ) : (
            <>
              <button type="button" onClick={() => onConnect(s)}>
                {tr("접속")}
              </button>
              {onSplit && (
                <button type="button" onClick={() => onSplit(s)} title={tr("지금 보고 있는 창 옆에 분할해서 열기")}>
                  {tr("분할")}
                </button>
              )}
              <button type="button" onClick={() => onEdit(s)}>
                {tr("편집")}
              </button>
              <button type="button" onClick={() => onDuplicate(s)}>
                {tr("복제")}
              </button>
              <button type="button" onClick={() => setConfirmDeleteId(s.id)}>
                {tr("삭제")}
              </button>
            </>
          )}
        </div>
      </div>
    );
  }

  /** 끌고 있을 때 이곳이 놓을 곳이면 표시한다. */
  const dropClass = (target: DropTarget) => (drag && drag.target === target ? "drop-target" : "");
  // 폴더에 든 세션을 끌 때, 폴더 밖 세션이 없으면 꺼내 놓을 곳을 따로 보여 준다.
  const showLooseDrop = !!drag && loose.length === 0 && drag.ids.some((id) => byId.get(id)?.group);

  return (
    <div className={`session-list ${drag ? "dragging-sessions" : ""}`}>
      <div className="sidebar-section-header">
        <button
          type="button"
          className="section-toggle"
          onClick={toggleSection}
          aria-expanded={!sectionCollapsed}
          title={sectionCollapsed ? tr("펼치기") : tr("접기")}
        >
          <Chevron open={!sectionCollapsed} />
          {tr("저장된 세션")}
          {sessions.length > 0 && <span className="session-group-count">{sessions.length}</span>}
        </button>
        <div className="section-header-actions">
          <button
            type="button"
            className="icon-button"
            aria-haspopup="menu"
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              setImportMenu({ x: rect.left, y: rect.bottom + 2 });
            }}
            title={`${tr("세션 가져오기")}: ${tr("다른 곳에 저장된 접속 정보를 세션으로 가져오기")}`}
            aria-label={tr("세션 가져오기")}
          >
            <ImportIcon />
          </button>
          <button type="button" className="link-button" onClick={() => onNew()}>
            {tr("+ 새 세션")}
          </button>
        </div>
      </div>

      {!sectionCollapsed && (
        <>
          <input
            className="session-search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={tr("이름, 호스트, 폴더 검색")}
          />
          {sessions.length === 0 && groupNames.length === 0 && (
            <p className="hint">{tr("저장된 세션이 없습니다. \"+ 새 세션\"으로 추가하세요.")}</p>
          )}
          {nothingFound && <p className="hint">{tr("검색 결과가 없습니다.")}</p>}
        </>
      )}

      {!sectionCollapsed &&
        [
          { key: FAVORITES_KEY, label: tr("즐겨찾기"), icon: <StarIcon filled />, items: favorites },
          { key: RECENT_KEY, label: tr("최근 접속"), icon: <ClockIcon />, items: recent },
        ]
          .filter((section) => section.items.length > 0)
          .map((section) => {
            const expanded = !collapsed.has(section.key);
            return (
              <div key={section.key} className="session-group named pinned">
                <button
                  type="button"
                  className="session-group-header"
                  onClick={() => toggleGroup(section.key)}
                  aria-expanded={expanded}
                  title={expanded ? tr("접기") : tr("펼치기")}
                >
                  <Chevron open={expanded} />
                  {section.icon}
                  <span className="session-group-name">{section.label}</span>
                  <span className="session-group-count">{section.items.length}</span>
                </button>
                {expanded && (
                  <div className="session-group-items">{section.items.map((s) => renderSession(s, section.key))}</div>
                )}
              </div>
            );
          })}

      {!sectionCollapsed && (
        <>
          {/* 즐겨찾기·최근 접속과 나눠, 접기·펼치기가 아래 폴더들에만 걸린다는 것을 보여 준다.
              좁으면 글자를 숨기고 아이콘만 보인다 (App.css의 @container). 설명은 title로 본다. */}
          {!searching && (sessions.length > 0 || groupNames.length > 0) && (
            <div className="session-list-toolbar">
              <span className="session-list-toolbar-title">{tr("모든 세션")}</span>
              <button
                type="button"
                className="text-button toolbar-end"
                onClick={() => setCreating({ moveIds: [] })}
                title={`${tr("새 폴더")}: ${tr("빈 폴더 만들기. 세션을 폴더로 끌어 놓거나 우클릭 메뉴의 \"폴더로 옮기기\"로 넣습니다.")}`}
              >
                <NewFolderIcon />
                <span className="text-button-label">{tr("새 폴더")}</span>
              </button>
              {groupNames.length > 0 && (
                <button
                  type="button"
                  className="text-button"
                  onClick={toggleAllGroups}
                  title={anyGroupExpanded ? tr("모든 폴더 접기") : tr("모든 폴더 펼치기")}
                >
                  <CollapseAllIcon collapse={anyGroupExpanded} />
                  <span className="text-button-label">{anyGroupExpanded ? tr("모두 접기") : tr("모두 펼치기")}</span>
                </button>
              )}
            </div>
          )}
          {creating && (
            <FolderNameInput
              existing={groupNames}
              onSubmit={createFolder}
              onCancel={() => setCreating(null)}
            />
          )}
          {showLooseDrop && (
            <div className={`session-drop-zone ${dropClass(null)}`} data-drop-group="">
              {tr("여기에 놓으면 폴더 밖으로 꺼냅니다")}
            </div>
          )}
          {loose.length > 0 && (
            <div className={`session-group ${dropClass(null)}`} data-drop-group="">
              <div className="session-group-items">{loose.map((s) => renderSession(s))}</div>
            </div>
          )}
          {folders.map(({ name, items }) => {
            const expanded = searching || !collapsed.has(name);
            const openCount = items.filter((s) => open.has(s.id)).length;
            const all = sessions.filter((s) => s.group === name).length;
            return (
              <div key={name} className={`session-group named ${dropClass(name)}`} data-drop-group={name}>
                {renaming === name ? (
                  <FolderNameInput
                    initial={name}
                    existing={groupNames.filter((g) => g !== name)}
                    onSubmit={(next) => rename(name, next)}
                    onCancel={() => setRenaming(null)}
                  />
                ) : (
                  <button
                    type="button"
                    className="session-group-header"
                    onClick={() => toggleGroup(name)}
                    onKeyDown={(e) => onFolderKeyDown(name, e)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setFolderMenu({ x: e.clientX, y: e.clientY, name });
                    }}
                    aria-expanded={expanded}
                    title={`${name}\n${tr("클릭: 접기·펼치기, 우클릭: 폴더 메뉴")}`}
                  >
                    <Chevron open={expanded} />
                    <FolderIcon />
                    <span className="session-group-name">{name}</span>
                    {openCount > 0 && <span className="status-dot connected" title={tr("열린 세션 {{openCount}}개", { openCount })} />}
                    <span className="session-group-count">{searching ? items.length : all}</span>
                  </button>
                )}
                {confirmDeleteGroup === name && (
                  <div className="folder-confirm">
                    <span>
                      {all > 0
                        ? tr("폴더를 지울까요? 안의 세션 {{count}}개는 지우지 않고 폴더 밖으로 꺼냅니다.", { count: all })
                        : tr("빈 폴더를 지울까요?")}
                    </span>
                    <div className="folder-confirm-actions">
                      <button
                        type="button"
                        className="danger"
                        autoFocus
                        onClick={() => {
                          setConfirmDeleteGroup(null);
                          onDeleteGroup(name);
                        }}
                      >
                        {tr("폴더 삭제")}
                      </button>
                      <button type="button" onClick={() => setConfirmDeleteGroup(null)}>
                        {tr("취소")}
                      </button>
                    </div>
                  </div>
                )}
                {expanded && (
                  <div className="session-group-items">
                    {items.map((s) => renderSession(s))}
                    {items.length === 0 && !searching && (
                      <p className="hint folder-empty">{tr("빈 폴더입니다. 세션을 여기로 끌어 놓으세요.")}</p>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </>
      )}

      {drag && (
        <div className="drag-ghost" style={{ left: drag.x + 14, top: drag.y + 10 }}>
          {drag.label}
        </div>
      )}
      {menu && (
        <ContextMenu x={menu.x} y={menu.y} items={menuItems(menu.session, menu.x, menu.y)} onClose={() => setMenu(null)} />
      )}
      {moveMenu && <ContextMenu x={moveMenu.x} y={moveMenu.y} items={moveMenuItems(moveMenu.ids)} onClose={() => setMoveMenu(null)} />}
      {folderMenu && (
        <ContextMenu x={folderMenu.x} y={folderMenu.y} items={folderMenuItems(folderMenu.name)} onClose={() => setFolderMenu(null)} />
      )}
      {importMenu && (
        <ContextMenu
          x={importMenu.x}
          y={importMenu.y}
          items={[
            { label: tr("SSH 설정 파일 (~/.ssh/config)"), onSelect: () => onImport("sshConfig") },
            { label: tr("PuTTY·KiTTY 저장 세션"), onSelect: () => onImport("putty") },
          ]}
          onClose={() => setImportMenu(null)}
        />
      )}
    </div>
  );
}
