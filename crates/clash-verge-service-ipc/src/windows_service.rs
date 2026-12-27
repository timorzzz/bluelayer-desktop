//! Windows installer and Settings share one SCM lifecycle. Only an explicitly
//! selected service is restored. Preferences survive removal of the app directory.
use crate::{IPC_AUTH_EXPECT, IPC_PATH, IpcCommand, core::structure::Response};
use anyhow::{Context as _, Result, bail, ensure};
use kode_bridge::IpcHttpClient;
use platform_lib::{
    service::{Service, ServiceAccess, ServiceErrorControl, ServiceInfo, ServiceStartType, ServiceState, ServiceType},
    service_manager::{ServiceManager, ServiceManagerAccess},
};
use sha2::{Digest as _, Sha256};
use std::{
    env,
    ffi::OsStr,
    fs, io,
    os::windows::fs::MetadataExt as _,
    path::{Path, PathBuf},
    thread,
    time::{Duration, Instant},
};
use winreg::{
    RegKey,
    enums::{HKEY_LOCAL_MACHINE, KEY_READ, KEY_SET_VALUE, KEY_WOW64_64KEY},
};

const NAME: &str = "bluelayer_mihomo_service";
const BINARY: &str = "bluelayer-mihomo-service.exe";
const PREFERENCE: &str = r"SOFTWARE\uk.bluelayer.client\Installer";
const VALUE: &str = "RestoreService";
const TIMEOUT: Duration = Duration::from_secs(15);
const POLL: Duration = Duration::from_millis(100);
const NOT_INSTALLED: i32 = 1060;
const MARKED_FOR_DELETE: i32 = 1072;

// Original x64 service + installer pairs from beta.9 and beta.10, respectively.
// Both packaging modes shipped the same pair for each release. Never execute,
// elevate, or copy a binary from this legacy user-writable location.
const LEGACY_PAIRS: [(&str, &str); 2] = [
    (
        "610922d69b88912044fa014f39d7ab289c656a3ce0514020f2c0d9342258e9ab",
        "868e7ec4c095deded8bd96f0601a8fd0757d39a5e8f9cd582e6fe3acd896b12a",
    ),
    (
        "32ee9fea2d88f144caffa415fe3259556a2e24d1d9fb381c17e68ea63dfbea10",
        "51b1a89e25d2d1cc189a56b86a519c50e1c8f97aaa4df403a88b257be961e6c3",
    ),
];

fn legacy_digest(path: &Path) -> Option<String> {
    use io::Read as _;
    let meta = path.symlink_metadata().ok()?;
    const LIMIT: u64 = 32 * 1024 * 1024;
    if !meta.is_file() || meta.file_attributes() & 0x400 != 0 || meta.len() > LIMIT {
        return None;
    }
    let mut hash = Sha256::new();
    let read = io::copy(&mut fs::File::open(path).ok()?.take(LIMIT + 1), &mut hash).ok()?;
    (read == meta.len()).then(|| format!("{:x}", hash.finalize()))
}

fn legacy_pair() -> bool {
    let Some(root) = env::var_os("APPDATA").map(PathBuf::from).filter(|p| p.is_absolute()) else {
        return false;
    };
    let dir = root.join(r"uk.bluelayer.client\service-bin");
    let Some(image) = legacy_digest(&dir.join(BINARY)) else {
        return false;
    };
    let Some(helper) = legacy_digest(&dir.join("bluelayer-mihomo-service-install.exe")) else {
        return false;
    };
    LEGACY_PAIRS.contains(&(image.as_str(), helper.as_str()))
}

