import { invoke } from "@tauri-apps/api/core";

/** Rust `ssh::agent::AgentKey`와 같은 모양. */
export interface AgentKey {
  /** `SHA256:...`. 세션에는 이 값을 저장해 쓸 키를 고른다. */
  fingerprint: string;
  algorithm: string;
  comment: string;
  certificate: boolean;
  /** `authorized_keys`에 넣을 공개키 한 줄. 인증서면 그 안의 키. */
  publicKey: string;
}

export interface AgentKeys {
  /** 찾은 에이전트 (파이프 경로, `Pageant`). */
  source: string;
  keys: AgentKey[];
}

/** Windows OpenSSH와 같은 기본 파이프 (Bitwarden·1Password도 이 이름을 쓴다). Rust `agent::DEFAULT_PIPE`. */
export const DEFAULT_AGENT_PIPE = "\\\\.\\pipe\\openssh-ssh-agent";
/** 세션에 저장하는 값: Pageant를 쓴다. Rust `agent::PAGEANT`. */
export const PAGEANT = "pageant";

/** 에이전트에 들어 있는 키 목록. `agent`가 비어 있으면 자동으로 찾는다. */
export const agentKeys = (agent: string | null) => invoke<AgentKeys>("agent_keys", { agent });

/** 목록에 보여 줄 키 이름: 설명(주석)이 있으면 그것, 없으면 알고리즘. */
export const agentKeyLabel = (key: AgentKey) =>
  `${key.comment || key.algorithm}${key.certificate ? " (cert)" : ""} · ${shortFingerprint(key.fingerprint)}`;

export const shortFingerprint = (fingerprint: string) =>
  fingerprint.length > 19 ? `${fingerprint.slice(0, 19)}…` : fingerprint;
