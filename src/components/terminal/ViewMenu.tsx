import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { type LogUsage, defaultLogDir, formatBytes, logUsage, openLogDir } from "../../lib/sessionLog";
import {
  FONT_DEFAULT,
  FONT_MAX,
  FONT_MIN,
  LOG_KEEP_CHOICES,
  type LogFormat,
  SCROLLBACK_CHOICES,
  type TerminalSettings,
  onTerminalSettings,
  terminalSettings,
  updateTerminalSettings,
} from "../../lib/terminalSettings";
import { FONT_CANDIDATES, THEMES, fontFamilyCss, fontInstalled, themeById } from "../../lib/terminalThemes";
import { Combobox } from "../common/Combobox";
import { tr } from "../../lib/i18n";

interface Props {
  onSearch: () => void;
}

/** 탭 줄의 "보기" 메뉴: 테마, 글꼴, 글꼴 크기, 로그 강조, 스크롤백, 자동 재접속, GPU 렌더링, 세션 로그, 찾기. */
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
  const theme = themeById(settings.theme);
  // 이 PC에 있는 글꼴만 고를 수 있게 보여 준다 (메뉴를 열 때 한 번 확인한다).
  const isOpen = open !== null;
  const fonts = useMemo(() => (isOpen ? FONT_CANDIDATES.filter(fontInstalled) : []), [isOpen]);

  return (
    <div className="view-menu" ref={ref}>
      <button
        type="button"
        className={`tab-action ${open ? "on files" : ""}`}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setOpen(open ? null : { top: r.bottom + 4, right: window.innerWidth - r.right });
        }}
        title={tr("보기: 테마, 글꼴, 로그 강조, 자동 재접속, 세션 로그, 찾기")}
        aria-expanded={!!open}
      >
        <span className="view-menu-icon">Aa</span>
      </button>
      {open &&
        createPortal(
          <div className="view-menu-panel" role="dialog" aria-label={tr("보기 설정")} style={open} ref={panelRef}>
            <span className="view-label">{tr("테마")}</span>
            <div className="view-themes" role="radiogroup" aria-label={tr("테마")}>
              {THEMES.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  role="radio"
                  aria-checked={t.id === theme.id}
                  className={`view-theme ${t.id === theme.id ? "on" : ""}`}
                  onClick={() => updateTerminalSettings({ theme: t.id })}
                  title={t.label()}
                >
                  <span
                    className="view-theme-preview"
                    style={{ background: t.colors.background, color: t.colors.foreground, fontFamily: fontFamilyCss(settings.fontFamily) }}
                  >
                    <span>$ ls</span>
                    <span>
                      <span style={{ color: t.highlight.red }}>ERR</span> <span style={{ color: t.highlight.yellow }}>WARN</span>
                    </span>
                    <span className="view-theme-swatches">
                      {[t.colors.red, t.colors.green, t.colors.yellow, t.colors.blue, t.colors.magenta, t.colors.cyan].map((c, i) => (
                        <i key={i} style={{ background: c }} />
                      ))}
                    </span>
                  </span>
                  <span className="view-theme-name">{t.label()}</span>
                </button>
              ))}
            </div>

            <div className="view-row">
              <span>{tr("글꼴")}</span>
              <span className="view-font">
                <Combobox
                  value={settings.fontFamily}
                  onChange={(fontFamily) => updateTerminalSettings({ fontFamily })}
                  options={fonts}
                  placeholder={tr("기본")}
                  emptyLabel={tr("기본 (Cascadia Mono · Consolas · D2Coding)")}
                />
              </span>
            </div>
            <p className="hint view-hint">{tr("이 PC에 있는 고정폭 글꼴을 고르거나 이름을 직접 넣습니다. 그 글꼴에 없는 한글은 기본 글꼴로 그립니다.")}</p>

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
              <span className="view-hl-sample" style={{ background: theme.colors.background }}>
                <span style={{ color: theme.highlight.red }}>ERROR</span> <span style={{ color: theme.highlight.yellow }}>WARN</span>{" "}
                <span style={{ color: theme.highlight.green }}>INFO</span> <span style={{ color: theme.highlight.gray }}>DEBUG</span>
              </span>{" "}
              <span>{tr("로그 수준, 시각, HTTP 5xx·4xx, IP를 색으로 칠합니다. 이미 색이 있는 출력과 vim 같은 전체 화면 프로그램은 그대로 둡니다.")}</span>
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
              {tr("그래픽 카드로 그려서 CPU를 덜 쓰고, 큰 창이나 전체 화면 프로그램을 부드럽게 그립니다. 글자가 깨지거나 화면이 멈추면 끄세요. 쓸 수 없으면 저절로 기본 방식으로 그립니다.")}
            </p>

            <SessionLogSettings settings={settings} />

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

