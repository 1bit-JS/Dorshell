import type { VaultStatus } from "../../lib/vault";

interface Props {
  status: VaultStatus | null;
  onUnlock: () => void;
  onLock: () => void;
  onChangePassword: () => void;
  onSetRemember: (remember: boolean) => void;
}

/**
 * 사이드바의 비밀번호 저장소 상태와 잠금·해제 버튼.
 * 마스터 비밀번호는 처음 비밀번호를 저장할 때 설정하므로, 그 전에는 보이지 않는다.
 */
export function VaultBar({ status, onUnlock, onLock, onChangePassword, onSetRemember }: Props) {
  if (!status?.initialized) return null;

  return (
    <div className="vault-bar">
      <div className="vault-bar-row">
        <span title="비밀번호 저장소: 저장한 비밀번호·패스프레이즈는 마스터 비밀번호로 암호화됩니다">
          암호 저장소 ·{" "}
          <span className={status.unlocked ? "vault-unlocked" : "vault-locked"}>{status.unlocked ? "열림" : "잠김"}</span>
        </span>
        <span className="vault-bar-actions">
          {status.unlocked ? (
            <>
              <button type="button" className="link-button" onClick={onChangePassword} title="마스터 비밀번호 변경">
                변경
              </button>
              <button
                type="button"
                className="link-button"
                onClick={onLock}
                title="저장된 비밀번호로 접속하거나 다시 연결할 때 마스터 비밀번호를 다시 묻습니다"
              >
                잠그기
              </button>
            </>
          ) : (
            <button type="button" className="link-button" onClick={onUnlock}>
              잠금 해제
            </button>
          )}
        </span>
      </div>
      {status.rememberSupported && (
        <label
          className="checkbox vault-remember"
          title={status.unlocked ? "같은 Windows 계정이면 앱을 켤 때 마스터 비밀번호를 묻지 않습니다" : "잠금을 해제해야 켤 수 있습니다"}
        >
          <input
            type="checkbox"
            checked={status.remembered}
            disabled={!status.unlocked && !status.remembered}
            onChange={(e) => onSetRemember(e.target.checked)}
          />
          앱을 켤 때 자동으로 잠금 해제
        </label>
      )}
    </div>
  );
}
