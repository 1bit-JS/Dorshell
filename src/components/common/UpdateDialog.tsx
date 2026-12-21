import { type ReactNode, useState } from "react";

import { formatBytes } from "../../lib/sessionLog";
import { type Update, installUpdate } from "../../lib/updater";
import { language, tr } from "../../lib/i18n";
import { Modal } from "./Modal";

/** 업데이트 창에 보여 줄 것. */
export type UpdateView =
  | { state: "checking" }
  | { state: "latest"; version: string }
  | { state: "error"; error: string }
  | { state: "available"; update: Update };

interface Props {
  view: UpdateView;
  /** 지금 열린 연결 수. 설치하면 앱이 닫히면서 끊긴다. */
  openConnections: number;
  onClose: () => void;
}

/** `**굵게**`와 `` `코드` ``만 꾸민다 (CHANGELOG에 쓰는 것). */
function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/).map((part, i) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) return <strong key={i}>{part.slice(2, -2)}</strong>;
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) return <code key={i}>{part.slice(1, -1)}</code>;
    return part;
  });
}

/**
 * 릴리스 노트 (CHANGELOG의 그 버전 부분). 영어와 한국어가 `---`로 나뉘어 있으면 앱 언어 쪽만 보여 준다.
 * `- `로 시작하는 줄은 목록 항목, 그다음 줄들은 그 항목에 잇는다. 나머지는 문단.
 */
function ReleaseNotes({ body }: { body: string }) {
  const parts = body.replace(/\r\n/g, "\n").split(/\n-{3,}\n/).map((p) => p.trim()).filter(Boolean);
  const korean = (p: string) => /[\uAC00-\uD7A3]/.test(p);
  const notes = (language() === "ko" ? parts.find(korean) : parts.find((p) => !korean(p))) ?? parts.join("\n\n");

  const blocks: ({ kind: "list"; items: string[] } | { kind: "text"; text: string })[] = [];
  for (const raw of notes.split("\n")) {
    const line = raw.trim();
    const last = blocks[blocks.length - 1];
    if (!line) {
      blocks.push({ kind: "text", text: "" });
    } else if (/^[-*] /.test(line)) {
      if (last?.kind === "list") last.items.push(line.slice(2));
      else blocks.push({ kind: "list", items: [line.slice(2)] });
    } else if (last?.kind === "list") {
      last.items[last.items.length - 1] += ` ${line}`;
    } else if (last?.kind === "text" && last.text) {
      last.text += ` ${line}`;
    } else {
      blocks.push({ kind: "text", text: line.replace(/^#+\s*/, "") });
    }
  }

  return (
    <div className="update-notes">
      {blocks.map((block, i) =>
        block.kind === "list" ? (
          <ul key={i}>
            {block.items.map((item, j) => (
              <li key={j}>{inline(item)}</li>
            ))}
          </ul>
        ) : (
          block.text && <p key={i}>{inline(block.text)}</p>
        ),
      )}
    </div>
  );
}

/** 새 버전 알림: 변경 내용을 보여 주고 지금 설치하거나 나중에 한다. 직접 확인할 때는 확인 중·최신·실패도 보여 준다. */
export function UpdateDialog({ view, openConnections, onClose }: Props) {
  const [progress, setProgress] = useState<{ done: number; total: number | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const installing = progress !== null;

  async function install(update: Update) {
    setError(null);
    setProgress({ done: 0, total: null });
    try {
      await installUpdate(update, (done, total) => setProgress({ done, total }));
    } catch (e) {
      setProgress(null);
      setError(tr("업데이트를 설치하지 못했습니다: {{error}}", { error: String(e) }));
    }
  }

  return (
    <Modal title={tr("업데이트")} onClose={installing ? () => {} : onClose} wide={view.state === "available"}>
      {view.state === "checking" && <p>{tr("새 버전을 확인하는 중...")}</p>}
      {view.state === "latest" && <p>{tr("최신 버전을 쓰고 있습니다 ({{version}}).", { version: view.version })}</p>}
      {view.state === "error" && <p className="error">{tr("새 버전을 확인하지 못했습니다: {{error}}", { error: view.error })}</p>}
      {view.state === "available" && (
        <>
          <p>
            {tr("새 버전 {{version}}이(가) 있습니다. 지금 쓰는 버전은 {{current}}입니다.", {
              version: view.update.version,
              current: view.update.currentVersion,
            })}
          </p>
          {view.update.body && (
            <>
              <h3 className="update-notes-title">{tr("변경 내용")}</h3>
              <ReleaseNotes body={view.update.body} />
            </>
          )}
          {openConnections > 0 && (
            <p className="update-warning">
              {tr("설치하면 앱이 다시 켜지면서 열린 연결 {{count}}개가 끊깁니다.", { count: openConnections })}
            </p>
          )}
          {progress && (
            <p className="hint">
              {progress.total
                ? tr("받는 중... {{done}} / {{total}}", { done: formatBytes(progress.done), total: formatBytes(progress.total) })
                : tr("받는 중... {{done}}", { done: formatBytes(progress.done) })}
            </p>
          )}
        </>
      )}
      {error && <p className="error">{error}</p>}
      <div className="modal-buttons">
        {view.state === "available" ? (
          <>
            <button type="button" className="secondary" onClick={onClose} disabled={installing}>
              {tr("나중에")}
            </button>
            <button type="button" onClick={() => void install(view.update)} disabled={installing}>
              {tr("지금 설치")}
            </button>
          </>
        ) : (
          <button type="button" onClick={onClose} disabled={view.state === "checking"}>
            {tr("닫기")}
          </button>
        )}
      </div>
    </Modal>
  );
}
