import { open } from "@tauri-apps/plugin-dialog";
import { useState } from "react";

import type { KeyInfo } from "../../lib/keys";
import { KeyAccessNotice } from "./KeyAccessNotice";
import { tr } from "../../lib/i18n";

interface Props {
  value: string;
  onChange: (path: string) => void;
  /** 키 관리에 등록된 키. 있으면 목록에서 고를 수 있다. */
  keys?: KeyInfo[];
}

/** 개인키 파일 경로 입력 + 등록된 키 목록 + 파일 선택 버튼. */
export function KeyFileInput({ value, onChange, keys = [] }: Props) {
  const [listOpen, setListOpen] = useState(false);
  const selected = keys.find((k) => k.path === value);

  async function pick() {
    const path = await open({
      title: tr("개인키 파일 선택"),
      filters: [
        { name: tr("개인키"), extensions: ["pem", "key", "ppk"] },
        { name: tr("모든 파일"), extensions: ["*"] },
      ],
    });
    if (typeof path === "string") onChange(path);
  }

  return (
    <div className="field">
      {tr("개인키")}
      <div className="file-picker">
        <div className="key-select">
          <input
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onBlur={() => setListOpen(false)}
            placeholder={keys.length > 0 ? tr("목록에서 고르거나 파일을 찾으세요") : "C:\\keys\\server.pem"}
            title={value}
          />
          {keys.length > 0 && (
            <button
              type="button"
              className="combobox-toggle"
              aria-label={tr("등록된 키 목록")}
              title={tr("등록된 키 목록")}
              onMouseDown={(e) => {
                e.preventDefault();
                setListOpen((o) => !o);
              }}
            >
              <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
                <path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          )}
          {listOpen && (
            <ul className="combobox-list" role="listbox">
              {keys.map((k) => (
                <li
                  key={k.id}
                  role="option"
                  aria-selected={k.path === value}
                  className={`combobox-item key-option ${k.path === value ? "active" : ""}`}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    onChange(k.path);
                    setListOpen(false);
                  }}
                >
                  <span className="combobox-check" aria-hidden="true">
                    {k.path === value ? "✓" : ""}
                  </span>
                  <span className="key-option-name">{k.name}</span>
                  <span className="hint">
                    {k.algorithm}
                    {k.encrypted ? tr(" · 패스프레이즈") : ""}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
        <button type="button" onClick={pick}>
          {tr("찾기")}
        </button>
      </div>
      {selected && (
        <span className="hint">
          {tr("등록된 키: {{name}} ({{algorithm}})", { name: selected.name, algorithm: selected.algorithm })}
        </span>
      )}
      <KeyAccessNotice path={value} />
    </div>
  );
}
