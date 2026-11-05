import { type PointerEvent, type ReactNode, useRef } from "react";

import type { Layout, LayoutPath } from "../../lib/paneLayout";
import type { SessionStatus, TerminalSession } from "../../lib/terminalSession";
import { BroadcastIcon, FloatIcon } from "../common/icons";
import { statusClass, statusText } from "./TerminalTabs";
import { TerminalView } from "./TerminalView";
import { tr } from "../../lib/i18n";

/** 창 하나를 그리는 데 필요한 정보. */
export interface PaneInfo {
  id: string;
  title: string;
  tooltip: string;
  session: TerminalSession;
  status: SessionStatus;
  /** 오류로 끊겼을 때 보여 줄 추가 안내. */
  errorHint?: string;
  /** 동기 입력이 켜진 탭에서 이 창이 입력을 함께 받는지. 꺼져 있으면 `undefined`. */
  broadcast?: boolean;
}

/** 없는 동작은 그 단추를 보여 주지 않는다 (앱 밖으로 띄운 창은 일부만 쓴다). */
interface Props {
  layout: Layout;
  panes: Map<string, PaneInfo>;
  activePaneId: string;
  onFocusPane: (id: string) => void;
  onClosePane?: (id: string) => void;
  onReconnect: (id: string) => void;
  onToggleBroadcast?: (id: string) => void;
  onEditConnection?: (id: string) => void;
  /** 창 머리줄을 우클릭했을 때. */
  onPaneMenu?: (id: string, x: number, y: number) => void;
  onResize: (path: LayoutPath, ratio: number) => void;
  /** 창 머리줄을 눌렀을 때 (끌어서 다른 자리·새 탭으로 옮기기). */
  onHeaderPointerDown?: (id: string, e: PointerEvent) => void;
  /** 창을 떼어 작업 영역 위에 띄운다. */
  onFloatPane?: (id: string) => void;
}

/** 탭 하나의 분할 창들. 창이 하나뿐이면 머리줄 없이 터미널만 보여 준다. */
export function PaneLayoutView(props: Props) {
  const single = props.layout.kind === "pane";
  return <div className="pane-root">{renderLayout(props.layout, [], props, single)}</div>;
}

function renderLayout(layout: Layout, path: LayoutPath, props: Props, single: boolean): ReactNode {
  if (layout.kind === "pane") {
    const pane = props.panes.get(layout.id);
    if (!pane) return null;
    return <Pane key={pane.id} pane={pane} active={pane.id === props.activePaneId} single={single} {...props} />;
  }
  return (
    <Split
      key={path.join("") || "root"}
      layout={layout}
      onResize={(ratio) => props.onResize(path, ratio)}
      first={renderLayout(layout.a, [...path, "a"], props, single)}
      second={renderLayout(layout.b, [...path, "b"], props, single)}
    />
  );
}

interface SplitProps {
  layout: Extract<Layout, { kind: "split" }>;
  first: ReactNode;
  second: ReactNode;
  onResize: (ratio: number) => void;
}

function Split({ layout, first, second, onResize }: SplitProps) {
  const ref = useRef<HTMLDivElement>(null);
  const row = layout.dir === "row";

  function drag(e: PointerEvent<HTMLDivElement>) {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const rect = ref.current!.getBoundingClientRect();
    const ratio = row ? (e.clientX - rect.left) / rect.width : (e.clientY - rect.top) / rect.height;
    onResize(ratio);
  }

  return (
    <div ref={ref} className={`split ${layout.dir}`}>
      <div className="split-cell" style={{ flexBasis: `${layout.ratio * 100}%` }}>
        {first}
      </div>
      <div
        className="split-divider"
        role="separator"
        aria-orientation={row ? "vertical" : "horizontal"}
        title={tr("끌어서 크기 조절")}
        onPointerDown={(e) => {
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={drag}
        onPointerUp={(e) => e.currentTarget.releasePointerCapture(e.pointerId)}
      />
      <div className="split-cell" style={{ flexBasis: `${(1 - layout.ratio) * 100}%` }}>
        {second}
      </div>
    </div>
  );
}

interface PaneProps extends Props {
  pane: PaneInfo;
  active: boolean;
  single: boolean;
}

function Pane({
  pane,
  active,
  single,
  onFocusPane,
  onClosePane,
  onReconnect,
  onToggleBroadcast,
  onEditConnection,
  onPaneMenu,
  onHeaderPointerDown,
  onFloatPane,
}: PaneProps) {
  const { status, broadcast } = pane;
  return (
    <div
      className={`pane ${active && !single ? "active" : ""} ${broadcast ? "broadcast" : ""}`}
      data-pane-id={pane.id}
      // 터미널을 누르거나 키보드로 포커스가 들어오면 이 창이 활성 창이 된다.
      onFocusCapture={() => !active && onFocusPane(pane.id)}
      onMouseDown={() => !active && onFocusPane(pane.id)}
    >
      {!single && (
        <div
          className="pane-header"
          title={`${pane.tooltip} · ${statusText(status)}${onHeaderPointerDown ? tr(" · 끌어서 다른 창 옆이나 탭 줄로 옮기기") : ""}`}
          onPointerDown={(e) => {
            if ((e.target as HTMLElement).closest("button") || !onHeaderPointerDown) return;
            // 끌기 준비로 기본 동작(mousedown)을 막으므로 여기서 활성 창으로 만든다.
            if (!active) onFocusPane(pane.id);
            onHeaderPointerDown(pane.id, e);
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            onPaneMenu?.(pane.id, e.clientX, e.clientY);
          }}
        >
          <span className={`status-dot ${statusClass(status)}`} />
          <span className="pane-title">{pane.title}</span>
          {broadcast !== undefined && onToggleBroadcast && (
            <button
              type="button"
              className={`pane-broadcast ${broadcast ? "on" : ""}`}
              title={broadcast ? tr("동기 입력에서 이 창 빼기") : tr("이 창도 동기 입력 받기")}
              onClick={(e) => {
                e.stopPropagation();
                onToggleBroadcast(pane.id);
              }}
            >
              <BroadcastIcon size={12} />
              {broadcast ? tr("동기") : tr("제외")}
            </button>
          )}
          {onFloatPane && (
            <button
              type="button"
              className="pane-float"
              title={tr("떠 있는 창으로 띄우기")}
              onClick={(e) => {
                e.stopPropagation();
                onFloatPane(pane.id);
              }}
            >
              <FloatIcon />
            </button>
          )}
          {onClosePane && (
            <button
              type="button"
              className="pane-close"
              title={tr("창 닫기 (Ctrl+Shift+W)")}
              onClick={(e) => {
                e.stopPropagation();
                onClosePane(pane.id);
              }}
            >
              ×
            </button>
          )}
        </div>
      )}
      {status.state === "closed" && (
        <div className={`session-notice ${status.error ? "error" : ""}`}>
          <span>
            {statusText(status)}
            {status.error && `: ${status.error}`}
            {status.error && pane.errorHint && <span className="hint"> {pane.errorHint}</span>}
          </span>
          <span className="session-notice-actions">
            {onEditConnection && (
              <button type="button" className="secondary" onClick={() => onEditConnection(pane.id)}>
                {tr("연결 정보 수정")}
              </button>
            )}
            <button type="button" onClick={() => onReconnect(pane.id)}>
              {tr("다시 연결")}
            </button>
          </span>
        </div>
      )}
      <TerminalView session={pane.session} focused={active} />
    </div>
  );
}
