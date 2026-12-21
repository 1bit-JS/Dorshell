import { getVersion } from "@tauri-apps/api/app";
import { type ReactNode, useEffect, useState } from "react";

import { saveUpdateSettings, updateSettings } from "../../lib/updater";

import { tr, trRich } from "../../lib/i18n";
import { Modal } from "./Modal";

interface Topic {
  id: string;
  title: string;
  body: () => ReactNode;
}

/** 줄 목록. 각 줄은 `trRich`로 만든다 (<b>강조</b>, <c>코드</c>). */
const List = ({ items }: { items: ReactNode[] }) => (
  <ul>
    {items.map((item, i) => (
      <li key={i}>{item}</li>
    ))}
  </ul>
);

const topics = (): Topic[] => [
  {
    id: "start",
    title: tr("시작하기"),
    body: () => (
      <>
        <p>
          {tr("Dorshell은 SSH 접속, 파일 전송, 포트 포워딩, 키 관리를 한 창에서 하는 데스크톱 SSH 클라이언트입니다.")}
        </p>
        <h3>{tr("처음 접속하기")}</h3>
        <List
          items={[
            trRich("한 번만 접속할 서버는 왼쪽 위 <b>빠른 접속</b>에 호스트·사용자·비밀번호를 넣습니다."),
            trRich("세션의 별(또는 우클릭 → <b>즐겨찾기에 추가</b>)을 누르면 목록 맨 위 <b>즐겨찾기</b>에 모입니다. 최근에 접속한 세션 5개는 <b>최근 접속</b>에 나옵니다."),
            trRich("자주 쓰는 서버는 <b>+ 새 세션</b>으로 저장해 두고, 목록에서 더블클릭해 접속합니다."),
            tr("처음 접속하는 서버는 호스트 키 지문을 보여 줍니다. 서버가 맞으면 신뢰하고 접속하세요. 다음부터는 묻지 않고, 키가 바뀌면 접속을 멈추고 알립니다."),
            tr("서버가 인증 코드(OTP) 같은 추가 입력을 요구하면 창을 띄워 묻습니다. 비밀번호를 묻는 질문에는 세션에 넣은 비밀번호로 답합니다."),
          ]}
        />
        <h3>{tr("비밀번호 저장")}</h3>
        <List
          items={[
            trRich("비밀번호·패스프레이즈를 저장하면 <b>마스터 비밀번호</b>로 암호화해 둡니다. 처음 저장할 때 마스터 비밀번호를 정합니다."),
            tr("\"이 PC에서는 앱을 켤 때 자동으로 잠금 해제\"를 켜면 Windows 계정으로 보호해서 매번 묻지 않습니다."),
            tr("마스터 비밀번호를 잊으면 저장된 비밀번호만 지우고 다시 설정할 수 있습니다. 세션 목록은 남습니다."),
          ]}
        />
      </>
    ),
  },
  {
    id: "sessions",
    title: tr("세션과 계정"),
    body: () => (
      <>
        <List
          items={[
            trRich("세션은 <b>폴더</b>로 묶을 수 있습니다. 툴바의 \"새 폴더\"로 빈 폴더를 만들고, 세션을 폴더로 끌어 놓거나 우클릭 메뉴의 \"폴더로 옮기기\"로 옮깁니다. Ctrl+클릭으로 여러 세션을 골라 함께 옮기고, 폴더를 우클릭하면 이름 바꾸기(F2)·삭제가 있습니다. 목록 위 검색 칸으로 이름·호스트·폴더를 찾습니다."),
            trRich("<b>점프 서버</b>: 바로 들어갈 수 없는 서버는 세션 편집에서 거쳐 갈 세션(배스천)을 고릅니다 (<c>ssh -J</c>와 같습니다)."),
            tr("점프 서버를 여러 번 거쳐야 하면 점프 서버로 쓰는 세션에도 점프 서버를 지정합니다. 내 PC에 가까운 서버부터 차례로 접속하며, 세션 편집에 접속 경로가 나옵니다."),
            trRich("<b>가져오기</b>: 세션 목록의 <b>세션 가져오기</b> → <b>SSH 설정 파일</b>로 <c>~/.ssh/config</c>의 호스트를 골라 세션으로 만듭니다. ProxyJump와 포트 포워딩도 함께 옮깁니다."),
            trRich("<b>세션 가져오기</b> → <b>PuTTY·KiTTY 저장 세션</b>은 PuTTY에 저장해 둔 SSH 세션을 옮깁니다. 키 파일(<c>.ppk</c>), 포트 포워딩, 에이전트 포워딩, SSH 프록시(점프 서버)를 함께 가져오고, 비밀번호는 처음 접속할 때 입력합니다."),
            trRich("<b>SSH 에이전트</b>: Bitwarden·1Password·KeePassXC 같은 앱에 둔 키로 접속하려면 세션 편집의 인증 방식에서 <b>SSH 에이전트</b>를 고릅니다. 키를 쓸 때 그 앱이 허용을 물을 수 있습니다."),
            trRich("<b>에이전트 포워딩</b>: 서버에서 다른 서버나 GitHub로 접속할 때 내 PC의 키를 씁니다. 그 서버의 관리자도 쓸 수 있으니 믿는 서버에서만 켭니다."),
            trRich("<b>계정 관리</b>: 사용자 이름과 비밀번호(또는 키)를 이름 붙여 저장해 두고 여러 세션이 함께 씁니다. 비밀번호를 바꾸면 한 곳만 고치면 됩니다."),
            trRich("열린 창의 접속 정보를 고치려면 탭 우클릭 → <b>연결 정보 수정</b>, 끊긴 창은 <b>다시 연결</b>을 누릅니다."),
            trRich("<b>호스트 키 관리</b>에서 신뢰한 서버 기록을 보고 지울 수 있습니다. 서버를 다시 설치해 키가 바뀌었을 때 씁니다."),
          ]}
        />
      </>
    ),
  },
  {
    id: "terminal",
    title: tr("터미널"),
    body: () => (
      <>
        <List
          items={[
            trRich("<b>분할</b>: 탭 우클릭 → 오른쪽·아래로 분할 (<c>Alt+Shift+=</c>, <c>Alt+Shift+-</c>). 같은 서버로 창을 하나 더 엽니다."),
            tr("창 머리줄이나 탭을 끌어 다른 창 옆에 놓으면 배치가 바뀌고, 탭 줄에 놓으면 새 탭이 됩니다."),
            trRich("<b>동기 입력</b> (<c>Alt+Shift+I</c>): 한 창에 친 내용을 같은 탭의 모든 창에 보냅니다. 여러 서버에 같은 명령을 넣을 때 씁니다."),
            trRich("<b>띄우기</b>: 우클릭 → 떠 있는 창, 또는 앱 밖으로 띄우기. 다른 모니터에 로그 창을 두고 볼 때 좋습니다. 연결은 끊기지 않습니다."),
            trRich("<b>복사·붙여넣기</b>: 글자를 고르고 <c>Ctrl+C</c>(고른 게 없으면 평소처럼 중단), 붙여넣기는 <c>Ctrl+V</c>. 바로 실행될 수 있는 여러 줄은 먼저 물어봅니다."),
            trRich("탭 줄의 <b>Aa</b> 메뉴: 글꼴 크기, 로그 강조(ERROR·WARN, 시각, IP 등에 색), 스크롤백, 자동 재접속, 찾기(<c>Ctrl+Shift+F</c>)."),
            trRich("<b>자동 재접속</b>: 네트워크가 끊겨 연결이 사라지면 약 5분 동안 다시 연결해 봅니다. 잠금 해제나 인증 코드가 필요하면 멈추고, 그 창의 <b>다시 연결</b>을 누르면 물어봅니다."),
          ]}
        />
      </>
    ),
  },
  {
    id: "files",
    title: tr("파일 전송"),
    body: () => (
      <>
        <List
          items={[
            trRich("탭 줄의 파일 버튼(<c>Alt+Shift+F</c>)으로 터미널 아래에 파일 패널을 엽니다. 왼쪽은 내 PC, 가운데는 서버, 오른쪽은 전송 목록입니다."),
            tr("터미널의 연결을 같이 쓰므로 다시 로그인하지 않습니다. 터미널에서 cd 하면 서버 목록이 따라갑니다 (bash·zsh)."),
            tr("반대쪽 목록으로 끌어다 놓거나 더블클릭하면 전송합니다. 탐색기에서 서버 목록으로 끌어 놓아도 올라갑니다."),
            tr("같은 이름이 있으면 덮어쓰기·이어 받기·이름 바꾸기·건너뛰기 중 고릅니다. 실패한 전송은 다시 시도하면 이어서 보냅니다."),
            trRich("서버 파일은 <c>F4</c>(또는 우클릭 → 편집)로 앱 안에서 고치고 <c>Ctrl+S</c>로 바로 저장합니다."),
          ]}
        />
      </>
    ),
  },
  {
    id: "tunnels",
    title: tr("포트 포워딩"),
    body: () => (
      <>
        <p>{tr("서버를 거쳐서만 갈 수 있는 DB·웹 관리 화면 등을 내 PC에서 바로 쓰게 해 줍니다. 터널은 그 창의 SSH 연결을 쓰므로 창을 닫으면 함께 닫힙니다.")}</p>
        <h3>{tr("종류")}</h3>
        <List
          items={[
            trRich("<b>L (로컬, -L)</b>: 내 PC의 포트 → 서버 → 목적지. 서버 뒤의 DB에 붙을 때 가장 많이 씁니다."),
            trRich("<b>R (원격, -R)</b>: 서버의 포트 → 내 PC → 목적지. 내 PC에서 띄운 서비스를 서버에서 보게 할 때 씁니다."),
            trRich("<b>D (동적, -D)</b>: 내 PC에 SOCKS 프록시를 엽니다. 브라우저 프록시로 지정하면 서버 쪽 네트워크로 나갑니다."),
          ]}
        />
        <h3>{tr("예: ssh -L 명령을 옮기기")}</h3>
        <pre className="help-code">ssh -L 15432:10.0.1.20:5432 ubuntu@203.0.113.10</pre>
        <List
          items={[
            trRich("세션: 호스트 <c>203.0.113.10</c>, 사용자 <c>ubuntu</c>"),
            trRich("세션 편집 → 포트 포워딩 → <b>+ 터널 추가</b> → <b>L</b>, 받을 곳 <c>15432</c>, 목적지 <c>10.0.1.20:5432</c>"),
            trRich("접속한 뒤 DB 도구에서 <c>127.0.0.1:15432</c>로 접속합니다."),
          ]}
        />
        <h3>{tr("열고 닫기")}</h3>
        <List
          items={[
            tr("세션에 저장한 터널은 접속할 때마다 열리고, 결과가 터미널 맨 위에 한 줄씩 나옵니다 (실패는 빨간색)."),
            trRich("열린 창에서는 탭 우클릭 → <b>포트 포워딩</b>에서 터널과 연결 수를 보고, 새로 열거나 닫습니다."),
            trRich("받을 곳에 포트만 쓰면 내 PC 안(<c>127.0.0.1</c>)에서만 열립니다. 다른 PC에서도 쓰려면 <c>0.0.0.0:15432</c>처럼 씁니다."),
            trRich("잘 열렸는지는 PowerShell에서 <c>Test-NetConnection 127.0.0.1 -Port 15432</c>로 확인합니다."),
          ]}
        />
      </>
    ),
  },
  {
    id: "keys",
    title: tr("SSH 키"),
    body: () => (
      <>
        <List
          items={[
            trRich("<b>SSH 키 관리</b>에서 Ed25519(권장)·RSA·ECDSA 키를 만들거나, 가진 키를 가져옵니다. PuTTY <c>.ppk</c>도 변환해 줍니다."),
            trRich("<b>배포</b>: 키를 고르고 세션을 고르면 서버의 <c>authorized_keys</c>에 공개키를 넣습니다. 그 뒤 세션을 키 접속으로 바꿀 수 있습니다."),
            tr("서버에서 키를 빼는 것도 같은 화면에서 합니다."),
            trRich("Bitwarden·1Password 같은 <b>SSH 에이전트에 있는 키</b>는 키 관리 화면 아래에 나옵니다. 같은 방식으로 배포하고, 배포한 세션을 SSH 에이전트 로그인으로 바꿉니다."),
          ]}
        />
      </>
    ),
  },
  {
    id: "commands",
    title: tr("자주 쓰는 명령어"),
    body: () => (
      <>
        <List
          items={[
            tr("터미널에서 성공한 명령이 왼쪽 아래 \"자주 쓰는 명령어\"에 모입니다. 실패한 명령이나 비밀번호가 들어 있어 보이는 명령은 모으지 않습니다."),
            tr("클릭하면 터미널에 넣고(실행하지 않음), 더블클릭하면 바로 실행합니다. 자주 쓰는 것은 고정해 두세요."),
            trRich("모으지 않을 명령은 <b>제외 규칙</b>에 <c>.gitignore</c>처럼 적습니다 (예: <c>cd *</c>)."),
          ]}
        />
      </>
    ),
  },
];

