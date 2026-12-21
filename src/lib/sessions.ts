import { invoke } from "@tauri-apps/api/core";

import type { Target } from "./ssh";
import type { TunnelSpec } from "./tunnels";
import { tr } from "./i18n";

export type AuthType = "password" | "key" | "agent";

/** Rust `storage::SavedSession`과 같은 모양. 비밀번호는 따로 암호화해 저장한다 (`vault.ts`). */
export interface SavedSession {
  id: string;
  name: string;
  group: string | null;
  host: string;
  port: number;
  username: string;
  authType: AuthType;
  keyPath: string | null;
  /** 점프 서버로 쓸 다른 세션의 ID. 그 세션에도 점프 서버가 있으면 그것부터 차례로 거친다. */
  jumpId: string | null;
  lastConnectedAt: number | null;
  /** 암호화된 비밀번호·패스프레이즈가 저장되어 있는지. 저장할 때는 무시된다. 계정을 쓰면 계정에 있는지. */
  hasSecret: boolean;
  /**
   * 쓰는 계정 (`credentials.ts`). 있으면 사용자 이름·인증 방식·키·비밀번호는 계정의 것이다
   * (목록에도 계정의 값으로 온다).
   */
  credentialId: string | null;
  /** 접속할 때 여는 포트 포워딩. */
  tunnels: TunnelSpec[];
  /** 에이전트 인증에서 쓸 키의 지문 (`SHA256:...`). 비우면 에이전트의 키를 차례로 시도한다. */
  agentKey: string | null;
  /** 쓸 에이전트: `pageant` 또는 파이프 경로. 비우면 자동. 에이전트 포워딩에도 쓴다. */
  agentPath: string | null;
  /** 셸에서 이 PC의 에이전트를 쓰게 한다 (`ssh -A`). */
  forwardAgent: boolean;
  /** 즐겨찾기 (목록 맨 위에 모아 보여 준다). 저장할 때는 무시된다. `setSessionFavorite`로 바꾼다. */
  favorite: boolean;
  /** 접속하면 바로 셸 출력을 파일로 기록한다 (세션 로그). */
  logAlways: boolean;
}

export const listSessions = () => invoke<SavedSession[]>("sessions_list");

export const saveSession = (session: SavedSession) => invoke<SavedSession>("session_save", { session });

export const deleteSession = (id: string) => invoke<void>("session_delete", { id });

/** 접속에 성공한 시각을 기록한다 (최근 접속). */
export const touchSession = (id: string) => invoke<void>("session_touch", { id });

export const setSessionFavorite = (id: string, favorite: boolean) => invoke<void>("session_set_favorite", { id, favorite });

/** 최근에 접속한 세션 (최근 것부터). */
export const recentSessions = (sessions: SavedSession[], limit: number) =>
  sessions
    .filter((s) => s.lastConnectedAt != null)
    .sort((a, b) => (b.lastConnectedAt ?? 0) - (a.lastConnectedAt ?? 0))
    .slice(0, limit);

export const keyNeedsPassphrase = (keyPath: string) => invoke<boolean>("key_needs_passphrase", { keyPath });

/** 저장된 폴더(그룹) 이름. 세션이 없는 빈 폴더도 있다. 이름 순. */
export const listGroups = () => invoke<string[]>("session_groups_list");

/** 빈 폴더를 만든다. 만든 이름(앞뒤 공백을 지운 것)을 돌려준다. */
export const createGroup = (name: string) => invoke<string>("session_group_create", { name });

/** 폴더 이름을 바꾼다. 이미 있는 폴더 이름이면 두 폴더가 합쳐진다. 바뀐 이름을 돌려준다. */
export const renameGroup = (old: string, name: string) => invoke<string>("session_group_rename", { old, new: name });

/** 폴더를 지운다. 안의 세션은 폴더 밖으로 나온다. */
export const deleteGroup = (name: string) => invoke<void>("session_group_delete", { name });

/** 세션들을 폴더로 옮긴다. `null`이면 폴더 밖으로 꺼낸다. 없는 폴더면 만든다. */
export const moveSessions = (ids: string[], group: string | null) => invoke<void>("sessions_move", { ids, group });

/** 저장된 폴더와 세션에 쓰인 폴더를 합쳐 이름 순으로. */
export function folderNames(groups: string[], sessions: SavedSession[]) {
  const names = new Set(groups);
  for (const s of sessions) if (s.group) names.add(s.group);
  return [...names].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }) || (a < b ? -1 : 1));
}

export const sessionAddress = (s: { username: string; host: string; port: number }) =>
  `${s.username}@${s.host}${s.port === 22 ? "" : `:${s.port}`}`;

/** Rust `ssh::MAX_JUMPS`와 같은 값. */
export const MAX_JUMPS = 8;

