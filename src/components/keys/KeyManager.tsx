import { useCallback, useEffect, useState } from "react";

import { type AgentKey, type AgentKeys, agentKeys } from "../../lib/agent";
import { isComposing } from "../../lib/ime";
import { type DeploySource, FORMAT_LABELS, type KeyInfo, removeKey, renameKey } from "../../lib/keys";
import type { SavedSession } from "../../lib/sessions";
import { KeyIcon } from "../common/icons";
import { Modal } from "../common/Modal";
import { KeyCreateDialog } from "./KeyCreateDialog";
import { KeyDeployDialog } from "./KeyDeployDialog";
import { KeyImportDialog } from "./KeyImportDialog";
import { KeyPassphraseDialog } from "./KeyPassphraseDialog";
import { tr } from "../../lib/i18n";

interface Props {
  keys: KeyInfo[];
  sessions: SavedSession[];
  /** 키나 세션이 바뀌었을 때 (목록 다시 읽기). */
  onChanged: () => void;
  onDeploy: (source: DeploySource, session: SavedSession) => Promise<{ alreadyPresent: boolean } | null>;
  onUndeploy: (source: DeploySource, session: SavedSession) => Promise<{ wasPresent: boolean } | null>;
  onSwitchSessionToKey: (session: SavedSession, key: KeyInfo) => Promise<void>;
  /** 세션을 SSH 에이전트 로그인으로 바꾸고 이 키를 쓰게 한다. */
  onSwitchSessionToAgent: (session: SavedSession, key: AgentKey) => Promise<void>;
  onSwitchSessionToPassword: (session: SavedSession) => Promise<void>;
  onClose: () => void;
}

type SubDialog =
  | { kind: "create" }
  | { kind: "import" }
  | { kind: "deploy" | "undeploy"; key: KeyInfo }
  | { kind: "deploy" | "undeploy"; agentKey: AgentKey }
  | { kind: "passphrase"; key: KeyInfo };

