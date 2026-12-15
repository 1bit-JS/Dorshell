import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import type { TerminalSession } from "../../lib/terminalSession";
import { onTerminalSettings, terminalSettings } from "../../lib/terminalSettings";
import { themeById } from "../../lib/terminalThemes";
import { logPath, revealLogFile, useLogging } from "../../lib/sessionLog";
import { ContextMenu } from "../common/ContextMenu";
import { LogToast } from "./LogToast";
import "@xterm/xterm/css/xterm.css";
import { tr } from "../../lib/i18n";

interface Props {
  session: TerminalSession;
  /** 이 창에 키보드 포커스를 준다 (활성 창). */
  focused: boolean;
}

export function TerminalView({ session, focused }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const logging = useLogging(session.logKey ? [session.logKey] : []);
  const [menu, setMenu] = useState<{ x: number; y: number; selection: boolean } | null>(null);
  // 터미널 둘레 여백도 테마 배경색으로 칠한다.
  const [background, setBackground] = useState(() => themeById(terminalSettings().theme).colors.background);
  useEffect(() => onTerminalSettings((s) => setBackground(themeById(s.theme).colors.background)), []);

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
    <div
      className="terminal-view"
      style={{ background }}
      // 끌어서 고른 글자를 우클릭으로 복사하거나, 클립보드 글자를 붙여 넣는다.
      onContextMenu={(e) => {
        e.preventDefault();
        setMenu({ x: e.clientX, y: e.clientY, selection: session.hasSelection() });
      }}
    >
      <div className="terminal-host" ref={containerRef} />
      <LogToast logKey={session.logKey} />
      {menu &&
        createPortal(
          <ContextMenu
            x={menu.x}
            y={menu.y}
            onClose={() => {
              setMenu(null);
              session.focus();
            }}
            items={[
              {
                label: tr("복사"),
                shortcut: "Ctrl+C",
                disabled: !menu.selection,
                onSelect: () => void session.copySelection(),
              },
              { label: tr("붙여넣기"), shortcut: "Ctrl+V", onSelect: () => void session.pasteClipboard() },
              null,
              { label: tr("모두 선택"), onSelect: () => session.selectAll() },
              { label: tr("스크롤 기록 지우기"), onSelect: () => session.clearScrollback() },
              ...(session.logKey
                ? [
                    null,
                    logging
                      ? { label: tr("기록 중지"), onSelect: () => session.stopLog() }
                      : { label: tr("기록 시작 (셸 출력을 파일로)"), onSelect: () => void session.startLog() },
                    ...(logging
                      ? [
                          {
                            label: tr("로그 파일 보기"),
                            onSelect: () => {
                              const path = session.logKey && logPath(session.logKey);
                              if (path) revealLogFile(path).catch(() => {});
                            },
                          },
                        ]
                      : []),
                  ]
                : []),
            ]}
          />,
          document.body,
        )}
    </div>
  );
}
