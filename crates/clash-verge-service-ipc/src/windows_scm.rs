//! Read-only checks shared by the Windows service helper and desktop client.
use anyhow::{Context as _, Result, bail, ensure};
use platform_lib::{service::ServiceAccess, service_manager::ServiceManager};
use std::{
    io, thread,
    time::{Duration, Instant},
};
use winreg::{
    RegKey,
    enums::{HKEY_LOCAL_MACHINE, KEY_READ, KEY_WOW64_64KEY},
};

pub(crate) const NAME: &str = "bluelayer_mihomo_service";
pub(crate) const PREFERENCE: &str = r"SOFTWARE\uk.bluelayer.client\Installer";
pub(crate) const VALUE: &str = "RestoreService";
pub(crate) const NOT_INSTALLED: i32 = 1060;
pub(crate) const MARKED_FOR_DELETE: i32 = 1072;

pub(crate) fn preference() -> Result<Option<bool>> {
    let value = RegKey::predef(HKEY_LOCAL_MACHINE)
        .open_subkey_with_flags(PREFERENCE, KEY_READ | KEY_WOW64_64KEY)
        .and_then(|key| key.get_value::<u32, _>(VALUE));
    match value {
        Ok(0) => Ok(Some(false)),
        Ok(1) => Ok(Some(true)),
        Ok(_) => bail!("Invalid service preference"),
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(err.into()),
    }
}

// DeleteService marks an entry for deletion. Even after our own handle is
// dropped, a concurrent status probe may keep OpenService working briefly.
pub(crate) fn wait_for_removal(scm: &ServiceManager, budget: Duration) -> Result<()> {
    let deadline = Instant::now() + budget;
    loop {
        match scm.open_service(NAME, ServiceAccess::QUERY_STATUS) {
            Ok(handle) => drop(handle),
            Err(platform_lib::Error::Winapi(err)) if err.raw_os_error() == Some(NOT_INSTALLED) => return Ok(()),
            Err(platform_lib::Error::Winapi(err)) if err.raw_os_error() == Some(MARKED_FOR_DELETE) => {}
            Err(err) => return Err(err).context("Unable to confirm Windows service removal"),
        }
        let remaining = deadline.saturating_duration_since(Instant::now());
        ensure!(
            !remaining.is_zero(),
            "Windows 仍在删除虚拟网卡服务，请关闭服务管理窗口后重试"
        );
        thread::sleep(remaining.min(Duration::from_millis(100)));
    }
}

// Older helpers can exit 1 while another open handle is being released.
// Only reconcile an explicit removal if both persisted intent and SCM agree.
#[cfg(feature = "client")]
pub fn confirm_windows_service_removal() -> Result<()> {
    use platform_lib::service_manager::ServiceManagerAccess;
    let scm = ServiceManager::local_computer(None::<&str>, ServiceManagerAccess::CONNECT)?;
    wait_for_removal(&scm, Duration::from_secs(2))?;
    ensure!(preference()? == Some(false), "未能确认虚拟网卡服务的卸载设置");
    Ok(())
}
