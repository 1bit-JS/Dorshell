//! keyboard-interactive 인증에서 서버가 묻는 질문(인증 코드 등)을 사용자에게 보여 주고 답을 받는다.

use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex};

use serde::Serialize;
use tokio::sync::oneshot;

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PromptField {
    pub prompt: String,
    /// 입력한 글자를 보여 줘도 되는지 (인증 코드 등). `false`면 비밀번호처럼 가린다.
    pub echo: bool,
}

/// 서버가 보낸 질문 한 묶음.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AuthPrompt {
    pub id: String,
    /// 묻는 서버 (`user@host:port`).
    pub label: String,
    pub name: String,
    pub instructions: String,
    pub prompts: Vec<PromptField>,
}

pub type PromptFuture = Pin<Box<dyn Future<Output = Option<Vec<String>>> + Send>>;

/// 질문을 사용자에게 보여 주고 답을 기다린다. `None`이면 사용자가 취소했다.
pub type Prompter = Arc<dyn Fn(AuthPrompt) -> PromptFuture + Send + Sync>;

type Waiting = Arc<Mutex<HashMap<String, oneshot::Sender<Option<Vec<String>>>>>>;

/// 답을 기다리는 질문들.
#[derive(Default, Clone)]
pub struct PendingPrompts(Waiting);

impl PendingPrompts {
    /// `notify`로 질문을 알리고 [`answer`](Self::answer)로 온 답을 기다리는 [`Prompter`].
    pub fn prompter(&self, notify: impl Fn(&AuthPrompt) -> anyhow::Result<()> + Send + Sync + 'static) -> Prompter {
        let waiting = self.0.clone();
        Arc::new(move |prompt| {
            let (tx, rx) = oneshot::channel();
            waiting.lock().unwrap().insert(prompt.id.clone(), tx);
            // 접속을 그만두면(future가 버려지면) 기다리던 자리도 지운다.
            let guard = Forget {
                waiting: waiting.clone(),
                id: prompt.id.clone(),
            };
            let notified = notify(&prompt);
            Box::pin(async move {
                let _guard = guard;
                if notified.is_err() {
                    return None;
                }
                rx.await.ok().flatten()
            })
        })
    }

    /// 질문에 답한다. `None`은 취소. 기다리는 질문이 없으면 `false`.
    pub fn answer(&self, id: &str, answers: Option<Vec<String>>) -> bool {
        let sender = self.0.lock().unwrap().remove(id);
        sender.is_some_and(|tx| tx.send(answers).is_ok())
    }
}

struct Forget {
    waiting: Waiting,
    id: String,
}

impl Drop for Forget {
    fn drop(&mut self) {
        self.waiting.lock().unwrap().remove(&self.id);
    }
}

/// 비밀번호를 묻는 질문인지. 세션에 저장한 비밀번호로 대신 답한다.
pub fn is_password_prompt(prompt: &str) -> bool {
    let lower = prompt.to_lowercase();
    // 서버가 보내는 문구라 번역하지 않는다.
    let asks_password = ["password", "비밀번호", "암호"] // i18n-ignore
        .iter()
        .any(|w| lower.contains(w));
    let asks_new = ["new ", "retype", "새 "] // i18n-ignore
        .iter()
        .any(|w| lower.contains(w));
    asks_password && !asks_new
}
