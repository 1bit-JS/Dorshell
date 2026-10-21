# SSH Project (가칭)

SSH 접속, 키 관리, 파일 전송을 하나의 프로그램에서 쉽게 다룰 수 있도록 하는 데스크톱 SSH 클라이언트.
레퍼런스 제품은 **WindTerm** 이며, 비교 분석은 [docs/windterm-reference.md](docs/windterm-reference.md) 참고.

## 1. 목표

- 여러 서버 접속 정보를 세션으로 저장·분류하고 한 번에 접속
- SSH 키 생성·가져오기·배포를 GUI로 처리 (`ssh-keygen`, `ssh-copy-id` 수준의 작업을 클릭 몇 번으로)
- 터미널과 나란히 붙는 SFTP 파일 브라우저로 업로드/다운로드
- 비밀번호·개인키 등 민감 정보는 마스터 비밀번호로 암호화해 보관

## 2. 핵심 기능 (범위)

### 2.1 세션 관리
- 세션 생성/편집/복제/삭제, 그룹(폴더)·태그 분류, 검색
- 접속 옵션: 호스트, 포트, 사용자, 인증 방식, 점프 호스트(ProxyJump), 인코딩, 터미널 타입
- `~/.ssh/config` 가져오기 / 내보내기
- 최근 접속 기록, 즐겨찾기

### 2.2 터미널
- SSH2 접속 (인증: 비밀번호, 공개키, keyboard-interactive)
- 탭 + 분할 창(split pane), 다중 세션 동시 입력(sync input)
- xterm-256color / 트루컬러, 유니코드·한글 정상 출력
- 스크롤백 검색, 세션 로그 저장
- 자동 재접속, Keep-alive

### 2.3 키 관리
- 키 생성: Ed25519(기본), RSA(3072/4096), ECDSA
- 기존 키 가져오기: OpenSSH 형식, PuTTY `.ppk` 변환
- 패스프레이즈 설정/변경
- 공개키 서버 배포 (`authorized_keys` 추가)
- 내장 SSH Agent 또는 OS Agent(Windows OpenSSH Agent, Pageant) 연동
- known_hosts 관리 (호스트 키 지문 확인·변경 경고)

### 2.4 파일 전송
- SFTP 파일 브라우저 (터미널 세션과 연결 공유)
- 드래그 앤 드롭 업로드/다운로드, 전송 큐·진행률·재시도
- 원격 파일 이름 변경/삭제/권한(chmod) 변경
- (후순위) SCP, 폴더 동기화, 원격 파일 바로 편집 후 자동 업로드

### 2.5 터널링
- 로컬(-L) / 원격(-R) / 동적(-D, SOCKS) 포트 포워딩
- 세션별 터널 프리셋 저장

### 2.6 보안
- 저장 자격증명 암호화 (마스터 비밀번호 → KDF(Argon2id) → AES-256-GCM)
- OS 보안 저장소 연동 옵션 (Windows Credential Manager / macOS Keychain / libsecret)
- 잠금 화면(일정 시간 미사용 시 잠금)

## 3. 단계별 로드맵

| 단계 | 내용 | 상태 |
|------|------|------|
| **MVP** | 세션 저장/접속, 비밀번호·공개키(PEM/OpenSSH/PPK) 인증, 점프 서버(ProxyJump) 1단계, 단일 탭 터미널, known_hosts 검증 | 완료 |
| **v0.2** | 탭·분할 창, 키 생성/가져오기/배포, 자격증명 암호화 저장 (+ 동기 입력, 호스트 키 확인·관리, 열린 창의 연결 정보 수정) | 완료 (SSH Agent 연동은 보류) |
| **v0.3** | SFTP 브라우저, 전송 큐 (+ 원격 파일 편집기, 터미널 cd 따라가기) | 완료 |
| **v0.4** | 포트 포워딩, 다단계 점프 호스트, `~/.ssh/config` 연동 | |
| **이후** | SSH Agent 연동, 세션 로그, 자동 완성, 테마, Serial/Telnet 등 추가 프로토콜 | |

