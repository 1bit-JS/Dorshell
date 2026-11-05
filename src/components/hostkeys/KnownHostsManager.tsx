import { useEffect, useState } from "react";

import { type KnownHost, type KnownHostsList, hostLabel, listKnownHosts, removeKnownHost } from "../../lib/hostKeys";
import type { SavedSession } from "../../lib/sessions";
import { Chevron, ShieldIcon } from "../common/icons";
import { Modal } from "../common/Modal";
import { tr } from "../../lib/i18n";

interface Props {
  sessions: SavedSession[];
  onClose: () => void;
}

const entryId = (h: KnownHost) => `${h.host ?? ""}|${h.port}|${h.algorithm}`;

/** 신뢰한 서버 호스트 키 목록. 앱 기록은 지울 수 있고, ~/.ssh/known_hosts는 보기만 한다. */
export function KnownHostsManager({ sessions, onClose }: Props) {
  const [list, setList] = useState<KnownHostsList | null>(null);
  const [query, setQuery] = useState("");
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [showUser, setShowUser] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function reload() {
    try {
      setList(await listKnownHosts());
    } catch (err) {
      setError(String(err));
    }
  }

  useEffect(() => {
    reload();
  }, []);

  async function remove(entry: KnownHost & { host: string }) {
    setError(null);
    try {
      await removeKnownHost(entry);
      setNotice(tr("{{hostLabel}}의 {{algorithm}} 키 기록을 지웠습니다. 다음 접속 때 다시 확인합니다.", { hostLabel: hostLabel(entry.host, entry.port), algorithm: entry.algorithm }));
      setConfirmDelete(null);
      await reload();
    } catch (err) {
      setError(String(err));
    }
  }

  const q = query.trim().toLowerCase();
  const matches = (h: KnownHost) =>
    !q || [h.host ?? "", String(h.port), h.algorithm, h.fingerprint].some((v) => v.toLowerCase().includes(q));
  const sessionsFor = (h: KnownHost) => sessions.filter((s) => s.host === h.host && s.port === h.port);
  const app = list?.app.filter(matches) ?? [];
  const user = list?.user.filter(matches) ?? [];

  return (
    <Modal title={tr("호스트 키")} onClose={onClose} wide>
      <div className="key-manager">
        <p className="hint">
          {tr("접속할 때 서버가 진짜 그 서버인지 확인하는 기록입니다. 서버를 다시 설치해서 키가 바뀌었다면 여기서 기록을 지우고 다시 접속해 새 키를 확인하세요.")}
        </p>
        <input
          className="known-hosts-search"
          placeholder={tr("호스트, 키 종류, 지문 검색")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />

        {notice && (
          <p className="notice" onClick={() => setNotice(null)} title={tr("클릭해서 닫기")}>
            {notice}
          </p>
        )}
        {error && (
          <p className="error" onClick={() => setError(null)} title={tr("클릭해서 닫기")}>
            {error}
          </p>
        )}

        {list && list.app.length === 0 ? (
          <div className="key-empty">
            <ShieldIcon size={28} />
            <p>{tr("앱에서 신뢰한 호스트 키가 없습니다.")}</p>
            <p className="hint">{tr("처음 접속하는 서버의 지문을 확인하고 신뢰하면 여기에 기록됩니다.")}</p>
          </div>
        ) : (
          <ul className="key-list">
            {app.map((h) => {
              const id = entryId(h);
              const used = sessionsFor(h);
              return (
                <li key={id} className="key-card known-host">
                  <div className="key-card-head">
                    <span className="key-card-icon host">
                      <ShieldIcon size={16} />
                    </span>
                    <span className="key-name">{h.host ? hostLabel(h.host, h.port) : tr("(해시된 호스트)")}</span>
                    <span className="badge">{h.algorithm}</span>
                    <span className="known-host-actions">
                      {confirmDelete === id ? (
                        <>
                          <button type="button" className="danger" onClick={() => remove({ ...h, host: h.host! })}>
                            {tr("지우기")}
                          </button>
                          <button type="button" className="secondary" onClick={() => setConfirmDelete(null)}>
                            {tr("취소")}
                          </button>
                        </>
                      ) : (
                        h.host && (
                          <button type="button" className="secondary" onClick={() => setConfirmDelete(id)}>
                            {tr("기록 지우기")}
                          </button>
                        )
                      )}
                    </span>
                  </div>
                  <div className="key-meta">
                    <span className="mono" title={tr("SHA-256 지문")}>
                      {h.fingerprint}
                    </span>
                  </div>
                  {used.length > 0 && (
                    <div className="key-usage">
                      <span>
                        {tr("이 서버의 세션:")}{" "}
                        {used.map((s) => (
                          <span key={s.id} className="chip">
                            {s.name}
                          </span>
                        ))}
                      </span>
                    </div>
                  )}
                </li>
              );
            })}
            {list && app.length === 0 && <li className="hint">{tr("검색 결과가 없습니다.")}</li>}
          </ul>
        )}

        {list && list.user.length > 0 && (
          <section className="known-hosts-user">
            <button type="button" className="section-toggle" onClick={() => setShowUser(!showUser)} aria-expanded={showUser}>
              <Chevron open={showUser} />
              ~/.ssh/known_hosts
              <span className="session-group-count">{list.user.length}</span>
            </button>
            {showUser && (
              <>
                <p className="hint">
                  {tr("OpenSSH가 쓰는 파일이라 읽기만 합니다{{value}}. 여기 있는 키도 접속할 때 확인에 씁니다.", { value: list.userPath ? ` (${list.userPath})` : "" })}
                </p>
                <table className="known-hosts-table">
                  <tbody>
                    {user.map((h, i) => (
                      <tr key={`${entryId(h)}-${i}`}>
                        <td>{h.host ? hostLabel(h.host, h.port) : <span className="hint">{tr("(해시된 호스트)")}</span>}</td>
                        <td>{h.algorithm}</td>
                        <td className="mono">{h.fingerprint}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
          </section>
        )}
      </div>
    </Modal>
  );
}
