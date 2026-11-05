import { type FormEvent, useState } from "react";

import { type Credential, credentialLabel, emptyCredential, groupByUsername } from "../../lib/credentials";
import type { KeyInfo } from "../../lib/keys";
import { type SavedSession, sessionAddress } from "../../lib/sessions";
import { Field } from "../common/Field";
import { UserIcon } from "../common/icons";
import { Modal } from "../common/Modal";
import { type CredentialFormResult, CredentialEditor } from "./CredentialEditor";
import { tr, trRich } from "../../lib/i18n";

interface Props {
  credentials: Credential[];
  sessions: SavedSession[];
  keys: KeyInfo[];
  onSave: (result: CredentialFormResult) => Promise<unknown>;
  onDelete: (credential: Credential) => Promise<void>;
  /** 세션의 접속 정보(와 저장된 비밀번호)로 계정을 만든다. */
  onImport: (session: SavedSession, name: string) => Promise<void>;
  onClose: () => void;
}

type SubDialog = { kind: "edit"; credential: Credential } | { kind: "import" };

/** 계정 목록 (사용자 이름별로 묶음)과 만들기·편집·삭제·세션에서 가져오기. */
export function CredentialManager({ credentials, sessions, keys, onSave, onDelete, onImport, onClose }: Props) {
  const [dialog, setDialog] = useState<SubDialog | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const sessionsById = new Map(sessions.map((s) => [s.id, s]));
  const names = new Map(credentials.map((c) => [c.id, credentialLabel(c)]));
  const importable = sessions.filter((s) => !s.credentialId);

  async function act(action: () => Promise<unknown>, message: string) {
    setError(null);
    try {
      await action();
      setNotice(message);
      return true;
    } catch (err) {
      setError(String(err));
      return false;
    }
  }

  return (
    <Modal title={tr("계정 관리")} onClose={onClose} wide>
      <div className="key-manager">
        <div className="key-manager-toolbar">
          <p className="hint">
            {tr("사용자 이름과 비밀번호(또는 개인키)를 계정으로 만들어 두면, 세션 편집·빠른 접속에서 골라 씁니다. 여러 세션이 같은 계정을 쓰면 비밀번호를 여기서 한 번만 바꾸면 됩니다.")}
          </p>
          <div className="key-manager-actions">
            <button type="button" className="secondary" onClick={() => setDialog({ kind: "import" })} disabled={importable.length === 0}>
              {tr("세션에서 가져오기")}
            </button>
            <button type="button" onClick={() => setDialog({ kind: "edit", credential: emptyCredential })}>
              {tr("+ 새 계정")}
            </button>
          </div>
        </div>

        {notice && (
          <p className="notice" onClick={() => setNotice(null)} title={tr("클릭해서 닫기")}>
            {notice}
          </p>
        )}
        {error && (
          <p className="error" onClick={() => setError(null)} title={tr("클릭해서 닫기")}>
            {error}
          </p>
        )}

        {credentials.length === 0 ? (
          <div className="key-empty">
            <UserIcon size={28} />
            <p>{tr("등록된 계정이 없습니다.")}</p>
            <p className="hint">{tr("\"+ 새 계정\"으로 만들거나, 쓰던 세션의 사용자 이름·비밀번호를 \"세션에서 가져오기\"로 옮기세요.")}</p>
          </div>
        ) : (
          groupByUsername(credentials).map(([username, list]) => (
            <section key={username} className="credential-group">
              <h3>
                <UserIcon size={13} />
                {username}
                {list.length > 1 && <span className="session-group-count">{list.length}</span>}
              </h3>
              <ul className="key-list">
                {list.map((c) => {
                  const users = c.sessionIds.map((id) => sessionsById.get(id)).filter((s): s is SavedSession => !!s);
                  return (
                    <li key={c.id} className="key-card">
                      <div className="key-card-head">
                        <span className="key-name">{c.name}</span>
                        <span className="badge">{c.authType === "password" ? tr("비밀번호") : tr("개인키")}</span>
                        <span className={`badge ${c.hasSecret ? "badge-ok" : "badge-muted"}`}>
                          {c.hasSecret ? tr("저장됨") : tr("접속할 때 묻기")}
                        </span>
                      </div>
                      {c.keyPath && (
                        <div className="key-meta">
                          <span className="key-path" title={c.keyPath}>
                            {c.keyPath}
                          </span>
                        </div>
                      )}
                      <div className="key-usage">
                        {users.length > 0 ? (
                          <span>
                            {tr("쓰는 세션:")}{" "}
                            {users.map((s) => (
                              <span key={s.id} className="chip" title={sessionAddress(s)}>
                                {s.name}
                              </span>
                            ))}
                          </span>
                        ) : (
                          <span className="hint">{tr("쓰는 세션 없음")}</span>
                        )}
                      </div>
                      {confirmDelete === c.id ? (
                        <>
                          <div className="key-actions confirm">
                            <span>{tr("\"{{credentialLabel}}\" 계정을 삭제할까요?", { credentialLabel: credentialLabel(c) })}</span>
                            <button
                              type="button"
                              className="danger"
                              onClick={() =>
                                act(() => onDelete(c), tr("\"{{credentialLabel}}\" 계정을 삭제했습니다.", { credentialLabel: credentialLabel(c) })).then(() =>
                                  setConfirmDelete(null),
                                )
                              }
                            >
                              {tr("삭제")}
                            </button>
                            <button type="button" className="secondary" onClick={() => setConfirmDelete(null)}>
                              {tr("취소")}
                            </button>
                          </div>
                          {users.length > 0 && (
                            <p className="hint">
                              {tr("쓰던 세션 {{count}}개는 사용자 이름을 그대로 두고, 비밀번호는 접속할 때 묻습니다.", { count: users.length })}
                            </p>
                          )}
                        </>
                      ) : (
                        <div className="key-actions">
                          <button type="button" onClick={() => setDialog({ kind: "edit", credential: c })}>
                            {tr("편집")}
                          </button>
                          <button type="button" className="secondary" onClick={() => setConfirmDelete(c.id)}>
                            {tr("삭제")}
                          </button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          ))
        )}
      </div>

      {dialog?.kind === "edit" && (
        <CredentialEditor
          initial={dialog.credential}
          keys={keys}
          sessions={sessions}
          credentialNames={names}
          onSubmit={async (result) => {
            await onSave(result);
            setDialog(null);
            setNotice(tr("\"{{credentialLabel}}\" 계정을 저장했습니다.", { credentialLabel: credentialLabel({ ...result.credential, name: result.credential.name.trim() || result.credential.username }) }));
            setError(null);
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === "import" && (
        <ImportDialog
          sessions={importable}
          onImport={async (session, name) => {
            await onImport(session, name);
            setDialog(null);
            setNotice(tr("\"{{name}}\"의 접속 정보로 계정을 만들었습니다. 다른 세션도 쓰게 하려면 \"편집\"에서 고르세요.", { name: session.name }));
            setError(null);
          }}
          onClose={() => setDialog(null)}
        />
      )}
    </Modal>
  );
}

/** 세션 하나를 골라 그 사용자 이름·비밀번호로 계정을 만든다. */
function ImportDialog({
  sessions,
  onImport,
  onClose,
}: {
  sessions: SavedSession[];
  onImport: (session: SavedSession, name: string) => Promise<void>;
  onClose: () => void;
}) {
  const [sessionId, setSessionId] = useState(sessions[0]?.id ?? "");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const session = sessions.find((s) => s.id === sessionId);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!session || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onImport(session, name);
    } catch (err) {
      setError(String(err));
      setBusy(false);
    }
  }

  return (
    <Modal title={tr("세션에서 계정 가져오기")} onClose={onClose}>
      <form className="connect-form" onSubmit={submit}>
        <Field label={tr("세션")}>
          <select value={sessionId} onChange={(e) => setSessionId(e.target.value)} autoFocus>
            {sessions.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({sessionAddress(s)})
              </option>
            ))}
          </select>
        </Field>
        <Field label={tr("계정 이름")}>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder={session ? tr("비워 두면 {{username}}", { username: session.username }) : ""} />
        </Field>
        {session && (
          <p className="hint">
            {trRich("사용자 <b>{{username}}</b>{{key}}{{secret}}, 이 세션은 그 계정을 씁니다.", {
              username: session.username,
              key: session.authType === "key" ? tr(", 개인키 {{path}}", { path: session.keyPath ?? "" }) : "",
              secret: session.hasSecret ? tr("와 저장된 비밀번호를 계정으로 옮기고") : tr("로 계정을 만들고 (저장된 비밀번호 없음)"),
            })}
          </p>
        )}
        {error && <p className="error">{error}</p>}
        <div className="modal-buttons">
          <button type="button" className="secondary" onClick={onClose}>
            {tr("취소")}
          </button>
          <button type="submit" disabled={!session || busy}>
            {tr("가져오기")}
          </button>
        </div>
      </form>
    </Modal>
  );
}
