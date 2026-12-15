import { DEFAULT_THEME } from "./terminalThemes";

/**
 * 모든 터미널 창이 같이 쓰는 보기 설정 (테마, 글꼴, 글꼴 크기, 로그 강조, 스크롤백, 자동 재접속, GPU 렌더링). 바꾸면 열린 창에도 바로 적용된다.
 * 이 PC에서만 쓰는 편의 설정이라 localStorage에 둔다.
 */

export interface TerminalSettings {
  /** 색 테마 (`terminalThemes.ts`의 id). 모르는 값이면 기본 테마. */
  theme: string;
  /** 글꼴 이름. 비어 있으면 기본 글꼴 (Cascadia Mono → Consolas → D2Coding). */
  fontFamily: string;
  fontSize: number;
  /** 로그 수준·시각·HTTP 상태 등을 색으로 강조한다. */
  highlight: boolean;
  /** 위로 올려 볼 수 있는 줄 수. */
  scrollback: number;
  /** 연결이 끊기면(셸을 끝낸 경우 말고) 잠시 뒤 다시 연결한다. */
  autoReconnect: boolean;
  /** 터미널을 WebGL(GPU)로 그린다. 쓸 수 없거나 문제가 생기면 기본(DOM) 렌더러로 그린다. */
  gpu: boolean;
  /** 세션 로그 폴더. 비어 있으면 기본 폴더 (문서\Dorshell\logs). */
  logDir: string;
  /** 세션 로그 형식: 글자만(제어 문자 제거) 또는 원본(받은 그대로). */
  logFormat: LogFormat;
  /** 줄마다 시각을 붙인다 (글자만 형식에서만). */
  logTimestamps: boolean;
  /** 앱을 켤 때 이 일수보다 오래된 로그를 지운다. 0이면 지우지 않는다. */
  logKeepDays: number;
}

export type LogFormat = "text" | "raw";
export const LOG_KEEP_CHOICES = [0, 7, 30, 90];

export const FONT_MIN = 9;
export const FONT_MAX = 32;
export const FONT_DEFAULT = 14;
export const SCROLLBACK_CHOICES = [1000, 10000, 50000, 100000];

const KEY = "terminal.settings";
const DEFAULTS: TerminalSettings = {
  theme: DEFAULT_THEME,
  fontFamily: "",
  fontSize: FONT_DEFAULT,
  highlight: true,
  scrollback: 10000,
  autoReconnect: true,
  gpu: true,
  logDir: "",
  logFormat: "text",
  logTimestamps: false,
  logKeepDays: 0,
};

function load(): TerminalSettings {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return { ...DEFAULTS, ...saved };
  } catch {
    return DEFAULTS;
  }
}

let current = load();
const listeners = new Set<(s: TerminalSettings) => void>();

// 다른 창(앱 밖으로 띄운 터미널 창 등)에서 바꾼 설정도 바로 따른다. 같은 저장소를 쓰므로 바뀌면 알려 온다.
window.addEventListener("storage", (e) => {
  if (e.key !== KEY) return;
  current = load();
  for (const listener of listeners) listener(current);
});

export function terminalSettings() {
  return current;
}

export function updateTerminalSettings(patch: Partial<TerminalSettings>) {
  const next = { ...current, ...patch };
  next.fontSize = Math.max(FONT_MIN, Math.min(FONT_MAX, Math.round(next.fontSize)));
  current = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // 저장하지 못해도 이번 실행 동안은 유지된다.
  }
  for (const listener of listeners) listener(next);
}

/** 설정이 바뀔 때마다 불린다. 반환값을 부르면 그만 듣는다. */
export function onTerminalSettings(listener: (s: TerminalSettings) => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
