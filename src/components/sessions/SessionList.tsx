import { useState } from "react";

import { type SavedSession, recentSessions, sessionAddress, sessionGroups } from "../../lib/sessions";
import type { ImportSource } from "../../lib/sshConfig";
import type { SessionStatus } from "../../lib/terminalSession";
import { ContextMenu, type MenuEntry } from "../common/ContextMenu";
import { Chevron, ClockIcon, FolderIcon, ImportIcon, KeyIcon, StarIcon } from "../common/icons";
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
  open: Map<string, OpenState>;
  onConnect: (session: SavedSession) => void;
  /** 지금 보고 있는 창 옆에 분할해서 연다. 열린 창이 없으면 없다. */
  onSplit?: (session: SavedSession) => void;
  /** 이미 열린 세션을 클릭했을 때 그 탭으로 이동한다. */
  onShowTab: (session: SavedSession) => void;
  onNew: () => void;
  /** 다른 곳(`~/.ssh/config`, PuTTY)에서 세션 가져오기. */
  onImport: (source: ImportSource) => void;
  onEdit: (session: SavedSession) => void;
  onDuplicate: (session: SavedSession) => void;
  onDelete: (session: SavedSession) => void;
  onToggleFavorite: (session: SavedSession) => void;
}

/** 최근 접속 묶음에 보여 줄 세션 수. */
export const RECENT_LIMIT = 5;

/** 즐겨찾기·최근 접속 묶음의 접힘 상태를 그룹과 같은 곳에 저장할 때 쓰는 이름 (그룹 이름과 겹치지 않게). */
const FAVORITES_KEY = "\u0001favorites";
const RECENT_KEY = "\u0001recent";

function matches(s: SavedSession, query: string) {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [s.name, s.host, s.username, s.group ?? ""].some((v) => v.toLowerCase().includes(q));
}

