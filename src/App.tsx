import { useCallback, useEffect, useState } from "react";

import { QuickConnectDialog, type QuickSaveOptions } from "./components/sessions/QuickConnectDialog";
import { SecretPrompt } from "./components/sessions/SecretPrompt";
import { type SecretChange, SessionEditor, emptySession } from "./components/sessions/SessionEditor";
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
  findSavedTarget,
  fromTarget,
  listSessions,
  saveSession,
  secretRequests,
  sessionGroups,
  targetSecret,
  toTarget,
  touchSession,
} from "./lib/sessions";
import type { ConnectParams, Target } from "./lib/ssh";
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

interface PendingConnect {
  session: SavedSession;
  jump: SavedSession | null;
  /** 저장소에서 꺼낸 값. 여기 없는 것만 `requests`로 묻는다. */
  known: Secrets;
  requests: SecretRequest[];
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
  const [editing, setEditing] = useState<SavedSession | null>(null);
  const [pending, setPending] = useState<PendingConnect | null>(null);
  const [quickConnect, setQuickConnect] = useState(false);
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

  /** 접속에 성공한 뒤 입력했던 비밀 정보를 저장한다. */
  function storeSecrets(list: SecretsToStore) {
    Promise.all(list.map(([id, secret]) => setSessionSecret(id, secret)))
      .catch((e) => setError(`비밀번호 저장 실패: ${e}`))
      .finally(reload);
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

  async function connectSaved(session: SavedSession) {
    setError(null);
    const jump = session.jumpId ? (sessions.find((s) => s.id === session.jumpId) ?? null) : null;
    if (jump?.jumpId) {
      setError(`점프 서버 "${jump.name}"에도 점프 서버가 설정되어 있습니다. 다단계 점프는 아직 지원하지 않습니다.`);
      return;
    }
    try {
      const known = (await loadSavedSecrets(
        session,
        jump,
        "저장된 비밀번호로 접속하려면 잠금을 해제하세요. 취소하면 직접 입력합니다.",
      )) ?? { target: null, jump: null };
      const requests = await secretRequests(session, jump, known);
      if (requests.length > 0) setPending({ session, jump, known, requests });
      else finishConnect(session, jump, known, { target: "", jump: "" }, []);
    } catch (e) {
      setError(String(e));
    }
  }

  async function finishConnect(
    session: SavedSession,
    jump: SavedSession | null,
    known: Secrets,
    entered: Record<SecretRequest["role"], string>,
    remember: SecretRequest["role"][],
  ) {
    setPending(null);
    const ids = { target: session.id, jump: jump?.id ?? "" };
    const toStore = await prepareSecretsToStore(remember.map((role) => [ids[role], entered[role]]));
    const params = {
      target: toTarget(session, known.target ?? entered.target),
      jump: jump && toTarget(jump, known.jump ?? entered.jump),
    };
    openTab(params, session.name, session.id, {
      usedSavedSecret: known.target !== null || known.jump !== null,
      onConnected: toStore.length > 0 ? () => storeSecrets(toStore) : undefined,
    });
    touchSession(session.id).then(reload, () => {});
  }

  async function quickConnectTo(params: ConnectParams, save: QuickSaveOptions | null) {
    setQuickConnect(false);
    let saved: { targetId: string; jumpId: string | null } | null = null;
    if (save) {
      try {
        saved = await saveQuickConnect(params, save.name, save.group);
        reload();
      } catch (e) {
        setError(`세션 저장 실패: ${e}`);
      }
    }
    let toStore: SecretsToStore = [];
    if (saved && save?.saveSecrets) {
      const candidates: [string | null, string | null][] = [
        [saved.targetId, targetSecret(params.target)],
        [saved.jumpId, params.jump && targetSecret(params.jump)],
      ];
      toStore = await prepareSecretsToStore(
        candidates.filter((c): c is [string, string] => c[0] !== null && c[1] !== null),
      );
    }
    const title = save?.name || `${params.target.username}@${params.target.host}`;
    openTab(params, title, saved?.targetId ?? null, {
      onConnected: toStore.length > 0 ? () => storeSecrets(toStore) : undefined,
    });
    if (saved) touchSession(saved.targetId).then(reload, () => {});
  }

  /**
   * 빠른 접속 정보를 세션으로 저장한다. 점프 서버는 같은 세션이 이미 있으면 그것을 쓰고,
   * 없으면 대상 서버와 같은 그룹에 새로 저장한다.
   */
  async function saveQuickConnect({ target, jump }: ConnectParams, name: string, group: string | null) {
    const saveTarget = async (t: Target, sessionName: string) => saveSession({ ...fromTarget(t, sessionName), group });
    const jumpId = jump ? (findSavedTarget(sessions, jump) ?? (await saveTarget(jump, ""))).id : null;
    const saved = await saveSession({ ...fromTarget(target, name), group, jumpId });
    return { targetId: saved.id, jumpId };
  }

  async function save(session: SavedSession, secret: SecretChange) {
    if (secret.kind === "set" && !(await requestUnlock("비밀번호를 저장하려면 비밀번호 저장소 잠금을 해제하세요."))) {
      throw "비밀번호 저장소 잠금을 해제해야 비밀번호를 저장할 수 있습니다.";
    }
    const saved = await saveSession(session);
    if (secret.kind === "set") await setSessionSecret(saved.id, secret.value);
    else if (secret.kind === "clear" && saved.hasSecret) await setSessionSecret(saved.id, null);
    setEditing(null);
    reload();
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
        <button type="button" className="quick-connect-button" onClick={() => setQuickConnect(true)}>
          빠른 접속
          <span className="hint">주소를 입력해 바로 접속</span>
        </button>
        {error && (
          <p className="error" onClick={() => setError(null)} title="클릭해서 닫기">
            {error}
          </p>
        )}
        <SessionList
          sessions={sessions}
          open={openStates}
          onConnect={connectSaved}
          onShowTab={showTab}
          onNew={() => setEditing(emptySession)}
          onEdit={setEditing}
          onDuplicate={(s) =>
            setEditing({ ...s, id: "", name: `${s.name} (복사본)`, lastConnectedAt: null, hasSecret: false })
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

      {quickConnect && (
        <QuickConnectDialog
          groups={sessionGroups(sessions)}
          onConnect={quickConnectTo}
          onClose={() => setQuickConnect(false)}
        />
      )}
      {editing && <SessionEditor initial={editing} sessions={sessions} onSave={save} onClose={() => setEditing(null)} />}
      {pending && (
        <SecretPrompt
          title={`${pending.session.name} 접속`}
          requests={pending.requests}
          onSubmit={(values, remember) => finishConnect(pending.session, pending.jump, pending.known, values, remember)}
          onCancel={() => setPending(null)}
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
