import type { KeyboardEvent as ReactKeyboardEvent } from "react";

/**
 * 한글 등을 조합하는 중에 눌린 키인가. Enter·Esc를 처리하는 입력 칸은 이때 아무것도 하지 않는다.
 * 조합 중 Enter는 글자를 확정할 뿐이고, 곧이어 조합이 끝난 Enter가 한 번 더 올 수 있다.
 * macOS WebKit은 `isComposing` 없이 keyCode 229만 주기도 한다.
 */
export function isComposing(e: KeyboardEvent | ReactKeyboardEvent): boolean {
  const native = "nativeEvent" in e ? e.nativeEvent : e;
  return native.isComposing || native.keyCode === 229;
}
