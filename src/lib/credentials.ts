import { invoke } from "@tauri-apps/api/core";

import type { AuthType } from "./sessions";

/**
 * Rust `storage::Credential`과 같은 모양. 사용자 이름과 인증 수단을 묶은 계정.
 * 여러 세션이 같은 계정을 쓰면 비밀번호를 한 곳에서 바꾼다. 비밀번호는 저장소에 따로 암호화해 둔다.
 */
export interface Credential {
  id: string;
  /** 구분용 이름 (예: 운영 서버용). 비워 저장하면 사용자 이름이 된다. */
  name: string;
  username: string;
  authType: AuthType;
  keyPath: string | null;
  /** 비밀번호·패스프레이즈가 저장되어 있는지. 저장할 때는 무시된다. */
  hasSecret: boolean;
  /** 이 계정을 쓰는 세션. 저장할 때는 무시된다 (`setCredentialSessions`로 바꾼다). */
  sessionIds: string[];
}

export const emptyCredential: Credential = {
  id: "",
  name: "",
  username: "",
  authType: "password",
  keyPath: null,
  hasSecret: false,
  sessionIds: [],
};

export const listCredentials = () => invoke<Credential[]>("credentials_list");

export const saveCredential = (credential: Credential) => invoke<Credential>("credential_save", { credential });

export const deleteCredential = (id: string) => invoke<void>("credential_delete", { id });

/** 이 계정을 쓸 세션을 정한다. 새로 넣은 세션에 따로 저장돼 있던 비밀번호는 지워진다. */
export const setCredentialSessions = (id: string, sessionIds: string[]) =>
  invoke<Credential>("credential_set_sessions", { id, sessionIds });

/** 세션의 사용자 이름·인증 방식(과 저장된 비밀번호)으로 계정을 만들고 그 세션이 쓰게 한다. 새 계정 ID. */
export const credentialFromSession = (sessionId: string, name: string) =>
  invoke<string>("credential_from_session", { sessionId, name });

/** 저장소가 잠겨 있으면 실패한다. */
export const getCredentialSecret = (id: string) => invoke<string | null>("credential_secret_get", { id });

/** `null`이면 지운다. 저장할 때는 저장소 잠금이 풀려 있어야 한다. */
export const setCredentialSecret = (id: string, secret: string | null) =>
  invoke<void>("credential_secret_set", { id, secret });

export const revealCredentialSecret = (credentialId: string, password: string) =>
  invoke<string | null>("credential_reveal_secret", { credentialId, password });

/** 목록·선택 상자에 보일 이름. 이름이 사용자 이름과 같으면 하나만. */
export const credentialLabel = (c: Pick<Credential, "name" | "username">) =>
  c.name && c.name !== c.username ? `${c.username} · ${c.name}` : c.username;

/** 사용자 이름별로 묶는다 (목록 순서 유지). */
export function groupByUsername(list: Credential[]): [string, Credential[]][] {
  const groups = new Map<string, Credential[]>();
  for (const c of list) groups.set(c.username, [...(groups.get(c.username) ?? []), c]);
  return [...groups];
}
