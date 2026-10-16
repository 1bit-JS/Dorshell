import { useState } from "react";

import { type SavedSession, sessionAddress } from "../../lib/sessions";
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

export function SessionList({ sessions, open, onConnect, onShowTab, onNew, onEdit, onDuplicate, onDelete }: Props) {
  const [query, setQuery] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const groups = groupSessions(sessions.filter((s) => matches(s, query)));

  return (
    <div className="session-list">
      <div className="sidebar-section-header">
        <span>저장된 세션</span>
        <button type="button" className="link-button" onClick={onNew}>
          + 새 세션
        </button>
      </div>
      <input className="session-search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="이름, 호스트, 그룹 검색" />

      {sessions.length === 0 && <p className="hint">저장된 세션이 없습니다. "+ 새 세션"으로 추가하세요.</p>}
      {sessions.length > 0 && groups.length === 0 && <p className="hint">검색 결과가 없습니다.</p>}

      {groups.map((group) => (
        <div key={group.name ?? ""} className="session-group">
          {group.name && <div className="session-group-name">{group.name}</div>}
          {group.items.map((s) => {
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
                    {s.name}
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
          })}
        </div>
      ))}
    </div>
  );
}
