import { emitTo } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";

import type { Layout } from "./paneLayout";
import type { SessionStatus } from "./terminalSession";

/**
 * 창 밖으로 띄운 터미널 창과 메인 창이 주고받는 메시지.
 * 띄운 창은 연결 하나만 보여 준다. 연결 상태와 탭 배치는 메인 창이 계속 맡는다.
 *
 * 띄우기: 띄운 창이 서버 출력을 넘겨받고(`ssh_redirect`) 메인 창에 그때까지의 화면을 달라고 한다.
 * 되돌리기: 메인 창이 출력을 다시 가져오고 띄운 창에 화면을 달라고 한 뒤 그 창을 닫는다.
 *
 * 띄운 동안 셸 연동 신호(현재 폴더, 끝난 명령)는 띄운 창의 터미널이 받으므로 메인 창에 전해 주고,
 * 연결 종료 알림은 메인 창으로 오므로 띄운 창에 전해 준다.
 *
 * 다시 연결: 띄운 창이 요청하면 메인 창이 접속하고(비밀번호·호스트 키 확인도 메인 창이 맡는다)
 * 그동안의 출력을 `output`으로 보낸다. 연결되면 띄운 창이 출력을 넘겨받고 `flush-request`를 보낸다.
 * 메인 창은 그때까지 보낸 출력 뒤에 빈 `snapshot`으로 답해서 순서가 섞이지 않게 한다.
 */
export type ToMain =
  | { paneId: string; type: "snapshot-request" }
  | { paneId: string; type: "snapshot"; data: string | null }
  | { paneId: string; type: "return" }
  | { paneId: string; type: "cwd"; cwd: string }
  | { paneId: string; type: "command"; command: string; exitCode: number }
  | { paneId: string; type: "reconnect" }
  /** 자동 재접속을 그만둔다. */
  | { paneId: string; type: "cancel-reconnect" }
  | { paneId: string; type: "flush-request" }
  /** 띄운 창에서 창을 닫았다. 메인 창이 연결을 끊고 탭 배치에서도 뺀다. */
  | { paneId: string; type: "close-pane" }
  /** 띄운 창들을 창 하나로 모아 달라 (`label` 창이 있는 모니터에). 띄운 창이 몇 개인지 알려 달라. */
  | { paneId?: undefined; type: "merge"; label: string }
  | { paneId?: undefined; type: "popouts-request"; label: string }
  /** 탭을 통째로 띄운 창: 원래 자리로, 배치(분할·비율·고른 창·동기 입력)가 바뀜. */
  | { paneId?: undefined; type: "return-tab"; tabId: string }
  | ({ paneId?: undefined; type: "layout"; tabId: string } & PopoutTabState);

/** 통째로 띄운 탭에서 띄운 창이 맡는 것. 되돌릴 때 그대로 이어 간다. */
export interface PopoutTabState {
  layout: Layout;
  activePaneId: string;
  broadcast: boolean;
  broadcastExcluded: string[];
}

export type ToPopout =
  | { paneId: string; type: "snapshot-request" }
  | { paneId: string; type: "snapshot"; data: string | null }
  | { paneId: string; type: "status"; status: SessionStatus; connectionId: string | null }
  | { paneId: string; type: "output"; data: string | number[] }
  /** 지금 띄워 둔 창 수 (2개 이상이면 모으기 단추를 보여 준다). */
  | { paneId?: undefined; type: "popouts"; count: number };

export const TO_MAIN = "popout-to-main";
export const TO_POPOUT = "popout-to-window";

/** 화면을 이 시간 안에 못 받으면 받은 것 없이 이어 간다. */
const SNAPSHOT_TIMEOUT_MS = 3000;

export const popoutLabel = (paneId: string) => `popout-${paneId}`;
export const popoutTabLabel = (tabId: string) => `popout-tab-${tabId}`;

/** 띄운 창에 들어 있는 터미널 하나. */
export interface PopoutPaneSpec {
  id: string;
  /** 끊긴 창이면 `null` (화면만 가져온다). */
  connectionId: string | null;
  title: string;
  tooltip: string;
  /** 띄울 때의 터미널 위치 (파일 패널이 거기서 시작한다). */
  cwd: string | null;
  status: SessionStatus;
}

/**
 * 띄운 창이 보여 줄 것. 창 하나만 띄우면 배치가 창 하나뿐이고(`pane`),
 * 탭을 통째로 띄우면 그 탭의 분할 배치 그대로다(`tab`, `key`는 탭 ID).
 */
export interface PopoutSpec {
  kind: "pane" | "tab";
  key: string;
  title: string;
  /** 창 위치·크기를 기억하는 이름. */
  place: string;
  layout: Layout;
  activePaneId: string;
  /** 동기 입력 (탭을 통째로 띄웠을 때). */
  broadcast: boolean;
  broadcastExcluded: string[];
  panes: PopoutPaneSpec[];
}

/** 띄운 창 주소. 보여 줄 것을 주소에 담는다. */
export function popoutUrl(spec: PopoutSpec) {
  return `index.html?${new URLSearchParams({ popout: JSON.stringify(spec) })}`;
}

export function popoutSpec(search: string): PopoutSpec | null {
  const value = new URLSearchParams(search).get("popout");
  if (!value) return null;
  try {
    const spec = JSON.parse(value) as PopoutSpec;
    return spec && Array.isArray(spec.panes) && spec.layout ? spec : null;
  } catch {
    return null;
  }
}

/** 띄운 창의 위치·크기 (논리 픽셀). */
export interface PopoutPlace {
  x: number;
  y: number;
  width: number;
  height: number;
}

const placeKey = (place: string) => `popout.place.${place}`;

export function loadPopoutPlace(place: string): PopoutPlace | null {
  try {
    const value = JSON.parse(localStorage.getItem(placeKey(place)) ?? "null");
    return value && [value.x, value.y, value.width, value.height].every(Number.isFinite) ? value : null;
  } catch {
    return null;
  }
}

export function savePopoutPlace(place: string, value: PopoutPlace) {
  try {
    localStorage.setItem(placeKey(place), JSON.stringify(value));
  } catch {
    // 저장하지 못하면 다음에 기본 위치에서 열린다.
  }
}

export const sendToMain = (msg: ToMain) => emitTo("main", TO_MAIN, msg);

/** 띄운 창에 보낸다. 그 창(`label`)은 메인 창이 안다 (창 하나만 띄웠는지, 탭을 통째로 띄웠는지). */
export const sendToPopout = (label: string, msg: ToPopout) => emitTo(label, TO_POPOUT, msg);

/** 이 창으로 오는 메시지를 듣는다. 해제 함수를 돌려준다. */
export function listenHere<T>(event: string, handler: (msg: T) => void) {
  return getCurrentWebviewWindow().listen<T>(event, (e) => handler(e.payload));
}

/** 상대 창에 화면을 달라고 하고 답을 기다린다. 답이 없으면 `null`. */
export async function requestSnapshot(
  event: typeof TO_MAIN | typeof TO_POPOUT,
  paneId: string,
  ask: () => Promise<void>,
): Promise<string | null> {
  let finish: (data: string | null) => void = () => {};
  const answer = new Promise<string | null>((resolve) => (finish = resolve));
  const unlisten = await listenHere<ToMain | ToPopout>(event, (msg) => {
    if (msg.paneId === paneId && msg.type === "snapshot") finish(msg.data);
  });
  const timer = setTimeout(() => finish(null), SNAPSHOT_TIMEOUT_MS);
  try {
    await ask().catch(() => finish(null));
    return await answer;
  } finally {
    clearTimeout(timer);
    unlisten();
  }
}
