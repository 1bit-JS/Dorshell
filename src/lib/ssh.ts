import { Channel, invoke } from "@tauri-apps/api/core";

import type { TunnelSpec } from "./tunnels";

/** Rust `connect::Auth`와 같은 모양. */
export type Auth =
  | { type: "password"; password: string }
  | { type: "key"; keyPath: string; passphrase: string | null }
  /** SSH 에이전트의 키. `key`(`SHA256:` 지문)가 있으면 그 키만 쓴다. */
  | { type: "agent"; key: string | null };

export interface Target {
  host: string;
  port: number;
  username: string;
  auth: Auth;
  /** 쓸 SSH 에이전트 (`pageant` 또는 파이프 경로). 비우면 자동으로 찾는다. */
  agent?: string | null;
  /** 셸에서 이 PC의 에이전트를 쓰게 한다 (`ssh -A`). */
  forwardAgent?: boolean;
}

export interface ConnectParams {
  target: Target;
  /** 점프 서버(ProxyJump). 첫 번째부터 차례로 거쳐 대상 서버에 접속한다. */
  jumps: Target[];
  /** 접속한 뒤 여는 포트 포워딩. */
  tunnels: TunnelSpec[];
}

/**
 * Rust `SessionEvent`와 같은 모양. `lost`는 셸이 끝나지 않았는데 연결이 끊긴 경우
 * (네트워크 단절, 서버 응답 없음). 셸을 끝냈거나 앱이 끊었으면 `false`.
 */
export type SessionEvent = { type: "closed"; exitStatus: number | null; error: string | null; lost: boolean };

/** `interactive`가 `false`면 서버가 묻는 질문(인증 코드 등)을 띄우지 않고 접속을 그만둔다 (자동 재접속). */
export function sshConnect(
  params: ConnectParams & { cols: number; rows: number; interactive?: boolean; logKey?: string | null },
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
