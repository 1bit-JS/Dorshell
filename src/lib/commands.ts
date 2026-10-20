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

/** 제외 규칙 (.gitignore처럼 한 줄에 하나, `*`·`?`, `!` 예외, `#` 주석). */
export const commandRules = () => invoke<string>("command_rules");
/** 이 규칙을 저장하면 지금 기록에서 빠질 명령. */
export const previewCommandRules = (rules: string) => invoke<string[]>("command_rules_preview", { rules });
/** 이 규칙에서 명령 하나가 빠지는지. */
export const checkCommandRules = (rules: string, command: string) =>
  invoke<boolean>("command_rules_check", { rules, command });
/** 규칙을 저장하고 걸리는 기록(고정한 명령 제외)을 지운다. 지운 개수. */
export const saveCommandRules = (rules: string) => invoke<number>("command_rules_save", { rules });
