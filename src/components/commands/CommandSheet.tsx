import { type PointerEvent, useEffect, useRef, useState } from "react";

import {
  type CommandStat,
  addCommand,
  clearCommands,
  deleteCommand,
  listCommands,
  pinCommand,
} from "../../lib/commands";
import { isComposing } from "../../lib/ime";
import { Chevron } from "../common/icons";
import { CommandRulesDialog } from "./CommandRulesDialog";
import { tr, trRich } from "../../lib/i18n";

interface Props {
  /** 바뀌면 목록을 다시 읽는다 (새 명령이 기록됐을 때). */
  version: number;
  /** 명령을 넣을 창 이름. 연결된 창이 없으면 `null`. */
  target: string | null;
  /** 터미널에 넣기만 한다 (Enter는 누르지 않는다). */
  onInsert: (command: string) => void;
  /** 넣고 바로 실행한다. */
  onRun: (command: string) => void;
  /** 펼쳐져 있는지. 프로그램을 켤 때는 항상 접힌 채로 시작한다 (기억하지 않는다). */
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const HEIGHT_KEY = "commands.height";

function readSetting(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeSetting(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // 저장하지 못해도 이번 실행 동안은 유지된다.
  }
}

/**
 * 사이드바 아래의 "자주 쓰는 명령어" 시트. 접혀 있다가 누르면 펼쳐진다.
 * 셸 연동이 켜진 서버에서 성공한(종료 코드 0) 명령이 저절로 모인다. 오타 등으로 실패한 명령은 오지 않는다.
 */
export function CommandSheet({ version, target, onInsert, onRun, open, onOpenChange }: Props) {
  const [height, setHeight] = useState(() => Number(readSetting(HEIGHT_KEY)) || 280);
  const [commands, setCommands] = useState<CommandStat[]>([]);
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  /** 제외 규칙 창. `add`는 맨 아래에 더해 둘 명령. */
  const [rulesDialog, setRulesDialog] = useState<{ add?: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const sheetRef = useRef<HTMLDivElement>(null);

  function reload() {
    listCommands().then(setCommands, (e) => setError(String(e)));
  }

  useEffect(reload, [version]);

  function toggle() {
    onOpenChange(!open);
  }

  async function act(action: () => Promise<unknown>) {
    setError(null);
    try {
      await action();
      reload();
    } catch (e) {
      setError(String(e));
    }
  }

  async function copy(command: string) {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(command);
      setTimeout(() => setCopied((c) => (c === command ? null : c)), 1200);
    } catch (e) {
      setError(tr("복사할 수 없습니다: {{e}}", { e }));
    }
  }

  function openRules(add?: string) {
    setError(null);
    setNotice(null);
    setRulesDialog({ add });
  }

  // 머리줄을 위아래로 끌어 높이를 바꾼다.
  function startResize(e: PointerEvent<HTMLDivElement>) {
    if (!open) return;
    const startY = e.clientY;
    const startHeight = height;
    let moved = false;
    const move = (ev: globalThis.PointerEvent) => {
      if (Math.abs(ev.clientY - startY) > 3) moved = true;
      if (!moved) return;
      const max = (sheetRef.current?.parentElement?.clientHeight ?? 600) - 120;
      const next = Math.max(140, Math.min(max, startHeight + (startY - ev.clientY)));
      setHeight(next);
      writeSetting(HEIGHT_KEY, String(Math.round(next)));
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      // 끌었으면 접지 않는다.
      if (moved) suppressClick.current = true;
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }
  const suppressClick = useRef(false);

  const q = query.trim().toLowerCase();
  const shown = commands.filter((c) => !q || c.command.toLowerCase().includes(q));
  const unpinned = commands.filter((c) => !c.pinned).length;

  return (
    <div ref={sheetRef} className={`command-sheet ${open ? "open" : ""}`} style={open ? { height } : undefined}>
      <div
        className="command-sheet-header"
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onPointerDown={startResize}
        onClick={() => {
          if (suppressClick.current) {
            suppressClick.current = false;
            return;
          }
          toggle();
        }}
        onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), toggle())}
        title={open ? tr("접기 · 끌어서 높이 조절") : tr("펼치기")}
      >
        <span className="command-sheet-grip" />
        <Chevron open={!open} />
        <span className="command-sheet-title">{tr("자주 쓰는 명령어")}</span>
        {commands.length > 0 && <span className="session-group-count">{commands.length}</span>}
      </div>

