import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { checkCommandRules, commandRules, previewCommandRules, saveCommandRules } from "../../lib/commands";
import { isComposing } from "../../lib/ime";
import { Modal } from "../common/Modal";
import { tr, trRich } from "../../lib/i18n";

/** "쓰는 법"의 기호별 설명과 예. 예는 실제 규칙 엔진 테스트와 같은 동작이다. */
const syntax = (): { symbol?: string; title: string; text: string; rule: string; matches: string[]; keeps: string[] }[] => [
  {
    title: tr("그대로 쓰기"),
    text: tr("기호 없이 쓰면 글자 하나까지 똑같은 명령만 빠집니다."),
    rule: "ls",
    matches: ["ls"],
    keeps: ["ls -al"],
  },
  {
    symbol: "*",
    title: tr("아무 글자 여러 개 (없어도 됨)"),
    text: tr("그 자리에 무엇이 와도 됩니다. 공백도 포함하고, 앞·가운데·끝 어디에나 쓸 수 있습니다."),
    rule: "cd *",
    matches: ["cd /var/www", "cd .."],
    keeps: ["cdk deploy"],
  },
  {
    symbol: "*",
    title: tr("가운데에 쓰기"),
    text: tr("앞과 뒤가 정해진 명령만 고를 때."),
    rule: "git * --help",
    matches: ["git log --help", "git commit --help"],
    keeps: ["git log"],
  },
  {
    symbol: "?",
    title: tr("딱 한 글자"),
    text: tr("그 자리에 글자가 정확히 하나 있어야 합니다. 글자 수를 맞출 때 씁니다."),
    rule: "kill -9 ????",
    matches: ["kill -9 1234"],
    keeps: ["kill -9 12345", "kill -9 12"],
  },
  {
    symbol: "!",
    title: tr("예외 (다시 모으기)"),
    text: tr("위 줄에서 빠진 명령 중 일부를 다시 모읍니다. 반드시 빼는 규칙보다 아래 줄에 씁니다."),
    rule: "cd *\n!cd /var/log/*",
    matches: ["cd /etc"],
    keeps: ["cd /var/log/nginx"],
  },
];

interface Props {
  /** 열 때 규칙 맨 아래에 더해 둘 명령 (목록의 ⊘). */
  add?: string;
  onClose: () => void;
  /** 저장했다. 기록에서 지운 개수. */
  onSaved: (removed: number) => void;
}

/**
 * 자주 쓰는 명령어 제외 규칙 편집 창. 왼쪽에서 규칙을 고치고, 오른쪽에서 문법·명령 하나 확인·
 * 저장하면 기록에서 빠질 명령을 본다.
 */