### v0.3 파일 브라우저 설계 (확정)

- **위치**: 터미널 아래에 붙는 파일 패널 (탭 줄의 파일 버튼, `Alt+Shift+F`). 지금 보고 있는 창의 서버를 따라간다. 창마다 마지막으로 본 서버 폴더를 기억한다.
- **화면**: 왼쪽 내 PC, 가운데 서버, 오른쪽 전송 목록. 반대쪽 목록으로 끌어다 놓거나 파일을 더블클릭하면 전송하고, 탐색기에서 서버 목록으로 끌어다 놓아도 올린다.
- **연결**: 터미널 창이 쓰는 SSH 연결에서 SFTP 채널을 연다 (다시 로그인하지 않음). 창을 닫거나 연결이 끊기면 그 연결의 파일 목록과 진행 중인 전송도 끊긴다.
- **전송 큐**: 동시에 3개. 받는 쪽에 같은 이름이 있으면 덮어쓰기·이어 받기(받는 쪽이 더 작을 때)·이름 바꿔 저장·건너뛰기 중 고르고, "남은 충돌에도 적용"을 고를 수 있다. 실패·취소한 전송은 다시 시도하면 받은 만큼 이어서 보낸다.
- **파일 작업**: 새 폴더, 이름 바꾸기(F2), 삭제(Del, 폴더는 내용까지), 서버 파일 권한 변경.
- **편집기**: 서버 파일을 앱 안의 편집기(CodeMirror)로 열어 고치고 `Ctrl+S`로 바로 저장한다 (F4, 우클릭 → 편집). "새 파일", "클립보드로 새 파일"로 붙여 넣은 코드를 터미널(nano, `cat <<EOF`)을 거치지 않고 SFTP로 그대로 쓴다. 줄바꿈은 LF로 맞추고(CRLF 파일은 그대로), 스크립트는 실행 권한을 줄 수 있다. 연 뒤에 서버에서 바뀐 파일은 덮어쓰기 전에 묻는다. UTF-8 텍스트, 5MB까지.
- **터미널 따라가기**: 터미널에서 `cd` 하면 서버 목록이 따라간다. 셸 연동(OSC 7)은 접속할 때 첫 프롬프트에서 셸 메모리에만 넣는다 (bash·zsh). 서버에 파일을 두거나 설정 파일을 고치지 않고, 넣는 입력은 화면과 셸 기록에 남지 않으며 접속을 끊으면 사라진다. 예전 버전이 설치해 둔 `~/.ssh-project/`와 설정 파일의 한 줄은 접속할 때 지운다.
- **자주 쓰는 명령어**: 셸 연동이 명령마다 종료 코드와 명령(OSC 1337 `SshProjectCommand`)을 알려 주고, **성공한 명령만**(종료 코드 0, `tail -f`·`journalctl -f`처럼 Ctrl+C로 끝낸 130 포함) 사이드바 아래 시트에 모인다. 같은 명령을 반복해도 매번 센다. 오타·실패한 명령, 비밀번호가 들어 있어 보이는 명령, 앞에 공백을 둔 명령은 모으지 않는다. **제외 규칙**(시트의 "제외 규칙"이나 각 명령의 ⊘로 여는 창. 명령 하나를 넣어 빠지는지 확인하고, 저장하면 빠질 기록을 미리 본다)은 `.gitignore`처럼 한 줄에 하나: `*`는 아무 글자, `?`는 한 글자, `!`로 시작하면 예외, `#`은 주석. 기본값은 `ls`·`pwd`·`cd` 같은 흔한 명령이고, `cd *`를 더하면 모든 cd 이동이 빠진다. 저장하면 이미 쌓인 기록 중 걸리는 것도 지운다 (고정한 명령은 남김). 클릭하면 터미널에 넣고(실행하지 않음), 더블클릭·▶는 바로 실행한다. 고정·복사·삭제, 직접 추가.
- **보기**: 탭 줄의 Aa 메뉴. 글꼴 크기(`Ctrl+=` / `Ctrl+-` / `Ctrl+0`, `Ctrl+휠`), 로그 강조(ERROR·WARN·INFO·DEBUG, 시각, HTTP 4xx/5xx, IP를 색으로. 서버 출력은 건드리지 않고 화면에만 칠하며, 이미 색이 있는 출력과 vim 같은 전체 화면 프로그램은 그대로), 스크롤백 크기, 터미널 찾기(`Ctrl+Shift+F`).
- **복사·붙여넣기**: 끌어서 고른 글자를 우클릭 → 복사, 우클릭 → 붙여넣기. 단축키는 Windows Terminal과 같다: 고른 글자가 있으면 `Ctrl+C`가 복사(없으면 평소처럼 중단), `Ctrl+Shift+C`·`Ctrl+Insert`도 복사, `Ctrl+V`·`Ctrl+Shift+V`·`Shift+Insert`는 붙여넣기.
- **창 옮기기**: 분할 창의 머리줄을 끌어 다른 창의 왼쪽·오른쪽·위·아래에 놓으면 그 자리로 옮기고, 탭 줄에 놓으면 새 탭으로 떼어 낸다. 탭을 끌면 순서가 바뀌고, 다른 탭 위에 잠깐 멈췄다가 그 탭의 창 옆에 놓으면 탭 전체가 분할로 합쳐진다 (끄는 중 Esc는 취소).
- **떠 있는 창**: 창 머리줄·탭 줄의 띄우기 버튼(또는 우클릭 → 떠 있는 창으로 띄우기)으로 창을 앱 화면 위에 띄운다. 어디든 옮기고 크기를 바꿀 수 있고, "원래 자리로"(머리줄 더블클릭)를 누르면 떼어 낸 탭·분할 자리로 돌아간다. 탭 줄에 끌어 놓으면 새 탭이 된다. 연결은 그대로 이어진다.
- **탭 이동·단축키 목록**: `Ctrl+Tab`/`Ctrl+Shift+Tab`(또는 `Ctrl+PageDown`/`PageUp`)으로 다음·이전 탭, `Ctrl+1`~`8`은 그 번째, `Ctrl+9`는 마지막 탭. 단축키 전체는 `Ctrl+Shift+/` 또는 탭 줄의 키보드 버튼으로 본다 (`F1`은 터미널 밖에서만. htop 등이 도움말 키로 쓴다).
- **뒤로 미룸**: 내 PC의 외부 편집기로 열고 저장할 때 자동 업로드, root 권한 파일 저장(sudo), 폴더 동기화, SCP.

