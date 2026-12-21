import { invoke } from "@tauri-apps/api/core";

import { withHostKeyCheck } from "./hostKeys";
import type { Target } from "./ssh";
import { tr } from "./i18n";

export type KeyType = "ed25519" | "rsa4096" | "rsa3072" | "ecdsaP256";
export type KeyFormat = "openssh" | "pem" | "ppk";

/** Rust `keys::manage::KeyInfo`와 같은 모양. */
export interface KeyInfo {
  id: string;
  name: string;
  /** 개인키 파일 경로. */
  path: string;
  publicKey: string;
  /** 앱이 만든(또는 PuTTY 키를 변환해 저장한) 키. 삭제할 때 파일도 지울 수 있다. */
  managed: boolean;
  createdAt: number;
  algorithm: string;
  fingerprint: string;
  comment: string;
  format: KeyFormat | null;
  encrypted: boolean;
  fileMissing: boolean;
  deployments: { sessionId: string; deployedAt: number }[];
}

export type ImportResult = { status: "imported"; key: KeyInfo } | { status: "needsPassphrase" };

export const keyTypes = (): { value: KeyType; label: string; hint: string }[] => [
  { value: "ed25519", label: "Ed25519", hint: tr("권장. 짧고 빠르며 안전합니다.") },
  { value: "rsa4096", label: "RSA 4096", hint: tr("Ed25519를 지원하지 않는 오래된 서버용.") },
  { value: "rsa3072", label: "RSA 3072", hint: tr("RSA가 필요하지만 조금 더 빠른 키가 필요할 때.") },
  { value: "ecdsaP256", label: "ECDSA P-256", hint: tr("ECDSA만 허용하는 환경용.") },
];

export const FORMAT_LABELS: Record<KeyFormat, string> = {
  openssh: "OpenSSH",
  pem: "PEM",
  ppk: "PuTTY",
};

export const listKeys = () => invoke<KeyInfo[]>("keys_list");

export const createKey = (args: { name: string; keyType: KeyType; comment: string; passphrase: string | null }) =>
  invoke<KeyInfo>("key_create", args);

export const importKey = (args: { path: string; name: string; passphrase: string | null }) =>
  invoke<ImportResult>("key_import", args);

export const renameKey = (id: string, name: string) => invoke<void>("key_rename", { id, name });

export const removeKey = (id: string, deleteFiles: boolean) => invoke<void>("key_remove", { id, deleteFiles });

/** `next`가 `null`이면 암호를 푼다. */
export const changeKeyPassphrase = (id: string, current: string | null, next: string | null) =>
  invoke<KeyInfo>("key_change_passphrase", { id, current, new: next });

/** 서버에 배포할 공개키: 등록한 키, 또는 에이전트에 있는 키의 공개키 한 줄. 배포 기록은 등록한 키만 남는다. */
export type DeploySource = { keyId: string } | { publicKey: string };

interface DeployArgs {
  source: DeploySource;
  target: Target;
  jumps: Target[];
  sessionId: string | null;
}

/** 공개키를 서버의 authorized_keys에 추가한다. */
export const deployKey = ({ source, ...args }: DeployArgs) =>
  withHostKeyCheck(() => invoke<{ alreadyPresent: boolean }>("key_deploy", { ...source, ...args }));

/** 서버의 authorized_keys에서 이 공개키 줄을 지운다. */
export const undeployKey = ({ source, ...args }: DeployArgs) =>
  withHostKeyCheck(() => invoke<{ wasPresent: boolean }>("key_undeploy", { ...source, ...args }));

/** 키 파일을 읽을 수 있는지. `denied`: 파일은 있지만 읽을 권한이 없다. */
export type KeyAccess = "ok" | "missing" | "denied";

export const keyFileAccess = (path: string) => invoke<KeyAccess>("key_file_access", { path });

/** 이 PC 사용자에게 키 파일 읽기 권한을 준다. */
export const grantKeyRead = (path: string) => invoke<void>("key_file_grant_read", { path });
