import { open } from "@tauri-apps/plugin-dialog";
import { useEffect, useState } from "react";

import { tr } from "../../lib/i18n";
import {
  type ImportSource,
  type PuttyListing,
  type SshConfigImportReport,
  type SshConfigListing,
  importPutty,
  importSshConfig,
  readPutty,
  readSshConfig,
} from "../../lib/sshConfig";
import { tunnelSummary } from "../../lib/tunnels";
import { Field } from "../common/Field";
import { Modal } from "../common/Modal";
import { KeyAccessNotice } from "./KeyAccessNotice";

interface Props {
  source: ImportSource;
  onImported: () => void;
  onClose: () => void;
}

const DEFAULT_GROUP: Record<ImportSource, string> = { sshConfig: "ssh config", putty: "PuTTY" };

/**
 * 다른 곳에 저장된 접속 정보를 골라 세션으로 가져온다.
 * OpenSSH 설정 파일(`~/.ssh/config`)의 호스트, 또는 PuTTY(KiTTY 포함)에 저장된 세션.
 */
export function SshConfigImport({ source, onImported, onClose }: Props) {
  const putty = source === "putty";
  const title = putty ? tr("PuTTY 세션 가져오기") : tr("SSH 설정 가져오기");
  const [listing, setListing] = useState<SshConfigListing | null>(null);
  /** PuTTY에서 가져올 수 없는 세션 (SSH가 아님 등). */
  const [skipped, setSkipped] = useState<PuttyListing["skipped"]>([]);
  /** 경로 입력란. 읽은 뒤에는 실제로 읽은 경로로 바뀐다. */
  const [path, setPath] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  /** 키 파일이 없는 호스트에 다시 고른 키 (이름 → 경로). */
  const [keys, setKeys] = useState<Record<string, string>>({});
  const [group, setGroup] = useState(DEFAULT_GROUP[source]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<SshConfigImportReport | null>(null);

  async function load(path: string | null) {
    setError(null);
    try {
      let next: SshConfigListing;
      if (putty) {
        const read = await readPutty();
        next = { path: "", exists: read.found, hosts: read.hosts, warnings: [] };
        setSkipped(read.skipped);
      } else {
        next = await readSshConfig(path);
      }
      setListing(next);
      setPath(next.path);
      setKeys({});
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
      // 목록 순서대로 가져온다.
      const aliases = listing.hosts.filter((h) => selected.has(h.alias)).map((h) => h.alias);
      const groupName = group.trim() || null;
      setReport(
        putty
          ? await importPutty(aliases, groupName, keys)
          : await importSshConfig(listing.path, aliases, groupName, keys),
      );
      onImported();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  /** 옮겨진 키 파일을 다시 고른다. 고르면 그 호스트도 가져올 목록에 넣는다. */
  async function pickKey(alias: string) {
    const picked = await open({
      title: tr("개인키 파일 선택"),
      filters: [
        { name: tr("개인키"), extensions: ["pem", "key", "ppk"] },
        { name: tr("모든 파일"), extensions: ["*"] },
      ],
    });
    if (typeof picked !== "string") return;
    setKeys((prev) => ({ ...prev, [alias]: picked }));
    toggle(alias, true);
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
      <Modal title={title} onClose={onClose}>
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
    <Modal title={title} onClose={onClose} wide>
      {!putty && (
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
      )}
      {error && <div className="error">{error}</div>}
      {putty && <p className="hint">{tr("이 PC의 PuTTY와 KiTTY에 저장된 세션을 읽었습니다.")}</p>}
      {listing && !listing.exists && (
        <p className="hint">
          {putty ? tr("PuTTY에 저장된 세션이 없습니다.") : tr("설정 파일이 없습니다. 다른 파일을 고르세요.")}
        </p>
      )}
      {putty && listing?.exists && hosts.length === 0 && <p className="hint">{tr("가져올 수 있는 SSH 세션이 없습니다.")}</p>}
      {!putty && listing?.exists && hosts.length === 0 && (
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
                  {keys[h.alias] ? (
                    <span>{tr("키: {{path}}", { path: keys[h.alias] })}</span>
                  ) : (
                    h.identityFile && (
                      <span className={h.keyMissing ? "ssh-config-missing" : undefined}>
                        {tr("키: {{path}}", { path: h.identityFile })}
                      </span>
                    )
                  )}
                  {keys[h.alias] ? (
                    <KeyAccessNotice path={keys[h.alias]} />
                  ) : (
                    h.keyDenied && <KeyAccessNotice path={h.identityFile ?? ""} />
                  )}
                  {h.keyMissing && !h.exists && (
                    <span className="ssh-config-key-fix">
                      {!keys[h.alias] && (
                        <span className="ssh-config-warning">
                          {tr("키 파일이 없습니다. 다시 고르지 않으면 비밀번호 인증으로 만듭니다.")}
                        </span>
                      )}
                      <button type="button" className="link-button" onClick={() => void pickKey(h.alias)}>
                        {keys[h.alias] ? tr("다른 키 고르기...") : tr("키 파일 고르기...")}
                      </button>
                    </span>
                  )}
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
            {putty
              ? tr("SSH 프록시로 거치는 서버도 점프 서버 세션으로 함께 만듭니다. 같은 이름의 세션이 있으면 그 세션을 씁니다.")
              : tr("ProxyJump로 거치는 서버도 세션으로 함께 만듭니다. 같은 이름의 세션이 있으면 그 세션을 씁니다.")}
          </p>
        </>
      )}
      {skipped.length > 0 && (
        <details className="ssh-config-skipped">
          <summary>{tr("가져올 수 없는 세션 {{count}}개", { count: skipped.length })}</summary>
          <ul className="ssh-config-warnings">
            {skipped.map((s, i) => (
              <li key={i}>
                {s.name}: {s.reason}
              </li>
            ))}
          </ul>
        </details>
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
