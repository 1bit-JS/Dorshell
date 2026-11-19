import { type FormEvent, useCallback, useEffect, useState } from "react";

import {
  type TunnelInfo,
  type TunnelSpec,
  closeTunnel,
  listTunnels,
  openTunnel,
  retryTunnel,
  tunnelKindLetter,
  tunnelSummary,
} from "../../lib/tunnels";
import { tr } from "../../lib/i18n";
import { Modal } from "../common/Modal";
import { type TunnelDraft, TunnelRow, emptyDraft, fromDraft } from "./TunnelFields";

interface Props {
  /** 창 이름 (제목에 쓴다). */
  title: string;
  /** 터널을 열 연결. 연결이 끊긴 창이면 `null`. */
  connectionId: string | null;
  /** 저장된 세션의 창이면: 새 터널을 세션에도 저장한다 (다음 접속부터 자동으로 연다). */
  onSaveToSession?: (spec: TunnelSpec) => Promise<void>;
  onClose: () => void;
}

/** 열린 창(연결)의 포트 포워딩을 보고, 더 열고, 닫는다. */
export function TunnelDialog({ title, connectionId, onSaveToSession, onClose }: Props) {
  const [list, setList] = useState<TunnelInfo[] | null>(null);
  const [draft, setDraft] = useState<TunnelDraft>(emptyDraft);
  const [save, setSave] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    if (!connectionId) return setList([]);
    try {
      setList(await listTunnels(connectionId));
    } catch (e) {
      setList([]);
      setError(String(e));
    }
  }, [connectionId]);

  // 이어진 연결 수가 바뀌므로 열려 있는 동안 주기적으로 다시 읽는다.
  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), 1000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
      void refresh();
    }
  }

  function add(e: FormEvent) {
    e.preventDefault();
    if (!connectionId || busy) return;
    const parsed = fromDraft(draft);
    if ("error" in parsed) return setError(parsed.error);
    void run(async () => {
      const info = await openTunnel(connectionId, parsed.spec);
      if (save && onSaveToSession) await onSaveToSession(parsed.spec);
      // 열지 못했어도 목록에 오류와 함께 남으므로 입력 칸은 비운다.
      setDraft(emptyDraft);
      if (info.error) setError(info.error);
    });
  }

  return (
    <Modal title={tr("포트 포워딩 · {{title}}", { title })} onClose={onClose} wide>
      <div className="tunnel-dialog">
        {!connectionId && <p className="hint">{tr("연결이 끊긴 창입니다. 다시 연결하면 세션에 저장된 터널이 다시 열립니다.")}</p>}
        {error && (
          <p className="error" onClick={() => setError(null)} title={tr("클릭해서 닫기")}>
            {error}
          </p>
        )}

        {list && list.length === 0 && connectionId && <p className="hint">{tr("열린 터널이 없습니다.")}</p>}
        {list && list.length > 0 && (
          <ul className="tunnel-active">
            {list.map((t) => (
              <li key={t.id} className={t.error ? "failed" : ""}>
                <span className="badge" title={t.spec.kind}>
                  {tunnelKindLetter(t.spec.kind)}
                </span>
                <span className="tunnel-active-text">
                  <span className="mono">{tunnelSummary(t.spec, t.boundPort)}</span>
                  {t.error ? (
                    <span className="error-text">{t.error}</span>
                  ) : (
                    <span className="hint">
                      {t.connections > 0 ? tr("연결 {{count}}개", { count: t.connections }) : tr("받는 중")}
                    </span>
                  )}
                </span>
                {t.error && (
                  <button type="button" className="secondary" disabled={busy} onClick={() => run(() => retryTunnel(connectionId!, t.id))}>
                    {tr("다시 시도")}
                  </button>
                )}
                <button type="button" className="secondary" disabled={busy} onClick={() => run(() => closeTunnel(connectionId!, t.id))}>
                  {tr("닫기")}
                </button>
              </li>
            ))}
          </ul>
        )}

        {connectionId && (
          <form className="tunnel-new" onSubmit={add}>
            <span className="field-label">{tr("새 터널")}</span>
            <TunnelRow value={draft} onChange={setDraft} autoFocus />
            <div className="tunnel-new-buttons">
              {onSaveToSession && (
                <label className="checkbox">
                  <input type="checkbox" checked={save} onChange={(e) => setSave(e.target.checked)} />
                  {tr("세션에도 저장 (다음 접속부터 자동으로 열기)")}
                </label>
              )}
              <button type="submit" disabled={busy}>
                {tr("열기")}
              </button>
            </div>
          </form>
        )}
        <p className="hint">
          {tr("터널은 이 창의 SSH 연결을 쓰므로 창을 닫거나 연결이 끊기면 함께 닫힙니다. 이미 이어진 연결은 터널을 닫아도 끊기지 않습니다.")}
        </p>
      </div>
    </Modal>
  );
}
