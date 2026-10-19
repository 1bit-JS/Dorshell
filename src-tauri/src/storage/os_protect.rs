//! OS가 현재 사용자 계정으로 보호해 주는 암호화 (Windows DPAPI).
//!
//! 저장소 키를 이것으로 감싸 두면 같은 Windows 계정으로 로그인했을 때 마스터 비밀번호 없이 잠금을 풀 수 있다.

use zeroize::Zeroizing;

/// 이 OS에서 쓸 수 있는지.
pub const SUPPORTED: bool = cfg!(windows);

#[cfg(windows)]
mod imp {
    use anyhow::bail;
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{
        CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData,
    };
    use zeroize::Zeroizing;

    /// 같은 사용자의 다른 프로그램이 우리 블롭을 그대로 풀지 못하도록 덧붙이는 값.
    const ENTROPY: &[u8] = b"ssh-project vault key";

    fn blob(data: &[u8]) -> CRYPT_INTEGER_BLOB {
        CRYPT_INTEGER_BLOB {
            cbData: data.len() as u32,
            pbData: data.as_ptr() as *mut u8,
        }
    }

    /// DPAPI가 할당한 출력 버퍼를 복사하고 해제한다.
    unsafe fn take(out: CRYPT_INTEGER_BLOB) -> Vec<u8> {
        let bytes = unsafe { std::slice::from_raw_parts(out.pbData, out.cbData as usize) }.to_vec();
        unsafe { LocalFree(out.pbData.cast()) };
        bytes
    }

    pub fn protect(data: &[u8]) -> anyhow::Result<Vec<u8>> {
        let (input, entropy) = (blob(data), blob(ENTROPY));
        let mut out = CRYPT_INTEGER_BLOB::default();
        let ok = unsafe {
            CryptProtectData(
                &input,
                std::ptr::null(),
                &entropy,
                std::ptr::null(),
                std::ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )
        };
        if ok == 0 {
            bail!(
                "Windows 데이터 보호(DPAPI) 암호화에 실패했습니다: {}",
                std::io::Error::last_os_error()
            );
        }
        Ok(unsafe { take(out) })
    }

    pub fn unprotect(data: &[u8]) -> anyhow::Result<Zeroizing<Vec<u8>>> {
        let (input, entropy) = (blob(data), blob(ENTROPY));
        let mut out = CRYPT_INTEGER_BLOB::default();
        let ok = unsafe {
            CryptUnprotectData(
                &input,
                std::ptr::null_mut(),
                &entropy,
                std::ptr::null(),
                std::ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )
        };
        if ok == 0 {
            bail!(
                "Windows 데이터 보호(DPAPI) 복호화에 실패했습니다: {}",
                std::io::Error::last_os_error()
            );
        }
        Ok(Zeroizing::new(unsafe { take(out) }))
    }
}

#[cfg(not(windows))]
mod imp {
    use zeroize::Zeroizing;

    pub fn protect(_: &[u8]) -> anyhow::Result<Vec<u8>> {
        anyhow::bail!("이 OS에서는 자동 잠금 해제를 지원하지 않습니다")
    }

    pub fn unprotect(_: &[u8]) -> anyhow::Result<Zeroizing<Vec<u8>>> {
        anyhow::bail!("이 OS에서는 자동 잠금 해제를 지원하지 않습니다")
    }
}

pub fn protect(data: &[u8]) -> anyhow::Result<Vec<u8>> {
    imp::protect(data)
}

pub fn unprotect(data: &[u8]) -> anyhow::Result<Zeroizing<Vec<u8>>> {
    imp::unprotect(data)
}

#[cfg(all(test, windows))]
mod tests {
    #[test]
    fn round_trip() {
        let wrapped = super::protect(b"key material").unwrap();
        assert_ne!(wrapped, b"key material");
        assert_eq!(
            super::unprotect(&wrapped).unwrap().as_slice(),
            b"key material"
        );
        let mut tampered = wrapped.clone();
        *tampered.last_mut().unwrap() ^= 1;
        assert!(super::unprotect(&tampered).is_err());
    }
}
