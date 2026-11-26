import { useState } from "react";

import { type SavedSession, sessionAddress } from "../../lib/sessions";
import { Modal } from "../common/Modal";
import { tr, trRich } from "../../lib/i18n";

type Status =
  | { state: "waiting" }
  | { state: "running" }
  | { state: "done"; message: string }
  | { state: "skipped"; message: string }
  | { state: "failed"; message: string };

interface Props {
  /** deploy: 공개키 추가, undeploy: 공개키 제거. */
  mode: "deploy" | "undeploy";
  /** 창 제목에 보일 키 이름. */
  keyName: string;
  /** 접속할 때 패스프레이즈를 묻는 키. */
  encrypted: boolean;
  /** SSH 에이전트에 있는 키. 세션을 바꾸면 에이전트 로그인이 된다. */
  agent: boolean;
  /** 이 앱으로 배포한 세션 (등록한 키만 기록한다). */
  deployedSessionIds: string[];
  /** 이 키로 접속하는 세션. */
  usesKey: (session: SavedSession) => boolean;
  sessions: SavedSession[];
  /** 서버에 배포한다. 비밀번호 입력을 취소하면 `null`. */
  onDeploy: (session: SavedSession) => Promise<{ alreadyPresent: boolean } | null>;
  /** 서버에서 제거한다. 비밀번호 입력을 취소하면 `null`. */
  onUndeploy: (session: SavedSession) => Promise<{ wasPresent: boolean } | null>;
  onSwitchSessionToKey: (session: SavedSession) => Promise<void>;
  onSwitchSessionToPassword: (session: SavedSession) => Promise<void>;
  onFinished: () => void;
  onClose: () => void;
}

const STATUS_CLASS: Record<Status["state"], string> = {
  waiting: "",
  running: "connecting",
  done: "connected",
  skipped: "",
  failed: "error",
};

/**
 * 공개키를 고른 서버들의 `~/.ssh/authorized_keys`에 차례로 추가하거나 지운다.
 * 등록한 키 파일과 SSH 에이전트에 있는 키 모두 쓴다. 각 서버에는 세션에 설정된 방식으로 접속한다.
 * - 추가: 원하면 그 세션을 이 키로 접속하도록 바꾼다 (에이전트 키면 에이전트 로그인).
 * - 제거: 이 키로 접속하던 세션은 더 이상 키로 들어갈 수 없으므로 비밀번호 접속으로 되돌린다.
 */
