import { useRef, useState } from "react";

import { ConnectForm } from "./components/sessions/ConnectForm";
import { TerminalView } from "./components/terminal/TerminalView";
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

function sessionTitle({ target, jump }: ConnectParams) {
  const title = `${target.username}@${target.host}:${target.port}`;
  return jump ? `${title}  ←  ${jump.host}` : title;
}

function App() {
  const [session, setSession] = useState<TerminalSession | null>(null);
  const [status, setStatus] = useState<SessionStatus | null>(null);
  const current = useRef<TerminalSession | null>(null);

  function connect(params: ConnectParams) {
    current.current?.dispose();
    // 이미 정리된 이전 세션의 늦은 이벤트가 상태를 덮어쓰지 않도록 한다.
    const next = new TerminalSession(params, (s) => {
      if (current.current === next) setStatus(s);
    });
    current.current = next;
    setSession(next);
    // 터미널이 DOM에 붙어 크기가 정해진 다음 접속한다.
    requestAnimationFrame(() => next.connect());
  }


  return (
    <div className="app">
      <aside className="sidebar">
        <ConnectForm busy={status?.state === "connecting"} onConnect={connect} />
      </aside>
      <main className="workspace">
        {session ? (
          <>
            <div className="session-bar">
              <span className={`status-dot ${status?.state ?? ""}`} />
              <span className="session-title">{sessionTitle(session.params)}</span>
              {status && <span className="session-status">{statusText(status)}</span>}
            </div>
            <TerminalView session={session} />
          </>
        ) : (
          <div className="empty">왼쪽에서 접속 정보를 입력하세요.</div>
        )}
      </main>
    </div>
  );
}

export default App;
