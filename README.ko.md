# ![Dorshell](docs/readme-header.svg)

**SFTP를 내장한 Windows용 SSH 클라이언트입니다.** Bash나 Zsh에서 `cd`로 폴더를 옮기면 파일 목록도 따라 바뀝니다. 같은 연결로 파일을 전송하니 다시 로그인할 필요가 없습니다.

[x64 다운로드](https://github.com/1bit-JS/Dorshell/releases/latest) · [주요 기능](#주요-기능) · [English](README.md)

Dorshell은 초기 개발 단계입니다. Windows를 우선 지원하며 macOS와 Linux에서는 아직 테스트하지 않았습니다.

## 설치

릴리스에서 `Dorshell_x.y.z_x64-setup.exe`를 선택하세요. 현재 Windows 계정에만 설치되며 관리자 권한은 필요하지 않습니다.

> **설치 전 확인**  
> 설치 파일에 아직 코드 서명이 없어 Windows SmartScreen이 경고를 표시할 수 있습니다. 실행 전에 배포 출처와 릴리스에 표시된 SHA-256 값을 확인하세요. 앱 업데이트 파일은 별도로 서명합니다.

Dorshell은 시작할 때 하루 한 번 새 버전을 확인합니다. **도움말**에서 직접 확인하거나 자동 확인을 끌 수 있습니다. 앱은 프로젝트 키로 서명된 업데이트만 설치합니다.

## 주요 기능

- **기존 세션 가져오기** — OpenSSH 설정이나 PuTTY·KiTTY에 저장한 세션을 가져옵니다.
- **여러 서버에서 작업하기** — 터미널을 나눠 같은 명령을 여러 창에 보내거나 탭을 다른 모니터로 옮길 수 있습니다.
- **작업 폴더에서 파일 다루기** — 터미널 아래에서 서버 파일을 찾아 편집하고 전송합니다. Bash와 Zsh에서는 서버에 별도 프로그램을 설치하지 않아도 파일 목록이 `cd`를 따라갑니다.

<details>
<summary><strong>세션과 인증</strong></summary>

- 세션을 그룹으로 묶고 검색하거나 즐겨찾기와 최근 접속 기록에서 다시 엽니다. 빠른 접속은 최근 입력도 기억합니다.
- 비밀번호, 공개키(OpenSSH, PEM, PuTTY `.ppk`), 일회용 인증 코드 등을 묻는 대화형 인증을 지원합니다.
- Bitwarden, 1Password, KeePassXC, Windows OpenSSH Agent, Pageant에 보관한 키로 접속할 수 있습니다. 에이전트 포워딩(`ssh -A`)도 지원합니다.
- ProxyJump로 점프 서버를 최대 8단계까지 연결할 수 있습니다.
- `known_hosts`와 호스트 키를 대조합니다. 키가 바뀌면 경고하고 `@revoked`로 표시된 키는 거부합니다.
- 사용자 이름과 비밀번호 또는 키를 계정으로 저장해 여러 세션에서 공유할 수 있습니다.
- `~/.ssh/config`에서 `HostName`, `Port`, `User`, `IdentityFile`, `IdentityAgent`, `ForwardAgent`, `ProxyJump`, 포트 포워딩, `Include`와 와일드카드 기본값을 가져옵니다.
- PuTTY와 KiTTY에서 호스트, 포트, 사용자 이름, `.ppk` 키, 포트 포워딩, 에이전트 포워딩을 가져옵니다. SSH 프록시는 점프 서버로 가져옵니다.

</details>

<details>
<summary><strong>터미널, 로그, 재접속</strong></summary>

- 탭과 분할 창을 드래그해 재배치하고 여러 창에 동시에 입력할 수 있습니다.
- 창 하나나 탭 전체를 별도 창으로 분리해 다른 창 위에 고정할 수 있습니다.
- 로그 수준, 시각, HTTP 오류, IP 주소에 화면에서만 색을 입혀 원본 출력은 그대로 보존합니다.
- 테마 5종과 글꼴, 글자 크기, 검색, 스크롤백 설정을 제공합니다. 로그 강조 색도 테마를 따릅니다.
- WebGL로 큰 화면을 그립니다. WebGL을 쓸 수 없으면 기본 렌더러로 전환합니다. **보기**에서 직접 끌 수도 있습니다.
- 우클릭 메뉴에서 로그 기록을 시작하거나 세션마다 자동으로 기록합니다. 일반 텍스트와 원본 형식, 줄별 시각, 오래된 로그 정리를 선택할 수 있습니다. 다시 접속해도 같은 파일에 이어 씁니다. 기본 폴더는 `문서\Dorshell\logs`입니다.
- 네트워크가 끊기거나 서버가 응답하지 않으면 약 5분간 재접속을 시도합니다. `exit`로 끝낸 세션은 다시 열지 않습니다.
- Windows Terminal과 같은 방식으로 복사하고 붙여 넣습니다. 여러 줄이 즉시 실행될 때는 먼저 확인합니다.

</details>

<details>
<summary><strong>파일 전송과 편집</strong></summary>

- SFTP 브라우저는 터미널의 SSH 연결을 공유합니다.
- PC와 서버 사이에 파일을 끌어다 놓을 수 있습니다. 전송 대기열, 이름 충돌 처리, 이어받기와 재시도를 지원합니다.
- 서버의 텍스트 파일을 앱에서 편집합니다. 새 파일을 다 쓴 뒤 원본을 교체하므로 저장 중 연결이 끊겨도 원본이 유지됩니다.
- Bash와 Zsh에서는 터미널에서 `cd`로 이동한 폴더가 파일 브라우저에도 열립니다.

</details>

<details>
<summary><strong>포트 포워딩</strong></summary>

- 현재 창의 연결에서 로컬(`-L`), 원격(`-R`), 동적 SOCKS4/5(`-D`) 포워딩을 지원합니다.
- 터널을 세션에 저장해 접속할 때 자동으로 열 수 있습니다. 창의 우클릭 메뉴에서 추가하거나 다시 시도하거나 닫을 수 있습니다.

</details>

<details>
<summary><strong>키와 저장된 인증 정보</strong></summary>

- Ed25519, RSA(3072 또는 4096), ECDSA P-256 키를 생성하고 기존 키를 가져오거나 `.ppk` 키를 변환합니다.
- 서버의 `authorized_keys`에 공개키를 추가하거나 제거합니다. Bitwarden 같은 SSH 에이전트에 보관한 키도 지원합니다.
- 저장한 비밀번호와 패스프레이즈는 마스터 비밀번호로 암호화합니다(Argon2id, AES-256-GCM). Windows DPAPI로 자동 잠금 해제를 설정할 수 있습니다.

</details>

<details>
<summary><strong>명령 기록과 언어</strong></summary>

- 실행에 성공한 명령 중 자주 쓰는 항목을 모아 보여 줍니다. `.gitignore` 형식의 제외 규칙을 적용하며 비밀번호가 포함된 것으로 보이는 명령은 건너뜁니다.
- 접속을 유지한 채 한국어와 영어로 전환할 수 있습니다.

</details>

## 데이터 위치

Windows에서는 `%APPDATA%\com.sshproject.app\`에 데이터를 저장합니다.

- `sessions.db`에 세션, 계정, 설정을 저장합니다(SQLite). 비밀번호와 패스프레이즈는 저장을 선택했을 때만 마스터 비밀번호로 암호화해 보관합니다. 복호화 키는 잠금을 푼 동안만 메모리에 둡니다. 마스터 비밀번호를 잊으면 저장값을 초기화할 수 있지만 복구할 수는 없습니다.
- `known_hosts`에 앱에서 신뢰한 호스트 키를 보관합니다. 기존 `~/.ssh/known_hosts` 파일은 읽기만 합니다.
- `keys\`에 앱에서 생성한 키와 `.ppk`에서 변환한 키를 보관합니다. 가져온 OpenSSH·PEM 키는 원래 위치에 둡니다.

개발 데이터를 분리하려면 `SSH_PROJECT_DATA_DIR`에 다른 폴더를 지정하세요. 설치본과 개발 빌드를 함께 실행할 때는 `WEBVIEW2_USER_DATA_FOLDER`도 별도 폴더로 지정하세요.

## 소스에서 빌드

Dorshell은 Tauri 2와 Rust를 사용하며 화면은 React와 xterm.js로 구현했습니다.

<details>
<summary><strong>Windows 빌드 환경과 배포 방법</strong></summary>

- [Rust](https://rustup.rs/)와 `stable-x86_64-pc-windows-msvc`
- Visual Studio Build Tools의 C++ 데스크톱 개발 워크로드
- WebView2 런타임(대부분의 Windows 10·11 환경에 기본 설치)
- Node.js 20 이상과 [pnpm](https://pnpm.io/)

```sh
pnpm install
pnpm tauri dev      # 개발 모드로 실행
pnpm tauri build --config '{"bundle":{"createUpdaterArtifacts":false}}'   # 설치 파일 만들기
```

기본 `pnpm tauri build` 명령은 업데이트 파일도 서명하므로 `TAURI_SIGNING_PRIVATE_KEY`에 서명 키가 필요합니다. 배포할 때는 `CHANGELOG.md`와 `package.json`·`src-tauri/Cargo.toml`의 버전을 갱신한 뒤 `vX.Y.Z` 태그를 올립니다. GitHub Actions가 만든 릴리스 초안을 게시하면 사용자에게 업데이트가 전달됩니다.

</details>

## 개발

- `cd src-tauri && cargo test`로 백엔드 테스트를 실행합니다. 테스트 프로세스 안에 SSH 서버가 실행됩니다.
- `cd src-tauri && cargo test dev_server -- --ignored --nocapture`로 로컬 SSH/SFTP 서버를 실행합니다. 주소는 `127.0.0.1:2222`, 사용자는 `tester`, 비밀번호는 `pw`입니다. `src-tauri/tests/fixtures`의 키도 쓸 수 있습니다. `%TEMP%\ssh-project-dev-sftp`를 서버의 `/`로 사용합니다. `DEV_SFTP_ROOT`로 위치를 바꿀 수 있습니다.
- `pnpm check:i18n`으로 한국어 UI 문구에 대응하는 영어 번역이 있는지 확인합니다. 프런트엔드와 백엔드가 [src/locales/en.json](src/locales/en.json)을 공유합니다.

[설계 노트](docs/design.ko.md)에서 구현 배경을 확인할 수 있습니다.

## 라이선스

[MIT](LICENSE-MIT) 또는 [Apache-2.0](LICENSE-APACHE) 중 하나를 골라 쓸 수 있습니다.
따로 밝히지 않는 한, 기여한 코드도 같은 두 라이선스로 제공되며 다른 조건은 붙지 않습니다.

Dorshell이 쓰는 외부 라이브러리는 MIT, Apache-2.0, BSD, ISC, Zlib 같은 허용적 라이선스이고, 몇 개는 MPL-2.0이며 고치지 않고 그대로 씁니다.
