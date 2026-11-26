import type { IDecoration, IDisposable, IMarker, Terminal } from "@xterm/xterm";

import type { HighlightColors } from "./terminalThemes";

/**
 * 로그 강조: 화면에 그려진 줄에서 로그 수준(ERROR·WARN…), 시각, HTTP 4xx/5xx 같은 부분에 글자색을 덧입힌다.
 *
 * 서버가 보낸 데이터는 건드리지 않고 xterm 장식(decoration)으로만 칠하므로 복사·검색·전체 화면 프로그램에
 * 영향이 없다. 이미 색이 있는 글자(journalctl, ls --color 등)는 그대로 둔다. 전체 화면(vim, top 등)에서는 쉰다.
 * 화면이 다시 그려질 때 그 줄을 다시 보고 칠하므로, less처럼 같은 줄을 덮어쓰는 프로그램에서도 맞는다.
 */

/** 칠할 색. 실제 색은 테마가 정한다 (밝은 배경에서도 잘 보이게). */
type Color = keyof HighlightColors;

interface Rule {
  pattern: RegExp;
  color: Color;
}

const RED: Color = "red";
const YELLOW: Color = "yellow";
const GREEN: Color = "green";
const BLUE: Color = "blue";
const GRAY: Color = "gray";
const PURPLE: Color = "purple";

