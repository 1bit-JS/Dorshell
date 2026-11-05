import { type FormEvent, useState } from "react";

import { type FileEntry, type TransferInfo, formatMode, formatSize, formatTime } from "../../lib/files";
import type { Resolution } from "../../lib/files";
import { Field } from "../common/Field";
import { Modal } from "../common/Modal";
import { tr, trRich } from "../../lib/i18n";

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
        {/[\\/]/.test(trimmed) && <p className="hint">{tr("이름에 / 나 \\ 는 쓸 수 없습니다.")}</p>}
        {error && <p className="error">{error}</p>}
        <div className="modal-buttons">
          <button type="button" className="secondary" onClick={onClose}>
            {tr("취소")}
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
    <Modal title={tr("삭제")} onClose={onClose}>
      <div className="connect-form">
        <p className="delete-summary">
          {trRich("{{where}}에서 <b>{{name}}</b>을(를) 지울까요?", {
            where,
            name: entries.length === 1 ? entries[0].name : tr("{{count}}개 항목", { count: entries.length }),
          })}
        </p>
        {entries.length > 1 && (
          <ul className="delete-list">
            {entries.slice(0, 8).map((e) => (
              <li key={e.path}>{e.name}</li>
            ))}
            {entries.length > 8 && <li className="hint">{tr("외 {{value}}개", { value: entries.length - 8 })}</li>}
          </ul>
        )}
        <p className="hint">
          {dirs > 0 && tr("폴더는 안의 내용까지 모두 지워집니다. ")}
          {tr("휴지통으로 가지 않으며 되돌릴 수 없습니다.")}
        </p>
        {error && <p className="error">{error}</p>}
        <div className="modal-buttons">
          <button type="button" className="secondary" onClick={onClose} autoFocus>
            {tr("취소")}
          </button>
          <button type="button" className="danger" onClick={confirm} disabled={busy}>
            {busy ? tr("지우는 중...") : tr("삭제")}
          </button>
        </div>
      </div>
    </Modal>
  );
}

const who = () => [
  [tr("소유자"), 6],
  [tr("그룹"), 3],
  [tr("기타"), 0],
] as const;
const what = () => [
  [tr("읽기"), 4],
  [tr("쓰기"), 2],
  [tr("실행"), 1],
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
    <Modal title={tr("권한 변경")} onClose={onClose}>
      <form className="connect-form" onSubmit={submit}>
        <p className="hint">
          {entries.length === 1 ? entries[0].name : tr("{{count}}개 항목", { count: entries.length })}
          {mixed && tr(" · 항목마다 권한이 달라 첫 항목 기준으로 보여 줍니다.")}
        </p>
        <table className="perm-table">
          <thead>
            <tr>
              <th />
              {what().map(([label]) => (
                <th key={label}>{label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {who().map(([who, shift]) => (
              <tr key={who}>
                <th>{who}</th>
                {what().map(([what, bit]) => {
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
          <Field label={tr("숫자 표기")}>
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
            {tr("취소")}
          </button>
          <button type="submit" disabled={busy || octal.length !== 3}>
            {tr("변경")}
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
    <Modal title={tr("같은 이름의 파일이 있습니다")} onClose={() => answer("cancel")}>
      <div className="connect-form conflict-dialog">
        <p>
          {upload ? trRich("서버에 <b>{{name}}</b>이(가) 이미 있습니다.", { name }) : trRich("내 PC에 <b>{{name}}</b>이(가) 이미 있습니다.", { name })}
        </p>
        <p className="hint conflict-path">{conflict.path}</p>
        <table className="conflict-table">
          <tbody>
            <tr>
              <th>{tr("보내는 파일")}</th>
              <td>{formatSize(conflict.sourceSize)}</td>
              <td />
            </tr>
            <tr>
              <th>{tr("이미 있는 파일")}</th>
              <td>{formatSize(conflict.targetSize)}</td>
              <td>{formatTime(conflict.targetModified)}</td>
            </tr>
          </tbody>
        </table>
        {conflict.canResume && (
          <p className="hint">{tr("이미 있는 파일이 더 작습니다. 전에 받다가 끊긴 파일이면 이어서 받을 수 있습니다.")}</p>
        )}
        <label className="checkbox">
          <input type="checkbox" checked={applyAll} onChange={(e) => setApplyAll(e.target.checked)} />
          {tr("남은 충돌에도 모두 같은 선택 적용")}
        </label>
        <div className="conflict-buttons">
          <button type="button" onClick={() => answer("overwrite")} autoFocus>
            {tr("덮어쓰기")}
          </button>
          {conflict.canResume && (
            <button type="button" onClick={() => answer("resume")}>
              {upload ? tr("이어 올리기") : tr("이어 받기")}
            </button>
          )}
          <button type="button" className="secondary" onClick={() => answer("rename")}>
            {tr("이름 바꿔 저장")}
          </button>
          <button type="button" className="secondary" onClick={() => answer("skip")}>
            {tr("건너뛰기")}
          </button>
          <button type="button" className="secondary" onClick={() => answer("cancel")}>
            {tr("전송 취소")}
          </button>
        </div>
      </div>
    </Modal>
  );
}
