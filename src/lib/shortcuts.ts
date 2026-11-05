import { tr } from "./i18n";

/**
 * 단축키 안내 창에 보여 줄 목록. 실제 처리는 각 화면(App의 전역 단축키, 터미널, 파일 목록, 편집기)에 있으니
 * 단축키를 바꾸면 여기도 같이 고친다.
 */
export interface ShortcutGroup {
  title: string;
  items: { keys: string[]; label: string; note?: string }[];
}

export const shortcuts = (): ShortcutGroup[] => [
  {
    title: tr("탭"),
    items: [
      { keys: ["Ctrl+Tab", "Ctrl+PageDown"], label: tr("다음 탭") },
      { keys: ["Ctrl+Shift+Tab", "Ctrl+PageUp"], label: tr("이전 탭") },
      { keys: ["Ctrl+1 … Ctrl+8"], label: tr("그 번째 탭으로") },
      { keys: ["Ctrl+9"], label: tr("마지막 탭으로") },
      { keys: [tr("가운데 클릭")], label: tr("탭 닫기") },
      { keys: [tr("끌기")], label: tr("탭 순서 바꾸기 · 다른 탭 위에서 멈췄다 창 옆에 놓으면 합치기") },
    ],
  },
  {
    title: tr("분할 창"),
    items: [
      { keys: ["Alt+Shift+="], label: tr("오른쪽으로 분할") },
      { keys: ["Alt+Shift+-"], label: tr("아래로 분할") },
      { keys: ["Alt+←→↑↓"], label: tr("옆 창으로 이동") },
      { keys: ["Ctrl+Shift+W"], label: tr("창 닫기") },
      { keys: ["Alt+Shift+I"], label: tr("동기 입력 켜기·끄기") },
      { keys: [tr("머리줄 끌기")], label: tr("다른 창 옆·탭 줄로 옮기기"), note: tr("끄는 중 Esc는 취소") },
      { keys: [tr("떠 있는 창 머리줄 더블클릭")], label: tr("원래 자리로") },
    ],
  },
  {
    title: tr("터미널"),
    items: [
      { keys: ["Ctrl+C"], label: tr("복사"), note: tr("고른 글자가 있을 때. 없으면 실행 중인 명령 중단") },
      { keys: ["Ctrl+Shift+C", "Ctrl+Insert"], label: tr("복사") },
      { keys: ["Ctrl+V", "Ctrl+Shift+V", "Shift+Insert"], label: tr("붙여넣기") },
      { keys: ["Ctrl+Shift+F"], label: tr("터미널에서 찾기"), note: tr("Enter 다음, Shift+Enter 이전, Esc 닫기") },
      { keys: ["Ctrl+=", "Ctrl+-", "Ctrl+0"], label: tr("글꼴 크게 · 작게 · 기본") },
      { keys: [tr("Ctrl+휠")], label: tr("글꼴 크기") },
    ],
  },
  {
    title: tr("파일 패널"),
    items: [
      { keys: ["Alt+Shift+F"], label: tr("파일 패널 열기·닫기") },
      { keys: ["Enter"], label: tr("폴더 열기 · 파일 전송") },
      { keys: ["Backspace"], label: tr("상위 폴더") },
      { keys: ["F2"], label: tr("이름 바꾸기") },
      { keys: ["F4"], label: tr("서버 파일 편집") },
      { keys: ["F5"], label: tr("새로 고침") },
      { keys: ["Delete"], label: tr("삭제") },
      { keys: ["Ctrl+A"], label: tr("모두 선택") },
      { keys: ["Tab"], label: tr("경로 칸: 폴더 이름 자동 완성"), note: tr("↑↓로 고르기, Ctrl+Backspace 한 단계 위") },
    ],
  },
  {
    title: tr("왼쪽 패널"),
    items: [
      { keys: ["Alt+Shift+B"], label: tr("왼쪽 패널 열기·닫기"), note: tr("왼쪽 끝 막대의 버튼으로도 연다") },
      { keys: ["Alt+Shift+C"], label: tr("자주 쓰는 명령어 펼치기·접기"), note: tr("왼쪽 패널이 닫혀 있으면 함께 연다") },
    ],
  },
  {
    title: tr("편집기 · 기타"),
    items: [
      { keys: ["Ctrl+S"], label: tr("편집기: 저장") },
      { keys: ["Ctrl+F"], label: tr("편집기: 찾기") },
      { keys: ["Ctrl+Enter"], label: tr("제외 규칙 창: 저장") },
      { keys: ["Ctrl+Shift+/", "F1"], label: tr("이 단축키 목록"), note: tr("F1은 터미널 밖에서만 (htop 등의 도움말 키)") },
      { keys: ["Esc"], label: tr("대화상자 닫기") },
    ],
  },
];
