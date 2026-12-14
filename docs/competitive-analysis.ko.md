# 경쟁 도구 비교 분석

> 작성: 2026-11-26. 공개 자료(공식 문서, 릴리스 노트, 리뷰 사이트)를 기준으로 정리했다. 직접 설치해 확인한 내용이 아니므로 "확인 필요"로 표시한 부분은 실제로 써 보고 보완한다.
> WindTerm만 따로 본 이전 메모는 [windterm-reference.md](windterm-reference.md)에 있다.

## 1. Dorshell 기준표 (v0.5 기준)

비교할 때 쓰는 항목이다. 코드와 README를 맞춰 확인했다.

| 영역 | 있음 | 없음 (설계 문서에만 있거나 계획 없음) |
|---|---|---|
| 세션 | 그룹·검색, 빠른 접속, 복제, 공유 계정, `~/.ssh/config` 가져오기 (ProxyJump 체인·Include·와일드카드) | 즐겨찾기, 최근 접속, 태그, 그룹 설정 상속, ssh config 내보내기, 다른 클라이언트 세션 가져오기 |
| 인증 | 비밀번호, 공개키 (OpenSSH/PEM/.ppk), keyboard-interactive (OTP), 에이전트 (OpenSSH 파이프·Pageant·비밀번호 관리자), 인증서, 에이전트 포워딩 | GSSAPI/Kerberos, FIDO 보안키 (확인 필요), 내장 에이전트 |
| 연결 | ProxyJump 8단계, known_hosts (@revoked), keep-alive, 자동 재연결 (약 5분) | ProxyCommand, HTTP/SOCKS 프록시를 거친 접속, Telnet·Serial·로컬 셸, X11, tmux 연동 |
| 터미널 | 탭·분할, 끌어서 배치, 동시 입력, 떠 있는 창, 앱 밖으로 띄우기·항상 위, 로그 강조, 찾기, 안전한 붙여넣기 | 테마·색 구성표, WebGL 렌더링, 세션 로그 저장, 인코딩 설정, 자동 완성, 키 바인딩 변경 |
| 파일 | 같은 연결을 쓰는 SFTP 패널, 전송 큐 (동시 6개, 이어 받기, 충돌 처리), 권한 변경, 앱 안 편집기 (원자적 저장), cd 따라가기 (서버에 설치 없음) | 외부 편집기로 열고 저장하면 자동 업로드, sudo 저장, 폴더 동기화, SCP, 파일 미리보기, SFTP 드라이브 |
| 터널 | -L / -R / -D (SOCKS4/4a/5), 세션에 저장, 열린 창에서 관리 | HTTP CONNECT 프록시, 터널만 여는 연결 (셸 없이) |
| 키·보안 | 키 생성 (Ed25519·RSA·ECDSA), 가져오기·.ppk 변환, authorized_keys 배포·삭제, 마스터 비밀번호 금고 (Argon2id + AES-GCM), DPAPI 자동 잠금 해제, 비밀번호 다시 확인 후 보기 | OS 보안 저장소 (Credential Manager / Keychain), 기기 간 동기화 |
| 기타 | 자주 쓰는 명령어 (성공한 명령만, 비밀 정보 거름, 제외 규칙), 한국어·영어 | 설치 파일, 자동 업데이트, macOS·Linux 확인, 스니펫·여러 서버 실행, 스크립트·매크로, AI |

## 2. 비교 대상