/** 세션 로그: 폴더, 형식, 줄마다 시각, 오래된 로그 지우기, 폴더 용량. */
function SessionLogSettings({ settings }: { settings: TerminalSettings }) {
  const [defaultDir, setDefaultDir] = useState("");
  const [usage, setUsage] = useState<LogUsage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const dir = settings.logDir;

  useEffect(() => {
    defaultLogDir().then(setDefaultDir, () => {});
  }, []);

  // 메뉴를 열 때와 폴더를 바꿀 때 용량을 다시 센다.
  useEffect(() => {
    let current = true;
    setUsage(null);
    logUsage(dir).then(
      (u) => current && setUsage(u),
      () => current && setUsage(null),
    );
    return () => {
      current = false;
    };
  }, [dir]);

  async function chooseDir() {
    setError(null);
    const picked = await openDialog({ directory: true, defaultPath: dir || defaultDir || undefined }).catch(() => null);
    if (typeof picked === "string" && picked) updateTerminalSettings({ logDir: picked });
  }

  const shown = dir || defaultDir;
  return (
    <div className="view-section">
      <span className="view-label">{tr("세션 로그")}</span>
      <p className="hint view-hint">
        {tr("창을 우클릭해 기록을 시작하거나, 세션 설정에서 항상 기록을 켭니다. 서버 출력에 비밀번호나 토큰이 섞여 나오면 그대로 남습니다.")}
      </p>

      <div className="view-log-dir">
        <span className="view-log-path" title={shown}>
          {dir ? shown : tr("기본: {{path}}", { path: shown })}
        </span>
        <button type="button" className="secondary" onClick={chooseDir}>
          {tr("변경")}
        </button>
        {dir && (
          <button type="button" className="secondary" onClick={() => updateTerminalSettings({ logDir: "" })} title={shown}>
            {tr("기본")}
          </button>
        )}
        <button
          type="button"
          className="secondary"
          onClick={() => openLogDir(dir).catch((e) => setError(String(e)))}
        >
          {tr("열기")}
        </button>
      </div>
      <p className="hint view-hint">
        {usage
          ? tr("로그 {{count}}개, {{size}}", { count: usage.files, size: formatBytes(usage.bytes) })
          : tr("용량을 세는 중...")}
      </p>
      {error && <p className="error view-hint">{error}</p>}

      <div className="view-row">
        <span>{tr("형식")}</span>
        <select value={settings.logFormat} onChange={(e) => updateTerminalSettings({ logFormat: e.target.value as LogFormat })}>
          <option value="text">{tr("글자만")}</option>
          <option value="raw">{tr("원본 (색·제어 문자 포함)")}</option>
        </select>
      </div>
      <p className="hint view-hint">
        {settings.logFormat === "text"
          ? tr("색과 제어 문자를 지워 메모장으로 읽기 좋게 남깁니다. vim 같은 전체 화면 프로그램의 화면은 남기지 않습니다.")
          : tr("받은 그대로 남깁니다. cat으로 출력하면 색까지 다시 볼 수 있지만, 파일이 2~5배 커집니다.")}
      </p>

      <label className="checkbox view-row">
        <input
          type="checkbox"
          checked={settings.logTimestamps && settings.logFormat === "text"}
          disabled={settings.logFormat !== "text"}
          onChange={(e) => updateTerminalSettings({ logTimestamps: e.target.checked })}
        />
        {tr("줄마다 시각 붙이기")}
      </label>

      <div className="view-row">
        <span>{tr("오래된 로그 지우기")}</span>
        <select
          value={settings.logKeepDays}
          onChange={(e) => updateTerminalSettings({ logKeepDays: Number(e.target.value) })}
        >
          {LOG_KEEP_CHOICES.map((days) => (
            <option key={days} value={days}>
              {days === 0 ? tr("끔") : tr("{{days}}일 지난 것", { days })}
            </option>
          ))}
        </select>
      </div>
      <p className="hint view-hint">
        {tr("앱을 켤 때 로그 폴더에서 기간이 지난 로그를 지웁니다. 이 앱이 만든 로그 파일만 지우고, 기록 중인 파일은 두고 넘어갑니다.")}
      </p>
    </div>
  );
}
