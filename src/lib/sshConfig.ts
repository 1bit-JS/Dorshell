import { invoke } from "@tauri-apps/api/core";

import type { TunnelSpec } from "./tunnels";

/** Rust `ssh_config::HostSettings`(+ `exists`)와 같은 모양. */
export interface SshConfigHost {
  alias: string;
  host: string;
  port: number;
  /** 없으면 이 PC의 사용자 이름으로 가져온다. */
  user: string | null;
  identityFile: string | null;
  /** `IdentityAgent`로 고른 에이전트. 없으면 자동. */
  identityAgent: string | null;
  agentDisabled: boolean;
  forwardAgent: boolean;
  proxyJump: string[];
  tunnels: TunnelSpec[];
  warnings: string[];
  /** 같은 이름의 세션이 이미 있다. 가져오면 건너뛴다. */
  exists: boolean;
  /** 키 파일이 없다 (옮겼거나 지웠다). 가져오면 비밀번호 인증으로 만든다. */
  keyMissing: boolean;
  /** 키 파일은 있지만 읽을 권한이 없다. */
  keyDenied: boolean;
}

export interface SshConfigListing {
  path: string;
  exists: boolean;
  hosts: SshConfigHost[];
  warnings: string[];
}

export interface SshConfigImportReport {
  created: string[];
  skipped: string[];
  warnings: string[];
}

/** `path`가 없으면 `~/.ssh/config`를 읽는다. */
export const readSshConfig = (path: string | null) => invoke<SshConfigListing>("ssh_config_read", { path });

/** `keys`: 가져오기 화면에서 다시 고른 키 파일 (이름 → 경로). 원래 키 대신 쓴다. */
export const importSshConfig = (path: string, aliases: string[], group: string | null, keys: Record<string, string>) =>
  invoke<SshConfigImportReport>("ssh_config_import", { path, aliases, group, keys });

/** 어디서 가져오나: OpenSSH 설정 파일, PuTTY(KiTTY 포함) 저장 세션. */
export type ImportSource = "sshConfig" | "putty";

/** PuTTY 세션 목록. `alias`가 PuTTY 세션 이름이다. */
export interface PuttyListing {
  /** PuTTY·KiTTY 세션 목록이 레지스트리에 없으면 `false`. */
  found: boolean;
  hosts: SshConfigHost[];
  /** SSH가 아니거나 주소가 없어 가져올 수 없는 세션. */
  skipped: { name: string; reason: string }[];
}

export const readPutty = () => invoke<PuttyListing>("putty_read");

export const importPutty = (names: string[], group: string | null, keys: Record<string, string>) =>
  invoke<SshConfigImportReport>("putty_import", { names, group, keys });
