/** 터미널 붙여넣기 전 정리와 확인. 터미널은 React 밖의 객체라서 확인 창은 여기로 연결한다. */

/**
 * 제어 문자를 지운다 (탭·줄바꿈은 남긴다). 웹페이지에서 복사한 글에 숨은 ESC로
 * 붙여넣기 구간을 끝내고 명령을 실행하거나, 터미널 설정을 바꾸지 못하게 한다.
 */
export function sanitizePaste(text: string): string {
  return text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, "");
}

/**
 * 받는 쪽이 줄바꿈을 Enter로 처리할 수 있는가. bash 5.1+·zsh·vim처럼 붙여넣기 구간을 아는
 * 프로그램(bracketed paste)은 줄바꿈이 있어도 사용자가 Enter를 누르기 전에는 실행하지 않는다.
 * 동기 입력 중이면 다른 창의 상태는 알 수 없으므로 항상 위험하게 본다.
 */
export function pasteMayRun(text: string, bracketed: boolean, broadcast: boolean): boolean {
  return /[\r\n]/.test(text) && (!bracketed || broadcast);
}

export interface PasteRequest {
  text: string;
  broadcast: boolean;
}

type Confirmer = (request: PasteRequest) => Promise<boolean>;
let confirmer: Confirmer | null = null;

/** 창마다 확인 창 컴포넌트가 등록한다. 해제 함수를 돌려준다. */
export function setPasteConfirmer(next: Confirmer): () => void {
  confirmer = next;
  return () => {
    if (confirmer === next) confirmer = null;
  };
}

/** 사용자가 허락하면 `true`. 물어볼 창이 없으면 보내지 않는다. */
export function confirmPaste(request: PasteRequest): Promise<boolean> {
  return confirmer ? confirmer(request) : Promise.resolve(false);
}
