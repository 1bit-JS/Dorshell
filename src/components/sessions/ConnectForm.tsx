import { type FormEvent, useState } from "react";

import type { ConnectParams } from "../../lib/ssh";

interface Props {
  busy: boolean;
  onConnect: (params: ConnectParams) => void;
}

export function ConnectForm({ busy, onConnect }: Props) {
  const [host, setHost] = useState("");
  const [port, setPort] = useState("22");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");

  const portNumber = Number(port);
  const valid = host.trim() !== "" && username.trim() !== "" && Number.isInteger(portNumber) && portNumber > 0 && portNumber < 65536;

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid || busy) return;
    onConnect({ host: host.trim(), port: portNumber, username: username.trim(), password });
  }

  return (
    <form className="connect-form" onSubmit={submit}>
      <h2>새 연결</h2>
      <div className="field-row">
        <label className="field grow">
          호스트
          <input value={host} onChange={(e) => setHost(e.target.value)} placeholder="example.com" autoFocus />
        </label>
        <label className="field port">
          포트
          <input value={port} onChange={(e) => setPort(e.target.value)} inputMode="numeric" />
        </label>
      </div>
      <label className="field">
        사용자
        <input value={username} onChange={(e) => setUsername(e.target.value)} placeholder="root" />
      </label>
      <label className="field">
        비밀번호
        <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
      </label>
      <button type="submit" disabled={!valid || busy}>
        {busy ? "접속 중..." : "접속"}
      </button>
    </form>
  );
}
