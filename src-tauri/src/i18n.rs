//! 백엔드가 만드는 문구(주로 오류)의 번역. 프런트엔드와 같은 `src/locales/en.json`을 쓴다.
//! 한국어 문구 자체가 키이고, 언어는 프런트엔드가 `set_language`로 알려 준다.

use std::collections::HashMap;
use std::fmt::Display;
use std::sync::OnceLock;
use std::sync::atomic::{AtomicBool, Ordering};

#[derive(serde::Deserialize)]
#[serde(untagged)]
enum Entry {
    Text(String),
    Plural { one: String, other: String },
}

static ENGLISH: AtomicBool = AtomicBool::new(false);

fn english() -> &'static HashMap<String, Entry> {
    static TABLE: OnceLock<HashMap<String, Entry>> = OnceLock::new();
    TABLE.get_or_init(|| {
        serde_json::from_str(include_str!("../../src/locales/en.json")).expect("en.json 형식 오류")
    })
}

#[tauri::command]
pub fn set_language(language: String) {
    ENGLISH.store(language == "en", Ordering::Relaxed);
}

fn lookup<'a>(key: &'a str, english_on: bool, vars: &[(&str, &dyn Display)]) -> &'a str {
    if !english_on {
        return key;
    }
    match english().get(key) {
        Some(Entry::Text(text)) => text,
        Some(Entry::Plural { one, other }) => {
            let single = vars
                .iter()
                .any(|(name, value)| *name == "count" && value.to_string() == "1");
            if single { one } else { other }
        }
        None => key,
    }
}

/// `{{이름}}` 자리에 값을 넣는다. 값 안의 `{{...}}`는 다시 해석하지 않는다.
fn fill(template: &str, vars: &[(&str, &dyn Display)]) -> String {
    let mut out = String::with_capacity(template.len());
    let mut rest = template;
    while let Some(start) = rest.find("{{") {
        let Some(len) = rest[start..].find("}}") else {
            break;
        };
        out.push_str(&rest[..start]);
        let name = &rest[start + 2..start + len];
        match vars.iter().find(|(n, _)| *n == name) {
            Some((_, value)) => out.push_str(&value.to_string()),
            None => out.push_str(&rest[start..start + len + 2]),
        }
        rest = &rest[start + len + 2..];
    }
    out.push_str(rest);
    out
}

pub fn translate(key: &str, vars: &[(&str, &dyn Display)]) -> String {
    fill(lookup(key, ENGLISH.load(Ordering::Relaxed), vars), vars)
}

/// `tr!("{{path}}을(를) 찾을 수 없습니다", path = path)`
macro_rules! tr {
    ($key:literal $(, $name:ident = $value:expr)* $(,)?) => {
        $crate::i18n::translate($key, &[$((stringify!($name), &$value as &dyn std::fmt::Display)),*])
    };
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn korean_is_the_key_and_values_are_filled_once() {
        let vars: &[(&str, &dyn Display)] = &[("a", &"{{b}}"), ("b", &1)];
        assert_eq!(fill(lookup("{{a}}와 {{b}}", false, vars), vars), "{{b}}와 1");
    }

    #[test]
    fn english_table_loads_and_falls_back_to_the_key() {
        assert_eq!(lookup("없는 문구", true, &[]), "없는 문구");
        assert_eq!(
            lookup("세션이 존재하지 않습니다", true, &[]),
            "The session does not exist"
        );
    }
}
