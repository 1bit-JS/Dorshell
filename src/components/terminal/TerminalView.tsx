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
    return () => observer.disconnect();
  }, [session]);

  return <div className="terminal-view" ref={containerRef} />;
}
