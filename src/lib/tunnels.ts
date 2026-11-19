import { invoke } from "@tauri-apps/api/core";

import { tr } from "./i18n";

/** local: 내 PC → 서버 → 목적지 (-L), remote: 서버 → 내 PC → 목적지 (-R), dynamic: SOCKS 프록시 (-D). */
export type TunnelKind = "local" | "remote" | "dynamic";

/** Rust `ssh::TunnelSpec`과 같은 모양. */
export interface TunnelSpec {
  kind: TunnelKind;
  /** 받을 주소. 비우면 로컬·동적은 127.0.0.1, 원격은 서버의 localhost. */
  bindHost: string;
  /** 받을 포트. 0이면 남는 포트를 쓴다. */
  bindPort: number;
  /** 보낼 곳 (동적 터널은 비움). */
  destHost: string;
  destPort: number;
}

/** Rust `ssh::TunnelInfo`와 같은 모양. 열린 연결의 터널 하나. */
export interface TunnelInfo {
  id: string;
  spec: TunnelSpec;
  /** 실제로 받고 있는 포트. 열지 못했으면 `null`. */
  boundPort: number | null;
  error: string | null;
  /** 지금 이어져 있는 연결 수. */
  connections: number;
}

export const emptyTunnel: TunnelSpec = { kind: "local", bindHost: "", bindPort: 0, destHost: "", destPort: 0 };

export const listTunnels = (id: string) => invoke<TunnelInfo[]>("tunnels_list", { id });

export const openTunnel = (id: string, spec: TunnelSpec) => invoke<TunnelInfo>("tunnel_open", { id, spec });

export const retryTunnel = (id: string, tunnelId: string) => invoke<TunnelInfo>("tunnel_retry", { id, tunnelId });

export const closeTunnel = (id: string, tunnelId: string) => invoke<void>("tunnel_close", { id, tunnelId });

export const tunnelKindLetter = (kind: TunnelKind) => ({ local: "L", remote: "R", dynamic: "D" })[kind];

export function bindHostOf(spec: TunnelSpec) {
  return spec.bindHost || (spec.kind === "remote" ? "localhost" : "127.0.0.1");
}

/** 받는 쪽 주소. 받을 포트를 0으로 두었으면 실제로 받는 포트를 보여 준다. */
export function bindAddress(spec: TunnelSpec, boundPort: number | null = null) {
  const port = boundPort ?? (spec.bindPort || tr("자동"));
  return `${bindHostOf(spec)}:${port}`;
}

/**
 * 한 줄 설명. 예) "내 PC 127.0.0.1:5432 → 서버 → db:5432", "서버 localhost:9000 → 내 PC → 127.0.0.1:3000",
 * "내 PC 127.0.0.1:1080 (SOCKS 프록시)".
 */
export function tunnelSummary(spec: TunnelSpec, boundPort: number | null = null) {
  const bind = bindAddress(spec, boundPort);
  const dest = `${spec.destHost}:${spec.destPort}`;
  switch (spec.kind) {
    case "local":
      return tr("내 PC {{bind}} → 서버 → {{dest}}", { bind, dest });
    case "remote":
      return tr("서버 {{bind}} → 내 PC → {{dest}}", { bind, dest });
    case "dynamic":
      return tr("내 PC {{bind}} (SOCKS 프록시)", { bind });
  }
}

/** 다른 PC에서도 들어올 수 있는 주소에 여는지 (모든 주소 또는 루프백이 아닌 주소). */
export function exposesToNetwork(spec: TunnelSpec) {
  const host = bindHostOf(spec).toLowerCase();
  return !(host === "localhost" || host === "::1" || host.startsWith("127."));
}

/** 입력이 다 채워졌는지. 오류 문구를 돌려준다. 문제가 없으면 `null`. */
export function tunnelProblem(spec: TunnelSpec): string | null {
  const port = (n: number) => Number.isInteger(n) && n >= 0 && n < 65536;
  if (!port(spec.bindPort)) return tr("받을 포트가 올바르지 않습니다");
  if (spec.kind === "dynamic") return null;
  if (!spec.destHost.trim()) return tr("목적지 주소를 입력하세요");
  if (!port(spec.destPort) || spec.destPort === 0) return tr("목적지 포트가 올바르지 않습니다");
  return null;
}
