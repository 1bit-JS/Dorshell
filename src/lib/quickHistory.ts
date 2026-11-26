/**
 * 빠른 접속 기록: 저장하지 않고 접속에 성공한 `사용자@호스트:포트`. 빠른 접속 창에서 골라 다시 채운다.
 * 비밀 정보가 없으므로 localStorage에 둔다.
 */

export interface QuickEntry {
  username: string;
  host: string;
  port: number;
}

const KEY = "ssh-project.quickConnectHistory";
export const QUICK_HISTORY_LIMIT = 5;

const same = (a: QuickEntry, b: QuickEntry) =>
  a.username === b.username && a.host.toLowerCase() === b.host.toLowerCase() && a.port === b.port;

export function quickHistory(): QuickEntry[] {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    if (!Array.isArray(saved)) return [];
    return saved
      .filter(
        (e): e is QuickEntry =>
          !!e && typeof e.username === "string" && typeof e.host === "string" && typeof e.port === "number" && e.host !== "",
      )
      .slice(0, QUICK_HISTORY_LIMIT);
  } catch {
    return [];
  }
}

function save(list: QuickEntry[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list.slice(0, QUICK_HISTORY_LIMIT)));
  } catch {
    // 저장하지 못하면 기록 없이 쓴다.
  }
}

/** 방금 접속한 대상을 맨 앞에 둔다. 같은 대상이 있으면 앞으로 옮긴다. */
export function rememberQuick(entry: QuickEntry) {
  if (!entry.host) return;
  const item = { username: entry.username, host: entry.host, port: entry.port };
  save([item, ...quickHistory().filter((e) => !same(e, item))]);
}

export function forgetQuick(entry: QuickEntry) {
  save(quickHistory().filter((e) => !same(e, entry)));
}

export const quickLabel = (e: QuickEntry) => `${e.username ? `${e.username}@` : ""}${e.host}${e.port === 22 ? "" : `:${e.port}`}`;
