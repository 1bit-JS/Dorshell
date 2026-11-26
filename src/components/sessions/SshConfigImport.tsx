import { open } from "@tauri-apps/plugin-dialog";
import { useEffect, useState } from "react";

import { tr } from "../../lib/i18n";
import { type SshConfigImportReport, type SshConfigListing, importSshConfig, readSshConfig } from "../../lib/sshConfig";
import { tunnelSummary } from "../../lib/tunnels";
import { Field } from "../common/Field";
import { Modal } from "../common/Modal";

interface Props {
  onImported: () => void;
  onClose: () => void;
}

const DEFAULT_GROUP = "ssh config";

/** OpenSSH 설정 파일(`~/.ssh/config`)의 호스트를 골라 세션으로 가져온다. */
export function SshConfigImport({ onImported, onClose }: Props) {
  const [listing, setListing] = useState<SshConfigListing | null>(null);
  /** 경로 입력란. 읽은 뒤에는 실제로 읽은 경로로 바뀐다. */
  const [path, setPath] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [group, setGroup] = useState(DEFAULT_GROUP);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<SshConfigImportReport | null>(null);

  async function load(path: string | null) {
    setError(null);
    try {
      const next = await readSshConfig(path);
      setListing(next);
      setPath(next.path);
      setSelected(new Set(next.hosts.filter((h) => !h.exists).map((h) => h.alias)));
    } catch (e) {
      setError(String(e));
    }
  }

  useEffect(() => {
    load(null);
  }, []);

  async function pick() {
    const picked = await open({ title: tr("가져올 SSH 설정 파일") });
    if (typeof picked === "string") load(picked);
  }

  async function submit() {
    if (!listing) return;
    setBusy(true);
    setError(null);
    try {
      // 설정 파일 순서대로 가져온다.
      const aliases = listing.hosts.filter((h) => selected.has(h.alias)).map((h) => h.alias);
      setReport(await importSshConfig(listing.path, aliases, group.trim() || null));
      onImported();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  function toggle(alias: string, on: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(alias);
      else next.delete(alias);
      return next;
    });
  }

  if (report) {
    return (
      <Modal title={tr("SSH 설정 가져오기")} onClose={onClose}>
        <div className="ssh-config-report">
          <p>{tr("세션 {{n}}개를 만들었습니다.", { n: report.created.length })}</p>
          {report.created.length > 0 && <p className="hint">{report.created.join(", ")}</p>}
          {report.skipped.length > 0 && (
            <p className="hint">{tr("이미 있어서 건너뜀: {{names}}", { names: report.skipped.join(", ") })}</p>
          )}
          {report.warnings.length > 0 && (
            <ul className="ssh-config-warnings">
              {report.warnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          )}
          <p className="hint">{tr("비밀번호는 가져오지 않습니다. 처음 접속할 때 입력하세요.")}</p>
        </div>
        <div className="modal-buttons">
          <button type="button" onClick={onClose}>
            {tr("닫기")}
          </button>
        </div>
      </Modal>
    );
  }

  const hosts = listing?.hosts ?? [];
  const importable = hosts.filter((h) => !h.exists);
  const allSelected = importable.length > 0 && importable.every((h) => selected.has(h.alias));
  return (
    <Modal title={tr("SSH 설정 가져오기")} onClose={onClose} wide>
      <form
        className="ssh-config-path"
        onSubmit={(e) => {
          e.preventDefault();
          load(path.trim() || null);
        }}
      >
        <input
          value={path}
          onChange={(e) => setPath(e.target.value)}
          placeholder="~/.ssh/config"
          aria-label={tr("설정 파일 경로")}
          spellCheck={false}
        />
        <button type="submit" className="secondary" disabled={path.trim() === "" || path === listing?.path}>
          {tr("읽기")}
        </button>
        <button type="button" className="secondary" onClick={pick}>
          {tr("다른 파일...")}
        </button>
      </form>
      {error && <div className="error">{error}</div>}
      {listing && !listing.exists && <p className="hint">{tr("설정 파일이 없습니다. 다른 파일을 고르세요.")}</p>}
      {listing?.exists && hosts.length === 0 && (
        <p className="hint">
          {tr("가져올 호스트가 없습니다. Host 이름에 * 같은 와일드카드만 있는 항목은 가져오지 않습니다.")}
        </p>
      )}
      {listing?.warnings.map((w, i) => (
        <p key={i} className="ssh-config-warning">
          {w}
        </p>
      ))}
      {hosts.length > 0 && (
        <>
          <label className="checkbox ssh-config-all">
            <input
              type="checkbox"
              checked={allSelected}
              disabled={importable.length === 0}
              onChange={(e) => setSelected(new Set(e.target.checked ? importable.map((h) => h.alias) : []))}
            />
            {tr("모두 선택 ({{n}}개)", { n: importable.length })}
          </label>
          <ul className="ssh-config-hosts">
            {hosts.map((h) => (
              <li key={h.alias} className={h.exists ? "exists" : ""}>
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={selected.has(h.alias)}
                    disabled={h.exists}
                    onChange={(e) => toggle(h.alias, e.target.checked)}
                  />
                  <span className="ssh-config-alias">{h.alias}</span>
                  <span className="ssh-config-address">
                    {h.user ?? tr("(이 PC 사용자)")}@{h.host}
                    {h.port === 22 ? "" : `:${h.port}`}
                  </span>
                  {h.exists && <span className="ssh-config-badge">{tr("이미 있음")}</span>}
                </label>
                <div className="ssh-config-details">
                  {h.identityFile && <span>{tr("키: {{path}}", { path: h.identityFile })}</span>}
                  {h.identityAgent && <span>{tr("에이전트: {{path}}", { path: h.identityAgent })}</span>}
                  {h.forwardAgent && <span>{tr("에이전트 포워딩")}</span>}
                  {h.proxyJump.length > 0 && <span>{tr("경유: {{route}}", { route: h.proxyJump.join(" → ") })}</span>}
                  {h.tunnels.length > 0 && (
                    <span>{tr("포트 포워딩: {{list}}", { list: h.tunnels.map((t) => tunnelSummary(t)).join(", ") })}</span>
                  )}
                  {h.warnings.map((w, i) => (
                    <span key={i} className="ssh-config-warning">
                      {w}
                    </span>
                  ))}
                </div>
              </li>
            ))}
          </ul>
          <Field label={tr("그룹")}>
            <input value={group} onChange={(e) => setGroup(e.target.value)} placeholder={tr("그룹 없음")} />
          </Field>
          <p className="hint">
            {tr("ProxyJump로 거치는 서버도 세션으로 함께 만듭니다. 같은 이름의 세션이 있으면 그 세션을 씁니다.")}
          </p>
        </>
      )}
      <div className="modal-buttons">
        <button type="button" className="secondary" onClick={onClose}>
          {tr("취소")}
        </button>
        <button type="button" disabled={busy || selected.size === 0} onClick={submit}>
          {tr("{{n}}개 가져오기", { n: selected.size })}
        </button>
      </div>
    </Modal>
  );
}