| 도구 | 성격 | 기술 | 플랫폼 | 가격·라이선스 |
|---|---|---|---|---|
| **Termius** | 동기화 중심의 현대적 SSH 클라이언트 | Electron (데스크톱) | Win·Mac·Linux·iOS·Android | 무료 Starter, Pro $10/월, Team $20/인/월 (연간) |
| **WindTerm** | 빠른 올인원 클라이언트, Dorshell의 원래 레퍼런스 | C/C++·Qt | Win·Mac·Linux | 무료 (소스 일부 공개) |
| **MobaXterm** | Windows 원격 작업 도구 모음 | 네이티브 | Windows | 무료 Home, 유료 Professional |
| **Xshell + Xftp 8** | 동아시아권에서 많이 쓰는 상용 클라이언트 | 네이티브 | Windows | 가정·학교만 무료, 상업용 $139/인 (Xshell+Xftp) |
| **SecureCRT** | 네트워크·인프라 관리자용 상용 도구 | 네이티브 | Win·Mac·Linux | 약 $126~144/인 (판매처 가격), 30일 체험 |
| **Tabby** | 오픈소스 크로스플랫폼 터미널 + SSH | Electron, xterm.js | Win·Mac·Linux, 웹 | MIT |
| 참고: Electerm, Wave Terminal, Bitvise, Warp, WezTerm | 특정 기능만 참고 | | | |

## 3. 도구별 요약

### Termius
- **강점:** 모든 기기 간 암호화 동기화 (모바일 포함), 스니펫 (저장된 명령·스크립트를 사이드 패널, 자동 완성, **여러 호스트에 동시 실행**으로 씀), 셸 기록·경로·스니펫 기반 자동 완성, AI 명령 생성, 팀 금고와 공유.
- **약점:** 동기화·세션 로그·스니펫 자동화 같은 핵심 기능이 유료다. 리뷰에서 가장 많이 나오는 불만이다. 계정 기반이라 오프라인·사내망 환경에 부담이 있다.
- **참고할 점:** 스니펫과 여러 호스트 실행, 자동 완성 UX, 처음 쓰는 사용자 흐름.

### WindTerm
- **강점:** 대용량 출력에서 빠른 렌더링과 적은 메모리, 2.7 프리릴리스에서 GPU 렌더링과 **tmux 연동** (tmux 세션·창·분할을 네이티브 UI로 보여 줌), 텍스트 마크를 저장하고 복원, 출력 접기·아웃라인, 여러 프로토콜.
- **약점:** 릴리스 간격이 길다 (확인한 최신은 2.7 프리릴리스 2, 2025-01). 이슈 대응이 느리다는 평이 있다 (확인 필요).
- **참고할 점:** 렌더링 성능을 기준으로 측정, tmux 연동, 그룹 설정 상속, 출력 접기.

### MobaXterm
- **강점:** X11 서버 내장, SSH·RDP·VNC·Telnet·Serial 등 프로토콜이 다양하다. MultiExec (모든 터미널을 한 화면에 띄우고 동시에 입력), 접속하면 SFTP 패널이 자동으로 열린다, 포터블 실행 파일.
- **약점:** Windows만 된다. 회사에서 쓰려면 Professional이 필요하다. UI가 오래됐다.
- **참고할 점:** MultiExec 화면 배치 (Dorshell 동시 입력과 비교), 접속하면 파일 패널이 함께 열리는 흐름.

### Xshell + Xftp 8
- **강점:** 성숙한 세션 관리, 인증 프로필, 탭 그룹, 빠른 명령 모음. Xftp 명령줄 전송 도구 (`xftpcl.exe`), 이전 버전 설정 자동 가져오기.
- **약점:** 무료 사용은 가정·학교로 제한된다. Windows 8.1 이상만 지원한다. 파일 전송이 별도 프로그램이다.
- **참고할 점:** 인증 프로필 (Dorshell 계정 기능과 비슷), 이전 설정을 자동으로 가져오는 흐름.

### SecureCRT
- **강점:** 버튼 바와 Command Manager (명령을 폴더로 정리, 보내기 전에 고칠 수 있음), Python 스크립트, 탭 그룹·바둑판 배치·세션 복제, 9.6에서 세션 내보내기·팀 공유 강화.
- **약점:** 비싸다. UI가 무겁고 오래됐다.
- **참고할 점:** 명령 모음 (보내기 전에 고치기), 세션 내보내기·공유.

