import { useState } from "react";

import { Field } from "../common/Field";
import { tr } from "../../lib/i18n";

interface Props {
  /** 새 패스프레이즈. 비우면 "" (암호 없음), 확인란과 다르면 `null` (아직 제출할 수 없음). */
  onChange: (passphrase: string | null) => void;
  label?: string;
}

/** 새 패스프레이즈와 확인 입력. */
export function PassphraseFields({ onChange, label = tr("패스프레이즈 (선택)") }: Props) {
  const [value, setValue] = useState("");
  const [confirm, setConfirm] = useState("");

  function update(nextValue: string, nextConfirm: string) {
    setValue(nextValue);
    setConfirm(nextConfirm);
    onChange(nextValue === nextConfirm ? nextValue : null);
  }

  return (
    <>
      <Field label={label}>
        <input
          type="password"
          value={value}
          onChange={(e) => update(e.target.value, confirm)}
          placeholder={tr("비워 두면 암호 없이 저장합니다")}
        />
      </Field>
      {value !== "" && (
        <Field label={tr("패스프레이즈 확인")}>
          <input type="password" value={confirm} onChange={(e) => update(value, e.target.value)} />
        </Field>
      )}
      {value !== "" && confirm !== "" && value !== confirm && <p className="hint">{tr("두 패스프레이즈가 다릅니다.")}</p>}
    </>
  );
}
