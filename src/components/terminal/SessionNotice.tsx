import { useEffect, useState } from "react";

import type { SessionStatus } from "../../lib/terminalSession";
import { tr } from "../../lib/i18n";
import { statusText } from "./TerminalTabs";

interface Props {
  status: Extract<SessionStatus, { state: "closed" }>;
  /** 오류로 끊겼을 때 보여 줄 추가 안내. */
  errorHint?: string;
  onReconnect: () => void;
  onEditConnection?: () => void;
  /** 자동 재접속을 그만둔다. */
  onCancelRetry?: () => void;
}

/** 끊긴 창 위에 붙는 안내 줄. 자동으로 다시 연결하는 중이면 남은 시간을 보여 준다. */
export function SessionNotice({ status, errorHint, onReconnect, onEditConnection, onCancelRetry }: Props) {
  const { retry } = status;
  const now = useNow(retry?.at != null);

  if (retry) {
    const seconds = retry.at == null ? 0 : Math.max(0, Math.ceil((retry.at - now) / 1000));
    return (
      <div className="session-notice">
        <span>
          {retry.at == null
            ? tr("연결이 끊겼습니다. 다시 연결하는 중... ({{attempt}}번째 시도)", { attempt: retry.attempt })
            : tr("연결이 끊겼습니다. {{seconds}}초 뒤 다시 연결합니다 ({{attempt}}번째 시도)", { seconds, attempt: retry.attempt })}
          {retry.lastError && <span className="hint"> {retry.lastError}</span>}
        </span>
        <span className="session-notice-actions">
          {onCancelRetry && (
            <button type="button" className="secondary" onClick={onCancelRetry}>
              {tr("취소")}
            </button>
          )}
          <button type="button" onClick={onReconnect}>
            {tr("지금 다시 연결")}
          </button>
        </span>
      </div>
    );
  }

  return (
    <div className={`session-notice ${status.error ? "error" : ""}`}>
      <span>
        {statusText(status)}
        {status.error && `: ${status.error}`}
        {status.error && errorHint && <span className="hint"> {errorHint}</span>}
      </span>
      <span className="session-notice-actions">
        {onEditConnection && (
          <button type="button" className="secondary" onClick={onEditConnection}>
            {tr("연결 정보 수정")}
          </button>
        )}
        <button type="button" onClick={onReconnect}>
          {tr("다시 연결")}
        </button>
      </span>
    </div>
  );
}

/** `ticking`인 동안 0.5초마다 지금 시각으로 다시 그린다. */
function useNow(ticking: boolean) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [ticking]);
  return now;
}
