mod core;

#[cfg(feature = "client")]
mod client;

#[cfg(all(windows, any(feature = "client", feature = "standalone")))]
mod windows_scm;
#[cfg(all(windows, feature = "client"))]
pub use windows_scm::confirm_windows_service_removal;

#[cfg(all(windows, feature = "standalone"))]
pub mod windows_service;

#[cfg(windows)]
pub fn installed_service_dir() -> std::io::Result<std::path::PathBuf> {
    use winreg::{
        RegKey,
        enums::{HKEY_LOCAL_MACHINE, KEY_READ, KEY_WOW64_64KEY},
    };
    let key = RegKey::predef(HKEY_LOCAL_MACHINE)
        .open_subkey_with_flags(r"SOFTWARE\Microsoft\Windows\CurrentVersion", KEY_READ | KEY_WOW64_64KEY)?;
    let common: std::ffi::OsString = key.get_value("CommonFilesDir")?;
    let root = std::path::PathBuf::from(common);
    if !root.is_absolute() {
        return Err(std::io::Error::other("Invalid CommonFilesDir"));
    }
    Ok(root.join(r"Bluelayer\DesktopService"))
}

pub use core::{ClashConfig, CoreConfig, IpcCommand, WriterConfig};

#[cfg(feature = "standalone")]
pub use core::{run_ipc_server, stop_ipc_server};

#[cfg(feature = "client")]
pub use client::*;

#[cfg(all(unix, not(feature = "test")))]
pub static IPC_PATH: &str = "/tmp/bluelayer/bluelayer-mihomo-service.sock";
#[cfg(all(windows, not(feature = "test")))]
pub static IPC_PATH: &str = r"\\.\pipe\bluelayer-mihomo-service";

#[cfg(all(feature = "test", unix))]
pub static IPC_PATH: &str = "/tmp/bluelayer/bluelayer-mihomo-service-test.sock";
#[cfg(all(feature = "test", windows))]
pub static IPC_PATH: &str = r"\\.\pipe\bluelayer-mihomo-service-test";

#[cfg(any(feature = "standalone", feature = "client"))]
pub static IPC_AUTH_EXPECT: &str = r#"Bluelayer service IPC channel; keep traffic isolated."#;

// A path-only daemon cannot start the in-memory client. Trigger the existing
// installer on upgrades without changing the crate dependency version.
pub static VERSION: &str = concat!(env!("CARGO_PKG_VERSION"), "-memory.1");

pub const MACOS_SERVICE_STARTUP_LOG: &str = "/Library/Logs/Bluelayer/service-startup.log";

#[cfg(all(test, feature = "standalone"))]
mod tests {
    #[test]
    fn launchd_captures_startup_errors_without_dumping_core_stdout() {
        let plist = include_str!("../resources/launchd.plist.tmpl");
        assert!(plist.contains(super::MACOS_SERVICE_STARTUP_LOG));
        assert!(plist.contains("<key>StandardErrorPath</key>"));
        assert!(!plist.contains("<key>StandardOutPath</key>"));
    }
}

/// Only a missing endpoint or an explicitly refused Unix socket is reusable.
/// In particular, a timeout, permission error or symlink is not evidence of staleness.
#[cfg(all(unix, any(feature = "client", feature = "standalone")))]
pub async fn ensure_ipc_idle(path: &std::path::Path) -> std::io::Result<()> {
    use std::{
        io::{Error, ErrorKind},
        os::unix::fs::FileTypeExt,
        time::Duration,
    };
    match tokio::fs::symlink_metadata(path).await {
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e),
        Ok(m) if !m.file_type().is_socket() => return Err(Error::new(ErrorKind::AlreadyExists, "Unexpected IPC file")),
        Ok(_) => {}
    }
    match tokio::time::timeout(Duration::from_millis(750), tokio::net::UnixStream::connect(path)).await {
        Ok(Err(e)) if matches!(e.kind(), ErrorKind::ConnectionRefused | ErrorKind::NotFound) => Ok(()),
        Ok(Err(e)) => Err(e),
        Ok(Ok(_)) => Err(Error::new(ErrorKind::AddrInUse, "IPC listener already active")),
        Err(_) => Err(Error::new(ErrorKind::TimedOut, "IPC listener did not respond")),
    }
}
