import { type PointerEvent as ReactPointerEvent, type ReactNode, useEffect, useRef, useState } from "react";

import type { DropSide } from "../../lib/paneLayout";
import { tr } from "../../lib/i18n";

/** 끄는 것: 분할된 창 하나, 탭 하나(그 안의 배치 전체), 떠 있는 창. */
export type DragSource =
  | { kind: "pane"; paneId: string }
  | { kind: "tab"; tabId: string }
  | { kind: "float"; paneId: string };

/** 놓을 곳: 어떤 창의 한쪽, 또는 탭 줄의 어느 자리(새 탭·탭 순서). */
export type DropTarget =
  | { kind: "pane"; paneId: string; side: DropSide; rect: DOMRect }
  | { kind: "tabbar"; index: number; x: number; rect: DOMRect };

interface Options {
  /** 이 창에 놓을 수 있는지 (자기 자신·자기 탭에는 못 놓는다). */
  canDropOnPane: (source: DragSource, paneId: string) => boolean;
  /** 끄는 중에 다른 탭 위에 잠깐 머물면 그 탭을 연다 (그 탭의 창 옆에 놓을 수 있게). */
  onHoverTab: (tabId: string) => void;
  onDrop: (source: DragSource, target: DropTarget) => void;
  /** 끄는 동안 커서 옆에 보여 줄 이름. */
  label: (source: DragSource) => string;
}

/** 이만큼 움직여야 끌기로 본다 (그냥 누른 것과 구분). */
const THRESHOLD = 5;
/** 끄는 중 탭 위에 이만큼 머물면 그 탭을 연다. */
const HOVER_SWITCH_MS = 450;

/**
 * 창·탭을 끌어 다른 창 옆이나 탭 줄에 놓는 기능. 포인터 이벤트로 직접 처리한다
 * (Tauri가 파일 끌어 놓기를 받으려고 HTML 끌어 놓기 이벤트를 가로채기 때문).
 */
