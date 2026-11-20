import { type FormEvent, useState } from "react";

import type { SecretRequest } from "../../lib/sessions";
import { Field } from "../common/Field";
import { Modal } from "../common/Modal";
import { tr } from "../../lib/i18n";

type Role = SecretRequest["role"];

interface Props {
  title: string;
  requests: SecretRequest[];
  /** "저장" 체크를 보여 줄 항목. 저장되지 않은 세션(빠른 접속)은 빠진다. */
  rememberable: Role[];
  /** `remember`: 접속에 성공하면 저장할 항목. */
  onSubmit: (values: Record<Role, string>, remember: Role[]) => void;
  onCancel: () => void;
}

/** 접속에 필요한 비밀번호·패스프레이즈를 입력받는다. 원하면 암호화해 저장한다. */
export function SecretPrompt({ title, requests, rememberable, onSubmit, onCancel }: Props) {
  const [values, setValues] = useState<Record<Role, string>>(() => Object.fromEntries(requests.map((r) => [r.role, ""])));
  const [remember, setRemember] = useState<Record<Role, boolean>>(() =>
    Object.fromEntries(requests.map((r) => [r.role, true])),
  );

  function submit(e: FormEvent) {
    e.preventDefault();
    onSubmit(
      values,
      requests
        .map((r) => r.role)
        .filter((role) => rememberable.includes(role) && remember[role] && values[role] !== ""),
    );
  }

  return (
    <Modal title={title} onClose={onCancel}>
      <form className="connect-form" onSubmit={submit}>
        {requests.map((r, i) => (
          <div key={r.role} className="secret-request">
            <Field label={r.label}>
              <input
                type="password"
                value={values[r.role]}
                onChange={(e) => setValues((v) => ({ ...v, [r.role]: e.target.value }))}
                autoFocus={i === 0}
              />
            </Field>
            {rememberable.includes(r.role) && (
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={remember[r.role]}
                  onChange={(e) => setRemember((v) => ({ ...v, [r.role]: e.target.checked }))}
                />
                {tr("접속에 성공하면 저장")}
              </label>
            )}
          </div>
        ))}
        <div className="modal-buttons">
          <button type="button" className="secondary" onClick={onCancel}>
            {tr("취소")}
          </button>
          <button type="submit">{tr("접속")}</button>
        </div>
      </form>
    </Modal>
  );
}
