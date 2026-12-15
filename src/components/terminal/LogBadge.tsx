import { useLogging } from "../../lib/sessionLog";
import { tr } from "../../lib/i18n";

/** 창(들) 중 셸 출력을 기록 중인 것이 있으면 탭·창 제목 옆에 작은 표시를 둔다. */
export function LogBadge({ keys }: { keys: readonly string[] }) {
  const logging = useLogging(keys);
  if (!logging) return null;
  return (
    <span className="log-badge" title={tr("세션 로그 기록 중")}>
      REC
    </span>
  );
}
