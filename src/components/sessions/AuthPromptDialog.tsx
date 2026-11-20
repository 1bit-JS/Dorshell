import { useEffect, useState } from "react";

import { type AuthPrompt, answerAuthPrompt, onAuthPrompt } from "../../lib/authPrompt";
import { tr } from "../../lib/i18n";
import { Field } from "../common/Field";
import { Modal } from "../common/Modal";

interface Props {
  /** 새 질문이 왔을 때 (메인 창을 앞으로 가져온다). */
  onPrompt: () => void;
  /** 질문 창이 닫혔을 때 (터미널로 포커스를 돌려준다). */
  onClosed: () => void;
}

/**
 * 서버가 인증 중에 묻는 질문(keyboard-interactive: 인증 코드, OTP 등)을 받아 답한다.
 * 여러 연결이 동시에 물으면 차례로 보여 준다.
 */
export function AuthPromptDialog({ onPrompt, onClosed }: Props) {
  const [queue, setQueue] = useState<AuthPrompt[]>([]);
  const onPromptRef = useLatest(onPrompt);

  useEffect(() => {
    const stop = onAuthPrompt((prompt) => {
      setQueue((q) => [...q, prompt]);
      onPromptRef.current();
    });
    return () => void stop.then((unlisten) => unlisten());
  }, [onPromptRef]);

  const current = queue[0];
  if (!current) return null;
  const done = (answers: string[] | null) => {
    setQueue((q) => q.filter((p) => p.id !== current.id));
    void answerAuthPrompt(current.id, answers);
    if (queue.length === 1) onClosed();
  };
  return <PromptForm key={current.id} prompt={current} onDone={done} />;
}

function PromptForm({ prompt, onDone }: { prompt: AuthPrompt; onDone: (answers: string[] | null) => void }) {
  const [answers, setAnswers] = useState(() => prompt.prompts.map(() => ""));
  const instructions = [prompt.name, prompt.instructions].map((s) => s.trim()).filter(Boolean);

  return (
    <Modal title={tr("서버 인증")} onClose={() => onDone(null)}>
      <form
        className="auth-prompt"
        onSubmit={(e) => {
          e.preventDefault();
          onDone(answers);
        }}
      >
        <p className="hint">{tr("{{label}} 서버가 추가 입력을 요구합니다.", { label: prompt.label })}</p>
        {instructions.map((line, i) => (
          <p key={i} className="auth-prompt-instructions">
            {line}
          </p>
        ))}
        {prompt.prompts.map((p, i) => (
          <Field key={i} label={p.prompt.trim().replace(/:$/, "") || tr("응답")}>
            <input
              type={p.echo ? "text" : "password"}
              value={answers[i]}
              autoFocus={i === 0}
              autoComplete={p.echo ? "one-time-code" : "off"}
              spellCheck={false}
              onChange={(e) => setAnswers((a) => a.map((v, j) => (j === i ? e.target.value : v)))}
            />
          </Field>
        ))}
        <div className="modal-buttons">
          <button type="button" className="secondary" onClick={() => onDone(null)}>
            {tr("취소")}
          </button>
          <button type="submit">{tr("확인")}</button>
        </div>
      </form>
    </Modal>
  );
}

function useLatest<T>(value: T) {
  const [ref] = useState(() => ({ current: value }));
  ref.current = value;
  return ref;
}