## 4. 기술 스택 (확정)

**Tauri 2 + Rust**, 대상 플랫폼은 **Windows 우선** (macOS/Linux는 이후 확장).

| 영역 | 선택 | 비고 |
|------|------|------|
| 앱 셸 | Tauri 2 | Windows는 WebView2 사용 |
| 프런트엔드 | React + TypeScript + Vite | 패키지 매니저: pnpm |
| 터미널 렌더링 | xterm.js (+ fit, search, webgl 애드온) | |
| 비동기 런타임 | tokio | |
| SSH 프로토콜 | `russh` | 순수 Rust, async |
| SFTP | `russh-sftp` | 터미널과 같은 연결 재사용 |
| 키 처리 | `ssh-key` (생성·파싱·OpenSSH 형식), `.ppk` 변환은 별도 구현 또는 크레이트 검토 | |
| 저장소 | SQLite (`rusqlite`) | 세션·그룹·known_hosts |
| 암호화 | `argon2` + `aes-gcm` | 마스터 비밀번호 기반 |
| OS 자격증명 | `keyring` (Windows Credential Manager) | 옵션 |
| SSH Agent | Windows OpenSSH Agent(named pipe `\\.\pipe\openssh-ssh-agent`), Pageant 연동 | 보류 |

프런트엔드 ↔ Rust 통신
- 명령(접속, 키 생성, 파일 목록 등): Tauri `invoke` 명령
- 터미널 출력·전송 진행률 같은 스트림: Tauri `Channel` / 이벤트

