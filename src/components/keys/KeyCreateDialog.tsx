import { type FormEvent, useState } from "react";

import { keyTypes, type KeyInfo, type KeyType, createKey } from "../../lib/keys";
import { Field } from "../common/Field";
import { Modal } from "../common/Modal";
import { PassphraseFields } from "./PassphraseFields";
import { tr } from "../../lib/i18n";

interface Props {
  onCreated: (key: KeyInfo) => void;
  onClose: () => void;
}

/** 새 키 만들기. 키 파일은 앱 데이터 폴더의 keys 폴더에 저장된다. */
export function KeyCreateDialog({ onCreated, onClose }: Props) {
  const [name, setName] = useState("");
  const [keyType, setKeyType] = useState<KeyType>("ed25519");
  const [comment, setComment] = useState("");
  const [passphrase, setPassphrase] = useState<string | null>("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const valid = name.trim() !== "" && passphrase !== null;
  const typeHint = keyTypes().find((t) => t.value === keyType)?.hint;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      onCreated(await createKey({ name, keyType, comment, passphrase: passphrase || null }));
    } catch (err) {
      setError(String(err));
      setBusy(false);
    }
  }

  return (
    <Modal title={tr("새 SSH 키 만들기")} onClose={onClose}>
      <form className="connect-form" onSubmit={submit}>
        <Field label={tr("이름")}>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder={tr("예: 업무용 노트북")} autoFocus />
        </Field>

        <div className="field">
          {tr("종류")}
          <div className="segmented compact">
            {keyTypes().map((t) => (
              <button
                key={t.value}
                type="button"
                className={keyType === t.value ? "active" : ""}
                onClick={() => setKeyType(t.value)}
              >
                {t.label}
              </button>
            ))}
          </div>
          {typeHint && <span className="hint">{typeHint}</span>}
        </div>

        <Field label={tr("주석 (선택)")}>
          <input
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            placeholder={tr("예: me@laptop — 서버의 authorized_keys에서 키를 구분할 때 보입니다")}
          />
        </Field>

        <PassphraseFields onChange={setPassphrase} />

        {error && <p className="error">{error}</p>}
        <div className="modal-buttons">
          <button type="button" className="secondary" onClick={onClose}>
            {tr("취소")}
          </button>
          <button type="submit" disabled={!valid || busy}>
            {busy ? (keyType.startsWith("rsa") ? tr("만드는 중... (RSA는 몇 초 걸립니다)") : tr("만드는 중...")) : tr("만들기")}
          </button>
        </div>
      </form>
    </Modal>
  );
}
