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

export const importSshConfig = (path: string, aliases: string[], group: string | null) =>
  invoke<SshConfigImportReport>("ssh_config_import", { path, aliases, group });