export function CommandRulesDialog({ add, onClose, onSaved }: Props) {
  const [initial, setInitial] = useState<string | null>(null);
  const [rules, setRules] = useState("");
  const [preview, setPreview] = useState<string[]>([]);
  const [sample, setSample] = useState(add ?? "");
  const [sampleExcluded, setSampleExcluded] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** 고친 것을 버리고 닫을지 묻는 중. */
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const textRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    commandRules().then(
      (text) => {
        const start = add ? `${text.replace(/\n*$/, "\n")}${add}\n` : text;
        setInitial(text);
        setRules(start);
        // 커서를 끝(방금 더한 줄)에 둔다.
        requestAnimationFrame(() => {
          const ta = textRef.current;
          if (!ta) return;
          ta.focus();
          ta.setSelectionRange(ta.value.length, ta.value.length);
          ta.scrollTop = ta.scrollHeight;
        });
      },
      (e) => setError(String(e)),
    );
  }, [add]);

  // 고치는 동안 무엇이 빠질지, 확인해 볼 명령이 빠지는지 바로 보여 준다.
  useEffect(() => {
    if (initial === null) return;
    const timer = setTimeout(() => {
      previewCommandRules(rules).then(setPreview, () => {});
      if (sample.trim()) checkCommandRules(rules, sample).then(setSampleExcluded, () => {});
      else setSampleExcluded(null);
    }, 150);
    return () => clearTimeout(timer);
  }, [rules, sample, initial]);

  const dirty = initial !== null && rules !== initial;

  function close() {
    if (dirty && !confirmDiscard) {
      setConfirmDiscard(true);
      return;
    }
    onClose();
  }

  async function save() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      onSaved(await saveCommandRules(rules));
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  }

  return createPortal(
    <Modal title={tr("자주 쓰는 명령어 · 제외 규칙")} onClose={close} wide>
      <div className="rules-dialog">
        <div className="rules-main">
          <textarea
            ref={textRef}
            className="mono"
            wrap="off"
            value={rules}
            disabled={initial === null}
            onChange={(e) => {
              setRules(e.target.value);
              setConfirmDiscard(false);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && e.ctrlKey && !isComposing(e)) {
                e.preventDefault();
                save();
              }
            }}
            spellCheck={false}
            aria-label={tr("제외 규칙")}
          />
          <section>
            <h3>{tr("확인해 보기")}</h3>
            <input
              className="mono"
              value={sample}
              onChange={(e) => setSample(e.target.value)}
              placeholder={tr("예: cd /var/www")}
              spellCheck={false}
            />
            {sampleExcluded !== null && (
              <p className={`rules-verdict ${sampleExcluded ? "out" : "in"}`}>
                {sampleExcluded ? tr("빠짐 · 자주 쓰는 명령어에 모이지 않습니다") : tr("모임 · 성공하면 자주 쓰는 명령어에 쌓입니다")}
              </p>
            )}
          </section>

          <section className="rules-preview">
            <h3>
              {tr("저장하면 기록에서 빠질 명령")}{" "}<span className="session-group-count">{preview.length}</span>
            </h3>
            {preview.length === 0 ? (
              <p className="hint">{tr("없습니다. 고정(★)한 명령은 규칙에 걸려도 남습니다.")}</p>
            ) : (
              <ul className="mono">
                {preview.map((c) => (
                  <li key={c} title={c}>
                    {c}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        <div className="rules-side">
          <section>
            <h3>{tr("쓰는 법")}</h3>
            <p className="hint">
              {trRich("한 줄에 규칙 하나. 실행한 명령 <b>전체</b>가 규칙과 맞으면 모으지 않습니다.")}
            </p>
            {syntax().map((s) => (
              <div className="rules-help" key={s.title}>
                <div className="rules-help-title">
                  {s.symbol && <code className="rules-symbol">{s.symbol}</code>}
                  <span>{s.title}</span>
                </div>
                <p className="rules-help-text">{s.text}</p>
                <div className="rules-example">
                  <code className="rules-example-rule">{s.rule}</code>
                  {s.matches.map((m) => (
                    <div key={m} className="rules-example-row out">
                      <span>{tr("빠짐")}</span>
                      <code>{m}</code>
                    </div>
                  ))}
                  {s.keeps.map((m) => (
                    <div key={m} className="rules-example-row in">
                      <span>{tr("모임")}</span>
                      <code>{m}</code>
                    </div>
                  ))}
                </div>
              </div>
            ))}
            <p className="hint">
              {trRich("<c>#</c>으로 시작하는 줄은 메모(주석)이고, 빈 줄은 무시합니다.")}
            </p>
          </section>

        </div>
      </div>

      {error && <p className="error">{error}</p>}
      {confirmDiscard && (
        <p className="rules-discard">
          {tr("저장하지 않은 변경이 있습니다.")}
          <button type="button" className="text-button danger-text" onClick={onClose}>
            {tr("버리고 닫기")}
          </button>
          <button type="button" className="text-button" onClick={() => setConfirmDiscard(false)}>
            {tr("계속 고치기")}
          </button>
        </p>
      )}
      <div className="modal-buttons">
        <button type="button" className="secondary" onClick={close}>
          {tr("취소")}
        </button>
        <button type="button" onClick={save} disabled={busy || initial === null} title="Ctrl+Enter">
          {tr("저장")}
        </button>
      </div>
    </Modal>,
    document.body,
  );
}
