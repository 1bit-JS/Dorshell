import type { PointerEvent, ReactNode } from "react";

import type { SessionStatus } from "../../lib/terminalSession";
import { BroadcastIcon, PopoutIcon } from "../common/icons";
import { LogBadge } from "./LogBadge";
import { tr } from "../../lib/i18n";

export interface TabInfo {
  id: string;
  title: string;
  /** 마우스를 올렸을 때 보이는 설명 (주소 등). */
  tooltip: string;
  status: SessionStatus;
  /** 동기 입력이 켜져 있다. */
  broadcast?: boolean;
  /** 탭을 통째로 앱 밖의 창으로 띄웠다. */
  popout?: boolean;
  /** 탭 안의 창들. 하나라도 기록 중이면 표시한다. */
  paneIds?: string[];
}

export function statusText(status: SessionStatus) {
  switch (status.state) {
    case "connecting":
      return tr("접속 중");
    case "connected":
      return tr("연결됨");
    case "closed":
      if (status.retry) return tr("다시 연결 대기 중");
      return status.error ? tr("오류") : status.lost ? tr("연결 끊김") : tr("연결 종료");
  }
}

/** 상태 점의 CSS 클래스. 오류로 끊긴 경우를 따로 구분한다. */
export function statusClass(status: SessionStatus) {
  if (status.state === "closed" && status.retry) return "connecting";
  return status.state === "closed" && status.error ? "error" : status.state;
}

interface Props {
  tabs: TabInfo[];
  activeId: string | null;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  /** 탭 줄 오른쪽 끝에 둘 버튼 (분할 등). */
  actions?: ReactNode;
  /** 탭을 우클릭했을 때. 좌표는 화면 기준. */
  onContextMenu?: (id: string, x: number, y: number) => void;
  /** 탭을 눌렀을 때 (끌어서 순서 바꾸기·다른 탭의 창 옆에 합치기). */
  onTabPointerDown?: (id: string, e: PointerEvent) => void;
}

export function TerminalTabs({ tabs, activeId, onSelect, onClose, actions, onContextMenu, onTabPointerDown }: Props) {
  return (
    <div className="terminal-tabs" role="tablist">
      {tabs.map((tab) => (
        <div
          key={tab.id}
          role="tab"
          aria-selected={tab.id === activeId}
          className={`terminal-tab ${tab.id === activeId ? "active" : ""}`}
          data-tab-id={tab.id}
          title={tr("{{tooltip}} · {{statusText}} · 끌어서 순서 바꾸기, 다른 탭 위에 잠깐 멈췄다 창 옆에 놓으면 합치기", { tooltip: tab.tooltip, statusText: statusText(tab.status) })}
          onPointerDown={(e) => {
            if ((e.target as HTMLElement).closest("button")) return;
            onTabPointerDown?.(tab.id, e);
          }}
          onClick={() => onSelect(tab.id)}
          onAuxClick={(e) => e.button === 1 && onClose(tab.id)}
          onContextMenu={(e) => {
            e.preventDefault();
            onSelect(tab.id);
            onContextMenu?.(tab.id, e.clientX, e.clientY);
          }}
        >
          <span className={`status-dot ${statusClass(tab.status)}`} />
          <span className="terminal-tab-title">{tab.title}</span>
          {tab.paneIds && <LogBadge keys={tab.paneIds} />}
          {tab.broadcast && (
            <span className="tab-broadcast" title={tr("동기 입력 중")}>
              <BroadcastIcon size={12} />
            </span>
          )}
          {tab.popout && (
            <span className="tab-popout" title={tr("앱 밖의 창에 띄워 둔 탭")}>
              <PopoutIcon size={12} />
            </span>
          )}
          <button
            type="button"
            className="terminal-tab-close"
            title={tr("탭 닫기")}
            onClick={(e) => {
              e.stopPropagation();
              onClose(tab.id);
            }}
          >
            ×
          </button>
        </div>
      ))}
      {actions && <div className="terminal-tab-actions">{actions}</div>}
    </div>
  );
}
