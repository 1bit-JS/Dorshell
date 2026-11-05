import { invoke } from "@tauri-apps/api/core";
import { Fragment, type ReactNode, createElement } from "react";

import en from "../locales/en.json";

/**
 * 화면 문구 번역. 한국어 문구 자체가 키이고, 번역은 `locales/en.json`에 한국어 → 영어로 적는다.
 * 백엔드(`src-tauri/src/i18n.rs`)도 같은 파일을 쓴다. 문구를 고치면 `pnpm check:i18n`이 빠진 번역을 알려 준다.
 */

export type Language = "ko" | "en";

type Entry = string | { one: string; other: string };
type Vars = Record<string, unknown>;

const KEY = "app.language";
const listeners = new Set<() => void>();

function isLanguage(value: string | null): value is Language {
  return value === "ko" || value === "en";
}

function initialLanguage(): Language {
  const saved = localStorage.getItem(KEY);
  if (isLanguage(saved)) return saved;
  return navigator.language.toLowerCase().startsWith("ko") ? "ko" : "en";
}

let current = initialLanguage();

function apply() {
  document.documentElement.lang = current;
  // 오류 문구는 백엔드가 만든다.
  void invoke("set_language", { language: current }).catch(() => {});
}
apply();

export function language(): Language {
  return current;
}

export function setLanguage(next: Language) {
  if (next === current) return;
  localStorage.setItem(KEY, next);
  current = next;
  apply();
  listeners.forEach((l) => l());
}

export function onLanguage(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// 앱 밖으로 띄운 창도 같은 언어를 쓴다. `storage`는 다른 창에서 바꿨을 때만 온다.
window.addEventListener("storage", (e) => {
  if (e.key !== KEY || !isLanguage(e.newValue) || e.newValue === current) return;
  current = e.newValue;
  document.documentElement.lang = current;
  listeners.forEach((l) => l());
});

function template(key: string, vars?: Vars): string {
  if (current === "ko") return key;
  const entry = (en as Record<string, Entry>)[key];
  if (entry === undefined) return key;
  if (typeof entry === "string") return entry;
  return vars?.count === 1 ? entry.one : entry.other;
}

function fill(text: string, vars?: Vars): string {
  // 한 번에 바꿔서, 값 안에 `{{...}}`가 있어도 다시 해석하지 않는다.
  return vars ? text.replace(/\{\{(\w+)\}\}/g, (all, name) => (name in vars ? String(vars[name]) : all)) : text;
}

/** 문구를 지금 언어로 바꾼다. 값은 `{{이름}}` 자리에 넣고, `count`가 있으면 단수·복수를 고른다. */
export function tr(key: string, vars?: Vars): string {
  return fill(template(key, vars), vars);
}

/**
 * 문장 가운데에 강조나 코드가 있는 문구. 조각으로 나누면 영어 어순을 맞출 수 없어 한 문장으로 번역한다.
 * 문구의 `<b>…</b>`는 strong, `<c>…</c>`는 code가 된다. 값을 넣기 전에 나누므로 값에 든 꺾쇠는 그냥 글자다.
 */
export function trRich(key: string, vars?: Vars): ReactNode {
  const parts = template(key, vars).split(/(<b>.*?<\/b>|<c>.*?<\/c>)/);
  return createElement(
    Fragment,
    null,
    ...parts.map((part) => {
      const tag = /^<(b|c)>(.*)<\/\1>$/.exec(part);
      if (!tag) return fill(part, vars);
      return createElement(tag[1] === "b" ? "strong" : "code", null, fill(tag[2], vars));
    }),
  );
}
