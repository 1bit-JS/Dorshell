import { useState } from "react";

import { formatBytes } from "../../lib/sessionLog";
import { type Update, installUpdate } from "../../lib/updater";
import { tr } from "../../lib/i18n";
import { Modal } from "./Modal";

/** 업데이트 창에 보여 줄 것. */
export type UpdateView =
  | { state: "checking" }
  | { state: "latest"; version: string }
  | { state: "error"; error: string }
  | { state: "available"; update: Update };

interface Props {
  view: UpdateView;
  /** 지금 열린 연결 수. 설치하면 앱이 닫히면서 끊긴다. */
  openConnections: number;
  onClose: () => void;
}

/** 새 버전 알림: 변경 내용을 보여 주고 지금 설치하거나 나중에 한다. 직접 확인할 때는 확인 중·최신·실패도 보여 준다. */
export function UpdateDialog({ view, openConnections, onClose }: Props) {
  const [progress, setProgress] = useState<{ done: number; total: number | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const installing = progress !== null;

  async function install(update: Update) {
    setError(null);
    setProgress({ done: 0, total: null });
    try {
      await installUpdate(update, (done, total) => setProgress({ done, total }));
    } catch (e) {
      setProgress(null);
      setError(tr("업데이트를 설치하지 못했습니다: {{error}}", { error: String(e) }));
    }
  }

  return (
    <Modal title={tr("업데이트")} onClose={installing ? () => {} : onClose}>
      {view.state === "checking" && <p>{tr("새 버전을 확인하는 중...")}</p>}
      {view.state === "latest" && <p>{tr("최신 버전을 쓰고 있습니다 ({{version}}).", { version: view.version })}</p>}
      {view.state === "error" && <p className="error">{tr("새 버전을 확인하지 못했습니다: {{error}}", { error: view.error })}</p>}
      {view.state === "available" && (
        <>
          <p>
            {tr("새 버전 {{version}}이(가) 있습니다. 지금 쓰는 버전은 {{current}}입니다.", {
              version: view.update.version,
              current: view.update.currentVersion,
            })}
          </p>
          {view.update.body && (
            <>
              <h3 className="update-notes-title">{tr("변경 내용")}</h3>
              <pre className="update-notes">{view.update.body}</pre>
            </>
          )}
          {openConnections > 0 && (
            <p className="update-warning">
              {tr("설치하면 앱이 다시 켜지면서 열린 연결 {{count}}개가 끊깁니다.", { count: openConnections })}
            </p>
          )}
          {progress && (
            <p className="hint">
              {progress.total
                ? tr("받는 중... {{done}} / {{total}}", { done: formatBytes(progress.done), total: formatBytes(progress.total) })
                : tr("받는 중... {{done}}", { done: formatBytes(progress.done) })}
            </p>
          )}
        </>
      )}
      {error && <p className="error">{error}</p>}
      <div className="modal-buttons">
        {view.state === "available" ? (
          <>
            <button type="button" className="secondary" onClick={onClose} disabled={installing}>
              {tr("나중에")}
            </button>
            <button type="button" onClick={() => void install(view.update)} disabled={installing}>
              {tr("지금 설치")}
            </button>
          </>
        ) : (
          <button type="button" onClick={onClose} disabled={view.state === "checking"}>
            {tr("닫기")}
          </button>
        )}
      </div>
    </Modal>
  );
}
