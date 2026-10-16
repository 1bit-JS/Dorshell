import { useCallback, useEffect, useState } from "react";

import { QuickConnectDialog } from "./components/sessions/QuickConnectDialog";
import { SecretPrompt } from "./components/sessions/SecretPrompt";
import { SessionEditor, emptySession } from "./components/sessions/SessionEditor";
import { type OpenState, SessionList } from "./components/sessions/SessionList";
import { TerminalTabs, statusText } from "./components/terminal/TerminalTabs";
import { TerminalView } from "./components/terminal/TerminalView";
import {
  type SavedSession,
  type SecretRequest,
  deleteSession,
  findSavedTarget,
  fromTarget,
  listSessions,
  saveSession,
  secretRequests,
  toTarget,
  touchSession,
} from "./lib/sessions";
import type { ConnectParams, Target } from "./lib/ssh";
import { type SessionStatus, TerminalSession } from "./lib/terminalSession";
import "./App.css";

/** 터미널 탭 하나. 접속 정보(비밀번호 포함)는 탭이 열려 있는 동안 메모리에만 있다. */
interface Tab {
  id: string;
  /** 저장된 세션에서 연 탭이면 그 세션 ID. */
  savedId: string | null;
  title: string;
  session: TerminalSession;
  status: SessionStatus;
}

interface PendingConnect {
  session: SavedSession;
  jump: SavedSession | null;
  requests: SecretRequest[];
}

const STATUS_RANK = { connected: 2, connecting: 1, closed: 0 } as const;

function address({ target, jump }: ConnectParams) {
  const main = `${target.username}@${target.host}:${target.port}`;
  return jump ? `${main} ← ${jump.username}@${jump.host}:${jump.port}` : main;
}

function App() {
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const activeTab = tabs.find((t) => t.id === activeId) ?? null;

  const [sessions, setSessions] = useState<SavedSession[]>([]);
  const [editing, setEditing] = useState<SavedSession | null>(null);
  const [pending, setPending] = useState<PendingConnect | null>(null);
  const [quickConnect, setQuickConnect] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(() => {
    listSessions()
      .then(setSessions)
      .catch((e) => setError(String(e)));
  }, []);
  useEffect(reload, [reload]);

  // 저장된 세션별로 열린 탭 상태를 요약한다.
  const openStates = new Map<string, OpenState>();
  for (const tab of tabs) {
    if (!tab.savedId) continue;
    const prev = openStates.get(tab.savedId);
    const better = !prev || STATUS_RANK[tab.status.state] > STATUS_RANK[prev.status.state];
    openStates.set(tab.savedId, {
      status: better ? tab.status : prev.status,
      tabCount: (prev?.tabCount ?? 0) + 1,
      active: (prev?.active ?? false) || tab.id === activeId,
    });
  }

  function openTab(params: ConnectParams, title: string, savedId: string | null) {
    const id = crypto.randomUUID();
    const session = new TerminalSession(params, (status) =>
      setTabs((ts) => ts.map((t) => (t.id === id ? { ...t, status } : t))),
    );
    setTabs((ts) => [...ts, { id, savedId, title, session, status: { state: "connecting" } }]);
    setActiveId(id);
    // 터미널이 DOM에 붙어 크기가 정해진 다음 접속한다.
    requestAnimationFrame(() => session.connect());
  }

  function closeTab(id: string) {
    const index = tabs.findIndex((t) => t.id === id);
    if (index < 0) return;
    tabs[index].session.dispose();
    const rest = tabs.filter((t) => t.id !== id);
    setTabs(rest);
    if (id === activeId) setActiveId((rest[index] ?? rest[index - 1])?.id ?? null);
  }

  function showTab(session: SavedSession) {
    // 같은 세션의 탭이 여러 개면 지금 탭 다음 것으로 돌아가며 이동한다.
    const own = tabs.filter((t) => t.savedId === session.id);
    const next = own[(own.findIndex((t) => t.id === activeId) + 1) % own.length];
    if (next) setActiveId(next.id);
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
    const params = { target: toTarget(session, secrets.target), jump: jump && toTarget(jump, secrets.jump) };
    openTab(params, session.name, session.id);
    touchSession(session.id).then(reload, () => {});
  }

  async function quickConnectTo(params: ConnectParams, saveAs: string | null) {
    setQuickConnect(false);
    let savedId: string | null = null;
    if (saveAs !== null) {
      try {
        savedId = await saveQuickConnect(params, saveAs);
        reload();
      } catch (e) {
        setError(`세션 저장 실패: ${e}`);
      }
    }
    const title = saveAs || `${params.target.username}@${params.target.host}`;
    openTab(params, title, savedId);
    if (savedId) touchSession(savedId).then(reload, () => {});
  }

  /** 빠른 접속 정보를 세션으로 저장한다. 점프 서버는 같은 세션이 이미 있으면 그것을 쓴다. */
  async function saveQuickConnect({ target, jump }: ConnectParams, name: string) {
    const saveTarget = async (t: Target, sessionName: string) => saveSession(fromTarget(t, sessionName));
    const jumpId = jump ? (findSavedTarget(sessions, jump) ?? (await saveTarget(jump, ""))).id : null;
    const saved = await saveSession({ ...fromTarget(target, name), jumpId });
    return saved.id;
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
    // 열린 탭은 그대로 두되, 더 이상 저장된 세션과 연결되지 않는다.
    setTabs((ts) => ts.map((t) => (t.savedId === session.id ? { ...t, savedId: null } : t)));
    reload();
  }

  return (
    <div className="app">
      <aside className="sidebar">
        <button type="button" className="quick-connect-button" onClick={() => setQuickConnect(true)}>
          빠른 접속
          <span className="hint">저장하지 않고 바로 접속</span>
        </button>
        {error && (
          <p className="error" onClick={() => setError(null)} title="클릭해서 닫기">
            {error}
          </p>
        )}
        <SessionList
          sessions={sessions}
          open={openStates}
          onConnect={connectSaved}
          onShowTab={showTab}
          onNew={() => setEditing(emptySession)}
          onEdit={setEditing}
          onDuplicate={(s) => setEditing({ ...s, id: "", name: `${s.name} (복사본)`, lastConnectedAt: null })}
          onDelete={remove}
        />
      </aside>

      <main className="workspace">
        {activeTab ? (
          <>
            <TerminalTabs
              tabs={tabs.map((t) => ({ id: t.id, title: t.title, tooltip: address(t.session.params), status: t.status }))}
              activeId={activeId}
              onSelect={setActiveId}
              onClose={closeTab}
            />
            {activeTab.status.state === "closed" && (
              <div className={`session-notice ${activeTab.status.error ? "error" : ""}`}>
                <span>
                  {statusText(activeTab.status)}
                  {activeTab.status.error && `: ${activeTab.status.error}`}
                </span>
                <button type="button" onClick={() => activeTab.session.connect()}>
                  다시 연결
                </button>
              </div>
            )}
            <TerminalView key={activeTab.id} session={activeTab.session} />
          </>
        ) : (
          <div className="empty">
            <p>열린 세션이 없습니다.</p>
            <p className="hint">왼쪽 목록에서 세션을 더블클릭하거나 "빠른 접속"을 누르세요.</p>
          </div>
        )}
      </main>

      {quickConnect && <QuickConnectDialog onConnect={quickConnectTo} onClose={() => setQuickConnect(false)} />}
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
