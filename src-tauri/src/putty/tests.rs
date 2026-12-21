use super::*;
use crate::ssh_config::import;
use crate::storage::{AuthType, Store};

fn values(pairs: &[(&str, Value)]) -> RawValues {
    pairs.iter().map(|(k, v)| (k.to_string(), v.clone())).collect()
}

fn s(v: &str) -> Value {
    Value::Str(v.to_string())
}

fn ssh(host: &str, user: &str) -> RawValues {
    values(&[("Protocol", s("ssh")), ("HostName", s(host)), ("UserName", s(user)), ("PortNumber", Value::Dword(22))])
}

#[test]
fn decodes_session_names() {
    assert_eq!(decode_name("web%20server"), "web server");
    assert_eq!(decode_name("100%25%20done"), "100% done");
    assert_eq!(decode_name("plain.name"), "plain.name");
    // UTF-8 바이트로 적힌 이름
    assert_eq!(decode_name("%EC%84%9C%EB%B2%84"), "서버");
    // 끝이 잘린 %는 그대로 둔다.
    assert_eq!(decode_name("a%2"), "a%2");
    assert_eq!(decode_name("a%zz"), "a%zz");
}

#[test]
fn parses_port_forwardings() {
    let (tunnels, bad) = parse_forwardings("L8080=localhost:80,4R2222=127.0.0.1:22,D1080,L127.0.0.1:5432=db.internal:5432,6D1081,X1=y,L9=noport");
    let summary: Vec<(TunnelKind, &str, u16, &str, u16)> = tunnels
        .iter()
        .map(|t| (t.kind, t.bind_host.as_str(), t.bind_port, t.dest_host.as_str(), t.dest_port))
        .collect();
    assert_eq!(
        summary,
        [
            (TunnelKind::Local, "", 8080, "localhost", 80),
            (TunnelKind::Remote, "", 2222, "127.0.0.1", 22),
            (TunnelKind::Dynamic, "", 1080, "", 0),
            (TunnelKind::Local, "127.0.0.1", 5432, "db.internal", 5432),
            (TunnelKind::Dynamic, "", 1081, "", 0),
        ]
    );
    assert_eq!(bad, ["X1=y", "L9=noport"]);
    assert_eq!(parse_forwardings(""), (Vec::new(), Vec::new()));
}

#[test]
fn converts_sessions_and_skips_others() {
    let mut full = ssh("app.example.com", "deploy");
    full.insert("PortNumber".into(), Value::Dword(2222));
    full.insert("PublicKeyFile".into(), s(r"C:\keys\deploy.ppk"));
    full.insert("AgentFwd".into(), Value::Dword(1));
    full.insert("PortForwardings".into(), s("L8080=localhost:80"));
    let raw = vec![
        ("Default%20Settings".to_string(), values(&[("Protocol", s("ssh"))])),
        ("app%20server".to_string(), full),
        ("telnet-box".to_string(), values(&[("Protocol", s("telnet")), ("HostName", s("old.example"))])),
        ("empty".to_string(), values(&[("Protocol", s("ssh"))])),
        ("inline".to_string(), values(&[("HostName", s("root@inline.example"))])),
        ("socks".to_string(), {
            let mut v = ssh("socks.example", "me");
            v.insert("ProxyMethod".into(), Value::Dword(2));
            v
        }),
    ];
    let sessions = Sessions::from_raw(raw);
    let names: Vec<&str> = sessions.hosts.iter().map(|h| h.alias.as_str()).collect();
    assert_eq!(names, ["app server", "inline", "socks"]);

    let app = &sessions.hosts[0];
    assert_eq!((app.host.as_str(), app.port, app.user.as_deref()), ("app.example.com", 2222, Some("deploy")));
    assert_eq!(app.identity_file.as_deref(), Some(r"C:\keys\deploy.ppk"));
    assert!(app.forward_agent);
    assert_eq!(app.tunnels.len(), 1);
    assert!(app.warnings.is_empty());

    // 호스트 칸의 user@host를 나눈다. Protocol이 없으면 SSH로 본다.
    let inline = &sessions.hosts[1];
    assert_eq!((inline.host.as_str(), inline.user.as_deref()), ("inline.example", Some("root")));
    assert!(sessions.hosts[2].warnings[0].contains("SOCKS 5"));

    let skipped: Vec<&str> = sessions.skipped.iter().map(|s| s.name.as_str()).collect();
    assert_eq!(skipped, ["telnet-box", "empty"]);
}

#[test]
fn missing_user_is_reported() {
    let sessions = Sessions::from_raw(vec![("nouser".into(), ssh("h.example", ""))]);
    assert_eq!(sessions.hosts[0].user, None);
    assert_eq!(sessions.hosts[0].warnings.len(), 1);
}

#[test]
fn ssh_proxy_becomes_jump_host() {
    let with_proxy = |host: &str, user: &str, port: u32| {
        let mut v = ssh("inner.example", "app");
        v.insert("ProxyMethod".into(), Value::Dword(6));
        v.insert("ProxyHost".into(), s(host));
        v.insert("ProxyUsername".into(), s(user));
        v.insert("ProxyPort".into(), Value::Dword(port));
        v
    };
    let sessions = Sessions::from_raw(vec![
        ("bastion".into(), ssh("bastion.example", "jump")),
        ("by-name".into(), with_proxy("bastion", "", 22)),
        ("by-address".into(), with_proxy("gw.example", "ops", 2200)),
        ("by-v6".into(), with_proxy("fd00::1", "", 22)),
        ("no-host".into(), with_proxy("", "", 22)),
    ]);
    let jump = |name: &str| sessions.settings(name).proxy_jump;
    assert_eq!(jump("by-name"), ["bastion"]);
    assert_eq!(jump("by-address"), ["ops@gw.example:2200"]);
    assert_eq!(jump("by-v6"), ["[fd00::1]"]);
    assert!(jump("no-host").is_empty());
    assert_eq!(sessions.settings("no-host").warnings.len(), 1);
}

