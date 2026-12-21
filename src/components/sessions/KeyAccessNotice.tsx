import { useEffect, useState } from "react";

import { type KeyAccess, grantKeyRead, keyFileAccess } from "../../lib/keys";
import { tr } from "../../lib/i18n";

interface Props {
  path: string;
  /** 파일이 없을 때도 알린다. */
  showMissing?: boolean;
  /** 권한을 고친 뒤. */
  onFixed?: () => void;
}

/**
 * 키 파일을 읽을 수 없으면 알린다. 권한이 없으면 "읽기 권한 주기"로 이 PC 사용자에게 읽기 권한을 준다.
 * 다른 사용자의 권한은 늘리지 않는다.
 */
export function KeyAccessNotice({ path, showMissing = false, onFixed }: Props) {
  const [access, setAccess] = useState<KeyAccess>("ok");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setError(null);
    const trimmed = path.trim();
    if (!trimmed) {
      setAccess("ok");
      return;
    }
    // 입력하는 동안에는 묻지 않는다.
    let alive = true;
    const timer = window.setTimeout(() => {
      keyFileAccess(trimmed).then(
        (next) => alive && setAccess(next),
        () => {},
      );
    }, 300);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [path]);

  async function fix() {
    setBusy(true);
    setError(null);
    try {
      await grantKeyRead(path.trim());
      setAccess(await keyFileAccess(path.trim()));
      onFixed?.();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  if (access === "missing" && showMissing) {
    return <span className="key-access warning">{tr("키 파일이 없습니다.")}</span>;
  }
  if (access !== "denied") return null;
  return (
    <span className="key-access">
      <span className="warning">{tr("이 키 파일을 읽을 권한이 없습니다. 파일의 접근 권한에 이 PC 사용자가 빠져 있습니다.")}</span>
      <button
        type="button"
        className="link-button"
        disabled={busy}
        onClick={() => void fix()}
        title={tr("이 PC 사용자에게만 읽기 권한을 줍니다. 다른 사용자의 권한은 바꾸지 않습니다.")}
      >
        {tr("읽기 권한 주기")}
      </button>
      {error && <span className="error">{error}</span>}
    </span>
  );
}
