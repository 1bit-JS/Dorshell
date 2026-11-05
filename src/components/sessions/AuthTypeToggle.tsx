import type { AuthType } from "../../lib/sessions";
import { tr } from "../../lib/i18n";

interface Props {
  value: AuthType;
  onChange: (value: AuthType) => void;
}

export function AuthTypeToggle({ value, onChange }: Props) {
  return (
    <div className="segmented">
      <button type="button" className={value === "password" ? "active" : ""} onClick={() => onChange("password")}>
        {tr("비밀번호")}
      </button>
      <button type="button" className={value === "key" ? "active" : ""} onClick={() => onChange("key")}>
        {tr("개인키")}
      </button>
    </div>
  );
}
