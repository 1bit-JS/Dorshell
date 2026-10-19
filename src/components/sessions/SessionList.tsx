import { useState } from "react";

import { type SavedSession, sessionAddress, sessionGroups } from "../../lib/sessions";
import type { SessionStatus } from "../../lib/terminalSession";
import { statusClass, statusText } from "../terminal/TerminalTabs";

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
  /** 이미 열린 세션을 클릭했을 때 그 탭으로 이동한다. */
  onShowTab: (session: SavedSession) => void;
  onNew: () => void;
  onEdit: (session: SavedSession) => void;
  onDuplicate: (session: SavedSession) => void;
  onDelete: (session: SavedSession) => void;
}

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

function Chevron({ open }: { open: boolean }) {
  return (
    <svg className={`chevron ${open ? "open" : ""}`} viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
      <path d="M6 4l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function FolderIcon() {
  return (
    <svg className="folder-icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path
        d="M1.75 4.25c0-.69.56-1.25 1.25-1.25h3.1l1.4 1.5H13c.69 0 1.25.56 1.25 1.25v6.25c0 .69-.56 1.25-1.25 1.25H3c-.69 0-1.25-.56-1.25-1.25z"
        fill="currentColor"
        opacity="0.85"
      />
    </svg>
  );
}

function KeyIcon() {
  return (
    <svg className="saved-secret-icon" viewBox="0 0 16 16" width="12" height="12" aria-label="비밀번호 저장됨">
      <title>비밀번호 저장됨</title>
      <circle cx="5" cy="8" r="2.75" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M7.75 8h6M11.5 8v2.25M13.75 8v1.75" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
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

export function SessionList({ sessions, open, onConnect, onShowTab, onNew, onEdit, onDuplicate, onDelete }: Props) {
  const [query, setQuery] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(loadCollapsed);
  const [sectionCollapsed, setSectionCollapsed] = useState(loadSectionCollapsed);
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const groups = groupSessions(sessions.filter((s) => matches(s, query)));
  // 검색 중에는 접힌 그룹도 펼쳐서 결과를 보여 준다.
  const searching = query.trim() !== "";
  const groupNames = sessionGroups(sessions);
  const anyGroupExpanded = groupNames.some((g) => !collapsed.has(g));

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

  function renderSession(s: SavedSession) {
    const jump = s.jumpId ? byId.get(s.jumpId) : undefined;
    const state = open.get(s.id);
    return (
      <div
        key={s.id}
        className={`session-item ${state?.active ? "active" : ""}`}
        tabIndex={0}
        title={
          state
            ? `${statusText(state.status)} · 열린 탭 ${state.tabCount}개 (클릭: 탭으로 이동, 더블클릭: 새 탭으로 접속)`
            : "더블클릭하거나 Enter를 눌러 접속"
        }
        onClick={(e) => state && !(e.target as HTMLElement).closest("button") && onShowTab(s)}
        onDoubleClick={() => onConnect(s)}
        onKeyDown={(e) => e.key === "Enter" && e.target === e.currentTarget && onConnect(s)}
      >
        <div className="session-item-text">
          <span className="session-name">
            {state && <span className={`status-dot ${statusClass(state.status)}`} />}
            <span className="session-name-text">{s.name}</span>
            {s.hasSecret && <KeyIcon />}
            {state && state.tabCount > 1 && <span className="tab-count">{state.tabCount}</span>}
          </span>
          <span className="session-address">
            {sessionAddress(s)}
            {jump && ` ← ${jump.name}`}
          </span>
        </div>
        <div className="session-actions">
          {confirmDeleteId === s.id ? (
            <>
              <button type="button" className="danger" onClick={() => onDelete(s)}>
                삭제
              </button>
              <button type="button" onClick={() => setConfirmDeleteId(null)}>
                취소
              </button>
            </>
          ) : (
            <>
              <button type="button" onClick={() => onConnect(s)}>
                접속
              </button>
              <button type="button" onClick={() => onEdit(s)}>
                편집
              </button>
              <button type="button" onClick={() => onDuplicate(s)}>
                복제
              </button>
              <button type="button" onClick={() => setConfirmDeleteId(s.id)}>
                삭제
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
          title={sectionCollapsed ? "펼치기" : "접기"}
        >
          <Chevron open={!sectionCollapsed} />
          저장된 세션
          {sessions.length > 0 && <span className="session-group-count">{sessions.length}</span>}
        </button>
        <span className="section-actions">
          {!sectionCollapsed && groupNames.length > 0 && (
            <button
              type="button"
              className="icon-button"
              onClick={toggleAllGroups}
              title={anyGroupExpanded ? "모든 그룹 접기" : "모든 그룹 펼치기"}
              aria-label={anyGroupExpanded ? "모든 그룹 접기" : "모든 그룹 펼치기"}
            >
              <CollapseAllIcon collapse={anyGroupExpanded} />
            </button>
          )}
          <button type="button" className="link-button" onClick={onNew}>
            + 새 세션
          </button>
        </span>
      </div>

      {!sectionCollapsed && (
        <>
          <input
            className="session-search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="이름, 호스트, 그룹 검색"
          />
          {sessions.length === 0 && <p className="hint">저장된 세션이 없습니다. "+ 새 세션"으로 추가하세요.</p>}
          {sessions.length > 0 && groups.length === 0 && <p className="hint">검색 결과가 없습니다.</p>}
        </>
      )}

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
                title={expanded ? "접기" : "펼치기"}
              >
                <Chevron open={expanded} />
                <FolderIcon />
                <span className="session-group-name">{group.name}</span>
                {openCount > 0 && <span className="status-dot connected" title={`열린 세션 ${openCount}개`} />}
                <span className="session-group-count">{group.items.length}</span>
              </button>
            )}
            {expanded && <div className="session-group-items">{group.items.map(renderSession)}</div>}
          </div>
        );
      })}
    </div>
  );
}
