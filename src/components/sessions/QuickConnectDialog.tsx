import { type FormEvent, useState } from "react";

import type { ConnectParams, Target } from "../../lib/ssh";
import { Modal } from "../common/Modal";
import { AuthTypeToggle } from "./AuthTypeToggle";
import { KeyFileInput } from "./KeyFileInput";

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
  onConnect: (params: ConnectParams, saveAs: string | null) => void;
  onClose: () => void;
}

/** 저장하지 않고 바로 접속한다. 원하면 접속하면서 세션으로 저장할 수 있다. */
export function QuickConnectDialog({ onConnect, onClose }: Props) {
  const [target, setTarget] = useState(emptyDraft);
  const [useJump, setUseJump] = useState(false);
  const [jump, setJump] = useState(emptyDraft);
  const [save, setSave] = useState(false);
  const [name, setName] = useState("");

  const targetValue = toTarget(target);
  const jumpValue = useJump ? toTarget(jump) : null;
  const valid = targetValue !== null && (!useJump || jumpValue !== null);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid) return;
    onConnect({ target: targetValue!, jump: jumpValue }, save ? name.trim() : null);
  }

  return (
    <Modal title="빠른 접속" onClose={onClose}>
      <form className="connect-form" onSubmit={submit}>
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

        <label className="checkbox">
          <input type="checkbox" checked={save} onChange={(e) => setSave(e.target.checked)} />
          세션으로 저장
        </label>
        {save && (
          <>
            <label className="field">
              세션 이름
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="비워 두면 사용자@호스트" />
            </label>
            <p className="hint">
              비밀번호·패스프레이즈는 저장하지 않습니다.{useJump && " 점프 서버도 세션으로 함께 저장됩니다."}
            </p>
          </>
        )}

        <div className="modal-buttons">
          <button type="button" className="secondary" onClick={onClose}>
            취소
          </button>
          <button type="submit" disabled={!valid}>
            접속
          </button>
        </div>
      </form>
    </Modal>
  );
}

interface TargetFieldsProps {
  draft: TargetDraft;
  onChange: (draft: TargetDraft) => void;
  autoFocus?: boolean;
}

function TargetFields({ draft, onChange, autoFocus }: TargetFieldsProps) {
  const set = (patch: Partial<TargetDraft>) => onChange({ ...draft, ...patch });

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

      <AuthTypeToggle value={draft.authType} onChange={(authType) => set({ authType })} />

      {draft.authType === "password" ? (
        <label className="field">
          비밀번호
          <input type="password" value={draft.password} onChange={(e) => set({ password: e.target.value })} />
        </label>
      ) : (
        <>
          <KeyFileInput value={draft.keyPath} onChange={(keyPath) => set({ keyPath })} />
          <label className="field">
            패스프레이즈 (있는 경우)
            <input type="password" value={draft.passphrase} onChange={(e) => set({ passphrase: e.target.value })} />
          </label>
        </>
      )}
    </>
  );
}