### Tabby
- **강점:** 오픈소스, 크로스플랫폼, 플러그인과 테마가 많다. Serial·Telnet, 웹 버전 (자체 호스팅), xterm.js WebGL 렌더링.
- **약점:** Electron이라 무겁다. SFTP는 기본 기능이 약하거나 플러그인에 의존한다 (자료마다 다름, 확인 필요). Electron 업데이트 때 회귀가 생긴 기록이 있다.
- **참고할 점:** 테마·색 구성표 설정 UX, 플러그인 구조는 장기 과제로만 참고.

### 기능별로 참고할 도구
| 도구 | 참고할 기능 |
|---|---|
| Electerm | `ssh://user@host` 딥링크, 창을 띄우고 숨기는 전역 단축키, RDP·VNC까지 하나로 |
| Wave Terminal | 원격 파일 미리보기 (이미지·마크다운·PDF·CSV), 앱 안 편집기, 끊겨도 이어지는 세션, AI 블록 |
| Bitvise | SFTP 드라이브 (원격 폴더를 Windows 드라이브처럼), -D 터널에 HTTP CONNECT 지원, 명령줄 터널 도구 |
| Warp | 명령과 출력을 묶은 블록, 원격에 아무것도 설치하지 않는 방식(legacy)의 셸 연동 |
| WezTerm | `~/.ssh/config`에서 자동으로 채우는 SSH 도메인, 원격 멀티플렉서로 지속되는 세션 |

## 4. 기능 비교표

✅ 있음 · △ 부분 또는 유료 · ❌ 없음 · ? 확인 필요

| 기능 | Dorshell | Termius | WindTerm | MobaXterm | Xshell | SecureCRT | Tabby |
|---|---|---|---|---|---|---|---|
| 무료로 상업 사용 | ✅ | △ | ✅ | △ | ❌ | ❌ | ✅ |
| 오픈소스 | ✅ | ❌ | △ | ❌ | ❌ | ❌ | ✅ |
| Windows 외 플랫폼 | ❌ (미확인) | ✅ | ✅ | ❌ | ❌ | ✅ | ✅ |
| 설치 파일·자동 업데이트 | ❌ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| 세션 그룹·검색 | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| ssh config 가져오기 | ✅ | ✅ | ? | ? | ? | ? | ✅ |
| 다른 클라이언트 세션 가져오기 | ❌ | ✅ | ? | ✅ | ✅ | ✅ | ? |
| 기기 간 동기화 | ❌ | △ (유료) | ❌ | ❌ | ❌ | ❌ | △ (설정 동기화) |
| 에이전트 (비밀번호 관리자 연동) | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| 다단계 점프 서버 | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| 자동 재연결 | ✅ | ✅ | ? | ✅ | ✅ | ✅ | ? |
| 탭·분할 | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| 동시 입력 | ✅ | △ (스니펫) | ✅ | ✅ | ✅ | ✅ | ? |
| 앱 밖으로 띄우기·항상 위 | ✅ | ? | ? | ✅ | ? | ? | ❌ |
| 테마·색 구성표 | ❌ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| 세션 로그 저장 | ❌ | △ (유료) | ✅ | ✅ | ✅ | ✅ | ? |
| 스니펫·명령 모음 | △ (자주 쓰는 명령어) | ✅ | ? | ✅ (매크로) | ✅ | ✅ | △ (플러그인) |
| 자동 완성 | ❌ | ✅ | ✅ | ❌ | ? | ❌ | ❌ |
| 같은 연결로 SFTP | ✅ | ✅ | ✅ | ✅ | △ (Xftp 따로) | △ (SecureFX 따로) | △ |
| cd 따라가기 | ✅ | ? | ✅ | ✅ | ? | ? | ? |
| 원격 파일 바로 편집 | ✅ | ✅ | ? | ✅ | ✅ (Xftp) | ? | ❌ |
| 포트 포워딩 -L/-R/-D | ✅ | ✅ | ✅ | ✅ (Home은 개수 제한 있을 수 있음) | ✅ | ✅ | ✅ |
| 키 생성·배포 | ✅ | ✅ | ? | ✅ | ✅ | ✅ | ❌ |
| Telnet·Serial | ❌ | △ | ✅ | ✅ | ✅ | ✅ | ✅ |
| X11 포워딩 | ❌ | ❌ | ✅ | ✅ (서버 내장) | ✅ (Xmanager) | ✅ | ❌ |
| 스크립트·매크로 | ❌ | ❌ | ? | ✅ | ✅ | ✅ (Python) | △ |
| AI | ❌ | ✅ | ❌ | ❌ | ? | ❌ | ❌ |