export function KeyDeployDialog({
  mode,
  keyName,
  encrypted,
  agent,
  deployedSessionIds,
  usesKey,
  sessions,
  onDeploy,
  onUndeploy,
  onSwitchSessionToKey,
  onSwitchSessionToPassword,
  onFinished,
  onClose,
}: Props) {
  const removing = mode === "undeploy";
  const deployedIds = new Set(deployedSessionIds);
  // 제거할 때는 이 앱으로 배포한 서버를 미리 골라 둔다.
  const [selected, setSelected] = useState<Set<string>>(() => (removing ? new Set(deployedIds) : new Set()));
  const [switchAuth, setSwitchAuth] = useState(true);
  const [statuses, setStatuses] = useState<Map<string, Status>>(new Map());
  const [running, setRunning] = useState(false);
  const started = statuses.size > 0;

  const setStatus = (id: string, status: Status) => setStatuses((prev) => new Map(prev).set(id, status));

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  /** 서버 하나를 처리하고 결과 문구를 돌려준다. 비밀번호 입력을 취소하면 `null`. */
  async function runOne(session: SavedSession): Promise<string | null> {
    if (removing) {
      const result = await onUndeploy(session);
      if (!result) return null;
      let message = result.wasPresent ? tr("공개키 제거됨") : tr("서버에 없었음");
      if (switchAuth && usesKey(session)) {
        await onSwitchSessionToPassword(session);
        message += tr(" · 비밀번호 접속으로 변경");
      }
      return message;
    }
    const result = await onDeploy(session);
    if (!result) return null;
    let message = result.alreadyPresent ? tr("이미 등록되어 있음") : tr("공개키 추가됨");
    if (switchAuth && !usesKey(session)) {
      await onSwitchSessionToKey(session);
      message += agent ? tr(" · SSH 에이전트 로그인으로 변경") : tr(" · 이 키로 접속하도록 변경");
    }
    return message;
  }

  async function run() {
    const targets = sessions.filter((s) => selected.has(s.id));
    setRunning(true);
    setStatuses(new Map(targets.map((s) => [s.id, { state: "waiting" }])));
    for (const [i, session] of targets.entries()) {
      setStatus(session.id, { state: "running" });
      try {
        const message = await runOne(session);
        if (message === null) {
          // 비밀번호 입력을 취소하면 남은 서버도 멈춘다.
          for (const rest of targets.slice(i)) setStatus(rest.id, { state: "skipped", message: tr("취소됨") });
          break;
        }
        setStatus(session.id, { state: "done", message });
      } catch (err) {
        setStatus(session.id, { state: "failed", message: String(err) });
      }
    }
    setRunning(false);
    onFinished();
  }

  const selectedUsingKey = sessions.filter((s) => selected.has(s.id) && usesKey(s));

  return (
    <Modal
      title={removing ? tr("\"{{name}}\" 서버에서 제거", { name: keyName }) : tr("\"{{name}}\" 서버에 배포", { name: keyName })}
      onClose={() => !running && onClose()}
    >
      <div className="connect-form">
        <p className="hint">
          {removing ? (
            trRich("고른 서버의 <c>~/.ssh/authorized_keys</c>에서 이 공개키 줄만 지웁니다. 다른 키는 그대로 둡니다. 제거한 뒤에는 이 키로 그 서버에 접속할 수 없습니다.")
          ) : (
            trRich("고른 서버의 <c>~/.ssh/authorized_keys</c>에 공개키를 추가합니다. 각 서버에는 세션에 설정된 방식으로 접속합니다.")
          )}
        </p>

        {sessions.length === 0 ? (
          <p className="hint">{tr("저장된 세션이 없습니다. 먼저 세션을 추가하세요.")}</p>
        ) : (
          <ul className="deploy-list">
            {sessions.map((s) => {
              const status = statuses.get(s.id);
              return (
                <li key={s.id}>
                  <label className="checkbox">
                    <input
                      type="checkbox"
                      checked={selected.has(s.id)}
                      disabled={started}
                      onChange={() => toggle(s.id)}
                    />
                    <span className="deploy-target">
                      <span>
                        {s.group && <span className="deploy-group">{s.group} / </span>}
                        {s.name}
                        {deployedIds.has(s.id) && <span className="badge">{tr("배포됨")}</span>}
                        {usesKey(s) && <span className="badge">{tr("이 키로 접속")}</span>}
                      </span>
                      <span className="hint">{sessionAddress(s)}</span>
                    </span>
                  </label>
                  {status && status.state !== "waiting" && (
                    <span className={`deploy-status ${status.state}`}>
                      <span className={`status-dot ${STATUS_CLASS[status.state]}`} />
                      {status.state === "running" ? (removing ? tr("제거 중...") : tr("배포 중...")) : status.message}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        <label className="checkbox">
          <input
            type="checkbox"
            checked={switchAuth}
            disabled={started}
            onChange={(e) => setSwitchAuth(e.target.checked)}
          />
          {removing
            ? tr("이 키로 접속하던 세션은 비밀번호 접속으로 되돌리기")
            : tr("배포한 뒤 그 세션을 이 키로 접속하도록 바꾸기")}
        </label>
        {!removing && switchAuth && agent && (
          <p className="hint">{tr("세션의 인증 방식을 SSH 에이전트로 바꾸고 이 키를 쓰게 합니다.")}</p>
        )}
        {!removing && switchAuth && encrypted && (
          <p className="hint">{tr("암호가 걸린 키라서 접속할 때 패스프레이즈를 묻습니다 (저장할 수 있습니다).")}</p>
        )}
        {removing && !switchAuth && selectedUsingKey.length > 0 && (
          <p className="hint">
            {tr("{{value}} 세션은 제거한 뒤 접속할 수 없게 됩니다.", { value: selectedUsingKey.map((s) => s.name).join(", ") })}
          </p>
        )}

        <div className="modal-buttons">
          {started ? (
            <button type="button" onClick={onClose} disabled={running}>
              {running ? (removing ? tr("제거 중...") : tr("배포 중...")) : tr("닫기")}
            </button>
          ) : (
            <>
              <button type="button" className="secondary" onClick={onClose}>
                {tr("취소")}
              </button>
              <button
                type="button"
                className={removing ? "danger" : ""}
                onClick={run}
                disabled={selected.size === 0}
              >
                {selected.size > 0
                  ? removing ? tr("{{count}}개 서버에서 제거", { count: selected.size }) : tr("{{count}}개 서버에 배포", { count: selected.size })
                  : removing
                    ? tr("제거")
                    : tr("배포")}
              </button>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}
