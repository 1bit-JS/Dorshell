import { type KeyboardEvent, useId, useRef, useState } from "react";

import { isComposing } from "../../lib/ime";
import { tr } from "../../lib/i18n";

interface Props {
  value: string;
  onChange: (value: string) => void;
  /** 고를 수 있는 값. 목록에 없는 값도 직접 입력할 수 있다. */
  options: string[];
  placeholder?: string;
  /** 비우기 항목에 보일 이름 (예: "그룹 없음"). 없으면 비우기 항목을 두지 않는다. */
  emptyLabel?: string;
  /** 목록에 없는 값을 입력했을 때 안내 (예: v => `새 그룹 "${v}"`). */
  newLabel?: (value: string) => string;
  autoFocus?: boolean;
}

interface Item {
  value: string;
  label: string;
  kind: "empty" | "option" | "new";
}

/** 직접 입력도 되는 드롭다운. 브라우저 기본 datalist 대신 앱 테마에 맞춰 그린다. */
export function Combobox({ value, onChange, options, placeholder, emptyLabel, newLabel, autoFocus }: Props) {
  const [open, setOpen] = useState(false);
  // 입력해서 연 경우에만 목록을 거른다. 클릭으로 열면 전체를 보여 준다.
  const [filtering, setFiltering] = useState(false);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();

  const query = value.trim();
  const shown = filtering && query ? options.filter((o) => o.toLowerCase().includes(query.toLowerCase())) : options;
  const items: Item[] = [
    ...(emptyLabel && value ? [{ value: "", label: emptyLabel, kind: "empty" as const }] : []),
    ...shown.map((o) => ({ value: o, label: o, kind: "option" as const })),
    ...(newLabel && query && !options.includes(query) ? [{ value: query, label: newLabel(query), kind: "new" as const }] : []),
  ];

  function show(filter: boolean) {
    setFiltering(filter);
    setOpen(true);
    const selected = items.findIndex((i) => i.kind === "option" && i.value === value);
    setActive(Math.max(0, filter ? 0 : selected));
  }

  function choose(item: Item) {
    onChange(item.value);
    setOpen(false);
    inputRef.current?.focus();
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (isComposing(e)) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) return show(false);
      const step = e.key === "ArrowDown" ? 1 : -1;
      setActive((a) => (items.length ? (a + step + items.length) % items.length : 0));
    } else if (e.key === "Enter" && open && items[active]) {
      e.preventDefault();
      choose(items[active]);
    } else if (e.key === "Escape" && open) {
      // 모달까지 닫히지 않게 목록만 닫는다.
      e.stopPropagation();
      e.nativeEvent.stopImmediatePropagation();
      setOpen(false);
    }
  }

  return (
    <div className={`combobox ${open ? "open" : ""}`}>
      <input
        ref={inputRef}
        value={value}
        placeholder={placeholder}
        autoFocus={autoFocus}
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        onChange={(e) => {
          onChange(e.target.value);
          show(true);
        }}
        onClick={() => !open && show(false)}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
      />
      <button
        type="button"
        className="combobox-toggle"
        tabIndex={-1}
        aria-label={tr("목록 열기")}
        // 버튼을 눌러도 입력란의 포커스가 빠지지 않게 한다.
        onMouseDown={(e) => {
          e.preventDefault();
          inputRef.current?.focus();
          if (open) setOpen(false);
          else show(false);
        }}
      >
        <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
          <path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && items.length > 0 && (
        <ul className="combobox-list" id={listId} role="listbox">
          {items.map((item, i) => (
            <li
              key={`${item.kind}:${item.value}`}
              role="option"
              aria-selected={item.kind === "option" && item.value === value}
              className={`combobox-item ${item.kind} ${i === active ? "active" : ""}`}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setActive(i)}
              onClick={() => choose(item)}
            >
              <span className="combobox-check" aria-hidden="true">
                {item.kind === "option" && item.value === value ? "✓" : ""}
              </span>
              {item.label}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