/**
 * 세션이 거쳐 가는 점프 서버를 첫 번째(내 PC에서 바로 접속하는 서버)부터 차례로 돌려준다.
 * 점프 서버의 점프 서버도 따라간다. 지워진 세션이나 고리가 있으면 예외.
 */
export function jumpChain(session: SavedSession, sessions: SavedSession[]): SavedSession[] {
  const chain: SavedSession[] = [];
  const seen = new Set([session.id]);
  let next = session.jumpId;
  while (next) {
    const jump = sessions.find((s) => s.id === next);
    if (!jump) throw tr("점프 서버로 지정한 세션이 없습니다");
    if (seen.has(jump.id)) throw tr("점프 서버를 따라가면 이 세션으로 다시 돌아옵니다. 다른 점프 서버를 고르세요.");
    if (chain.length === MAX_JUMPS) throw tr("점프 서버는 {{max}}개까지 거칠 수 있습니다", { max: MAX_JUMPS });
    seen.add(jump.id);
    chain.unshift(jump);
    next = jump.jumpId;
  }
  return chain;
}

/** 이 세션을 점프 서버로 고를 수 있는지. 고르면 `draftId` 세션으로 돌아오는 고리가 생기면 안 된다. */
export function canJumpVia(candidate: SavedSession, draftId: string, sessions: SavedSession[]) {
  if (candidate.id === draftId) return false;
  try {
    const chain = jumpChain(candidate, sessions);
    return chain.length < MAX_JUMPS && !chain.some((s) => s.id === draftId);
  } catch {
    return false;
  }
}

/** `jumpId`를 점프 서버로 고르면 거쳐 가는 세션 이름 (첫 번째부터). 따라갈 수 없으면 빈 목록. */
export function jumpRoute(jumpId: string | null, sessions: SavedSession[]): string[] {
  const jump = jumpId ? sessions.find((s) => s.id === jumpId) : undefined;
  if (!jump) return [];
  try {
    return [...jumpChain(jump, sessions), jump].map((s) => s.name);
  } catch {
    return [];
  }
}

/** 접속할 때 입력받아야 하는 비밀 정보 하나. `role`은 `"target"` 또는 `jumpRole(i)`. */
export interface SecretRequest {
  role: string;
  kind: "password" | "passphrase";
  label: string;
}

/** `i`번째 점프 서버(0부터)의 비밀 정보 이름. */
export const jumpRole = (i: number) => `jump${i}`;

/** 역할별로 이미 아는 비밀 정보. 없는 역할은 아직 모른다. */
export type Secrets = Record<string, string | null | undefined>;

/**
 * 세션(과 점프 서버들)에 접속하려면 어떤 비밀 정보를 물어봐야 하는지 알아낸다.
 * `known`에 이미 값이 있는 쪽은 묻지 않는다. 묻는 순서는 접속하는 순서와 같다.
 */
export async function secretRequests(
  target: SavedSession,
  jumps: SavedSession[],
  known: Secrets = {},
): Promise<SecretRequest[]> {
  const requests: SecretRequest[] = [];
  const hops = [...jumps.map((s, i) => [jumpRole(i), s] as const), ["target", target] as const];
  for (const [role, s] of hops) {
    if (known[role] != null) continue;
    const prefix = role === "target" ? "" : tr("점프 서버 ");
    if (s.authType === "agent") continue;
    if (s.authType === "password") {
      requests.push({ role, kind: "password", label: tr("{{prefix}}{{sessionAddress}} 비밀번호", { prefix, sessionAddress: sessionAddress(s) }) });
    } else if (s.keyPath && (await keyNeedsPassphrase(s.keyPath))) {
      requests.push({ role, kind: "passphrase", label: tr("{{prefix}}키 패스프레이즈 ({{keyPath}})", { prefix, keyPath: s.keyPath }) });
    }
  }
  return requests;
}

/** 저장된 세션과 입력받은 비밀 정보로 접속 대상을 만든다. */
export function toTarget(s: SavedSession, secret: string): Target {
  return {
    host: s.host,
    port: s.port,
    username: s.username,
    auth:
      s.authType === "agent"
        ? { type: "agent", key: s.agentKey }
        : s.authType === "password"
          ? { type: "password", password: secret }
          : { type: "key", keyPath: s.keyPath ?? "", passphrase: secret || null },
    agent: s.agentPath,
    forwardAgent: s.forwardAgent,
  };
}

/** 접속 대상에 들어 있는 비밀번호나 패스프레이즈. 없으면 `null`. */
export function targetSecret(t: Target) {
  if (t.auth.type === "agent") return null;
  return (t.auth.type === "password" ? t.auth.password : t.auth.passphrase) || null;
}
