import { open } from "@tauri-apps/plugin-dialog";
import { type FormEvent, useState } from "react";

import type { ConnectParams, Target } from "../../lib/ssh";

/** 입력 중인 접속 대상. 제출할 때 `Target`으로 바꾼다. */
interface TargetDraft {
  host: string;
  port: string;
  username: string;
  authType: "password" | "key";
  password: string;
  keyPath: string;
  passphrase: string;
}

const emptyDraft: TargetDraft = {
  host: "",
  port: "22",
  username: "",
  authType: "password",
  password: "",
  keyPath: "",
  passphrase: "",
};

function toTarget(d: TargetDraft): Target | null {
  const port = Number(d.port);
  if (!d.host.trim() || !d.username.trim() || !Number.isInteger(port) || port < 1 || port > 65535) {
    return null;
  }
  if (d.authType === "key" && !d.keyPath) return null;
  return {
    host: d.host.trim(),
    port,
    username: d.username.trim(),
    auth:
      d.authType === "password"
        ? { type: "password", password: d.password }
        : { type: "key", keyPath: d.keyPath, passphrase: d.passphrase || null },
  };
}

interface Props {
  busy: boolean;
  onConnect: (params: ConnectParams) => void;
}

export function ConnectForm({ busy, onConnect }: Props) {
  const [target, setTarget] = useState(emptyDraft);
  const [useJump, setUseJump] = useState(false);
  const [jump, setJump] = useState(emptyDraft);

  const targetValue = toTarget(target);
  const jumpValue = useJump ? toTarget(jump) : null;
  const valid = targetValue !== null && (!useJump || jumpValue !== null);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid || busy) return;
    onConnect({ target: targetValue!, jump: jumpValue });
  }

  return (
    <form className="connect-form" onSubmit={submit}>
      <h2>새 연결</h2>
      <TargetFields draft={target} onChange={setTarget} autoFocus />

      <label className="checkbox">
        <input type="checkbox" checked={useJump} onChange={(e) => setUseJump(e.target.checked)} />
        점프 서버 경유
      </label>
      {useJump && (
        <fieldset className="jump">
          <legend>점프 서버</legend>
          <TargetFields draft={jump} onChange={setJump} />
        </fieldset>
      )}

      <button type="submit" disabled={!valid || busy}>
        {busy ? "접속 중..." : "접속"}
      </button>
    </form>
  );
}

interface TargetFieldsProps {
  draft: TargetDraft;
  onChange: (draft: TargetDraft) => void;
  autoFocus?: boolean;
}

function TargetFields({ draft, onChange, autoFocus }: TargetFieldsProps) {
  const set = (patch: Partial<TargetDraft>) => onChange({ ...draft, ...patch });

  async function pickKey() {
    const path = await open({
      title: "개인키 파일 선택",
      filters: [
        { name: "개인키", extensions: ["pem", "key", "ppk"] },
        { name: "모든 파일", extensions: ["*"] },
      ],
    });
    if (typeof path === "string") set({ keyPath: path });
  }

  return (
    <>
      <div className="field-row">
        <label className="field grow">
          호스트
          <input value={draft.host} onChange={(e) => set({ host: e.target.value })} placeholder="example.com" autoFocus={autoFocus} />
        </label>
        <label className="field port">
          포트
          <input value={draft.port} onChange={(e) => set({ port: e.target.value })} inputMode="numeric" />
        </label>
      </div>
      <label className="field">
        사용자
        <input value={draft.username} onChange={(e) => set({ username: e.target.value })} placeholder="ec2-user" />
      </label>

      <div className="segmented">
        <button type="button" className={draft.authType === "password" ? "active" : ""} onClick={() => set({ authType: "password" })}>
          비밀번호
        </button>
        <button type="button" className={draft.authType === "key" ? "active" : ""} onClick={() => set({ authType: "key" })}>
          키 파일 (PEM)
        </button>
      </div>

      {draft.authType === "password" ? (
        <label className="field">
          비밀번호
          <input type="password" value={draft.password} onChange={(e) => set({ password: e.target.value })} />
        </label>
      ) : (
        <>
          <div className="field">
            개인키 파일
            <div className="file-picker">
              <input value={draft.keyPath} onChange={(e) => set({ keyPath: e.target.value })} placeholder="C:\keys\server.pem" title={draft.keyPath} />
              <button type="button" onClick={pickKey}>
                찾기
              </button>
            </div>
          </div>
          <label className="field">
            패스프레이즈 (있는 경우)
            <input type="password" value={draft.passphrase} onChange={(e) => set({ passphrase: e.target.value })} />
          </label>
        </>
      )}
    </>
  );
}
