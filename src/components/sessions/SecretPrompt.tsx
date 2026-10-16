import { type FormEvent, useState } from "react";

import type { SecretRequest } from "../../lib/sessions";
import { Modal } from "../common/Modal";

interface Props {
  title: string;
  requests: SecretRequest[];
  onSubmit: (values: Record<SecretRequest["role"], string>) => void;
  onCancel: () => void;
}

/** 접속에 필요한 비밀번호·패스프레이즈를 입력받는다. 입력값은 저장하지 않는다. */
export function SecretPrompt({ title, requests, onSubmit, onCancel }: Props) {
  const [values, setValues] = useState({ target: "", jump: "" });

  function submit(e: FormEvent) {
    e.preventDefault();
    onSubmit(values);
  }

  return (
    <Modal title={title} onClose={onCancel}>
      <form className="connect-form" onSubmit={submit}>
        {requests.map((r, i) => (
          <label key={r.role} className="field">
            {r.label}
            <input
              type="password"
              value={values[r.role]}
              onChange={(e) => setValues((v) => ({ ...v, [r.role]: e.target.value }))}
              autoFocus={i === 0}
            />
          </label>
        ))}
        <div className="modal-buttons">
          <button type="button" className="secondary" onClick={onCancel}>
            취소
          </button>
          <button type="submit">접속</button>
        </div>
      </form>
    </Modal>
  );
}
