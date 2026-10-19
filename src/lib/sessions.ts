import { invoke } from "@tauri-apps/api/core";

import type { Target } from "./ssh";

export type AuthType = "password" | "key";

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
  /** 점프 서버로 쓸 다른 세션의 ID. */
  jumpId: string | null;
  lastConnectedAt: number | null;
  /** 암호화된 비밀번호·패스프레이즈가 저장되어 있는지. 저장할 때는 무시된다. */
  hasSecret: boolean;
}

export const listSessions = () => invoke<SavedSession[]>("sessions_list");

export const saveSession = (session: SavedSession) => invoke<SavedSession>("session_save", { session });

export const deleteSession = (id: string) => invoke<void>("session_delete", { id });

export const touchSession = (id: string) => invoke<void>("session_touch", { id });

export const keyNeedsPassphrase = (keyPath: string) => invoke<boolean>("key_needs_passphrase", { keyPath });

/** 저장된 세션에 쓰인 그룹 이름 (중복 없이, 목록 순서대로). */
export const sessionGroups = (sessions: SavedSession[]) => [
  ...new Set(sessions.map((s) => s.group).filter((g): g is string => !!g)),
];

export const sessionAddress = (s: { username: string; host: string; port: number }) =>
  `${s.username}@${s.host}${s.port === 22 ? "" : `:${s.port}`}`;

/** 접속할 때 입력받아야 하는 비밀 정보 하나. */
export interface SecretRequest {
  role: "target" | "jump";
  kind: "password" | "passphrase";
  label: string;
}

export type Secrets = Record<SecretRequest["role"], string | null>;

/**
 * 세션(과 점프 서버)에 접속하려면 어떤 비밀 정보를 물어봐야 하는지 알아낸다.
 * `known`에 이미 값이 있는 쪽은 묻지 않는다.
 */
export async function secretRequests(
  target: SavedSession,
  jump: SavedSession | null,
  known: Secrets = { target: null, jump: null },
): Promise<SecretRequest[]> {
  const requests: SecretRequest[] = [];
  for (const [role, s] of [["jump", jump], ["target", target]] as const) {
    if (!s || known[role] !== null) continue;
    const prefix = role === "jump" ? "점프 서버 " : "";
    if (s.authType === "password") {
      requests.push({ role, kind: "password", label: `${prefix}${sessionAddress(s)} 비밀번호` });
    } else if (s.keyPath && (await keyNeedsPassphrase(s.keyPath))) {
      requests.push({ role, kind: "passphrase", label: `${prefix}키 패스프레이즈 (${s.keyPath})` });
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
      s.authType === "password"
        ? { type: "password", password: secret }
        : { type: "key", keyPath: s.keyPath ?? "", passphrase: secret || null },
  };
}

/** 접속 대상에 들어 있는 비밀번호나 패스프레이즈. 없으면 `null`. */
export function targetSecret(t: Target) {
  return (t.auth.type === "password" ? t.auth.password : t.auth.passphrase) || null;
}

/** 빠른 접속 대상을 저장할 세션으로 바꾼다. 비밀 정보는 버린다. */
export function fromTarget(t: Target, name: string): SavedSession {
  return {
    id: "",
    name,
    group: null,
    host: t.host,
    port: t.port,
    username: t.username,
    authType: t.auth.type,
    keyPath: t.auth.type === "key" ? t.auth.keyPath : null,
    jumpId: null,
    lastConnectedAt: null,
    hasSecret: false,
  };
}

/** 접속 대상과 같은 서버·사용자·인증 방식으로 저장된 세션. */
export function findSavedTarget(sessions: SavedSession[], t: Target) {
  const keyPath = t.auth.type === "key" ? t.auth.keyPath : null;
  return sessions.find(
    (s) =>
      s.host === t.host &&
      s.port === t.port &&
      s.username === t.username &&
      s.authType === t.auth.type &&
      s.keyPath === keyPath &&
      !s.jumpId,
  );
}
