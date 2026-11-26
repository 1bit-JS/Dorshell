import { useCallback, useEffect, useState } from "react";

import { type AgentKeys, DEFAULT_AGENT_PIPE, PAGEANT, agentKeyLabel, agentKeys, shortFingerprint } from "../../lib/agent";
import { tr } from "../../lib/i18n";
import { Field } from "../common/Field";

type SourceKind = "auto" | "openssh" | "pageant" | "custom";

function kindOf(value: string | null): SourceKind {
  if (!value) return "auto";
  if (value.toLowerCase() === PAGEANT) return "pageant";
  if (value.toLowerCase() === DEFAULT_AGENT_PIPE.toLowerCase()) return "openssh";
  return "custom";
}

/** 쓸 SSH 에이전트. 비워 두면(자동) OpenSSH 파이프, Pageant 순서로 찾는다. */
export function AgentSourceField({ value, onChange }: { value: string | null; onChange: (value: string | null) => void }) {
  const kind = kindOf(value);
  // 직접 입력을 고른 직후에는 값이 비어 있어도 입력 칸을 보여 준다.
  const [custom, setCustom] = useState(kind === "custom");
  const shown: SourceKind = custom ? "custom" : kind;
  return (
    <Field label={tr("에이전트")}>
      <select
        value={shown}
        onChange={(e) => {
          const next = e.target.value as SourceKind;
          setCustom(next === "custom");
          if (next === "auto") onChange(null);
          else if (next === "openssh") onChange(DEFAULT_AGENT_PIPE);
          else if (next === "pageant") onChange(PAGEANT);
          else onChange(kind === "custom" ? value : "");
        }}
      >
        <option value="auto">{tr("자동 (OpenSSH 파이프, 없으면 Pageant)")}</option>
        <option value="openssh">{tr("OpenSSH 파이프 (Bitwarden·1Password·KeePassXC·Windows OpenSSH)")}</option>
        <option value="pageant">{tr("Pageant (PuTTY·KeeAgent)")}</option>
        <option value="custom">{tr("다른 파이프 직접 입력")}</option>
      </select>
      {shown === "custom" && (
        <input
          value={value ?? ""}
          onChange={(e) => onChange(e.target.value)}
          placeholder="\\.\pipe\my-agent"
          spellCheck={false}
        />
      )}
    </Field>
  );
}

/** 에이전트의 키 가운데 이 서버에 쓸 키. 고르지 않으면 차례로 시도한다. */
export function AgentKeyField({
  agentPath,
  value,
  onChange,
}: {
  agentPath: string | null;
  value: string | null;
  onChange: (value: string | null) => void;
}) {
  const [found, setFound] = useState<AgentKeys | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async (path: string | null, cancelled: () => boolean = () => false) => {
    setLoading(true);
    try {
      const result = await agentKeys(path);
      if (cancelled()) return;
      setFound(result);
      setError(null);
    } catch (e) {
      if (cancelled()) return;
      setFound(null);
      setError(String(e));
    } finally {
      if (!cancelled()) setLoading(false);
    }
  }, []);

  // 에이전트를 바꾸면 그 에이전트의 키를 다시 읽는다. 직접 입력하는 동안 매번 열지 않도록 잠깐 기다린다.
  useEffect(() => {
    let stop = false;
    const timer = setTimeout(() => void load(agentPath, () => stop), 300);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [agentPath, load]);

  const keys = found?.keys ?? [];
  const missing = value !== null && !keys.some((k) => k.fingerprint === value);

  return (
    <Field label={tr("쓸 키")}>
      <div className="file-picker">
        <select value={value ?? ""} onChange={(e) => onChange(e.target.value || null)}>
          <option value="">{tr("에이전트의 키를 차례로 시도")}</option>
          {keys.map((k) => (
            <option key={k.fingerprint} value={k.fingerprint}>
              {agentKeyLabel(k)}
            </option>
          ))}
          {missing && <option value={value}>{tr("저장한 키 ({{fingerprint}})", { fingerprint: shortFingerprint(value) })}</option>}
        </select>
        <button type="button" className="secondary" onClick={() => void load(agentPath)} disabled={loading}>
          {tr("다시 찾기")}
        </button>
      </div>
      {loading && <span className="hint">{tr("에이전트에서 키를 찾는 중...")}</span>}
      {!loading && found && (
        <span className="hint">
          {keys.length === 0
            ? tr("{{source}} 에이전트에 키가 없습니다. 에이전트 앱에 SSH 키를 넣으세요.", { source: found.source })
            : tr("{{source}}에서 키 {{count}}개를 찾았습니다.", { source: found.source, count: keys.length })}
          {missing && !loading && ` ${tr("저장한 키가 지금 에이전트에 없습니다.")}`}
        </span>
      )}
      {!loading && error && <span className="hint error-text">{error}</span>}
      {!loading && keys.length > 5 && !value && (
        <span className="hint">{tr("키가 많으면 서버가 시도 횟수를 넘었다고 끊을 수 있습니다. 이 서버에 쓸 키를 고르세요.")}</span>
      )}
    </Field>
  );
}
