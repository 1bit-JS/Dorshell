import { useCallback, useEffect, useRef, useState } from "react";

import { ContextMenu, type MenuEntry } from "./components/common/ContextMenu";
import { BroadcastIcon, FilesIcon, KeyIcon, ShieldIcon } from "./components/common/icons";
import { CommandSheet } from "./components/commands/CommandSheet";
import { type FilePaneInfo, FilePanel } from "./components/files/FilePanel";
import { TerminalSearch } from "./components/terminal/TerminalSearch";
import { ViewMenu } from "./components/terminal/ViewMenu";
import { recordCommand } from "./lib/commands";
import { cleanupIntegration } from "./lib/files";
import { FONT_DEFAULT, terminalSettings, updateTerminalSettings } from "./lib/terminalSettings";
import { HostKeyDialog } from "./components/hostkeys/HostKeyDialog";
import { KnownHostsManager } from "./components/hostkeys/KnownHostsManager";
import { KeyManager } from "./components/keys/KeyManager";
import { SecretPrompt } from "./components/sessions/SecretPrompt";
import {
  type SecretChange,
  SessionEditor,
  type SessionFormResult,
  emptySession,
} from "./components/sessions/SessionEditor";
import { type OpenState, SessionList } from "./components/sessions/SessionList";
import { SplitIcon } from "./components/common/icons";
import { PaneLayoutView } from "./components/terminal/PaneLayoutView";
import { TerminalTabs } from "./components/terminal/TerminalTabs";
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
import { type HostKeyIssue, setHostKeyConfirmer } from "./lib/hostKeys";
import { type KeyInfo, deployKey, listKeys, undeployKey } from "./lib/keys";
import {
  type Direction,
  type Layout,
  type LayoutPath,
  type SplitDirection,
  neighborPane,
  paneIds,
  paneLayout,
  removePane,
  setRatio,
  splitPane,
} from "./lib/paneLayout";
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

/** 터미널 창 하나 = SSH 세션 하나. 접속 정보(비밀번호 포함)는 창이 열려 있는 동안 메모리에만 있다. */
interface Pane {
  id: string;
  /** 저장된 세션으로 연 창이면 그 세션 ID. */
  savedId: string | null;
  title: string;
  session: TerminalSession;
  status: SessionStatus;
  /** 저장소에 저장된 비밀번호로 접속했는지. 실패했을 때 안내에 쓴다. */
  usedSavedSecret: boolean;
  /** 이 창을 연 접속 정보. 빠른 접속 창의 연결 정보를 고칠 때 입력 창에 채운다. */
  source: SavedSession;
  /** 셸 연동으로 알게 된 터미널의 현재 폴더. 파일 패널이 따라간다. */
  cwd: string | null;
}

/** 탭 하나 = 분할 창 배치 하나. */
interface Tab {
  id: string;
  layout: Layout;
  /** 키보드 입력을 받는 창. */
  activePaneId: string;
  /** 동기 입력: 한 창에 친 내용을 이 탭의 다른 창에도 보낸다. */
  broadcast: boolean;
  /** 동기 입력에서 뺀 창. */
  broadcastExcluded: string[];
}