## 5. Dorshell의 강점

1. **무료·오픈소스 (MIT/Apache)이고 회사에서도 쓸 수 있다.** MobaXterm Home, Xshell 무료판, SecureCRT, Termius Pro와 비교할 때 가장 분명한 차이다.
2. **SFTP를 같은 연결로 쓰고, 서버에 아무것도 설치하지 않고 cd를 따라간다.** Warp·Wave는 원격에 구성 요소를 두고, Tabby는 로컬 sftp 프로그램이나 플러그인에 기대는 경우가 있다.
3. **원격 파일을 안전하게 편집한다.** 임시 파일에 쓴 뒤 바꿔치기해서 연결이 끊겨도 원본이 잘리지 않는다. 클립보드 내용으로 새 파일을 만드는 흐름은 다른 도구에서 보기 힘들다.
4. **에이전트 연동 범위가 넓다.** Windows에서 OpenSSH 파이프와 Pageant를 모두 지원하고, 키 지문으로 고를 수 있고, 포워딩을 요청한 채널에만 연다.
5. **`~/.ssh/config` 가져오기가 깊다.** ProxyJump 체인을 세션 체인으로 만들고, Include·와일드카드 기본값·IdentityAgent까지 읽는다.
6. **보안을 세밀하게 다룬다.** 여러 줄 붙여넣기를 먼저 묻고, 비밀 정보로 보이는 명령은 기록하지 않고, 저장된 비밀번호는 다시 확인한 뒤 30초만 보여 준다.
7. **창을 자유롭게 배치한다.** 떠 있는 창, 앱 밖 창, 탭째 띄우기, 하나로 모으기, 항상 위는 여러 서버 로그를 지켜볼 때 좋다.
8. **Tauri라서 가볍다 (측정 필요).** Electron 기반인 Termius·Tabby·Electerm·Wave보다 메모리와 시작 시간이 적을 것으로 예상하지만 아직 숫자가 없다.
9. **한국어 UI가 처음부터 들어 있다.**

## 6. 약점과 빈자리

| 빈자리 | 영향 | 비고 |
|---|---|---|
| 설치 파일·자동 업데이트 | 매우 큼. 이게 없으면 사용자가 써 볼 수 없다 | 이미 예정 |
| macOS·Linux 확인 | 큼. Termius·Tabby·WindTerm은 크로스플랫폼 | Tauri라 비용이 상대적으로 적다 |
| 다른 클라이언트 세션 가져오기 | 큼. 옮겨 오는 비용이 높으면 써 보지 않는다 | PuTTY(레지스트리), MobaXterm, Xshell, WindTerm, Termius |
| 테마·색 구성표 | 중간. 첫인상과 개인 설정 | 대부분 기본으로 제공 |
| 세션 로그 저장 | 중간. 운영 업무에서 자주 찾는다 | Termius에서는 유료 기능 |
| 스니펫·여러 서버 실행 | 중간. 반복 작업 자동화 | 자주 쓰는 명령어를 넓히면 된다 |
| 렌더링 성능 (WebGL) | 중간. 대용량 로그를 볼 때 | 설계 문서의 webgl 애드온은 아직 쓰지 않음 |
| Telnet·Serial·X11 | 사용자층에 따라 다름 | 네트워크 장비 관리자에게는 Serial이 중요 |

