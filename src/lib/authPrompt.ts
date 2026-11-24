import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

/** Rust `ssh::interactive::AuthPrompt`와 같은 모양. 서버가 인증 중에 보낸 질문. */
export interface AuthPrompt {
  id: string;
  /** 묻는 서버 (`user@host:port`). */
  label: string;
  name: string;
  instructions: string;
  /** echo가 `false`면 비밀번호처럼 가려서 입력받는다. */
  prompts: { prompt: string; echo: boolean }[];
}

/** 서버가 질문(인증 코드 등)을 보내면 부른다. 접속 중인 창이 어디든 메인 창으로 온다. */
export const onAuthPrompt = (handler: (prompt: AuthPrompt) => void) =>
  listen<AuthPrompt>("ssh-auth-prompt", (e) => handler(e.payload));

/** 질문에 답한다. `null`이면 취소해서 접속을 그만둔다. */
export const answerAuthPrompt = (id: string, answers: string[] | null) =>
  invoke<void>("ssh_auth_answer", { id, answers });
