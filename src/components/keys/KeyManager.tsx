import { useState } from "react";

import { isComposing } from "../../lib/ime";
import { FORMAT_LABELS, type KeyInfo, removeKey, renameKey } from "../../lib/keys";
import type { SavedSession } from "../../lib/sessions";
import { KeyIcon } from "../common/icons";
import { Modal } from "../common/Modal";
import { KeyCreateDialog } from "./KeyCreateDialog";
import { KeyDeployDialog } from "./KeyDeployDialog";
import { KeyImportDialog } from "./KeyImportDialog";
import { KeyPassphraseDialog } from "./KeyPassphraseDialog";

interface Props {
  keys: KeyInfo[];
  sessions: SavedSession[];
  /** 키나 세션이 바뀌었을 때 (목록 다시 읽기). */
  onChanged: () => void;
  onDeploy: (key: KeyInfo, session: SavedSession) => Promise<{ alreadyPresent: boolean } | null>;
  onUndeploy: (key: KeyInfo, session: SavedSession) => Promise<{ wasPresent: boolean } | null>;
  onSwitchSessionToKey: (session: SavedSession, key: KeyInfo) => Promise<void>;
  onSwitchSessionToPassword: (session: SavedSession) => Promise<void>;
  onClose: () => void;
}

type SubDialog =
  | { kind: "create" }
  | { kind: "import" }
  | { kind: "deploy"; key: KeyInfo }
  | { kind: "undeploy"; key: KeyInfo }
  | { kind: "passphrase"; key: KeyInfo };

