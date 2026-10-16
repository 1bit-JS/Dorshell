import { useState } from "react";

import { type SavedSession, sessionAddress } from "../../lib/sessions";

interface Props {
  sessions: SavedSession[];
  onConnect: (session: SavedSession) => void;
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

export function SessionList({ sessions, onConnect, onNew, onEdit, onDuplicate, onDelete }: Props) {
  const [query, setQuery] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const groups = groupSessions(sessions.filter((s) => matches(s, query)));

  return (
    <div className="session-list">
      <div className="session-list-toolbar">
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="세션 검색" />
        <button type="button" onClick={onNew} title="새 세션">
          + 새 세션
        </button>
      </div>

      {sessions.length === 0 && <p className="hint">저장된 세션이 없습니다. "+ 새 세션"으로 추가하세요.</p>}
      {sessions.length > 0 && groups.length === 0 && <p className="hint">검색 결과가 없습니다.</p>}

      {groups.map((group) => (
        <div key={group.name ?? ""} className="session-group">
          {group.name && <div className="session-group-name">{group.name}</div>}
          {group.items.map((s) => {
            const jump = s.jumpId ? byId.get(s.jumpId) : undefined;
            return (
              <div
                key={s.id}
                className="session-item"
                tabIndex={0}
                title="더블클릭하거나 Enter를 눌러 접속"
                onDoubleClick={() => onConnect(s)}
                onKeyDown={(e) => e.key === "Enter" && e.target === e.currentTarget && onConnect(s)}
              >
                <div className="session-item-text">
                  <span className="session-name">{s.name}</span>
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
