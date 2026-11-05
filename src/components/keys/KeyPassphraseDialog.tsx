import { type FormEvent, useState } from "react";

import { type KeyInfo, changeKeyPassphrase } from "../../lib/keys";
import { Field } from "../common/Field";
import { Modal } from "../common/Modal";
import { PassphraseFields } from "./PassphraseFields";
import { tr } from "../../lib/i18n";

interface Props {
  keyInfo: KeyInfo;
  onChanged: (key: KeyInfo) => void;
  onClose: () => void;
}

/** 패스프레이즈 설정·변경·해제 (OpenSSH 형식 키만). */
export function KeyPassphraseDialog({ keyInfo, onChanged, onClose }: Props) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState<string | null>("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const valid = next !== null && (!keyInfo.encrypted || current !== "") && (keyInfo.encrypted || next !== "");

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      onChanged(await changeKeyPassphrase(keyInfo.id, current || null, next || null));
    } catch (err) {
      setError(String(err));
      setBusy(false);
    }
  }

  return (
    <Modal title={keyInfo.encrypted ? tr("패스프레이즈 변경") : tr("패스프레이즈 설정")} onClose={onClose}>
      <form className="connect-form" onSubmit={submit}>
        <p className="hint">
          {keyInfo.name} · {keyInfo.path}
        </p>
        {keyInfo.encrypted && (
          <Field label={tr("현재 패스프레이즈")}>
            <input type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoFocus />
          </Field>
        )}
        <PassphraseFields
          label={keyInfo.encrypted ? tr("새 패스프레이즈") : tr("패스프레이즈")}
          onChange={setNext}
        />
        {keyInfo.encrypted && next === "" && <p className="hint">{tr("비워 두면 암호를 풉니다.")}</p>}
        <p className="hint">{tr("세션에 저장해 둔 이 키의 패스프레이즈는 직접 바꿔야 합니다.")}</p>

        {error && <p className="error">{error}</p>}
        <div className="modal-buttons">
          <button type="button" className="secondary" onClick={onClose}>
            {tr("취소")}
          </button>
          <button type="submit" disabled={!valid || busy}>
            {busy ? tr("저장 중...") : tr("저장")}
          </button>
        </div>
      </form>
    </Modal>
  );
}
