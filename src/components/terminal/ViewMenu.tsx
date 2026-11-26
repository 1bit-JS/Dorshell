import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import {
  FONT_DEFAULT,
  FONT_MAX,
  FONT_MIN,
  SCROLLBACK_CHOICES,
  type TerminalSettings,
  onTerminalSettings,
  terminalSettings,
  updateTerminalSettings,
} from "../../lib/terminalSettings";
import { tr } from "../../lib/i18n";

interface Props {
  onSearch: () => void;
}

/** 탭 줄의 "보기" 메뉴: 글꼴 크기, 로그 강조, 스크롤백, 자동 재접속, 찾기. */
export function ViewMenu({ onSearch }: Props) {
  /** 열려 있으면 패널 위치 (탭 줄은 가로 스크롤 영역이라 그 밖에 띄운다). */
  const [open, setOpen] = useState<{ top: number; right: number } | null>(null);
  const [settings, setSettings] = useState<TerminalSettings>(terminalSettings);
  const ref = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => onTerminalSettings(setSettings), []);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      const target = e.target as Node;
      if (!ref.current?.contains(target) && !panelRef.current?.contains(target)) setOpen(null);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(null);
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", esc);
    };
  }, [open]);

  const size = settings.fontSize;

  return (
    <div className="view-menu" ref={ref}>
      <button
        type="button"
        className={`tab-action ${open ? "on files" : ""}`}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setOpen(open ? null : { top: r.bottom + 4, right: window.innerWidth - r.right });
        }}
        title={tr("보기: 글꼴 크기, 로그 강조, 자동 재접속, 찾기")}
        aria-expanded={!!open}
      >
        <span className="view-menu-icon">Aa</span>
      </button>
      {open &&
        createPortal(
          <div className="view-menu-panel" role="dialog" aria-label={tr("보기 설정")} style={open} ref={panelRef}>
            <div className="view-row">
              <span>{tr("글꼴 크기")}</span>
              <span className="view-stepper">
                <button
                  type="button"
                  onClick={() => updateTerminalSettings({ fontSize: size - 1 })}
                  disabled={size <= FONT_MIN}
                  title={tr("작게 (Ctrl+-)")}
                >
                  −
                </button>
                <span className="view-value">{size}</span>
                <button
                  type="button"
                  onClick={() => updateTerminalSettings({ fontSize: size + 1 })}
                  disabled={size >= FONT_MAX}
                  title={tr("크게 (Ctrl+=)")}
                >
                  +
                </button>
                <button
                  type="button"
                  className="text-button"
                  onClick={() => updateTerminalSettings({ fontSize: FONT_DEFAULT })}
                  disabled={size === FONT_DEFAULT}
                  title={tr("기본 크기 (Ctrl+0)")}
                >
                  {tr("기본")}
                </button>
              </span>
            </div>
            <p className="hint view-hint">{tr("Ctrl+휠, Ctrl+= / Ctrl+- / Ctrl+0으로도 바꿉니다.")}</p>

            <label className="checkbox view-row">
              <input
                type="checkbox"
                checked={settings.highlight}
                onChange={(e) => updateTerminalSettings({ highlight: e.target.checked })}
              />
              {tr("로그 강조")}
            </label>
            <p className="hint view-hint">
              <span className="hl-red">ERROR</span> <span className="hl-yellow">WARN</span> <span className="hl-green">INFO</span>{" "}
              <span className="hl-gray">DEBUG</span>, <span className="hl-blue">{tr("시각")}</span>, HTTP <span className="hl-red">5xx</span>/
              <span className="hl-yellow">4xx</span>, <span className="hl-purple">IP</span>{tr("를 색으로 칠합니다. 이미 색이 있는 출력과 vim 같은 전체 화면 프로그램은 그대로 둡니다.")}
            </p>

            <div className="view-row">
              <span>{tr("스크롤백")}</span>
              <select
                value={settings.scrollback}
                onChange={(e) => updateTerminalSettings({ scrollback: Number(e.target.value) })}
              >
                {SCROLLBACK_CHOICES.map((n) => (
                  <option key={n} value={n}>
                    {tr("{{value}}줄", { value: n.toLocaleString() })}
                  </option>
                ))}
              </select>
            </div>

            <label className="checkbox view-row">
              <input
                type="checkbox"
                checked={settings.autoReconnect}
                onChange={(e) => updateTerminalSettings({ autoReconnect: e.target.checked })}
              />
              {tr("자동 재접속")}
            </label>
            <p className="hint view-hint">
              {tr("네트워크가 끊기거나 서버가 응답하지 않아 연결이 끊기면 약 5분 동안 다시 연결해 봅니다. exit로 셸을 끝낸 창은 다시 연결하지 않습니다.")}
            </p>

            <label className="checkbox view-row">
              <input type="checkbox" checked={settings.gpu} onChange={(e) => updateTerminalSettings({ gpu: e.target.checked })} />
              {tr("GPU 렌더링")}
            </label>
            <p className="hint view-hint">
              {tr("출력이 많을 때 빠르게 그립니다. 글자가 깨지거나 화면이 멈추면 끄세요. 그래픽 드라이버에 문제가 있으면 저절로 기본 방식으로 그립니다.")}
            </p>

            <button
              type="button"
              className="secondary view-search"
              onClick={() => {
                setOpen(null);
                onSearch();
              }}
            >
              {tr("터미널에서 찾기")}{" "}<kbd>Ctrl+Shift+F</kbd>
            </button>
          </div>,
          // 탭 버튼 영역(sticky)이 따로 쌓임 순서를 만들어 터미널 아래에 깔리므로 body에 띄운다.
          document.body,
        )}
    </div>
  );
}
