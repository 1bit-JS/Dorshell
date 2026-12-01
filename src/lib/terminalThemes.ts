import type { ITheme } from "@xterm/xterm";

import { tr } from "./i18n";

/**
 * 터미널 색 테마. 터미널 16색과 전경·배경·커서·선택 색, 그리고 로그 강조 색을 함께 정한다.
 * 로그 강조 색은 테마 배경에서 잘 보이도록 테마마다 따로 고른다 (밝은 배경에서 노랑·회색이 묻히지 않게).
 */

/** 로그 강조에 쓰는 색 (`#RRGGBB`만 된다: xterm 장식 API 제약). */
export interface HighlightColors {
  red: string;
  yellow: string;
  green: string;
  blue: string;
  gray: string;
  purple: string;
}

/** 찾기 표시 색 (`#RRGGBB`만 된다). 일치한 글자가 그 테마의 글자색으로 읽혀야 한다. */
export interface SearchColors {
  match: string;
  matchBorder: string;
  active: string;
  activeBorder: string;
}

export interface TerminalTheme {
  id: string;
  /** 보기 메뉴에 보일 이름. */
  label: () => string;
  /** 밝은 배경인지 (미리보기 테두리 등). */
  light: boolean;
  colors: Required<
    Pick<
      ITheme,
      | "foreground"
      | "background"
      | "cursor"
      | "cursorAccent"
      | "selectionBackground"
      | "black"
      | "red"
      | "green"
      | "yellow"
      | "blue"
      | "magenta"
      | "cyan"
      | "white"
      | "brightBlack"
      | "brightRed"
      | "brightGreen"
      | "brightYellow"
      | "brightBlue"
      | "brightMagenta"
      | "brightCyan"
      | "brightWhite"
    >
  >;
  highlight: HighlightColors;
  search: SearchColors;
  /** 서버 프로그램이 배경과 비슷한 글자색을 써도 이 대비까지 올려 그린다 (xterm `minimumContrastRatio`). 없으면 1 (그대로). */
  minimumContrastRatio?: number;
}

/** Solarized (Ethan Schoonover, MIT). 어두운·밝은 테마가 같은 강조색을 쓴다. */
const SOLARIZED_ANSI = {
  black: "#073642",
  red: "#dc322f",
  green: "#859900",
  yellow: "#b58900",
  blue: "#268bd2",
  magenta: "#d33682",
  cyan: "#2aa198",
  white: "#eee8d5",
  brightBlack: "#002b36",
  brightRed: "#cb4b16",
  brightGreen: "#586e75",
  brightYellow: "#657b83",
  brightBlue: "#839496",
  brightMagenta: "#6c71c4",
  brightCyan: "#93a1a1",
  brightWhite: "#fdf6e3",
};

