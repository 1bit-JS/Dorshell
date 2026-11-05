import { type FormEvent, useEffect, useState } from "react";

import { Field } from "../common/Field";
import { Modal } from "../common/Modal";
import { tr, trRich } from "../../lib/i18n";

interface Props {
  /** 마스터 비밀번호를 확인하고 저장된 값을 꺼낸다 (`revealSessionSecret` 또는 `revealCredentialSecret`). */
  reveal: (password: string) => Promise<string | null>;
  /** 어디에 저장된 값인지 (세션·계정 이름). */
  sessionName: string;
  /** 비밀번호 / 패스프레이즈 */
  label: string;
  onClose: () => void;
}

/** 보여 준 뒤 이만큼 지나면 다시 가린다. */
const SHOW_SECONDS = 30;

/**
 * 저장된 비밀번호를 한 번 보여 준다. 저장소 잠금이 풀려 있어도 마스터 비밀번호를 다시 묻는다.
 * 값은 이 창이 열려 있는 동안만 메모리에 있고, 30초가 지나거나 창을 닫으면 지운다.
 */
export function RevealSecretDialog({ reveal, sessionName, label, onClose }: Props) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [visible, setVisible] = useState(false);
  const [left, setLeft] = useState(SHOW_SECONDS);
  const [copied, setCopied] = useState(false);

  // 시간이 다 되면 값을 지운다.
  useEffect(() => {
    if (secret === null) return;
    const timer = setInterval(() => {
      setLeft((n) => {
        if (n <= 1) {
          setSecret(null);
          setVisible(false);
          return SHOW_SECONDS;
        }
        return n - 1;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [secret]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!password || busy) return;
    setBusy(true);
    setError(null);
    try {
      const value = await reveal(password);
      setPassword("");
      if (value === null) setError(tr("저장된 {{label}}가 없습니다.", { label }));
      else {
        setSecret(value);
        setLeft(SHOW_SECONDS);
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    if (secret === null) return;
    try {
      await navigator.clipboard.writeText(secret);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch (err) {
      setError(tr("복사할 수 없습니다: {{err}}", { err }));
    }
  }

  return (
    <Modal title={tr("저장된 {{label}} 보기", { label })} onClose={onClose}>
      {secret === null ? (
        <form className="connect-form" onSubmit={submit}>
          <p className="hint">
            {trRich("<b>{{sessionName}}</b>에 저장된 {{label}}를 보려면 마스터 비밀번호를 다시 입력하세요. 저장소가 열려 있어도 한 번 더 확인합니다.", { sessionName, label })}
          </p>
          <Field label={tr("마스터 비밀번호")}>
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus />
          </Field>
          {error && <p className="error">{error}</p>}
          <div className="modal-buttons">
            <button type="button" className="secondary" onClick={onClose}>
              {tr("취소")}
            </button>
            <button type="submit" disabled={!password || busy}>
              {busy ? tr("확인 중...") : tr("확인")}
            </button>
          </div>
        </form>
      ) : (
        <div className="connect-form">
          <div className="reveal-box">
            <input className="mono" readOnly type={visible ? "text" : "password"} value={secret} aria-label={label} />
            <button type="button" className="secondary" onClick={() => setVisible(!visible)}>
              {visible ? tr("가리기") : tr("보이기")}
            </button>
            <button type="button" className="secondary" onClick={copy}>
              {copied ? tr("복사됨") : tr("복사")}
            </button>
          </div>
          <p className="hint">{tr("{{left}}초 뒤에 다시 가립니다. 복사한 값은 클립보드에 남으니 쓴 뒤에는 다른 것을 복사해 덮어 두세요.", { left })}</p>
          {error && <p className="error">{error}</p>}
          <div className="modal-buttons">
            <button type="button" onClick={onClose}>
              {tr("닫기")}
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}
