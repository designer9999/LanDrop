//! Per-installation signing identity. Never regenerate an unreadable key,
//! export it to the webview or include it in a folder transfer.
use super::tls::Tls;
use crate::error::AppError;
use aws_lc_rs::{rand::SystemRandom, signature::Ed25519KeyPair};
use std::fs;
use std::io::{self, Write};
use std::path::Path;
use zeroize::Zeroizing;

pub(crate) const KEY_FILE: &str = "landrop-device-key-v1.pk8";
const KEY_ERROR: AppError = AppError::Security(
    "LanDrop couldn't load its private key. Check app storage permissions and restart. Transfers are blocked.",
);

pub(super) fn open(dir: &Path) -> Result<(Tls, bool), AppError> {
    prepare(dir).map_err(|_| KEY_ERROR)?;
    let path = dir.join(KEY_FILE);
    let (secret, created) = match fs::symlink_metadata(&path) {
        Ok(meta) if meta.is_file() && meta.len() <= 16384 => {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                if meta.permissions().mode() & 0o077 != 0 {
                    return Err(KEY_ERROR);
                }
            }
            let stored = Zeroizing::new(fs::read(&path).map_err(|_| KEY_ERROR)?);
            #[cfg(windows)]
            let stored = protect(&stored, false)?;
            (stored, false)
        }
        Err(e)
            if e.kind() == io::ErrorKind::NotFound
                && !dir
                    .join(super::TRUST_FILE)
                    .try_exists()
                    .map_err(|_| KEY_ERROR)? =>
        {
            let private =
                Ed25519KeyPair::generate_pkcs8(&SystemRandom::new()).map_err(|_| KEY_ERROR)?;
            let secret = Zeroizing::new(private.as_ref().to_vec());
            #[cfg(windows)]
            let protected = protect(&secret, true)?;
            #[cfg(windows)]
            let bytes = &protected;
            #[cfg(not(windows))]
            let bytes = &secret;
            let mut options = fs::OpenOptions::new();
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o600);
            }
            let mut file = options
                .write(true)
                .create_new(true)
                .open(&path)
                .map_err(|_| KEY_ERROR)?;
            file.write_all(bytes)
                .and_then(|_| file.sync_all())
                .map_err(|_| KEY_ERROR)?;
            (secret, true)
        }
        _ => return Err(KEY_ERROR),
    };
    Ok((Tls::new(&secret)?, created))
}

fn prepare(dir: &Path) -> io::Result<()> {
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.recursive(true).create(dir)?;
    let meta = fs::symlink_metadata(dir)?;
    if !meta.is_dir() {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if meta.permissions().mode() & 0o077 != 0 {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
    }
    Ok(())
}

/// DPAPI in current-user scope, with no machine-wide or plaintext fallback.
#[cfg(windows)]
#[expect(
    unsafe_code,
    reason = "Windows DPAPI owns the returned buffer until LocalFree"
)]
fn protect(data: &[u8], seal: bool) -> Result<Zeroizing<Vec<u8>>, AppError> {
    use windows::Win32::{
        Foundation::{HLOCAL, LocalFree},
        Security::Cryptography::{
            CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData,
        },
    };
    use zeroize::Zeroize;
    let input = CRYPT_INTEGER_BLOB {
        cbData: u32::try_from(data.len()).map_err(|_| KEY_ERROR)?,
        pbData: data.as_ptr().cast_mut(),
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    // SAFETY: DPAPI only reads input, which spans the live slice. On success
    // it gives the caller exclusive ownership of cbData bytes at pbData.
    unsafe {
        if seal {
            CryptProtectData(
                &input,
                None,
                None,
                None,
                None,
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        } else {
            CryptUnprotectData(
                &input,
                None,
                None,
                None,
                None,
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        }
        .map_err(|_| KEY_ERROR)?;
        if output.pbData.is_null() {
            return Err(KEY_ERROR);
        }
        let bytes = std::slice::from_raw_parts_mut(output.pbData, output.cbData as usize);
        let copy = Zeroizing::new(bytes.to_vec());
        bytes.zeroize();
        let _freed = LocalFree(Some(HLOCAL(output.pbData.cast())));
        Ok(copy)
    }
}
