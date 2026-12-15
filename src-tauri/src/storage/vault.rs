//! 마스터 비밀번호로 암호화해 저장하는 세션 비밀 정보 (비밀번호·키 패스프레이즈).
//!
//! 마스터 비밀번호 → Argon2id → 256비트 키 → AES-256-GCM.
//! DB에는 솔트·KDF 파라미터와 키 확인용 암호문만 남고, 키는 잠금을 푼 동안 메모리에만 있다.
//! 각 비밀 정보는 세션(또는 계정) ID를 AAD로 묶어서, 다른 행으로 옮겨 붙이면 복호화되지 않는다.
//! 계정을 쓰는 세션의 비밀 정보는 세션이 아니라 계정에 저장한다 ([`SecretOwner`]).
//!
//! "이 PC에서 자동 잠금 해제"를 켜면 키를 OS 보호(DPAPI)로 감싸 함께 저장하고, 앱을 시작할 때 그것으로 잠금을 푼다.

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Key, Nonce};
use anyhow::{Context, anyhow, bail};
use argon2::{Algorithm, Argon2, Params, Version};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;
use zeroize::Zeroizing;

use super::{Store, os_protect};

type VaultKey = Zeroizing<[u8; 32]>;

/// 새로 만드는 저장소의 Argon2id 파라미터 (메모리 KiB, 반복, 병렬). 기존 저장소는 저장된 값을 쓴다.
#[cfg(not(test))]
const KDF_PARAMS: (u32, u32, u32) = (64 * 1024, 3, 1);
#[cfg(test)]
const KDF_PARAMS: (u32, u32, u32) = (8, 1, 1);

const MIN_PASSWORD_LEN: usize = 8;
const CHECK_PLAINTEXT: &[u8] = b"ssh-project vault v1";
const CHECK_AAD: &[u8] = b"vault-check";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultStatus {
    /// 마스터 비밀번호가 설정되어 있는지.
    pub initialized: bool,
    pub unlocked: bool,
    /// 이 PC(Windows 계정)에서 앱을 시작할 때 자동으로 잠금을 푸는지.
    pub remembered: bool,
    /// 자동 잠금 해제를 이 OS에서 쓸 수 있는지.
    pub remember_supported: bool,
}

/// DB에 저장된 KDF 설정과 키 확인용 암호문.
struct VaultMeta {
    salt: Vec<u8>,
    params: (u32, u32, u32),
    check_nonce: Vec<u8>,
    check_ciphertext: Vec<u8>,
    /// OS 보호로 감싼 키 (자동 잠금 해제).
    os_wrapped_key: Option<Vec<u8>>,
}

impl VaultMeta {
    /// 키가 이 저장소의 것인지 확인한다.
    fn accepts(&self, key: &VaultKey) -> bool {
        decrypt(key, &self.check_nonce, &self.check_ciphertext, CHECK_AAD)
            .is_some_and(|plain| plain.as_slice() == CHECK_PLAINTEXT)
    }
}

fn random<const N: usize>() -> anyhow::Result<[u8; N]> {
    let mut buf = [0u8; N];
    getrandom::fill(&mut buf).map_err(|e| anyhow!(tr!("난수를 만들 수 없습니다: {{e}}", e = e)))?;
    Ok(buf)
}

fn derive_key(password: &str, salt: &[u8], (m, t, p): (u32, u32, u32)) -> anyhow::Result<VaultKey> {
    let params =
        Params::new(m, t, p, Some(32)).map_err(|e| anyhow!(tr!("KDF 설정이 올바르지 않습니다: {{e}}", e = e)))?;
    let mut key = Zeroizing::new([0u8; 32]);
    Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
        .hash_password_into(password.as_bytes(), salt, key.as_mut())
        .map_err(|e| anyhow!(tr!("키를 만들 수 없습니다: {{e}}", e = e)))?;
    Ok(key)
}

fn cipher(key: &VaultKey) -> Aes256Gcm {
    Aes256Gcm::new(&Key::<Aes256Gcm>::from(**key))
}

