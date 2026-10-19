import { type ReactNode, useId } from "react";

interface Props {
  label: ReactNode;
  children: ReactNode;
  className?: string;
}

/**
 * 제목 + 입력 칸 한 묶음.
 * `<label>`로 감싸면 제목 글자나 빈 공간을 눌러도 입력 칸에 포커스가 가므로,
 * 제목은 일반 글자로 두고 입력 칸을 직접 눌렀을 때만 활성화되게 한다.
 */
export function Field({ label, children, className = "" }: Props) {
  const id = useId();
  return (
    <div className={`field ${className}`} role="group" aria-labelledby={id}>
      <span id={id} className="field-label">
        {label}
      </span>
      {children}
    </div>
  );
}
