import { Channel, invoke } from "@tauri-apps/api/core";

import type { TunnelSpec } from "./tunnels";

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
  /** 접속한 뒤 여는 포트 포워딩. */
  tunnels: TunnelSpec[];
}

/** Rust `SessionEvent`와 같은 모양. */
export type SessionEvent = { type: "closed"; exitStatus: number | null; error: string | null };

export function sshConnect(
  params: ConnectParams & { cols: number; rows: number },
  onData: (data: Uint8Array) => void,
  onEvent: (event: SessionEvent) => void,
): Promise<string> {
  const dataChannel = new Channel<ArrayBuffer>((buf) => onData(new Uint8Array(buf)));
  const eventChannel = new Channel<SessionEvent>(onEvent);
  // 터널은 셸을 열기 전에 열고, 결과를 출력 맨 앞에 한 줄씩 알린다.
  return invoke("ssh_connect", { ...params, onData: dataChannel, onEvent: eventChannel });
}

export const sshWrite = (id: string, data: string) => invoke<void>("ssh_write", { id, data });

export const sshResize = (id: string, cols: number, rows: number) =>
  invoke<void>("ssh_resize", { id, cols, rows });

/** 이 연결의 터미널 출력을 지금 창의 `onData`로 돌린다. 바뀐 뒤에 끝난다. */
export function sshRedirect(id: string, onData: (data: Uint8Array) => void): Promise<void> {
  const onDataChannel = new Channel<ArrayBuffer>((buf) => onData(new Uint8Array(buf)));
  return invoke("ssh_redirect", { id, onData: onDataChannel });
}

export const sshDisconnect = (id: string) => invoke<void>("ssh_disconnect", { id });
