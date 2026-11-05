import { useEffect, useRef, useState } from "react";

import { type PasteRequest, setPasteConfirmer } from "../../lib/pasteGuard";
import { Modal } from "../common/Modal";
import { tr } from "../../lib/i18n";

/** 미리 보여 줄 최대 줄 수. */
const PREVIEW_LINES = 12;

/** 줄바꿈이 있는 글을 터미널에 붙여 넣기 전에 묻는다. 창(메인, 띄운 창)마다 하나를 둔다. */
export function PasteConfirmDialog() {
  const [request, setRequest] = useState<PasteRequest | null>(null);
  const answer = useRef<((ok: boolean) => void) | null>(null);

  useEffect(() => {
    const stop = setPasteConfirmer(
      (next) =>
        new Promise((resolve) => {
          // 이미 묻고 있으면 새 요청은 보내지 않는다.
          if (answer.current) return resolve(false);
          answer.current = resolve;
          setRequest(next);
        }),
    );
    return () => {
      stop();
      answer.current?.(false);
      answer.current = null;
    };
  }, []);

  if (!request) return null;

  const finish = (ok: boolean) => {
    answer.current?.(ok);
    answer.current = null;
    setRequest(null);
  };
  const lines = request.text.replace(/\r\n?/g, "\n").replace(/\n+$/, "").split("\n");
  const preview = lines.slice(0, PREVIEW_LINES).join("\n");

  return (
    <Modal title={tr("붙여넣기 확인")} onClose={() => finish(false)} wide>
      <div className="connect-form">
        <p className="hint">
          {lines.length > 1 ? tr("{{count}}줄을 붙여 넣습니다. 줄마다 명령으로 바로 실행될 수 있습니다.", { count: lines.length }) : tr("끝에 줄바꿈이 있어 붙여 넣는 즉시 실행될 수 있습니다.")}
          {request.broadcast && tr(" 동기 입력이 켜져 있어 다른 창에도 들어갑니다.")}
        </p>
        <pre className="paste-preview mono">{preview}</pre>
        {lines.length > PREVIEW_LINES && <p className="hint">{tr("외 {{value}}줄", { value: lines.length - PREVIEW_LINES })}</p>}
        <div className="modal-buttons">
          <button type="button" className="secondary" onClick={() => finish(false)} autoFocus>
            {tr("취소")}
          </button>
          <button type="button" onClick={() => finish(true)}>
            {tr("붙여넣기")}
          </button>
        </div>
      </div>
    </Modal>
  );
}