const RULES: Rule[] = [
  // 로그 수준
  { pattern: /\b(?:FATAL|CRITICAL|CRIT|PANIC|EMERG(?:ENCY)?|ALERT|ERROR|ERR|FAIL(?:ED|URE)?|SEVERE)\b/gi, color: RED },
  { pattern: /\b(?:WARN(?:ING)?)\b/gi, color: YELLOW },
  { pattern: /\b(?:INFO|NOTICE)\b/g, color: GREEN },
  { pattern: /\b(?:DEBUG|TRACE|VERBOSE)\b/g, color: GRAY },
  // 예외·스택
  { pattern: /\b[\w.$]*(?:Exception|Error)\b(?=[:\s(]|$)/g, color: RED },
  { pattern: /^Traceback \(most recent call last\):|^\s+at [\w.$<>]+\(.*\)$/g, color: RED },
  // 시각: 2026-10-20T12:34:56.123Z, 2026-10-20 12:34:56,123, Oct 20 12:34:56, 12:34:56.789
  {
    pattern:
      /\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?\b|\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2} \d{2}:\d{2}:\d{2}\b/g,
    color: BLUE,
  },
  // 접근 로그의 HTTP 상태: "GET / HTTP/1.1" 500 1234
  { pattern: /(?<=" )5\d\d(?= )/g, color: RED },
  { pattern: /(?<=" )4\d\d(?= )/g, color: YELLOW },
  { pattern: /(?<=" )[23]\d\d(?= )/g, color: GREEN },
  // IP 주소
  { pattern: /\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, color: PURPLE },
];

/** 한 줄에서 칠할 구간 (글자 위치 기준). 앞의 규칙이 먼저 차지한 구간은 겹치지 않게 건너뛴다. */
export function findHighlights(text: string): { start: number; end: number; color: Color }[] {
  const found: { start: number; end: number; color: Color }[] = [];
  for (const { pattern, color } of RULES) {
    pattern.lastIndex = 0;
    for (const m of text.matchAll(pattern)) {
      const start = m.index ?? 0;
      const end = start + m[0].length;
      if (end > start && !found.some((f) => start < f.end && end > f.start)) found.push({ start, end, color });
    }
  }
  return found.sort((a, b) => a.start - b.start);
}

interface LineDecorations {
  marker: IMarker;
  text: string;
  decorations: IDecoration[];
}

/** 장식이 너무 많으면 오래된 줄부터 지운다 (스크롤백 깊은 곳은 다시 보기 드물다). */
const MAX_LINES = 3000;

export class LogHighlighter {
  private lines: LineDecorations[] = [];
  private enabled = false;
  private listener: IDisposable | null = null;
  private pending: { start: number; end: number } | null = null;
  private scheduled = false;

  constructor(
    private readonly term: Terminal,
    private colors: HighlightColors,
  ) {}

  /** 테마가 바뀌면 칠해 둔 줄을 지우고 새 색으로 다시 칠한다. */
  setColors(colors: HighlightColors) {
    this.colors = colors;
    if (!this.enabled) return;
    this.clear();
    this.queue(0, this.term.rows - 1);
  }

  setEnabled(enabled: boolean) {
    if (enabled === this.enabled) return;
    this.enabled = enabled;
    if (enabled) {
      this.listener = this.term.onRender(({ start, end }) => this.queue(start, end));
      this.queue(0, this.term.rows - 1);
    } else {
      this.listener?.dispose();
      this.listener = null;
      this.clear();
    }
  }

  dispose() {
    this.setEnabled(false);
  }

  private clear() {
    for (const line of this.lines) this.disposeLine(line);
    this.lines = [];
  }

  private disposeLine(line: LineDecorations) {
    for (const d of line.decorations) d.dispose();
    line.marker.dispose();
  }

  /** 출력이 몰릴 때 렌더마다 다시 보지 않도록 한 프레임에 한 번 모아서 본다. */
  private queue(start: number, end: number) {
    this.pending = this.pending
      ? { start: Math.min(this.pending.start, start), end: Math.max(this.pending.end, end) }
      : { start, end };
    if (this.scheduled) return;
    this.scheduled = true;
    requestAnimationFrame(() => {
      this.scheduled = false;
      const rows = this.pending;
      this.pending = null;
      if (rows && this.enabled) this.scan(rows.start, rows.end);
    });
  }

  private scan(startRow: number, endRow: number) {
    const buffer = this.term.buffer.active;
    // 전체 화면 프로그램(대체 화면)에서는 칠하지 않는다.
    if (buffer.type !== "normal") return;
    // 줄 번호(marker.line)는 스크롤백 기준 절대 위치다.
    const cursorAbs = buffer.baseY + buffer.cursorY;
    for (let row = startRow; row <= endRow; row++) {
      const abs = buffer.viewportY + row;
      const line = buffer.getLine(abs);
      if (!line) continue;
      // 한글 같은 넓은 글자는 두 칸이라, 글자 위치 → 칸 위치 표를 같이 만든다.
      let text = "";
      const cols: number[] = [];
      const widths: number[] = [];
      for (let x = 0; x < line.length; x++) {
        const cell = line.getCell(x);
        if (!cell) break;
        const width = cell.getWidth();
        if (width === 0) continue;
        const chars = cell.getChars() || " ";
        for (let i = 0; i < chars.length; i++) {
          text += chars[i];
          cols.push(x);
          widths.push(width);
        }
      }
      text = text.trimEnd();
      const existingIndex = this.lines.findIndex((l) => l.marker.line === abs);
      const existing = existingIndex >= 0 ? this.lines[existingIndex] : null;
      if (existing && existing.text === text) continue;
      if (existing) {
        this.disposeLine(existing);
        this.lines.splice(existingIndex, 1);
      }
      if (!text.trim()) continue;
      const highlights = findHighlights(text)
        .map((h) => ({ x: cols[h.start], end: cols[h.end - 1] + widths[h.end - 1], color: h.color }))
        .filter((h) => {
          // 프로그램이 이미 색을 준 글자는 건드리지 않는다.
          for (let x = h.x; x < h.end; x++) {
            const cell = line.getCell(x);
            if (cell && !cell.isFgDefault()) return false;
          }
          return true;
        });
      if (highlights.length === 0) continue;
      const marker = this.term.registerMarker(abs - cursorAbs);
      if (!marker) continue;
      const decorations = highlights
        .map((h) =>
          this.term.registerDecoration({ marker, x: h.x, width: h.end - h.x, foregroundColor: this.colors[h.color] }),
        )
        .filter((d): d is IDecoration => !!d);
      const entry: LineDecorations = { marker, text, decorations };
      // 스크롤백에서 밀려나 줄이 없어지면 같이 지운다.
      marker.onDispose(() => {
        const i = this.lines.indexOf(entry);
        if (i >= 0) this.lines.splice(i, 1);
        for (const d of decorations) d.dispose();
      });
      this.lines.push(entry);
    }
    while (this.lines.length > MAX_LINES) {
      const old = this.lines.shift()!;
      this.disposeLine(old);
    }
  }
}