export function useDockDrag({ canDropOnPane, onHoverTab, onDrop, label }: Options) {
  const [drag, setDrag] = useState<{ source: DragSource; x: number; y: number; target: DropTarget | null } | null>(
    null,
  );
  // 이벤트 처리기는 처음 등록한 것이 끝까지 쓰이므로 최신 콜백을 ref로 본다.
  const options = useRef({ canDropOnPane, onHoverTab, onDrop, label });
  options.current = { canDropOnPane, onHoverTab, onDrop, label };
  const hover = useRef<{ tabId: string; timer: ReturnType<typeof setTimeout> } | null>(null);

  useEffect(() => () => clearTimeout(hover.current?.timer), []);

  function hoverTab(tabId: string | null) {
    if (hover.current?.tabId === tabId) return;
    clearTimeout(hover.current?.timer);
    hover.current = tabId
      ? { tabId, timer: setTimeout(() => options.current.onHoverTab(tabId), HOVER_SWITCH_MS) }
      : null;
  }

  /** 커서 아래에서 놓을 곳을 찾는다. 끄는 떠 있는 창 자신과 표시 막은 건너뛴다. */
  function targetAt(source: DragSource, x: number, y: number): DropTarget | null {
    for (const el of document.elementsFromPoint(x, y)) {
      if (el.closest(".dock-overlay")) continue;
      if (source.kind === "float" && el.closest(`.floating-pane[data-pane-id="${source.paneId}"]`)) continue;

      const tabbar = el.closest<HTMLElement>(".terminal-tabs");
      if (tabbar) {
        const tabEls = [...tabbar.querySelectorAll<HTMLElement>(".terminal-tab[data-tab-id]")];
        const overTab = el.closest<HTMLElement>(".terminal-tab[data-tab-id]");
        hoverTab(source.kind !== "tab" || overTab?.dataset.tabId !== source.tabId ? (overTab?.dataset.tabId ?? null) : null);
        let index = tabEls.length;
        for (const [i, t] of tabEls.entries()) {
          const r = t.getBoundingClientRect();
          if (x < r.left + r.width / 2) {
            index = i;
            break;
          }
        }
        const last = tabEls[tabEls.length - 1];
        const edge =
          tabEls[index]?.getBoundingClientRect().left ??
          last?.getBoundingClientRect().right ??
          tabbar.getBoundingClientRect().left;
        return { kind: "tabbar", index, x: edge, rect: tabbar.getBoundingClientRect() };
      }
      hoverTab(null);

      if (source.kind === "float") return null;
      // 떠 있는 창 아래의 분할 창에는 놓지 않는다 (가려져 있으니).
      if (el.closest(".floating-pane")) return null;
      const paneEl = el.closest<HTMLElement>(".pane-root .pane[data-pane-id]");
      if (!paneEl) continue;
      const paneId = paneEl.dataset.paneId!;
      if (!options.current.canDropOnPane(source, paneId)) return null;
      const r = paneEl.getBoundingClientRect();
      // 가장 가까운 가장자리 쪽 절반에 붙인다.
      const fx = (x - r.left) / r.width;
      const fy = (y - r.top) / r.height;
      const distances: [DropSide, number][] = [
        ["left", fx],
        ["right", 1 - fx],
        ["top", fy],
        ["bottom", 1 - fy],
      ];
      const side = distances.reduce((a, b) => (b[1] < a[1] ? b : a))[0];
      return { kind: "pane", paneId, side, rect: r };
    }
    hoverTab(null);
    return null;
  }

  /**
   * 누른 곳에서 끌기를 시작한다. 조금 움직여야 실제로 끌기가 된다.
   * 떠 있는 창(`float`)은 창 자체가 움직이므로 바로 시작하고, 탭 줄에 놓을 때만 결과가 있다.
   */
  function begin(e: ReactPointerEvent, source: DragSource) {
    if (e.button !== 0) return;
    // 글자 선택이나 브라우저 자체 끌기가 시작되지 않게 한다.
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    let active = source.kind === "float";
    let last: DropTarget | null = null;

    const move = (ev: PointerEvent) => {
      if (!active && Math.hypot(ev.clientX - startX, ev.clientY - startY) < THRESHOLD) return;
      active = true;
      last = targetAt(source, ev.clientX, ev.clientY);
      setDrag({ source, x: ev.clientX, y: ev.clientY, target: last });
    };
    const finish = (drop: boolean) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("keydown", key, true);
      hoverTab(null);
      setDrag(null);
      if (!active) return;
      // 끌고 난 뒤의 click(탭 선택 등)은 무시한다.
      const swallow = (ce: MouseEvent) => {
        ce.stopPropagation();
        ce.preventDefault();
      };
      window.addEventListener("click", swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener("click", swallow, true), 0);
      if (drop && last) options.current.onDrop(source, last);
    };
    const up = () => finish(true);
    // 끄는 중 Esc: 취소.
    const key = (ke: KeyboardEvent) => {
      if (ke.key !== "Escape") return;
      ke.stopPropagation();
      finish(false);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("keydown", key, true);
  }

  const overlay: ReactNode = drag && drag.source.kind !== "float" && (
    <div className="dock-overlay">
      {drag.target?.kind === "pane" && <div className="dock-zone" style={zoneStyle(drag.target)} />}
      {drag.target?.kind === "tabbar" && (
        <div
          className="dock-tab-marker"
          style={{ left: drag.target.x - 1, top: drag.target.rect.top + 4, height: drag.target.rect.height - 8 }}
        />
      )}
      <div className="dock-ghost" style={{ left: drag.x + 14, top: drag.y + 12 }}>
        {options.current.label(drag.source)}
        <span className="hint">
          {drag.target?.kind === "pane"
            ? tr(" → {{value}}에 분할", { value: sideText()[drag.target.side] })
            : drag.target?.kind === "tabbar"
              ? drag.source.kind === "tab"
                ? tr(" → 탭 순서 바꾸기")
                : tr(" → 새 탭으로")
              : ""}
        </span>
      </div>
    </div>
  );

  // 떠 있는 창을 탭 줄 위로 끌 때는 놓일 자리만 표시한다 (창은 스스로 움직인다).
  const floatMarker: ReactNode = drag?.source.kind === "float" && drag.target?.kind === "tabbar" && (
    <div className="dock-overlay">
      <div className="dock-zone" style={{ left: drag.target.rect.left, top: drag.target.rect.top, width: drag.target.rect.width, height: drag.target.rect.height }} />
    </div>
  );

  return { begin, overlay: overlay || floatMarker || null, dragging: drag !== null };
}

const sideText = (): Record<DropSide, string> => ({ left: tr("왼쪽"), right: tr("오른쪽"), top: tr("위"), bottom: tr("아래") });

function zoneStyle({ side, rect }: { side: DropSide; rect: DOMRect }) {
  const half = { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
  if (side === "left") half.width /= 2;
  if (side === "right") {
    half.width /= 2;
    half.left += half.width;
  }
  if (side === "top") half.height /= 2;
  if (side === "bottom") {
    half.height /= 2;
    half.top += half.height;
  }
  return half;
}
