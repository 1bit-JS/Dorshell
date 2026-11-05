import { type FormEvent, useState } from "react";

import { type Credential, revealCredentialSecret } from "../../lib/credentials";
import type { KeyInfo } from "../../lib/keys";
import { type SavedSession, sessionAddress } from "../../lib/sessions";
import { Field } from "../common/Field";
import { Modal } from "../common/Modal";
import { AuthTypeToggle } from "../sessions/AuthTypeToggle";
import { KeyFileInput } from "../sessions/KeyFileInput";
import type { SecretChange } from "../sessions/SessionEditor";
import { RevealSecretDialog } from "../vault/RevealSecretDialog";
import { tr } from "../../lib/i18n";

export interface CredentialFormResult {
  credential: Credential;
  secret: SecretChange;
  /** 이 계정을 쓸 세션. 세션 목록을 보여 주지 않았으면 `undefined` (바꾸지 않는다). */
  sessionIds?: string[];
}

interface Props {
  initial: Credential;
  keys: KeyInfo[];
  /** 주면 "이 계정을 쓸 세션"을 고르는 목록을 보여 준다. */
  sessions?: SavedSession[];
  /** 다른 계정의 이름 (세션 목록에서 지금 쓰는 계정을 알려 줄 때). */
  credentialNames?: Map<string, string>;
  onSubmit: (result: CredentialFormResult) => Promise<void>;
  onClose: () => void;
}

/** 계정 만들기·고치기: 사용자 이름, 구분용 이름, 비밀번호 또는 개인키. */
export function CredentialEditor({ initial, keys, sessions, credentialNames, onSubmit, onClose }: Props) {
  const [draft, setDraft] = useState(initial);
  const set = (patch: Partial<Credential>) => setDraft((d) => ({ ...d, ...patch }));
  const [secret, setSecret] = useState("");
  const [storeSecret, setStoreSecret] = useState(true);
  const [selected, setSelected] = useState(() => new Set(initial.sessionIds));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [revealing, setRevealing] = useState(false);

  // 인증 방식이나 키가 바뀌면 저장된 값은 지워진다.
  const hasExistingSecret =
    initial.id !== "" &&
    initial.hasSecret &&
    draft.authType === initial.authType &&
    (draft.keyPath ?? null) === (initial.keyPath ?? null);
  const secretLabel = draft.authType === "password" ? tr("비밀번호") : tr("패스프레이즈");
  const valid = draft.username.trim() !== "" && (draft.authType === "password" || !!draft.keyPath);

  // 같은 사용자 이름을 쓰는 세션을 먼저 보여 준다.
  const username = draft.username.trim();
  const sessionChoices = sessions
    ? [...sessions].sort((a, b) => Number(b.username === username) - Number(a.username === username))
    : [];
  const added = sessionChoices.filter((s) => selected.has(s.id) && !initial.sessionIds.includes(s.id));

  function secretChange(): SecretChange {
    if (!storeSecret) return { kind: "clear" };
    if (secret !== "") return { kind: "set", value: secret };
    return hasExistingSecret ? { kind: "keep" } : { kind: "clear" };
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit({
        credential: draft,
        secret: secretChange(),
        sessionIds: sessions ? sessionChoices.filter((s) => selected.has(s.id)).map((s) => s.id) : undefined,
      });
    } catch (err) {
      setError(String(err));
      setBusy(false);
    }
  }

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <Modal title={initial.id ? tr("계정 편집") : tr("새 계정")} onClose={onClose}>
      <form className="connect-form" onSubmit={submit}>
        <Field label={tr("사용자")}>
          <input value={draft.username} onChange={(e) => set({ username: e.target.value })} placeholder="root" autoFocus />
        </Field>
        <Field label={tr("이름")}>
          <input
            value={draft.name}
            onChange={(e) => set({ name: e.target.value })}
            placeholder={tr("예: 운영 서버용 · 비워 두면 사용자 이름")}
          />
          <span className="hint">{tr("같은 사용자 이름으로 비밀번호가 다른 계정을 여러 개 둘 때 구분하는 이름입니다.")}</span>
        </Field>

        <AuthTypeToggle value={draft.authType} onChange={(authType) => set({ authType })} />
        {draft.authType === "key" && (
          <KeyFileInput value={draft.keyPath ?? ""} onChange={(keyPath) => set({ keyPath })} keys={keys} />
        )}
        <Field label={draft.authType === "password" ? tr("비밀번호") : tr("패스프레이즈 (있는 경우)")}>
          <input
            type="password"
            value={storeSecret ? secret : ""}
            onChange={(e) => setSecret(e.target.value)}
            disabled={!storeSecret}
            placeholder={
              !storeSecret
                ? tr("접속할 때마다 묻습니다")
                : hasExistingSecret
                  ? tr("저장됨 · 바꾸려면 새로 입력")
                  : tr("비워 두면 접속할 때 묻습니다")
            }
          />
          {hasExistingSecret && storeSecret && (
            <button type="button" className="text-button reveal-link" onClick={() => setRevealing(true)}>
              {tr("저장된 {{secretLabel}} 보기", { secretLabel })}
            </button>
          )}
        </Field>
        <label className="checkbox">
          <input type="checkbox" checked={storeSecret} onChange={(e) => setStoreSecret(e.target.checked)} />
          {tr("{{secretLabel}} 저장 (마스터 비밀번호로 암호화)", { secretLabel })}
        </label>
        {!storeSecret && hasExistingSecret && <p className="hint">{tr("저장된 {{secretLabel}}는 삭제됩니다.", { secretLabel })}</p>}

        {sessions && (
          <div className="field">
            {tr("이 계정을 쓸 세션")}
            {sessionChoices.length === 0 ? (
              <span className="hint">{tr("저장된 세션이 없습니다.")}</span>
            ) : (
              <ul className="credential-sessions">
                {sessionChoices.map((s) => {
                  const other = s.credentialId && s.credentialId !== initial.id ? credentialNames?.get(s.credentialId) : null;
                  return (
                    <li key={s.id}>
                      <label className="checkbox">
                        <input type="checkbox" checked={selected.has(s.id)} onChange={() => toggle(s.id)} />
                        <span>{s.name}</span>
                        <span className="hint">{sessionAddress(s)}</span>
                        {other && <span className="badge badge-muted">{tr("지금: {{other}}", { other })}</span>}
                      </label>
                    </li>
                  );
                })}
              </ul>
            )}
            {added.length > 0 && (
              <span className="hint">
                {tr("고른 세션은 사용자 이름과 {{secretLabel}}를 이 계정 것으로 씁니다. 그 세션에 따로 저장해 둔 비밀번호는 지웁니다.", { secretLabel })}
              </span>
            )}
          </div>
        )}

        {error && <p className="error">{error}</p>}
        <div className="modal-buttons">
          <button type="button" className="secondary" onClick={onClose}>
            {tr("취소")}
          </button>
          <button type="submit" disabled={!valid || busy}>
            {tr("저장")}
          </button>
        </div>
      </form>
      {revealing && (
        <RevealSecretDialog
          reveal={(password) => revealCredentialSecret(initial.id, password)}
          sessionName={initial.name}
          label={secretLabel}
          onClose={() => setRevealing(false)}
        />
      )}
    </Modal>
  );
}
