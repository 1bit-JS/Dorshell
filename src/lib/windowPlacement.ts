import { PhysicalPosition, PhysicalSize } from "@tauri-apps/api/dpi";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { type Monitor, availableMonitors } from "@tauri-apps/api/window";

/** 화면 위의 사각형 (실제 픽셀). */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Windows는 창 왼쪽·오른쪽·아래에 보이지 않는 크기 조절 테두리가 있다. 보이는 창 크기는 그만큼 뺀다. */
const invisibleBorder = navigator.userAgent.includes("Windows");

async function measure(win: WebviewWindow) {
  const [position, outer, inner] = await Promise.all([win.outerPosition(), win.outerSize(), win.innerSize()]);
  const border = invisibleBorder ? Math.floor(Math.max(0, outer.width - inner.width) / 2) : 0;
  const visible: Rect = { x: position.x + border, y: position.y, w: outer.width - 2 * border, h: outer.height - border };
  return { position, outer, inner, border, visible };
}

function monitorAt(monitors: Monitor[], x: number, y: number) {
  return monitors.find(
    (m) => x >= m.position.x && x < m.position.x + m.size.width && y >= m.position.y && y < m.position.y + m.size.height,
  );
}

/**
 * 창들이 지금 놓인 모습: 화면에서의 순서(위→아래, 왼쪽→오른쪽)와,
 * `hint` 창(없으면 첫 창)이 있는 모니터에서 그 창들이 차지한 영역(작업 영역 안으로 자른다).
 * 열려 있지 않은 창은 순서 맨 뒤에 둔다.
 */
export async function windowsLayout(labels: string[], hint?: string): Promise<{ order: string[]; area: Rect | null }> {
  const found = await Promise.all(
    labels.map(async (label) => {
      const win = await WebviewWindow.getByLabel(label);
      if (!win) return { label, rect: null };
      if (await win.isMinimized()) return { label, rect: null };
      return { label, rect: (await measure(win)).visible };
    }),
  );
  const placed = found.filter((f): f is { label: string; rect: Rect } => f.rect !== null);
  const monitors = await availableMonitors();
  const anchor = placed.find((p) => p.label === hint) ?? placed[0];
  const center = (r: Rect) => [r.x + r.w / 2, r.y + Math.min(20, r.h / 2)] as const;
  const monitor = anchor ? monitorAt(monitors, ...center(anchor.rect)) : undefined;
  // 위쪽 줄부터, 같은 줄이면 왼쪽부터. 위치가 조금 어긋나도 같은 줄로 보도록 화면 높이의 1/4 단위로 묶는다.
  const band = Math.max(1, Math.round((monitor?.size.height ?? 1000) / 4));
  placed.sort((a, b) => Math.round(a.rect.y / band) - Math.round(b.rect.y / band) || a.rect.x - b.rect.x);
  const order = [...placed.map((p) => p.label), ...found.filter((f) => !f.rect).map((f) => f.label)];
  if (!monitor) return { order, area: null };

  const onMonitor = placed.filter((p) => monitorAt(monitors, ...center(p.rect)) === monitor).map((p) => p.rect);
  const work = monitor.workArea;
  const left = Math.max(work.position.x, Math.min(...onMonitor.map((r) => r.x)));
  const top = Math.max(work.position.y, Math.min(...onMonitor.map((r) => r.y)));
  const right = Math.min(work.position.x + work.size.width, Math.max(...onMonitor.map((r) => r.x + r.w)));
  const bottom = Math.min(work.position.y + work.size.height, Math.max(...onMonitor.map((r) => r.y + r.h)));
  if (right - left < 200 || bottom - top < 120) return { order, area: null };
  return { order, area: { x: left, y: top, w: right - left, h: bottom - top } };
}

/**
 * 창의 보이는 부분이 `area`에 딱 맞게 옮기고 크기를 바꾼다.
 * 배율이 다른 모니터로 옮기면 Windows가 창 크기와 테두리 두께를 그 모니터에 맞게 다시 바꾸므로,
 * 옮긴 뒤 다시 재서 어긋남이 없어질 때까지 몇 번 더 맞춘다.
 */
export async function fitWindow(win: WebviewWindow, area: Rect) {
  if (await win.isMaximized()) await win.unmaximize();
  for (let pass = 0; pass < 3; pass++) {
    const { outer, inner, border } = await measure(win);
    const frameW = Math.max(0, outer.width - inner.width);
    const frameH = Math.max(0, outer.height - inner.height);
    const x = area.x - border;
    const width = Math.max(200, area.w + 2 * border - frameW);
    const height = Math.max(120, area.h + border - frameH);
    await win.setPosition(new PhysicalPosition(x, area.y));
    await win.setSize(new PhysicalSize(width, height));
    await new Promise((resolve) => setTimeout(resolve, 120));
    const after = await measure(win);
    const v = after.visible;
    if (v.x === area.x && v.y === area.y && v.w === area.w && v.h === area.h) return;
  }
}
