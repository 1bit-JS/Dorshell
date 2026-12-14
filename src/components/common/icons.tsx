import type { ReactNode } from "react";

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

/** 파일 브라우저 아이콘들. 16×16 기준, 선 굵기 1.4. */
function Line({ size = 14, children }: { size?: number; children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 16 16"
      width={size}
      height={size}
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </svg>
  );
}

export function FolderIcon({ size = 14 }: { size?: number }) {
  return (
    <svg className="folder-icon" viewBox="0 0 16 16" width={size} height={size} aria-hidden="true">
      <path
        d="M1.75 4.25c0-.69.56-1.25 1.25-1.25h3.1l1.4 1.5H13c.69 0 1.25.56 1.25 1.25v6.25c0 .69-.56 1.25-1.25 1.25H3c-.69 0-1.25-.56-1.25-1.25z"
        fill="currentColor"
        opacity="0.85"
      />
    </svg>
  );
}

export function FileIcon({ size = 14 }: { size?: number }) {
  return (
    <Line size={size}>
      <path d="M4 1.75h5l3 3v9.5H4z" />
      <path d="M9 1.75v3h3" />
    </Line>
  );
}

export function UpIcon() {
  return (
    <Line>
      <path d="M8 13V3.5M4 7l4-4 4 4" />
    </Line>
  );
}

export function RefreshIcon() {
  return (
    <Line>
      <path d="M13 8a5 5 0 1 1-1.5-3.55M13 2.5v3h-3" />
    </Line>
  );
}

export function HomeIcon() {
  return (
    <Line>
      <path d="M2.5 7.5 8 2.75l5.5 4.75M4 6.5v7h8v-7" />
    </Line>
  );
}

export function DriveIcon() {
  return (
    <Line>
      <rect x="1.75" y="5" width="12.5" height="6" rx="1.2" />
      <path d="M11 8h.5" />
    </Line>
  );
}

export function NewFolderIcon() {
  return (
    <Line>
      <path d="M1.75 4.25c0-.69.56-1.25 1.25-1.25h3.1l1.4 1.5H13c.69 0 1.25.56 1.25 1.25v6.25c0 .69-.56 1.25-1.25 1.25H3c-.69 0-1.25-.56-1.25-1.25z" />
      <path d="M8 6.75v4M6 8.75h4" />
    </Line>
  );
}

export function EyeIcon({ off }: { off?: boolean }) {
  return (
    <Line>
      <path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8s-2.4 4.5-6.5 4.5S1.5 8 1.5 8z" />
      <circle cx="8" cy="8" r="1.8" />
      {off && <path d="M2.5 13.5l11-11" />}
    </Line>
  );
}

/** 탭 줄의 파일 브라우저 버튼. */
export function FilesIcon() {
  return (
    <Line>
      <path d="M1.75 4.25c0-.69.56-1.25 1.25-1.25h3.1l1.4 1.5H13c.69 0 1.25.56 1.25 1.25v6.25c0 .69-.56 1.25-1.25 1.25H3c-.69 0-1.25-.56-1.25-1.25z" />
      <path d="M5.5 9.5h5" />
    </Line>
  );
}

export function NewFileIcon() {
  return (
    <Line>
      <path d="M4 1.75h5l3 3v9.5H4z" />
      <path d="M8 7.5v4M6 9.5h4" />
    </Line>
  );
}

/** 터미널 따라가기: 터미널 프롬프트 모양. */
export function FollowIcon() {
  return (
    <Line>
      <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="1.5" />
      <path d="M4.5 6.5 6.5 8l-2 1.5M8 10h3" />
    </Line>
  );
}

/** 떠 있는 창 (화면 속 작은 창). */
export function FloatIcon({ size = 13 }: { size?: number }) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true">
      <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <rect x="8" y="8" width="5" height="4" rx="0.8" fill="currentColor" />
    </svg>
  );
}

export function KeyboardIcon({ size = 15 }: { size?: number }) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true">
      <rect x="1" y="3.5" width="14" height="9" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.2" />
      <path
        d="M3.5 6h1M6 6h1M8.5 6h1M11 6h1.5M3.5 8.2h1.5M6.5 8.2h1M9 8.2h1M11.5 8.2h1M5 10.4h6"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** 도움말 (원 안의 물음표). */
