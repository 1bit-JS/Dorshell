use std::path::Path;

use super::*;
use crate::storage::{AuthType, Store};

fn parse(text: &str) -> Config {
    Config::parse(text, Path::new("."))
}

#[test]
fn first_value_wins_and_wildcards_apply() {
    let config = parse(
        r#"
# 주석
Host web
    HostName 10.0.0.5
    User deploy
    Port=2200

Host db db2
    HostName "db.internal"

Host *
    User fallback
    Port 22
    IdentityFile ~/.ssh/id_ed25519
"#,
    );
    assert_eq!(config.aliases(), ["web", "db", "db2"]);

    let web = config.settings("web");
    assert_eq!((web.host.as_str(), web.port, web.user.as_deref()), ("10.0.0.5", 2200, Some("deploy")));
    assert!(web.identity_file.unwrap().ends_with("id_ed25519"));

    let db2 = config.settings("db2");
    assert_eq!((db2.host.as_str(), db2.port, db2.user.as_deref()), ("db.internal", 22, Some("fallback")));

    // 이름이 없는 호스트는 설정 파일에 적힌 이름 그대로 접속한다.
    assert_eq!(config.settings("other.example").host, "other.example");
}

#[test]
fn negated_patterns_and_match_blocks() {
    let config = parse(
        "Host *.corp !build.corp\n  User corp\nMatch host x\n  User matched\nHost *\n  User everyone\n",
    );
    assert_eq!(config.settings("app.corp").user.as_deref(), Some("corp"));
    assert_eq!(config.settings("build.corp").user.as_deref(), Some("everyone"));
    // 와일드카드 패턴은 가져올 호스트 목록에 넣지 않는다.
    assert!(config.aliases().is_empty());
}

#[test]
fn proxy_jump_forwards_and_unsupported_settings() {
    let config = parse(
        "Host inner\n  ProxyJump admin@bastion:2222, mid\n  LocalForward 15432 db:5432\n  RemoteForward *:9000 localhost:3000\n  DynamicForward 1080\n  LocalForward /tmp/sock db:1\nHost legacy\n  ProxyCommand nc -X 5 %h %p\nHost direct\n  ProxyJump none\n",
    );
    let inner = config.settings("inner");
    assert_eq!(inner.proxy_jump, ["admin@bastion:2222", "mid"]);
    assert_eq!(inner.tunnels.len(), 3);
    assert_eq!(inner.tunnels[0].kind, TunnelKind::Local);
    assert_eq!((inner.tunnels[0].bind_port, inner.tunnels[0].dest_host.as_str()), (15432, "db"));
    assert_eq!(inner.tunnels[1].bind_host, "0.0.0.0");
    assert_eq!(inner.tunnels[2].kind, TunnelKind::Dynamic);
    assert_eq!(inner.warnings.len(), 1, "{:?}", inner.warnings);

    assert_eq!(config.settings("legacy").warnings.len(), 1);
    assert!(config.settings("direct").proxy_jump.is_empty());
}

#[test]
fn jump_specs() {
    assert_eq!(
        parse_jump("admin@bastion:2222"),
        Some(JumpSpec { user: Some("admin".into()), host: "bastion".into(), port: Some(2222) })
    );
    assert_eq!(parse_jump("mid"), Some(JumpSpec { user: None, host: "mid".into(), port: None }));
    assert_eq!(
        parse_jump("[fe80::1]:22"),
        Some(JumpSpec { user: None, host: "fe80::1".into(), port: Some(22) })
    );
    assert_eq!(parse_jump("bad:port"), None);
}

