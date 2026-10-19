import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

/** Rust `sftp::FileEntry`와 같은 모양. */
export interface FileEntry {
  name: string;
  path: string;
  kind: "dir" | "file" | "other";
  symlink: boolean;
  size: number;
  /** 유닉스 시간(초). */
  modified: number | null;
  /** 원격 파일 권한 비트. 로컬은 없다. */
  permissions: number | null;
  hidden: boolean;
}

export interface Listing {
  /** 로컬에서 빈 문자열이면 드라이브 목록. */
  path: string;
  parent: string | null;
  entries: FileEntry[];
}

export type Side = "local" | "remote";

export type TransferState = "queued" | "running" | "conflict" | "done" | "failed" | "cancelled";
export type Resolution = "overwrite" | "skip" | "rename" | "resume" | "cancel";

export interface TransferInfo {
  id: string;
  /** 전송을 시작한 창 ID. */
  owner: string;
  direction: "upload" | "download";
  name: string;
  localPath: string;
  remotePath: string;
  isDir: boolean;
  state: TransferState;
  totalBytes: number;
  doneBytes: number;
  filesTotal: number;
  filesDone: number;
  current: string | null;
  bytesPerSec: number;
  error: string | null;
  conflict: {
    path: string;
    sourceSize: number;
    targetSize: number;
    targetModified: number | null;
    canResume: boolean;
  } | null;
}

export const isFinished = (t: TransferInfo) => t.state === "done" || t.state === "failed" || t.state === "cancelled";

// ---- 원격 (SFTP) ----

export const remoteList = (connId: string, path: string) => invoke<Listing>("sftp_list", { connId, path });
export const remoteMkdir = (connId: string, path: string) => invoke<void>("sftp_mkdir", { connId, path });
export const remoteRename = (connId: string, from: string, to: string) =>
  invoke<void>("sftp_rename", { connId, from, to });
export const remoteRemove = (connId: string, paths: string[]) => invoke<void>("sftp_remove", { connId, paths });
export const remoteChmod = (connId: string, path: string, mode: number) =>
  invoke<void>("sftp_chmod", { connId, path, mode });

// ---- 내 PC ----

export const localList = (path: string) => invoke<Listing>("local_list", { path });
export const localHome = () => invoke<string>("local_home");
export const localMkdir = (path: string) => invoke<void>("local_mkdir", { path });
export const localRename = (from: string, to: string) => invoke<void>("local_rename", { from, to });
export const localRemove = (paths: string[]) => invoke<void>("local_remove", { paths });
export const localReveal = (path: string) => invoke<void>("local_reveal", { path });

// ---- 전송 ----

export const uploadFiles = (connId: string, owner: string, localPaths: string[], remoteDir: string) =>
  invoke<string[]>("transfer_upload", { connId, owner, localPaths, remoteDir });
export const downloadFiles = (connId: string, owner: string, remotePaths: string[], localDir: string) =>
  invoke<string[]>("transfer_download", { connId, owner, remotePaths, localDir });
export const listTransfers = () => invoke<TransferInfo[]>("transfer_list");
export const cancelTransfer = (id: string) => invoke<void>("transfer_cancel", { id });
export const retryTransfer = (id: string, connId: string) => invoke<void>("transfer_retry", { id, connId });
export const resolveTransfer = (id: string, resolution: Resolution, applyAll: boolean) =>
  invoke<void>("transfer_resolve", { id, resolution, applyAll });
export const clearTransfers = (ids?: string[]) => invoke<void>("transfer_clear", { ids: ids ?? null });

/** 전송 상태가 바뀔 때마다 불린다. 반환값을 부르면 듣기를 멈춘다. */
export function onTransfer(callback: (info: TransferInfo) => void): () => void {
  const unlisten = listen<TransferInfo>("transfer", (e) => callback(e.payload));
  return () => {
    unlisten.then((stop) => stop());
  };
}

// ---- 경로 ----

/** 원격은 `/`, 로컬은 `\`로 잇는다. */
export function joinPath(side: Side, dir: string, name: string) {
  const sep = side === "remote" ? "/" : "\\";
  return dir.endsWith(sep) ? `${dir}${name}` : `${dir}${sep}${name}`;
}

/** 경로의 위 폴더. 같은 폴더 안에서 이름만 바꿀 때 쓴다. */
export function dirName(side: Side, path: string) {
  const sep = side === "remote" ? "/" : "\\";
  const trimmed = path.length > 1 ? path.replace(/[\\/]+$/, "") : path;
  const i = trimmed.lastIndexOf(sep);
  if (i < 0) return "";
  if (i === 0) return sep;
  // `C:\a` → `C:\`
  if (side === "local" && i === 2 && trimmed[1] === ":") return trimmed.slice(0, 3);
  return trimmed.slice(0, i);
}

// ---- 표시 ----

export function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

export function formatTime(seconds: number | null) {
  if (seconds == null) return "";
  const d = new Date(seconds * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** `0o755` → `rwxr-xr-x` */
export function formatMode(mode: number | null) {
  if (mode == null) return "";
  const chars = "rwxrwxrwx";
  return [...chars].map((c, i) => (mode & (1 << (8 - i)) ? c : "-")).join("");
}

// ---- 편집기 ----

/** Rust `sftp::text::TextFile`. 줄바꿈은 `\n`으로 맞춰서 온다. */
export interface TextFile {
  content: string;
  crlf: boolean;
  bom: boolean;
  modified: number | null;
  size: number;
  permissions: number | null;
}

export type SaveResult =
  | { type: "saved"; modified: number | null; size: number }
  | { type: "exists" }
  | { type: "changed"; modified: number | null };

export const readText = (connId: string, path: string) => invoke<TextFile>("sftp_read_text", { connId, path });

export const writeText = (
  connId: string,
  path: string,
  content: string,
  opts: { crlf: boolean; bom: boolean; expectedModified: number | null; createNew: boolean; mode: number | null },
) => invoke<SaveResult>("sftp_write_text", { connId, path, content, ...opts });

// ---- 셸 연동 (터미널 cd 따라가기) ----

export interface IntegrationStatus {
  installedIn: string[];
  applyCommand: string;
}

export const integrationStatus = (connId: string) => invoke<IntegrationStatus>("shell_integration_status", { connId });
export const installIntegration = (connId: string) => invoke<IntegrationStatus>("shell_integration_install", { connId });
export const removeIntegration = (connId: string) => invoke<IntegrationStatus>("shell_integration_remove", { connId });
