import { type PointerEvent as ReactPointerEvent, useCallback, useEffect, useRef, useState } from "react";

import { ContextMenu, type MenuEntry } from "./components/common/ContextMenu";
import { HelpDialog } from "./components/common/HelpDialog";
import { type UpdateView, UpdateDialog } from "./components/common/UpdateDialog";
import { checkUpdate, checkUpdateOnStart } from "./lib/updater";
import { getVersion } from "@tauri-apps/api/app";
import { ShortcutsDialog } from "./components/common/ShortcutsDialog";
import {
  BroadcastIcon,
  CommandsIcon,
  FilesIcon,
  FloatIcon,
  KeyIcon,
  HelpIcon,
  KeyboardIcon,
  PopoutIcon,
  ShieldIcon,
  SidebarIcon,
  TileIcon,
  UserIcon,
} from "./components/common/icons";
import { CredentialManager } from "./components/credentials/CredentialManager";
import type { CredentialFormResult } from "./components/credentials/CredentialEditor";
import {
  type Credential,
  credentialFromSession,
  deleteCredential,
  getCredentialSecret,
  listCredentials,
  saveCredential,
  setCredentialSecret,
  setCredentialSessions,
} from "./lib/credentials";
import { type Rect as ScreenRect, fitWindow, windowsLayout } from "./lib/windowPlacement";
import { CommandSheet } from "./components/commands/CommandSheet";
import { type FilePaneInfo, FilePanel } from "./components/files/FilePanel";
import { TerminalSearch } from "./components/terminal/TerminalSearch";
import { type DragSource, type DropTarget, useDockDrag } from "./components/terminal/useDockDrag";
import { ViewMenu } from "./components/terminal/ViewMenu";
import { availableMonitors } from "@tauri-apps/api/window";
import { WebviewWindow, getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { recordCommand } from "./lib/commands";
import {
  type PopoutPaneSpec,
  type PopoutSpec,
  TO_MAIN,
  type ToMain,
  type ToPopout,
  listenHere,
  loadPopoutPlace,
  popoutLabel,
  popoutTabLabel,
  popoutUrl,
  requestSnapshot,
  sendToPopout,
} from "./lib/popout";
import { cleanupIntegration } from "./lib/files";
import { FONT_DEFAULT, onTerminalSettings, terminalSettings, updateTerminalSettings } from "./lib/terminalSettings";
import { cleanupLogs, forgetLog } from "./lib/sessionLog";
import { type AttemptOutcome, AutoReconnect } from "./lib/autoReconnect";
import { HostKeyDialog } from "./components/hostkeys/HostKeyDialog";
import { KnownHostsManager } from "./components/hostkeys/KnownHostsManager";
import { KeyManager } from "./components/keys/KeyManager";
import { SecretPrompt } from "./components/sessions/SecretPrompt";
import { AuthPromptDialog } from "./components/sessions/AuthPromptDialog";
import { SshConfigImport } from "./components/sessions/SshConfigImport";
import type { ImportSource } from "./lib/sshConfig";
import {
  type SecretChange,
  SessionEditor,
  type SessionFormResult,
  emptySession,
} from "./components/sessions/SessionEditor";
import { type OpenState, SessionList } from "./components/sessions/SessionList";
import { SplitIcon } from "./components/common/icons";
import { type FloatRect, FloatingPane } from "./components/terminal/FloatingPane";
import { type PaneInfo, PaneLayoutView } from "./components/terminal/PaneLayoutView";
import { TerminalTabs } from "./components/terminal/TerminalTabs";
import { VaultBar } from "./components/vault/VaultBar";
import { VaultDialog, type VaultDialogMode } from "./components/vault/VaultDialog";
import {
  type SavedSession,
  type SecretRequest,
  type Secrets,
  createGroup,
  deleteGroup,
  deleteSession,
  jumpChain,
  jumpRole,
  listGroups,
  listSessions,
  moveSessions,
  renameGroup,
  saveSession,
  secretRequests,
  targetSecret,
  toTarget,
  setSessionFavorite,
  touchSession,
} from "./lib/sessions";
import { type HostKeyIssue, setHostKeyConfirmer } from "./lib/hostKeys";
import { type DeploySource, type KeyInfo, deployKey, listKeys, undeployKey } from "./lib/keys";
import { rememberQuick } from "./lib/quickHistory";
import type { AgentKey } from "./lib/agent";
import {
  type Direction,
  type DropSide,
  type Layout,
  type LayoutPath,
  type PanePlace,
  type SplitDirection,
  gridLayout,
  insertBeside,
  neighborPane,
  paneIds,
  paneLayout,
  placeOf,
  removePane,
  setRatio,
  splitPane,
} from "./lib/paneLayout";
import type { ConnectParams } from "./lib/ssh";
import { sanitizePaste } from "./lib/pasteGuard";
import { PasteConfirmDialog } from "./components/terminal/PasteConfirmDialog";
import { TunnelDialog } from "./components/tunnels/TunnelDialog";
import { type SessionStatus, TerminalSession } from "./lib/terminalSession";
import type { TunnelSpec } from "./lib/tunnels";
import {
  type VaultStatus,
  getSessionSecret,
  setSessionSecret,
  vaultLock,
  vaultSetRemember,
  vaultStatus,
} from "./lib/vault";
import "./App.css";
import { language, setLanguage, tr } from "./lib/i18n";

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
  /** 탭을 통째로 앱 밖의 창으로 띄웠다. 탭 줄에는 남고, 앱 안에는 그 안내만 보여 준다. */
  popout?: boolean;
}

/** 작업 영역 위에 떠 있는 창. 탭에서 떼어 낸 것이라 원래 자리를 기억해 둔다. */
interface FloatState {
  paneId: string;
  rect: FloatRect;
  /** 겹쳤을 때 위에 그릴 순서. */
  z: number;
  /** 앱 밖의 별도 창으로 띄웠다 (앱 안에는 그리지 않는다). */
  popout?: boolean;
  origin: {
    tabId: string;
    /** 탭이 통째로 없어졌을 때 다시 만들 자리. */
    tabIndex: number;
    /** 분할 안의 자리. 탭에 그 창뿐이었으면 `null`. */
    place: PanePlace | null;
  };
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

/** 왼쪽 패널 폭 (px): 기본값과 끌어서 바꿀 수 있는 범위. 오른쪽에 터미널 자리를 남긴다. */
const SIDEBAR_WIDTH = 260;
const SIDEBAR_MIN = 220;
const SIDEBAR_MAX = 560;

function clampSidebarWidth(width: number) {
  const max = Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, window.innerWidth - 420));
  return Math.round(Math.max(SIDEBAR_MIN, Math.min(max, width)));
}

function writeSetting(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // 저장하지 못해도 이번 실행 동안은 유지된다.
  }
}

function address({ target, jumps }: ConnectParams) {
  return [target, ...[...jumps].reverse()].map((t) => `${t.username}@${t.host}:${t.port}`).join(" ← ");
}

