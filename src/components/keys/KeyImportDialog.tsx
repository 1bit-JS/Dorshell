import { open } from "@tauri-apps/plugin-dialog";
import { type FormEvent, useState } from "react";

import { type KeyInfo, importKey } from "../../lib/keys";
import { Field } from "../common/Field";
import { Modal } from "../common/Modal";
import { tr } from "../../lib/i18n";

interface Props {
  onImported: (key: KeyInfo) => void;
  onClose: () => void;
}

/** 파일 이름에서 확장자를 뺀 이름. */
function baseName(path: string) {
  const file = path.split(/[\\/]/).pop() ?? "";
  return file.replace(/\.(pem|key|ppk)$/i, "");
}

/**
 * 기존 키 파일 등록. OpenSSH·PEM 키는 그 자리에 둔 채 목록에만 추가하고,
 * PuTTY(.ppk) 키는 OpenSSH 형식으로 바꿔 앱 키 폴더에 저장한다.
 */
export function KeyImportDialog({ onImported, onClose }: Props) {
  const [path, setPath] = useState("");
  const [name, setName] = useState("");
  const [needsPassphrase, setNeedsPassphrase] = useState(false);
  const [passphrase, setPassphrase] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function pick() {
    const picked = await open({
      title: tr("가져올 개인키 파일"),
      filters: [
        { name: tr("개인키"), extensions: ["pem", "key", "ppk", "*"] },
        { name: tr("모든 파일"), extensions: ["*"] },
      ],
    });
    if (typeof picked !== "string") return;
    setPath(picked);
    if (!name) setName(baseName(picked));
    setNeedsPassphrase(false);
    setError(null);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!path || busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await importKey({ path, name, passphrase: needsPassphrase ? passphrase : null });
      if (result.status === "imported") return onImported(result.key);
      setNeedsPassphrase(true);
    } catch (err) {
      setError(String(err));
    }
    setBusy(false);
  }

  return (
    <Modal title={tr("키 가져오기")} onClose={onClose}>
      <form className="connect-form" onSubmit={submit}>
        <div className="field">
          {tr("개인키 파일")}
          <div className="file-picker">
            <input
              value={path}
              onChange={(e) => {
                setPath(e.target.value);
                setNeedsPassphrase(false);
              }}
              placeholder="C:\Users\me\.ssh\id_ed25519"
              title={path}
            />
            <button type="button" onClick={pick}>
              {tr("찾기")}
            </button>
          </div>
          <span className="hint">
            {tr("OpenSSH·PEM 키는 그 자리에 둔 채 등록하고, PuTTY(.ppk) 키는 OpenSSH 형식으로 변환해 앱 키 폴더에 저장합니다.")}
          </span>
        </div>
        <Field label={tr("이름")}>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder={tr("비워 두면 파일 이름")} />
        </Field>
        {needsPassphrase && (
          <Field label={tr("패스프레이즈")}>
            <input type="password" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} autoFocus />
            <span className="hint">{tr("암호가 걸린 키입니다. 공개키를 읽으려면 패스프레이즈가 필요합니다.")}</span>
          </Field>
        )}

        {error && <p className="error">{error}</p>}
        <div className="modal-buttons">
          <button type="button" className="secondary" onClick={onClose}>
            {tr("취소")}
          </button>
          <button type="submit" disabled={!path || busy || (needsPassphrase && !passphrase)}>
            {busy ? tr("읽는 중...") : tr("가져오기")}
          </button>
        </div>
      </form>
    </Modal>
  );
}
