import type { AuthType } from "../../lib/sessions";

interface Props {
  value: AuthType;
  onChange: (value: AuthType) => void;
}

export function AuthTypeToggle({ value, onChange }: Props) {
  return (
    <div className="segmented">
      <button type="button" className={value === "password" ? "active" : ""} onClick={() => onChange("password")}>
        비밀번호
      </button>
      <button type="button" className={value === "key" ? "active" : ""} onClick={() => onChange("key")}>
        키 파일 (PEM)
      </button>
    </div>
  );
}
