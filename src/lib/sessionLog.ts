import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useState } from "react";

import { type TerminalSettings, terminalSettings } from "./terminalSettings";
import { tr } from "./i18n";

/**
 * 세션 로그: 터미널 창의 셸 출력을 파일로 남긴다.
 * 기록은 백엔드가 창(pane ID)마다 맡는다. 다시 연결해도, 앱 밖으로 띄워도 같은 창이면 같은 파일에 이어 쓴다.
 * 상태가 바뀌면 백엔드가 모든 창에 `session-log` 이벤트로 알리고, 여기서 창마다 기록 중인 파일을 기억한다.
 */

/** Rust `session_log::LogState`. */
export interface LogState {
  key: string;
  /** 기록 중인 파일. 기록하지 않으면 `null`. */
  path: string | null;
  /** 오류로 기록을 멈췄으면 그 이유. */
  error: string | null;
}

/** Rust `session_log::LogUsage`. */
export interface LogUsage {
  dir: string;
  files: number;
  bytes: number;
}

const paths = new Map<string, string>();
const listeners = new Set<(state: LogState) => void>();

function apply(state: LogState) {
  // 시작한 창은 결과와 이벤트를 둘 다 받는다. 한 번만 알린다.
  if ((paths.get(state.key) ?? null) === state.path && !state.error) return;
  if (state.path) paths.set(state.key, state.path);
  else paths.delete(state.key);
  for (const listener of listeners) listener(state);
}

// 다른 창에서 시작한 기록도 알 수 있게 이벤트를 듣고, 이 창이 열리기 전부터 기록 중인 것도 가져온다.
void listen<LogState>("session-log", (e) => apply(e.payload));
invoke<LogState[]>("session_log_active").then(
  (states) => states.forEach(apply),
  () => {},
);

/** 이 창이 기록 중인 파일. 기록하지 않으면 `null`. */
export const logPath = (key: string) => paths.get(key) ?? null;

/** 기록 상태가 바뀔 때마다 불린다. 반환값을 부르면 그만 듣는다. */
export function onSessionLog(listener: (state: LogState) => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 이 창들 중 기록 중인 것이 있으면 `true` (탭 표시). */
export function useLogging(keys: readonly string[]) {
  const joined = keys.join("\n");
  const [logging, setLogging] = useState(() => keys.some((k) => paths.has(k)));
  useEffect(() => {
    const ids = joined ? joined.split("\n") : [];
    const update = () => setLogging(ids.some((k) => paths.has(k)));
    update();
    return onSessionLog((state) => ids.includes(state.key) && update());
  }, [joined]);
  return logging;
}

function options(name: string, s: TerminalSettings) {
  return {
    dir: s.logDir || null,
    name,
    format: s.logFormat,
    timestamps: s.logFormat === "text" && s.logTimestamps,
  };
}

/**
 * 기록을 시작한다 (보기 메뉴의 폴더·형식으로). 이미 기록 중이면 그 파일을 그대로 쓴다. 파일 경로를 돌려준다.
 * 시작하지 못하면 그 이유를 이 창의 상태 알림으로 보내고 `null`을 돌려준다.
 */
export async function startLog(key: string, name: string) {
  try {
    const state = await invoke<LogState>("session_log_start", { key, options: options(name, terminalSettings()) });
    apply(state);
    return state.path;
  } catch (e) {
    apply({ key, path: logPath(key), error: tr("기록을 시작하지 못했습니다: {{error}}", { error: String(e) }) });
    return null;
  }
}

export const stopLog = (key: string) => invoke<void>("session_log_stop", { key });

/** 창을 닫았다. 기록을 멈추고 잊는다. */
export const forgetLog = (key: string) => invoke<void>("session_log_forget", { key }).catch(() => {});

export const defaultLogDir = () => invoke<string>("session_log_default_dir");

export const logUsage = (dir: string) => invoke<LogUsage>("session_log_usage", { dir: dir || null });

/** `days`일보다 오래된 로그를 지운다. 지운 파일 수. */
export const cleanupLogs = (dir: string, days: number) =>
  invoke<number>("session_log_cleanup", { dir: dir || null, days });

export const openLogDir = (dir: string) => invoke<void>("session_log_open_dir", { dir: dir || null });

/** 로그 파일을 탐색기에서 보여 준다. 아직 출력이 없어 파일이 없으면 그 폴더를 연다. */
export const revealLogFile = (path: string) => invoke<void>("session_log_reveal", { path });

/** 바이트를 사람이 읽기 쉬운 크기로. */
export function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`;
}