## 7. 벤치마킹 후보와 우선순위

점수: 효과 (1~3) × 쉬움 (1~3). 쉬움은 3이 가장 쉽다.

| # | 후보 | 참고 도구 | 효과 | 쉬움 | 점수 | 등급 |
|---|---|---|---|---|---|---|
| 1 | 설치 파일·자동 업데이트 (Tauri updater) | 전체 | 3 | 2 | 6 | 상 |
| 2 | 다른 클라이언트 세션 가져오기 (PuTTY·MobaXterm·Xshell 먼저) | Termius, MobaXterm, Xshell | 3 | 2 | 6 | 상 |
| 3 | 테마·색 구성표 (기본 몇 개 + 직접 만들기) + WebGL 렌더링 | Tabby, WindTerm | 2 | 3 | 6 | 상 |
| 4 | 즐겨찾기·최근 접속 | 대부분 | 2 | 3 | 6 | 상 |
| 5 | 세션 로그 저장 (창마다 켜기, 시각 표시, 파일 이름 규칙) | SecureCRT, Xshell, MobaXterm | 2 | 3 | 6 | 상 |
| 6 | 스니펫: 자주 쓰는 명령어를 넓혀 이름·변수·여러 창에 보내기, 보내기 전에 고치기 | Termius, SecureCRT | 3 | 2 | 6 | 상 |
| 7 | 그룹 설정 상속 (점프 서버, 계정, 터널) | WindTerm | 2 | 2 | 4 | 중 |
| 8 | 외부 편집기로 열고 저장하면 자동 업로드 | MobaXterm, WinSCP | 2 | 2 | 4 | 중 |
| 9 | 렌더링 성능 측정 (대용량 출력, 메모리, 시작 시간) | WindTerm | 2 | 2 | 4 | 중 |
| 10 | `ssh://` 딥링크, 창을 부르는 전역 단축키 | Electerm | 1 | 3 | 3 | 중 |
| 11 | macOS·Linux 빌드 확인 | Termius, Tabby | 3 | 1 | 3 | 중 |
| 12 | 세션 내보내기·가져오기 (파일, 비밀 정보 제외 또는 암호화) | SecureCRT 9.6 | 2 | 2 | 4 | 중 |
| 13 | 원격 파일 미리보기 (이미지·마크다운) | Wave | 1 | 2 | 2 | 하 |
| 14 | tmux 연동 | WindTerm 2.7 | 2 | 1 | 2 | 하 |
| 15 | Serial·Telnet | MobaXterm, Tabby, Xshell | 2 | 1 | 2 | 하 |
| 16 | -D 터널에 HTTP CONNECT | Bitvise | 1 | 2 | 2 | 하 |
| 17 | 셸 기록 기반 자동 완성 | Termius, WindTerm | 2 | 1 | 2 | 하 |
| 18 | 기기 간 동기화 (사용자가 고른 저장소, 종단 간 암호화) | Termius (유료) | 2 | 1 | 2 | 하 |
| 19 | X11, RDP·VNC, AI, 스크립트, SFTP 드라이브 | MobaXterm, Termius, SecureCRT, Bitvise | - | - | - | 보류 |

### 다음 버전 제안
- **v0.6 (배포 준비):** 1 설치 파일·업데이트, 3 테마·WebGL, 4 즐겨찾기·최근 접속, 5 세션 로그
- **v0.7 (옮겨 오기와 반복 작업):** 2 다른 클라이언트 가져오기, 6 스니펫, 7 그룹 설정 상속, 12 세션 내보내기
- **v0.8 (확장):** 11 macOS·Linux, 8 외부 편집기 자동 업로드, 9 성능 측정과 개선

