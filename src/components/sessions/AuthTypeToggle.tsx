import type { AuthType } from "../../lib/sessions";
import { tr } from "../../lib/i18n";

interface Props {
  value: AuthType;
  onChange: (value: AuthType) => void;
  /** SSH 에이전트도 고를 수 있게 한다 (세션. 계정은 비밀번호·키 파일만). */
  agent?: boolean;
}

export function AuthTypeToggle({ value, onChange, agent }: Props) {
  return (
    <div className="segmented">
      <button type="button" className={value === "password" ? "active" : ""} onClick={() => onChange("password")}>
        {tr("비밀번호")}
      </button>
      <button type="button" className={value === "key" ? "active" : ""} onClick={() => onChange("key")}>
        {tr("개인키")}
      </button>
      {agent && (
        <button
          type="button"
          className={value === "agent" ? "active" : ""}
          onClick={() => onChange("agent")}
          title={tr("Bitwarden·1Password·KeePassXC·OpenSSH Agent·Pageant 같은 SSH 에이전트에 있는 키로 로그인합니다")}
        >
          {tr("SSH 에이전트")}
        </button>
      )}
    </div>
  );
}