/** 키 목록과 생성·가져오기·배포·패스프레이즈 변경·삭제. */
export function KeyManager({
  keys,
  sessions,
  onChanged,
  onDeploy,
  onUndeploy,
  onSwitchSessionToKey,
  onSwitchSessionToPassword,
  onClose,
}: Props) {
  const [dialog, setDialog] = useState<SubDialog | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [deleteFiles, setDeleteFiles] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const sessionsById = new Map(sessions.map((s) => [s.id, s]));
  // 이 키를 쓰는 세션 (세션 편집에서 고른 키 파일 경로가 같은 것).
  const usedBy = (key: KeyInfo) => sessions.filter((s) => s.authType === "key" && s.keyPath === key.path);

  function done(message: string) {
    setDialog(null);
    setNotice(message);
    setError(null);
    onChanged();
  }

  async function act(action: () => Promise<unknown>, message?: string) {
    setError(null);
    try {
      await action();
      if (message) setNotice(message);
      onChanged();
    } catch (err) {
      setError(String(err));
    }
  }

  async function copyPublicKey(key: KeyInfo) {
    try {
      await navigator.clipboard.writeText(key.publicKey);
      setNotice(`"${key.name}" 공개키를 클립보드에 복사했습니다.`);
    } catch (err) {
      setError(`클립보드에 복사할 수 없습니다: ${err}`);
    }
  }

  return (
    <Modal title="SSH 키" onClose={onClose} wide>
      <div className="key-manager">
        <div className="key-manager-toolbar">
          <p className="hint">
            키를 만들거나 기존 키를 가져와 서버에 배포하세요. 세션 편집에서 여기 등록된 키를 고를 수 있습니다.
          </p>
          <div className="key-manager-actions">
            <button type="button" className="secondary" onClick={() => setDialog({ kind: "import" })}>
              가져오기
            </button>
            <button type="button" onClick={() => setDialog({ kind: "create" })}>
              + 새 키
            </button>
          </div>
        </div>

        {notice && (
          <p className="notice" onClick={() => setNotice(null)} title="클릭해서 닫기">
            {notice}
          </p>
        )}
        {error && (
          <p className="error" onClick={() => setError(null)} title="클릭해서 닫기">
            {error}
          </p>
        )}

        {keys.length === 0 ? (
          <div className="key-empty">
            <KeyIcon size={28} />
            <p>등록된 키가 없습니다.</p>
            <p className="hint">"+ 새 키"로 Ed25519 키를 만들거나, 쓰던 키(OpenSSH, PEM, PuTTY .ppk)를 가져오세요.</p>
          </div>
        ) : (
          <ul className="key-list">
            {keys.map((key) => {
              const deployedTo = key.deployments
                .map((d) => sessionsById.get(d.sessionId))
                .filter((s): s is SavedSession => !!s);
              const users = usedBy(key);
              return (
                <li key={key.id} className="key-card">
                  <div className="key-card-head">
                    <span className="key-card-icon">
                      <KeyIcon size={16} />
                    </span>
                    {renaming?.id === key.id ? (
                      <form
                        className="key-rename"
                        onSubmit={(e) => {
                          e.preventDefault();
                          act(() => renameKey(key.id, renaming.name)).then(() => setRenaming(null));
                        }}
                      >
                        <input
                          value={renaming.name}
                          onChange={(e) => setRenaming({ id: key.id, name: e.target.value })}
                          onKeyDown={(e) => {
                            if (e.key === "Escape" && !isComposing(e)) {
                              e.stopPropagation();
                              setRenaming(null);
                            }
                          }}
                          autoFocus
                        />
                        <button type="submit">저장</button>
                      </form>
                    ) : (
                      <span className="key-name" title="더블클릭해서 이름 바꾸기" onDoubleClick={() => setRenaming({ id: key.id, name: key.name })}>
                        {key.name}
                      </span>
                    )}
                    <span className="badge">{key.algorithm || "알 수 없음"}</span>
                    {key.format && key.format !== "openssh" && <span className="badge">{FORMAT_LABELS[key.format]}</span>}
                    <span className={`badge ${key.encrypted ? "badge-ok" : "badge-muted"}`}>
                      {key.encrypted ? "패스프레이즈 있음" : "암호 없음"}
                    </span>
                    {key.fileMissing && <span className="badge badge-err">파일 없음</span>}
                  </div>

                  <div className="key-meta">
                    <span className="mono" title="SHA-256 지문">
                      {key.fingerprint}
                    </span>
                    {key.comment && <span>주석: {key.comment}</span>}
                    <span className="key-path" title={key.path}>
                      {key.path}
                    </span>
                  </div>

                  {(deployedTo.length > 0 || users.length > 0) && (
                    <div className="key-usage">
                      {deployedTo.length > 0 && (
                        <span>
                          배포한 서버:{" "}
                          {deployedTo.map((s) => (
                            <span key={s.id} className="chip">
                              {s.name}
                            </span>
                          ))}
                        </span>
                      )}
                      {users.length > 0 && (
                        <span>
                          이 키로 접속하는 세션:{" "}
                          {users.map((s) => (
                            <span key={s.id} className="chip">
                              {s.name}
                            </span>
                          ))}
                        </span>
                      )}
                    </div>
                  )}

                  {confirmDelete === key.id ? (
                    <div className="key-actions confirm">
                      <span>목록에서 삭제할까요?</span>
                      {key.managed && (
                        <label className="checkbox">
                          <input type="checkbox" checked={deleteFiles} onChange={(e) => setDeleteFiles(e.target.checked)} />
                          키 파일도 지우기
                        </label>
                      )}
                      <button
                        type="button"
                        className="danger"
                        onClick={() =>
                          act(() => removeKey(key.id, key.managed && deleteFiles), `"${key.name}"을(를) 삭제했습니다.`).then(
                            () => setConfirmDelete(null),
                          )
                        }
                      >
                        삭제
                      </button>
                      <button type="button" className="secondary" onClick={() => setConfirmDelete(null)}>
                        취소
                      </button>
                    </div>
                  ) : (
                    <div className="key-actions">
                      <button type="button" onClick={() => setDialog({ kind: "deploy", key })} disabled={!key.publicKey}>
                        서버에 배포
                      </button>
                      <button type="button" className="secondary" onClick={() => setDialog({ kind: "undeploy", key })}>
                        서버에서 제거
                      </button>
                      <button type="button" className="secondary" onClick={() => copyPublicKey(key)}>
                        공개키 복사
                      </button>
                      {key.format === "openssh" && !key.fileMissing && (
                        <button type="button" className="secondary" onClick={() => setDialog({ kind: "passphrase", key })}>
                          {key.encrypted ? "패스프레이즈 변경" : "패스프레이즈 설정"}
                        </button>
                      )}
                      <button type="button" className="secondary" onClick={() => setRenaming({ id: key.id, name: key.name })}>
                        이름 변경
                      </button>
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => {
                          setDeleteFiles(true);
                          setConfirmDelete(key.id);
                        }}
                      >
                        삭제
                      </button>
                    </div>
                  )}
                  {confirmDelete === key.id && users.length > 0 && (
                    <p className="hint">이 키로 접속하는 세션이 있습니다. 파일을 지우면 그 세션은 접속할 수 없습니다.</p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {dialog?.kind === "create" && (
        <KeyCreateDialog onCreated={(k) => done(`"${k.name}" 키를 만들었습니다.`)} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === "import" && (
        <KeyImportDialog onImported={(k) => done(`"${k.name}" 키를 가져왔습니다.`)} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === "passphrase" && (
        <KeyPassphraseDialog
          keyInfo={dialog.key}
          onChanged={(k) => done(`"${k.name}" 패스프레이즈를 바꿨습니다.`)}
          onClose={() => setDialog(null)}
        />
      )}
      {(dialog?.kind === "deploy" || dialog?.kind === "undeploy") && (
        <KeyDeployDialog
          mode={dialog.kind}
          keyInfo={dialog.key}
          sessions={sessions}
          onDeploy={onDeploy}
          onUndeploy={onUndeploy}
          onSwitchSessionToKey={onSwitchSessionToKey}
          onSwitchSessionToPassword={onSwitchSessionToPassword}
          onFinished={onChanged}
          onClose={() => setDialog(null)}
        />
      )}
    </Modal>
  );
}
