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
