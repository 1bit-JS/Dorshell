import { relaunch } from "@tauri-apps/plugin-process";
import { type Update, check } from "@tauri-apps/plugin-updater";

/**
 * 자동 업데이트. GitHub Releases의 `latest.json`을 읽어 새 버전이 있는지 보고, 받아서 설치한 뒤 앱을 다시 켠다.
 * 설치 파일은 업데이트 서명 키로 서명되어 있고, 앱에 넣어 둔 공개 키로 확인한 것만 설치한다.
 * 저장소가 비공개인 동안에는 `latest.json`을 받을 수 없어 확인이 실패한다 (켤 때 확인은 조용히 넘어간다).
 */

export type { Update };

interface UpdateSettings {
  /** 앱을 켤 때 하루 한 번 새 버전을 확인한다. */
  auto: boolean;
  /** 마지막으로 확인한 시각 (`Date.now()`). */
  lastCheck: number;
}

const KEY = "updates.settings";
const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULTS: UpdateSettings = { auto: true, lastCheck: 0 };

export function updateSettings(): UpdateSettings {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? "{}") };
  } catch {
    return DEFAULTS;
  }
}

export function saveUpdateSettings(patch: Partial<UpdateSettings>) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...updateSettings(), ...patch }));
  } catch {
    // 저장하지 못하면 다음에 다시 확인할 뿐이다.
  }
}

/** 새 버전이 있으면 돌려준다. 없으면 `null`. 확인하지 못하면 오류를 던진다. */
export async function checkUpdate(): Promise<Update | null> {
  const update = await check();
  saveUpdateSettings({ lastCheck: Date.now() });
  return update;
}

/** 앱을 켤 때: 켜 두었고 하루가 지났으면 확인한다. 실패해도 알리지 않는다. */
export async function checkUpdateOnStart(): Promise<Update | null> {
  const { auto, lastCheck } = updateSettings();
  if (!auto || Date.now() - lastCheck < DAY_MS) return null;
  try {
    return await checkUpdate();
  } catch {
    return null;
  }
}

/** 받아서 설치하고 앱을 다시 켠다. `onProgress`: 받은 바이트, 전체 바이트(모르면 `null`). */
export async function installUpdate(update: Update, onProgress: (done: number, total: number | null) => void) {
  let done = 0;
  let total: number | null = null;
  await update.downloadAndInstall((event) => {
    if (event.event === "Started") total = event.data.contentLength ?? null;
    else if (event.event === "Progress") done += event.data.chunkLength;
    onProgress(done, total);
  });
  // Windows에서는 설치 프로그램이 앱을 닫고 설치하므로 보통 여기까지 오지 않는다.
  await relaunch();
}
