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

| 단계 | 내용 |
|------|------|
| **MVP** | 세션 저장/접속, 비밀번호·공개키(PEM/OpenSSH/PPK) 인증, 점프 서버(ProxyJump) 1단계, 단일 탭 터미널, known_hosts 검증 |
| **v0.2** | 탭·분할 창, 키 생성/가져오기/배포, 자격증명 암호화 저장 |
| **v0.3** | SFTP 브라우저, 전송 큐 |
| **v0.4** | 포트 포워딩, 다단계 점프 호스트, `~/.ssh/config` 연동 |
| **이후** | 동기 입력, 세션 로그, 자동 완성, 테마, Serial/Telnet 등 추가 프로토콜 |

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
| SSH Agent | Windows OpenSSH Agent(named pipe `\\.\pipe\openssh-ssh-agent`), Pageant 연동 | v0.2 |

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
- `cd src-tauri && cargo test dev_server -- --ignored --nocapture` — 앱을 직접 확인할 때 쓰는 개발용 SSH 서버 (`127.0.0.1:2222`, 사용자 `tester` / 비밀번호 `pw`, 또는 `src-tauri/tests/fixtures`의 키)

### 앱 데이터 위치 (Windows)
`%APPDATA%\com.sshproject.app\`
- `sessions.db` — 저장된 세션 (SQLite). 비밀번호·패스프레이즈는 사용자가 저장을 선택한 경우에만 마스터 비밀번호로 암호화해 함께 저장 (Argon2id → AES-256-GCM). 키는 잠금을 푼 동안 메모리에만 있다. "앱을 켤 때 자동으로 잠금 해제"를 켜면 키를 Windows DPAPI(현재 사용자 계정)로 감싸 함께 저장한다. 마스터 비밀번호를 잊으면 저장된 값만 초기화할 수 있다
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
