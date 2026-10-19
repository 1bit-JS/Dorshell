import { useEffect, useRef } from "react";

import type { TerminalSession } from "../../lib/terminalSession";
import "@xterm/xterm/css/xterm.css";

interface Props {
  session: TerminalSession;
  /** 이 창에 키보드 포커스를 준다 (활성 창). */
  focused: boolean;
}

export function TerminalView({ session, focused }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = containerRef.current!;
    session.attach(container);
    // 분할 경계를 끌거나 창 크기가 바뀌면 행·열을 다시 맞춘다.
    const observer = new ResizeObserver(() => session.fit());
    observer.observe(container);
    // 웹 폰트가 늦게 로드되면 글자 폭이 바뀌므로 다시 맞춘다.
    document.fonts.ready.then(() => session.fit());
    return () => observer.disconnect();
  }, [session]);

  useEffect(() => {
    if (focused) session.focus();
  }, [session, focused]);

  return (
    <div className="terminal-view">
      <div className="terminal-host" ref={containerRef} />
    </div>
  );
}
