import { invoke } from "@tauri-apps/api/core";

/** Rust `storage::CommandStat`. */
export interface CommandStat {
  command: string;
  count: number;
  lastUsedAt: number;
  pinned: boolean;
  lastHost: string | null;
}

export const listCommands = () => invoke<CommandStat[]>("commands_list");
/** 성공한 명령을 기록한다. 너무 흔하거나 비밀번호가 들어 있어 보이면 기록하지 않고 `false`. */
export const recordCommand = (command: string, host: string | null) =>
  invoke<boolean>("command_record", { command, host });
export const addCommand = (command: string) => invoke<void>("command_add", { command });
export const pinCommand = (command: string, pinned: boolean) => invoke<void>("command_pin", { command, pinned });
export const deleteCommand = (command: string) => invoke<void>("command_delete", { command });
export const clearCommands = () => invoke<void>("commands_clear");
