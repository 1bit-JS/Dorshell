import { type FormEvent, useState } from "react";

import { type SavedSession, sessionAddress, sessionGroups } from "../../lib/sessions";
import { Combobox } from "../common/Combobox";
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
  hasSecret: false,
};

/** 저장할 때 비밀번호·패스프레이즈를 어떻게 할지. */
export type SecretChange = { kind: "keep" } | { kind: "clear" } | { kind: "set"; value: string };

interface Props {
  /** 편집할 세션. `id`가 비어 있으면 새 세션. */
  initial: SavedSession;
  sessions: SavedSession[];
  onSave: (session: SavedSession, secret: SecretChange) => Promise<void>;
  onClose: () => void;
}

export function SessionEditor({ initial, sessions, onSave, onClose }: Props) {
  const [draft, setDraft] = useState(initial);
  const [port, setPort] = useState(String(initial.port));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<SavedSession>) => setDraft((d) => ({ ...d, ...patch }));
  const [storeSecret, setStoreSecret] = useState(true);
  const [secret, setSecret] = useState("");

  // 인증 방식이나 키가 바뀌면 저장된 값은 지워진다 (저장소에서도 지운다).
  const hasExistingSecret =
    initial.id !== "" &&
    initial.hasSecret &&
    draft.id === initial.id &&
    draft.authType === initial.authType &&
    (draft.keyPath ?? null) === (initial.keyPath ?? null);
  const secretLabel = draft.authType === "password" ? "비밀번호" : "패스프레이즈";

  const groups = sessionGroups(sessions);
  const jumpCandidates = sessions.filter((s) => s.id !== draft.id);
  const portNumber = Number(port);
  const valid =
    draft.host.trim() !== "" &&
    draft.username.trim() !== "" &&
    Number.isInteger(portNumber) &&
    portNumber > 0 &&
    portNumber < 65536 &&
    (draft.authType === "password" || !!draft.keyPath);

  function secretChange(): SecretChange {
    if (!storeSecret) return { kind: "clear" };
    if (secret !== "") return { kind: "set", value: secret };
    return hasExistingSecret ? { kind: "keep" } : { kind: "clear" };
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid || saving) return;
    setSaving(true);
    setError(null);
    try {
      await onSave({ ...draft, port: portNumber }, secretChange());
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
          <Combobox
            value={draft.group ?? ""}
            onChange={(group) => set({ group })}
            options={groups}
            placeholder="그룹 없음"
            emptyLabel="그룹 없음"
            newLabel={(g) => `새 그룹 "${g}"`}
          />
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
        {draft.authType === "key" && <KeyFileInput value={draft.keyPath ?? ""} onChange={(keyPath) => set({ keyPath })} />}
        <label className="field">
          {draft.authType === "password" ? "비밀번호" : "패스프레이즈 (있는 경우)"}
          <input
            type="password"
            value={storeSecret ? secret : ""}
            onChange={(e) => setSecret(e.target.value)}
            disabled={!storeSecret}
            placeholder={
              !storeSecret
                ? "접속할 때마다 묻습니다"
                : hasExistingSecret
                  ? "저장됨 · 바꾸려면 새로 입력"
                  : "비워 두면 접속할 때 묻습니다"
            }
          />
        </label>
        <label className="checkbox">
          <input type="checkbox" checked={storeSecret} onChange={(e) => setStoreSecret(e.target.checked)} />
          {secretLabel} 저장 (마스터 비밀번호로 암호화)
        </label>
        {!storeSecret && hasExistingSecret && <p className="hint">저장된 {secretLabel}는 삭제됩니다.</p>}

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
