import { type FormEvent, useState } from "react";

import { type Credential, credentialLabel, emptyCredential, groupByUsername } from "../../lib/credentials";
import type { KeyInfo } from "../../lib/keys";
import { type SavedSession, canJumpVia, jumpRoute, folderNames, sessionAddress } from "../../lib/sessions";
import { Combobox } from "../common/Combobox";
import { type CredentialFormResult, CredentialEditor } from "../credentials/CredentialEditor";
import { Field } from "../common/Field";
import { Modal } from "../common/Modal";
import { type QuickEntry, forgetQuick, quickHistory, quickLabel } from "../../lib/quickHistory";
import { revealSessionSecret } from "../../lib/vault";
import { RevealSecretDialog } from "../vault/RevealSecretDialog";
import { AgentKeyField, AgentSourceField } from "./AgentFields";
import { AuthTypeToggle } from "./AuthTypeToggle";
import { KeyFileInput } from "./KeyFileInput";
import { tr, trRich } from "../../lib/i18n";
import { type TunnelDraft, TunnelList, fromDraft, toDraft } from "../tunnels/TunnelFields";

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
  credentialId: null,
  tunnels: [],
  agentKey: null,
  agentPath: null,
  forwardAgent: false,
  favorite: false,
  logAlways: false,
};

/** 저장할 때 비밀번호·패스프레이즈를 어떻게 할지. */
export type SecretChange = { kind: "keep" } | { kind: "clear" } | { kind: "set"; value: string };

/** 입력 창에서 누른 동작과 입력값. */
export interface SessionFormResult {
  session: SavedSession;
  /**
   * save: 저장만, saveAndConnect: 저장하고 접속,
   * connect: 빠른 접속 (세션으로 저장하지 않고 접속).
   */
  action: "save" | "saveAndConnect" | "connect";
  /** 저장할 때 비밀번호·패스프레이즈 처리. */
  secret: SecretChange;
  /** 지금 입력한 비밀번호·패스프레이즈 (접속에 바로 쓴다). 비어 있으면 저장된 값을 쓰거나 묻는다. */
  entered: string;
}

interface Props {
  /**
   * edit: 새 세션 또는 세션 편집 (`initial.id`가 비어 있으면 새 세션).
   * quick: 빠른 접속. 같은 입력 칸을 쓰고, 원하면 세션으로 저장하면서 접속한다.
   */
  mode: "edit" | "quick";
  initial: SavedSession;
  sessions: SavedSession[];
  /** 고를 수 있는 폴더 (빈 폴더 포함). */
  groups: string[];
  /** 키 관리에 등록된 키 (개인키 목록). */
  keys: KeyInfo[];
  /** 계정 관리에 등록된 계정. 고르면 사용자 이름·비밀번호를 계정 것으로 쓴다. */
  credentials: Credential[];
  /** 이 창에서 새 계정을 만든다. 만든 계정을 돌려준다. */
  onCreateCredential: (result: CredentialFormResult) => Promise<Credential>;
  onSubmit: (result: SessionFormResult) => Promise<void>;
  onClose: () => void;
  /** 열려 있는 창의 연결 정보를 고쳐 그 창에서 다시 접속한다. 버튼과 제목이 달라진다. */
  reconnect?: boolean;
  /** 비밀번호 칸에 미리 넣어 둘 값 (빠른 접속 창을 고칠 때, 방금 쓴 값). */
  initialSecret?: string;
}

/** 계정 선택 상자의 "새 계정 만들기" 항목. */
const NEW_CREDENTIAL = "__new__";

