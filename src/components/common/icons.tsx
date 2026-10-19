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
