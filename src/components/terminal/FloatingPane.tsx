import type { PointerEvent as ReactPointerEvent } from "react";

import type { PaneInfo } from "./PaneLayoutView";
import { statusClass, statusText } from "./TerminalTabs";
import { TerminalView } from "./TerminalView";
import { tr } from "../../lib/i18n";

/** 떠 있는 창의 위치·크기 (작업 영역 왼쪽 위 기준, px). */
export interface FloatRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface Props {
  pane: PaneInfo;
  rect: FloatRect;
  z: number;
  focused: boolean;
  onFocus: () => void;
  onChange: (rect: FloatRect) => void;
  /** 머리줄을 누르면 (창 옮기기와 탭 줄에 놓기를 함께 시작한다). */
  onHeaderPointerDown: (e: ReactPointerEvent) => void;
  /** 원래 자리(떼어 낸 탭·분할 위치)로 돌려놓는다. */
  onReturn: () => void;
  onClose: () => void;
  onMenu: (x: number, y: number) => void;
  onReconnect: () => void;
}

const MIN_W = 280;
const MIN_H = 160;

/** 앱 화면 위에 떠 있는 터미널 창. 머리줄로 옮기고 오른쪽 아래 모서리로 크기를 바꾼다. */
export function FloatingPane({
  pane,
  rect,
  z,
  focused,
  onFocus,
  onChange,
  onHeaderPointerDown,
  onReturn,
  onClose,
  onMenu,
  onReconnect,
}: Props) {
  const { status } = pane;

  /** 끄는 동안 위치나 크기를 바꾼다. 작업 영역 밖으로 완전히 나가지 않게 한다. */
  function track(e: ReactPointerEvent, mode: "move" | "resize") {
    if (e.button !== 0) return;
    const area = (e.currentTarget as HTMLElement).closest(".float-layer")!.getBoundingClientRect();
    const start = { x: e.clientX, y: e.clientY, rect };
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - start.x;
      const dy = ev.clientY - start.y;
      if (mode === "move") {
        // 앱 창 밖으로 나가지 않게 한다.
        onChange({
          ...start.rect,
          x: Math.min(Math.max(start.rect.x + dx, 0), Math.max(0, area.width - start.rect.w)),
          y: Math.min(Math.max(start.rect.y + dy, 0), Math.max(0, area.height - start.rect.h)),
        });
      } else {
        onChange({
          ...start.rect,
          w: Math.max(MIN_W, Math.min(start.rect.w + dx, area.width - start.rect.x)),
          h: Math.max(MIN_H, Math.min(start.rect.h + dy, area.height - start.rect.y)),
        });
      }
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  return (
    <div
      className={`floating-pane ${focused ? "focused" : ""}`}
      data-pane-id={pane.id}
      style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h, zIndex: z }}
      onMouseDownCapture={onFocus}
      onFocusCapture={onFocus}
    >
      <div
        className="floating-header"
        title={tr("{{tooltip}} · {{statusText}} · 끌어서 옮기기, 탭 줄에 놓으면 탭으로", { tooltip: pane.tooltip, statusText: statusText(status) })}
        onPointerDown={(e) => {
          if ((e.target as HTMLElement).closest("button")) return;
          e.preventDefault();
          track(e, "move");
          onHeaderPointerDown(e);
        }}
        onDoubleClick={(e) => !(e.target as HTMLElement).closest("button") && onReturn()}
        onContextMenu={(e) => {
          e.preventDefault();
          onMenu(e.clientX, e.clientY);
        }}
      >
        <span className={`status-dot ${statusClass(status)}`} />
        <span className="pane-title">{pane.title}</span>
        <button type="button" className="floating-return" title={tr("원래 자리로 (머리줄 더블클릭)")} onClick={onReturn}>
          <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
            <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.3" />
            <path d="M10 6.5H6v4M6 10.5l4.5-4.5" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
          </svg>
        </button>
        <button type="button" className="pane-close" title={tr("창 닫기 (연결 끊기)")} onClick={onClose}>
          ×
        </button>
      </div>
      {status.state === "closed" && (
        <div className={`session-notice ${status.error ? "error" : ""}`}>
          <span>
            {statusText(status)}
            {status.error && `: ${status.error}`}
          </span>
          <span className="session-notice-actions">
            <button type="button" onClick={onReconnect}>
              {tr("다시 연결")}
            </button>
          </span>
        </div>
      )}
      <TerminalView session={pane.session} focused={focused} />
      <div
        className="floating-resize"
        title={tr("끌어서 크기 조절")}
        onPointerDown={(e) => {
          e.preventDefault();
          e.stopPropagation();
          track(e, "resize");
        }}
      />
    </div>
  );
}