fn preference() -> Result<Option<bool>> {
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

fn remember(enabled: bool) -> Result<()> {
    let (key, _) =
        RegKey::predef(HKEY_LOCAL_MACHINE).create_subkey_with_flags(PREFERENCE, KEY_SET_VALUE | KEY_WOW64_64KEY)?;
    key.set_value(VALUE, &u32::from(enabled))?;
    Ok(())
}

fn open(scm: &ServiceManager, access: ServiceAccess) -> Result<Option<Service>> {
    let deadline = Instant::now() + TIMEOUT;
    loop {
        match scm.open_service(
            NAME,
            ServiceAccess::QUERY_STATUS | ServiceAccess::QUERY_CONFIG | ServiceAccess::STOP | access,
        ) {
            Ok(service) => return Ok(Some(service)),
            Err(platform_lib::Error::Winapi(e)) if e.raw_os_error() == Some(NOT_INSTALLED) => return Ok(None),
            Err(platform_lib::Error::Winapi(e)) if e.raw_os_error() == Some(MARKED_FOR_DELETE) => {
                ensure!(
                    Instant::now() < deadline,
                    "Timed out waiting for Bluelayer service deletion"
                );
                thread::sleep(POLL);
            }
            Err(err) => return Err(err.into()),
        }
    }
}

fn stop(service: &Service) -> Result<()> {
    let deadline = Instant::now() + TIMEOUT;
    let mut sent = false;
    loop {
        match service.query_status()?.current_state {
            ServiceState::Stopped => return Ok(()),
            ServiceState::Running | ServiceState::Paused if !sent => {
                if let Err(err) = service.stop()
                    && service.query_status()?.current_state != ServiceState::Stopped
                {
                    return Err(err.into());
                }
                sent = true;
            }
            _ => {}
        }
        ensure!(Instant::now() < deadline, "Timed out stopping Bluelayer service");
        thread::sleep(POLL);
    }
}

// Explicit opt-out wins even when a previous purge was interrupted. Old
// uninstallers leave no preference, so inspect a verified pair only once.
fn prepare(scm: &ServiceManager) -> Result<()> {
    let existing = open(scm, ServiceAccess::empty())?;
    let wanted = match existing.as_ref() {
        Some(svc) => svc.query_config()?.start_type != ServiceStartType::Disabled && preference()? != Some(false),
        None => preference()?.unwrap_or_else(legacy_pair),
    };
    remember(wanted)?;
    if let Some(svc) = existing {
        stop(&svc)?;
    }
    Ok(())
}

fn verify(service: &Service, path: &Path) -> Result<()> {
    let config = service.query_config()?;
    let image = config.executable_path.to_str().context("Invalid service image path")?;
    ensure!(
        Path::new(image.trim_matches('"')) == path,
        "Unexpected service image path"
    );
    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build()?;
    runtime.block_on(async {
        let client = IpcHttpClient::new(Path::new(IPC_PATH))?;
        tokio::time::timeout(TIMEOUT, async {
            loop {
                match service.query_status()?.current_state {
                    ServiceState::Running => {
                        let request = client
                            .get(IpcCommand::GetVersion.as_ref())
                            .header("X-IPC-Magic", IPC_AUTH_EXPECT)
                            .timeout(Duration::from_secs(1))
                            .send()
                            .await;
                        if let Ok(response) = request {
                            let version = response.json::<Response<String>>()?;
                            ensure!(
                                version.code == 0 && version.data.as_deref() == Some(crate::VERSION),
                                "Bluelayer service IPC version mismatch"
                            );
                            return Ok(());
                        }
                    }
                    ServiceState::StartPending => {}
                    _ => bail!("Bluelayer service stopped before IPC became ready"),
                }
                tokio::time::sleep(POLL).await;
            }
        })
        .await
        .context("Timed out waiting for Bluelayer service IPC")?
    })
}

fn register(scm: &ServiceManager, automatic: bool) -> Result<()> {
    let image = env::current_exe()?.with_file_name(BINARY);
    if automatic {
        ensure!(
            image == crate::installed_service_dir()?.join(BINARY),
            "Unexpected service recovery directory"
        );
    }
    ensure!(image.is_file(), "Bluelayer service binary is missing");
    let info = ServiceInfo {
        name: NAME.into(),
        display_name: "Bluelayer Mihomo Service".into(),
        service_type: ServiceType::OWN_PROCESS,
        start_type: ServiceStartType::AutoStart,
        error_control: ServiceErrorControl::Normal,
        executable_path: image,
        launch_arguments: vec![],
        dependencies: vec![],
        account_name: None,
        account_password: None,
    };
    let access = ServiceAccess::CHANGE_CONFIG | ServiceAccess::START;
    let svc = if let Some(svc) = open(scm, access)? {
        stop(&svc)?;
        svc.change_config(&info)?;
        svc
    } else {
        scm.create_service(
            &info,
            access | ServiceAccess::QUERY_STATUS | ServiceAccess::QUERY_CONFIG,
        )?
    };
    svc.set_description("Bluelayer Mihomo Service helps to launch mihomo core")?;
    svc.start(&[] as &[&OsStr])?;
    verify(&svc, &info.executable_path)?;
    remember(true)
}

pub fn install() -> Result<()> {
    let scm = ServiceManager::local_computer(
        None::<&str>,
        ServiceManagerAccess::CONNECT | ServiceManagerAccess::CREATE_SERVICE,
    )?;
    let args = env::args().skip(1).collect::<Vec<_>>();
    match args.as_slice() {
        [] => register(&scm, false),
        [arg] if arg == "--prepare" => prepare(&scm),
        [arg] if arg == "--restore" => {
            if preference()? == Some(true) {
                register(&scm, true)?;
            }
            Ok(())
        }
        _ => bail!("Unsupported service installation option"),
    }
}

pub fn uninstall() -> Result<()> {
    let args = env::args().skip(1).collect::<Vec<_>>();
    let preserve = match args.as_slice() {
        [] => false, // Settings: user explicitly removed the service.
        [arg] if arg == "--purge" => false,
        [arg] if arg == "--preserve" => true,
        _ => bail!("Unsupported service removal option"),
    };
    if !preserve {
        remember(false)?;
    }
    let scm = ServiceManager::local_computer(None::<&str>, ServiceManagerAccess::CONNECT)?;
    if let Some(svc) = open(&scm, ServiceAccess::DELETE)? {
        if preserve {
            remember(svc.query_config()?.start_type != ServiceStartType::Disabled && preference()? != Some(false))?;
        }
        stop(&svc)?;
        svc.delete()?;
        drop(svc);
        ensure!(
            open(&scm, ServiceAccess::empty())?.is_none(),
            "Bluelayer service is still registered"
        );
    }
    Ok(())
}
