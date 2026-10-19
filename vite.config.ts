import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
// @ts-expect-error type error without @types/node package
import process from "node:process";
const host = process.env.TAURI_DEV_HOST;

// https://vite.dev/config/
export default defineConfig(() => ({
  plugins: [react()],

  // 편집기(CodeMirror)는 처음 열 때 불러오는데, 개발 서버가 그때 처음 발견해서 다시 묶으면
  // 이미 열린 페이지가 옛 묶음을 요청하다 실패한다(504). 미리 묶어 둔다.
  optimizeDeps: {
    include: [
      "codemirror",
      "@codemirror/commands",
      "@codemirror/language",
      "@codemirror/state",
      "@codemirror/view",
      "@codemirror/theme-one-dark",
      "@codemirror/lang-javascript",
      "@codemirror/lang-python",
      "@codemirror/lang-json",
      "@codemirror/lang-yaml",
      "@codemirror/lang-markdown",
      "@codemirror/lang-html",
      "@codemirror/lang-css",
      "@codemirror/lang-sql",
      "@codemirror/lang-xml",
      "@codemirror/legacy-modes/mode/shell",
      "@codemirror/legacy-modes/mode/toml",
      "@codemirror/legacy-modes/mode/properties",
      "@codemirror/legacy-modes/mode/nginx",
      "@codemirror/legacy-modes/mode/go",
      "@codemirror/legacy-modes/mode/rust",
      "@codemirror/legacy-modes/mode/ruby",
      "@codemirror/legacy-modes/mode/lua",
      "@codemirror/legacy-modes/mode/perl",
      "@codemirror/legacy-modes/mode/dockerfile",
    ],
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