export const THEMES: TerminalTheme[] = [
  {
    // 지금까지 쓰던 색: 배경만 앱에 맞추고 16색은 xterm.js 기본값(Tango 계열)이다.
    id: "default",
    label: () => tr("기본"),
    light: false,
    colors: {
      foreground: "#ffffff",
      background: "#1e1f22",
      cursor: "#ffffff",
      cursorAccent: "#000000",
      selectionBackground: "#ffffff4d",
      black: "#2e3436",
      red: "#cc0000",
      green: "#4e9a06",
      yellow: "#c4a000",
      blue: "#3465a4",
      magenta: "#75507b",
      cyan: "#06989a",
      white: "#d3d7cf",
      brightBlack: "#555753",
      brightRed: "#ef2929",
      brightGreen: "#8ae234",
      brightYellow: "#fce94f",
      brightBlue: "#729fcf",
      brightMagenta: "#ad7fa8",
      brightCyan: "#34e2e2",
      brightWhite: "#eeeeec",
    },
    highlight: { red: "#f0706a", yellow: "#e5c07b", green: "#7ec699", blue: "#61afef", gray: "#7f848e", purple: "#c678dd" },
    search: { match: "#5c4b1a", matchBorder: "#7a6424", active: "#b8862a", activeBorder: "#ffd27a" },
  },
  {
    id: "light",
    label: () => tr("밝은 테마"),
    light: true,
    colors: {
      foreground: "#1f2328",
      background: "#ffffff",
      cursor: "#1f2328",
      cursorAccent: "#ffffff",
      selectionBackground: "#0969da40",
      black: "#24292f",
      red: "#cf222e",
      green: "#116329",
      yellow: "#7d4e00",
      blue: "#0969da",
      magenta: "#8250df",
      cyan: "#1b7c83",
      white: "#6e7781",
      brightBlack: "#57606a",
      brightRed: "#a40e26",
      brightGreen: "#1a7f37",
      brightYellow: "#633c01",
      brightBlue: "#218bff",
      brightMagenta: "#a475f9",
      brightCyan: "#3192aa",
      brightWhite: "#8c959f",
    },
    highlight: { red: "#cf222e", yellow: "#9a6700", green: "#1a7f37", blue: "#0969da", gray: "#6e7781", purple: "#8250df" },
    search: { match: "#fff8c5", matchBorder: "#d4a72c", active: "#ffd33d", activeBorder: "#9a6700" },
  },
  {
    id: "high-contrast",
    label: () => tr("고대비"),
    light: false,
    colors: {
      foreground: "#ffffff",
      background: "#000000",
      cursor: "#ffff00",
      cursorAccent: "#000000",
      selectionBackground: "#3a6ff799",
      black: "#000000",
      red: "#ff4d4d",
      green: "#3df06a",
      yellow: "#ffe14d",
      blue: "#5ca8ff",
      magenta: "#ff6bff",
      cyan: "#3dfcfc",
      white: "#e6e6e6",
      brightBlack: "#8c8c8c",
      brightRed: "#ff8080",
      brightGreen: "#8cff9e",
      brightYellow: "#fff27a",
      brightBlue: "#99c8ff",
      brightMagenta: "#ff9eff",
      brightCyan: "#9efcff",
      brightWhite: "#ffffff",
    },
    highlight: { red: "#ff6b6b", yellow: "#ffe14d", green: "#3df06a", blue: "#5ca8ff", gray: "#b3b3b3", purple: "#ff7bff" },
    search: { match: "#3d3d00", matchBorder: "#b3b300", active: "#6b5600", activeBorder: "#ffff00" },
    minimumContrastRatio: 4.5,
  },
  {
    id: "solarized-dark",
    label: () => "Solarized Dark",
    light: false,
    colors: {
      foreground: "#839496",
      background: "#002b36",
      cursor: "#93a1a1",
      cursorAccent: "#002b36",
      selectionBackground: "#586e7580",
      ...SOLARIZED_ANSI,
    },
    highlight: { red: "#dc322f", yellow: "#b58900", green: "#859900", blue: "#268bd2", gray: "#657b83", purple: "#6c71c4" },
    search: { match: "#0a3d47", matchBorder: "#2aa198", active: "#3d3300", activeBorder: "#b58900" },
  },
  {
    id: "solarized-light",
    label: () => "Solarized Light",
    light: true,
    colors: {
      foreground: "#657b83",
      background: "#fdf6e3",
      cursor: "#586e75",
      cursorAccent: "#fdf6e3",
      selectionBackground: "#93a1a166",
      ...SOLARIZED_ANSI,
    },
    // 밝은 배경에서는 Solarized 노랑·회색이 흐려서 조금 진하게 쓴다.
    highlight: { red: "#dc322f", yellow: "#8a6800", green: "#6c7c00", blue: "#1f72ad", gray: "#6c8187", purple: "#5b60b8" },
    search: { match: "#f7ecc4", matchBorder: "#b58900", active: "#f3dc94", activeBorder: "#8a6800" },
  },
];

export const DEFAULT_THEME = "default";

export function themeById(id: string): TerminalTheme {
  return THEMES.find((t) => t.id === id) ?? THEMES[0];
}

/** 기본 글꼴. 앞의 글꼴에 없는 글자(한글 등)는 뒤의 글꼴로 그린다. */
export const FALLBACK_FONTS = '"Cascadia Mono", Consolas, "D2Coding", monospace';

/** 보기 메뉴에서 고를 수 있게 보여 줄 고정폭 글꼴 (이 PC에 있는 것만 보인다). */
export const FONT_CANDIDATES = [
  "Cascadia Mono",
  "Cascadia Code",
  "Consolas",
  "D2Coding",
  "JetBrains Mono",
  "Fira Code",
  "Source Code Pro",
  "Hack",
  "Ubuntu Mono",
  "Courier New",
  "Lucida Console",
  "NanumGothicCoding",
];

/** 사용자가 고른 글꼴 이름을 CSS 값으로. 비어 있으면 기본 글꼴. 고른 글꼴에 없는 글자는 기본 글꼴로 그린다. */
export function fontFamilyCss(name: string) {
  const clean = name.replace(/["',;{}\\]/g, "").trim();
  return clean ? `"${clean}", ${FALLBACK_FONTS}` : FALLBACK_FONTS;
}

/** 이 PC에 글꼴이 있는지: 없으면 대체 글꼴로 그려져 글자 폭이 같아진다. */
export function fontInstalled(name: string) {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) return true;
  // 한글 두 글자도 넣는다 (한글 전용 고정폭 글꼴은 영문 폭이 다른 글꼴과 같을 수 있다).
  const sample = "mmmmmmmmmmlli10OoWw" + String.fromCharCode(0xd55c, 0xae00);
  return ["monospace", "serif", "sans-serif"].some((fallback) => {
    ctx.font = `48px ${fallback}`;
    const base = ctx.measureText(sample).width;
    ctx.font = `48px "${name}", ${fallback}`;
    return ctx.measureText(sample).width !== base;
  });
}
