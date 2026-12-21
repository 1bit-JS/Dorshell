use std::path::PathBuf;

use russh::keys::load_secret_key;

use super::*;

fn fixture(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures")
        .join(name)
}

fn temp_dir() -> PathBuf {
    let dir = std::env::temp_dir().join(format!("ssh-project-keys-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn inspected(path: &Path, passphrase: Option<&str>) -> (PublicKey, KeyFormat, bool) {
    match inspect(path, passphrase).unwrap() {
        Inspected::Key {
            public,
            format,
            encrypted,
        } => (public, format, encrypted),
        Inspected::NeedsPassphrase => panic!("패스프레이즈가 필요하다고 나왔습니다"),
    }
}

fn rsa_fixture_public() -> PublicKey {
    load_secret_key(fixture("client_rsa.pem"), None)
        .unwrap()
        .public_key()
        .clone()
}

#[test]
fn generated_keys_load_and_report_their_type() {
    let dir = temp_dir();
    for (key_type, label, passphrase) in [
        (KeyType::Ed25519, "ED25519", None),
        (KeyType::Ed25519, "ED25519", Some("pw")),
        (KeyType::EcdsaP256, "ECDSA P-256", None),
        (KeyType::Rsa3072, "RSA 3072", Some("pw")),
    ] {
        let (private, public) = generate(key_type, "me@pc", passphrase).unwrap();
        let path = unused_path(&dir, key_type.file_stem());
        write_private(&path, &private).unwrap();

        let (inspected_public, format, encrypted) = inspected(&path, None);
        assert_eq!(format, KeyFormat::Openssh);
        assert_eq!(encrypted, passphrase.is_some());
        assert_eq!(algorithm_label(&inspected_public), label);
        let generated = PublicKey::from_openssh(&public).unwrap();
        assert_eq!(inspected_public.key_data(), generated.key_data());
        // 주석은 암호가 걸려 있지 않을 때만 개인키에서 읽을 수 있다.
        if passphrase.is_none() {
            assert_eq!(inspected_public.to_openssh().unwrap(), public);
        }
        assert!(public.ends_with(" me@pc"), "{public}");

        // 접속에 쓰는 것과 같은 함수로 읽힌다.
        let loaded = load_secret_key(&path, passphrase).unwrap();
        assert_eq!(loaded.public_key().key_data(), inspected_public.key_data());
    }
}

#[test]
fn pem_and_openssh_fixtures_are_recognized() {
    let (public, format, encrypted) = inspected(&fixture("client_rsa.pem"), None);
    assert_eq!((format, encrypted), (KeyFormat::Pem, false));
    assert_eq!(algorithm_label(&public), "RSA 2048");

    // OpenSSH 형식은 암호가 걸려 있어도 공개키를 읽을 수 있다.
    let (_, format, encrypted) = inspected(&fixture("client_ed25519_enc"), None);
    assert_eq!((format, encrypted), (KeyFormat::Openssh, true));

    assert!(inspect(&fixture("README.md"), None).is_err());
}

#[test]
fn ppk_keys_are_read_and_converted() {
    let expected = rsa_fixture_public();

    let (public, format, encrypted) = inspected(&fixture("client_rsa.ppk"), None);
    assert_eq!((format, encrypted), (KeyFormat::Ppk, false));
    assert_eq!(public.key_data(), expected.key_data());

    let enc = fixture("client_rsa_enc.ppk");
    assert!(matches!(
        inspect(&enc, None).unwrap(),
        Inspected::NeedsPassphrase
    ));
    assert!(inspect(&enc, Some("wrong")).is_err());
    let (public, format, encrypted) = inspected(&enc, Some("secret"));
    assert_eq!((format, encrypted), (KeyFormat::Ppk, true));
    assert_eq!(public.key_data(), expected.key_data());

    // 변환한 OpenSSH 키는 같은 패스프레이즈로 암호화된다.
    let dir = temp_dir();
    let path = dir.join("converted");
    write_private(&path, &ppk_to_openssh(&enc, Some("secret")).unwrap()).unwrap();
    let (_, format, encrypted) = inspected(&path, None);
    assert_eq!((format, encrypted), (KeyFormat::Openssh, true));
    let loaded = load_secret_key(&path, Some("secret")).unwrap();
    assert_eq!(loaded.public_key().key_data(), expected.key_data());
}

#[test]
fn passphrase_can_be_added_changed_and_removed() {
    let dir = temp_dir();
    let path = dir.join("id_ed25519");
    let (private, _) = generate(KeyType::Ed25519, "", None).unwrap();
    write_private(&path, &private).unwrap();

    change_passphrase(&path, None, Some("one")).unwrap();
    assert!(inspected(&path, None).2);
    assert!(change_passphrase(&path, Some("wrong"), Some("two")).is_err());
    assert!(change_passphrase(&path, None, Some("two")).is_err());
    change_passphrase(&path, Some("one"), Some("two")).unwrap();
    load_secret_key(&path, Some("two")).unwrap();
    change_passphrase(&path, Some("two"), None).unwrap();
    assert!(!inspected(&path, None).2);

    // PEM은 바꾸지 않는다.
    assert!(change_passphrase(&fixture("client_rsa.pem"), None, Some("x")).is_err());
}

#[test]
fn unused_path_skips_existing_and_sanitizes() {
    let dir = temp_dir();
    let first = unused_path(&dir, "id_ed25519");
    assert_eq!(first, dir.join("id_ed25519"));
    std::fs::write(public_path(&first), "x").unwrap();
    // .pub만 있어도 피한다.
    assert_eq!(unused_path(&dir, "id_ed25519"), dir.join("id_ed25519_2"));
    assert_eq!(unused_path(&dir, "내 키/../x"), dir.join("____.._x"));
}

/// `sh -s`에 스크립트를 넣어 실행하고 표준 출력을 돌려준다.
fn run_sh(sh: &Path, home: &Path, script: &str) -> String {
    use std::io::Write;
    let mut child = std::process::Command::new(sh)
        .arg("-s")
        .env("HOME", home)
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(script.as_bytes())
        .unwrap();
    let out = child.wait_with_output().unwrap();
    assert!(out.status.success());
    String::from_utf8(out.stdout).unwrap()
}

/// 실제 sh로 배포 스크립트를 돌려 본다. sh가 없는 환경(일반 Windows)에서는 건너뛴다.
#[test]
fn deploy_script_appends_once_with_sh() {
    let Ok(sh) = which_sh() else {
        eprintln!("sh가 없어 건너뜁니다");
        return;
    };
    let home = temp_dir();
    let ssh_dir = home.join(".ssh");
    std::fs::create_dir_all(&ssh_dir).unwrap();
    // 마지막 줄바꿈이 없는 기존 파일
    std::fs::write(
        ssh_dir.join("authorized_keys"),
        "ssh-ed25519 AAAAexisting old",
    )
    .unwrap();

    let (_, public) = generate(KeyType::Ed25519, "it's me", None).unwrap();
    let key = PublicKey::from_openssh(&public).unwrap();
    let script = deploy_script(&key).unwrap();

    assert!(run_sh(&sh, &home, &script).contains(DEPLOY_ADDED));
    assert!(run_sh(&sh, &home, &script).contains(DEPLOY_ALREADY));
    let content = std::fs::read_to_string(ssh_dir.join("authorized_keys")).unwrap();
    assert_eq!(
        content,
        format!(
            "ssh-ed25519 AAAAexisting old
{public}
"
        )
    );
}

/// 실제 sh로 키 제거 스크립트를 돌려 본다. 다른 키 줄은 남아야 한다.
#[test]
fn undeploy_script_removes_only_that_key_with_sh() {
    let Ok(sh) = which_sh() else {
        eprintln!("sh가 없어 건너뜁니다");
        return;
    };
    let home = temp_dir();
    let (_, public) = generate(KeyType::Ed25519, "mine", None).unwrap();
    let key = PublicKey::from_openssh(&public).unwrap();
    let script = undeploy_script(&key).unwrap();

    // authorized_keys가 없어도 실패하지 않는다.
    assert!(run_sh(&sh, &home, &script).contains(UNDEPLOY_NOT_FOUND));

    let ssh_dir = home.join(".ssh");
    std::fs::create_dir_all(&ssh_dir).unwrap();
    let body = public.rsplit_once(' ').unwrap().0;
    std::fs::write(
        ssh_dir.join("authorized_keys"),
        format!(
            "ssh-ed25519 AAAAother alice
{public}
from=\"10.0.0.1\" {body} copied
ssh-rsa AAAAbob bob
"
        ),
    )
    .unwrap();

    assert!(run_sh(&sh, &home, &script).contains(UNDEPLOY_REMOVED));
    let content = std::fs::read_to_string(ssh_dir.join("authorized_keys")).unwrap();
    assert_eq!(
        content,
        "ssh-ed25519 AAAAother alice
ssh-rsa AAAAbob bob
"
    );
    assert!(run_sh(&sh, &home, &script).contains(UNDEPLOY_NOT_FOUND));

    // 마지막 키를 지워도 빈 파일로 남는다.
    std::fs::write(
        ssh_dir.join("authorized_keys"),
        format!(
            "{public}
"
        ),
    )
    .unwrap();
    assert!(run_sh(&sh, &home, &script).contains(UNDEPLOY_REMOVED));
    assert_eq!(
        std::fs::read_to_string(ssh_dir.join("authorized_keys")).unwrap(),
        ""
    );
}

fn which_sh() -> Result<PathBuf, ()> {
    let candidates = [
        PathBuf::from("/bin/sh"),
        PathBuf::from(r"C:\Program Files\Git\usr\bin\sh.exe"),
        PathBuf::from(r"C:\Program Files\Git\bin\sh.exe"),
    ];
    candidates.into_iter().find(|p| p.exists()).ok_or(())
}

/// 아무도 읽을 수 없게 된 키 파일(상속을 끊고 권한을 모두 지운 상태)을 소유자 권한으로 고친다.
#[cfg(windows)]
#[test]
fn grant_read_fixes_a_key_nobody_can_read() {
    use std::os::windows::process::CommandExt;

    use super::access::{KeyAccess, check, grant_read};

    let dir = std::env::temp_dir().join(format!("dorshell-key-access-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("locked.pem");
    std::fs::write(&path, "test").unwrap();
    assert_eq!(check(&path), KeyAccess::Ok);
    let icacls = |args: &[&str]| {
        std::process::Command::new("icacls")
            .arg(&path)
            .args(args)
            .creation_flags(0x0800_0000)
            .output()
            .unwrap()
            .status
    };
    // 상속을 끊고, 파일에 직접 붙은 권한(CI 러너 등)도 지운다:
    // 나, Administrators, SYSTEM, Users, Authenticated Users, Everyone.
    assert!(icacls(&["/inheritance:r"]).success());
    let me = format!("{}\\{}", std::env::var("USERDOMAIN").unwrap_or_default(), std::env::var("USERNAME").unwrap_or_default());
    for who in [me.as_str(), "*S-1-5-32-544", "*S-1-5-18", "*S-1-5-32-545", "*S-1-5-11", "*S-1-1-0"] {
        let _ = icacls(&["/remove:g", who]);
    }
    if check(&path) != KeyAccess::Denied {
        // 이 환경은 다른 길로 읽기를 허용한다 (권한 확인을 건너뛰는 계정 등). 고칠 것이 없다.
        eprintln!("skipped: the key file is still readable after removing every grant");
        let _ = icacls(&["/reset"]);
        let _ = std::fs::remove_dir_all(dir);
        return;
    }

    grant_read(&path).unwrap();
    assert_eq!(check(&path), KeyAccess::Ok);
    assert_eq!(check(&dir.join("none.pem")), KeyAccess::Missing);
    // 지우려면 쓰기 권한이 필요하다.
    let _ = std::process::Command::new("icacls").arg(&path).arg("/reset").creation_flags(0x0800_0000).output();
    let _ = std::fs::remove_dir_all(dir);
}

/// 암호가 걸린 PuTTY 키는 "읽을 수 없는 키"가 아니라 "패스프레이즈 필요"다.
/// (russh는 PPK의 암호를 `KeyIsEncrypted`가 아니라 PPK 해석 오류로 알린다.)
#[test]
fn encrypted_ppk_asks_for_passphrase() {
    let enc = fixture("client_rsa_enc.ppk");
    let enc = enc.to_str().unwrap();
    assert!(crate::ssh::key_needs_passphrase(enc).unwrap());
    assert!(!crate::ssh::key_needs_passphrase(fixture("client_rsa.ppk").to_str().unwrap()).unwrap());
    assert!(russh::keys::load_secret_key(enc, Some("secret")).is_ok());
}
