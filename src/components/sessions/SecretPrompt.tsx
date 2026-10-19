import { type FormEvent, useState } from "react";

import type { SecretRequest } from "../../lib/sessions";
import { Modal } from "../common/Modal";

type Role = SecretRequest["role"];

interface Props {
  title: string;
  requests: SecretRequest[];
  /** `remember`: 접속에 성공하면 저장할 항목. */
  onSubmit: (values: Record<Role, string>, remember: Role[]) => void;
  onCancel: () => void;
}

/** 접속에 필요한 비밀번호·패스프레이즈를 입력받는다. 원하면 암호화해 저장한다. */
export function SecretPrompt({ title, requests, onSubmit, onCancel }: Props) {
  const [values, setValues] = useState({ target: "", jump: "" });
  const [remember, setRemember] = useState<Record<Role, boolean>>({ target: true, jump: true });

  function submit(e: FormEvent) {
    e.preventDefault();
    onSubmit(
      values,
      requests.map((r) => r.role).filter((role) => remember[role] && values[role] !== ""),
    );
  }

  return (
    <Modal title={title} onClose={onCancel}>
      <form className="connect-form" onSubmit={submit}>
        {requests.map((r, i) => (
          <div key={r.role} className="secret-request">
            <label className="field">
              {r.label}
              <input
                type="password"
                value={values[r.role]}
                onChange={(e) => setValues((v) => ({ ...v, [r.role]: e.target.value }))}
                autoFocus={i === 0}
              />
            </label>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={remember[r.role]}
                onChange={(e) => setRemember((v) => ({ ...v, [r.role]: e.target.checked }))}
              />
              접속에 성공하면 저장
            </label>
          </div>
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
