//! Protect remembered panel credentials for the current Windows user.
use base64::{Engine as _, engine::general_purpose::STANDARD};
use std::ptr::{null, null_mut};
use windows_sys::Win32::{
    Foundation::LocalFree,
    Security::Cryptography::{CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData},
};

fn transform(data: &[u8], protect: bool) -> anyhow::Result<Vec<u8>> {
    let input = CRYPT_INTEGER_BLOB {
        cbData: data.len().try_into()?,
        pbData: data.as_ptr().cast_mut(),
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    // The input is read-only. Windows allocates the output and requires LocalFree.
    let ok = unsafe {
        if protect {
            CryptProtectData(&input, null(), null(), null(), null(), CRYPTPROTECT_UI_FORBIDDEN, &mut output)
        } else {
            CryptUnprotectData(&input, null_mut(), null(), null(), null(), CRYPTPROTECT_UI_FORBIDDEN, &mut output)
        }
    };
    if ok == 0 { return Err(std::io::Error::last_os_error().into()); }
    if output.pbData.is_null() { anyhow::bail!("Windows credential storage returned no data"); }
    let bytes = unsafe {
        let copy = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        LocalFree(output.pbData.cast());
        copy
    };
    Ok(bytes)
}

pub fn seal(data: &str) -> anyhow::Result<String> {
    Ok(format!("dpapi:{}", STANDARD.encode(transform(data.as_bytes(), true)?)))
}

pub fn unseal(payload: &str) -> anyhow::Result<String> {
    Ok(String::from_utf8(transform(&STANDARD.decode(payload)?, false)?)?)
}