/** 키 목록과 생성·가져오기·배포·패스프레이즈 변경·삭제. SSH 에이전트에 있는 키도 보여 주고 배포한다. */
export function KeyManager({
  keys,
  sessions,
  onChanged,
  onDeploy,
  onUndeploy,
  onSwitchSessionToKey,
  onSwitchSessionToAgent,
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
  const usesFile = (key: KeyInfo) => (s: SavedSession) => s.authType === "key" && s.keyPath === key.path;
  const usedBy = (key: KeyInfo) => sessions.filter(usesFile(key));
  // 에이전트 키는 세션 편집에서 그 키를 고른 세션만 센다 ("차례로 시도"는 어느 키로 들어갈지 모른다).
  const usesAgentKey = (key: AgentKey) => (s: SavedSession) => s.authType === "agent" && s.agentKey === key.fingerprint;

  const [agent, setAgent] = useState<{ found: AgentKeys | null; error: string | null; loading: boolean }>({
    found: null,
    error: null,
    loading: true,
  });
  const loadAgent = useCallback(async (cancelled: () => boolean = () => false) => {
    setAgent((prev) => ({ ...prev, loading: true }));
    try {
      const found = await agentKeys(null);
      if (!cancelled()) setAgent({ found, error: null, loading: false });
    } catch (err) {
      if (!cancelled()) setAgent({ found: null, error: String(err), loading: false });
    }
  }, []);
  useEffect(() => {
    let stop = false;
    void loadAgent(() => stop);
    return () => {
      stop = true;
    };
  }, [loadAgent]);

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

  async function copyPublicKey(key: { name: string; publicKey: string }) {
    try {
      await navigator.clipboard.writeText(key.publicKey);
      setNotice(tr("\"{{name}}\" 공개키를 클립보드에 복사했습니다.", { name: key.name }));
    } catch (err) {
      setError(tr("클립보드에 복사할 수 없습니다: {{err}}", { err }));
    }
  }

  return (
    <Modal title={tr("SSH 키")} onClose={onClose} wide>
      <div className="key-manager">
        <div className="key-manager-toolbar">
          <p className="hint">
            {tr("키를 만들거나 기존 키를 가져와 서버에 배포하세요. 세션 편집에서 여기 등록된 키를 고를 수 있습니다.")}
          </p>
          <div className="key-manager-actions">
            <button type="button" className="secondary" onClick={() => setDialog({ kind: "import" })}>
              {tr("가져오기")}
            </button>
            <button type="button" onClick={() => setDialog({ kind: "create" })}>
              {tr("+ 새 키")}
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

        {keys.length === 0 ? (
          <div className="key-empty">
            <KeyIcon size={28} />
            <p>{tr("등록된 키가 없습니다.")}</p>
            <p className="hint">{tr("\"+ 새 키\"로 Ed25519 키를 만들거나, 쓰던 키(OpenSSH, PEM, PuTTY .ppk)를 가져오세요.")}</p>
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
                        <button type="submit">{tr("저장")}</button>
                      </form>
                    ) : (
                      <span className="key-name" title={tr("더블클릭해서 이름 바꾸기")} onDoubleClick={() => setRenaming({ id: key.id, name: key.name })}>
                        {key.name}
                      </span>
                    )}
                    <span className="badge">{key.algorithm || tr("알 수 없음")}</span>
                    {key.format && key.format !== "openssh" && <span className="badge">{FORMAT_LABELS[key.format]}</span>}
                    <span className={`badge ${key.encrypted ? "badge-ok" : "badge-muted"}`}>
                      {key.encrypted ? tr("패스프레이즈 있음") : tr("암호 없음")}
                    </span>
                    {key.fileMissing && <span className="badge badge-err">{tr("파일 없음")}</span>}
                  </div>

                  <div className="key-meta">
                    <span className="mono" title={tr("SHA-256 지문")}>
                      {key.fingerprint}
                    </span>
                    {key.comment && <span>{tr("주석: {{comment}}", { comment: key.comment })}</span>}
                    <span className="key-path" title={key.path}>
                      {key.path}
                    </span>
                  </div>

                  {(deployedTo.length > 0 || users.length > 0) && (
                    <div className="key-usage">
                      {deployedTo.length > 0 && (
                        <span>
                          {tr("배포한 서버:")}{" "}
                          {deployedTo.map((s) => (
                            <span key={s.id} className="chip">
                              {s.name}
                            </span>
                          ))}
                        </span>
                      )}
                      {users.length > 0 && (
                        <span>
                          {tr("이 키로 접속하는 세션:")}{" "}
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
                      <span>{tr("목록에서 삭제할까요?")}</span>
                      {key.managed && (
                        <label className="checkbox">
                          <input type="checkbox" checked={deleteFiles} onChange={(e) => setDeleteFiles(e.target.checked)} />
                          {tr("키 파일도 지우기")}
                        </label>
                      )}
                      <button
                        type="button"
                        className="danger"
                        onClick={() =>
                          act(() => removeKey(key.id, key.managed && deleteFiles), tr("\"{{name}}\"을(를) 삭제했습니다.", { name: key.name })).then(
                            () => setConfirmDelete(null),
                          )
                        }
                      >
                        {tr("삭제")}
                      </button>
                      <button type="button" className="secondary" onClick={() => setConfirmDelete(null)}>
                        {tr("취소")}
                      </button>
                    </div>
                  ) : (
                    <div className="key-actions">
                      <button type="button" onClick={() => setDialog({ kind: "deploy", key })} disabled={!key.publicKey}>
                        {tr("서버에 배포")}
                      </button>
                      <button type="button" className="secondary" onClick={() => setDialog({ kind: "undeploy", key })}>
                        {tr("서버에서 제거")}
                      </button>
                      <button type="button" className="secondary" onClick={() => copyPublicKey(key)}>
                        {tr("공개키 복사")}
                      </button>
                      {key.format === "openssh" && !key.fileMissing && (
                        <button type="button" className="secondary" onClick={() => setDialog({ kind: "passphrase", key })}>
                          {key.encrypted ? tr("패스프레이즈 변경") : tr("패스프레이즈 설정")}
                        </button>
                      )}
                      <button type="button" className="secondary" onClick={() => setRenaming({ id: key.id, name: key.name })}>
                        {tr("이름 변경")}
                      </button>
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => {
                          setDeleteFiles(true);
                          setConfirmDelete(key.id);
                        }}
                      >
                        {tr("삭제")}
                      </button>
                    </div>
                  )}
                  {confirmDelete === key.id && users.length > 0 && (
                    <p className="hint">{tr("이 키로 접속하는 세션이 있습니다. 파일을 지우면 그 세션은 접속할 수 없습니다.")}</p>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        <section className="agent-keys">
          <div className="agent-keys-head">
            <h3>{tr("SSH 에이전트의 키")}</h3>
            <button type="button" className="secondary" onClick={() => void loadAgent()} disabled={agent.loading}>
              {tr("다시 찾기")}
            </button>
          </div>
          <p className="hint">
            {tr("Bitwarden·1Password·KeePassXC·Pageant 같은 에이전트 앱에 있는 키입니다. 서버에 배포하면서 세션을 SSH 에이전트 로그인으로 바꿀 수 있습니다.")}
          </p>
          {agent.loading ? (
            <p className="hint">{tr("에이전트에서 키를 찾는 중...")}</p>
          ) : agent.error ? (
            <p className="hint">{agent.error}</p>
          ) : agent.found && agent.found.keys.length === 0 ? (
            <p className="hint">
              {tr("{{source}} 에이전트에 키가 없습니다. 에이전트 앱에 SSH 키를 넣으세요.", { source: agent.found.source })}
            </p>
          ) : (
            agent.found && (
              <ul className="key-list">
                {agent.found.keys.map((key) => {
                  const name = agentKeyName(key);
                  const users = sessions.filter(usesAgentKey(key));
                  return (
                    <li key={key.fingerprint} className="key-card">
                      <div className="key-card-head">
                        <span className="key-card-icon">
                          <KeyIcon size={16} />
                        </span>
                        <span className="key-name">{name}</span>
                        <span className="badge">{key.algorithm}</span>
                        {key.certificate && <span className="badge">{tr("인증서")}</span>}
                        <span className="badge badge-muted">{agent.found?.source}</span>
                      </div>
                      <div className="key-meta">
                        <span className="mono" title={tr("SHA-256 지문")}>
                          {key.fingerprint}
                        </span>
                      </div>
                      {users.length > 0 && (
                        <div className="key-usage">
                          <span>
                            {tr("이 키로 접속하는 세션:")}{" "}
                            {users.map((s) => (
                              <span key={s.id} className="chip">
                                {s.name}
                              </span>
                            ))}
                          </span>
                        </div>
                      )}
                      <div className="key-actions">
                        {!key.certificate && (
                          <>
                            <button type="button" onClick={() => setDialog({ kind: "deploy", agentKey: key })} disabled={!key.publicKey}>
                              {tr("서버에 배포")}
                            </button>
                            <button
                              type="button"
                              className="secondary"
                              onClick={() => setDialog({ kind: "undeploy", agentKey: key })}
                              disabled={!key.publicKey}
                            >
                              {tr("서버에서 제거")}
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          className="secondary"
                          onClick={() => copyPublicKey({ name, publicKey: key.publicKey })}
                          disabled={!key.publicKey}
                        >
                          {tr("공개키 복사")}
                        </button>
                      </div>
                      {key.certificate && (
                        <p className="hint">{tr("인증서는 서버가 발급 기관(CA)을 믿도록 설정해 두면 배포하지 않아도 접속됩니다.")}</p>
                      )}
                    </li>
                  );
                })}
              </ul>
            )
          )}
        </section>
      </div>

      {dialog?.kind === "create" && (
        <KeyCreateDialog onCreated={(k) => done(tr("\"{{name}}\" 키를 만들었습니다.", { name: k.name }))} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === "import" && (
        <KeyImportDialog onImported={(k) => done(tr("\"{{name}}\" 키를 가져왔습니다.", { name: k.name }))} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === "passphrase" && (
        <KeyPassphraseDialog
          keyInfo={dialog.key}
          onChanged={(k) => done(tr("\"{{name}}\" 패스프레이즈를 바꿨습니다.", { name: k.name }))}
          onClose={() => setDialog(null)}
        />
      )}
      {(dialog?.kind === "deploy" || dialog?.kind === "undeploy") &&
        ("key" in dialog ? (
          <KeyDeployDialog
            mode={dialog.kind}
            keyName={dialog.key.name}
            encrypted={dialog.key.encrypted}
            agent={false}
            deployedSessionIds={dialog.key.deployments.map((d) => d.sessionId)}
            usesKey={usesFile(dialog.key)}
            sessions={sessions}
            onDeploy={(s) => onDeploy({ keyId: dialog.key.id }, s)}
            onUndeploy={(s) => onUndeploy({ keyId: dialog.key.id }, s)}
            onSwitchSessionToKey={(s) => onSwitchSessionToKey(s, dialog.key)}
            onSwitchSessionToPassword={onSwitchSessionToPassword}
            onFinished={onChanged}
            onClose={() => setDialog(null)}
          />
        ) : (
          <KeyDeployDialog
            mode={dialog.kind}
            keyName={agentKeyName(dialog.agentKey)}
            encrypted={false}
            agent
            deployedSessionIds={[]}
            usesKey={usesAgentKey(dialog.agentKey)}
            sessions={sessions}
            onDeploy={(s) => onDeploy({ publicKey: dialog.agentKey.publicKey }, s)}
            onUndeploy={(s) => onUndeploy({ publicKey: dialog.agentKey.publicKey }, s)}
            onSwitchSessionToKey={(s) => onSwitchSessionToAgent(s, dialog.agentKey)}
            onSwitchSessionToPassword={onSwitchSessionToPassword}
            onFinished={onChanged}
            onClose={() => setDialog(null)}
          />
        ))}
    </Modal>
  );
}

/** 에이전트 키 이름: 에이전트 앱에서 붙인 이름(주석), 없으면 알고리즘. */
function agentKeyName(key: AgentKey) {
  return key.comment || key.algorithm;
}