/// (nonce, ciphertext)
fn encrypt(key: &VaultKey, plaintext: &[u8], aad: &[u8]) -> anyhow::Result<(Vec<u8>, Vec<u8>)> {
    let nonce = random::<12>()?;
    let ciphertext = cipher(key)
        .encrypt(
            &Nonce::from(nonce),
            Payload {
                msg: plaintext,
                aad,
            },
        )
        .map_err(|_| anyhow!(tr!("암호화에 실패했습니다")))?;
    Ok((nonce.to_vec(), ciphertext))
}

fn decrypt(
    key: &VaultKey,
    nonce: &[u8],
    ciphertext: &[u8],
    aad: &[u8],
) -> Option<Zeroizing<Vec<u8>>> {
    let nonce = Nonce::try_from(nonce).ok()?;
    cipher(key)
        .decrypt(
            &nonce,
            Payload {
                msg: ciphertext,
                aad,
            },
        )
        .ok()
        .map(Zeroizing::new)
}

/// 비밀 정보를 저장하는 곳: 세션 하나 또는 여러 세션이 함께 쓰는 계정 하나.
#[derive(Clone, Debug, PartialEq)]
enum SecretOwner {
    Session(String),
    Credential(String),
}

impl SecretOwner {
    /// (테이블, ID 열)
    fn table(&self) -> (&'static str, &'static str) {
        match self {
            Self::Session(_) => ("session_secrets", "session_id"),
            Self::Credential(_) => ("credential_secrets", "credential_id"),
        }
    }

    fn id(&self) -> &str {
        match self {
            Self::Session(id) | Self::Credential(id) => id,
        }
    }

    fn aad(&self) -> Vec<u8> {
        match self {
            Self::Session(id) => format!("session:{id}").into_bytes(),
            Self::Credential(id) => format!("credential:{id}").into_bytes(),
        }
    }

    const ALL_TABLES: [Self; 2] = [Self::Session(String::new()), Self::Credential(String::new())];

    fn with_id(&self, id: String) -> Self {
        match self {
            Self::Session(_) => Self::Session(id),
            Self::Credential(_) => Self::Credential(id),
        }
    }
}

fn load_meta(conn: &Connection) -> anyhow::Result<Option<VaultMeta>> {
    let meta = conn
        .query_row(
            "SELECT kdf_salt, kdf_m_cost, kdf_t_cost, kdf_p_cost, check_nonce, check_ciphertext, os_wrapped_key
             FROM vault",
            [],
            |r| {
                Ok(VaultMeta {
                    salt: r.get(0)?,
                    params: (r.get(1)?, r.get(2)?, r.get(3)?),
                    check_nonce: r.get(4)?,
                    check_ciphertext: r.get(5)?,
                    os_wrapped_key: r.get(6)?,
                })
            },
        )
        .optional()?;
    Ok(meta)
}

/// 자동 잠금 해제용으로 감싼 키를 저장하거나(`Some`) 지운다(`None`).
fn write_wrapped_key(conn: &Connection, key: Option<&VaultKey>) -> anyhow::Result<()> {
    let wrapped = key.map(|k| os_protect::protect(k.as_ref())).transpose()?;
    conn.execute("UPDATE vault SET os_wrapped_key = ?1", [wrapped])?;
    Ok(())
}

/// 새 솔트로 키를 만들고 vault 행을 덮어쓴다. 자동 잠금 해제 설정은 지워진다.
fn write_new_meta(conn: &Connection, password: &str) -> anyhow::Result<VaultKey> {
    let salt = random::<16>()?;
    let key = derive_key(password, &salt, KDF_PARAMS)?;
    let (nonce, check) = encrypt(&key, CHECK_PLAINTEXT, CHECK_AAD)?;
    let (m, t, p) = KDF_PARAMS;
    conn.execute(
        "INSERT OR REPLACE INTO vault (id, kdf_salt, kdf_m_cost, kdf_t_cost, kdf_p_cost, check_nonce, check_ciphertext)
         VALUES (1, ?1, ?2, ?3, ?4, ?5, ?6)",
        params![salt.as_slice(), m, t, p, nonce, check],
    )?;
    Ok(key)
}

fn check_password_len(password: &str) -> anyhow::Result<()> {
    if password.chars().count() < MIN_PASSWORD_LEN {
        bail!(tr!("마스터 비밀번호는 {{MIN_PASSWORD_LEN}}자 이상이어야 합니다", MIN_PASSWORD_LEN = MIN_PASSWORD_LEN));
    }
    Ok(())
}

