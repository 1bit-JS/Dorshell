import { open } from "@tauri-apps/plugin-dialog";
import { type FormEvent, useState } from "react";

import { type KeyInfo, importKey } from "../../lib/keys";
import { Field } from "../common/Field";
import { Modal } from "../common/Modal";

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
      title: "가져올 개인키 파일",
      filters: [
        { name: "개인키", extensions: ["pem", "key", "ppk", "*"] },
        { name: "모든 파일", extensions: ["*"] },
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
    <Modal title="키 가져오기" onClose={onClose}>
      <form className="connect-form" onSubmit={submit}>
        <div className="field">
          개인키 파일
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
              찾기
            </button>
          </div>
          <span className="hint">
            OpenSSH·PEM 키는 그 자리에 둔 채 등록하고, PuTTY(.ppk) 키는 OpenSSH 형식으로 변환해 앱 키 폴더에 저장합니다.
          </span>
        </div>
        <Field label="이름">
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="비워 두면 파일 이름" />
        </Field>
        {needsPassphrase && (
          <Field label="패스프레이즈">
            <input type="password" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} autoFocus />
            <span className="hint">암호가 걸린 키입니다. 공개키를 읽으려면 패스프레이즈가 필요합니다.</span>
          </Field>
        )}

        {error && <p className="error">{error}</p>}
        <div className="modal-buttons">
          <button type="button" className="secondary" onClick={onClose}>
            취소
          </button>
          <button type="submit" disabled={!path || busy || (needsPassphrase && !passphrase)}>
            {busy ? "읽는 중..." : "가져오기"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
