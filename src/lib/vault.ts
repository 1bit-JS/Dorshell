import { invoke } from "@tauri-apps/api/core";

/** Rust `storage::VaultStatus`와 같은 모양. */
export interface VaultStatus {
  /** 마스터 비밀번호가 설정되어 있는지. */
  initialized: boolean;
  unlocked: boolean;
  /** 이 PC(Windows 계정)에서 앱을 시작할 때 자동으로 잠금을 푸는지. */
  remembered: boolean;
  rememberSupported: boolean;
}

export const MIN_MASTER_PASSWORD_LENGTH = 8;

export const vaultStatus = () => invoke<VaultStatus>("vault_status");

/** `remember`: 이 PC에서 앱을 시작할 때 자동으로 잠금을 풀지. */
export const vaultSetup = (password: string, remember: boolean) => invoke<void>("vault_setup", { password, remember });

export const vaultUnlock = (password: string, remember: boolean) =>
  invoke<void>("vault_unlock", { password, remember });

export const vaultSetRemember = (remember: boolean) => invoke<void>("vault_set_remember", { remember });

export const vaultLock = () => invoke<void>("vault_lock");

export const vaultChangePassword = (current: string, next: string) =>
  invoke<void>("vault_change_password", { current, new: next });

/** 저장된 비밀 정보를 모두 지우고 마스터 비밀번호 설정 전 상태로 돌린다. */
export const vaultReset = () => invoke<void>("vault_reset");

/** 저장소가 잠겨 있으면 실패한다. */
export const getSessionSecret = (id: string) => invoke<string | null>("session_secret_get", { id });

/** `null`이면 지운다. 저장할 때는 저장소 잠금이 풀려 있어야 한다. */
export const setSessionSecret = (id: string, secret: string | null) =>
  invoke<void>("session_secret_set", { id, secret });

/** 저장된 비밀 정보를 사용자에게 보여 줄 때. 잠금이 풀려 있어도 마스터 비밀번호를 다시 확인한다. */
export const revealSessionSecret = (sessionId: string, password: string) =>
  invoke<string | null>("vault_reveal_secret", { sessionId, password });