impl Store {
    pub fn vault_status(&self) -> anyhow::Result<VaultStatus> {
        let meta = load_meta(&self.conn.lock().unwrap())?;
        let unlocked = self.vault_key.lock().unwrap().is_some();
        Ok(VaultStatus {
            initialized: meta.is_some(),
            unlocked,
            remembered: meta.is_some_and(|m| m.os_wrapped_key.is_some()),
            remember_supported: os_protect::SUPPORTED,
        })
    }

    /// 마스터 비밀번호를 처음 정하고 잠금을 푼다.
    pub fn vault_setup(&self, password: &str, remember: bool) -> anyhow::Result<()> {
        check_password_len(password)?;
        let conn = self.conn.lock().unwrap();
        if load_meta(&conn)?.is_some() {
            bail!(tr!("마스터 비밀번호가 이미 설정되어 있습니다"));
        }
        let key = write_new_meta(&conn, password)?;
        if remember {
            write_wrapped_key(&conn, Some(&key))?;
        }
        *self.vault_key.lock().unwrap() = Some(key);
        Ok(())
    }

    /// 마스터 비밀번호가 맞는지 확인하고 키를 돌려준다.
    fn verify_password(&self, password: &str) -> anyhow::Result<VaultKey> {
        // 키 유도는 오래 걸리므로 DB 잠금을 잡고 있지 않는다.
        let meta = load_meta(&self.conn.lock().unwrap())?
            .context(tr!("마스터 비밀번호가 설정되어 있지 않습니다"))?;
        let key = derive_key(password, &meta.salt, meta.params)?;
        if !meta.accepts(&key) {
            bail!(tr!("마스터 비밀번호가 올바르지 않습니다"));
        }
        Ok(key)
    }

    /// 마스터 비밀번호로 잠금을 풀고, 자동 잠금 해제를 켜거나 끈다.
    pub fn vault_unlock(&self, password: &str, remember: bool) -> anyhow::Result<()> {
        let key = self.verify_password(password)?;
        write_wrapped_key(&self.conn.lock().unwrap(), remember.then_some(&key))?;
        *self.vault_key.lock().unwrap() = Some(key);
        Ok(())
    }

    /// 앱을 시작할 때: 자동 잠금 해제가 켜져 있으면 OS 보호로 감싼 키로 잠금을 푼다.
    /// 다른 PC나 계정으로 옮긴 DB처럼 풀 수 없으면 조용히 잠긴 채로 둔다.
    pub fn vault_auto_unlock(&self) -> anyhow::Result<bool> {
        let Some(meta) = load_meta(&self.conn.lock().unwrap())? else {
            return Ok(false);
        };
        let Some(wrapped) = &meta.os_wrapped_key else {
            return Ok(false);
        };
        let Ok(plain) = os_protect::unprotect(wrapped) else {
            return Ok(false);
        };
        let Ok(bytes) = <[u8; 32]>::try_from(plain.as_slice()) else {
            return Ok(false);
        };
        let key = Zeroizing::new(bytes);
        if !meta.accepts(&key) {
            return Ok(false);
        }
        *self.vault_key.lock().unwrap() = Some(key);
        Ok(true)
    }

    /// 자동 잠금 해제를 켜거나 끈다. 켤 때는 잠금이 풀려 있어야 한다.
    pub fn vault_set_remember(&self, remember: bool) -> anyhow::Result<()> {
        let key = if remember {
            Some(self.unlocked_key()?)
        } else {
            None
        };
        write_wrapped_key(&self.conn.lock().unwrap(), key.as_ref())
    }

    pub fn vault_lock(&self) {
        *self.vault_key.lock().unwrap() = None;
    }

