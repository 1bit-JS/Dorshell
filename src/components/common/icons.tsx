/** 여러 화면에서 쓰는 작은 SVG 아이콘. 색은 `currentColor`를 따른다. */

export function KeyIcon({ size = 12, title }: { size?: number; title?: string }) {
  return (
    <svg
      className="key-icon"
      viewBox="0 0 16 16"
      width={size}
      height={size}
      aria-hidden={title ? undefined : true}
      aria-label={title}
    >
      {title && <title>{title}</title>}
      <circle cx="5" cy="8" r="2.75" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M7.75 8h6M11.5 8v2.25M13.75 8v1.75" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

/** 분할 아이콘. row: 좌우로 나눔, column: 위아래로 나눔. */
export function SplitIcon({ dir, size = 14 }: { dir: "row" | "column"; size?: number }) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true">
      <rect x="2" y="2.5" width="12" height="11" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.3" />
      {dir === "row" ? (
        <path d="M8 2.5v11" stroke="currentColor" strokeWidth="1.3" />
      ) : (
        <path d="M2 8h12" stroke="currentColor" strokeWidth="1.3" />
      )}
    </svg>
  );
}

/** 호스트 키(서버 신원) 아이콘. */
export function ShieldIcon({ size = 12 }: { size?: number }) {
  return (
    <svg className="shield-icon" viewBox="0 0 16 16" width={size} height={size} aria-hidden="true">
      <path
        d="M8 1.75l5.25 2v4c0 3.1-2.2 5.35-5.25 6.5C4.95 13.1 2.75 10.85 2.75 7.75v-4z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
      <path d="M5.75 8l1.6 1.6 3-3.2" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** 접고 펴는 머리줄의 화살표. 열리면 아래를 향한다. */
export function Chevron({ open }: { open: boolean }) {
  return (
    <svg className={`chevron ${open ? "open" : ""}`} viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
      <path d="M6 4l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** 동기 입력 아이콘: 하나의 입력이 여러 창으로 퍼진다. */
export function BroadcastIcon({ size = 14 }: { size?: number }) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true">
      <circle cx="8" cy="8" r="1.6" fill="currentColor" />
      <path
        d="M5.2 5.2a4 4 0 0 0 0 5.6M10.8 5.2a4 4 0 0 1 0 5.6M3.1 3.1a7 7 0 0 0 0 9.8M12.9 3.1a7 7 0 0 1 0 9.8"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
      />
    </svg>
  );
}
