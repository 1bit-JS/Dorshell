import { type TransferInfo, formatSize, isFinished } from "../../lib/files";
import { tr } from "../../lib/i18n";

interface Props {
  transfers: TransferInfo[];
  /** 전송을 시작한 창의 이름 (창 ID → 제목). 닫힌 창이면 없다. */
  ownerTitle: (owner: string) => string | null;
  onCancel: (t: TransferInfo) => void;
  onRetry: (t: TransferInfo) => void;
  onRemove: (t: TransferInfo) => void;
  onClearFinished: () => void;
}

const stateText = (): Record<TransferInfo["state"], string> => ({
  queued: tr("대기"),
  running: tr("전송 중"),
  conflict: tr("확인 필요"),
  done: tr("완료"),
  failed: tr("실패"),
  cancelled: tr("취소됨"),
});

/** 남은 시간 (초 → "1분 20초"). */
function eta(t: TransferInfo) {
  if (t.state !== "running" || t.bytesPerSec <= 0 || t.totalBytes <= t.doneBytes) return null;
  const s = Math.ceil((t.totalBytes - t.doneBytes) / t.bytesPerSec);
  if (s < 60) return tr("{{s}}초 남음", { s });
  if (s < 3600) return tr("{{value}}분 {{value2}}초 남음", { value: Math.floor(s / 60), value2: s % 60 });
  return tr("{{value}}시간 {{value2}}분 남음", { value: Math.floor(s / 3600), value2: Math.floor((s % 3600) / 60) });
}

export function TransferList({ transfers, ownerTitle, onCancel, onRetry, onRemove, onClearFinished }: Props) {
  const active = transfers.filter((t) => !isFinished(t)).length;
  const clearable = transfers.some((t) => t.state === "done" || t.state === "cancelled");

  return (
    <section className="transfer-list">
      <div className="transfer-list-header">
        <span>
          {tr("전송")}{" "}{active > 0 ? <strong>{tr("{{active}}개 진행 중", { active })}</strong> : transfers.length > 0 ? tr("모두 끝남") : ""}
        </span>
        {clearable && (
          <button type="button" className="text-button" onClick={onClearFinished}>
            {tr("완료 항목 지우기")}
          </button>
        )}
      </div>
      {transfers.length === 0 ? (
        <p className="transfer-empty hint">
          {tr("파일을 반대쪽 목록으로 끌어다 놓거나 더블클릭하면 전송합니다. 탐색기에서 서버 목록으로 끌어다 놓아도 됩니다.")}
        </p>
      ) : (
        <ul>
          {transfers.map((t) => {
            const percent = t.totalBytes > 0 ? Math.min(100, (t.doneBytes / t.totalBytes) * 100) : t.state === "done" ? 100 : 0;
            const owner = ownerTitle(t.owner);
            return (
              <li key={t.id} className={`transfer-item ${t.state}`}>
                <span className={`transfer-dir ${t.direction}`} title={t.direction === "upload" ? tr("업로드") : tr("다운로드")}>
                  {t.direction === "upload" ? "↑" : "↓"}
                </span>
                <div className="transfer-main">
                  <div className="transfer-line">
                    <span className="transfer-name" title={t.direction === "upload" ? `${t.localPath} → ${t.remotePath}` : `${t.remotePath} → ${t.localPath}`}>
                      {t.name}
                      {t.isDir && t.filesTotal > 0 && <span className="hint">{" "}{tr("· 파일 {{filesDone}}/{{filesTotal}}", { filesDone: t.filesDone, filesTotal: t.filesTotal })}</span>}
                    </span>
                    {owner && <span className="transfer-owner">{owner}</span>}
                    <span className={`transfer-state ${t.state}`}>{stateText()[t.state]}</span>
                  </div>
                  <div className="transfer-progress">
                    <div style={{ width: `${percent}%` }} />
                  </div>
                  <div className="transfer-line hint">
                    {t.state === "failed" && t.error ? (
                      <span className="transfer-error" title={t.error}>
                        {t.error}
                      </span>
                    ) : (
                      <span>
                        {formatSize(t.doneBytes)} / {formatSize(t.totalBytes)}
                        {t.state === "running" && t.bytesPerSec > 0 && ` · ${formatSize(t.bytesPerSec)}/s`}
                        {eta(t) && ` · ${eta(t)}`}
                        {t.current && t.state === "running" && (
                          <span className="transfer-current" title={t.current}>
                            {" "}
                            · {t.current}
                          </span>
                        )}
                      </span>
                    )}
                  </div>
                </div>
                <div className="transfer-actions">
                  {!isFinished(t) && (
                    <button type="button" className="secondary" onClick={() => onCancel(t)}>
                      {tr("취소")}
                    </button>
                  )}
                  {(t.state === "failed" || t.state === "cancelled") && (
                    <button type="button" onClick={() => onRetry(t)} title={tr("받은 만큼은 이어서 보냅니다")}>
                      {tr("다시 시도")}
                    </button>
                  )}
                  {isFinished(t) && (
                    <button type="button" className="transfer-remove" title={tr("목록에서 지우기")} onClick={() => onRemove(t)}>
                      ×
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