/** 새 창을 기존 창 옆에 열 때의 위치. */
interface SplitPlacement {
  tabId: string;
  paneId: string;
  dir: SplitDirection;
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

/** Ctrl+C로 끝낸 명령의 종료 코드 (128 + SIGINT). */
const INTERRUPTED = 130;

function readSetting(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeSetting(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // 저장하지 못해도 이번 실행 동안은 유지된다.
  }
}

function address({ target, jump }: ConnectParams) {
  const main = `${target.username}@${target.host}:${target.port}`;
  return jump ? `${main} ← ${jump.username}@${jump.host}:${jump.port}` : main;
}

function App() {
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [panes, setPanes] = useState<Record<string, Pane>>({});
  const [activeId, setActiveId] = useState<string | null>(null);
  const activeTab = tabs.find((t) => t.id === activeId) ?? null;
  const activePane = activeTab ? (panes[activeTab.activePaneId] ?? null) : null;
  // 비밀번호 입력처럼 기다린 뒤에 창을 열 때는 그사이 바뀐 최신 상태를 봐야 한다.
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const panesRef = useRef(panes);
  panesRef.current = panes;

  const [sessions, setSessions] = useState<SavedSession[]>([]);
  /**
   * 열려 있는 세션 입력 창 (새 세션·편집·빠른 접속).
   * `paneId`가 있으면 그 창의 연결 정보를 고쳐 새 탭 대신 그 창에서 다시 접속한다.
   */
  const [form, setForm] = useState<{
    mode: "edit" | "quick";
    initial: SavedSession;
    paneId?: string;
    initialSecret?: string;
  } | null>(null);
  /** 탭·창 머리줄의 우클릭 메뉴. */
  const [menu, setMenu] = useState<{ x: number; y: number; tabId: string; paneId: string } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  /** 창이 접속에 성공하면 한 번 실행할 일 (입력한 비밀번호 저장). */
  const connectedHooks = useRef(new Map<string, () => void>());
  const [pending, setPending] = useState<PendingSecrets | null>(null);
  const [keys, setKeys] = useState<KeyInfo[]>([]);
  const [keyManager, setKeyManager] = useState(false);
  const [hostKeyManager, setHostKeyManager] = useState(false);
  /** 자주 쓰는 명령어가 새로 기록되면 늘어난다 (시트가 목록을 다시 읽는다). */
  const [commandsVersion, setCommandsVersion] = useState(0);
  /** 활성 창의 터미널 찾기 막대. */
  const [searchOpen, setSearchOpen] = useState(false);
  /** 글꼴 크기를 바꿨을 때 잠깐 보여 준다. */
  const [fontToast, setFontToast] = useState<number | null>(null);
  const fontToastTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** 터미널 아래의 파일 패널 (내 PC / 서버 파일). 열림 여부와 높이는 기억해 둔다. */
  const [filePanel, setFilePanel] = useState(() => readSetting("files.open") === "1");
  const [filePanelHeight, setFilePanelHeight] = useState(() => Number(readSetting("files.height")) || 320);
  /** 확인을 기다리는 호스트 키. 여러 서버가 동시에 물으면 차례로 보여 준다. */
  const [hostKeyPrompts, setHostKeyPrompts] = useState<{ issue: HostKeyIssue; answer: (trust: boolean) => void }[]>([]);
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

  useEffect(() => {
    setHostKeyConfirmer(
      (issue) =>
        new Promise((resolve) => {
          const answer = (trust: boolean) => {
            setHostKeyPrompts((prompts) => prompts.filter((p) => p.answer !== answer));
            resolve(trust);
          };
          setHostKeyPrompts((prompts) => [...prompts, { issue, answer }]);
        }),
    );
    return () => setHostKeyConfirmer(null);
  }, []);

  // 저장된 세션별로 열린 창 상태를 요약한다.
  const openStates = new Map<string, OpenState>();
  for (const tab of tabs) {
    for (const paneId of paneIds(tab.layout)) {
      const pane = panes[paneId];
      if (!pane?.savedId) continue;
      const prev = openStates.get(pane.savedId);
      const better = !prev || STATUS_RANK[pane.status.state] > STATUS_RANK[prev.status.state];
      openStates.set(pane.savedId, {
        status: better ? pane.status : prev.status,
        tabCount: (prev?.tabCount ?? 0) + 1,
        active: (prev?.active ?? false) || tab.id === activeId,
      });
    }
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
   * 창의 접속 정보를 다시 연결하거나 같은 서버로 창을 하나 더 열 때 쓸 접속 정보.
   * 저장된 비밀번호로 연 창이면 저장소에서 다시 꺼내므로, 저장소를 잠근 뒤에는 잠금을 풀어야 하고
   * 그사이 바뀐 비밀번호도 반영된다. 잠금 해제를 취소하면 `null`.
   */
  async function freshParams(pane: Pane, reason: string): Promise<ConnectParams | null> {
    const session = pane.usedSavedSecret ? sessions.find((s) => s.id === pane.savedId) : undefined;
    if (!session) return pane.session.params;
    const jump = session.jumpId ? (sessions.find((s) => s.id === session.jumpId) ?? null) : null;
    const known = await loadSavedSecrets(session, jump, reason);
    if (!known) return null;
    const { target, jump: oldJump } = pane.session.params;
    return {
      target: toTarget(session, known.target ?? targetSecret(target) ?? ""),
      jump: jump && toTarget(jump, known.jump ?? (oldJump && targetSecret(oldJump)) ?? ""),
    };
  }

  /** 끊긴 창을 다시 연결한다. */
  async function reconnect(paneId: string) {
    const pane = panes[paneId];
    if (!pane) return;
    try {
      const params = await freshParams(pane, "저장된 비밀번호로 다시 연결하려면 잠금을 해제하세요.");
      if (!params) return;
      pane.session.params = params;
    } catch (e) {
      setError(String(e));
      return;
    }
    pane.session.connect();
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

  /**
   * 새 창을 열고 접속한다. `placement`가 있으면 그 창 옆에 분할해서, 없으면 새 탭으로 연다.
   * 분할할 탭이 그사이 닫혔으면 새 탭으로 연다.
   */
  function openPane(
    params: ConnectParams,
    title: string,
    savedId: string | null,
    {
      source,
      usedSavedSecret = false,
      onConnected,
    }: { source: SavedSession; usedSavedSecret?: boolean; onConnected?: () => void },
    placement: SplitPlacement | null = null,
  ) {
    const id = crypto.randomUUID();
    if (onConnected) connectedHooks.current.set(id, onConnected);
    const session: TerminalSession = new TerminalSession(params, (status) => {
      if (status.state === "connected") {
        const hook = connectedHooks.current.get(id);
        connectedHooks.current.delete(id);
        hook?.();
      }
      // 다시 접속하면 셸이 다시 알려 줄 때까지 현재 폴더를 모른다.
      setPanes((ps) =>
        ps[id] ? { ...ps, [id]: { ...ps[id], status, ...(status.state === "connecting" ? { cwd: null } : {}) } } : ps,
      );
    });
    setPanes((ps) => ({
      ...ps,
      [id]: { id, savedId, title, session, status: { state: "connecting" }, usedSavedSecret, source, cwd: null },
    }));

    const target = placement && tabsRef.current.find((t) => t.id === placement.tabId);
    if (placement && target && paneIds(target.layout).includes(placement.paneId)) {
      setTabs((ts) =>
        ts.map((t) =>
          t.id === placement.tabId
            ? { ...t, layout: splitPane(t.layout, placement.paneId, id, placement.dir), activePaneId: id }
            : t,
        ),
      );
      setActiveId(placement.tabId);
    } else {
      const tabId = crypto.randomUUID();
      setTabs((ts) => [...ts, { id: tabId, layout: paneLayout(id), activePaneId: id, broadcast: false, broadcastExcluded: [] }]);
      setActiveId(tabId);
    }
    session.onCwd = (cwd) => {
      setPanes((ps) => (ps[id] ? { ...ps, [id]: { ...ps[id], cwd } } : ps));
      cleanupLegacyIntegration(session);
    };
    // 셸 연동이 알려 온 명령 중 성공한 것만 자주 쓰는 명령어에 더한다 (오타·실패는 빼기).
    // `tail -f`, `journalctl -f`처럼 Ctrl+C로만 끝나는 명령은 130(사용자가 중단)으로 끝나므로 성공으로 친다.
    session.onCommand = (command, exitCode) => {
      if (exitCode !== 0 && exitCode !== INTERRUPTED) return;
      const { target } = session.params;
      recordCommand(command, `${target.username}@${target.host}`).then(
        (recorded) => recorded && setCommandsVersion((v) => v + 1),
        () => {},
      );
    };
    // 터미널이 DOM에 붙어 크기가 정해진 다음 접속한다.
    requestAnimationFrame(() => session.connect());
  }

  /** 창 옆에 같은 서버로 창을 하나 더 연다 (같은 접속 정보, 새 SSH 연결). */
  async function splitFrom(tabId: string, paneId: string, dir: SplitDirection) {
    const pane = panes[paneId];
    if (!pane) return;
    try {
      const params = await freshParams(pane, "저장된 비밀번호로 창을 하나 더 열려면 잠금을 해제하세요.");
      if (!params) return;
      openPane(
        params,
        pane.title,
        pane.savedId,
        { usedSavedSecret: pane.usedSavedSecret, source: pane.source },
        { tabId, paneId, dir },
      );
    } catch (e) {
      setError(String(e));
    }
  }

  function splitActive(dir: SplitDirection) {
    if (activeTab) splitFrom(activeTab.id, activeTab.activePaneId, dir);
  }

  function disposePanes(ids: string[]) {
    for (const id of ids) {
      panesRef.current[id]?.session.dispose();
      connectedHooks.current.delete(id);
    }
    setPanes((ps) => {
      const next = { ...ps };
      for (const id of ids) delete next[id];
      return next;
    });
  }

  function closeTab(id: string) {
    const index = tabs.findIndex((t) => t.id === id);
    if (index < 0) return;
    disposePanes(paneIds(tabs[index].layout));
    const rest = tabs.filter((t) => t.id !== id);
    setTabs(rest);
    if (id === activeId) setActiveId((rest[index] ?? rest[index - 1])?.id ?? null);
  }

  /** 창 하나를 닫는다. 탭의 마지막 창이면 탭도 닫는다. */
  function closePane(paneId: string) {
    const tab = tabs.find((t) => paneIds(t.layout).includes(paneId));
    if (!tab) return;
    const layout = removePane(tab.layout, paneId);
    if (!layout) return closeTab(tab.id);
    disposePanes([paneId]);
    // 닫힌 창이 활성 창이었으면 같은 자리에 들어온 창을 활성으로 한다.
    const order = paneIds(tab.layout);
    const remaining = paneIds(layout);
    const activePaneId =
      tab.activePaneId === paneId ? remaining[Math.min(order.indexOf(paneId), remaining.length - 1)] : tab.activePaneId;
    setTabs((ts) => ts.map((t) => (t.id === tab.id ? { ...t, layout, activePaneId } : t)));
  }

  function focusPane(tabId: string, paneId: string) {
    setTabs((ts) => ts.map((t) => (t.id === tabId && t.activePaneId !== paneId ? { ...t, activePaneId: paneId } : t)));
  }

  function moveFocus(dir: Direction) {
    if (!activeTab) return;
    const next = neighborPane(activeTab.layout, activeTab.activePaneId, dir);
    if (next) focusPane(activeTab.id, next);
  }

  function resizeSplit(tabId: string, path: LayoutPath, ratio: number) {
    setTabs((ts) => ts.map((t) => (t.id === tabId ? { ...t, layout: setRatio(t.layout, path, ratio) } : t)));
  }

  function showTab(session: SavedSession) {
    // 같은 세션의 창이 여러 개면 지금 창 다음 것으로 돌아가며 이동한다.
    const own = tabs.flatMap((t) =>
      paneIds(t.layout)
        .filter((id) => panes[id]?.savedId === session.id)
        .map((paneId) => ({ tabId: t.id, paneId })),
    );
    const current = own.findIndex((o) => o.tabId === activeId && o.paneId === activeTab?.activePaneId);
    const next = own[(current + 1) % own.length];
    if (!next) return;
    setActiveId(next.tabId);
    focusPane(next.tabId, next.paneId);
  }

  function toggleFilePanel(open = !filePanel) {
    setFilePanel(open);
    writeSetting("files.open", open ? "1" : "0");
  }

  function resizeFilePanel(height: number) {
    setFilePanelHeight(height);
    writeSetting("files.height", String(Math.round(height)));
  }

  /** 파일 패널에 넘길 창 정보. 연결이 없으면 `connId`가 `null`. */
  function filePaneInfo(paneId: string): FilePaneInfo | null {
    const p = panesRef.current[paneId];
    if (!p) return null;
    const connected = p.status.state === "connected";
    return { id: p.id, title: p.title, connId: connected ? p.session.connectionId : null, cwd: connected ? p.cwd : null };
  }

  function toggleBroadcast(tabId: string) {
    setTabs((ts) => ts.map((t) => (t.id === tabId ? { ...t, broadcast: !t.broadcast, broadcastExcluded: [] } : t)));
  }

  function toggleBroadcastPane(tabId: string, paneId: string) {
    setTabs((ts) =>
      ts.map((t) => {
        if (t.id !== tabId) return t;
        const excluded = t.broadcastExcluded.includes(paneId)
          ? t.broadcastExcluded.filter((id) => id !== paneId)
          : [...t.broadcastExcluded, paneId];
        return { ...t, broadcastExcluded: excluded };
      }),
    );
  }

  // 동기 입력: 함께 받는 창이 둘 이상이면, 그중 한 창의 입력을 모두에게 보낸다.
  useEffect(() => {
    for (const t of tabs) {
      const ids = paneIds(t.layout);
      const members = t.broadcast ? ids.filter((id) => !t.broadcastExcluded.includes(id)) : [];
      for (const id of ids) {
        const session = panes[id]?.session;
        if (!session) continue;
        session.onInput =
          members.length > 1 && members.includes(id)
            ? (data) => members.forEach((m) => panesRef.current[m]?.session.send(data))
            : null;
      }
    }
  }, [tabs, panes]);

  /**
   * 셸 연동은 이제 접속할 때 셸 메모리에만 넣는다. 예전 방식으로 서버에 설치해 둔 파일
   * (`~/.ssh-project/`, 셸 설정 파일의 한 줄)이 남아 있으면 연결마다 한 번 확인해서 지운다.
   */
  const checkedConnections = useRef(new Set<string>());
  const [cleanupNotice, setCleanupNotice] = useState<string | null>(null);
  function cleanupLegacyIntegration(session: TerminalSession) {
    const connId = session.connectionId;
    if (!connId || checkedConnections.current.has(connId)) return;
    checkedConnections.current.add(connId);
    const { target } = session.params;
    cleanupIntegration(connId).then(
      (removed) =>
        removed.length > 0 &&
        setCleanupNotice(`${target.username}@${target.host}에 남아 있던 예전 셸 연동 파일을 지웠습니다: ${removed.join(", ")}`),
      () => {},
    );
  }

  function changeFontSize(next: number) {
    updateTerminalSettings({ fontSize: next });
    setFontToast(terminalSettings().fontSize);
    clearTimeout(fontToastTimer.current);
    fontToastTimer.current = setTimeout(() => setFontToast(null), 900);
  }

  /** 자주 쓰는 명령을 활성 창에 넣는다. 여러 줄도 실행되지 않도록 붙여넣기로 보낸다. */
  function insertCommand(command: string, run: boolean) {
    const pane = activePane;
    if (!pane || pane.status.state !== "connected") return;
    pane.session.term.paste(command);
    // 사용자가 친 것처럼 보내서 동기 입력 중이면 다른 창에도 간다.
    if (run) pane.session.term.input("\r");
    pane.session.focus();
  }

  // 웹뷰 기본 우클릭 메뉴에는 "새로 고침"이 있어 같은 문제가 생긴다. 입력 칸·편집기(복사·붙여넣기)에서만 둔다.
  useEffect(() => {
    const onMenu = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      const editable =
        target?.closest("input, textarea, [contenteditable='true']") && !target.closest(".xterm");
      if (!editable) e.preventDefault();
    };
    window.addEventListener("contextmenu", onMenu);
    return () => window.removeEventListener("contextmenu", onMenu);
  }, []);

  // Ctrl+휠로 글꼴 크기를 바꾼다 (터미널 위에서만).
  useEffect(() => {
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey || !(e.target as Element | null)?.closest?.(".pane-root")) return;
      e.preventDefault();
      changeFontSize(terminalSettings().fontSize + (e.deltaY < 0 ? 1 : -1));
    };
    window.addEventListener("wheel", onWheel, { passive: false });
    return () => window.removeEventListener("wheel", onWheel);
  }, []);

