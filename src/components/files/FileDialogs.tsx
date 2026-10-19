import { type FormEvent, useState } from "react";

import { type FileEntry, type TransferInfo, formatMode, formatSize, formatTime } from "../../lib/files";
import type { Resolution } from "../../lib/files";
import { Field } from "../common/Field";
import { Modal } from "../common/Modal";

/** 이름 입력 (새 폴더, 이름 바꾸기). 실패하면 창에 오류를 보여 준다. */
export function NameDialog({
  title,
  label,
  initial,
  submitLabel,
  onSubmit,
  onClose,
}: {
  title: string;
  label: string;
  initial: string;
  submitLabel: string;
  onSubmit: (name: string) => Promise<void>;
  onClose: () => void;
}) {
  const [name, setName] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const trimmed = name.trim();
  const invalid = trimmed === "" || trimmed === "." || trimmed === ".." || /[\\/]/.test(trimmed);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (invalid || busy) return;
    setBusy(true);
    try {
      await onSubmit(trimmed);
    } catch (err) {
      setError(String(err));
      setBusy(false);
    }
  }

  return (
    <Modal title={title} onClose={onClose}>
      <form className="connect-form" onSubmit={submit}>
        <Field label={label}>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoFocus
            spellCheck={false}
            // 이름 바꾸기에서는 확장자 앞까지만 선택해 둔다.
            onFocus={(e) => {
              const dot = initial.lastIndexOf(".");
              e.target.setSelectionRange(0, dot > 0 ? dot : initial.length);
            }}
          />
        </Field>
        {/[\\/]/.test(trimmed) && <p className="hint">이름에 / 나 \ 는 쓸 수 없습니다.</p>}
        {error && <p className="error">{error}</p>}
        <div className="modal-buttons">
          <button type="button" className="secondary" onClick={onClose}>
            취소
          </button>
          <button type="submit" disabled={invalid || busy || trimmed === initial}>
            {submitLabel}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function DeleteDialog({
  entries,
  where,
  onConfirm,
  onClose,
}: {
  entries: FileEntry[];
  /** "서버" 또는 "내 PC" */
  where: string;
  onConfirm: () => Promise<void>;
  onClose: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const dirs = entries.filter((e) => e.kind === "dir").length;

  async function confirm() {
    setBusy(true);
    try {
      await onConfirm();
    } catch (err) {
      setError(String(err));
      setBusy(false);
    }
  }

  return (
    <Modal title="삭제" onClose={onClose}>
      <div className="connect-form">
        <p className="delete-summary">
          {where}에서{" "}
          {entries.length === 1 ? <strong>{entries[0].name}</strong> : <strong>{entries.length}개 항목</strong>}을(를)
          지울까요?
        </p>
        {entries.length > 1 && (
          <ul className="delete-list">
            {entries.slice(0, 8).map((e) => (
              <li key={e.path}>{e.name}</li>
            ))}
            {entries.length > 8 && <li className="hint">외 {entries.length - 8}개</li>}
          </ul>
        )}
        <p className="hint">
          {dirs > 0 && "폴더는 안의 내용까지 모두 지워집니다. "}
          휴지통으로 가지 않으며 되돌릴 수 없습니다.
        </p>
        {error && <p className="error">{error}</p>}
        <div className="modal-buttons">
          <button type="button" className="secondary" onClick={onClose} autoFocus>
            취소
          </button>
          <button type="button" className="danger" onClick={confirm} disabled={busy}>
            {busy ? "지우는 중..." : "삭제"}
          </button>
        </div>
      </div>
    </Modal>
  );
}

const WHO = [
  ["소유자", 6],
  ["그룹", 3],
  ["기타", 0],
] as const;
const WHAT = [
  ["읽기", 4],
  ["쓰기", 2],
  ["실행", 1],
] as const;

export function PermissionsDialog({
  entries,
  onSubmit,
  onClose,
}: {
  entries: FileEntry[];
  onSubmit: (mode: number) => Promise<void>;
  onClose: () => void;
}) {
  const initial = entries[0]?.permissions ?? 0o644;
  // 여러 개면 모두 같은 권한으로 바꾼다. 서로 다르면 첫 항목 기준으로 시작한다.
  const [mode, setMode] = useState(initial & 0o777);
  const [octal, setOctal] = useState((initial & 0o777).toString(8).padStart(3, "0"));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const mixed = entries.some((e) => (e.permissions ?? 0) !== (entries[0].permissions ?? 0));

  function update(next: number) {
    setMode(next);
    setOctal(next.toString(8).padStart(3, "0"));
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await onSubmit(mode);
    } catch (err) {
      setError(String(err));
      setBusy(false);
    }
  }

  return (
    <Modal title="권한 변경" onClose={onClose}>
      <form className="connect-form" onSubmit={submit}>
        <p className="hint">
          {entries.length === 1 ? entries[0].name : `${entries.length}개 항목`}
          {mixed && " · 항목마다 권한이 달라 첫 항목 기준으로 보여 줍니다."}
        </p>
        <table className="perm-table">
          <thead>
            <tr>
              <th />
              {WHAT.map(([label]) => (
                <th key={label}>{label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {WHO.map(([who, shift]) => (
              <tr key={who}>
                <th>{who}</th>
                {WHAT.map(([what, bit]) => {
                  const flag = bit << shift;
                  return (
                    <td key={what}>
                      <input
                        type="checkbox"
                        aria-label={`${who} ${what}`}
                        checked={(mode & flag) !== 0}
                        onChange={(e) => update(e.target.checked ? mode | flag : mode & ~flag)}
                      />
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
        <div className="field-row perm-octal">
          <Field label="숫자 표기">
            <input
              className="mono"
              value={octal}
              maxLength={3}
              onChange={(e) => {
                const value = e.target.value.replace(/[^0-7]/g, "");
                setOctal(value);
                if (value.length === 3) setMode(parseInt(value, 8));
              }}
            />
          </Field>
          <span className="mono perm-preview">{formatMode(mode)}</span>
        </div>
        {error && <p className="error">{error}</p>}
        <div className="modal-buttons">
          <button type="button" className="secondary" onClick={onClose}>
            취소
          </button>
          <button type="submit" disabled={busy || octal.length !== 3}>
            변경
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** 받는 쪽에 같은 이름이 있을 때. */
export function ConflictDialog({
  transfer,
  onAnswer,
}: {
  transfer: TransferInfo;
  onAnswer: (resolution: Resolution, applyAll: boolean) => void;
}) {
  const [applyAll, setApplyAll] = useState(false);
  const conflict = transfer.conflict!;
  const upload = transfer.direction === "upload";
  const name = conflict.path.split(/[\\/]/).pop();
  const answer = (r: Resolution) => onAnswer(r, applyAll && r !== "cancel");

  return (
    <Modal title="같은 이름의 파일이 있습니다" onClose={() => answer("cancel")}>
      <div className="connect-form conflict-dialog">
        <p>
          {upload ? "서버" : "내 PC"}에 <strong>{name}</strong>이(가) 이미 있습니다.
        </p>
        <p className="hint conflict-path">{conflict.path}</p>
        <table className="conflict-table">
          <tbody>
            <tr>
              <th>보내는 파일</th>
              <td>{formatSize(conflict.sourceSize)}</td>
              <td />
            </tr>
            <tr>
              <th>이미 있는 파일</th>
              <td>{formatSize(conflict.targetSize)}</td>
              <td>{formatTime(conflict.targetModified)}</td>
            </tr>
          </tbody>
        </table>
        {conflict.canResume && (
          <p className="hint">이미 있는 파일이 더 작습니다. 전에 받다가 끊긴 파일이면 이어서 받을 수 있습니다.</p>
        )}
        <label className="checkbox">
          <input type="checkbox" checked={applyAll} onChange={(e) => setApplyAll(e.target.checked)} />
          남은 충돌에도 모두 같은 선택 적용
        </label>
        <div className="conflict-buttons">
          <button type="button" onClick={() => answer("overwrite")} autoFocus>
            덮어쓰기
          </button>
          {conflict.canResume && (
            <button type="button" onClick={() => answer("resume")}>
              {upload ? "이어 올리기" : "이어 받기"}
            </button>
          )}
          <button type="button" className="secondary" onClick={() => answer("rename")}>
            이름 바꿔 저장
          </button>
          <button type="button" className="secondary" onClick={() => answer("skip")}>
            건너뛰기
          </button>
          <button type="button" className="secondary" onClick={() => answer("cancel")}>
            전송 취소
          </button>
        </div>
      </div>
    </Modal>
  );
}
