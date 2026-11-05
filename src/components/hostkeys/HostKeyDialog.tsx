import { type HostKeyIssue, hostLabel } from "../../lib/hostKeys";
import { Modal } from "../common/Modal";
import { tr, trRich } from "../../lib/i18n";

interface Props {
  issue: HostKeyIssue;
  /** 신뢰하면 `true`. 창을 닫아도 `false`. */
  onAnswer: (trust: boolean) => void;
}

/** 처음 보는 서버나 키가 바뀐 서버에 접속하기 전에 지문을 확인받는다. */
export function HostKeyDialog({ issue, onAnswer }: Props) {
  const label = hostLabel(issue.host, issue.port);
  const changed = issue.kind === "changed";

  return (
    <Modal title={changed ? tr("호스트 키가 바뀌었습니다") : tr("처음 접속하는 서버")} onClose={() => onAnswer(false)}>
      <div className="host-key-dialog">
        {changed ? (
          <div className="host-key-warning">
            {trRich("<b>{{label}}</b> 서버가 보낸 키가 저장된 키와 다릅니다. 서버를 다시 설치했거나 키를 바꾼 경우일 수 있지만, 누군가 중간에서 접속을 가로채는 것(중간자 공격)일 수도 있습니다. 서버 관리자에게 확인하기 전에는 교체하지 마세요.", { label })}
          </div>
        ) : (
          <p className="hint">
            {trRich("<b>{{label}}</b>에 처음 접속합니다. 아래 지문이 서버의 실제 지문과 같은지 확인하세요. 신뢰하면 기록해 두고, 다음부터는 키가 같을 때 묻지 않습니다.", { label })}
          </p>
        )}

        <dl className="host-key-facts">
          <dt>{tr("호스트")}</dt>
          <dd>{label}</dd>
          <dt>{tr("키 종류")}</dt>
          <dd>{issue.algorithm}</dd>
          {changed && issue.previousFingerprint && (
            <>
              <dt>{tr("저장된 지문")}</dt>
              <dd className="mono">{issue.previousFingerprint}</dd>
            </>
          )}
          <dt>{changed ? tr("새 지문") : tr("지문")}</dt>
          <dd className="mono host-key-fingerprint">{issue.fingerprint}</dd>
        </dl>

        {!changed && (
          <p className="hint">
            {trRich("서버에서 <c>ssh-keygen -lf /etc/ssh/ssh_host_{{algorithm}}_key.pub</c>로 지문을 볼 수 있습니다.", { algorithm: shortAlgorithm(issue.algorithm) })}
          </p>
        )}
        {changed && issue.previousSource === "user" && (
          <p className="hint">
            {trRich("기존 기록은 <c>~/.ssh/known_hosts</c>에 있습니다. 그 파일은 그대로 두고 앱 기록에 새 키를 저장합니다.")}
          </p>
        )}

        <div className="modal-buttons">
          {/* 키가 바뀐 경우는 Enter로 바로 교체되지 않도록 취소에 포커스를 둔다. */}
          <button type="button" className="secondary" onClick={() => onAnswer(false)} autoFocus={changed}>
            {tr("취소")}
          </button>
          <button type="button" className={changed ? "danger" : undefined} onClick={() => onAnswer(true)} autoFocus={!changed}>
            {changed ? tr("새 키로 교체하고 접속") : tr("신뢰하고 접속")}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** `ssh-ed25519` → `ed25519`, `ecdsa-sha2-nistp256` → `ecdsa`, `ssh-rsa` → `rsa`. */
function shortAlgorithm(algorithm: string) {
  if (algorithm.startsWith("ecdsa")) return "ecdsa";
  return algorithm.replace(/^ssh-/, "");
}
