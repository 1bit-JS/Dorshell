import { useCallback, useEffect, useState } from "react";

import { KeyIcon } from "./components/common/icons";
import { KeyManager } from "./components/keys/KeyManager";
import { SecretPrompt } from "./components/sessions/SecretPrompt";
import {
  type SecretChange,
  SessionEditor,
  type SessionFormResult,
  emptySession,
} from "./components/sessions/SessionEditor";
import { type OpenState, SessionList } from "./components/sessions/SessionList";
import { TerminalTabs, statusText } from "./components/terminal/TerminalTabs";
import { TerminalView } from "./components/terminal/TerminalView";
import { VaultBar } from "./components/vault/VaultBar";
import { VaultDialog, type VaultDialogMode } from "./components/vault/VaultDialog";
import {
  type SavedSession,
  type SecretRequest,
  type Secrets,
  deleteSession,
  listSessions,
  saveSession,
  secretRequests,
  targetSecret,
  toTarget,
  touchSession,
} from "./lib/sessions";
import { type KeyInfo, deployKey, listKeys, undeployKey } from "./lib/keys";
import type { ConnectParams } from "./lib/ssh";
import { type SessionStatus, TerminalSession } from "./lib/terminalSession";
import {
  type VaultStatus,
  getSessionSecret,
  setSessionSecret,
  vaultLock,
  vaultSetRemember,
  vaultStatus,
} from "./lib/vault";
import "./App.css";

/** 터미널 탭 하나. 접속 정보(비밀번호 포함)는 탭이 열려 있는 동안 메모리에만 있다. */
interface Tab {
  id: string;
  /** 저장된 세션에서 연 탭이면 그 세션 ID. */
  savedId: string | null;
  title: string;
  session: TerminalSession;
  status: SessionStatus;
  /** 저장소에 저장된 비밀번호로 접속했는지. 실패했을 때 안내에 쓴다. */
  usedSavedSecret: boolean;
}

/** 비밀번호 입력 창에서 받은 값과 저장할 항목. */
interface SecretAnswer {
  values: Record<SecretRequest["role"], string>;
  remember: SecretRequest["role"][];
}

interface PendingSecrets {
  title: string;
  requests: SecretRequest[];
  /** "저장" 옵션을 보여 줄 항목 (저장된 세션인 것만). */
  rememberable: SecretRequest["role"][];
  resolve: (answer: SecretAnswer | null) => void;
}

/** 저장된 세션에 접속할 준비가 끝난 정보. */
interface PreparedConnect {
  params: ConnectParams;
  /** 접속에 성공하면 저장할 비밀 정보. */
  toStore: SecretsToStore;
  usedSavedSecret: boolean;
}

interface VaultPrompt {
  mode: VaultDialogMode;
  reason?: string;
  resolve: (ok: boolean) => void;
}

/** 접속에 성공하면 저장할 [세션 ID, 비밀 정보] 목록. */
type SecretsToStore = [string, string][];

const STATUS_RANK = { connected: 2, connecting: 1, closed: 0 } as const;

function address({ target, jump }: ConnectParams) {
  const main = `${target.username}@${target.host}:${target.port}`;
  return jump ? `${main} ← ${jump.username}@${jump.host}:${jump.port}` : main;
}

