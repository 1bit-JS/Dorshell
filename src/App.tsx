import { useCallback, useEffect, useRef, useState } from "react";

import { ConnectForm } from "./components/sessions/ConnectForm";
import { SecretPrompt } from "./components/sessions/SecretPrompt";
import { SessionEditor, emptySession } from "./components/sessions/SessionEditor";
import { SessionList } from "./components/sessions/SessionList";
import { TerminalView } from "./components/terminal/TerminalView";
import {
  type SavedSession,
  type SecretRequest,
  deleteSession,
  listSessions,
  saveSession,
  secretRequests,
  toTarget,
  touchSession,
} from "./lib/sessions";
import type { ConnectParams } from "./lib/ssh";
import { type SessionStatus, TerminalSession } from "./lib/terminalSession";
import "./App.css";

function statusText(status: SessionStatus) {
  switch (status.state) {
    case "connecting":
      return "접속 중";
    case "connected":
      return "연결됨";
    case "closed":
      return status.error ? "오류" : "연결 종료";
  }
}

function sessionTitle({ target, jump }: ConnectParams, name?: string) {
  const address = `${target.username}@${target.host}:${target.port}`;
  const title = name ? `${name} — ${address}` : address;
  return jump ? `${title}  ←  ${jump.host}` : title;
}

interface PendingConnect {
  session: SavedSession;
  jump: SavedSession | null;
  requests: SecretRequest[];
}

type SidebarTab = "sessions" | "quick";

function App() {
  const [terminal, setTerminal] = useState<{ session: TerminalSession; name?: string } | null>(null);
  const [status, setStatus] = useState<SessionStatus | null>(null);
  const current = useRef<TerminalSession | null>(null);

  const [tab, setTab] = useState<SidebarTab>("sessions");
  const [sessions, setSessions] = useState<SavedSession[]>([]);
  const [editing, setEditing] = useState<SavedSession | null>(null);
  const [pending, setPending] = useState<PendingConnect | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(() => {
    listSessions()
      .then(setSessions)
      .catch((e) => setError(String(e)));
  }, []);
  useEffect(reload, [reload]);

  function startTerminal(params: ConnectParams, name?: string) {
    current.current?.dispose();
    // 이미 정리된 이전 세션의 늦은 이벤트가 상태를 덮어쓰지 않도록 한다.
    const next = new TerminalSession(params, (s) => {
      if (current.current === next) setStatus(s);
    });
    current.current = next;
    setTerminal({ session: next, name });
    // 터미널이 DOM에 붙어 크기가 정해진 다음 접속한다.
    requestAnimationFrame(() => next.connect());
  }

  async function connectSaved(session: SavedSession) {
    setError(null);
    const jump = session.jumpId ? (sessions.find((s) => s.id === session.jumpId) ?? null) : null;
    if (jump?.jumpId) {
      setError(`점프 서버 "${jump.name}"에도 점프 서버가 설정되어 있습니다. 다단계 점프는 아직 지원하지 않습니다.`);
      return;
    }
    try {
      const requests = await secretRequests(session, jump);
      if (requests.length > 0) setPending({ session, jump, requests });
      else finishConnect(session, jump, { target: "", jump: "" });
    } catch (e) {
      setError(String(e));
    }
  }

  function finishConnect(session: SavedSession, jump: SavedSession | null, secrets: Record<"target" | "jump", string>) {
    setPending(null);
    startTerminal({ target: toTarget(session, secrets.target), jump: jump && toTarget(jump, secrets.jump) }, session.name);
    touchSession(session.id).then(reload, () => {});
  }

  async function save(session: SavedSession) {
    await saveSession(session);
    setEditing(null);
    reload();
  }

  async function remove(session: SavedSession) {
    try {
      await deleteSession(session.id);
    } catch (e) {
      setError(String(e));
    }
    reload();
  }

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="tabs">
          <button type="button" className={tab === "sessions" ? "active" : ""} onClick={() => setTab("sessions")}>
            세션
          </button>
          <button type="button" className={tab === "quick" ? "active" : ""} onClick={() => setTab("quick")}>
            빠른 접속
          </button>
        </div>
        {error && (
          <p className="error" onClick={() => setError(null)} title="클릭해서 닫기">
            {error}
          </p>
        )}
        {tab === "sessions" ? (
          <SessionList
            sessions={sessions}
            onConnect={connectSaved}
            onNew={() => setEditing(emptySession)}
            onEdit={setEditing}
            onDuplicate={(s) => setEditing({ ...s, id: "", name: `${s.name} (복사본)`, lastConnectedAt: null })}
            onDelete={remove}
          />
        ) : (
          <ConnectForm busy={status?.state === "connecting"} onConnect={(params) => startTerminal(params)} />
        )}
      </aside>

      <main className="workspace">
        {terminal ? (
          <>
            <div className="session-bar">
              <span className={`status-dot ${status?.state ?? ""}`} />
              <span className="session-title">{sessionTitle(terminal.session.params, terminal.name)}</span>
              {status && <span className="session-status">{statusText(status)}</span>}
            </div>
            <TerminalView session={terminal.session} />
          </>
        ) : (
          <div className="empty">세션을 더블클릭하거나 빠른 접속으로 연결하세요.</div>
        )}
      </main>

      {editing && <SessionEditor initial={editing} sessions={sessions} onSave={save} onClose={() => setEditing(null)} />}
      {pending && (
        <SecretPrompt
          title={`${pending.session.name} 접속`}
          requests={pending.requests}
          onSubmit={(values) => finishConnect(pending.session, pending.jump, values)}
          onCancel={() => setPending(null)}
        />
      )}
    </div>
  );
}

export default App;