/** 새 세션·세션 편집·빠른 접속이 함께 쓰는 접속 정보 입력 창. */
export function SessionEditor({
  mode,
  initial,
  sessions,
  groups: savedGroups,
  keys,
  credentials,
  onCreateCredential,
  onSubmit,
  onClose,
  reconnect,
  initialSecret,
}: Props) {
  const quick = mode === "quick";
  const [draft, setDraft] = useState(initial);
  const [port, setPort] = useState(String(initial.port));
  const [tunnels, setTunnels] = useState<TunnelDraft[]>(() => initial.tunnels.map(toDraft));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<SavedSession>) => setDraft((d) => ({ ...d, ...patch }));
  const [storeSecret, setStoreSecret] = useState(true);
  const [secret, setSecret] = useState(initialSecret ?? "");
  // 빠른 접속에서 세션으로도 저장할지. 새 세션·편집은 항상 저장한다.
  const [saveAsSession, setSaveAsSession] = useState(!quick);
  // 빠른 접속 기록 (열린 창의 연결 정보를 고칠 때는 보이지 않는다).
  const [history, setHistory] = useState<QuickEntry[]>(() => (quick && !reconnect ? quickHistory() : []));

  function fillFromHistory(entry: QuickEntry) {
    set({ host: entry.host, username: entry.username, credentialId: null });
    setPort(String(entry.port));
  }
  /** 저장된 비밀번호 보기 (마스터 비밀번호를 다시 확인한다). */
  const [revealing, setRevealing] = useState(false);
  /** 이 창에서 새 계정 만들기. */
  const [creatingCredential, setCreatingCredential] = useState(false);
  /** 고른 계정. 방금 만든 계정은 목록이 다시 읽히기 전에도 보이도록 따로 둔다. */
  const [justCreated, setJustCreated] = useState<Credential | null>(null);
  const credential =
    credentials.find((c) => c.id === draft.credentialId) ??
    (justCreated && justCreated.id === draft.credentialId ? justCreated : null);

  function chooseCredential(c: Credential | null) {
    if (c) set({ credentialId: c.id, username: c.username, authType: c.authType, keyPath: c.keyPath });
    else set({ credentialId: null });
  }

  // 인증 방식이나 키가 바뀌면 저장된 값은 지워진다 (저장소에서도 지운다).
  const hasExistingSecret =
    initial.id !== "" &&
    initial.hasSecret &&
    draft.id === initial.id &&
    !initial.credentialId &&
    !draft.credentialId &&
    draft.authType === initial.authType &&
    (draft.keyPath ?? null) === (initial.keyPath ?? null);
  const secretLabel = draft.authType === "password" ? tr("비밀번호") : tr("패스프레이즈");
  const usesAgent = !credential && draft.authType === "agent";
  // 빠른 접속에서는 저장하지 않더라도 접속에 써야 하므로 입력란을 막지 않는다.
  const secretEditable = quick || storeSecret;

  const groups = folderNames(savedGroups, sessions);
  // 고르면 이 세션으로 돌아오는 고리가 생기는 세션은 뺀다.
  const jumpCandidates = sessions.filter((s) => canJumpVia(s, draft.id, sessions));
  const route = jumpRoute(draft.jumpId, sessions);
  const portNumber = Number(port);
  const valid =
    draft.host.trim() !== "" &&
    draft.username.trim() !== "" &&
    Number.isInteger(portNumber) &&
    portNumber > 0 &&
    portNumber < 65536 &&
    (draft.authType !== "key" || !!draft.keyPath);

  function secretChange(): SecretChange {
    // 계정을 쓰면 비밀번호는 계정에 있다 (세션 쪽 값은 저장하면서 지워진다).
    if (draft.credentialId) return { kind: "keep" };
    if (draft.authType === "agent" || !storeSecret) return { kind: "clear" };
    if (secret !== "") return { kind: "set", value: secret };
    return hasExistingSecret ? { kind: "keep" } : { kind: "clear" };
  }

  async function submit(action: SessionFormResult["action"]) {
    if (!valid || busy) return;
    const parsed = tunnels.map(fromDraft);
    const bad = parsed.findIndex((t) => "error" in t);
    if (bad >= 0) {
      const problem = parsed[bad];
      return setError(tr("포트 포워딩 {{n}}번째 줄: {{error}}", { n: bad + 1, error: "error" in problem ? problem.error : "" }));
    }
    setBusy(true);
    setError(null);
    try {
      await onSubmit({
        session: { ...draft, port: portNumber, tunnels: parsed.flatMap((t) => ("spec" in t ? [t.spec] : [])) },
        action,
        secret: secretChange(),
        entered: draft.credentialId || draft.authType === "agent" ? "" : secret,
      });
    } catch (err) {
      setError(String(err));
      setBusy(false);
    }
  }

  function onFormSubmit(e: FormEvent) {
    e.preventDefault();
    // Enter: 빠른 접속은 접속, 새 세션·편집은 저장. 열린 창을 고칠 때는 다시 연결한다.
    submit(quick ? (saveAsSession ? "saveAndConnect" : "connect") : reconnect ? "saveAndConnect" : "save");
  }

  const title = reconnect ? tr("연결 정보 수정") : quick ? tr("빠른 접속") : initial.id ? tr("세션 편집") : tr("새 세션");

  return (
    <Modal title={title} onClose={onClose}>
      <form className="connect-form" onSubmit={onFormSubmit}>
        {quick && (
          <div className="save-as-session">
            <label className="checkbox">
              <input type="checkbox" checked={saveAsSession} onChange={(e) => setSaveAsSession(e.target.checked)} />
              {tr("세션으로 저장 (저장된 세션 목록에 추가)")}
            </label>
          </div>
        )}
        {saveAsSession && (
          <>
            <Field label={tr("이름")}>
              <input
                value={draft.name}
                onChange={(e) => set({ name: e.target.value })}
                placeholder={draft.host ? sessionAddress({ ...draft, port: portNumber || 22 }) : tr("비워 두면 사용자@호스트")}
                autoFocus={!quick}
              />
            </Field>
            <Field label={tr("폴더")}>
              <Combobox
                value={draft.group ?? ""}
                onChange={(group) => set({ group })}
                options={groups}
                placeholder={tr("폴더 없음")}
                emptyLabel={tr("폴더 없음")}
                newLabel={(g) => tr("새 폴더 \"{{g}}\"", { g })}
              />
            </Field>
          </>
        )}
        {history.length > 0 && (
          <Field label={tr("최근 빠른 접속")}>
            <div className="quick-history">
              {history.map((entry) => (
                <span key={quickLabel(entry)} className="quick-history-item">
                  <button type="button" className="quick-history-use" onClick={() => fillFromHistory(entry)} title={tr("이 서버로 채우기")}>
                    {quickLabel(entry)}
                  </button>
                  <button
                    type="button"
                    className="quick-history-forget"
                    onClick={() => {
                      forgetQuick(entry);
                      setHistory(quickHistory());
                    }}
                    title={tr("기록에서 지우기")}
                    aria-label={tr("기록에서 지우기")}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          </Field>
        )}
        <div className="field-row">
          <Field label={tr("호스트")} className="grow">
            <input
              value={draft.host}
              onChange={(e) => set({ host: e.target.value })}
              placeholder="example.com"
              autoFocus={quick}
            />
          </Field>
          <Field label={tr("포트")} className="port">
            <input value={port} onChange={(e) => setPort(e.target.value)} inputMode="numeric" />
          </Field>
        </div>
        <Field label={tr("계정")}>
          <select
            value={draft.credentialId ?? ""}
            onChange={(e) => {
              const value = e.target.value;
              if (value === NEW_CREDENTIAL) setCreatingCredential(true);
              else chooseCredential(credentials.find((c) => c.id === value) ?? null);
            }}
          >
            <option value="">{tr("직접 입력")}</option>
            {groupByUsername(credentials).map(([username, list]) => (
              <optgroup key={username} label={username}>
                {list.map((c) => (
                  <option key={c.id} value={c.id}>
                    {credentialLabel(c)}
                  </option>
                ))}
              </optgroup>
            ))}
            {justCreated && !credentials.some((c) => c.id === justCreated.id) && (
              <option value={justCreated.id}>{credentialLabel(justCreated)}</option>
            )}
            <option value={NEW_CREDENTIAL}>{tr("+ 새 계정 만들기…")}</option>
          </select>
          {credential && (
            <span className="hint">
              {trRich("사용자 <b>{{username}}</b> · {{auth}} {{saved}} · 바꾸려면 계정 관리에서 고칩니다.", {
                username: credential.username,
                auth: credential.authType === "password" ? tr("비밀번호") : tr("개인키"),
                saved: credential.hasSecret ? tr("저장됨") : tr("(접속할 때 묻습니다)"),
              })}
            </span>
          )}
        </Field>

        {!credential && (
          <>
            <Field label={tr("사용자")}>
              <input value={draft.username} onChange={(e) => set({ username: e.target.value })} placeholder="ec2-user" />
            </Field>

            <AuthTypeToggle value={draft.authType} onChange={(authType) => set({ authType })} agent />
            {draft.authType === "key" && (
              <KeyFileInput value={draft.keyPath ?? ""} onChange={(keyPath) => set({ keyPath })} keys={keys} />
            )}
            {usesAgent && (
              <>
                <AgentSourceField value={draft.agentPath} onChange={(agentPath) => set({ agentPath })} />
                <AgentKeyField
                  agentPath={draft.agentPath}
                  value={draft.agentKey}
                  onChange={(agentKey) => set({ agentKey })}
                />
              </>
            )}
          </>
        )}
        {!credential && !usesAgent && (
          <>
            <Field label={draft.authType === "password" ? tr("비밀번호") : tr("패스프레이즈 (있는 경우)")}>
              <input
                type="password"
                value={secretEditable ? secret : ""}
                onChange={(e) => setSecret(e.target.value)}
                disabled={!secretEditable}
                placeholder={
                  !secretEditable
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
            {saveAsSession && (
              <label className="checkbox">
                <input type="checkbox" checked={storeSecret} onChange={(e) => setStoreSecret(e.target.checked)} />
                {tr("{{secretLabel}} 저장 (마스터 비밀번호로 암호화)", { secretLabel })}
              </label>
            )}
            {!storeSecret && hasExistingSecret && <p className="hint">{tr("저장된 {{secretLabel}}는 삭제됩니다.", { secretLabel })}</p>}
          </>
        )}

        <Field label={tr("점프 서버")}>
          <select value={draft.jumpId ?? ""} onChange={(e) => set({ jumpId: e.target.value || null })}>
            <option value="">{tr("사용 안 함")}</option>
            {jumpCandidates.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({sessionAddress(s)})
              </option>
            ))}
          </select>
          {jumpCandidates.length === 0 && <span className="hint">{tr("점프 서버는 저장된 세션 중에서 고릅니다.")}</span>}
          {route.length > 1 && (
            <span className="hint">
              {tr("접속 경로: 내 PC → {{route}} → 이 서버", { route: route.join(" → ") })}
            </span>
          )}
        </Field>

        <label className="checkbox">
          <input type="checkbox" checked={draft.forwardAgent} onChange={(e) => set({ forwardAgent: e.target.checked })} />
          {tr("에이전트 포워딩 (이 서버에서 내 PC의 SSH 에이전트 쓰기)")}
        </label>
        {draft.forwardAgent && (
          <>
            <p className="hint">
              {tr("이 서버에서 다른 서버나 GitHub로 접속할 때 내 PC의 키를 씁니다. 접속해 있는 동안 이 서버의 관리자도 내 키로 서명을 요청할 수 있으니 믿는 서버에서만 켜세요.")}
            </p>
            {!usesAgent && <AgentSourceField value={draft.agentPath} onChange={(agentPath) => set({ agentPath })} />}
          </>
        )}

        <label className="checkbox">
          <input type="checkbox" checked={draft.logAlways} onChange={(e) => set({ logAlways: e.target.checked })} />
          {tr("항상 기록 (접속하면 셸 출력을 파일로 남기기)")}
        </label>
        {draft.logAlways && (
          <p className="hint">
            {tr("로그 폴더와 형식은 보기 메뉴의 세션 로그에서 정합니다. 서버 출력에 비밀번호나 토큰이 섞여 나오면 그대로 남으니 로그 파일을 조심해서 다루세요.")}
          </p>
        )}

        <Field label={tr("포트 포워딩")}>
          <TunnelList value={tunnels} onChange={setTunnels} />
          {tunnels.length > 0 && (
            <span className="hint">
              {tr("접속할 때 엽니다. 받을 곳은 포트 또는 주소:포트이고, 비워 두면 남는 포트를 씁니다. 열린 창에서는 우클릭 → 포트 포워딩에서 보고 닫습니다.")}
            </span>
          )}
        </Field>

        {error && <p className="error">{error}</p>}
        <div className="modal-buttons">
          <button type="button" className="secondary" onClick={onClose}>
            {tr("취소")}
          </button>
          {quick ? (
            <button type="submit" disabled={!valid || busy}>
              {reconnect ? (saveAsSession ? tr("저장 후 다시 연결") : tr("다시 연결")) : saveAsSession ? tr("저장 후 접속") : tr("접속")}
            </button>
          ) : (
            <>
              <button type="button" className="secondary" disabled={!valid || busy} onClick={() => submit("save")}>
                {tr("저장")}
              </button>
              <button type="button" disabled={!valid || busy} onClick={() => submit("saveAndConnect")}>
                {reconnect ? tr("저장 후 다시 연결") : tr("저장 후 접속")}
              </button>
            </>
          )}
        </div>
      </form>
      {revealing && (
        <RevealSecretDialog
          reveal={(password) => revealSessionSecret(initial.id, password)}
          sessionName={initial.name}
          label={secretLabel}
          onClose={() => setRevealing(false)}
        />
      )}
      {creatingCredential && (
        <CredentialEditor
          initial={{ ...emptyCredential, username: draft.username.trim() }}
          keys={keys}
          onSubmit={async (result) => {
            const created = await onCreateCredential(result);
            setJustCreated(created);
            chooseCredential(created);
            setCreatingCredential(false);
          }}
          onClose={() => setCreatingCredential(false)}
        />
      )}
    </Modal>
  );
}