  // 분할 창 단축키 (Windows Terminal과 같다). 터미널보다 먼저 받도록 캡처 단계에서 듣는다.
  const shortcutRef = useRef<(e: KeyboardEvent) => boolean>(() => false);
  shortcutRef.current = (e) => {
    // 대화상자가 떠 있으면 무시한다.
    if (document.querySelector(".modal")) return false;
    // 글꼴 단축키는 터미널(또는 아무 입력 칸도 아닌 곳)에서만. 입력 칸의 Ctrl+-는 그대로 둔다.
    const inTerminal = () => {
      const el = document.activeElement;
      return !el || el === document.body || el.classList.contains("xterm-helper-textarea") || !el.matches("input, textarea, select");
    };
    const only = (alt: boolean, shift: boolean, ctrl: boolean) =>
      e.altKey === alt && e.shiftKey === shift && e.ctrlKey === ctrl && !e.metaKey;
    const arrows: Record<string, Direction> = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down" };
    if (only(true, true, false) && (e.code === "Equal" || e.code === "Minus")) {
      splitActive(e.code === "Equal" ? "row" : "column");
    } else if (only(false, true, true) && e.code === "KeyW" && activePane) {
      closePane(activePane.id);
    } else if (only(true, false, false) && arrows[e.key] && activeTab) {
      moveFocus(arrows[e.key]);
    } else if (only(true, true, false) && e.code === "KeyI" && activeTab && paneIds(activeTab.layout).length > 1) {
      toggleBroadcast(activeTab.id);
    } else if (only(true, true, false) && e.code === "KeyF") {
      toggleFilePanel();
    } else if (only(false, true, true) && e.code === "KeyF" && activePane) {
      setSearchOpen(true);
    } else if (only(false, false, true) && ["Equal", "Minus", "Digit0", "NumpadAdd", "NumpadSubtract", "Numpad0"].includes(e.code) && inTerminal()) {
      const size = terminalSettings().fontSize;
      changeFontSize(e.code.endsWith("0") ? FONT_DEFAULT : e.code === "Equal" || e.code === "NumpadAdd" ? size + 1 : size - 1);
    } else {
      return false;
    }
    return true;
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // 웹뷰 새로 고침(F5, Ctrl+R)은 앱 화면을 처음부터 다시 그려 열린 창이 모두 닫히므로 막는다.
      // 기본 동작만 막고 이벤트는 그대로 두어, 파일 목록의 F5(새로 고침)와 터미널 프로그램은 F5를 받는다.
      if (e.key === "F5" || ((e.ctrlKey || e.metaKey) && e.code === "KeyR" && !e.altKey)) {
        e.preventDefault();
        return;
      }
      if (shortcutRef.current(e)) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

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
  async function connectTo(session: SavedSession, entered = "", split = false) {
    setError(null);
    // 분할로 열 때는 누른 시점의 활성 창 옆에 연다.
    const placement: SplitPlacement | null =
      split && activeTab ? { tabId: activeTab.id, paneId: activeTab.activePaneId, dir: "row" } : null;
    const title = session.name || `${session.username}@${session.host}`;
    try {
      const prepared = await prepareConnect(session, `${title} 접속`, entered);
      if (!prepared) return;
      const { params, toStore, usedSavedSecret } = prepared;
      const savedId = session.id || null;
      openPane(
        params,
        title,
        savedId,
        { usedSavedSecret, source: session, onConnected: toStore.length > 0 ? () => storeSecrets(toStore) : undefined },
        placement,
      );
      if (savedId) touchSession(savedId).then(reload, () => {});
    } catch (e) {
      setError(String(e));
    }
  }

  /**
   * 열린 창의 연결 정보를 바꿔 그 창에서 다시 접속한다. 연결되어 있으면 끊고 다시 접속한다.
   * 그사이 창이 닫혔으면 새 탭으로 연다.
   */
  async function retargetPane(paneId: string, session: SavedSession, entered: string) {
    setError(null);
    const title = session.name || `${session.username}@${session.host}`;
    try {
      const prepared = await prepareConnect(session, `${title} 접속`, entered);
      if (!prepared) return;
      const { params, toStore, usedSavedSecret } = prepared;
      const savedId = session.id || null;
      const onConnected = toStore.length > 0 ? () => storeSecrets(toStore) : undefined;
      const pane = panesRef.current[paneId];
      if (!pane) {
        openPane(params, title, savedId, { usedSavedSecret, source: session, onConnected });
      } else {
        if (onConnected) connectedHooks.current.set(paneId, onConnected);
        else connectedHooks.current.delete(paneId);
        pane.session.params = params;
        setPanes((ps) =>
          ps[paneId] ? { ...ps, [paneId]: { ...ps[paneId], title, savedId, usedSavedSecret, source: session } } : ps,
        );
        pane.session.connect();
      }
      if (savedId) touchSession(savedId).then(reload, () => {});
    } catch (e) {
      setError(String(e));
    }
  }

  /** 창의 연결 정보 입력 창을 연다. 저장된 세션이면 세션 편집, 아니면 빠른 접속 입력값을 채워서. */
  function editConnection(paneId: string) {
    const pane = panes[paneId];
    if (!pane) return;
    const saved = pane.savedId ? sessions.find((s) => s.id === pane.savedId) : undefined;
    if (saved) {
      setForm({ mode: "edit", initial: saved, paneId });
    } else {
      setForm({
        mode: "quick",
        initial: { ...pane.source, id: "", hasSecret: false },
        paneId,
        initialSecret: targetSecret(pane.session.params.target) ?? "",
      });
    }
  }

  /** 탭이나 창 머리줄의 우클릭 메뉴 항목. */
  function paneMenu(tabId: string, paneId: string): MenuEntry[] {
    const tab = tabs.find((t) => t.id === tabId);
    const pane = panes[paneId];
    if (!tab || !pane) return [];
    const several = paneIds(tab.layout).length > 1;
    return [
      { label: "연결 정보 수정...", onSelect: () => editConnection(paneId) },
      { label: "다시 연결", onSelect: () => reconnect(paneId) },
      null,
      { label: "오른쪽으로 분할", shortcut: "Alt+Shift+=", onSelect: () => splitFrom(tabId, paneId, "row") },
      { label: "아래로 분할", shortcut: "Alt+Shift+-", onSelect: () => splitFrom(tabId, paneId, "column") },
      null,
      ...(several ? [{ label: "창 닫기", shortcut: "Ctrl+Shift+W", onSelect: () => closePane(paneId) }] : []),
      { label: "탭 닫기", onSelect: () => closeTab(tabId) },
      null,
      {
        label: filePanel ? "파일 패널 닫기" : "파일 패널 열기",
        shortcut: "Alt+Shift+F",
        onSelect: () => {
          focusPane(tabId, paneId);
          toggleFilePanel();
        },
      },
    ];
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
    const paneId = form?.paneId;
    const connect = (s: SavedSession) => (paneId ? retargetPane(paneId, s, entered) : connectTo(s, entered));
    if (action === "connect") {
      setForm(null);
      await connect({ ...session, id: "", hasSecret: false });
      return;
    }
    const saved = await persistSession(session, secret);
    setForm(null);
    reload();
    if (action === "saveAndConnect") await connect(saved);
  }

  async function remove(session: SavedSession) {
    try {
      await deleteSession(session.id);
    } catch (e) {
      setError(String(e));
    }
    // 열린 창은 그대로 두되, 더 이상 저장된 세션과 연결되지 않는다.
    setPanes((ps) =>
      Object.fromEntries(
        Object.entries(ps).map(([id, p]) => [id, p.savedId === session.id ? { ...p, savedId: null } : p]),
      ),
    );
    reload();
  }

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="sidebar-scroll">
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
          <button type="button" className="sidebar-tool-button" onClick={() => setHostKeyManager(true)}>
            <ShieldIcon />
            호스트 키 관리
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
            onSplit={activeTab ? (s) => connectTo(s, "", true) : undefined}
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
        </div>
        <CommandSheet
          version={commandsVersion}
          target={activePane && activePane.status.state === "connected" ? activePane.title : null}
          onInsert={(command) => insertCommand(command, false)}
          onRun={(command) => insertCommand(command, true)}
        />
      </aside>

      <main className="workspace">
        {activeTab && activePane ? (
          <>
            <TerminalTabs
              tabs={tabs.map((t) => {
                const pane = panes[t.activePaneId];
                const count = paneIds(t.layout).length;
                return {
                  id: t.id,
                  title: count > 1 ? `${pane?.title ?? ""} +${count - 1}` : (pane?.title ?? ""),
                  tooltip: pane ? address(pane.session.params) : "",
                  status: pane?.status ?? { state: "closed", exitStatus: null, error: null },
                  broadcast: t.broadcast && count > 1,
                };
              })}
              activeId={activeId}
              onSelect={setActiveId}
              onClose={closeTab}
              onContextMenu={(tabId, x, y) => {
                const tab = tabs.find((t) => t.id === tabId);
                if (tab) setMenu({ x, y, tabId, paneId: tab.activePaneId });
              }}
              actions={
                <>
                  <button
                    type="button"
                    className={`tab-action ${activeTab.broadcast ? "on" : ""}`}
                    onClick={() => toggleBroadcast(activeTab.id)}
                    disabled={paneIds(activeTab.layout).length < 2}
                    aria-pressed={activeTab.broadcast}
                    title={
                      paneIds(activeTab.layout).length < 2
                        ? "동기 입력 · 창을 분할하면 쓸 수 있습니다"
                        : `동기 입력 ${activeTab.broadcast ? "끄기" : "켜기"} (Alt+Shift+I) · 이 탭의 모든 창에 같은 내용을 입력`
                    }
                  >
                    <BroadcastIcon />
                  </button>
                  <button
                    type="button"
                    className={`tab-action ${filePanel ? "on files" : ""}`}
                    onClick={() => toggleFilePanel()}
                    aria-pressed={filePanel}
                    title={`파일 패널 ${filePanel ? "닫기" : "열기"} (Alt+Shift+F) · 이 창의 서버와 내 PC 사이 파일 전송`}
                  >
                    <FilesIcon />
                  </button>
                  <ViewMenu onSearch={() => setSearchOpen(true)} />
                  <span className="tab-action-separator" />
                  <button
                    type="button"
                    className="tab-action"
                    onClick={() => splitActive("row")}
                    title="오른쪽으로 분할 (Alt+Shift+=) · 같은 서버에 하나 더 접속"
                  >
                    <SplitIcon dir="row" />
                  </button>
                  <button
                    type="button"
                    className="tab-action"
                    onClick={() => splitActive("column")}
                    title="아래로 분할 (Alt+Shift+-) · 같은 서버에 하나 더 접속"
                  >
                    <SplitIcon dir="column" />
                  </button>
                </>
              }
            />
            {searchOpen && (
              <TerminalSearch key={activePane.id} session={activePane.session} onClose={() => setSearchOpen(false)} />
            )}
            {fontToast !== null && <div className="font-toast">글꼴 {fontToast}</div>}
            {cleanupNotice && (
              <div className="app-toast" role="status">
                <span>{cleanupNotice}</span>
                <button type="button" className="secondary" onClick={() => setCleanupNotice(null)}>
                  닫기
                </button>
              </div>
            )}
            <PaneLayoutView
              key={activeTab.id}
              layout={activeTab.layout}
              panes={
                new Map(
                  paneIds(activeTab.layout)
                    .filter((id) => panes[id])
                    .map((id) => {
                      const p = panes[id];
                      return [
                        id,
                        {
                          id,
                          title: p.title,
                          tooltip: address(p.session.params),
                          session: p.session,
                          status: p.status,
                          // 저장된 비밀번호로 인증하다 실패했을 때만 안내한다.
                          errorHint:
                            p.usedSavedSecret && p.status.state === "closed" && /인증 실패/.test(p.status.error ?? "")
                              ? "저장된 비밀번호가 바뀌었다면 세션 편집에서 다시 입력하세요."
                            : undefined,
                          broadcast:
                            activeTab.broadcast && paneIds(activeTab.layout).length > 1
                              ? !activeTab.broadcastExcluded.includes(id)
                              : undefined,
                        },
                      ];
                    }),
                )
              }
              activePaneId={activeTab.activePaneId}
              onFocusPane={(id) => focusPane(activeTab.id, id)}
              onClosePane={closePane}
              onReconnect={reconnect}
              onToggleBroadcast={(id) => toggleBroadcastPane(activeTab.id, id)}
              onEditConnection={editConnection}
              onPaneMenu={(paneId, x, y) => setMenu({ x, y, tabId: activeTab.id, paneId })}
              onResize={(path, ratio) => resizeSplit(activeTab.id, path, ratio)}
            />
          </>
        ) : (
          <div className="empty">
            <p>열린 세션이 없습니다.</p>
            <p className="hint">왼쪽 목록에서 세션을 더블클릭하거나 "빠른 접속"을 누르세요.</p>
          </div>
        )}
        {filePanel && (
          <FilePanel
            pane={activePane ? filePaneInfo(activePane.id) : null}
            paneInfo={filePaneInfo}
            height={filePanelHeight}
            onResize={resizeFilePanel}
            onClose={() => toggleFilePanel(false)}
          />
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
      {hostKeyManager && <KnownHostsManager sessions={sessions} onClose={() => setHostKeyManager(false)} />}
      {form && (
        <SessionEditor
          mode={form.mode}
          initial={form.initial}
          sessions={sessions}
          keys={keys}
          onSubmit={submitSessionForm}
          onClose={() => setForm(null)}
          reconnect={!!form.paneId}
          initialSecret={form.initialSecret}
        />
      )}
      {menu && <ContextMenu x={menu.x} y={menu.y} items={paneMenu(menu.tabId, menu.paneId)} onClose={closeMenu} />}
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
      {hostKeyPrompts.length > 0 && (
        <HostKeyDialog
          key={hostKeyPrompts[0].issue.fingerprint}
          issue={hostKeyPrompts[0].issue}
          onAnswer={hostKeyPrompts[0].answer}
        />
      )}
    </div>
  );
}

export default App;