#[test]
fn duplicate_names_keep_the_first() {
    let sessions = Sessions::from_raw(vec![("web".into(), ssh("one.example", "a")), ("web".into(), ssh("two.example", "b"))]);
    assert_eq!(sessions.hosts.len(), 1);
    assert_eq!(sessions.hosts[0].host, "one.example");
    assert_eq!(sessions.skipped.len(), 1);
}

#[test]
fn import_creates_sessions_with_jump_hosts() {
    let mut target = ssh("inner.example", "app");
    target.insert("ProxyMethod".into(), Value::Dword(6));
    target.insert("ProxyHost".into(), s("bastion"));
    let mut via_address = ssh("other.example", "app");
    via_address.insert("ProxyMethod".into(), Value::Dword(6));
    via_address.insert("ProxyHost".into(), s("gw.example"));
    via_address.insert("ProxyUsername".into(), s("ops"));
    let sessions = Sessions::from_raw(vec![
        ("bastion".into(), ssh("bastion.example", "jump")),
        ("inner".into(), target),
        ("other".into(), via_address),
    ]);

    let store = Store::open_in_memory().unwrap();
    // 점프 서버로 쓰는 세션은 고르지 않아도 함께 만든다.
    let report = import(&store, &sessions, &["inner".to_string(), "other".to_string()], Some("PuTTY".into())).unwrap();
    assert_eq!(report.created, ["bastion", "inner", "ops@gw.example", "other"]);
    let saved = store.list_sessions().unwrap();
    let get = |name: &str| saved.iter().find(|s| s.name == name).unwrap();
    assert_eq!(get("inner").jump_id.as_deref(), Some(get("bastion").id.as_str()));
    assert_eq!(get("other").jump_id.as_deref(), Some(get("ops@gw.example").id.as_str()));
    assert_eq!(get("bastion").username, "jump");
    assert_eq!(get("inner").group.as_deref(), Some("PuTTY"));
    // 키 파일이 없으면 비밀번호 인증으로 만든다.
    assert_eq!(get("inner").auth_type, AuthType::Password);

    let again = import(&store, &sessions, &["inner".to_string()], None).unwrap();
    assert!(again.created.is_empty());
    assert_eq!(again.skipped, ["inner"]);
}

#[test]
fn picked_key_replaces_a_missing_key_file() {
    let dir = std::env::temp_dir().join(format!("dorshell-putty-key-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let moved = dir.join("moved.ppk");
    std::fs::write(&moved, "not checked here").unwrap();
    let mut values = ssh("app.example", "app");
    values.insert("PublicKeyFile".into(), s(r"C:
o-such-folder\old.ppk"));
    let sessions = Sessions::from_raw(vec![("app".into(), values.clone()), ("other".into(), values)]);

    let store = Store::open_in_memory().unwrap();
    let keys = HashMap::from([("app".to_string(), moved.to_string_lossy().into_owned())]);
    let source = crate::ssh_config::WithKeys { source: &sessions, keys: &keys };
    let report = import(&store, &source, &["app".to_string(), "other".to_string()], None).unwrap();
    let saved = store.list_sessions().unwrap();
    let get = |name: &str| saved.iter().find(|s| s.name == name).unwrap();
    assert_eq!(get("app").auth_type, AuthType::Key);
    assert_eq!(get("app").key_path.as_deref(), Some(moved.to_string_lossy().as_ref()));
    // 다시 고르지 않은 세션은 키 파일이 없어 비밀번호 인증으로 만들고 알린다.
    assert_eq!(get("other").auth_type, AuthType::Password);
    assert_eq!(report.warnings.len(), 1);
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn import_again_skips_existing() {
    let sessions = Sessions::from_raw(vec![("inner".into(), ssh("inner.example", "app"))]);
    let store = Store::open_in_memory().unwrap();
    import(&store, &sessions, &["inner".to_string()], None).unwrap();
    let again = import(&store, &sessions, &["inner".to_string()], None).unwrap();
    assert!(again.created.is_empty());
    assert_eq!(again.skipped, ["inner"]);
}

/// 이 PC의 레지스트리에서 실제로 읽어 본다: `cargo test putty_registry -- --ignored --nocapture`.
/// 세션 이름·주소는 출력하지 않는다.
#[test]
#[ignore]
fn putty_registry_smoke() {
    match load().unwrap() {
        None => println!("PuTTY/KiTTY sessions: not found"),
        Some(s) => {
            println!("importable: {}, skipped: {}", s.hosts.len(), s.skipped.len());
            for h in &s.hosts {
                println!(
                    "port {}, user {}, key {}, tunnels {}, jump {}, warnings {}",
                    h.port,
                    h.user.is_some(),
                    h.identity_file.is_some(),
                    h.tunnels.len(),
                    h.proxy_jump.len(),
                    h.warnings.len()
                );
            }
            for k in &s.skipped {
                println!("skipped reason: {}", k.reason);
            }
        }
    }
}
