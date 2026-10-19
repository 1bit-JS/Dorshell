import { indentWithTab } from "@codemirror/commands";
import { type LanguageSupport, StreamLanguage, type StreamParser } from "@codemirror/language";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import { oneDark } from "@codemirror/theme-one-dark";
import { EditorView, keymap } from "@codemirror/view";
import { basicSetup } from "codemirror";
import { useEffect, useRef } from "react";

interface Props {
  /** 처음 내용. 바꿔도 다시 그리지 않는다 (편집기를 새로 만들려면 key를 바꾼다). */
  initial: string;
  /** 언어를 고르는 데 쓴다 (확장자, 셰뱅). */
  fileName: string;
  onChange: (content: string) => void;
  onSave: () => void;
  /** 처음에 포커스를 줄지. */
  autoFocus?: boolean;
  /** 편집기를 다 만들면 불린다. 내용을 바로 읽거나 넣을 때 쓴다. */
  onReady?: (view: EditorView) => void;
}

type Loader = () => Promise<LanguageSupport | StreamLanguage<unknown> | Extension>;

const legacy = (load: () => Promise<StreamParser<unknown>>): Loader => async () => StreamLanguage.define(await load());

/** 확장자 → 언어. 필요할 때만 불러온다. */
const BY_EXTENSION: Record<string, Loader> = {
  js: async () => (await import("@codemirror/lang-javascript")).javascript(),
  mjs: async () => (await import("@codemirror/lang-javascript")).javascript(),
  cjs: async () => (await import("@codemirror/lang-javascript")).javascript(),
  jsx: async () => (await import("@codemirror/lang-javascript")).javascript({ jsx: true }),
  ts: async () => (await import("@codemirror/lang-javascript")).javascript({ typescript: true }),
  tsx: async () => (await import("@codemirror/lang-javascript")).javascript({ typescript: true, jsx: true }),
  py: async () => (await import("@codemirror/lang-python")).python(),
  json: async () => (await import("@codemirror/lang-json")).json(),
  yml: async () => (await import("@codemirror/lang-yaml")).yaml(),
  yaml: async () => (await import("@codemirror/lang-yaml")).yaml(),
  md: async () => (await import("@codemirror/lang-markdown")).markdown(),
  html: async () => (await import("@codemirror/lang-html")).html(),
  htm: async () => (await import("@codemirror/lang-html")).html(),
  css: async () => (await import("@codemirror/lang-css")).css(),
  scss: async () => (await import("@codemirror/lang-css")).css(),
  sql: async () => (await import("@codemirror/lang-sql")).sql(),
  xml: async () => (await import("@codemirror/lang-xml")).xml(),
  svg: async () => (await import("@codemirror/lang-xml")).xml(),
  sh: legacy(async () => (await import("@codemirror/legacy-modes/mode/shell")).shell),
  bash: legacy(async () => (await import("@codemirror/legacy-modes/mode/shell")).shell),
  zsh: legacy(async () => (await import("@codemirror/legacy-modes/mode/shell")).shell),
  env: legacy(async () => (await import("@codemirror/legacy-modes/mode/shell")).shell),
  toml: legacy(async () => (await import("@codemirror/legacy-modes/mode/toml")).toml),
  ini: legacy(async () => (await import("@codemirror/legacy-modes/mode/properties")).properties),
  cfg: legacy(async () => (await import("@codemirror/legacy-modes/mode/properties")).properties),
  properties: legacy(async () => (await import("@codemirror/legacy-modes/mode/properties")).properties),
  conf: legacy(async () => (await import("@codemirror/legacy-modes/mode/nginx")).nginx),
  go: legacy(async () => (await import("@codemirror/legacy-modes/mode/go")).go),
  rs: legacy(async () => (await import("@codemirror/legacy-modes/mode/rust")).rust),
  rb: legacy(async () => (await import("@codemirror/legacy-modes/mode/ruby")).ruby),
  lua: legacy(async () => (await import("@codemirror/legacy-modes/mode/lua")).lua),
  pl: legacy(async () => (await import("@codemirror/legacy-modes/mode/perl")).perl),
};

/** 확장자가 없는 이름. */
const BY_NAME: Record<string, Loader> = {
  dockerfile: legacy(async () => (await import("@codemirror/legacy-modes/mode/dockerfile")).dockerFile),
  ".bashrc": BY_EXTENSION.sh,
  ".bash_profile": BY_EXTENSION.sh,
  ".profile": BY_EXTENSION.sh,
  ".zshrc": BY_EXTENSION.sh,
  ".env": BY_EXTENSION.sh,
  makefile: legacy(async () => (await import("@codemirror/legacy-modes/mode/shell")).shell),
};

function languageFor(fileName: string, firstLine: string): Loader | null {
  const name = fileName.toLowerCase();
  if (BY_NAME[name]) return BY_NAME[name];
  const dot = name.lastIndexOf(".");
  if (dot > 0 && BY_EXTENSION[name.slice(dot + 1)]) return BY_EXTENSION[name.slice(dot + 1)];
  // 확장자가 없는 스크립트: 셰뱅으로 고른다.
  if (/^#!.*\b(ba|z|k)?sh\b/.test(firstLine)) return BY_EXTENSION.sh;
  if (/^#!.*python/.test(firstLine)) return BY_EXTENSION.py;
  if (/^#!.*node/.test(firstLine)) return BY_EXTENSION.js;
  return null;
}

const theme = EditorView.theme({
  "&": { height: "100%", fontSize: "13px" },
  ".cm-scroller": { fontFamily: '"Cascadia Mono", Consolas, "D2Coding", monospace' },
});

/** CodeMirror 편집기. 줄 번호, 문법 강조, 찾기(Ctrl+F), 바꾸기, 여러 줄 편집, Tab 들여쓰기, Ctrl+S 저장. */
export function CodeEditor({ initial, fileName, onChange, onSave, autoFocus, onReady }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const language = useRef(new Compartment());
  const callbacks = useRef({ onChange, onSave });
  callbacks.current = { onChange, onSave };

  useEffect(() => {
    const editor = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: initial,
        extensions: [
          basicSetup,
          keymap.of([
            indentWithTab,
            {
              key: "Mod-s",
              preventDefault: true,
              run: () => {
                callbacks.current.onSave();
                return true;
              },
            },
          ]),
          oneDark,
          theme,
          language.current.of([]),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) callbacks.current.onChange(u.state.doc.toString());
          }),
        ],
      }),
    });
    view.current = editor;
    if (autoFocus) editor.focus();
    onReady?.(editor);
    return () => {
      editor.destroy();
      view.current = null;
    };
    // 편집기는 처음 한 번만 만든다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 파일 이름이 바뀌면(새 파일 이름 입력) 언어를 다시 고른다.
  useEffect(() => {
    let cancelled = false;
    const firstLine = view.current?.state.doc.line(1).text ?? "";
    const load = languageFor(fileName, firstLine);
    (load ? load() : Promise.resolve([])).then((ext) => {
      if (!cancelled) view.current?.dispatch({ effects: language.current.reconfigure(ext) });
    });
    return () => {
      cancelled = true;
    };
  }, [fileName]);

  return <div className="code-editor" ref={host} />;
}