    /// 마스터 비밀번호를 바꾸고 저장된 비밀 정보를 모두 새 키로 다시 암호화한다.
    pub fn vault_change_password(&self, current: &str, new: &str) -> anyhow::Result<()> {
        check_password_len(new)?;
        let old_key = self.verify_password(current)?;
        let mut conn = self.conn.lock().unwrap();
        let remembered = load_meta(&conn)?.is_some_and(|m| m.os_wrapped_key.is_some());
        let tx = conn.transaction()?;
        let mut rows: Vec<(SecretOwner, Vec<u8>, Vec<u8>)> = Vec::new();
        for kind in SecretOwner::ALL_TABLES {
            let (table, column) = kind.table();
            let mut stmt = tx.prepare(&format!("SELECT {column}, nonce, ciphertext FROM {table}"))?;
            let found = stmt.query_map([], |r| Ok((kind.with_id(r.get(0)?), r.get(1)?, r.get(2)?)))?;
            rows.extend(found.collect::<Result<Vec<_>, _>>()?);
        }
        let new_key = write_new_meta(&tx, new)?;
        if remembered {
            write_wrapped_key(&tx, Some(&new_key))?;
        }
        for (owner, nonce, ciphertext) in rows {
            let aad = owner.aad();
            let plain = decrypt(&old_key, &nonce, &ciphertext, &aad)
                .with_context(|| tr!("저장된 비밀 정보를 복호화할 수 없습니다 ({{owner}})", owner = format!("{owner:?}")))?;
            let (nonce, ciphertext) = encrypt(&new_key, &plain, &aad)?;
            let (table, column) = owner.table();
            tx.execute(
                &format!("UPDATE {table} SET nonce = ?1, ciphertext = ?2 WHERE {column} = ?3"),
                params![nonce, ciphertext, owner.id()],
            )?;
        }
        tx.commit()?;
        *self.vault_key.lock().unwrap() = Some(new_key);
        Ok(())
    }