      {open && (
        <div className="command-sheet-body">
          <div className="command-sheet-tools">
            <input
              placeholder={tr("명령 검색")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              spellCheck={false}
            />
            <button type="button" className="text-button" onClick={() => setAdding("")} title={tr("직접 추가 (고정됨)")}>
              {tr("+ 추가")}
            </button>
            <button
              type="button"
              className="text-button"
              onClick={() => openRules()}
              title={tr("모으지 않을 명령 (.gitignore처럼 cd * 같은 규칙)")}
            >
              {tr("제외 규칙")}
            </button>
          </div>
          {notice && (
            <p className="hint command-notice" onClick={() => setNotice(null)}>
              {notice}
            </p>
          )}
          {adding !== null && (
            <form
              className="command-add"
              onSubmit={(e) => {
                e.preventDefault();
                const command = adding;
                act(() => addCommand(command)).then(() => setAdding(null));
              }}
            >
              <input
                className="mono"
                value={adding}
                onChange={(e) => setAdding(e.target.value)}
                placeholder={tr("예: sudo systemctl restart nginx")}
                autoFocus
                onKeyDown={(e) => e.key === "Escape" && !isComposing(e) && (e.stopPropagation(), setAdding(null))}
                spellCheck={false}
              />
              <button type="submit" disabled={!adding.trim()}>
                {tr("추가")}
              </button>
            </form>
          )}
          {error && (
            <p className="error" onClick={() => setError(null)}>
              {error}
            </p>
          )}

          {commands.length === 0 ? (
            <p className="hint command-empty">
              {trRich("bash·zsh 서버에서 <b>성공한</b> 명령이 여기에 저절로 모입니다. 오타 등으로 실패한 명령과 제외 규칙에 걸린 명령은 모이지 않습니다.")}
            </p>
          ) : (
            <ul className="command-list">
              {shown.map((c) => (
                <li key={c.command} className={c.pinned ? "pinned" : undefined}>
                  <button
                    type="button"
                    className="command-text mono"
                    title={tr("{{command}}\n\n클릭: 터미널에 넣기 · 더블클릭: 바로 실행{{value}}", { command: c.command, value: c.lastHost ? tr("\n마지막 실행: {{lastHost}}", { lastHost: c.lastHost }) : "" })}
                    disabled={!target}
                    onClick={() => onInsert(c.command)}
                    onDoubleClick={() => onRun(c.command)}
                  >
                    {c.command}
                  </button>
                  <span className="command-meta">
                    {c.count > 0 && <span className="command-count">{tr("{{count}}회", { count: c.count })}</span>}
                    <span className="command-actions">
                      <button type="button" title={tr("바로 실행 (Enter까지)")} disabled={!target} onClick={() => onRun(c.command)}>
                        ▶
                      </button>
                      <button type="button" title={tr("복사")} onClick={() => copy(c.command)}>
                        {copied === c.command ? "✓" : "⧉"}
                      </button>
                      <button
                        type="button"
                        className={c.pinned ? "on" : undefined}
                        title={c.pinned ? tr("고정 해제") : tr("위에 고정")}
                        onClick={() => act(() => pinCommand(c.command, !c.pinned))}
                      >
                        ★
                      </button>
                      <button type="button" title={tr("제외 규칙에 더하기 (고쳐서 cd * 처럼 넓힐 수 있음)")} onClick={() => openRules(c.command)}>
                        ⊘
                      </button>
                      <button type="button" title={tr("목록에서 지우기")} onClick={() => act(() => deleteCommand(c.command))}>
                        ×
                      </button>
                    </span>
                  </span>
                </li>
              ))}
              {shown.length === 0 && <li className="hint command-none">{tr("검색 결과가 없습니다.")}</li>}
            </ul>
          )}

          <div className="command-sheet-footer">
            <span className="hint">{target ? tr("넣을 창: {{target}}", { target }) : tr("연결된 창이 없습니다")}</span>
            {unpinned > 0 &&
              (confirmClear ? (
                <span className="command-confirm">
                  {tr("고정 안 한 {{unpinned}}개를 지울까요?", { unpinned })}
                  <button
                    type="button"
                    className="text-button danger-text"
                    onClick={() => act(clearCommands).then(() => setConfirmClear(false))}
                  >
                    {tr("지우기")}
                  </button>
                  <button type="button" className="text-button" onClick={() => setConfirmClear(false)}>
                    {tr("취소")}
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  className="text-button"
                  title={tr("고정하지 않은 기록을 모두 지웁니다")}
                  onClick={() => setConfirmClear(true)}
                >
                  {tr("기록 비우기")}
                </button>
              ))}
          </div>
        </div>
      )}
      {rulesDialog && (
        <CommandRulesDialog
          add={rulesDialog.add}
          onClose={() => setRulesDialog(null)}
          onSaved={(removed) => {
            setRulesDialog(null);
            setNotice(removed > 0 ? tr("제외 규칙을 저장하고 기록에서 {{removed}}개를 지웠습니다.", { removed }) : tr("제외 규칙을 저장했습니다."));
            reload();
          }}
        />
      )}
    </div>
  );
}
