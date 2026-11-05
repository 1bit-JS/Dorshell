import { Component, type ReactNode, Suspense, lazy, useEffect, useRef, useState } from "react";

import { type TextFile, dirName, formatMode, formatSize, joinPath, readText, writeText } from "../../lib/files";
import { isComposing } from "../../lib/ime";
import { Modal } from "../common/Modal";
import { tr } from "../../lib/i18n";

// 편집기 코드(CodeMirror)는 처음 열 때 불러온다.
const CodeEditor = lazy(() => import("./CodeEditor").then((m) => ({ default: m.CodeEditor })));

export type EditorTarget =
  /** 서버 파일 열기 */
  | { kind: "open"; path: string }
  /** 이 폴더에 새 파일. `content`가 있으면 그 내용으로 시작 (클립보드). */
  | { kind: "new"; dir: string; content: string };

interface Props {
  connId: string;
  /** 머리줄에 보여 줄 서버 이름. */
  serverTitle: string;
  target: EditorTarget;
  onClose: () => void;
  /** 저장했을 때 (목록 새로 고침). */
  onSaved: (path: string) => void;
}

const EXEC_BITS = 0o111;

/** 편집기 코드를 불러오지 못해도 앱 전체가 멈추지 않도록 이 창 안에서만 오류를 보여 준다. */
class LoadBoundary extends Component<{ children: ReactNode }, { error: string | null }> {
  state = { error: null as string | null };
  static getDerivedStateFromError(error: unknown) {
    return { error: String(error) };
  }
  render() {
    if (this.state.error) {
      return <div className="editor-message error">{tr("편집기를 불러오지 못했습니다. 창을 닫고 다시 열어 보세요. ({{error}})", { error: this.state.error })}</div>;
    }
    return this.props.children;
  }
}

/** 이 이름이면 실행 권한을 기본으로 켠다. */
const looksExecutable = (name: string, content: string) => /\.(sh|bash|zsh|py|pl|rb)$/i.test(name) || content.startsWith("#!");