/** 같은 그룹끼리 묶는다. 목록은 이미 그룹 순으로 정렬되어 온다. */
function groupSessions(sessions: SavedSession[]) {
  const groups: { name: string | null; items: SavedSession[] }[] = [];
  for (const s of sessions) {
    const last = groups[groups.length - 1];
    if (last && last.name === s.group) last.items.push(s);
    else groups.push({ name: s.group, items: [s] });
  }
  return groups;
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
}: Props) {
  const [query, setQuery] = useState("");
  const [menu, setMenu] = useState<{ x: number; y: number; session: SavedSession } | null>(null);
  /** "가져오기" 단추의 메뉴 위치. */
  const [importMenu, setImportMenu] = useState<{ x: number; y: number } | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(loadCollapsed);
  const [sectionCollapsed, setSectionCollapsed] = useState(loadSectionCollapsed);
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const groups = groupSessions(sessions.filter((s) => matches(s, query)));
  // 검색 중에는 접힌 그룹도 펼쳐서 결과를 보여 준다.
  const searching = query.trim() !== "";
  const groupNames = sessionGroups(sessions);
  const anyGroupExpanded = groupNames.some((g) => !collapsed.has(g));
  // 즐겨찾기와 최근 접속은 검색 중에는 숨긴다 (검색 결과는 아래 그룹에 나온다).
  const favorites = searching ? [] : sessions.filter((s) => s.favorite);
  const recent = searching ? [] : recentSessions(sessions, RECENT_LIMIT);

  function updateCollapsed(next: Set<string>) {
    saveCollapsed(next);
    setCollapsed(next);
  }

  function toggleGroup(name: string) {
    const next = new Set(collapsed);
    if (!next.delete(name)) next.add(name);
    updateCollapsed(next);
  }

  /** 하나라도 펼쳐져 있으면 모두 접고, 모두 접혀 있으면 모두 편다. */
  function toggleAllGroups() {
    updateCollapsed(anyGroupExpanded ? new Set(groupNames) : new Set());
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

  function menuItems(s: SavedSession): MenuEntry[] {
    return [
      { label: tr("접속"), onSelect: () => onConnect(s) },
      ...(onSplit ? [{ label: tr("분할해서 열기"), onSelect: () => onSplit(s) }] : []),
      null,
      { label: s.favorite ? tr("즐겨찾기 해제") : tr("즐겨찾기에 추가"), onSelect: () => onToggleFavorite(s) },
      { label: tr("편집"), onSelect: () => onEdit(s) },
      { label: tr("복제"), onSelect: () => onDuplicate(s) },
      null,
      { label: tr("삭제"), onSelect: () => setConfirmDeleteId(s.id), danger: true },
    ];
  }

  /** 세션 하나. 같은 세션이 즐겨찾기·최근 접속·그룹에 함께 나오므로 `where`로 구분한다. */
  function renderSession(s: SavedSession, where = "") {
    const jumps = jumpNames(s);
    const state = open.get(s.id);
    return (
      <div
        key={`${where}${s.id}`}
        className={`session-item ${state?.active ? "active" : ""}`}
        tabIndex={0}
        title={
          state
            ? tr("{{statusText}} · 열린 탭 {{tabCount}}개 (클릭: 탭으로 이동, 더블클릭: 새 탭으로 접속)", { statusText: statusText(state.status), tabCount: state.tabCount })
            : tr("더블클릭하거나 Enter를 눌러 접속")
        }
        onClick={(e) => state && !(e.target as HTMLElement).closest("button") && onShowTab(s)}
        onDoubleClick={() => onConnect(s)}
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

  return (
    <div className="session-list">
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
        <button type="button" className="link-button" onClick={onNew}>
          {tr("+ 새 세션")}
        </button>
      </div>

      {!sectionCollapsed && (
        <>
          <input
            className="session-search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={tr("이름, 호스트, 그룹 검색")}
          />
          {!searching && (
            <div className="session-list-toolbar">
              <button
                type="button"
                className="text-button"
                aria-haspopup="menu"
                onClick={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  setImportMenu({ x: rect.left, y: rect.bottom + 2 });
                }}
                title={tr("다른 곳에 저장된 접속 정보를 세션으로 가져오기")}
              >
                <ImportIcon />
                <span className="text-button-label">{tr("세션 가져오기")}</span>
              </button>
              {groupNames.length > 0 && (
                <button
                  type="button"
                  className="text-button"
                  onClick={toggleAllGroups}
                  title={anyGroupExpanded ? tr("모든 그룹 접기") : tr("모든 그룹 펼치기")}
                >
                  <CollapseAllIcon collapse={anyGroupExpanded} />
                  <span className="text-button-label">{anyGroupExpanded ? tr("접기") : tr("펼치기")}</span>
                </button>
              )}
            </div>
          )}
          {sessions.length === 0 && <p className="hint">{tr("저장된 세션이 없습니다. \"+ 새 세션\"으로 추가하세요.")}</p>}
          {sessions.length > 0 && groups.length === 0 && <p className="hint">{tr("검색 결과가 없습니다.")}</p>}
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

      {!sectionCollapsed && groups.map((group) => {
        const expanded = !group.name || searching || !collapsed.has(group.name);
        const openCount = group.items.filter((s) => open.has(s.id)).length;
        return (
          <div key={group.name ?? ""} className={`session-group ${group.name ? "named" : ""}`}>
            {group.name && (
              <button
                type="button"
                className="session-group-header"
                onClick={() => toggleGroup(group.name!)}
                aria-expanded={expanded}
                title={expanded ? tr("접기") : tr("펼치기")}
              >
                <Chevron open={expanded} />
                <FolderIcon />
                <span className="session-group-name">{group.name}</span>
                {openCount > 0 && <span className="status-dot connected" title={tr("열린 세션 {{openCount}}개", { openCount })} />}
                <span className="session-group-count">{group.items.length}</span>
              </button>
            )}
            {expanded && <div className="session-group-items">{group.items.map((s) => renderSession(s))}</div>}
          </div>
        );
      })}

      {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems(menu.session)} onClose={() => setMenu(null)} />}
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
