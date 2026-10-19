/**
 * 탭 하나 안의 분할 창 배치. 이진 트리로, 잎은 창(pane) 하나, 가지는 두 칸으로 나눈 분할이다.
 * 함수는 모두 새 트리를 돌려주고 원래 트리는 바꾸지 않는다.
 */

/** row: 좌우로 나눔, column: 위아래로 나눔. */
export type SplitDirection = "row" | "column";

export type Layout =
  | { kind: "pane"; id: string }
  | {
      kind: "split";
      dir: SplitDirection;
      /** 첫 칸(a)이 차지하는 비율 (0~1). */
      ratio: number;
      a: Layout;
      b: Layout;
    };

/** 루트에서 분할까지 가는 길. "a"/"b"를 차례로 따라간다. */
export type LayoutPath = ("a" | "b")[];

export type Direction = "left" | "right" | "up" | "down";

const MIN_RATIO = 0.1;

export const paneLayout = (id: string): Layout => ({ kind: "pane", id });

/** 창 ID를 왼쪽 위부터 순서대로. */
export function paneIds(layout: Layout): string[] {
  return layout.kind === "pane" ? [layout.id] : [...paneIds(layout.a), ...paneIds(layout.b)];
}

/** `target` 창을 둘로 나눠 새 창 `newId`를 오른쪽(row) 또는 아래(column)에 둔다. */
export function splitPane(layout: Layout, target: string, newId: string, dir: SplitDirection): Layout {
  if (layout.kind === "pane") {
    return layout.id === target ? { kind: "split", dir, ratio: 0.5, a: layout, b: paneLayout(newId) } : layout;
  }
  return { ...layout, a: splitPane(layout.a, target, newId, dir), b: splitPane(layout.b, target, newId, dir) };
}

/** 창을 지운다. 남은 짝이 부모 자리를 차지한다. 마지막 창이면 `null`. */
export function removePane(layout: Layout, id: string): Layout | null {
  if (layout.kind === "pane") return layout.id === id ? null : layout;
  const a = removePane(layout.a, id);
  const b = removePane(layout.b, id);
  if (!a) return b;
  if (!b) return a;
  return { ...layout, a, b };
}

/** `path`에 있는 분할의 비율을 바꾼다. 한쪽이 너무 작아지지 않게 제한한다. */
export function setRatio(layout: Layout, path: LayoutPath, ratio: number): Layout {
  if (layout.kind === "pane") return layout;
  if (path.length === 0) {
    return { ...layout, ratio: Math.min(1 - MIN_RATIO, Math.max(MIN_RATIO, ratio)) };
  }
  const [head, ...rest] = path;
  return { ...layout, [head]: setRatio(layout[head], rest, ratio) };
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 각 창이 단위 정사각형(0~1) 안에서 차지하는 영역. */
export function paneRects(layout: Layout, rect: Rect = { x: 0, y: 0, w: 1, h: 1 }): Map<string, Rect> {
  if (layout.kind === "pane") return new Map([[layout.id, rect]]);
  const { x, y, w, h } = rect;
  const [ra, rb]: [Rect, Rect] =
    layout.dir === "row"
      ? [
          { x, y, w: w * layout.ratio, h },
          { x: x + w * layout.ratio, y, w: w * (1 - layout.ratio), h },
        ]
      : [
          { x, y, w, h: h * layout.ratio },
          { x, y: y + h * layout.ratio, w, h: h * (1 - layout.ratio) },
        ];
  return new Map([...paneRects(layout.a, ra), ...paneRects(layout.b, rb)]);
}

const EPS = 1e-6;

/**
 * `from` 창에서 `dir` 방향으로 맞닿은 창. 여러 개면 `from`과 가장 많이 겹치는 창을 고른다.
 * 그쪽에 창이 없으면 `null`.
 */
export function neighborPane(layout: Layout, from: string, dir: Direction): string | null {
  const rects = paneRects(layout);
  const r = rects.get(from);
  if (!r) return null;
  let best: { id: string; overlap: number } | null = null;
  for (const [id, o] of rects) {
    if (id === from) continue;
    const touches =
      dir === "left"
        ? Math.abs(o.x + o.w - r.x) < EPS
        : dir === "right"
          ? Math.abs(r.x + r.w - o.x) < EPS
          : dir === "up"
            ? Math.abs(o.y + o.h - r.y) < EPS
            : Math.abs(r.y + r.h - o.y) < EPS;
    if (!touches) continue;
    const horizontal = dir === "left" || dir === "right";
    const overlap = horizontal
      ? Math.min(r.y + r.h, o.y + o.h) - Math.max(r.y, o.y)
      : Math.min(r.x + r.w, o.x + o.w) - Math.max(r.x, o.x);
    if (overlap > EPS && (!best || overlap > best.overlap)) best = { id, overlap };
  }
  return best?.id ?? null;
}