### 개발 환경 (Windows)
- Rust (rustup, `stable-x86_64-pc-windows-msvc`)
- Visual Studio Build Tools — "C++를 사용한 데스크톱 개발" 워크로드
- WebView2 런타임 (Windows 10/11 대부분 기본 설치)
- Node.js 20+, pnpm

### 개발 명령
- `pnpm tauri dev` — 개발 모드 실행
- `cd src-tauri && cargo test` — 접속·인증·점프 서버, 세션 저장소 테스트 (프로세스 안에 테스트 SSH 서버를 띄워 검증)
- `cd src-tauri && cargo test dev_server -- --ignored --nocapture` — 앱을 직접 확인할 때 쓰는 개발용 SSH 서버 (`127.0.0.1:2222`, 사용자 `tester` / 비밀번호 `pw`, 또는 `src-tauri/tests/fixtures`의 키). SFTP도 되며, `%TEMP%` 아래 `ssh-project-dev-sftp` 폴더를 서버의 `/`로 보여 준다 (처음 실행할 때 예제 파일을 만든다. `DEV_SFTP_ROOT`로 바꿀 수 있다)

### 앱 데이터 위치 (Windows)
`%APPDATA%\com.sshproject.app\`
- `sessions.db` — 저장된 세션 (SQLite). 비밀번호·패스프레이즈는 사용자가 저장을 선택한 경우에만 마스터 비밀번호로 암호화해 함께 저장 (Argon2id → AES-256-GCM). 키는 잠금을 푼 동안 메모리에만 있다. "앱을 켤 때 자동으로 잠금 해제"를 켜면 키를 Windows DPAPI(현재 사용자 계정)로 감싸 함께 저장한다. 마스터 비밀번호를 잊으면 저장된 값만 초기화할 수 있다. 세션 편집의 "저장된 비밀번호 보기"는 저장소가 열려 있어도 마스터 비밀번호를 다시 확인한 뒤 30초 동안만 보여 준다
- `known_hosts` — 앱에서 새로 신뢰한 호스트 키
- `keys\` — 앱에서 만든 SSH 키와 PuTTY(.ppk)에서 변환한 키 (OpenSSH 형식, `.pub` 포함). 가져온 OpenSSH·PEM 키는 원래 위치에 둔 채 목록(sessions.db)에만 등록

개발·테스트 중에 실제 데이터와 섞이지 않게 하려면 환경 변수 `SSH_PROJECT_DATA_DIR`로 다른 폴더를 지정한다.
설치된 앱과 개발 빌드를 동시에 띄울 때는 `WEBVIEW2_USER_DATA_FOLDER`도 다른 폴더로 지정해야 WebView2 충돌이 나지 않는다.

## 5. 프로젝트 구조 (예정)

```
ssh-project/
├─ docs/                    # 설계 문서, 레퍼런스 분석
├─ src/                     # 프런트엔드 (React + TS)
│  ├─ components/
│  │  ├─ sessions/          # 세션 트리, 세션 편집
│  │  ├─ terminal/          # xterm.js 래퍼, 탭·분할
│  │  ├─ files/             # SFTP 브라우저, 전송 큐
│  │  └─ keys/              # 키 관리 화면
│  ├─ lib/                  # invoke 래퍼, 타입
│  └─ main.tsx
├─ src-tauri/               # Rust 백엔드
│  ├─ src/
│  │  ├─ ssh/               # 연결, 인증, PTY 채널, 포워딩
│  │  ├─ sftp/              # 파일 작업, 전송 큐
│  │  ├─ keys/              # 키 생성/변환/Agent 연동
│  │  ├─ storage/           # SQLite, 자격증명 암호화
│  │  ├─ commands.rs        # Tauri 명령 정의
│  │  └─ lib.rs
│  ├─ Cargo.toml
│  └─ tauri.conf.json
└─ package.json
```