/** 도움말: 기능별 간단한 사용법. */
interface Props {
  onClose: () => void;
  onShowShortcuts: () => void;
  /** 지금 새 버전을 확인한다. */
  onCheckUpdate: () => void;
}

export function HelpDialog({ onClose, onShowShortcuts, onCheckUpdate }: Props) {
  const [version, setVersion] = useState("");
  const [autoUpdate, setAutoUpdate] = useState(() => updateSettings().auto);
  useEffect(() => {
    getVersion().then(setVersion, () => {});
  }, []);
  const list = topics();
  const [current, setCurrent] = useState(list[0].id);
  const topic = list.find((t) => t.id === current) ?? list[0];
  return (
    <Modal title={tr("도움말")} onClose={onClose} wide>
      <div className="help">
        <nav className="help-nav" aria-label={tr("도움말 목차")}>
          {list.map((t) => (
            <button
              key={t.id}
              type="button"
              className={t.id === topic.id ? "active" : ""}
              aria-current={t.id === topic.id}
              onClick={() => setCurrent(t.id)}
            >
              {t.title}
            </button>
          ))}
          <button type="button" className="help-shortcuts" onClick={onShowShortcuts}>
            {tr("단축키 목록")}
          </button>
          <div className="help-version">
            <span>Dorshell {version}</span>
            <button type="button" className="secondary" onClick={onCheckUpdate}>
              {tr("업데이트 확인")}
            </button>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={autoUpdate}
                onChange={(e) => {
                  setAutoUpdate(e.target.checked);
                  saveUpdateSettings({ auto: e.target.checked });
                }}
              />
              {tr("켤 때 확인")}
            </label>
          </div>
        </nav>
        <article className="help-body">
          <h2>{topic.title}</h2>
          {topic.body()}
        </article>
      </div>
    </Modal>
  );
}
