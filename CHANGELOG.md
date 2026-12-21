# Changelog

Each release lists what changed for people using Dorshell. The release workflow copies the section for the tagged version into the GitHub release and the in-app update notice, so every version needs a section here before it is tagged.

## v0.6.1

- Import saved PuTTY and KiTTY sessions from the session list (Import sessions → PuTTY and KiTTY saved sessions). Host, port, user, `.ppk` key, port forwards, agent forwarding and SSH proxies (as jump hosts) are brought over. If a key file was moved, you can pick it again in the import list.
- When a key file cannot be read because your account is missing from its permissions, the session editor, the import list and the connection error say so, and **Grant read access** fixes it for your account only.
- Session folders: create empty folders ahead of time (New folder), rename (F2) or delete them from the folder's right-click menu, and move sessions by dragging them onto a folder or with **Move to folder** in the right-click menu. Ctrl+click selects several sessions to move together. Deleting a folder keeps its sessions.
- The sidebar can be resized by dragging its right edge (double-click for the default width). Folder tools sit just above the folders, and long session and folder names show in full when you hover over them.
- Keys in PuTTY format with a passphrase now ask for it when connecting. Before, the connection stopped without opening a tab.

---

- 세션 목록의 "세션 가져오기"에서 PuTTY·KiTTY에 저장된 세션을 가져옵니다. 호스트, 포트, 사용자, `.ppk` 키, 포트 포워딩, 에이전트 포워딩, SSH 프록시(점프 서버로)를 옮깁니다. 키 파일을 옮겼으면 가져오기 목록에서 다시 고를 수 있습니다.
- 키 파일의 접근 권한에 내 계정이 빠져 있어 읽을 수 없으면 세션 편집, 가져오기 목록, 접속 오류에서 알리고, **읽기 권한 주기**로 내 계정에만 읽기 권한을 줍니다.
- 세션 폴더: "새 폴더"로 빈 폴더를 미리 만들고, 폴더 우클릭 메뉴에서 이름 바꾸기(F2)·삭제를 합니다. 세션은 폴더로 끌어 놓거나 우클릭 메뉴의 **폴더로 옮기기**로 옮기고, Ctrl+클릭으로 여러 개를 골라 함께 옮깁니다. 폴더를 지워도 안의 세션은 남습니다.
- 왼쪽 패널의 오른쪽 경계를 끌어 폭을 바꿉니다 (더블클릭하면 기본 폭). 폴더 도구는 폴더들 바로 위로 옮겼고, 잘린 세션·폴더 이름은 마우스를 올리면 전체가 보입니다.
- 패스프레이즈가 걸린 PuTTY 형식 키로 접속할 때 패스프레이즈를 묻습니다. 전에는 탭이 열리지 않고 접속이 멈췄습니다.

## v0.6.0

- Installer for Windows (per-user, no administrator rights) and in-app updates: Dorshell checks for a new version once a day when it starts (can be turned off in Help) and installs it when you choose.
- Session logs: save a pane's shell output to a file from the right-click menu, or always record a session. Text-only or raw format, optional time on each line, one file across reconnects, and optional cleanup of old logs.
- Favorites and recent sessions at the top of the session list, and recent quick-connect addresses.
- Terminal color themes (Default, Light, High contrast, Solarized Dark and Light) and font choice.
- WebGL (GPU) rendering, which can be turned off in the View menu.

---

- Windows 설치 파일(사용자 폴더에 설치, 관리자 권한 불필요)과 앱 안 업데이트: 켤 때 하루 한 번 새 버전을 확인하고(도움말에서 끌 수 있음), 원할 때 설치합니다.
- 세션 로그: 우클릭으로 창의 셸 출력을 파일로 남기거나 세션마다 항상 기록합니다. 글자만·원본 형식, 줄마다 시각, 다시 연결해도 같은 파일, 오래된 로그 지우기.
- 세션 목록 맨 위의 즐겨찾기·최근 접속, 빠른 접속 최근 주소.
- 터미널 색 테마(기본, 밝은 테마, 고대비, Solarized Dark·Light)와 글꼴 고르기.
- WebGL(GPU) 렌더링 (보기 메뉴에서 끌 수 있음).