    /// 마스터 비밀번호를 잊었을 때: 저장된 비밀 정보를 모두 지우고 처음 상태로 돌린다.
    pub fn vault_reset(&self) -> anyhow::Result<()> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        tx.execute_batch("DELETE FROM session_secrets; DELETE FROM credential_secrets; DELETE FROM vault;")?;
        tx.commit()?;
        self.vault_lock();
        Ok(())
    }

    fn unlocked_key(&self) -> anyhow::Result<VaultKey> {
        self.vault_key
            .lock()
            .unwrap()
            .clone()
            .context(tr!("비밀번호 저장소가 잠겨 있습니다"))
    }

    /// 세션의 비밀 정보를 어디에 두는지. 계정을 쓰는 세션이면 그 계정.
    fn session_owner(&self, session_id: &str) -> anyhow::Result<SecretOwner> {
        let credential: Option<Option<String>> = self
            .conn
            .lock()
            .unwrap()
            .query_row(
                "SELECT credential_id FROM sessions WHERE id = ?1",
                [session_id],
                |r| r.get(0),
            )
            .optional()?;
        match credential {
            None => bail!(tr!("세션이 존재하지 않습니다")),
            Some(Some(id)) => Ok(SecretOwner::Credential(id)),
            Some(None) => Ok(SecretOwner::Session(session_id.to_string())),
        }
    }

    fn credential_owner(&self, credential_id: &str) -> anyhow::Result<SecretOwner> {
        let exists: bool = self.conn.lock().unwrap().query_row(
            "SELECT EXISTS(SELECT 1 FROM credentials WHERE id = ?1)",
            [credential_id],
            |r| r.get(0),
        )?;
        if !exists {
            bail!(tr!("계정이 존재하지 않습니다"));
        }
        Ok(SecretOwner::Credential(credential_id.to_string()))
    }

    /// 세션의 비밀 정보를 저장한다. `None`이면 지운다 (지울 때는 잠금을 풀 필요가 없다).
    /// 계정을 쓰는 세션이면 계정의 값을 바꾼다 (그 계정을 쓰는 다른 세션에도 반영된다).
    pub fn set_session_secret(&self, session_id: &str, secret: Option<&str>) -> anyhow::Result<()> {
        let owner = self.session_owner(session_id)?;
        self.write_secret(&owner, secret)
    }

    /// 계정의 비밀번호·패스프레이즈를 저장한다. `None`이면 지운다.
    pub fn set_credential_secret(&self, credential_id: &str, secret: Option<&str>) -> anyhow::Result<()> {
        let owner = self.credential_owner(credential_id)?;
        self.write_secret(&owner, secret)
    }

    fn write_secret(&self, owner: &SecretOwner, secret: Option<&str>) -> anyhow::Result<()> {
        let (table, column) = owner.table();
        let Some(secret) = secret else {
            let conn = self.conn.lock().unwrap();
            conn.execute(&format!("DELETE FROM {table} WHERE {column} = ?1"), [owner.id()])?;
            return Ok(());
        };
        let key = self.unlocked_key()?;
        let (nonce, ciphertext) = encrypt(&key, secret.as_bytes(), &owner.aad())?;
        let conn = self.conn.lock().unwrap();
        conn.execute(
            &format!("INSERT OR REPLACE INTO {table} ({column}, nonce, ciphertext) VALUES (?1, ?2, ?3)"),
            params![owner.id(), nonce, ciphertext],
        )?;
        Ok(())
    }

    /// 저장된 비밀 정보. 없으면 `None`, 저장소가 잠겨 있으면 오류.
    pub fn session_secret(&self, session_id: &str) -> anyhow::Result<Option<String>> {
        let key = self.unlocked_key()?;
        self.read_secret(&key, &self.session_owner(session_id)?)
    }

    /// 계정에 저장된 비밀 정보 (빠른 접속에서 계정을 골랐을 때).
    pub fn credential_secret(&self, credential_id: &str) -> anyhow::Result<Option<String>> {
        let key = self.unlocked_key()?;
        self.read_secret(&key, &self.credential_owner(credential_id)?)
    }

    /// 사용자에게 저장된 비밀번호를 보여 줄 때: 잠금이 풀려 있어도 마스터 비밀번호를 다시 확인한다.
    /// 자리를 비운 사이 누가 열어 보는 것을 막기 위해서다. 틀리면 오류.
    pub fn reveal_session_secret(
        &self,
        session_id: &str,
        password: &str,
    ) -> anyhow::Result<Option<String>> {
        let key = self.verify_password(password)?;
        self.read_secret(&key, &self.session_owner(session_id)?)
    }

    pub fn reveal_credential_secret(
        &self,
        credential_id: &str,
        password: &str,
    ) -> anyhow::Result<Option<String>> {
        let key = self.verify_password(password)?;
        self.read_secret(&key, &self.credential_owner(credential_id)?)
    }

    /// 세션의 접속 정보로 계정을 만들고 그 세션이 계정을 쓰게 한다.
    /// 세션에 저장된 비밀번호가 있으면 계정으로 옮긴다 (그때는 잠금이 풀려 있어야 한다).
    pub fn credential_from_session(&self, session_id: &str, name: &str) -> anyhow::Result<String> {
        let owner = self.session_owner(session_id)?;
        if matches!(owner, SecretOwner::Credential(_)) {
            bail!(tr!("이미 계정을 쓰는 세션입니다"));
        }
        let has_secret: bool = self.conn.lock().unwrap().query_row(
            "SELECT EXISTS(SELECT 1 FROM session_secrets WHERE session_id = ?1)",
            [session_id],
            |r| r.get(0),
        )?;
        let secret = if has_secret {
            let key = self.unlocked_key()?;
            self.read_secret(&key, &owner)?.map(Zeroizing::new)
        } else {
            None
        };
        // 계정을 만들고 세션을 연결한 다음 (세션에 있던 값은 이때 지워진다) 비밀번호를 계정에 둔다.
        let id = self.create_credential_for_session(session_id, name)?;
        if let Some(secret) = secret {
            self.write_secret(&SecretOwner::Credential(id.clone()), Some(secret.as_str()))?;
        }
        Ok(id)
    }

    fn read_secret(&self, key: &VaultKey, owner: &SecretOwner) -> anyhow::Result<Option<String>> {
        let (table, column) = owner.table();
        let row: Option<(Vec<u8>, Vec<u8>)> = self
            .conn
            .lock()
            .unwrap()
            .query_row(
                &format!("SELECT nonce, ciphertext FROM {table} WHERE {column} = ?1"),
                [owner.id()],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let Some((nonce, ciphertext)) = row else {
            return Ok(None);
        };
        let plain = decrypt(key, &nonce, &ciphertext, &owner.aad())
            .context(tr!("저장된 비밀 정보를 복호화할 수 없습니다"))?;
        let secret =
            String::from_utf8(plain.to_vec()).context(tr!("저장된 비밀 정보가 손상되었습니다"))?;
        Ok(Some(secret))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::SavedSession;
    use crate::storage::sessions::AuthType;

    const PW: &str = "correct horse";

    fn store_with_session() -> (Store, SavedSession) {
        let store = Store::open_in_memory().unwrap();
        let session = store
            .save_session(SavedSession {
                id: String::new(),
                name: "web".into(),
                group: None,
                host: "example.com".into(),
                port: 22,
                username: "ec2-user".into(),
                auth_type: AuthType::Password,
                key_path: None,
                jump_id: None,
                last_connected_at: None,
                has_secret: false,
                credential_id: None,
                tunnels: Vec::new(),
                agent_key: None,
                agent_path: None,
                forward_agent: false,
                favorite: false,
                log_always: false,
            })
            .unwrap();
        (store, session)
    }

    fn status(store: &Store) -> (bool, bool) {
        let s = store.vault_status().unwrap();
        (s.initialized, s.unlocked)
    }

    #[test]
    fn setup_unlock_lock_cycle() {
        let (store, _) = store_with_session();
        assert_eq!(status(&store), (false, false));
        assert!(store.vault_setup("short", false).is_err());
        store.vault_setup(PW, false).unwrap();
        assert_eq!(status(&store), (true, true));
        assert!(store.vault_setup(PW, false).is_err());

        store.vault_lock();
        assert_eq!(status(&store), (true, false));
        assert!(store.vault_unlock("wrong password", false).is_err());
        assert_eq!(status(&store), (true, false));
        store.vault_unlock(PW, false).unwrap();
        assert_eq!(status(&store), (true, true));
    }

    #[test]
    fn remembered_key_unlocks_on_start() {
        let dir = std::env::temp_dir().join(format!("ssh-project-vault-{}", uuid::Uuid::new_v4()));
        let path = dir.join("sessions.db");
        let store = Store::open(&path).unwrap();
        store.vault_setup(PW, os_protect::SUPPORTED).unwrap();
        drop(store);

        let store = Store::open(&path).unwrap();
        assert_eq!(store.vault_auto_unlock().unwrap(), os_protect::SUPPORTED);
        assert_eq!(
            store.vault_status().unwrap().remembered,
            os_protect::SUPPORTED
        );
        if !os_protect::SUPPORTED {
            return;
        }

        // 마스터 비밀번호를 바꿔도 자동 해제는 유지된다.
        store.vault_change_password(PW, "new password").unwrap();
        let store = Store::open(&path).unwrap();
        assert!(store.vault_auto_unlock().unwrap());

        // 끄면 다음 시작 때는 잠긴 채로 있다.
        store.vault_set_remember(false).unwrap();
        let store = Store::open(&path).unwrap();
        assert!(!store.vault_auto_unlock().unwrap());
        assert_eq!(status(&store), (true, false));

        // 잠금 해제하면서 다시 켤 수 있다.
        store.vault_unlock("new password", true).unwrap();
        let store = Store::open(&path).unwrap();
        assert!(store.vault_auto_unlock().unwrap());
    }

    #[test]
    fn secrets_round_trip_and_need_unlock() {
        let (store, s) = store_with_session();
        assert!(store.set_session_secret(&s.id, Some("pw")).is_err());
        store.vault_setup(PW, false).unwrap();
        assert_eq!(store.session_secret(&s.id).unwrap(), None);
        store
            .set_session_secret(&s.id, Some("s3cret 비밀"))
            .unwrap();
        assert_eq!(
            store.session_secret(&s.id).unwrap().as_deref(),
            Some("s3cret 비밀")
        );
        assert!(store.get_session(&s.id).unwrap().unwrap().has_secret);

        store.vault_lock();
        assert!(store.session_secret(&s.id).is_err());
        // 지우는 것은 잠긴 상태에서도 된다.
        store.set_session_secret(&s.id, None).unwrap();
        store.vault_unlock(PW, false).unwrap();
        assert_eq!(store.session_secret(&s.id).unwrap(), None);
    }

    #[test]
    fn reveal_needs_the_master_password_even_when_unlocked() {
        let (store, s) = store_with_session();
        store.vault_setup(PW, false).unwrap();
        store.set_session_secret(&s.id, Some("p@ss 한글")).unwrap();
        // 잠금이 풀려 있어도 틀리면 보여 주지 않는다.
        let err = store
            .reveal_session_secret(&s.id, "wrong-password")
            .unwrap_err();
        assert!(err.to_string().contains("올바르지 않습니다"), "{err}");
        assert_eq!(
            store.reveal_session_secret(&s.id, PW).unwrap().as_deref(),
            Some("p@ss 한글")
        );
        // 잠겨 있어도 마스터 비밀번호가 맞으면 볼 수 있고, 잠금 상태는 그대로다.
        store.vault_lock();
        assert_eq!(
            store.reveal_session_secret(&s.id, PW).unwrap().as_deref(),
            Some("p@ss 한글")
        );
        assert!(!store.vault_status().unwrap().unlocked);
    }

    #[test]
    fn plaintext_is_not_stored_and_rows_cannot_be_swapped() {
        let (store, a) = store_with_session();
        let b = store
            .save_session(SavedSession {
                id: String::new(),
                name: "b".into(),
                ..a.clone()
            })
            .unwrap();
        store.vault_setup(PW, false).unwrap();
        store
            .set_session_secret(&a.id, Some("alpha-password"))
            .unwrap();
        store
            .set_session_secret(&b.id, Some("bravo-password"))
            .unwrap();
        {
            let conn = store.conn.lock().unwrap();
            let blob: Vec<u8> = conn
                .query_row(
                    "SELECT ciphertext FROM session_secrets WHERE session_id = ?1",
                    [&a.id],
                    |r| r.get(0),
                )
                .unwrap();
            assert!(!blob.windows(5).any(|w| w == b"alpha"));
            // a의 암호문을 b 행에 복사한다.
            conn.execute(
                "UPDATE session_secrets SET (nonce, ciphertext) =
                    (SELECT nonce, ciphertext FROM session_secrets WHERE session_id = ?1)
                 WHERE session_id = ?2",
                [&a.id, &b.id],
            )
            .unwrap();
        }
        assert!(store.session_secret(&b.id).is_err());
    }

    #[test]
    fn change_password_reencrypts_secrets() {
        let (store, s) = store_with_session();
        store.vault_setup(PW, false).unwrap();
        store.set_session_secret(&s.id, Some("pw1")).unwrap();
        assert!(
            store
                .vault_change_password("wrong password", "new password")
                .is_err()
        );
        assert!(store.vault_change_password(PW, "short").is_err());
        store.vault_change_password(PW, "new password").unwrap();
        assert_eq!(store.session_secret(&s.id).unwrap().as_deref(), Some("pw1"));

        store.vault_lock();
        assert!(store.vault_unlock(PW, false).is_err());
        store.vault_unlock("new password", false).unwrap();
        assert_eq!(store.session_secret(&s.id).unwrap().as_deref(), Some("pw1"));
    }

    #[test]
    fn reset_forgets_everything() {
        let (store, s) = store_with_session();
        store.vault_setup(PW, false).unwrap();
        store.set_session_secret(&s.id, Some("pw1")).unwrap();
        store.vault_reset().unwrap();
        assert_eq!(status(&store), (false, false));
        assert!(!store.get_session(&s.id).unwrap().unwrap().has_secret);
        store.vault_setup("another password", false).unwrap();
        assert_eq!(store.session_secret(&s.id).unwrap(), None);
    }

    #[test]
    fn secret_is_dropped_with_session_or_auth_change() {
        let (store, s) = store_with_session();
        store.vault_setup(PW, false).unwrap();
        store.set_session_secret(&s.id, Some("pw1")).unwrap();

        // 이름만 바꾸면 그대로 남는다.
        let renamed = store
            .save_session(SavedSession {
                name: "renamed".into(),
                ..s.clone()
            })
            .unwrap();
        assert!(renamed.has_secret);

        // 인증 방식이 바뀌면 비밀번호가 더 이상 의미가 없으므로 지운다.
        let keyed = store
            .save_session(SavedSession {
                auth_type: AuthType::Key,
                key_path: Some("C:\\keys\\a.pem".into()),
                ..renamed
            })
            .unwrap();
        assert!(!keyed.has_secret);

        store.set_session_secret(&s.id, Some("passphrase")).unwrap();
        store.delete_session(&s.id).unwrap();
        let count: i64 = store
            .conn
            .lock()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM session_secrets", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 0);
    }
}