export function HelpIcon({ size = 15 }: { size?: number }) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true">
      <circle cx="8" cy="8" r="6.4" fill="none" stroke="currentColor" strokeWidth="1.2" />
      <path
        d="M6.2 6.3a1.9 1.9 0 0 1 3.7.4c0 1.3-1.9 1.6-1.9 2.8"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
      <circle cx="8" cy="11.4" r="0.75" fill="currentColor" />
    </svg>
  );
}

/** 계정 (사람 모양). */
export function UserIcon({ size = 12 }: { size?: number }) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true">
      <circle cx="8" cy="5.2" r="2.7" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <path d="M2.8 14c.4-2.9 2.6-4.6 5.2-4.6s4.8 1.7 5.2 4.6" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

/** 왼쪽 패널 열기·닫기 (왼쪽 칸이 있는 창). */
export function SidebarIcon({ size = 15 }: { size?: number }) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true">
      <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <path d="M6 2.5v11" stroke="currentColor" strokeWidth="1.3" />
      <path d="M3 5h1.5M3 7h1.5M3 9h1.5" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" />
    </svg>
  );
}

/** 자주 쓰는 명령어 (프롬프트와 줄 목록). */
export function CommandsIcon({ size = 15 }: { size?: number }) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true">
      <path d="M2 4l2.5 2L2 8" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M7 4.5h7M7 8h7M2 11.5h12" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

/** 앱 밖의 별도 창 (창에서 화살표가 빠져나간다). */
export function PopoutIcon({ size = 13 }: { size?: number }) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true">
      <path d="M7 2.5H3a1.5 1.5 0 0 0-1.5 1.5v8A1.5 1.5 0 0 0 3 13.5h9a1.5 1.5 0 0 0 1.5-1.5V9" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <path d="M9.5 1.8h4.7v4.7M14 2l-6 6" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

/** 띄운 창 하나로 모으기 (바둑판). */
export function TileIcon({ size = 13 }: { size?: number }) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true">
      <rect x="1.5" y="2" width="5.5" height="5.5" rx="1" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <rect x="9" y="2" width="5.5" height="5.5" rx="1" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <rect x="1.5" y="9.5" width="13" height="4.5" rx="1" fill="none" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

/** 원래 자리로 (창 안으로 화살표가 들어온다). */
export function ReturnIcon({ size = 13 }: { size?: number }) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true">
      <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <path d="M10 6.5H6v4M6 10.5l4.5-4.5" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

/** 압정: 항상 위에 두기. */
export function PinIcon({ size = 13 }: { size?: number }) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true">
      <path
        d="M9.8 1.8l4.4 4.4-1.6.6-2.4 2.4.3 3-1.2 1.2-2.6-2.6L3 14.5l-.5-.5 3.7-3.7-2.6-2.6 1.2-1.2 3 .3 2.4-2.4z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** 별: 즐겨찾기. `filled`면 채운 별. */
export function StarIcon({ size = 13, filled = false }: { size?: number; filled?: boolean }) {
  return (
    <svg className="star-icon" viewBox="0 0 16 16" width={size} height={size} aria-hidden="true">
      <path
        d="M8 1.9l1.85 3.85 4.2.55-3.07 2.9.77 4.17L8 11.35l-3.75 2.02.77-4.17-3.07-2.9 4.2-.55z"
        fill={filled ? "currentColor" : "none"}
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** 시계: 최근 접속. */
export function ClockIcon({ size = 13 }: { size?: number }) {
  return (
    <svg className="clock-icon" viewBox="0 0 16 16" width={size} height={size} aria-hidden="true">
      <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <path d="M8 4.8V8l2.2 1.5" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** 상자로 들어오는 화살표: 가져오기. */
export function ImportIcon({ size = 13 }: { size?: number }) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true">
      <path
        d="M8 2v7.5M5 6.5 8 9.5l3-3M3 10.5V13h10v-2.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
