import { Channel, invoke } from "@tauri-apps/api/core";

/** Rust `connect::Auth`와 같은 모양. */
export type Auth =
  | { type: "password"; password: string }
  | { type: "key"; keyPath: string; passphrase: string | null };

export interface Target {
  host: string;
  port: number;
  username: string;
  auth: Auth;
}

export interface ConnectParams {
  target: Target;
  /** 점프 서버(ProxyJump). 있으면 이 서버를 거쳐 대상 서버에 접속한다. */
  jump: Target | null;
}

/** Rust `SessionEvent`와 같은 모양. */
export type SessionEvent =
  | { type: "hostKeyLearned"; host: string; fingerprint: string }
  | { type: "closed"; exitStatus: number | null; error: string | null };

export function sshConnect(
  params: ConnectParams & { cols: number; rows: number },
  onData: (data: Uint8Array) => void,
  onEvent: (event: SessionEvent) => void,
): Promise<string> {
  const dataChannel = new Channel<ArrayBuffer>((buf) => onData(new Uint8Array(buf)));
  const eventChannel = new Channel<SessionEvent>(onEvent);
  return invoke("ssh_connect", { ...params, onData: dataChannel, onEvent: eventChannel });
}

export const sshWrite = (id: string, data: string) => invoke<void>("ssh_write", { id, data });

export const sshResize = (id: string, cols: number, rows: number) =>
  invoke<void>("ssh_resize", { id, cols, rows });

export const sshDisconnect = (id: string) => invoke<void>("ssh_disconnect", { id });