## 8. 다음 할 일

작업 단위로 나눈 내용은 [roadmap-next.ko.md](roadmap-next.ko.md)에 있다.

- [ ] WindTerm, Termius, MobaXterm, Tabby를 설치해 표의 "?" 항목 확인
- [ ] 성능 측정 방법 정하기. 대량 출력의 전체 시간은 xterm 파싱이 좌우해서 렌더러 차이가 거의 드러나지 않는다 (W3에서 확인). 그래서 아래를 잰다.
  - **CPU 사용량:** 대량 출력(`seq 1 2000000`, 큰 로그 `cat`) 동안, 그리고 `top`·`htop`처럼 화면 전체를 계속 고치는 프로그램을 띄워 둔 동안의 평균 CPU
  - **부드러움:** 큰 창·전체 화면에서 vim 스크롤, htop 갱신의 프레임 끊김 (개발자 도구 Performance)
  - **메모리:** 유휴 상태, 창 10개, 스크롤백을 가득 채운 상태
  - **첫 화면까지 시간:** 앱을 켜서 세션 목록이 나올 때까지, 접속해서 프롬프트가 나올 때까지
  - 대량 출력 전체 시간은 참고용으로만 잰다 (다른 도구와 비교할 때는 의미가 있다)
- [ ] PuTTY·MobaXterm·Xshell 세션 저장 형식 조사 (2번 작업용)
- [ ] 사용자 불만 조사: Reddit r/sysadmin, GitHub 이슈의 인기 요청 (이번 검색에서는 쓸 만한 결과가 없었음)
- [ ] 우선순위 확정 뒤 개발 세션에 넘길 작업 단위로 나누기

## 출처

- Termius: [가격](https://termius.com/pricing), [스니펫 문서](https://docs.termius.com/terminal/snippets), [자동 완성·셸 연동](https://docs.termius.com/terminal/autocomplete-and-shell-integration), [리뷰](https://makerstack.co/reviews/termius-review/)
- WindTerm: [GitHub](https://github.com/kingToolbox/WindTerm), [2.7 프리릴리스 2](https://newreleases.io/project/github/kingToolbox/WindTerm/release/2.7-prerelease-2), [변경 기록](https://www.softpedia.com/progChangelog/WindTerm-Changelog-266291.html)
- MobaXterm: [공식 문서](https://mobaxterm-en.mobatek.net/documentation.html), [BU 보안 안내](https://www.bu.edu/tech/services/security/server/vulnerability-management/xprobe/securing-mobaxterm/)
- Xshell·Xftp: [무료 라이선스 정책](https://netsarang.atlassian.net/wiki/x/AQB9Cg), [버전 7 무료 라이선스 종료](https://netsarang.com/?p=12982), [8 베타 새 기능](https://netsarang.atlassian.net/wiki/x/AYBOhQ)
- SecureCRT: [기능](https://www.vandyke.com/products/securecrt/features.html), [9.6 발표](https://prnewswire.com/news-releases/securecrt-9-6-official-and-securefx-9-6-official-from-vandyke-software-help-system-administrators-easily-export-and-share-sessions-with-teams-302310577.html), [CDW 가격](https://www.cdw.com/product/securecrt-license-1-user/756853)
- Tabby: [GitHub](https://github.com/Eugeny/tabby), [DeepWiki 기능 개요](https://deepwiki.com/Eugeny/tabby/1.1-features-and-capabilities)
- Electerm: [GitHub](https://github.com/electerm/electerm)
- Wave Terminal: [README](https://raw.githubusercontent.com/wavetermdev/waveterm/main/README.md), [홈페이지](https://www.waveterm.dev/)
- Bitvise: [SSH Client](https://bitvise.com/tunnelier)
- Warp: [SSH Warpify](https://docs.warp.dev/terminal/warpify/ssh/)
- WezTerm: [멀티플렉싱](https://wezterm.org/multiplexing.html)
