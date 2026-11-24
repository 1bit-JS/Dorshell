import { invoke } from "@tauri-apps/api/core";
import { tr } from "./i18n";

/** Rust `HostKeyIssue`와 같은 모양. */
export interface HostKeyIssue {
  /** unknown: 처음 보는 서버, changed: 기록과 다른 키. */
  kind: "unknown" | "changed";
  host: string;
  port: number;
  algorithm: string;
  fingerprint: string;
  publicKey: string;
  previousFingerprint: string | null;
  /** 기존 기록이 있는 곳. app: 앱 known_hosts, user: ~/.ssh/known_hosts */
  previousSource: "app" | "user" | null;
}

/** known_hosts에 기록된 호스트 키. 해시된 호스트는 `host`가 없다. */
export interface KnownHost {
  host: string | null;
  port: number;
  algorithm: string;
  fingerprint: string;
}

export interface KnownHostsList {
  app: KnownHost[];
  user: KnownHost[];
  userPath: string | null;
}

export const listKnownHosts = () => invoke<KnownHostsList>("known_hosts_list");

export const trustHostKey = (issue: HostKeyIssue) =>
  invoke<void>("known_hosts_trust", { host: issue.host, port: issue.port, publicKey: issue.publicKey });

export const removeKnownHost = (host: KnownHost & { host: string }) =>
  invoke<boolean>("known_hosts_remove", { host: host.host, port: host.port, algorithm: host.algorithm });

export const hostLabel = (host: string, port: number) => (port === 22 ? host : `${host}:${port}`);

/** 접속 명령이 호스트 키 확인을 요구하며 실패했으면 그 내용. */
function hostKeyIssueOf(error: unknown): HostKeyIssue | null {
  if (typeof error === "object" && error !== null && "hostKey" in error) {
    return (error as { hostKey: HostKeyIssue }).hostKey;
  }
  return null;
}

/**
 * 서버까지 가지 못한 접속 실패 (연결 거부, 시간 초과 등). 잠시 뒤 다시 시도하면 될 수 있다.
 * 다른 오류처럼 `String(e)`로 문구를 얻는다.
 */
export class UnreachableError extends Error {
  override toString() {
    return this.message;
  }
}

function unreachableOf(error: unknown): string | null {
  if (typeof error === "object" && error !== null && "unreachable" in error) {
    return String((error as { unreachable: unknown }).unreachable);
  }
  return null;
}

/** 사용자에게 호스트 키를 보여 주고 신뢰 여부를 받는다. App이 대화 상자를 띄우도록 등록한다. */
type Confirmer = (issue: HostKeyIssue) => Promise<boolean>;
let confirmer: Confirmer | null = null;
/** 같은 키를 동시에 여러 창이 물어보면 대화 상자를 한 번만 띄운다. */
const pending = new Map<string, Promise<boolean>>();

export function setHostKeyConfirmer(fn: Confirmer | null) {
  confirmer = fn;
}

function confirm(issue: HostKeyIssue): Promise<boolean> {
  if (!confirmer) return Promise.resolve(false);
  const id = `${issue.host}:${issue.port}:${issue.fingerprint}`;
  let answer = pending.get(id);
  if (!answer) {
    answer = confirmer(issue).finally(() => pending.delete(id));
    pending.set(id, answer);
  }
  return answer;
}

/**
 * 서버에 접속하는 명령을 실행한다. 처음 보는 호스트 키나 바뀐 키 때문에 멈추면 사용자에게 묻고,
 * 신뢰하면 기록한 뒤 다시 실행한다. 점프 서버와 대상 서버를 차례로 물을 수 있다.
 * 다른 오류는 그대로 던진다 (문자열, 서버까지 가지 못했으면 `UnreachableError`).
 * `ask`가 `false`면 묻지 않고 접속을 그만둔다 (자동 재접속).
 */
export async function withHostKeyCheck<T>(run: () => Promise<T>, { ask = true }: { ask?: boolean } = {}): Promise<T> {
  // 점프 서버 + 대상 서버, 그리고 확인하는 사이 키가 또 바뀌는 경우까지 고려한 횟수.
  for (let attempt = 0; ; attempt++) {
    try {
      return await run();
    } catch (error) {
      const unreachable = unreachableOf(error);
      if (unreachable !== null) throw new UnreachableError(unreachable);
      const issue = hostKeyIssueOf(error);
      if (!issue) throw error;
      const label = hostLabel(issue.host, issue.port);
      if (attempt >= 4) throw tr("{{label}} 호스트 키를 확인할 수 없습니다.", { label });
      if (!ask) throw tr("{{label}} 호스트 키를 확인해야 합니다.", { label });
      if (!(await confirm(issue))) {
        throw issue.kind === "changed"
          ? tr("{{label}}의 호스트 키가 기록과 달라 접속을 중단했습니다. 지문: {{fingerprint}}", { label, fingerprint: issue.fingerprint })
          : tr("{{label}} 호스트 키를 신뢰하지 않아 접속을 취소했습니다.", { label });
      }
      // 같은 대화 상자를 기다린 다른 창도 기록하므로, 같은 키를 두 번 써도 줄은 하나만 남는다.
      await trustHostKey(issue);
    }
  }
}