function App() {
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [panes, setPanes] = useState<Record<string, Pane>>({});
  const [activeId, setActiveId] = useState<string | null>(null);
  /** 떠 있는 창들. 탭 배치에서 빠져 있다. */
  const [floats, setFloats] = useState<FloatState[]>([]);
  const floatsRef = useRef(floats);
  floatsRef.current = floats;
  /** 키보드 입력을 받는 떠 있는 창. 탭의 창을 누르면 `null`. */
  const [focusedFloat, setFocusedFloat] = useState<string | null>(null);
  const floatZ = useRef(0);
  // 앱 창을 줄이면 떠 있는 창이 화면 밖으로 나가지 않게 당겨 온다.
  useEffect(() => {
    const onResize = () =>
      setFloats((fs) =>
        fs.map((f) => {
          const w = Math.min(f.rect.w, window.innerWidth);
          const h = Math.min(f.rect.h, window.innerHeight);
          const x = Math.max(0, Math.min(f.rect.x, window.innerWidth - w));
          const y = Math.max(0, Math.min(f.rect.y, window.innerHeight - h));
          return x === f.rect.x && y === f.rect.y && w === f.rect.w && h === f.rect.h ? f : { ...f, rect: { x, y, w, h } };
        }),
      );
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const activeTab = tabs.find((t) => t.id === activeId) ?? null;
  // 떠 있는 창을 눌러 두었으면 그 창이, 아니면 보고 있는 탭의 활성 창이 명령·검색·파일 패널의 대상이다.
  const activePane =
    (focusedFloat ? panes[focusedFloat] : undefined) ?? (activeTab ? (panes[activeTab.activePaneId] ?? null) : null);
  // 비밀번호 입력처럼 기다린 뒤에 창을 열 때는 그사이 바뀐 최신 상태를 봐야 한다.
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const panesRef = useRef(panes);
  panesRef.current = panes;

  const [sessions, setSessions] = useState<SavedSession[]>([]);
  /** 세션 폴더 (빈 폴더 포함). */
  const [groups, setGroups] = useState<string[]>([]);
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
  /** 포트 포워딩 창을 연 창(pane) ID. */
  const [tunnelPaneId, setTunnelPaneId] = useState<string | null>(null);
  /** 탭·창 머리줄의 우클릭 메뉴. */
  const [menu, setMenu] = useState<{ x: number; y: number; tabId: string; paneId: string } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  /** 창이 접속에 성공하면 한 번 실행할 일 (입력한 비밀번호 저장). */
  const connectedHooks = useRef(new Map<string, () => void>());
  /** 연결이 끊겨 자동으로 다시 연결하는 중인 창. */
  const reconnectors = useRef(new Map<string, AutoReconnect>());
  const [pending, setPending] = useState<PendingSecrets | null>(null);
  const [keys, setKeys] = useState<KeyInfo[]>([]);
  const [keyManager, setKeyManager] = useState(false);
  /** 계정 관리 창. */
  const [credentialManager, setCredentialManager] = useState(false);
  const [credentials, setCredentials] = useState<Credential[]>([]);
  const [hostKeyManager, setHostKeyManager] = useState(false);
  /** 자주 쓰는 명령어가 새로 기록되면 늘어난다 (시트가 목록을 다시 읽는다). */
  const [commandsVersion, setCommandsVersion] = useState(0);
  /** 활성 창의 터미널 찾기 막대. */
  const [searchOpen, setSearchOpen] = useState(false);
  /** 단축키 목록 창 (F1). */
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  /** 도움말 창. */
  const [helpOpen, setHelpOpen] = useState(false);
  const [updateView, setUpdateView] = useState<UpdateView | null>(null);
  /** 세션 가져오기 창: 어디서 가져오는지. */
  const [importSource, setImportSource] = useState<ImportSource | null>(null);
  /** 글꼴 크기를 바꿨을 때 잠깐 보여 준다. */
  const [fontToast, setFontToast] = useState<number | null>(null);
  const fontToastTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** 왼쪽 패널 (세션 목록·자주 쓰는 명령어). 열림 여부는 기억해 둔다. */
  const [sidebarOpen, setSidebarOpen] = useState(() => readSetting("sidebar.open") !== "0");
  const [sidebarWidth, setSidebarWidth] = useState(() => clampSidebarWidth(Number(readSetting("sidebar.width")) || SIDEBAR_WIDTH));
  /** 왼쪽 패널 아래의 자주 쓰는 명령어. 프로그램을 켤 때는 항상 접혀 있다. */
  const [commandsOpen, setCommandsOpen] = useState(false);
  /** 터미널 아래의 파일 패널 (내 PC / 서버 파일). 열림 여부와 높이는 기억해 둔다. */
  const [filePanel, setFilePanel] = useState(() => readSetting("files.open") === "1");
  const [filePanelHeight, setFilePanelHeight] = useState(() => Number(readSetting("files.height")) || 320);
  /** 확인을 기다리는 호스트 키. 여러 서버가 동시에 물으면 차례로 보여 준다. */
  const [hostKeyPrompts, setHostKeyPrompts] = useState<{ issue: HostKeyIssue; answer: (trust: boolean) => void }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [vault, setVault] = useState<VaultStatus | null>(null);
  const [vaultPrompt, setVaultPrompt] = useState<VaultPrompt | null>(null);

  // 세션과 계정은 서로 걸려 있어(계정을 쓰는 세션) 함께 읽는다.
  const reload = useCallback(() => {
    listSessions()
      .then(setSessions)
      .catch((e) => setError(String(e)));
    listGroups()
      .then(setGroups)
      .catch((e) => setError(String(e)));
    listCredentials()
      .then(setCredentials)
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
          bringMainForward();
        }),
    );
    return () => setHostKeyConfirmer(null);
  }, []);

  // 저장된 세션별로 열린 창 상태를 요약한다 (떠 있는 창 포함).
  const openStates = new Map<string, OpenState>();
  const openPlaces = [
    ...tabs.flatMap((tab) => paneIds(tab.layout).map((paneId) => ({ paneId, active: tab.id === activeId }))),
    ...floats.map((f) => ({ paneId: f.paneId, active: true })),
  ];
  for (const { paneId, active } of openPlaces) {
    const pane = panes[paneId];
    if (!pane?.savedId) continue;
    const prev = openStates.get(pane.savedId);
    const better = !prev || STATUS_RANK[pane.status.state] > STATUS_RANK[prev.status.state];
    openStates.set(pane.savedId, {
      status: better ? pane.status : prev.status,
      tabCount: (prev?.tabCount ?? 0) + 1,
      active: (prev?.active ?? false) || active,
    });
  }

  function openVaultDialog(mode: VaultDialogMode, reason?: string) {
    bringMainForward();
    return new Promise<boolean>((resolve) => setVaultPrompt({ mode, reason, resolve }));
  }

  /** 띄운 창에서 다시 연결하다가 이 창이 물어볼 것(잠금 해제, 호스트 키)이 생기면 이 창을 앞으로 가져온다. */
  function bringMainForward() {
    if (!floatsRef.current.some((f) => f.popout) && !tabsRef.current.some((t) => t.popout)) return;
    const win = getCurrentWebviewWindow();
    void win
      .unminimize()
      .then(() => win.setFocus())
      .catch(() => {});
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

  /** 저장된 세션(과 점프 서버들)의 비밀 정보를 저장소에서 꺼낸다. 잠금 해제를 취소하면 `null`. */
  async function loadSavedSecrets(session: SavedSession, jumps: SavedSession[], reason: string) {
    const known: Secrets = {};
    const withSaved = [["target", session] as const, ...jumps.map((s, i) => [jumpRole(i), s] as const)].filter(
      ([, s]) => s.hasSecret,
    );
    if (withSaved.length === 0) return known;
    if (!(await requestUnlock(reason))) return null;
    // 저장된 세션은 세션 ID로 꺼낸다 (계정을 쓰면 계정 값이 온다). 빠른 접속에서 계정을 골랐으면 계정에서 꺼낸다.
    for (const [role, s] of withSaved) {
      known[role] = s.id ? await getSessionSecret(s.id) : s.credentialId ? await getCredentialSecret(s.credentialId) : null;
    }
    return known;
  }

  /**
   * 창의 접속 정보를 다시 연결하거나 같은 서버로 창을 하나 더 열 때 쓸 접속 정보.
   * 저장된 비밀번호로 연 창이면 저장소에서 다시 꺼내므로, 저장소를 잠근 뒤에는 잠금을 풀어야 하고
   * 그사이 바뀐 비밀번호도 반영된다. 잠금 해제를 취소하면 `null`.
   */
  async function freshParams(pane: Pane, reason: string): Promise<ConnectParams | null> {
    // 세션에서 터널을 고쳤으면 다시 연결할 때 반영한다.
    const saved = pane.savedId ? sessions.find((s) => s.id === pane.savedId) : undefined;
    const tunnels = saved?.tunnels ?? pane.session.params.tunnels;
    const session = pane.usedSavedSecret ? saved : undefined;
    if (!session) return { ...pane.session.params, tunnels };
    const jumps = jumpChain(session, sessions);
    const known = await loadSavedSecrets(session, jumps, reason);
    if (!known) return null;
    const { target, jumps: oldJumps } = pane.session.params;
    // 저장되지 않은 비밀번호는 지난번에 입력한 값을 쓴다. 경로가 바뀌었으면 같은 서버의 값만 쓴다.
    const previous = (s: SavedSession) => {
      const old = oldJumps.find((t) => t.host === s.host && t.port === s.port && t.username === s.username);
      return (old && targetSecret(old)) ?? "";
    };
    return {
      target: toTarget(session, known.target ?? targetSecret(target) ?? ""),
      jumps: jumps.map((s, i) => toTarget(s, known[jumpRole(i)] ?? previous(s))),
      tunnels,
    };
  }

  /** 끊긴 창을 다시 연결한다. */
  async function reconnect(paneId: string) {
    const pane = panesRef.current[paneId];
    if (!pane) return;
    stopAutoReconnect(paneId);
    try {
      const params = await freshParams(pane, tr("저장된 비밀번호로 다시 연결하려면 잠금을 해제하세요."));
      if (!params) return;
      pane.session.params = params;
    } catch (e) {
      setError(String(e));
      return;
    }
    connectPane(pane);
  }

  /**
   * 창을 (다시) 접속한다. 앱 밖으로 띄운 창이면 그 창이 새 연결을 넘겨받을 때까지
   * 접속 안내와 서버 출력을 그 창으로 보낸다.
   */
  function connectPane(pane: Pane, { auto = false }: { auto?: boolean } = {}) {
    const paneId = pane.id;
    if (!auto) stopAutoReconnect(paneId);
    if (popoutWindowOf(paneId)) {
      pane.session.outputHook = (data) =>
        void toPopout({ paneId, type: "output", data: typeof data === "string" ? data : Array.from(data) });
    } else {
      pane.session.outputHook = null;
    }
    return pane.session.connect({ auto });
  }

  /**
   * 연결이 끊긴 창을 잠시 뒤부터 다시 연결한다. 아무것도 묻지 않으므로, 저장소 잠금을 풀거나
   * 인증 코드를 넣어야 하면 그만두고 그 창에 알린다 (다시 연결을 누르면 그때 묻는다).
   */
  function startAutoReconnect(paneId: string) {
    if (!terminalSettings().autoReconnect || reconnectors.current.has(paneId)) return;
    const reconnector = new AutoReconnect({
      attempt: () => autoReconnectOnce(paneId),
      report: (retry, error) => {
        if (!retry && reconnectors.current.get(paneId) === reconnector) reconnectors.current.delete(paneId);
        panesRef.current[paneId]?.session.setRetry(
          retry,
          error === undefined ? undefined : tr("자동으로 다시 연결하지 못했습니다: {{error}}", { error }),
        );
      },
    });
    reconnectors.current.set(paneId, reconnector);
  }

  async function autoReconnectOnce(paneId: string): Promise<AttemptOutcome> {
    const pane = panesRef.current[paneId];
    if (!pane) return { ok: false, error: "", retryable: false };
    if (pane.usedSavedSecret && !(await vaultStatus()).unlocked) {
      return { ok: false, stop: tr("비밀번호 저장소가 잠겨 있습니다. 다시 연결을 누르면 잠금을 풀고 접속합니다.") };
    }
    const params = await freshParams(pane, tr("저장된 비밀번호로 다시 연결하려면 잠금을 해제하세요."));
    if (!params) return { ok: false, stop: tr("비밀번호 저장소가 잠겨 있습니다. 다시 연결을 누르면 잠금을 풀고 접속합니다.") };
    pane.session.params = params;
    return connectPane(pane, { auto: true });
  }

  /** 자동 재접속을 알리지 않고 멈춘다 (창을 닫았거나 직접 다시 연결할 때). */
  function stopAutoReconnect(paneId: string) {
    reconnectors.current.get(paneId)?.dispose();
    reconnectors.current.delete(paneId);
  }

  /** 자동 재접속을 그만두고 끊긴 채로 둔다. */
  function cancelAutoReconnect(paneId: string) {
    reconnectors.current.get(paneId)?.cancel();
  }

  // 앱을 켤 때 하루 한 번 새 버전을 확인한다 (도움말에서 끌 수 있다). 있을 때만 알린다.
  useEffect(() => {
    checkUpdateOnStart().then((update) => update && setUpdateView({ state: "available", update }));
  }, []);

  /** 도움말의 "업데이트 확인": 결과를 모두 보여 준다. */
  async function checkUpdateNow() {
    setUpdateView({ state: "checking" });
    try {
      const update = await checkUpdate();
      setUpdateView(update ? { state: "available", update } : { state: "latest", version: await getVersion() });
    } catch (e) {
      setUpdateView({ state: "error", error: String(e) });
    }
  }

  // 앱을 켤 때 보관 기간이 지난 세션 로그를 지운다 (보기 메뉴에서 켠 경우만).
  useEffect(() => {
    const { logDir, logKeepDays } = terminalSettings();
    if (logKeepDays > 0) cleanupLogs(logDir, logKeepDays).catch(() => {});
  }, []);

  // 설정에서 자동 재접속을 끄면 진행 중인 것도 그만둔다.
  useEffect(
    () =>
      onTerminalSettings((s) => {
        if (s.autoReconnect) return;
        for (const reconnector of [...reconnectors.current.values()]) reconnector.cancel();
      }),
    [],
  );

  /**
   * 접속에 성공한 뒤 입력했던 비밀 정보를 저장한다.
   * 이어서 세션 설정(인증 방식)을 바꿀 때는 저장이 끝난 뒤에 바꾸도록 기다려야 한다.
   * 그렇지 않으면 바뀐 인증 방식에 이전 비밀번호가 저장될 수 있다.
   */
  async function storeSecrets(list: SecretsToStore) {
    try {
      await Promise.all(list.map(([id, secret]) => setSessionSecret(id, secret)));
    } catch (e) {
      setError(tr("비밀번호 저장 실패: {{e}}", { e }));
    }
    reload();
  }

  /** 저장할 비밀 정보가 있으면 잠금을 풀고 저장할 목록을 돌려준다. 취소하면 빈 목록. */
  async function prepareSecretsToStore(list: SecretsToStore): Promise<SecretsToStore> {
    if (list.length === 0) return [];
    const ok = await requestUnlock(
      tr("입력한 값을 저장하려면 비밀번호 저장소 잠금을 해제하세요. 취소하면 저장하지 않고 접속합니다."),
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
        recordConnected(id);
      }
      // 다시 접속하면 셸이 다시 알려 줄 때까지 현재 폴더를 모른다 (자동 재접속은 끊긴 채로 접속한다).
      const forget = status.state === "connecting" || (status.state === "closed" && status.lost);
      setPanes((ps) => (ps[id] ? { ...ps, [id]: { ...ps[id], status, ...(forget ? { cwd: null } : {}) } } : ps));
      // 앱 밖으로 띄운 창이면 그 창에도 알린다 (연결 종료 알림은 이 창으로만 온다).
      // 다시 연결되면 그 창이 새 연결의 출력을 넘겨받도록 연결 ID도 알려 준다.
      void toPopout({ paneId: id, type: "status", status, connectionId: session.connectionId });
    });
    session.onLost = () => startAutoReconnect(id);
    // 세션 로그는 창마다 둔다. 다시 연결하거나 앱 밖으로 띄워도 같은 파일에 이어 쓴다.
    session.logKey = id;
    session.logName = title;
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
    // 터미널이 DOM에 붙어 크기가 정해진 다음 접속한다. "항상 기록" 세션은 접속 과정부터 기록한다.
    requestAnimationFrame(async () => {
      if (source.id && source.logAlways) await session.startLog();
      void session.connect();
    });
  }

  /**
   * 접속에 성공했을 때 (처음 접속·다시 연결·자동 재접속 모두): 저장된 세션이면 최근 접속 시각을 쓰고,
   * 저장하지 않은 빠른 접속이면 빠른 접속 기록에 남긴다. 실패한 접속은 남기지 않는다.
   */
  function recordConnected(paneId: string) {
    const pane = panesRef.current[paneId];
    if (!pane) return;
    if (pane.savedId) {
      touchSession(pane.savedId).then(reload, () => {});
    } else if (!pane.source.id) {
      const { username, host, port } = pane.session.params.target;
      rememberQuick({ username, host, port });
    }
  }

  /** 창 옆에 같은 서버로 창을 하나 더 연다 (같은 접속 정보, 새 SSH 연결). */
  async function splitFrom(tabId: string, paneId: string, dir: SplitDirection) {
    const pane = panes[paneId];
    if (!pane || tabsRef.current.find((t) => t.id === tabId)?.popout) return;
    try {
      const params = await freshParams(pane, tr("저장된 비밀번호로 창을 하나 더 열려면 잠금을 해제하세요."));
      if (!params) return;
      // 터널은 처음 창에만 연다 (같은 포트를 두 번 받을 수 없다).
      openPane(
        { ...params, tunnels: [] },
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
      stopAutoReconnect(id);
      panesRef.current[id]?.session.dispose();
      forgetLog(id);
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
    if (tabs[index].popout) void closeWindow(popoutTabLabel(id));
    disposePanes(paneIds(tabs[index].layout));
    const rest = tabs.filter((t) => t.id !== id);
    setTabs(rest);
    if (id === activeId) setActiveId((rest[index] ?? rest[index - 1])?.id ?? null);
  }

  /** 창 하나를 닫는다. 탭의 마지막 창이면 탭도 닫는다. */
  function closePane(paneId: string) {
    if (floatsRef.current.some((f) => f.paneId === paneId)) return closeFloat(paneId);
    const tab = tabs.find((t) => paneIds(t.layout).includes(paneId));
    if (!tab || tab.popout) return;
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

  /** 대화 상자가 닫히고 포커스가 갈 곳이 없으면 보고 있던 터미널로 돌려준다. */
  function refocusTerminal() {
    requestAnimationFrame(() => {
      if (document.activeElement && document.activeElement !== document.body) return;
      const paneId = focusedFloat ?? activeTab?.activePaneId;
      if (paneId) panesRef.current[paneId]?.session.focus();
    });
  }

  function focusPane(tabId: string, paneId: string) {
    setTabs((ts) => ts.map((t) => (t.id === tabId && t.activePaneId !== paneId ? { ...t, activePaneId: paneId } : t)));
  }

  function moveFocus(dir: Direction) {
    if (!activeTab || activeTab.popout) return;
    const next = neighborPane(activeTab.layout, activeTab.activePaneId, dir);
    if (next) focusPane(activeTab.id, next);
  }

  function resizeSplit(tabId: string, path: LayoutPath, ratio: number) {
    setTabs((ts) => ts.map((t) => (t.id === tabId ? { ...t, layout: setRatio(t.layout, path, ratio) } : t)));
  }

  // ---- 창 옮기기: 끌어서 분할·새 탭, 떠 있는 창 ----

  function newTab(paneId: string, id: string = crypto.randomUUID()): Tab {
    return { id, layout: paneLayout(paneId), activePaneId: paneId, broadcast: false, broadcastExcluded: [] };
  }

  /** 탭 목록에서 창 하나를 뗀다 (연결은 그대로). 탭에 그 창뿐이었으면 탭이 없어진다. */
  function detachPane(list: Tab[], paneId: string) {
    const index = list.findIndex((t) => paneIds(t.layout).includes(paneId));
    if (index < 0) return null;
    const tab = list[index];
    const place = placeOf(tab.layout, paneId);
    const layout = removePane(tab.layout, paneId);
    if (!layout) return { tabs: list.filter((t) => t.id !== tab.id), tab, index, place, removedTab: true };
    const order = paneIds(tab.layout);
    const remaining = paneIds(layout);
    const activePaneId =
      tab.activePaneId === paneId ? remaining[Math.min(order.indexOf(paneId), remaining.length - 1)] : tab.activePaneId;
    const next = { ...tab, layout, activePaneId, broadcastExcluded: tab.broadcastExcluded.filter((id) => id !== paneId) };
    return { tabs: list.map((t) => (t.id === tab.id ? next : t)), tab, index, place, removedTab: false };
  }

  /** 탭 목록을 바꾼다. `show`가 있으면 그 탭을, 보던 탭이 없어졌으면 그 자리의 탭을 보여 준다. */
  function applyTabs(next: Tab[], show: string | null = null, removedIndex = 0) {
    setTabs(next);
    setActiveId((current) =>
      show ?? (next.some((t) => t.id === current) ? current : (next[Math.min(removedIndex, next.length - 1)]?.id ?? null)),
    );
  }

  /** 창을 지금 자리(분할 또는 떠 있는 창)에서 빼 온다. 남은 탭 목록과, 탭이 없어졌으면 그 자리. */
  function takePane(paneId: string): { tabs: Tab[]; removedIndex: number | null } | null {
    if (floatsRef.current.some((f) => f.paneId === paneId)) {
      setFloats((fs) => fs.filter((f) => f.paneId !== paneId));
      setFocusedFloat((f) => (f === paneId ? null : f));
      return { tabs: tabsRef.current, removedIndex: null };
    }
    const detached = detachPane(tabsRef.current, paneId);
    if (!detached) return null;
    return { tabs: detached.tabs, removedIndex: detached.removedTab ? detached.index : null };
  }

  /** 창을 다른 창의 한쪽에 붙인다 (같은 탭 안에서 자리 바꾸기도 된다). */
  function dropPaneBeside(paneId: string, targetPaneId: string, side: DropSide) {
    if (paneId === targetPaneId || popoutWindowOf(paneId) || popoutWindowOf(targetPaneId)) return;
    const taken = takePane(paneId);
    if (!taken) return;
    const target = taken.tabs.find((t) => paneIds(t.layout).includes(targetPaneId));
    const layout = target && insertBeside(target.layout, [targetPaneId], paneLayout(paneId), side);
    if (!target || !layout) return;
    applyTabs(
      taken.tabs.map((t) => (t.id === target.id ? { ...t, layout, activePaneId: paneId } : t)),
      target.id,
    );
  }

  /** 탭 하나(그 안의 배치 전체)를 다른 탭의 창 옆에 합친다. */
  function dropTabBeside(tabId: string, targetPaneId: string, side: DropSide) {
    const list = tabsRef.current;
    const source = list.find((t) => t.id === tabId);
    const target = list.find((t) => paneIds(t.layout).includes(targetPaneId));
    if (!source || !target || source.id === target.id || source.popout || target.popout) return;
    const layout = insertBeside(target.layout, [targetPaneId], source.layout, side);
    if (!layout) return;
    applyTabs(
      list
        .filter((t) => t.id !== source.id)
        .map((t) => (t.id === target.id ? { ...t, layout, activePaneId: source.activePaneId } : t)),
      target.id,
    );
  }

  /** 창을 떼어 새 탭으로 만든다. `index`는 탭 줄에서의 자리 (없으면 맨 끝). */
  function paneToNewTab(paneId: string, index?: number) {
    const taken = takePane(paneId);
    if (!taken) return;
    let at = index ?? taken.tabs.length;
    if (index !== undefined && taken.removedIndex !== null && taken.removedIndex < index) at--;
    const tab = newTab(paneId);
    const next = [...taken.tabs];
    next.splice(Math.min(at, next.length), 0, tab);
    applyTabs(next, tab.id);
  }

  function moveTab(tabId: string, index: number) {
    const list = tabsRef.current;
    const from = list.findIndex((t) => t.id === tabId);
    if (from < 0) return;
    const next = [...list];
    const [tab] = next.splice(from, 1);
    next.splice(from < index ? index - 1 : index, 0, tab);
    applyTabs(next, tabId);
  }

  /** 창을 떼어 작업 영역 위에 띄운다. 원래 자리를 기억해 두었다가 돌려놓을 수 있다. */
  function floatPane(paneId: string) {
    const detached = detachPane(tabsRef.current, paneId);
    if (!detached) return;
    const area = { width: window.innerWidth, height: window.innerHeight };
    const n = floatsRef.current.length % 6;
    const w = Math.max(420, Math.round(area.width * 0.42));
    const h = Math.max(240, Math.round(area.height * 0.42));
    const rect = { x: Math.max(0, area.width - w - 32 - n * 28), y: 56 + n * 28, w, h };
    setFloats((fs) => [
      ...fs,
      { paneId, rect, z: ++floatZ.current, origin: { tabId: detached.tab.id, tabIndex: detached.index, place: detached.place } },
    ]);
    applyTabs(detached.tabs, null, detached.index);
    setFocusedFloat(paneId);
  }

  /** 떠 있는 창을 원래 자리로 돌려놓는다. 짝 창이 없어졌으면 그 탭에, 탭도 없어졌으면 원래 순서에 새 탭으로. */
  function returnFloat(paneId: string) {
    const float = floatsRef.current.find((f) => f.paneId === paneId);
    if (!float) return;
    if (float.popout) return void returnPopout(paneId);
    restoreFloat(float);
  }

  function restoreFloat(float: FloatState) {
    const { paneId, origin } = float;
    setFloats((fs) => fs.filter((f) => f.paneId !== paneId));
    setFocusedFloat(null);
    const list = tabsRef.current;
    const tab = list.find((t) => t.id === origin.tabId);
    if (tab) {
      const layout =
        (origin.place &&
          insertBeside(tab.layout, origin.place.siblingIds, paneLayout(paneId), origin.place.side, origin.place.ratio)) ??
        insertBeside(tab.layout, [tab.activePaneId], paneLayout(paneId), "right")!;
      applyTabs(
        list.map((t) => (t.id === tab.id ? { ...t, layout, activePaneId: paneId } : t)),
        tab.id,
      );
    } else {
      // 같은 탭에서 띄운 다른 창도 이 탭으로 돌아올 수 있게 원래 탭 ID를 쓴다.
      const next = [...list];
      next.splice(Math.min(origin.tabIndex, next.length), 0, newTab(paneId, origin.tabId));
      applyTabs(next, origin.tabId);
    }
    requestAnimationFrame(() => panesRef.current[paneId]?.session.focus());
  }

  function closeFloat(paneId: string) {
    if (floatsRef.current.some((f) => f.paneId === paneId && f.popout)) void closeWindow(popoutLabel(paneId));
    setFloats((fs) => fs.filter((f) => f.paneId !== paneId));
    setFocusedFloat((f) => (f === paneId ? null : f));
    disposePanes([paneId]);
  }

  // ---- 앱 밖으로 띄우기: 별도 OS 창에 창 하나, 또는 탭 하나(분할 배치 그대로) ----

  /** 되돌리는 중인 창·탭 (닫기 단추를 여러 번 눌러도 한 번만). */
  const returningPopouts = useRef(new Set<string>());

  /** 이 창을 보여 주고 있는 띄운 창. 앱 안에 있으면 `null`. */
  function popoutWindowOf(paneId: string) {
    if (floatsRef.current.some((f) => f.paneId === paneId && f.popout)) return popoutLabel(paneId);
    const tab = tabsRef.current.find((t) => t.popout && paneIds(t.layout).includes(paneId));
    return tab ? popoutTabLabel(tab.id) : null;
  }

  /** 이 창을 보여 주는 띄운 창에 보낸다. 앱 안에 있는 창이면 보내지 않는다. */
  function toPopout(msg: ToPopout & { paneId: string }) {
    const label = popoutWindowOf(msg.paneId);
    return label ? sendToPopout(label, msg) : Promise.resolve();
  }

  /** 띄운 창에 넘길 창 정보. */
  function popoutPane(pane: Pane): PopoutPaneSpec {
    const connected = pane.status.state === "connected";
    return {
      id: pane.id,
      connectionId: connected ? pane.session.connectionId : null,
      title: pane.title,
      tooltip: address(pane.session.params),
      cwd: connected ? pane.cwd : null,
      status: pane.status,
    };
  }

  /**
   * 창을 앱 밖의 별도 창으로 띄운다. 연결은 그대로 두고 화면과 서버 출력만 그 창으로 옮긴다.
   * 앱 안에 떠 있던 창이면 그 창이 기억하던 원래 자리를 이어받는다.
   */
  function popOut(paneId: string) {
    const pane = panesRef.current[paneId];
    const connectionId = pane?.session.connectionId;
    if (!pane || !connectionId || pane.status.state !== "connected") {
      setError(tr("연결된 창만 앱 밖으로 띄울 수 있습니다."));
      return;
    }
    const existing = floatsRef.current.find((f) => f.paneId === paneId);
    if (existing?.popout) return void focusWindow(popoutLabel(paneId));
    // 띄운 창은 지금 창 크기에서 시작한다.
    const box = document.querySelector(`[data-pane-id="${paneId}"]`)?.getBoundingClientRect();
    if (existing) {
      setFloats((fs) => fs.map((f) => (f.paneId === paneId ? { ...f, popout: true } : f)));
      setFocusedFloat((f) => (f === paneId ? null : f));
    } else {
      const detached = detachPane(tabsRef.current, paneId);
      if (!detached) return;
      const rect = { x: 0, y: 0, w: box?.width ?? 0, h: box?.height ?? 0 };
      setFloats((fs) => [
        ...fs,
        {
          paneId,
          rect,
          z: ++floatZ.current,
          popout: true,
          origin: { tabId: detached.tab.id, tabIndex: detached.index, place: detached.place },
        },
      ]);
      applyTabs(detached.tabs, null, detached.index);
    }
    const spec: PopoutSpec = {
      kind: "pane",
      key: paneId,
      title: pane.title,
      place: popoutPlaceName(pane),
      layout: paneLayout(paneId),
      activePaneId: paneId,
      broadcast: false,
      broadcastExcluded: [],
      panes: [popoutPane(pane)],
    };
    void openPopoutWindow(popoutLabel(paneId), spec, box, () => {
      const float = floatsRef.current.find((f) => f.paneId === paneId);
      if (float) restoreFloat(float);
    });
  }

  /**
   * 탭을 통째로 앱 밖의 창으로 띄운다 (여러 서버를 한 창에 모아 지켜볼 때).
   * 분할 배치는 그 창에서 그대로 쓰고, 탭 줄에는 탭이 남아 있어 원래 자리로 돌려놓을 수 있다.
   * 끊긴 창도 함께 옮긴다 (그 창에서 다시 연결할 수 있다).
   */
  function popOutTab(tabId: string) {
    const tab = tabsRef.current.find((t) => t.id === tabId);
    if (!tab) return;
    if (tab.popout) return void focusWindow(popoutTabLabel(tabId));
    const spec = tabSpec(tab);
    if (!spec) return;
    const box = tabId === activeId ? document.querySelector(".pane-root")?.getBoundingClientRect() : undefined;
    setTabs((ts) => ts.map((t) => (t.id === tabId ? { ...t, popout: true } : t)));
    void openPopoutWindow(popoutTabLabel(tabId), spec, box, () =>
      setTabs((ts) => ts.map((t) => (t.id === tabId ? { ...t, popout: false } : t))),
    );
  }

  /** 탭을 통째로 띄울 때 그 창에 넘길 것. 창이 하나도 없으면 `null`. */
  function tabSpec(tab: Tab): PopoutSpec | null {
    const list = paneIds(tab.layout)
      .map((id) => panesRef.current[id])
      .filter((p): p is Pane => !!p);
    if (list.length === 0) return null;
    const active = panesRef.current[tab.activePaneId] ?? list[0];
    return {
      kind: "tab",
      key: tab.id,
      title: list.length > 1 ? `${active.title} +${list.length - 1}` : active.title,
      // 같은 서버 묶음을 다시 띄우면 같은 자리에 연다.
      place: `tab:${list.map(popoutPlaceName).sort().join("|")}`,
      layout: tab.layout,
      activePaneId: active.id,
      broadcast: tab.broadcast,
      broadcastExcluded: tab.broadcastExcluded,
      panes: list.map(popoutPane),
    };
  }

  /** 모으는 중 (단추를 여러 번 눌러도 한 번만). */
  const mergingPopouts = useRef(false);

  /**
   * 띄운 창들을 창 하나로 모은다: 모두 앱 안으로 불러들여 분할 탭 하나로 묶고, 그 탭을 통째로 다시 띄운다.
   * 칸은 지금 화면에 놓인 순서(위→아래, 왼쪽→오른쪽)대로 바둑판처럼 나누고, 탭째 띄운 창은 그 배치를 한 칸에 넣는다.
   * 모은 창은 `hint` 창(없으면 첫 창)이 있는 모니터에서 모으기 전 창들이 차지하던 영역에 연다.
   * 창 하나씩 띄웠던 것의 원래 탭 자리는 잊는다 (되돌리면 모은 탭 하나로 돌아온다).
   */
  async function mergePopouts(hint?: string) {
    if (mergingPopouts.current) return;
    const items = [
      ...floatsRef.current
        .filter((f) => f.popout)
        .map((f) => ({ label: popoutLabel(f.paneId), layout: paneLayout(f.paneId), active: f.paneId })),
      ...tabsRef.current
        .filter((t) => t.popout)
        .map((t) => ({ label: popoutTabLabel(t.id), layout: t.layout, active: t.activePaneId })),
    ];
    if (items.length < 2) return;
    mergingPopouts.current = true;
    try {
      const { order, area } = await windowsLayout(
        items.map((i) => i.label),
        hint,
      ).catch(() => ({ order: items.map((i) => i.label), area: null as ScreenRect | null }));
      const sorted = order.map((label) => items.find((i) => i.label === label)!);
      const anchor = sorted.find((i) => i.label === hint) ?? sorted[0];
      // 화면과 서버 출력을 모두 이 창으로 다시 가져온 뒤 그 창들을 닫는다.
      await Promise.all(sorted.flatMap((item) => paneIds(item.layout).map((id) => takeBack(item.label, id))));
      await Promise.all(sorted.map((item) => closeWindow(item.label)));

      const merged = gridLayout(sorted.map((i) => i.layout));
      if (!merged) return;
      const tab: Tab = { ...newTab(anchor.active), layout: merged, popout: true };
      // 탭째 띄웠던 탭들은 모은 탭 하나가 되어 탭 줄 맨 끝에 놓인다.
      const next = [...tabsRef.current.filter((t) => !t.popout), tab];
      const mergedIds = new Set(paneIds(merged));
      // 바로 아래에서 새 탭 기준으로 창을 띄우므로 ref도 지금 바꿔 둔다.
      tabsRef.current = next;
      floatsRef.current = floatsRef.current.filter((f) => !mergedIds.has(f.paneId));
      setTabs(next);
      setFloats((fs) => fs.filter((f) => !mergedIds.has(f.paneId)));
      setActiveId(tab.id);

      const spec = tabSpec(tab);
      if (!spec) return;
      void openPopoutWindow(
        popoutTabLabel(tab.id),
        spec,
        undefined,
        () => setTabs((ts) => ts.map((t) => (t.id === tab.id ? { ...t, popout: false } : t))),
        area,
      );
    } catch (e) {
      setError(tr("띄운 창을 모으지 못했습니다: {{e}}", { e }));
    } finally {
      mergingPopouts.current = false;
    }
  }

  /**
   * 띄운 창을 연다. 같은 대상을 전에 띄웠으면 그 위치·크기로 연다.
   * 그 위치가 지금 모니터 밖이거나(모니터를 뺀 경우) 같은 대상이 이미 떠 있으면 크기만 쓴다.
   * `area`가 있으면 기억한 자리 대신 화면의 그 영역(실제 픽셀)에 딱 맞춘다 (창 모으기).
   */
  async function openPopoutWindow(
    label: string,
    spec: PopoutSpec,
    box: DOMRect | undefined,
    onFail: () => void,
    area: ScreenRect | null = null,
  ) {
    const saved = area ? null : loadPopoutPlace(spec.place);
    let position: { x: number; y: number } | null = null;
    if (saved) {
      const others = [
        ...floatsRef.current.filter((f) => f.popout && f.paneId !== spec.key).map((f) => f.paneId),
        ...tabsRef.current.filter((t) => t.popout && t.id !== spec.key).flatMap((t) => paneIds(t.layout)),
      ];
      const taken =
        spec.kind === "pane" &&
        others.some((id) => panesRef.current[id] && popoutPlaceName(panesRef.current[id]) === spec.place);
      const monitors = await availableMonitors().catch(() => []);
      const onScreen = monitors.some((m) => {
        const left = m.position.x / m.scaleFactor;
        const top = m.position.y / m.scaleFactor;
        const right = left + m.size.width / m.scaleFactor;
        const bottom = top + m.size.height / m.scaleFactor;
        // 제목 줄 일부가 화면 안에 있으면 끌어서 옮길 수 있다.
        return saved.x + 60 > left && saved.x + 60 < right && saved.y + 10 > top && saved.y + 10 < bottom;
      });
      if (onScreen && !taken) position = { x: saved.x, y: saved.y };
    }
    const win = new WebviewWindow(label, {
      url: popoutUrl(spec),
      title: `${spec.title} - Dorshell`,
      width: saved?.width ?? Math.max(480, Math.round(box?.width ?? 900)),
      height: saved?.height ?? Math.max(280, Math.round(box?.height ?? 560)),
      ...(position ?? {}),
      minWidth: 320,
      minHeight: 180,
    });
    void win.once("tauri://error", (e) => {
      setError(tr("창을 띄우지 못했습니다: {{value}}", { value: JSON.stringify(e.payload) }));
      onFail();
    });
    if (area) void win.once("tauri://created", () => void fitWindow(win, area).catch(() => {}));
  }

  /** 띄운 창 위치를 기억하는 이름. 저장된 세션은 세션마다, 빠른 접속은 접속 대상마다. */
  function popoutPlaceName(pane: Pane) {
    if (pane.savedId) return `session:${pane.savedId}`;
    const { username, host, port } = pane.session.params.target;
    return `target:${username}@${host}:${port}`;
  }

  /** 띄운 창의 서버 출력과 화면을 이 창으로 다시 가져온다. 연결이 끊긴 뒤라도 마지막 화면은 가져온다. */
  async function takeBack(label: string, paneId: string) {
    const session = panesRef.current[paneId]?.session;
    if (!session) return;
    session.outputHook = null;
    await session
      .takeOutput(session.connectionId, () =>
        requestSnapshot(TO_MAIN, paneId, () => sendToPopout(label, { paneId, type: "snapshot-request" })),
      )
      .catch(() => {});
  }

  /** 띄운 창을 원래 자리로 돌려놓는다. 서버 출력과 그 창의 화면을 다시 가져온 뒤 그 창을 닫는다. */
  async function returnPopout(paneId: string) {
    const float = floatsRef.current.find((f) => f.paneId === paneId && f.popout);
    if (!float || returningPopouts.current.has(paneId)) return;
    returningPopouts.current.add(paneId);
    try {
      await takeBack(popoutLabel(paneId), paneId);
      restoreFloat(float);
      await closeWindow(popoutLabel(paneId));
    } finally {
      returningPopouts.current.delete(paneId);
    }
  }

  /** 통째로 띄운 탭을 앱 안으로 돌려놓는다. 배치는 띄운 창에서 바꾼 그대로다. */
  async function returnPopoutTab(tabId: string) {
    const tab = tabsRef.current.find((t) => t.id === tabId && t.popout);
    if (!tab || returningPopouts.current.has(tabId)) return;
    returningPopouts.current.add(tabId);
    const label = popoutTabLabel(tabId);
    try {
      await Promise.all(paneIds(tab.layout).map((id) => takeBack(label, id)));
      setTabs((ts) => ts.map((t) => (t.id === tabId ? { ...t, popout: false } : t)));
      await closeWindow(label);
      setActiveId(tabId);
      setFocusedFloat(null);
    } finally {
      returningPopouts.current.delete(tabId);
    }
  }

  /** 띄운 창에서 닫은 창. 연결을 끊고 탭 배치에서 뺀다. 마지막 창이면 탭과 띄운 창도 닫는다. */
  function closePoppedPane(paneId: string) {
    if (floatsRef.current.some((f) => f.paneId === paneId && f.popout)) return closeFloat(paneId);
    const tab = tabsRef.current.find((t) => t.popout && paneIds(t.layout).includes(paneId));
    if (!tab) return;
    const layout = removePane(tab.layout, paneId);
    if (!layout) return closeTab(tab.id);
    disposePanes([paneId]);
    setTabs((ts) =>
      ts.map((t) =>
        t.id === tab.id
          ? {
              ...t,
              layout,
              activePaneId: t.activePaneId === paneId ? paneIds(layout)[0] : t.activePaneId,
              broadcastExcluded: t.broadcastExcluded.filter((id) => id !== paneId),
            }
          : t,
      ),
    );
  }

  /** 지금 띄워 둔 창들 (창 하나짜리, 탭 통째). */
  const popoutLabels = [
    ...floats.filter((f) => f.popout).map((f) => popoutLabel(f.paneId)),
    ...tabs.filter((t) => t.popout).map((t) => popoutTabLabel(t.id)),
  ];
  const popoutKey = popoutLabels.join(",");
  // 띄운 창들에 몇 개가 떠 있는지 알려 준다 (모으기 단추).
  useEffect(() => {
    const labels = popoutKey ? popoutKey.split(",") : [];
    for (const label of labels) void sendToPopout(label, { type: "popouts", count: labels.length });
  }, [popoutKey]);

  async function closeWindow(label: string) {
    // 닫기 확인(원래 자리로 돌려보내기)을 거치지 않고 바로 닫는다.
    await (await WebviewWindow.getByLabel(label))?.destroy().catch(() => {});
  }

  async function focusWindow(label: string) {
    const win = await WebviewWindow.getByLabel(label);
    await win?.unminimize().catch(() => {});
    await win?.setFocus().catch(() => {});
  }

  // 띄운 창이 보내는 요청·알림: 처음 화면 달라기, 원래 자리로 돌아가기, 셸 연동 신호(현재 폴더, 끝난 명령),
  // 다시 연결, 통째로 띄운 탭의 배치.
  const popoutHandlers = useRef<(msg: ToMain) => void>(() => {});
  popoutHandlers.current = (msg) => {
    if (msg.type === "return-tab") return void returnPopoutTab(msg.tabId);
    if (msg.type === "layout") {
      const { layout, activePaneId, broadcast, broadcastExcluded } = msg;
      setTabs((ts) =>
        ts.map((t) =>
          t.id === msg.tabId && t.popout ? { ...t, layout, activePaneId, broadcast, broadcastExcluded } : t,
        ),
      );
      return;
    }
    if (msg.type === "close-pane") return closePoppedPane(msg.paneId);
    if (msg.type === "merge") return void mergePopouts(msg.label);
    if (msg.type === "popouts-request") {
      void sendToPopout(msg.label, { type: "popouts", count: popoutLabels.length });
      return;
    }
    const pane = panesRef.current[msg.paneId];
    if (msg.type === "snapshot-request") {
      const answer = (data: string | null) => {
        void toPopout({ paneId: msg.paneId, type: "snapshot", data });
        // 띄우는 사이에 연결이 끊겼으면 그 알림은 이미 지나갔으니 다시 알려 준다.
        if (pane?.status.state === "closed") {
          void toPopout({ paneId: msg.paneId, type: "status", status: pane.status, connectionId: null });
        }
      };
      if (pane) pane.session.snapshot().then(answer, () => answer(null));
      else answer(null);
    } else if (msg.type === "return") {
      void returnPopout(msg.paneId);
    } else if (msg.type === "cwd") {
      pane?.session.reportCwd(msg.cwd);
    } else if (msg.type === "command") {
      pane?.session.onCommand?.(msg.command, msg.exitCode);
    } else if (msg.type === "reconnect") {
      if (pane && pane.status.state === "closed") void reconnect(msg.paneId);
    } else if (msg.type === "cancel-reconnect") {
      cancelAutoReconnect(msg.paneId);
    } else if (msg.type === "flush-request") {
      // 띄운 창이 새 연결의 출력을 넘겨받았다. 지금까지 보낸 출력 뒤에 답해서 순서를 맞춘다.
      if (pane) pane.session.outputHook = null;
      void toPopout({ paneId: msg.paneId, type: "snapshot", data: null });
    }
  };
  useEffect(() => {
    const stop = listenHere<ToMain>(TO_MAIN, (msg) => popoutHandlers.current(msg));
    return () => void stop.then((unlisten) => unlisten());
  }, []);

  function focusFloat(paneId: string) {
    if (focusedFloat !== paneId) setFocusedFloat(paneId);
    const top = floatZ.current;
    if (floatsRef.current.find((f) => f.paneId === paneId)?.z !== top) {
      const z = ++floatZ.current;
      setFloats((fs) => fs.map((f) => (f.paneId === paneId ? { ...f, z } : f)));
    }
  }

  function selectTab(tabId: string) {
    setActiveId(tabId);
    setFocusedFloat(null);
  }

  const dock = useDockDrag({
    canDropOnPane: (source, paneId) =>
      source.kind === "pane"
        ? source.paneId !== paneId
        : source.kind === "tab"
          ? !tabsRef.current.find((t) => t.id === source.tabId)?.popout &&
            !paneIds(tabsRef.current.find((t) => t.id === source.tabId)?.layout ?? paneLayout("")).includes(paneId)
          : false,
    onHoverTab: (tabId) => setActiveId(tabId),
    onDrop: (source: DragSource, target: DropTarget) => {
      if (target.kind === "pane") {
        if (source.kind === "pane") dropPaneBeside(source.paneId, target.paneId, target.side);
        else if (source.kind === "tab") dropTabBeside(source.tabId, target.paneId, target.side);
      } else if (source.kind === "tab") {
        moveTab(source.tabId, target.index);
      } else {
        paneToNewTab(source.paneId, target.index);
      }
    },
    label: (source) => {
      if (source.kind !== "tab") return panesRef.current[source.paneId]?.title ?? "";
      const tab = tabsRef.current.find((t) => t.id === source.tabId);
      const count = tab ? paneIds(tab.layout).length : 0;
      const title = tab ? (panesRef.current[tab.activePaneId]?.title ?? "") : "";
      return count > 1 ? `${title} +${count - 1}` : title;
    },
  });

  /** 창을 그리는 데 넘길 정보. */
  function paneInfo(p: Pane, broadcast?: boolean): PaneInfo {
    return {
      id: p.id,
      title: p.title,
      tooltip: address(p.session.params),
      session: p.session,
      status: p.status,
      // 저장된 비밀번호로 인증하다 실패했을 때만 안내한다.
      errorHint:
        p.usedSavedSecret && p.status.state === "closed" && /인증 실패|authentication failed/i.test(p.status.error ?? "") /* 백엔드 문구: 양쪽 언어 */
          ? tr("저장된 비밀번호가 바뀌었다면 세션 편집에서 다시 입력하세요.")
          : undefined,
      broadcast,
    };
  }

  function showTab(session: SavedSession) {
    const floating = floats.find((f) => panes[f.paneId]?.savedId === session.id && f.paneId !== focusedFloat);
    if (floating?.popout) return void focusWindow(popoutLabel(floating.paneId));
    if (floating) {
      focusFloat(floating.paneId);
      panes[floating.paneId]?.session.focus();
      return;
    }
    // 같은 세션의 창이 여러 개면 지금 창 다음 것으로 돌아가며 이동한다.
    const own = tabs.flatMap((t) =>
      paneIds(t.layout)
        .filter((id) => panes[id]?.savedId === session.id)
        .map((paneId) => ({ tabId: t.id, paneId })),
    );
    const current = own.findIndex((o) => o.tabId === activeId && o.paneId === activeTab?.activePaneId);
    const next = own[(current + 1) % own.length];
    if (!next) return;
    if (tabs.find((t) => t.id === next.tabId)?.popout) {
      setActiveId(next.tabId);
      return void focusWindow(popoutTabLabel(next.tabId));
    }
    setActiveId(next.tabId);
    focusPane(next.tabId, next.paneId);
  }

  /** 왼쪽 패널 경계를 끌어 폭을 바꾼다. */
  function startSidebarResize(e: ReactPointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = sidebarWidth;
    document.body.classList.add("resizing-sidebar");
    const move = (ev: PointerEvent) => setSidebarWidth(clampSidebarWidth(startWidth + ev.clientX - startX));
    const up = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      document.body.classList.remove("resizing-sidebar");
      writeSetting("sidebar.width", String(clampSidebarWidth(startWidth + ev.clientX - startX)));
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  function resetSidebarWidth() {
    setSidebarWidth(clampSidebarWidth(SIDEBAR_WIDTH));
    writeSetting("sidebar.width", String(SIDEBAR_WIDTH));
  }

  // 창을 줄이면 패널이 터미널 자리를 너무 차지하지 않게 줄인다 (저장한 폭은 그대로).
  useEffect(() => {
    const onResize = () => setSidebarWidth((w) => clampSidebarWidth(Math.max(w, Number(readSetting("sidebar.width")) || SIDEBAR_WIDTH)));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  function toggleSidebar(open = !sidebarOpen) {
    setSidebarOpen(open);
    writeSetting("sidebar.open", open ? "1" : "0");
  }

  /** 자주 쓰는 명령어를 펼치거나 접는다. 왼쪽 패널이 닫혀 있으면 패널과 함께 펼친다. */
  function toggleCommands() {
    if (!sidebarOpen) {
      toggleSidebar(true);
      setCommandsOpen(true);
    } else {
      setCommandsOpen((v) => !v);
    }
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
    // 떠 있는 창은 어느 탭에도 없으니 동기 입력에서 빠진다.
    for (const f of floats) {
      const session = panes[f.paneId]?.session;
      if (session) session.onInput = null;
    }
  }, [tabs, panes, floats]);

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
        setCleanupNotice(tr("{{username}}@{{host}}에 남아 있던 예전 셸 연동 파일을 지웠습니다: {{value}}", { username: target.username, host: target.host, value: removed.join(", ") })),
      () => {},
    );
  }

  function changeFontSize(next: number) {
    updateTerminalSettings({ fontSize: next });
    setFontToast(terminalSettings().fontSize);
    clearTimeout(fontToastTimer.current);
    fontToastTimer.current = setTimeout(() => setFontToast(null), 900);
  }

  /** 자주 쓰는 명령을 활성 창에 넣는다. `run`이 아니면 줄바꿈이 바로 실행되지 않게 붙여넣기처럼 확인한다. */
  function insertCommand(command: string, run: boolean) {
    const pane = activePane;
    if (!pane || pane.status.state !== "connected") return;
    if (!run) return void pane.session.pasteGuarded(command);
    pane.session.term.paste(sanitizePaste(command));
    // 사용자가 친 것처럼 보내서 동기 입력 중이면 다른 창에도 간다.
    pane.session.term.input("\r");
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

  // 웹뷰 자체의 끌기(글자·링크·그림)는 쓰지 않는다. 창·파일 끌기는 포인터 이벤트로 따로 처리하고,
  // 웹뷰가 끌어 놓은 것을 열려고 페이지를 바꾸면 열린 세션이 모두 닫힌다. 입력 칸 안의 글자 끌기만 둔다.
  useEffect(() => {
    const onDragStart = (e: DragEvent) => {
      if (!(e.target as HTMLElement | null)?.closest?.("input, textarea, [contenteditable='true']")) e.preventDefault();
    };
    const onDrop = (e: DragEvent) => e.preventDefault();
    window.addEventListener("dragstart", onDragStart);
    window.addEventListener("dragover", onDrop);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragstart", onDragStart);
      window.removeEventListener("dragover", onDrop);
      window.removeEventListener("drop", onDrop);
    };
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
    // 단축키 목록: Ctrl+Shift+/ (Ctrl+?)는 어디서나, F1은 터미널 밖에서만 (htop·mc 같은 프로그램이 F1을 도움말로 쓴다).
    // Ctrl+/는 bash에서 되돌리기라 쓰지 않는다.
    const inXterm = !!document.activeElement?.classList.contains("xterm-helper-textarea");
    if (
      (e.key === "F1" && !e.ctrlKey && !e.altKey && !e.shiftKey && !inXterm) ||
      (e.ctrlKey && e.shiftKey && !e.altKey && e.code === "Slash")
    ) {
      if (!document.querySelector(".modal")) setShortcutsOpen(true);
      return true;
    }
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
    // 탭 이동 (브라우저와 같다): Ctrl+Tab·Ctrl+PageDown 다음, Ctrl+Shift+Tab·Ctrl+PageUp 이전, Ctrl+1~8 그 번째, Ctrl+9 마지막.
    const tabStep =
      e.ctrlKey && !e.altKey && !e.metaKey
        ? e.code === "Tab"
          ? e.shiftKey
            ? -1
            : 1
          : !e.shiftKey && e.code === "PageDown"
            ? 1
            : !e.shiftKey && e.code === "PageUp"
              ? -1
              : 0
        : 0;
    const digit = /^Digit([1-9])$/.exec(e.code);
    if (tabStep && tabs.length > 0) {
      const index = tabs.findIndex((t) => t.id === activeId);
      selectTab(tabs[(index + tabStep + tabs.length) % tabs.length].id);
    } else if (digit && only(false, false, true) && tabs.length > 0) {
      const n = Number(digit[1]);
      const tab = n === 9 ? tabs[tabs.length - 1] : tabs[n - 1];
      if (!tab) return true;
      selectTab(tab.id);
    } else if (
      !focusedFloat &&
      activeTab?.popout &&
      ((only(true, true, false) && ["Equal", "Minus", "KeyI"].includes(e.code)) ||
        (only(false, true, true) && ["KeyW", "KeyF"].includes(e.code)))
    ) {
      // 띄운 탭의 분할·창 닫기·동기 입력·찾기는 그 창에서 한다. 그 창을 앞으로 가져온다.
      void focusWindow(popoutTabLabel(activeTab.id));
    } else if (only(true, true, false) && (e.code === "Equal" || e.code === "Minus")) {
      splitActive(e.code === "Equal" ? "row" : "column");
    } else if (only(false, true, true) && e.code === "KeyW" && activePane) {
      closePane(activePane.id);
    } else if (only(true, false, false) && arrows[e.key] && activeTab) {
      moveFocus(arrows[e.key]);
    } else if (only(true, true, false) && e.code === "KeyI" && activeTab && paneIds(activeTab.layout).length > 1) {
      toggleBroadcast(activeTab.id);
    } else if (only(true, true, false) && e.code === "KeyF") {
      toggleFilePanel();
    } else if (only(true, true, false) && e.code === "KeyB") {
      toggleSidebar();
    } else if (only(true, true, false) && e.code === "KeyC") {
      toggleCommands();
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
   * 입력 창에서 취소하면 `null`. 점프 서버를 따라갈 수 없는 설정이면 예외.
   */
  async function prepareConnect(
    session: SavedSession,
    title: string,
    /** 입력 창에서 방금 입력한 대상 서버 비밀번호·패스프레이즈. 있으면 저장된 값 대신 쓴다. */
    entered = "",
  ): Promise<PreparedConnect | null> {
    const jumps = jumpChain(session, sessions);
    const known = (await loadSavedSecrets(
      entered ? { ...session, hasSecret: false } : session,
      jumps,
      tr("저장된 비밀번호로 접속하려면 잠금을 해제하세요. 취소하면 직접 입력합니다."),
    )) ?? {};
    if (entered) known.target = entered;
    const requests = await secretRequests(session, jumps, known);
    const ids: Record<string, string> = Object.fromEntries([
      ["target", session.id],
      ...jumps.map((s, i) => [jumpRole(i), s.id]),
    ]);
    let answer: SecretAnswer = { values: {}, remember: [] };
    if (requests.length > 0) {
      // 저장되지 않은 세션(빠른 접속)에는 저장할 곳이 없으므로 저장 옵션을 보이지 않는다.
      const rememberable = requests.map((r) => r.role).filter((role) => ids[role]);
      const answered = await promptSecrets(title, requests, rememberable);
      if (!answered) return null;
      answer = answered;
    }
    const toStore = await prepareSecretsToStore(
      answer.remember.filter((role) => ids[role]).map((role) => [ids[role], answer.values[role]]),
    );
    return {
      params: {
        target: toTarget(session, known.target ?? answer.values.target ?? ""),
        jumps: jumps.map((s, i) => toTarget(s, known[jumpRole(i)] ?? answer.values[jumpRole(i)] ?? "")),
        tunnels: session.tunnels,
      },
      toStore,
      usedSavedSecret: Object.values(known).some((v) => v != null),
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
      const prepared = await prepareConnect(session, tr("{{title}} 접속", { title }), entered);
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
      const prepared = await prepareConnect(session, tr("{{title}} 접속", { title }), entered);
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
        connectPane(pane);
      }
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
    const pane = panes[paneId];
    if (pane && floats.some((f) => f.paneId === paneId)) {
      return [
        { label: tr("원래 자리로"), onSelect: () => returnFloat(paneId) },
        { label: tr("새 탭으로"), onSelect: () => paneToNewTab(paneId) },
        { label: tr("앱 밖으로 띄우기"), onSelect: () => popOut(paneId) },
        null,
        { label: tr("연결 정보 수정..."), onSelect: () => editConnection(paneId) },
        { label: tr("다시 연결"), onSelect: () => reconnect(paneId) },
        { label: tr("포트 포워딩..."), onSelect: () => setTunnelPaneId(paneId) },
        null,
        { label: tr("창 닫기"), shortcut: "Ctrl+Shift+W", onSelect: () => closeFloat(paneId) },
      ];
    }
    const tab = tabs.find((t) => t.id === tabId);
    if (!tab || !pane) return [];
    const several = paneIds(tab.layout).length > 1;
    if (tab.popout) {
      return [
        { label: tr("띄운 창 보기"), onSelect: () => focusWindow(popoutTabLabel(tabId)) },
        { label: tr("원래 자리로"), onSelect: () => returnPopoutTab(tabId) },
        null,
        { label: tr("탭 닫기"), onSelect: () => closeTab(tabId) },
      ];
    }
    return [
      { label: tr("연결 정보 수정..."), onSelect: () => editConnection(paneId) },
      { label: tr("다시 연결"), onSelect: () => reconnect(paneId) },
      { label: tr("포트 포워딩..."), onSelect: () => setTunnelPaneId(paneId) },
      null,
      { label: tr("떠 있는 창으로 띄우기"), onSelect: () => floatPane(paneId) },
      { label: tr("앱 밖으로 띄우기"), onSelect: () => popOut(paneId) },
      ...(several ? [{ label: tr("탭 통째로 앱 밖으로 띄우기"), onSelect: () => popOutTab(tabId) }] : []),
      ...(several ? [{ label: tr("새 탭으로 분리"), onSelect: () => paneToNewTab(paneId) }] : []),
      null,
      { label: tr("오른쪽으로 분할"), shortcut: "Alt+Shift+=", onSelect: () => splitFrom(tabId, paneId, "row") },
      { label: tr("아래로 분할"), shortcut: "Alt+Shift+-", onSelect: () => splitFrom(tabId, paneId, "column") },
      null,
      ...(several ? [{ label: tr("창 닫기"), shortcut: "Ctrl+Shift+W", onSelect: () => closePane(paneId) }] : []),
      { label: tr("탭 닫기"), onSelect: () => closeTab(tabId) },
      null,
      {
        label: filePanel ? tr("파일 패널 닫기") : tr("파일 패널 열기"),
        shortcut: "Alt+Shift+F",
        onSelect: () => {
          focusPane(tabId, paneId);
          toggleFilePanel();
        },
      },
    ];
  }

  /** 포트 포워딩 창에서 연 터널을 세션에도 저장한다. 다음 접속부터 자동으로 열린다. */
  async function addTunnelToSession(sessionId: string, spec: TunnelSpec) {
    const session = sessions.find((s) => s.id === sessionId);
    if (!session) throw tr("세션이 존재하지 않습니다");
    await saveSession({ ...session, tunnels: [...session.tunnels, spec] });
    reload();
  }

  /** 키 관리 화면에서: 공개키를 저장된 세션의 서버에 배포한다. */
  async function deployKeyTo(source: DeploySource, session: SavedSession) {
    const prepared = await prepareConnect(session, tr("{{name}}에 키 배포", { name: session.name }));
    if (!prepared) return null;
    const { params, toStore } = prepared;
    const result = await deployKey({ source, target: params.target, jumps: params.jumps, sessionId: session.id });
    // 접속에 성공했으니 입력한 비밀번호도 저장한다. 다음 단계에서 인증 방식을 바꿀 수 있으므로 끝까지 기다린다.
    if (toStore.length > 0) await storeSecrets(toStore);
    return result;
  }

  /** 키 관리 화면에서: 서버의 authorized_keys에서 공개키를 지운다. */
  async function undeployKeyFrom(source: DeploySource, session: SavedSession) {
    const prepared = await prepareConnect(session, tr("{{name}}에서 키 제거", { name: session.name }));
    if (!prepared) return null;
    const { params, toStore } = prepared;
    const result = await undeployKey({ source, target: params.target, jumps: params.jumps, sessionId: session.id });
    if (toStore.length > 0) await storeSecrets(toStore);
    return result;
  }

  /**
   * 배포한 키로 세션 인증 방식을 바꾼다. 저장된 비밀번호는 인증 방식이 바뀌면서 지워진다.
   * 계정을 쓰던 세션이면 이 세션만 계정에서 떼어 낸다 (같은 계정의 다른 서버에는 키가 없을 수 있다).
   */
  async function switchSessionToKey(session: SavedSession, key: KeyInfo) {
    await saveSession({ ...session, credentialId: null, authType: "key", keyPath: key.path });
    reload();
  }

  /** 에이전트 키를 배포한 뒤 세션을 SSH 에이전트 로그인으로 바꾸고 그 키를 쓰게 한다. 쓸 에이전트(자동 등)는 그대로 둔다. */
  async function switchSessionToAgent(session: SavedSession, key: AgentKey) {
    await saveSession({ ...session, credentialId: null, authType: "agent", keyPath: null, agentKey: key.fingerprint });
    reload();
  }

  /** 서버에서 키를 지운 뒤, 그 키로 접속하던 세션을 비밀번호 접속으로 되돌린다. */
  async function switchSessionToPassword(session: SavedSession) {
    await saveSession({ ...session, credentialId: null, authType: "password", keyPath: null });
    reload();
  }

  /** 계정 만들기·고치기. 비밀번호를 저장하려면 저장소 잠금을 풀어야 한다. */
  async function persistCredential({ credential, secret, sessionIds }: CredentialFormResult) {
    if (secret.kind === "set" && !(await requestUnlock(tr("비밀번호를 저장하려면 비밀번호 저장소 잠금을 해제하세요.")))) {
      throw tr("비밀번호 저장소 잠금을 해제해야 비밀번호를 저장할 수 있습니다.");
    }
    let saved = await saveCredential(credential);
    try {
      if (secret.kind === "set") await setCredentialSecret(saved.id, secret.value);
      else if (secret.kind === "clear" && saved.hasSecret) await setCredentialSecret(saved.id, null);
      if (sessionIds) saved = await setCredentialSessions(saved.id, sessionIds);
    } finally {
      reload();
    }
    return { ...saved, hasSecret: secret.kind === "set" || (secret.kind === "keep" && saved.hasSecret) };
  }

  /** 세션의 사용자 이름·비밀번호로 계정을 만든다. 저장된 비밀번호를 옮기려면 잠금을 풀어야 한다. */
  async function importCredential(session: SavedSession, name: string) {
    if (session.hasSecret && !(await requestUnlock(tr("저장된 비밀번호를 계정으로 옮기려면 잠금을 해제하세요.")))) {
      throw tr("비밀번호 저장소 잠금을 해제해야 저장된 비밀번호를 옮길 수 있습니다.");
    }
    try {
      await credentialFromSession(session.id, name);
    } finally {
      reload();
    }
  }

  async function removeCredential(credential: Credential) {
    try {
      await deleteCredential(credential.id);
    } finally {
      reload();
    }
  }

  /** 세션을 저장한다. 비밀번호를 저장하려면 저장소 잠금을 풀어야 한다. */
  async function persistSession(session: SavedSession, secret: SecretChange) {
    if (secret.kind === "set" && !(await requestUnlock(tr("비밀번호를 저장하려면 비밀번호 저장소 잠금을 해제하세요.")))) {
      throw tr("비밀번호 저장소 잠금을 해제해야 비밀번호를 저장할 수 있습니다.");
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
      // 빠른 접속에서 계정을 골랐으면 계정에 저장된 비밀번호를 쓴다.
      const credential = session.credentialId ? credentials.find((c) => c.id === session.credentialId) : undefined;
      await connect({ ...session, id: "", hasSecret: !!credential?.hasSecret });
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
      {/* 왼쪽 끝 막대: 패널을 닫아도 늘 보여서 다시 열 수 있다. */}
      <nav className="side-rail" aria-label={tr("왼쪽 패널")}>
        <button
          type="button"
          className={`side-rail-button ${sidebarOpen ? "on" : ""}`}
          onClick={() => toggleSidebar()}
          title={tr("왼쪽 패널 {{value}} (Alt+Shift+B)", { value: sidebarOpen ? tr("닫기") : tr("열기") })}
          aria-pressed={sidebarOpen}
        >
          <SidebarIcon />
        </button>
        <span className="side-rail-spacer" />
        <button
          type="button"
          className="side-rail-button side-rail-language"
          onClick={() => setLanguage(language() === "ko" ? "en" : "ko")}
          title={tr("언어 바꾸기")}
        >
          {language() === "ko" ? "KO" : "EN"}
        </button>
        <button
          type="button"
          className={`side-rail-button ${sidebarOpen && commandsOpen ? "on" : ""}`}
          onClick={toggleCommands}
          title={tr("자주 쓰는 명령어 {{value}} (Alt+Shift+C)", { value: sidebarOpen && commandsOpen ? tr("접기") : tr("펼치기") })}
          aria-pressed={sidebarOpen && commandsOpen}
        >
          <CommandsIcon />
        </button>
        <button type="button" className="side-rail-button" onClick={() => setHelpOpen(true)} title={tr("도움말")}>
          <HelpIcon />
        </button>
        <button type="button" className="side-rail-button" onClick={() => setShortcutsOpen(true)} title={tr("단축키 (Ctrl+Shift+/)")}>
          <KeyboardIcon />
        </button>
      </nav>
      <aside className="sidebar" hidden={!sidebarOpen} style={{ width: sidebarWidth }}>
        <div className="sidebar-scroll">
          <VaultBar
            status={vault}
            onUnlock={() => openVaultDialog("unlock")}
            onLock={lockVault}
            onChangePassword={() => openVaultDialog("change")}
            onSetRemember={setRemember}
          />
          <button type="button" className="quick-connect-button" onClick={() => setForm({ mode: "quick", initial: emptySession })}>
            {tr("빠른 접속")}
            <span className="hint">{tr("주소를 입력해 바로 접속")}</span>
          </button>
          <button type="button" className="sidebar-tool-button" onClick={() => setKeyManager(true)}>
            <KeyIcon />
            {tr("SSH 키 관리")}
            {keys.length > 0 && <span className="session-group-count">{keys.length}</span>}
          </button>
          <button type="button" className="sidebar-tool-button" onClick={() => setCredentialManager(true)}>
            <UserIcon />
            {tr("계정 관리")}
            {credentials.length > 0 && <span className="session-group-count">{credentials.length}</span>}
          </button>
          <button type="button" className="sidebar-tool-button" onClick={() => setHostKeyManager(true)}>
            <ShieldIcon />
            {tr("호스트 키 관리")}
          </button>
          {error && (
            <p className="error" onClick={() => setError(null)} title={tr("클릭해서 닫기")}>
              {error}
            </p>
          )}
          <SessionList
            sessions={sessions}
            groups={groups}
            open={openStates}
            onConnect={(s) => connectTo(s)}
            onSplit={activeTab ? (s) => connectTo(s, "", true) : undefined}
            onToggleFavorite={(s) => setSessionFavorite(s.id, !s.favorite).then(reload, (e) => setError(String(e)))}
            onShowTab={showTab}
            onNew={(group) => setForm({ mode: "edit", initial: { ...emptySession, group: group ?? null } })}
            onImport={setImportSource}
            onEdit={(s) => setForm({ mode: "edit", initial: s })}
            onDuplicate={(s) =>
              setForm({
                mode: "edit",
                initial: { ...s, id: "", name: tr("{{name}} (복사본)", { name: s.name }), lastConnectedAt: null, hasSecret: false, favorite: false },
              })
            }
            onDelete={remove}
            onCreateGroup={(name) => createGroup(name).then(reload)}
            onRenameGroup={(old, name) =>
              renameGroup(old, name).then((renamed) => {
                reload();
                return renamed;
              })
            }
            onDeleteGroup={(name) => deleteGroup(name).then(reload, (e) => setError(String(e)))}
            onMoveSessions={(ids, group) =>
              moveSessions(ids, group).then(reload, (e) => {
                setError(String(e));
                reload();
              })
            }
          />
        </div>
        <CommandSheet
          version={commandsVersion}
          target={activePane && activePane.status.state === "connected" ? activePane.title : null}
          onInsert={(command) => insertCommand(command, false)}
          onRun={(command) => insertCommand(command, true)}
          open={commandsOpen}
          onOpenChange={setCommandsOpen}
        />
      </aside>
      {sidebarOpen && (
        <div
          className="sidebar-resizer"
          role="separator"
          aria-orientation="vertical"
          aria-valuenow={sidebarWidth}
          onPointerDown={startSidebarResize}
          onDoubleClick={resetSidebarWidth}
          title={tr("끌어서 폭 조절 · 더블클릭: 기본 폭")}
        />
      )}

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
                  popout: t.popout,
                  paneIds: paneIds(t.layout),
                };
              })}
              activeId={activeId}
              onSelect={selectTab}
              onClose={closeTab}
              onTabPointerDown={(tabId, e) => dock.begin(e, { kind: "tab", tabId })}
              onContextMenu={(tabId, x, y) => {
                const tab = tabs.find((t) => t.id === tabId);
                if (tab) setMenu({ x, y, tabId, paneId: tab.activePaneId });
              }}
              actions={
                activeTab.popout ? (
                  <>
                    <button
                      type="button"
                      className={`tab-action ${filePanel ? "on files" : ""}`}
                      onClick={() => toggleFilePanel()}
                      aria-pressed={filePanel}
                      title={tr("파일 패널 {{value}} (Alt+Shift+F) · 띄운 탭에서 고른 창의 서버와 내 PC 사이 파일 전송", { value: filePanel ? tr("닫기") : tr("열기") })}
                    >
                      <FilesIcon />
                    </button>
                    {popoutLabels.length > 1 && (
                      <button
                        type="button"
                        className="tab-action"
                        onClick={() => void mergePopouts()}
                        title={tr("띄운 창 하나로 모으기 · 띄운 창 {{count}}개를 분할 창 하나로 묶습니다", { count: popoutLabels.length })}
                      >
                        <TileIcon size={14} />
                      </button>
                    )}
                    <button
                      type="button"
                      className="tab-action"
                      onClick={() => setShortcutsOpen(true)}
                      title={tr("단축키 목록 (Ctrl+Shift+/)")}
                    >
                      <KeyboardIcon />
                    </button>
                  </>
                ) : (
                <>
                  <button
                    type="button"
                    className={`tab-action ${activeTab.broadcast ? "on" : ""}`}
                    onClick={() => toggleBroadcast(activeTab.id)}
                    disabled={paneIds(activeTab.layout).length < 2}
                    aria-pressed={activeTab.broadcast}
                    title={
                      paneIds(activeTab.layout).length < 2
                        ? tr("동기 입력 · 창을 분할하면 쓸 수 있습니다")
                        : tr("동기 입력 {{value}} (Alt+Shift+I) · 이 탭의 모든 창에 같은 내용을 입력", { value: activeTab.broadcast ? tr("끄기") : tr("켜기") })
                    }
                  >
                    <BroadcastIcon />
                  </button>
                  <button
                    type="button"
                    className={`tab-action ${filePanel ? "on files" : ""}`}
                    onClick={() => toggleFilePanel()}
                    aria-pressed={filePanel}
                    title={tr("파일 패널 {{value}} (Alt+Shift+F) · 이 창의 서버와 내 PC 사이 파일 전송", { value: filePanel ? tr("닫기") : tr("열기") })}
                  >
                    <FilesIcon />
                  </button>
                  <button
                    type="button"
                    className="tab-action"
                    onClick={() => floatPane(activeTab.activePaneId)}
                    title={tr("지금 창을 떠 있는 창으로 띄우기 · 원래 자리로 버튼으로 돌려놓음")}
                  >
                    <FloatIcon size={14} />
                  </button>
                  {popoutLabels.length > 1 && (
                    <button
                      type="button"
                      className="tab-action"
                      onClick={() => void mergePopouts()}
                      title={tr("띄운 창 하나로 모으기 · 띄운 창 {{count}}개를 분할 창 하나로 묶습니다", { count: popoutLabels.length })}
                    >
                      <TileIcon size={14} />
                    </button>
                  )}
                  <ViewMenu onSearch={() => setSearchOpen(true)} />
                  <button
                    type="button"
                    className="tab-action"
                    onClick={() => setShortcutsOpen(true)}
                    title={tr("단축키 목록 (Ctrl+Shift+/)")}
                  >
                    <KeyboardIcon />
                  </button>
                  <span className="tab-action-separator" />
                  <button
                    type="button"
                    className="tab-action"
                    onClick={() => splitActive("row")}
                    title={tr("오른쪽으로 분할 (Alt+Shift+=) · 같은 서버에 하나 더 접속")}
                  >
                    <SplitIcon dir="row" />
                  </button>
                  <button
                    type="button"
                    className="tab-action"
                    onClick={() => splitActive("column")}
                    title={tr("아래로 분할 (Alt+Shift+-) · 같은 서버에 하나 더 접속")}
                  >
                    <SplitIcon dir="column" />
                  </button>
                </>
                )
              }
            />
            {searchOpen && (
              <TerminalSearch key={activePane.id} session={activePane.session} onClose={() => setSearchOpen(false)} />
            )}
            {fontToast !== null && <div className="font-toast">{tr("글꼴 {{fontToast}}", { fontToast })}</div>}
            {cleanupNotice && (
              <div className="app-toast" role="status">
                <span>{cleanupNotice}</span>
                <button type="button" className="secondary" onClick={() => setCleanupNotice(null)}>
                  {tr("닫기")}
                </button>
              </div>
            )}
            {activeTab.popout ? (
              <div className="empty popout-placeholder">
                <p>
                  <PopoutIcon size={14} />{" "}{tr("이 탭은 앱 밖의 창에 띄워 두었습니다.")}
                </p>
                <p className="hint">{tr("그 창을 닫거나 \"원래 자리로\"를 누르면 이 자리로 돌아옵니다.")}</p>
                <p className="popout-placeholder-actions">
                  <button type="button" className="secondary" onClick={() => focusWindow(popoutTabLabel(activeTab.id))}>
                    {tr("띄운 창 보기")}
                  </button>
                  <button type="button" onClick={() => returnPopoutTab(activeTab.id)}>
                    {tr("원래 자리로")}
                  </button>
                </p>
              </div>
            ) : (
            <PaneLayoutView
              key={activeTab.id}
              layout={activeTab.layout}
              panes={
                new Map(
                  paneIds(activeTab.layout)
                    .filter((id) => panes[id])
                    .map((id) => [
                      id,
                      paneInfo(
                        panes[id],
                        activeTab.broadcast && paneIds(activeTab.layout).length > 1
                          ? !activeTab.broadcastExcluded.includes(id)
                          : undefined,
                      ),
                    ]),
                )
              }
              activePaneId={activeTab.activePaneId}
              onFocusPane={(id) => {
                focusPane(activeTab.id, id);
                setFocusedFloat(null);
              }}
              onClosePane={closePane}
              onReconnect={reconnect}
              onCancelRetry={cancelAutoReconnect}
              onToggleBroadcast={(id) => toggleBroadcastPane(activeTab.id, id)}
              onEditConnection={editConnection}
              onPaneMenu={(paneId, x, y) => setMenu({ x, y, tabId: activeTab.id, paneId })}
              onResize={(path, ratio) => resizeSplit(activeTab.id, path, ratio)}
              onHeaderPointerDown={(paneId, e) => dock.begin(e, { kind: "pane", paneId })}
              onFloatPane={floatPane}
            />
            )}
          </>
        ) : (
          <div className="empty">
            <p>{tr("열린 세션이 없습니다.")}</p>
            <p className="hint">{tr("왼쪽 목록에서 세션을 더블클릭하거나 \"빠른 접속\"을 누르세요.")}</p>
            {popoutLabels.length > 0 && (
              <p className="hint popout-placeholder-actions">
                {tr("앱 밖에 띄운 창 {{count}}개", { count: popoutLabels.length })}
                {popoutLabels.length > 1 && (
                  <button type="button" className="secondary" onClick={() => void mergePopouts()}>
                    <TileIcon />{" "}{tr("하나로 모으기")}
                  </button>
                )}
              </p>
            )}
            <p className="hint empty-links">
              <button type="button" className="text-button" onClick={() => setHelpOpen(true)}>
                {tr("도움말")}
              </button>
              <button type="button" className="text-button" onClick={() => setShortcutsOpen(true)}>
                {tr("단축키 목록 (F1)")}
              </button>
            </p>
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
          onSwitchSessionToAgent={switchSessionToAgent}
          onSwitchSessionToPassword={switchSessionToPassword}
          onClose={() => setKeyManager(false)}
        />
      )}
      {credentialManager && (
        <CredentialManager
          credentials={credentials}
          sessions={sessions}
          keys={keys}
          onSave={persistCredential}
          onDelete={removeCredential}
          onImport={importCredential}
          onClose={() => setCredentialManager(false)}
        />
      )}
      {hostKeyManager && <KnownHostsManager sessions={sessions} onClose={() => setHostKeyManager(false)} />}
      {form && (
        <SessionEditor
          mode={form.mode}
          initial={form.initial}
          sessions={sessions}
          groups={groups}
          keys={keys}
          credentials={credentials}
          onCreateCredential={persistCredential}
          onSubmit={submitSessionForm}
          onClose={() => setForm(null)}
          reconnect={!!form.paneId}
          initialSecret={form.initialSecret}
        />
      )}
      <div className="float-layer">
        {floats
          .filter((f) => panes[f.paneId] && !f.popout)
          .map((f) => (
            <FloatingPane
              key={f.paneId}
              pane={paneInfo(panes[f.paneId])}
              rect={f.rect}
              z={f.z}
              focused={focusedFloat === f.paneId}
              onFocus={() => focusFloat(f.paneId)}
              onChange={(rect) => setFloats((fs) => fs.map((x) => (x.paneId === f.paneId ? { ...x, rect } : x)))}
              onHeaderPointerDown={(e) => dock.begin(e, { kind: "float", paneId: f.paneId })}
              onReturn={() => returnFloat(f.paneId)}
              onClose={() => closeFloat(f.paneId)}
              onMenu={(x, y) => setMenu({ x, y, tabId: "", paneId: f.paneId })}
              onReconnect={() => reconnect(f.paneId)}
              onCancelRetry={() => cancelAutoReconnect(f.paneId)}
            />
          ))}
      </div>
      {dock.overlay}
      {menu && <ContextMenu x={menu.x} y={menu.y} items={paneMenu(menu.tabId, menu.paneId)} onClose={closeMenu} />}
      {tunnelPaneId && panes[tunnelPaneId] && (
        <TunnelDialog
          title={panes[tunnelPaneId].title}
          connectionId={panes[tunnelPaneId].status.state === "connected" ? panes[tunnelPaneId].session.connectionId : null}
          onSaveToSession={panes[tunnelPaneId].savedId ? (spec) => addTunnelToSession(panes[tunnelPaneId].savedId!, spec) : undefined}
          onClose={() => setTunnelPaneId(null)}
        />
      )}
      {shortcutsOpen && <ShortcutsDialog onClose={() => setShortcutsOpen(false)} />}
      {importSource && (
        <SshConfigImport key={importSource} source={importSource} onImported={reload} onClose={() => setImportSource(null)} />
      )}
      {helpOpen && (
        <HelpDialog
          onClose={() => setHelpOpen(false)}
          onShowShortcuts={() => {
            setHelpOpen(false);
            setShortcutsOpen(true);
          }}
          onCheckUpdate={() => void checkUpdateNow()}
        />
      )}
      {updateView && (
        <UpdateDialog
          view={updateView}
          openConnections={Object.values(panes).filter((p) => p.status.state === "connected").length}
          onClose={() => setUpdateView(null)}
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
      {hostKeyPrompts.length > 0 && (
        <HostKeyDialog
          key={hostKeyPrompts[0].issue.fingerprint}
          issue={hostKeyPrompts[0].issue}
          onAnswer={hostKeyPrompts[0].answer}
        />
      )}
      <AuthPromptDialog onPrompt={bringMainForward} onClosed={refocusTerminal} />
      <PasteConfirmDialog />
    </div>
  );
}

export default App;
