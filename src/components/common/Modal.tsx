import { type ReactNode, useEffect, useRef } from "react";

import { isComposing } from "../../lib/ime";
import { tr } from "../../lib/i18n";

interface Props {
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** 넓은 창 (목록 화면 등). */
  wide?: boolean;
  /** 화면을 거의 채우는 창 (편집기). */
  large?: boolean;
  /** 제목 줄 오른쪽(닫기 버튼 앞)에 둘 것. */
  headerExtra?: ReactNode;
}

/** 열린 모달 순서. 모달 위에 모달이 뜨면 Esc는 맨 위 것만 닫는다. */
const stack: object[] = [];

export function Modal({ title, onClose, children, wide, large, headerExtra }: Props) {
  const token = useRef({}).current;
  // onClose는 렌더링마다 바뀌므로, 스택 순서가 흔들리지 않게 effect 밖에서 최신 값을 참조한다.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    stack.push(token);
    const onKey = (e: KeyboardEvent) => {
      // 안쪽에서 Esc를 이미 썼으면(편집기의 찾기 창 닫기 등) 창은 닫지 않는다.
      if (e.key === "Escape" && !isComposing(e) && !e.defaultPrevented && stack[stack.length - 1] === token) onCloseRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      stack.splice(stack.indexOf(token), 1);
    };
  }, [token]);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? "wide" : ""} ${large ? "large" : ""}`} role="dialog" aria-label={title}>
        <div className="modal-header">
          <h2>{title}</h2>
          {headerExtra}
          <button type="button" className="modal-close" onClick={onClose} aria-label={tr("닫기")} title={tr("닫기 (Esc)")}>
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
              <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