#[test]
fn include_reads_relative_files_and_globs() {
    let dir = std::env::temp_dir().join(format!("ssh-config-test-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(dir.join("conf.d")).unwrap();
    std::fs::write(dir.join("conf.d").join("a.conf"), "Host a\n  HostName a.example\n").unwrap();
    std::fs::write(dir.join("conf.d").join("b.conf"), "Host b\n  HostName b.example\n").unwrap();
    std::fs::write(dir.join("conf.d").join("skip.txt"), "Host c\n").unwrap();
    std::fs::write(
        dir.join("config"),
        "Include conf.d/*.conf missing.conf\nHost *\n  User shared\n",
    )
    .unwrap();

    let config = Config::load(&dir.join("config")).unwrap();
    assert_eq!(config.aliases(), ["a", "b"]);
    assert_eq!(config.settings("b").host, "b.example");
    // Include 뒤의 `Host *`도 적용된다.
    assert_eq!(config.settings("a").user.as_deref(), Some("shared"));
    assert_eq!(config.warnings.len(), 1, "{:?}", config.warnings);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn import_creates_jump_chain_and_skips_existing() {
    let store = Store::open_in_memory().unwrap();
    let config = parse(
        "Host bastion\n  HostName 203.0.113.10\n  User ops\nHost mid\n  HostName 10.0.0.2\n  User ops\n  ProxyJump bastion\nHost app\n  HostName 10.0.1.3\n  User deploy\n  ProxyJump bastion,mid\nHost far\n  HostName 10.0.9.9\n  User me\n  ProxyJump root@gw.example:2200\nHost loop1\n  ProxyJump loop2\nHost loop2\n  ProxyJump loop1\nHost keyed\n  User me\n  IdentityFile C:/definitely/missing/key\n",
    );
    let aliases: Vec<String> = ["app", "far", "loop1", "keyed"].map(String::from).to_vec();
    let report = import(&store, &config, &aliases, Some("ssh config".into())).unwrap();
    assert_eq!(report.created, ["bastion", "mid", "app", "root@gw.example:2200", "far", "keyed"]);
    assert_eq!(report.warnings.len(), 2, "{:?}", report.warnings);
    assert!(report.warnings.iter().any(|w| w.starts_with("loop1:")));

    let sessions = store.list_sessions().unwrap();
    let get = |name: &str| sessions.iter().find(|s| s.name == name).unwrap().clone();
    assert_eq!(get("app").jump_id, Some(get("mid").id));
    assert_eq!(get("mid").jump_id, Some(get("bastion").id));
    assert_eq!(get("bastion").jump_id, None);
    assert_eq!(get("far").jump_id, Some(get("root@gw.example:2200").id));
    assert_eq!(get("root@gw.example:2200").port, 2200);
    assert_eq!(get("keyed").auth_type, AuthType::Password);
    assert_eq!(get("app").group.as_deref(), Some("ssh config"));

    // `mid`를 먼저 (점프 서버 없이) 가져와도 `bastion,mid` 경로의 점프 서버가 붙는다.
    let store2 = Store::open_in_memory().unwrap();
    let ordered = parse(
        "Host mid
  HostName 10.0.0.2
Host bastion
  HostName 203.0.113.10
Host app
  ProxyJump bastion,mid
",
    );
    let names: Vec<String> = ["mid", "bastion", "app"].map(String::from).to_vec();
    let report2 = import(&store2, &ordered, &names, None).unwrap();
    assert!(report2.warnings.is_empty(), "{:?}", report2.warnings);
    let sessions2 = store2.list_sessions().unwrap();
    let get2 = |name: &str| sessions2.iter().find(|s| s.name == name).unwrap().clone();
    assert_eq!(get2("app").jump_id, Some(get2("mid").id));
    assert_eq!(get2("mid").jump_id, Some(get2("bastion").id));

    // 다시 가져오면 같은 이름은 건너뛴다.
    let again = import(&store, &config, &["app".to_string(), "mid".to_string()], None).unwrap();
    assert!(again.created.is_empty());
    assert_eq!(again.skipped, ["app", "mid"]);
}

#[test]
fn agent_settings_are_read() {
    let config = parse(
        "Host a\n  IdentityAgent \\\\.\\pipe\\my-agent\n  ForwardAgent yes\nHost b\n  IdentityAgent SSH_AUTH_SOCK\nHost c\n  IdentityAgent none\n  ForwardAgent no\nHost d\n  ForwardAgent \\\\.\\pipe\\fwd\n",
    );
    let a = config.settings("a");
    assert_eq!((a.identity_agent.as_deref(), a.agent_disabled, a.forward_agent), (Some(r"\\.\pipe\my-agent"), false, true));
    let b = config.settings("b");
    assert_eq!((b.identity_agent.as_deref(), b.agent_disabled, b.forward_agent), (None, false, false));
    let c = config.settings("c");
    assert_eq!((c.identity_agent.as_deref(), c.agent_disabled, c.forward_agent), (None, true, false));
    // ForwardAgent에 경로를 적으면 그 에이전트를 넘긴다.
    let d = config.settings("d");
    assert_eq!((d.identity_agent.as_deref(), d.forward_agent), (Some(r"\\.\pipe\fwd"), true));
}

#[test]
fn public_key_identity_file_means_agent_login() {
    let dir = std::env::temp_dir().join(format!("ssh-project-agent-import-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let (_, public) = crate::keys::generate(crate::keys::KeyType::Ed25519, "vault key", None).unwrap();
    let pub_path = dir.join("vault.pub");
    std::fs::write(&pub_path, &public).unwrap();
    let fingerprint = russh::keys::PublicKey::from_openssh(public.trim())
        .unwrap()
        .fingerprint(russh::keys::HashAlg::Sha256)
        .to_string();
    let text = format!(
        "Host pubfile\n  User me\n  IdentityFile {pub}\n  IdentitiesOnly yes\n  ForwardAgent yes\n\
         Host privmissing\n  User me\n  IdentityFile {stem}\n\
         Host agentonly\n  User me\n  IdentityAgent \\\\.\\pipe\\openssh-ssh-agent\n\
         Host noagent\n  User me\n  IdentityFile {pub}\n  IdentityAgent none\n",
        pub = pub_path.display(),
        stem = dir.join("vault").display(),
    );
    let store = Store::open_in_memory().unwrap();
    let config = parse(&text);
    let aliases: Vec<String> = ["pubfile", "privmissing", "agentonly", "noagent"].map(String::from).to_vec();
    import(&store, &config, &aliases, None).unwrap();
    let sessions = store.list_sessions().unwrap();
    let get = |name: &str| sessions.iter().find(|s| s.name == name).unwrap().clone();

    let pubfile = get("pubfile");
    assert_eq!(pubfile.auth_type, AuthType::Agent);
    assert_eq!(pubfile.agent_key.as_deref(), Some(fingerprint.as_str()));
    assert!(pubfile.forward_agent);
    // 개인키는 없고 같은 이름의 .pub만 있으면 그 키를 에이전트에서 쓴다.
    assert_eq!(get("privmissing").agent_key.as_deref(), Some(fingerprint.as_str()));
    let agentonly = get("agentonly");
    assert_eq!((agentonly.auth_type, agentonly.agent_key), (AuthType::Agent, None));
    assert_eq!(agentonly.agent_path.as_deref(), Some(r"\\.\pipe\openssh-ssh-agent"));
    // 에이전트를 끈 호스트는 공개키만으로 접속할 수 없으니 비밀번호로 만든다.
    assert_eq!(get("noagent").auth_type, AuthType::Password);
    let _ = std::fs::remove_dir_all(dir);
}
