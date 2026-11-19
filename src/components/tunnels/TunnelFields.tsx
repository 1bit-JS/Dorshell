import { type TunnelKind, type TunnelSpec, exposesToNetwork, tunnelKindLetter, tunnelProblem } from "../../lib/tunnels";
import { tr } from "../../lib/i18n";

/** 입력 중인 터널 하나. 주소는 "포트" 또는 "주소:포트" 글자 그대로 둔다. */
export interface TunnelDraft {
  kind: TunnelKind;
  bind: string;
  dest: string;
}

export const emptyDraft: TunnelDraft = { kind: "local", bind: "", dest: "" };

/** IPv6 주소는 대괄호로 감싼다 ("[::1]:80"). */
const joinAddress = (host: string, port: number) => `${host.includes(":") ? `[${host}]` : host}:${port}`;

export function toDraft(spec: TunnelSpec): TunnelDraft {
  return {
    kind: spec.kind,
    bind: spec.bindHost ? joinAddress(spec.bindHost, spec.bindPort) : String(spec.bindPort || ""),
    dest: spec.kind === "dynamic" ? "" : joinAddress(spec.destHost, spec.destPort),
  };
}

/** "8080", "0.0.0.0:8080", "[::1]:8080", "db:5432"를 주소와 포트로 나눈다. 포트가 숫자가 아니면 `NaN`. */
function splitAddress(text: string): { host: string; port: number } {
  const t = text.trim();
  const colon = t.lastIndexOf(":");
  const portText = colon < 0 ? t : t.slice(colon + 1);
  const host = colon < 0 ? "" : t.slice(0, colon).replace(/^\[(.*)\]$/, "$1");
  return { host, port: /^\d+$/.test(portText) ? Number(portText) : NaN };
}

/** 입력값을 터널 설정으로. 잘못된 곳이 있으면 오류 문구. */
export function fromDraft(d: TunnelDraft): { spec: TunnelSpec } | { error: string } {
  const bind = d.bind.trim() ? splitAddress(d.bind) : { host: "", port: 0 };
  const dest = d.kind === "dynamic" ? { host: "", port: 0 } : splitAddress(d.dest);
  if (d.kind !== "dynamic" && !d.dest.includes(":")) return { error: tr("목적지는 주소:포트로 입력하세요 (예: db.internal:5432)") };
  const spec: TunnelSpec = { kind: d.kind, bindHost: bind.host, bindPort: bind.port, destHost: dest.host, destPort: dest.port };
  const problem = tunnelProblem(spec);
  return problem ? { error: problem } : { spec };
}

const KINDS: TunnelKind[] = ["local", "remote", "dynamic"];

function kindTitle(kind: TunnelKind) {
  switch (kind) {
    case "local":
      return tr("로컬: 내 PC의 포트로 들어온 연결을 서버를 거쳐 목적지로 보냅니다 (-L)");
    case "remote":
      return tr("원격: 서버의 포트로 들어온 연결을 내 PC를 거쳐 목적지로 보냅니다 (-R)");
    case "dynamic":
      return tr("동적: 내 PC에 SOCKS 프록시를 엽니다. 브라우저 등에서 서버 쪽 네트워크로 나갑니다 (-D)");
  }
}

interface RowProps {
  value: TunnelDraft;
  onChange: (value: TunnelDraft) => void;
  onRemove?: () => void;
  autoFocus?: boolean;
}

/** 터널 한 줄: 종류, 받을 곳, 보낼 곳. */
export function TunnelRow({ value, onChange, onRemove, autoFocus }: RowProps) {
  const set = (patch: Partial<TunnelDraft>) => onChange({ ...value, ...patch });
  const parsed = fromDraft(value);
  const exposed = "spec" in parsed && exposesToNetwork(parsed.spec);
  return (
    <div className="tunnel-row">
      <div className="tunnel-inputs">
        <div className="segmented tunnel-kind" role="radiogroup" aria-label={tr("포워딩 종류")}>
          {KINDS.map((kind) => (
            <button
              key={kind}
              type="button"
              role="radio"
              aria-checked={value.kind === kind}
              className={value.kind === kind ? "active" : ""}
              title={kindTitle(kind)}
              onClick={() => set({ kind })}
            >
              {tunnelKindLetter(kind)}
            </button>
          ))}
        </div>
        <input
          className="tunnel-bind"
          value={value.bind}
          onChange={(e) => set({ bind: e.target.value })}
          placeholder={value.kind === "remote" ? tr("서버 포트") : value.kind === "dynamic" ? "1080" : tr("내 PC 포트")}
          aria-label={value.kind === "remote" ? tr("서버에서 받을 포트") : tr("내 PC에서 받을 포트")}
          title={tr("포트 또는 주소:포트. 비우거나 0이면 남는 포트를 씁니다.")}
          autoFocus={autoFocus}
        />
        {value.kind !== "dynamic" ? (
          <>
            <span className="tunnel-arrow" aria-hidden="true">
              →
            </span>
            <input
              className="tunnel-dest"
              value={value.dest}
              onChange={(e) => set({ dest: e.target.value })}
              placeholder={value.kind === "remote" ? "127.0.0.1:3000" : "db.internal:5432"}
              aria-label={value.kind === "remote" ? tr("내 PC 쪽 목적지 (주소:포트)") : tr("서버 쪽 목적지 (주소:포트)")}
            />
          </>
        ) : (
          <span className="tunnel-socks hint">{tr("SOCKS4/5 프록시")}</span>
        )}
        {onRemove && (
          <button type="button" className="text-button tunnel-remove" onClick={onRemove} aria-label={tr("터널 지우기")} title={tr("터널 지우기")}>
            ×
          </button>
        )}
      </div>
      {exposed && (
        <span className="hint tunnel-warn">
          {value.kind === "remote"
            ? tr("서버 밖에서도 이 포트로 들어올 수 있습니다 (서버의 GatewayPorts 설정이 허용할 때).")
            : tr("같은 네트워크의 다른 PC에서도 이 포트로 들어올 수 있습니다.")}
        </span>
      )}
    </div>
  );
}

interface ListProps {
  value: TunnelDraft[];
  onChange: (value: TunnelDraft[]) => void;
}

/** 세션 편집의 터널 목록. */
export function TunnelList({ value, onChange }: ListProps) {
  return (
    <div className="tunnel-list">
      {value.map((d, i) => (
        <TunnelRow
          key={i}
          value={d}
          onChange={(next) => onChange(value.map((x, j) => (j === i ? next : x)))}
          onRemove={() => onChange(value.filter((_, j) => j !== i))}
          autoFocus={i === value.length - 1 && d === emptyDraft}
        />
      ))}
      <button type="button" className="text-button tunnel-add" onClick={() => onChange([...value, emptyDraft])}>
        {tr("+ 터널 추가")}
      </button>
    </div>
  );
}
