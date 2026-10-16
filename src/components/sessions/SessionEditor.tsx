import { type FormEvent, useState } from "react";

import { type SavedSession, sessionAddress } from "../../lib/sessions";
import { Modal } from "../common/Modal";
import { AuthTypeToggle } from "./AuthTypeToggle";
import { KeyFileInput } from "./KeyFileInput";

export const emptySession: SavedSession = {
  id: "",
  name: "",
  group: null,
  host: "",
  port: 22,
  username: "",
  authType: "password",
  keyPath: null,
  jumpId: null,
  lastConnectedAt: null,
};

interface Props {
  /** 편집할 세션. `id`가 비어 있으면 새 세션. */
  initial: SavedSession;
  sessions: SavedSession[];
  onSave: (session: SavedSession) => Promise<void>;
  onClose: () => void;
}

export function SessionEditor({ initial, sessions, onSave, onClose }: Props) {
  const [draft, setDraft] = useState(initial);
  const [port, setPort] = useState(String(initial.port));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<SavedSession>) => setDraft((d) => ({ ...d, ...patch }));

  const groups = [...new Set(sessions.map((s) => s.group).filter((g): g is string => !!g))];
  const jumpCandidates = sessions.filter((s) => s.id !== draft.id);
  const portNumber = Number(port);
  const valid =
    draft.host.trim() !== "" &&
    draft.username.trim() !== "" &&
    Number.isInteger(portNumber) &&
    portNumber > 0 &&
    portNumber < 65536 &&
    (draft.authType === "password" || !!draft.keyPath);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid || saving) return;
    setSaving(true);
    setError(null);
    try {
      await onSave({ ...draft, port: portNumber });
    } catch (err) {
      setError(String(err));
      setSaving(false);
    }
  }

  return (
    <Modal title={initial.id ? "세션 편집" : "새 세션"} onClose={onClose}>
      <form className="connect-form" onSubmit={submit}>
        <label className="field">
          이름
          <input
            value={draft.name}
            onChange={(e) => set({ name: e.target.value })}
            placeholder={draft.host ? sessionAddress({ ...draft, port: portNumber || 22 }) : "비워 두면 사용자@호스트"}
            autoFocus
          />
        </label>
        <label className="field">
          그룹
          <input value={draft.group ?? ""} onChange={(e) => set({ group: e.target.value })} list="session-groups" placeholder="(없음)" />
          <datalist id="session-groups">
            {groups.map((g) => (
              <option key={g} value={g} />
            ))}
          </datalist>
        </label>
        <div className="field-row">
          <label className="field grow">
            호스트
            <input value={draft.host} onChange={(e) => set({ host: e.target.value })} placeholder="example.com" />
          </label>
          <label className="field port">
            포트
            <input value={port} onChange={(e) => setPort(e.target.value)} inputMode="numeric" />
          </label>
        </div>
        <label className="field">
          사용자
          <input value={draft.username} onChange={(e) => set({ username: e.target.value })} placeholder="ec2-user" />
        </label>

        <AuthTypeToggle value={draft.authType} onChange={(authType) => set({ authType })} />
        {draft.authType === "password" ? (
          <p className="hint">비밀번호는 저장하지 않고 접속할 때마다 묻습니다.</p>
        ) : (
          <>
            <KeyFileInput value={draft.keyPath ?? ""} onChange={(keyPath) => set({ keyPath })} />
            <p className="hint">키에 패스프레이즈가 있으면 접속할 때 묻습니다.</p>
          </>
        )}

        <label className="field">
          점프 서버
          <select value={draft.jumpId ?? ""} onChange={(e) => set({ jumpId: e.target.value || null })}>
            <option value="">사용 안 함</option>
            {jumpCandidates.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({sessionAddress(s)})
              </option>
            ))}
          </select>
        </label>

        {error && <p className="error">{error}</p>}
        <div className="modal-buttons">
          <button type="button" className="secondary" onClick={onClose}>
            취소
          </button>
          <button type="submit" disabled={!valid || saving}>
            저장
          </button>
        </div>
      </form>
    </Modal>
  );
}