function App() {
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const activeTab = tabs.find((t) => t.id === activeId) ?? null;

  const [sessions, setSessions] = useState<SavedSession[]>([]);
  /** 열려 있는 세션 입력 창 (새 세션·편집·빠른 접속). */
  const [form, setForm] = useState<{ mode: "edit" | "quick"; initial: SavedSession } | null>(null);
  const [pending, setPending] = useState<PendingSecrets | null>(null);
  const [keys, setKeys] = useState<KeyInfo[]>([]);
  const [keyManager, setKeyManager] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [vault, setVault] = useState<VaultStatus | null>(null);
  const [vaultPrompt, setVaultPrompt] = useState<VaultPrompt | null>(null);

  const reload = useCallback(() => {
    listSessions()
      .then(setSessions)
      .catch((e) => setError(String(e)));
  }, []);
  useEffect(reload, [reload]);

  const reloadVault = useCallback(() => {
    vaultStatus()
      .then(setVault)
      .catch((e) => setError(String(e)));
  }, []);
  useEffect(reloadVault, [reloadVault]);

  const reloadKeys = useCallback(() => {
    listKeys()
      .then(setKeys)
      .catch((e) => setError(String(e)));
  }, []);
  useEffect(reloadKeys, [reloadKeys]);

  // 저장된 세션별로 열린 탭 상태를 요약한다.
  const openStates = new Map<string, OpenState>();
  for (const tab of tabs) {
    if (!tab.savedId) continue;
    const prev = openStates.get(tab.savedId);
    const better = !prev || STATUS_RANK[tab.status.state] > STATUS_RANK[prev.status.state];
    openStates.set(tab.savedId, {
      status: better ? tab.status : prev.status,
      tabCount: (prev?.tabCount ?? 0) + 1,
      active: (prev?.active ?? false) || tab.id === activeId,
    });
  }

  function openVaultDialog(mode: VaultDialogMode, reason?: string) {
    return new Promise<boolean>((resolve) => setVaultPrompt({ mode, reason, resolve }));
  }

  /** 저장소 잠금을 푼다. 마스터 비밀번호가 없으면 먼저 설정한다. 취소하면 `false`. */
  async function requestUnlock(reason: string) {
    const status = await vaultStatus();
    setVault(status);
    if (status.unlocked) return true;
    return openVaultDialog(status.initialized ? "unlock" : "setup", reason);
  }

  function closeVaultPrompt(ok: boolean) {
    vaultPrompt?.resolve(ok);
    setVaultPrompt(null);
  }

  async function lockVault() {
    await vaultLock().catch((e) => setError(String(e)));
    reloadVault();
  }

  async function setRemember(remember: boolean) {
    await vaultSetRemember(remember).catch((e) => setError(String(e)));
    reloadVault();
  }

  /** 저장된 세션(과 점프 서버)의 비밀 정보를 저장소에서 꺼낸다. 잠금 해제를 취소하면 `null`. */
  async function loadSavedSecrets(session: SavedSession, jump: SavedSession | null, reason: string) {
    const known: Secrets = { target: null, jump: null };
    const withSaved = (
      [
        ["target", session],
        ["jump", jump],
      ] as const
    ).filter((pair): pair is readonly ["target" | "jump", SavedSession] => !!pair[1]?.hasSecret);
    if (withSaved.length === 0) return known;
    if (!(await requestUnlock(reason))) return null;
    for (const [role, s] of withSaved) known[role] = await getSessionSecret(s.id);
    return known;
  }

  /**
   * 닫힌 탭을 다시 연결한다. 저장된 비밀번호로 연 탭이면 저장소에서 다시 꺼내므로,
   * 저장소를 잠근 뒤에는 잠금을 풀어야 하고 그사이 바뀐 비밀번호도 반영된다.
   */
  async function reconnect(tab: Tab) {
    const session = tab.usedSavedSecret ? sessions.find((s) => s.id === tab.savedId) : undefined;
    if (session) {
      const jump = session.jumpId ? (sessions.find((s) => s.id === session.jumpId) ?? null) : null;
      try {
        const known = await loadSavedSecrets(
          session,
          jump,
          "저장된 비밀번호로 다시 연결하려면 잠금을 해제하세요.",
        );
        if (!known) return;
        const { target, jump: oldJump } = tab.session.params;
        tab.session.params = {
          target: toTarget(session, known.target ?? targetSecret(target) ?? ""),
          jump: jump && toTarget(jump, known.jump ?? (oldJump && targetSecret(oldJump)) ?? ""),
        };
      } catch (e) {
        setError(String(e));
        return;
      }
    }
    tab.session.connect();
  }

  /**
   * 접속에 성공한 뒤 입력했던 비밀 정보를 저장한다.
   * 이어서 세션 설정(인증 방식)을 바꿀 때는 저장이 끝난 뒤에 바꾸도록 기다려야 한다.
   * 그렇지 않으면 바뀐 인증 방식에 이전 비밀번호가 저장될 수 있다.
   */
  async function storeSecrets(list: SecretsToStore) {
    try {
      await Promise.all(list.map(([id, secret]) => setSessionSecret(id, secret)));
    } catch (e) {
      setError(`비밀번호 저장 실패: ${e}`);
    }
    reload();
  }

  /** 저장할 비밀 정보가 있으면 잠금을 풀고 저장할 목록을 돌려준다. 취소하면 빈 목록. */
  async function prepareSecretsToStore(list: SecretsToStore): Promise<SecretsToStore> {
    if (list.length === 0) return [];
    const ok = await requestUnlock(
      "입력한 값을 저장하려면 비밀번호 저장소 잠금을 해제하세요. 취소하면 저장하지 않고 접속합니다.",
    ).catch(() => false);
    return ok ? list : [];
  }

  function openTab(
    params: ConnectParams,
    title: string,
    savedId: string | null,
    { usedSavedSecret = false, onConnected }: { usedSavedSecret?: boolean; onConnected?: () => void } = {},
  ) {
    const id = crypto.randomUUID();
    let notifyConnected = onConnected;
    const session = new TerminalSession(params, (status) => {
      if (status.state === "connected" && notifyConnected) {
        notifyConnected();
        notifyConnected = undefined;
      }
      setTabs((ts) => ts.map((t) => (t.id === id ? { ...t, status } : t)));
    });
    setTabs((ts) => [...ts, { id, savedId, title, session, status: { state: "connecting" }, usedSavedSecret }]);
    setActiveId(id);
    // 터미널이 DOM에 붙어 크기가 정해진 다음 접속한다.
    requestAnimationFrame(() => session.connect());
  }

  function closeTab(id: string) {
    const index = tabs.findIndex((t) => t.id === id);
    if (index < 0) return;
    tabs[index].session.dispose();
    const rest = tabs.filter((t) => t.id !== id);
    setTabs(rest);
    if (id === activeId) setActiveId((rest[index] ?? rest[index - 1])?.id ?? null);
  }

  function showTab(session: SavedSession) {
    // 같은 세션의 탭이 여러 개면 지금 탭 다음 것으로 돌아가며 이동한다.
    const own = tabs.filter((t) => t.savedId === session.id);
    const next = own[(own.findIndex((t) => t.id === activeId) + 1) % own.length];
    if (next) setActiveId(next.id);
  }

  /** 비밀번호·패스프레이즈 입력 창을 띄운다. 취소하면 `null`. */
  function promptSecrets(title: string, requests: SecretRequest[], rememberable: SecretRequest["role"][]) {
    return new Promise<SecretAnswer | null>((resolve) => setPending({ title, requests, rememberable, resolve }));
  }

  function closeSecretPrompt(answer: SecretAnswer | null) {
    pending?.resolve(answer);
    setPending(null);
  }

  /**
   * 저장된 세션에 접속할 정보를 준비한다. 저장된 비밀번호를 꺼내고, 모자란 것은 입력받는다.
   * 입력 창에서 취소하면 `null`. 다단계 점프처럼 접속할 수 없는 설정이면 예외.
   */
  async function prepareConnect(
    session: SavedSession,
    title: string,
    /** 입력 창에서 방금 입력한 대상 서버 비밀번호·패스프레이즈. 있으면 저장된 값 대신 쓴다. */
    entered = "",
  ): Promise<PreparedConnect | null> {
    const jump = session.jumpId ? (sessions.find((s) => s.id === session.jumpId) ?? null) : null;
    if (jump?.jumpId) {
      throw `점프 서버 "${jump.name}"에도 점프 서버가 설정되어 있습니다. 다단계 점프는 아직 지원하지 않습니다.`;
    }
    const known = (await loadSavedSecrets(
      entered ? { ...session, hasSecret: false } : session,
      jump,
      "저장된 비밀번호로 접속하려면 잠금을 해제하세요. 취소하면 직접 입력합니다.",
    )) ?? { target: null, jump: null };
    if (entered) known.target = entered;
    const requests = await secretRequests(session, jump, known);
    const ids = { target: session.id, jump: jump?.id ?? "" };
    let answer: SecretAnswer = { values: { target: "", jump: "" }, remember: [] };
    if (requests.length > 0) {
      // 저장되지 않은 세션(빠른 접속)에는 저장할 곳이 없으므로 저장 옵션을 보이지 않는다.
      const rememberable = requests.map((r) => r.role).filter((role) => ids[role] !== "");
      const answered = await promptSecrets(title, requests, rememberable);
      if (!answered) return null;
      answer = answered;
    }
    const toStore = await prepareSecretsToStore(
      answer.remember.filter((role) => ids[role] !== "").map((role) => [ids[role], answer.values[role]]),
    );
    return {
      params: {
        target: toTarget(session, known.target ?? answer.values.target),
        jump: jump && toTarget(jump, known.jump ?? answer.values.jump),
      },
      toStore,
      usedSavedSecret: known.target !== null || known.jump !== null,
    };
  }

  /**
   * 세션으로 접속해 탭을 연다. `session.id`가 비어 있으면 저장하지 않은 빠른 접속이다.
   * `entered`는 입력 창에서 방금 입력한 비밀번호·패스프레이즈.
   */
  async function connectTo(session: SavedSession, entered = "") {
    setError(null);
    const title = session.name || `${session.username}@${session.host}`;
    try {
      const prepared = await prepareConnect(session, `${title} 접속`, entered);
      if (!prepared) return;
      const { params, toStore, usedSavedSecret } = prepared;
      const savedId = session.id || null;
      openTab(params, title, savedId, {
        usedSavedSecret,
        onConnected: toStore.length > 0 ? () => storeSecrets(toStore) : undefined,
      });
      if (savedId) touchSession(savedId).then(reload, () => {});
    } catch (e) {
      setError(String(e));
    }
  }

  /** 키 관리 화면에서: 공개키를 저장된 세션의 서버에 배포한다. */
  async function deployKeyTo(key: KeyInfo, session: SavedSession) {
    const prepared = await prepareConnect(session, `${session.name}에 키 배포`);
    if (!prepared) return null;
    const { params, toStore } = prepared;
    const result = await deployKey({ keyId: key.id, target: params.target, jump: params.jump, sessionId: session.id });
    // 접속에 성공했으니 입력한 비밀번호도 저장한다. 다음 단계에서 인증 방식을 바꿀 수 있으므로 끝까지 기다린다.
    if (toStore.length > 0) await storeSecrets(toStore);
    return result;
  }

  /** 키 관리 화면에서: 서버의 authorized_keys에서 공개키를 지운다. */
  async function undeployKeyFrom(key: KeyInfo, session: SavedSession) {
    const prepared = await prepareConnect(session, `${session.name}에서 키 제거`);
    if (!prepared) return null;
    const { params, toStore } = prepared;
    const result = await undeployKey({ keyId: key.id, target: params.target, jump: params.jump, sessionId: session.id });
    if (toStore.length > 0) await storeSecrets(toStore);
    return result;
  }

  /** 배포한 키로 세션 인증 방식을 바꾼다. 저장된 비밀번호는 인증 방식이 바뀌면서 지워진다. */
  async function switchSessionToKey(session: SavedSession, key: KeyInfo) {
    await saveSession({ ...session, authType: "key", keyPath: key.path });
    reload();
  }

  /** 서버에서 키를 지운 뒤, 그 키로 접속하던 세션을 비밀번호 접속으로 되돌린다. */
  async function switchSessionToPassword(session: SavedSession) {
    await saveSession({ ...session, authType: "password", keyPath: null });
    reload();
  }

  /** 세션을 저장한다. 비밀번호를 저장하려면 저장소 잠금을 풀어야 한다. */
  async function persistSession(session: SavedSession, secret: SecretChange) {
    if (secret.kind === "set" && !(await requestUnlock("비밀번호를 저장하려면 비밀번호 저장소 잠금을 해제하세요."))) {
      throw "비밀번호 저장소 잠금을 해제해야 비밀번호를 저장할 수 있습니다.";
    }
    const saved = await saveSession(session);
    if (secret.kind === "set") await setSessionSecret(saved.id, secret.value);
    else if (secret.kind === "clear" && saved.hasSecret) await setSessionSecret(saved.id, null);
    return saved;
  }

  /** 새 세션·세션 편집·빠른 접속 입력 창에서 누른 동작. */
  async function submitSessionForm({ session, action, secret, entered }: SessionFormResult) {
    if (action === "connect") {
      setForm(null);
      await connectTo({ ...session, id: "", hasSecret: false }, entered);
      return;
    }
    const saved = await persistSession(session, secret);
    setForm(null);
    reload();
    if (action === "saveAndConnect") await connectTo(saved, entered);
  }

  async function remove(session: SavedSession) {
    try {
      await deleteSession(session.id);
    } catch (e) {
      setError(String(e));
    }
    // 열린 탭은 그대로 두되, 더 이상 저장된 세션과 연결되지 않는다.
    setTabs((ts) => ts.map((t) => (t.savedId === session.id ? { ...t, savedId: null } : t)));
    reload();
  }

  return (
    <div className="app">
      <aside className="sidebar">
        <VaultBar
          status={vault}
          onUnlock={() => openVaultDialog("unlock")}
          onLock={lockVault}
          onChangePassword={() => openVaultDialog("change")}
          onSetRemember={setRemember}
        />
        <button type="button" className="quick-connect-button" onClick={() => setForm({ mode: "quick", initial: emptySession })}>
          빠른 접속
          <span className="hint">주소를 입력해 바로 접속</span>
        </button>
        <button type="button" className="sidebar-tool-button" onClick={() => setKeyManager(true)}>
          <KeyIcon />
          SSH 키 관리
          {keys.length > 0 && <span className="session-group-count">{keys.length}</span>}
        </button>
        {error && (
          <p className="error" onClick={() => setError(null)} title="클릭해서 닫기">
            {error}
          </p>
        )}
        <SessionList
          sessions={sessions}
          open={openStates}
          onConnect={(s) => connectTo(s)}
          onShowTab={showTab}
          onNew={() => setForm({ mode: "edit", initial: emptySession })}
          onEdit={(s) => setForm({ mode: "edit", initial: s })}
          onDuplicate={(s) =>
            setForm({
              mode: "edit",
              initial: { ...s, id: "", name: `${s.name} (복사본)`, lastConnectedAt: null, hasSecret: false },
            })
          }
          onDelete={remove}
        />
      </aside>

      <main className="workspace">
        {activeTab ? (
          <>
            <TerminalTabs
              tabs={tabs.map((t) => ({ id: t.id, title: t.title, tooltip: address(t.session.params), status: t.status }))}
              activeId={activeId}
              onSelect={setActiveId}
              onClose={closeTab}
            />
            {activeTab.status.state === "closed" && (
              <div className={`session-notice ${activeTab.status.error ? "error" : ""}`}>
                <span>
                  {statusText(activeTab.status)}
                  {activeTab.status.error && `: ${activeTab.status.error}`}
                  {activeTab.status.error && activeTab.usedSavedSecret && (
                    <span className="hint"> 저장된 비밀번호가 바뀌었다면 세션 편집에서 다시 입력하세요.</span>
                  )}
                </span>
                <button type="button" onClick={() => reconnect(activeTab)}>
                  다시 연결
                </button>
              </div>
            )}
            <TerminalView key={activeTab.id} session={activeTab.session} />
          </>
        ) : (
          <div className="empty">
            <p>열린 세션이 없습니다.</p>
            <p className="hint">왼쪽 목록에서 세션을 더블클릭하거나 "빠른 접속"을 누르세요.</p>
          </div>
        )}
      </main>

      {keyManager && (
        <KeyManager
          keys={keys}
          sessions={sessions}
          onChanged={() => {
            reloadKeys();
            reload();
          }}
          onDeploy={deployKeyTo}
          onUndeploy={undeployKeyFrom}
          onSwitchSessionToKey={switchSessionToKey}
          onSwitchSessionToPassword={switchSessionToPassword}
          onClose={() => setKeyManager(false)}
        />
      )}
      {form && (
        <SessionEditor
          mode={form.mode}
          initial={form.initial}
          sessions={sessions}
          keys={keys}
          onSubmit={submitSessionForm}
          onClose={() => setForm(null)}
        />
      )}
      {/* 비밀번호 입력과 저장소 잠금 해제는 다른 창 위에 뜰 수 있어 맨 뒤에 둔다. */}
      {pending && (
        <SecretPrompt
          title={pending.title}
          requests={pending.requests}
          rememberable={pending.rememberable}
          onSubmit={(values, remember) => closeSecretPrompt({ values, remember })}
          onCancel={() => closeSecretPrompt(null)}
        />
      )}
      {vaultPrompt && (
        <VaultDialog
          mode={vaultPrompt.mode}
          reason={vaultPrompt.reason}
          rememberSupported={vault?.rememberSupported ?? false}
          // 처음 설정할 때는 켜 두고, 이후에는 지금 설정을 따른다.
          rememberDefault={!vault?.initialized || vault.remembered}
          onChanged={() => {
            reloadVault();
            reload();
          }}
          onDone={() => closeVaultPrompt(true)}
          onCancel={() => closeVaultPrompt(false)}
        />
      )}
    </div>
  );
}

export default App;
