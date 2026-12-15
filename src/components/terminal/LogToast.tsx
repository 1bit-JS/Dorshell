import { useEffect, useState } from "react";

import { onSessionLog, revealLogFile } from "../../lib/sessionLog";
import { tr } from "../../lib/i18n";

/** 비밀 정보가 로그에 남을 수 있다고 알린 적이 있다. */
const WARNED = "sessionLog.warned";
/** 시작·중지 알림이 떠 있는 시간. 처음 알림(주의 문구)과 오류는 닫을 때까지 둔다. */
const SHOW_MS = 4000;

type Notice =
  | { kind: "start"; path: string; warn: boolean }
  | { kind: "stop" }
  | { kind: "error"; message: string };

/**
 * 세션 로그를 시작·중지했거나 오류로 멈췄을 때 터미널 오른쪽 위에 잠깐 띄우는 알림.
 * 터미널에 글자로 쓰면 셸 프롬프트와 입력 위치가 어긋나므로 터미널 밖에 둔다. 로그 파일에도 남지 않는다.
 */
export function LogToast({ logKey }: { logKey: string | null }) {
  const [notice, setNotice] = useState<Notice | null>(null);

  useEffect(() => {
    if (!logKey) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const show = (next: Notice, autoHide: boolean) => {
      clearTimeout(timer);
      setNotice(next);
      if (autoHide) timer = setTimeout(() => setNotice(null), SHOW_MS);
    };
    const stop = onSessionLog((state) => {
      if (state.key !== logKey) return;
      if (state.error) {
        show({ kind: "error", message: state.error }, false);
      } else if (state.path) {
        const warn = !localStorage.getItem(WARNED);
        if (warn) localStorage.setItem(WARNED, "1");
        show({ kind: "start", path: state.path, warn }, !warn);
      } else {
        show({ kind: "stop" }, true);
      }
    });
    return () => {
      clearTimeout(timer);
      stop();
    };
  }, [logKey]);

  if (!notice) return null;
  return (
    <div className={`log-toast ${notice.kind === "error" ? "error" : ""}`} role="status">
      <div className="log-toast-body">
        {notice.kind === "start" && (
          <>
            <span>{tr("기록을 시작했습니다")}</span>
            <span className="log-toast-path" title={notice.path}>
              {notice.path}
            </span>
            {notice.warn && (
              <span className="hint">
                {tr("서버 출력에 비밀번호나 토큰이 섞여 나오면 로그에도 그대로 남습니다. 로그 파일을 조심해서 다루세요.")}
              </span>
            )}
          </>
        )}
        {notice.kind === "stop" && <span>{tr("기록을 멈췄습니다")}</span>}
        {notice.kind === "error" && <span>{notice.message}</span>}
      </div>
      {notice.kind === "start" && (
        <button type="button" className="secondary" onClick={() => revealLogFile(notice.path).catch(() => {})}>
          {tr("파일 보기")}
        </button>
      )}
      <button type="button" className="log-toast-close" title={tr("닫기")} onClick={() => setNotice(null)}>
        ×
      </button>
    </div>
  );
}
