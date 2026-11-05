import { type FormEvent, useState } from "react";

import {
  MIN_MASTER_PASSWORD_LENGTH,
  vaultChangePassword,
  vaultReset,
  vaultSetup,
  vaultUnlock,
} from "../../lib/vault";
import { Field } from "../common/Field";
import { Modal } from "../common/Modal";
import { tr } from "../../lib/i18n";

export type VaultDialogMode = "setup" | "unlock" | "change";

interface Props {
  mode: VaultDialogMode;
  /** 왜 이 창이 떴는지 (예: 저장된 비밀번호로 접속하려고). */
  reason?: string;
  /** "이 PC에서 자동 잠금 해제"를 보여 줄지와 처음 체크 상태. */
  rememberSupported: boolean;
  rememberDefault: boolean;
  /** 저장소 상태가 바뀌었을 때 (잠금 해제, 초기화 등). */
  onChanged: () => void;
  /** 원하던 작업을 마쳤을 때. 이후 잠금이 풀려 있다. */
  onDone: () => void;
  onCancel: () => void;
}

const titles = (): Record<VaultDialogMode, string> => ({
  setup: tr("마스터 비밀번호 설정"),
  unlock: tr("비밀번호 저장소 잠금 해제"),
  change: tr("마스터 비밀번호 변경"),
});

/** 마스터 비밀번호 설정·잠금 해제·변경. */
export function VaultDialog({
  mode: initialMode,
  reason,
  rememberSupported,
  rememberDefault,
  onChanged,
  onDone,
  onCancel,
}: Props) {
  const [mode, setMode] = useState(initialMode);
  const [remember, setRemember] = useState(rememberDefault);
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);

  const needsNew = mode !== "unlock";
  const tooShort = needsNew && password.length < MIN_MASTER_PASSWORD_LENGTH;
  const mismatch = needsNew && confirm !== "" && confirm !== password;
  const valid =
    mode === "unlock" ? password !== "" : !tooShort && confirm === password && (mode === "setup" || current !== "");

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      const rememberHere = rememberSupported && remember;
      if (mode === "setup") await vaultSetup(password, rememberHere);
      else if (mode === "unlock") await vaultUnlock(password, rememberHere);
      else await vaultChangePassword(current, password);
      onChanged();
      onDone();
    } catch (err) {
      setError(String(err));
      setBusy(false);
    }
  }

  async function reset() {
    setError(null);
    try {
      await vaultReset();
      onChanged();
      setMode("setup");
      setPassword("");
      setConfirmReset(false);
    } catch (err) {
      setError(String(err));
    }
  }

  return (
    <Modal title={titles()[mode]} onClose={onCancel}>
      <form className="connect-form" onSubmit={submit}>
        {reason && <p className="hint">{reason}</p>}
        {mode === "setup" && (
          <p className="hint">
            {tr("저장하는 비밀번호·패스프레이즈는 이 마스터 비밀번호로 암호화됩니다. 잊어버리면 저장된 값만 초기화하고 다시 설정할 수 있습니다.")}
          </p>
        )}

        {mode === "change" && (
          <Field label={tr("현재 마스터 비밀번호")}>
            <input type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoFocus />
          </Field>
        )}
        <Field label={mode === "unlock" ? tr("마스터 비밀번호") : tr("새 마스터 비밀번호")}>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoFocus={mode !== "change"}
          />
        </Field>
        {needsNew && (
          <>
            <Field label={tr("새 마스터 비밀번호 확인")}>
              <input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
            </Field>
            {password !== "" && tooShort && <p className="hint">{tr("{{MIN_MASTER_PASSWORD_LENGTH}}자 이상 입력하세요.", { MIN_MASTER_PASSWORD_LENGTH })}</p>}
            {mismatch && <p className="hint">{tr("두 비밀번호가 다릅니다.")}</p>}
          </>
        )}

        {rememberSupported && mode !== "change" && (
          <label className="checkbox" title={tr("같은 Windows 계정으로 로그인해 있으면 앱을 켤 때 마스터 비밀번호를 묻지 않습니다")}>
            <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
            {tr("이 PC에서는 앱을 켤 때 자동으로 잠금 해제")}
          </label>
        )}

        {mode === "unlock" &&
          (confirmReset ? (
            <div className="vault-reset">
              <p className="hint">{tr("저장된 비밀번호·패스프레이즈가 모두 삭제됩니다. 세션 정보는 남습니다.")}</p>
              <div className="vault-reset-buttons">
                <button type="button" className="danger" onClick={reset}>
                  {tr("모두 삭제하고 초기화")}
                </button>
                <button type="button" className="secondary" onClick={() => setConfirmReset(false)}>
                  {tr("취소")}
                </button>
              </div>
            </div>
          ) : (
            <button type="button" className="link-button align-start" onClick={() => setConfirmReset(true)}>
              {tr("마스터 비밀번호를 잊었나요?")}
            </button>
          ))}

        {error && <p className="error">{error}</p>}
        <div className="modal-buttons">
          <button type="button" className="secondary" onClick={onCancel}>
            {tr("취소")}
          </button>
          <button type="submit" disabled={!valid || busy}>
            {busy ? tr("확인 중...") : mode === "unlock" ? tr("잠금 해제") : tr("저장")}
          </button>
        </div>
      </form>
    </Modal>
  );
}