/** 서버 파일을 앱 안에서 고치거나, 붙여 넣은 내용으로 새 파일을 만든다. 저장은 SFTP로 바로 쓴다. */
export function EditorDialog({ connId, serverTitle, target, onClose, onSaved }: Props) {
  const isNew = target.kind === "new";
  const [file, setFile] = useState<TextFile | null>(
    isNew ? { content: target.content, crlf: false, bom: false, modified: null, size: 0, permissions: null } : null,
  );
  const [loadError, setLoadError] = useState<string | null>(null);
  /** 새 파일 이름. 열린 파일은 경로에서 꺼낸다. */
  const [name, setName] = useState(isNew ? "" : (target.path.split("/").pop() ?? ""));
  const [path, setPath] = useState(isNew ? "" : target.path);
  const content = useRef(isNew ? target.content : "");
  const [dirty, setDirty] = useState(isNew && target.content !== "");
  const [crlf, setCrlf] = useState(false);
  const [exec, setExec] = useState(false);
  const [execTouched, setExecTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** 덮어쓰기 전에 물어볼 일. */
  const [confirm, setConfirm] = useState<"exists" | "changed" | "discard" | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (target.kind !== "open") return;
    readText(connId, target.path).then(
      (f) => {
        setFile(f);
        content.current = f.content;
        setCrlf(f.crlf);
        setExec(((f.permissions ?? 0) & EXEC_BITS) !== 0);
      },
      (e) => setLoadError(String(e)),
    );
  }, [connId, target]);

  // 새 파일: 이름을 치면 스크립트인지 보고 실행 권한을 기본으로 맞춘다 (직접 바꿨으면 그대로).
  useEffect(() => {
    if (isNew && !execTouched) setExec(looksExecutable(name, content.current));
  }, [isNew, name, execTouched]);

  const fullPath = isNew ? (name.trim() ? joinPath("remote", target.dir, name.trim()) : "") : path;
  const nameInvalid = isNew && (!name.trim() || /[\\/]/.test(name.trim()));

  function mode(): number | null {
    const current = file?.permissions ?? null;
    if (isNew) return exec ? 0o755 : null;
    if (current === null) return null;
    // 켜면 읽을 수 있는 쪽(소유자·그룹·기타)마다 실행도 준다 (644 → 755). 끄면 실행을 모두 뺀다.
    const wanted = exec ? current | 0o100 | ((current & 0o044) >> 2) : current & ~EXEC_BITS;
    return wanted === current ? null : wanted;
  }

  async function save(force: "overwrite" | null = null) {
    if (!file || saving) return;
    if (isNew && nameInvalid) {
      setError(tr("파일 이름을 입력하세요."));
      nameRef.current?.focus();
      return;
    }
    setSaving(true);
    setError(null);
    setConfirm(null);
    try {
      const result = await writeText(connId, fullPath, content.current, {
        crlf,
        bom: file.bom,
        // 덮어쓰기를 확인했으면 바뀐 것을 더 묻지 않는다.
        expectedModified: force ? null : file.modified,
        createNew: isNew && !force && file.modified === null,
        mode: mode(),
      });
      if (result.type === "exists" || result.type === "changed") {
        setConfirm(result.type);
        return;
      }
      setFile({ ...file, modified: result.modified, size: result.size, permissions: mode() ?? file.permissions });
      setDirty(false);
      setNotice(tr("저장했습니다 · {{size}}", { size: formatSize(result.size) }));
      setTimeout(() => setNotice(null), 2500);
      if (isNew) {
        // 한 번 저장한 새 파일은 이제 열린 파일처럼 다룬다 (다시 저장하면 덮어쓴다).
        setPath(fullPath);
      }
      onSaved(fullPath);
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }

  function close() {
    if (dirty) setConfirm("discard");
    else onClose();
  }

  const savedOnce = isNew && path !== "";
  const title = isNew && !savedOnce ? tr("새 파일") : tr("편집 · {{name}}", { name });
  const perms = file?.permissions ?? null;

  return (
    <Modal
      title={title}
      onClose={close}
      large
      headerExtra={<span className="editor-where">{serverTitle}</span>}
    >
      <div className="editor-dialog">
        <div className="editor-bar">
          {isNew && !savedOnce ? (
            <label className="editor-name">
              <span className="editor-dir mono" title={target.kind === "new" ? target.dir : ""}>
                {target.kind === "new" ? target.dir.replace(/\/?$/, "/") : ""}
              </span>
              <input
                ref={nameRef}
                className="mono"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={tr("파일 이름 (예: deploy.sh)")}
                spellCheck={false}
                autoFocus
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !isComposing(e)) {
                    e.preventDefault();
                    // 이름을 정했으면 내용으로 넘어간다.
                    (document.querySelector(".editor-dialog .cm-content") as HTMLElement | null)?.focus();
                  }
                }}
              />
            </label>
          ) : (
            <span className="editor-path mono" title={fullPath}>
              {isNew ? fullPath : dirName("remote", fullPath).replace(/\/?$/, "/")}
              {!isNew && <strong>{name}</strong>}
            </span>
          )}
          <span className="editor-options">
            <label className="checkbox" title={tr("저장할 때 chmod로 실행 권한(x)을 줍니다")}>
              <input
                type="checkbox"
                checked={exec}
                onChange={(e) => {
                  setExec(e.target.checked);
                  setExecTouched(true);
                }}
              />
              {tr("실행 권한")}
            </label>
            <select
              value={crlf ? "crlf" : "lf"}
              onChange={(e) => {
                setCrlf(e.target.value === "crlf");
                setDirty(true);
              }}
              title={tr("저장할 때 줄바꿈 형식. 리눅스 스크립트는 LF여야 합니다.")}
            >
              <option value="lf">{tr("LF (리눅스)")}</option>
              <option value="crlf">CRLF (Windows)</option>
            </select>
            <span className="hint">UTF-8{file?.bom ? " BOM" : ""}</span>
            {perms !== null && <span className="hint mono">{formatMode(perms)}</span>}
          </span>
        </div>

        <div className="editor-body">
          {loadError ? (
            <div className="editor-message error">{loadError}</div>
          ) : !file ? (
            <div className="editor-message">{tr("불러오는 중...")}</div>
          ) : (
            <LoadBoundary>
              <Suspense fallback={<div className="editor-message">{tr("편집기를 불러오는 중...")}</div>}>
                <CodeEditor
                  initial={file.content}
                  fileName={name}
                  autoFocus={!isNew}
                  onChange={(text) => {
                    content.current = text;
                    setDirty(true);
                  }}
                  onSave={() => save()}
                />
              </Suspense>
            </LoadBoundary>
          )}
        </div>

        {confirm && (
          <div className="editor-confirm">
            <span>
              {confirm === "exists" && tr("같은 이름의 파일이 이미 있습니다. 덮어쓸까요?")}
              {confirm === "changed" && tr("편집하는 동안 서버에서 이 파일이 바뀌었습니다. 내 내용으로 덮어쓸까요?")}
              {confirm === "discard" && tr("저장하지 않은 내용이 있습니다. 닫을까요?")}
            </span>
            {confirm === "discard" ? (
              <button type="button" className="danger" onClick={onClose}>
                {tr("저장하지 않고 닫기")}
              </button>
            ) : (
              <button type="button" className="danger" onClick={() => save("overwrite")}>
                {tr("덮어쓰기")}
              </button>
            )}
            <button type="button" className="secondary" onClick={() => setConfirm(null)}>
              {tr("취소")}
            </button>
          </div>
        )}

        <div className="editor-footer">
          <span className={error ? "error-text" : "hint"}>
            {error ??
              notice ??
              (dirty ? tr("저장하지 않은 변경이 있습니다") : tr("Ctrl+S 저장 · Ctrl+F 찾기·바꾸기 · Ctrl+클릭 여러 곳 편집 · Tab 들여쓰기"))}
          </span>
          <div className="modal-buttons">
            <button type="button" className="secondary" onClick={close}>
              {tr("닫기")}
            </button>
            <button type="button" onClick={() => save()} disabled={!file || saving || !!loadError}>
              {saving ? tr("저장 중...") : tr("저장")}
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
