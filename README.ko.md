<p align="center">
  <img src="docs/Dorshell-banner.png" alt="Dorshell — SSH workspace" width="100%">
</p>

<p align="center">
  <a href="README.md">English</a> · <b>한국어</b>
</p>

# Dorshell

세션, 키, 파일 전송을 한곳에서 다루는 데스크톱 SSH 클라이언트입니다.
Tauri 2와 Rust로 만들었고, 화면은 React와 xterm.js입니다.

> **상태:** 초기 개발 단계(v0.6)입니다. Windows를 먼저 지원하며, macOS·Linux는 아직 확인하지 않았습니다.

## 설치

[Releases](https://github.com/1bit-JS/Dorshell/releases/latest)에서 `Dorshell_x.y.z_x64-setup.exe`를 받아 실행합니다. 지금 Windows 계정에만 설치하므로 관리자 권한이 필요 없습니다. 설치한 뒤에는 켤 때 하루 한 번 새 버전을 확인합니다 (도움말에서 끄거나 직접 확인할 수 있습니다).

설치 파일에 아직 코드 서명이 없어서, 처음 실행할 때 Windows SmartScreen이 "Windows의 PC 보호"를 띄울 수 있습니다. **추가 정보** → **실행**을 누르세요. 업데이트는 따로 서명되어 있고, 앱은 이 프로젝트의 키로 서명된 업데이트만 설치합니다.

## 기능

**세션과 접속**
- 그룹으로 묶고 검색할 수 있는 저장된 세션, 즐겨찾기와 최근 접속, 빠른 접속 (최근 입력 기록)
- 비밀번호·공개키 인증 (OpenSSH, PEM, PuTTY `.ppk` 키), 서버가 인증 코드(OTP) 등을 묻는 keyboard-interactive 인증
- SSH 에이전트 로그인: Bitwarden, 1Password, KeePassXC, Windows OpenSSH Agent, Pageant에 둔 키로 접속하고, 원하면 에이전트 포워딩(`ssh -A`)도 켭니다
- 점프 서버(ProxyJump): 점프 서버에도 점프 서버를 지정해 최대 8단계까지 거침
- `known_hosts`로 호스트 키를 확인하고, 키가 바뀌면 경고합니다. `@revoked`로 표시된 키는 접속을 거부합니다
- 여러 세션이 함께 쓰는 계정 (사용자 이름 + 비밀번호 또는 키)
- `~/.ssh/config`의 호스트를 세션으로 가져오기 (`HostName`, `Port`, `User`, `IdentityFile`, `IdentityAgent`, `ForwardAgent`, `ProxyJump`, 포트 포워딩, `Include`와 와일드카드 기본값)
- PuTTY·KiTTY에 저장된 세션 가져오기 (호스트, 포트, 사용자, `.ppk` 키, 포트 포워딩, 에이전트 포워딩, SSH 프록시는 점프 서버로)

**터미널**
- 탭과 분할 창, 창·탭을 끌어서 배치 바꾸기
- 여러 창에 동시 입력
- 창 하나 또는 탭 전체를 앱 밖의 별도 창으로 띄우기 (다른 모니터 등), 항상 위에 두기
- 로그 강조 (로그 수준, 시각, HTTP 오류, IP 주소). 화면에만 색을 칠하고 출력은 건드리지 않습니다
- 색 테마 5가지 (기본, 밝은 테마, 고대비, Solarized Dark·Light), 글꼴 고르기, 찾기, 글꼴 크기·스크롤백 조절. 로그 강조 색도 테마에 맞춰 바뀝니다
- WebGL(GPU) 렌더링으로 CPU를 덜 쓰고 큰 창·전체 화면 갱신을 부드럽게 그립니다. 쓸 수 없으면 기본 방식으로 그리고, 보기 메뉴에서 끌 수 있습니다
- 세션 로그: 창의 셸 출력을 파일로 남깁니다 (우클릭으로 시작하거나 세션마다 항상 기록). 글자만·원본 형식, 줄마다 시각, 다시 연결해도 같은 파일에 이어 쓰기, 오래된 로그 지우기를 지원합니다. 기본 폴더는 `문서\Dorshell\logs`이고 바꿀 수 있습니다
- 네트워크가 끊기거나 서버가 응답하지 않으면 약 5분 동안 자동으로 다시 연결합니다 (`exit`로 셸을 끝낸 창은 그대로 둡니다)
- Windows Terminal과 같은 복사·붙여넣기. 받는 프로그램이 바로 실행할 수 있는 여러 줄 붙여넣기는 먼저 묻습니다

**파일**
- 터미널 아래에 붙는 SFTP 브라우저. 터미널의 연결을 같이 써서 다시 로그인하지 않습니다
- 내 PC와 서버 사이 끌어다 놓기, 전송 큐, 같은 이름 처리, 이어 받기, 다시 시도
- 서버 텍스트 파일을 앱 안에서 바로 편집. 저장할 때 파일을 한 번에 바꿔치기해서 연결이 끊겨도 원본이 잘리지 않습니다
- 터미널에서 `cd` 하면 파일 목록이 따라갑니다 (bash·zsh, 서버에 아무것도 설치하지 않음)

**터널**
- 창의 연결로 여는 로컬(-L)·원격(-R)·동적 SOCKS4/5(-D) 포트 포워딩
- 세션에 저장해 두면 접속할 때마다 열고, 열린 창에서는 우클릭 메뉴로 터널을 더하거나 다시 시도하거나 닫습니다

**키와 비밀 정보**
- Ed25519, RSA(3072/4096), ECDSA P-256 키 생성, 기존 키 가져오기, `.ppk` 변환
- 서버의 `authorized_keys`에 공개키 추가·삭제 (Bitwarden 같은 SSH 에이전트에 있는 키도)
- 저장한 비밀번호·패스프레이즈는 마스터 비밀번호로 암호화합니다 (Argon2id → AES-256-GCM). Windows DPAPI로 자동 잠금 해제도 고를 수 있습니다

**기타**
- 성공한 셸 명령을 모아 보여 주는 자주 쓰는 명령어. `.gitignore` 형식의 제외 규칙을 쓰며, 비밀번호가 들어 있어 보이는 명령은 저장하지 않습니다
- 한국어·영어 화면. 접속을 끊지 않고 언제든 바꿀 수 있습니다

### 예정
설치 파일과 자동 업데이트.

## 소스에서 빌드

필요한 것 (Windows):
- [Rust](https://rustup.rs/) (`stable-x86_64-pc-windows-msvc`)
- Visual Studio Build Tools의 "C++를 사용한 데스크톱 개발" 워크로드
- WebView2 런타임 (Windows 10/11 대부분에 기본 설치)
- Node.js 20 이상, [pnpm](https://pnpm.io/)

```sh
pnpm install
pnpm tauri dev      # 개발 모드로 실행
pnpm tauri build --config '{"bundle":{"createUpdaterArtifacts":false}}'   # 설치 파일 만들기
```

그냥 `pnpm tauri build`를 하면 업데이트 파일에도 서명하므로 `TAURI_SIGNING_PRIVATE_KEY`에 업데이트 서명 키가 있어야 합니다. 릴리스는 GitHub Actions가 만듭니다: `CHANGELOG.md`와 `package.json`·`src-tauri/Cargo.toml`의 버전을 고친 뒤 `vX.Y.Z` 태그를 올리면 초안 릴리스가 올라가고, 게시하면 사용자에게 업데이트가 갑니다.

## 개발

- `cd src-tauri && cargo test`로 백엔드 테스트를 돌립니다. 테스트 프로세스 안에 SSH 서버를 띄우므로 외부 서버가 필요 없습니다.
- `cd src-tauri && cargo test dev_server -- --ignored --nocapture`는 앱을 직접 확인할 때 쓰는 SSH/SFTP 서버를 띄웁니다: `127.0.0.1:2222`, 사용자 `tester`, 비밀번호 `pw` (또는 `src-tauri/tests/fixtures`의 키). `%TEMP%` 아래 `ssh-project-dev-sftp` 폴더를 서버의 `/`로 보여 주며, `DEV_SFTP_ROOT`로 다른 폴더를 쓸 수 있습니다.
- `pnpm check:i18n`은 화면 문구마다 영어 번역이 있는지 확인합니다. 한국어 문구가 키이고, 번역은 [`src/locales/en.json`](src/locales/en.json)에 있습니다 (프런트엔드·백엔드 공용).

자세한 설계 노트는 [docs/design.ko.md](docs/design.ko.md)에 있습니다.

## 데이터 위치

Windows에서는 모두 `%APPDATA%\com.sshproject.app\`에 있습니다.

- `sessions.db`: 세션, 계정, 설정 (SQLite). 비밀번호·패스프레이즈는 저장을 고른 경우에만 마스터 비밀번호로 암호화해 저장합니다. 복호화 키는 잠금을 푼 동안 메모리에만 있습니다. 마스터 비밀번호를 잊으면 저장된 값을 초기화할 수는 있지만 되살릴 수는 없습니다.
- `known_hosts`: 앱에서 신뢰한 호스트 키. `~/.ssh/known_hosts`는 읽기만 하고 고치지 않습니다.
- `keys\`: 앱에서 만든 키와 `.ppk`에서 변환한 키. 가져온 OpenSSH·PEM 키는 원래 자리에 둡니다.

개발 데이터를 따로 두려면 `SSH_PROJECT_DATA_DIR`에 다른 폴더를 지정하세요. 설치된 앱과 개발 빌드를 동시에 띄울 때는 `WEBVIEW2_USER_DATA_FOLDER`도 다른 폴더로 지정해야 합니다.

## 라이선스

[MIT](LICENSE-MIT) 또는 [Apache-2.0](LICENSE-APACHE) 중 하나를 골라 쓸 수 있습니다.
따로 밝히지 않는 한, 기여한 코드도 같은 두 라이선스로 제공되며 다른 조건은 붙지 않습니다.

Dorshell이 쓰는 외부 라이브러리는 MIT, Apache-2.0, BSD, ISC, Zlib 같은 허용적 라이선스이고, 몇 개는 MPL-2.0이며 고치지 않고 그대로 씁니다.
