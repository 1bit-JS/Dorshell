import type { ReactNode } from "react";

import type { SessionStatus } from "../../lib/terminalSession";
import { BroadcastIcon } from "../common/icons";

export interface TabInfo {
  id: string;
  title: string;
  /** 마우스를 올렸을 때 보이는 설명 (주소 등). */
  tooltip: string;
  status: SessionStatus;
  /** 동기 입력이 켜져 있다. */
  broadcast?: boolean;
}

export function statusText(status: SessionStatus) {
  switch (status.state) {
    case "connecting":
      return "접속 중";
    case "connected":
      return "연결됨";
    case "closed":
      return status.error ? "오류" : "연결 종료";
  }
}

/** 상태 점의 CSS 클래스. 오류로 끊긴 경우를 따로 구분한다. */
export function statusClass(status: SessionStatus) {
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
}

export function TerminalTabs({ tabs, activeId, onSelect, onClose, actions, onContextMenu }: Props) {
  return (
    <div className="terminal-tabs" role="tablist">
      {tabs.map((tab) => (
        <div
          key={tab.id}
          role="tab"
          aria-selected={tab.id === activeId}
          className={`terminal-tab ${tab.id === activeId ? "active" : ""}`}
          title={`${tab.tooltip} · ${statusText(tab.status)}`}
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
          {tab.broadcast && (
            <span className="tab-broadcast" title="동기 입력 중">
              <BroadcastIcon size={12} />
            </span>
          )}
          <button
            type="button"
            className="terminal-tab-close"
            title="탭 닫기"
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
