import { type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from "react";

import { type FileEntry, type Side, joinPath } from "../../lib/files";
import { isComposing } from "../../lib/ime";
import { tr } from "../../lib/i18n";

interface Props {
  side: Side;
  value: string;
  onChange: (value: string) => void;
  onSubmit: (value: string) => void;
  /** 지금 목록이 보여 주는 폴더. 구분자 없이 이름만 쳤을 때 이 폴더에서 찾는다. */
  currentPath: string;
  /** 폴더 내용 (자동 완성 후보를 찾을 때). */
  listDir: (path: string) => Promise<FileEntry[]>;
  showHidden: boolean;
  placeholder: string;
  disabled: boolean;
  /** Esc: 주소를 지금 폴더로 되돌린다. */
  onRevert: () => void;
}

/** Tab으로 차례로 고르는 중인 후보. */
interface Cycle {
  candidates: { label: string; value: string }[];
  index: number;
  /** Tab을 누르기 전에 친 값. 취소하면 이 값으로 돌아간다. */
  original: string;
}

const MAX_SHOWN = 10;

/**
 * 한 단계 위 폴더 (끝에 구분자를 남긴다).
 * `/home/u/workspace/` → `/home/u/`, `/home/u/wor` → `/home/u/`, `C:\Users\` → `C:\`
 */
export function parentInput(side: "local" | "remote", text: string) {
  const isSep = (c: string) => c === "/" || (side === "local" && c === "\\");
  let end = text.length;
  while (end > 0 && isSep(text[end - 1])) end--;
  let cut = end - 1;
  while (cut >= 0 && !isSep(text[cut])) cut--;
  // 맨 위: 서버는 `/`, 내 PC는 드라이브 목록(빈 문자열).
  if (cut < 0) return side === "remote" ? "/" : "";
  return text.slice(0, cut + 1);
}

/**
 * 경로 입력 칸. Tab을 누르면 마지막 구분자 뒤에 친 글자로 시작하는 폴더를 채운다.
 * 후보가 하나면 채우고 구분자까지 붙여, 다시 Tab을 누르면 그 안에서 찾는다.
 * 여럿이면 이름순으로 하나씩 돌아가며 채운다 (Shift+Tab은 거꾸로).
 * 예: work, workspace, workspaces가 있을 때 `w` + Tab → work → workspace → workspaces → work ...
 */
export function PathInput(props: Props) {
  const { side } = props;
  const [cycle, setCycle] = useState<Cycle | null>(null);
  /** 채우지 못했을 때 이유. 잠깐 보여 주고 사라진다. */
  const [message, setMessage] = useState<string | null>(null);
  const messageTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const busy = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const sep = side === "remote" ? "/" : "\\";
  /** 바뀐 값이 사용자가 직접 친 것인지. 아니면(폴더 이동·자동 완성) 커서를 끝으로 옮긴다. */
  const typed = useRef(false);

  // 칸이 좁아도 경로의 끝(지금 폴더 이름, 치던 곳)이 보이게 한다.
  useLayoutEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    if (typed.current) {
      typed.current = false;
      return;
    }
    if (document.activeElement === input) input.setSelectionRange(input.value.length, input.value.length);
    input.scrollLeft = input.scrollWidth;
  }, [props.value]);

  // 창 크기가 바뀌어도 끝이 보이게 한다 (치는 중이 아닐 때).
  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    const observer = new ResizeObserver(() => {
      if (document.activeElement !== input) input.scrollLeft = input.scrollWidth;
    });
    observer.observe(input);
    return () => observer.disconnect();
  }, []);

  function fail(text: string) {
    setMessage(text);
    clearTimeout(messageTimer.current);
    messageTimer.current = setTimeout(() => setMessage(null), 3000);
  }

  function choose(next: Cycle, index: number) {
    setCycle({ ...next, index });
    props.onChange(next.candidates[index].value);
  }

  async function complete(backward: boolean) {
    const text = props.value;
    // 방금 채운 후보 그대로면 다음 후보로 넘어간다.
    if (cycle && cycle.candidates[cycle.index]?.value === text) {
      const n = cycle.candidates.length;
      choose(cycle, (cycle.index + (backward ? n - 1 : 1)) % n);
      return;
    }
    if (busy.current) return;
    busy.current = true;
    try {
      const cut = side === "remote" ? text.lastIndexOf("/") : Math.max(text.lastIndexOf("\\"), text.lastIndexOf("/"));
      const dir = cut >= 0 ? text.slice(0, cut + 1) : null;
      const prefix = text.slice(cut + 1);
      const where = dir ?? props.currentPath;
      let entries: FileEntry[];
      try {
        entries = await props.listDir(where);
      } catch (e) {
        if (inputRef.current?.value === text) fail(tr("{{value}}을(를) 읽을 수 없습니다: {{e}}", { value: where || tr("드라이브 목록"), e }));
        return;
      }
      // 기다리는 사이에 사용자가 더 쳤으면 버린다.
      if (inputRef.current?.value !== text) return;

      const wantHidden = props.showHidden || prefix.startsWith(".");
      const dirs = entries.filter((e) => e.kind === "dir" && (wantHidden || !e.hidden));
      // 서버는 대소문자를 가려서 먼저 찾고, 없으면 가리지 않고 찾는다. Windows는 처음부터 가리지 않는다.
      const find = (fold: (s: string) => string) =>
        dirs
          .filter((e) => fold(e.name).startsWith(fold(prefix)))
          .sort((a, b) => (fold(a.name) < fold(b.name) ? -1 : fold(a.name) > fold(b.name) ? 1 : 0));
      const lower = (s: string) => s.toLowerCase();
      let found = find(side === "local" ? lower : (s) => s);
      if (found.length === 0 && side === "remote") found = find(lower);
      const matches = found.map((e) => ({
          label: e.name,
          // 친 경로는 그대로 두고 이름만 붙인다. 이름만 쳤으면 지금 폴더 기준 전체 경로.
          value: dir !== null ? `${dir}${e.name}` : props.currentPath ? joinPath(side, props.currentPath, e.name) : e.path,
        }));

      if (matches.length === 0) {
        const hiddenOnly = !wantHidden && entries.some((e) => e.kind === "dir" && e.hidden && e.name.startsWith(prefix));
        fail(
          tr("{{value}}에 \"{{prefix}}\"(으)로 시작하는 폴더가 없습니다", { value: where || tr("드라이브 목록"), prefix }) +
            (hiddenOnly ? tr(" (숨김 폴더만 있습니다)") : tr(" · 폴더 {{count}}개, 전체 {{count2}}개 중", { count: dirs.length, count2: entries.length })),
        );
        return;
      }
      if (matches.length === 1) {
        setCycle(null);
        const value = matches[0].value;
        // 하나로 정해졌으면 그 폴더로 바로 들어간다. 다시 Tab을 누르면 그 안에서 찾는다.
        const folder = value.endsWith(sep) ? value : `${value}${sep}`;
        props.onChange(folder);
        props.onSubmit(folder);
        return;
      }
      const first = backward ? matches.length - 1 : 0;
      choose({ candidates: matches, index: first, original: text }, first);
    } finally {
      busy.current = false;
    }
  }

  /** 후보 고르기를 그만두고 Tab을 누르기 전 값으로 돌아간다. */
  function cancel() {
    if (cycle) props.onChange(cycle.original);
    setCycle(null);
  }

  /** 경로를 한 단계 위로 (끝의 폴더 이름이나 치던 글자를 지운다). */
  function goUp() {
    setCycle(null);
    setMessage(null);
    // 위 폴더는 언제나 있는 폴더라서 바로 그 목록을 보여 준다.
    const parent = parentInput(side, props.value);
    props.onChange(parent);
    props.onSubmit(parent);
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (isComposing(e)) return;
    if (e.key === "Tab" && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      complete(e.shiftKey);
    } else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && cycle) {
      e.preventDefault();
      const n = cycle.candidates.length;
      choose(cycle, (cycle.index + (e.key === "ArrowDown" ? 1 : n - 1)) % n);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (cycle) cancel();
      else props.onRevert();
    } else if (e.key === "Backspace" && e.ctrlKey) {
      e.preventDefault();
      goUp();
    } else if (e.key === "Enter") {
      setCycle(null);
    }
  }

  // 후보가 많으면 고른 항목이 보이도록 보여 줄 범위를 옮긴다.
  const start = cycle ? Math.max(0, Math.min(cycle.index - Math.floor(MAX_SHOWN / 2), cycle.candidates.length - MAX_SHOWN)) : 0;
  const shown = cycle?.candidates.slice(start, start + MAX_SHOWN) ?? [];

  return (
    <form
      className="file-path"
      onSubmit={(e) => {
        e.preventDefault();
        setCycle(null);
        props.onSubmit(props.value);
      }}
    >
      <input
        ref={inputRef}
        className={message ? "no-match" : undefined}
        value={props.value}
        onChange={(e) => {
          setCycle(null);
          setMessage(null);
          typed.current = true;
          props.onChange(e.target.value);
        }}
        onKeyDown={onKeyDown}
        onBlur={(e) => {
          setCycle(null);
          // 다른 곳을 누르면 맨 앞으로 돌아가 버리므로 다시 끝을 보여 준다.
          const input = e.currentTarget;
          requestAnimationFrame(() => (input.scrollLeft = input.scrollWidth));
        }}
        placeholder={props.placeholder}
        spellCheck={false}
        disabled={props.disabled}
        title={props.value ? tr("{{value}}\nTab: 폴더 이름 자동 완성 · Ctrl+Backspace: 상위 폴더", { value: props.value }) : tr("Tab: 폴더 이름 자동 완성")}
      />
      {message && !cycle && <div className="path-candidates path-message">{message}</div>}
      {cycle && (
        <ul className="path-candidates" role="listbox">
          {start > 0 && <li className="more">{tr("위로 {{start}}개 더", { start })}</li>}
          {shown.map((c, i) => (
            <li
              key={c.value}
              role="option"
              aria-selected={start + i === cycle.index}
              className={start + i === cycle.index ? "active" : undefined}
              // 입력 칸의 포커스를 잃지 않도록 mousedown에서 고른다.
              onMouseDown={(e) => {
                e.preventDefault();
                choose(cycle, start + i);
              }}
            >
              {c.label}
            </li>
          ))}
          {start + MAX_SHOWN < cycle.candidates.length && (
            <li className="more">{tr("아래로 {{value}}개 더", { value: cycle.candidates.length - start - MAX_SHOWN })}</li>
          )}
          <li className="path-actions">
            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                cancel();
              }}
            >
              {tr("취소")}{" "}<kbd>Esc</kbd>
            </button>
            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                goUp();
              }}
            >
              {tr("상위 폴더")}{" "}<kbd>Ctrl+Backspace</kbd>
            </button>
          </li>
          <li className="more">{tr("Tab·↑↓로 고르고 Enter로 이동")}</li>
        </ul>
      )}
    </form>
  );
}
