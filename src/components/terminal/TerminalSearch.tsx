import type { ISearchOptions } from "@xterm/addon-search";
import { useEffect, useRef, useState } from "react";

import { isComposing } from "../../lib/ime";
import type { TerminalSession } from "../../lib/terminalSession";
import { terminalSettings } from "../../lib/terminalSettings";
import { themeById } from "../../lib/terminalThemes";
import { tr } from "../../lib/i18n";

interface Props {
  session: TerminalSession;
  onClose: () => void;
}

/** 찾은 곳 표시 색: 지금 테마에 맞춘다 (밝은 배경에서 어두운 표시가 글자를 가리지 않게). */
function decorations(): ISearchOptions["decorations"] {
  const { search } = themeById(terminalSettings().theme);
  return {
    matchBackground: search.match,
    matchBorder: search.matchBorder,
    matchOverviewRuler: search.matchBorder,
    activeMatchBackground: search.active,
    activeMatchBorder: search.activeBorder,
    activeMatchColorOverviewRuler: search.activeBorder,
  };
}

/** 터미널 내용(스크롤백 포함)에서 찾기. 긴 로그에서 원하는 줄로 바로 간다. Enter 다음, Shift+Enter 이전, Esc 닫기. */
export function TerminalSearch({ session, onClose }: Props) {
  const [query, setQuery] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [regex, setRegex] = useState(false);
  const [result, setResult] = useState<{ index: number; count: number } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
    const sub = session.search.onDidChangeResults(({ resultIndex, resultCount }) =>
      setResult({ index: resultIndex, count: resultCount }),
    );
    return () => {
      sub.dispose();
      session.search.clearDecorations();
    };
  }, [session]);

  const options = (incremental: boolean): ISearchOptions => ({ caseSensitive, regex, incremental, decorations: decorations() });

  function find(backward: boolean, incremental = false) {
    if (!query) {
      session.search.clearDecorations();
      setResult(null);
      return;
    }
    try {
      if (backward) session.search.findPrevious(query, options(false));
      else session.search.findNext(query, options(incremental));
    } catch {
      // 정규식이 아직 덜 쳐졌을 때
      setResult({ index: -1, count: 0 });
    }
  }

  // 치는 대로 찾는다.
  useEffect(() => {
    find(false, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, caseSensitive, regex]);

  function close() {
    onClose();
    session.focus();
  }

  return (
    <div className="terminal-search" onMouseDown={(e) => e.stopPropagation()}>
      <input
        ref={inputRef}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={tr("터미널에서 찾기")}
        spellCheck={false}
        className={query && result?.count === 0 ? "no-match" : undefined}
        onKeyDown={(e) => {
          if (isComposing(e)) return;
          if (e.key === "Enter") {
            e.preventDefault();
            find(e.shiftKey);
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            close();
          }
        }}
      />
      <span className="terminal-search-count">
        {query ? (result && result.count > 0 ? `${result.index + 1}/${result.count}` : tr("없음")) : ""}
      </span>
      <button
        type="button"
        className={caseSensitive ? "on" : undefined}
        title={tr("대소문자 구분")}
        aria-pressed={caseSensitive}
        onClick={() => setCaseSensitive(!caseSensitive)}
      >
        Aa
      </button>
      <button type="button" className={regex ? "on" : undefined} title={tr("정규식")} aria-pressed={regex} onClick={() => setRegex(!regex)}>
        .*
      </button>
      <button type="button" title={tr("이전 (Shift+Enter)")} onClick={() => find(true)}>
        ↑
      </button>
      <button type="button" title={tr("다음 (Enter)")} onClick={() => find(false)}>
        ↓
      </button>
      <button type="button" title={tr("닫기 (Esc)")} onClick={close}>
        ×
      </button>
    </div>
  );
}
