import { useEffect, useRef } from "react";

import type { TerminalSession } from "../../lib/terminalSession";
import "@xterm/xterm/css/xterm.css";

export function TerminalView({ session }: { session: TerminalSession }) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = containerRef.current!;
    session.attach(container);
    const observer = new ResizeObserver(() => session.fit());
    observer.observe(container);
    // 웹 폰트가 늦게 로드되면 글자 폭이 바뀌므로 다시 맞춘다.
    document.fonts.ready.then(() => session.fit());
    return () => observer.disconnect();
  }, [session]);

  return (
    <div className="terminal-view">
      <div className="terminal-host" ref={containerRef} />
    </div>
  );
}
