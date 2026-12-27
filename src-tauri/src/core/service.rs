use crate::{
    core::{logger::Logger, service_diagnostics, tray::Tray},
    utils::dirs,
};
use anyhow::{Context as _, Result, anyhow, bail};
use clash_verge_logging::{Type, logging};
use clash_verge_service_ipc::CoreConfig;
use compact_str::CompactString;
use once_cell::sync::Lazy;
use std::{
    borrow::Cow,
    env::current_exe,
    path::{Path, PathBuf},
    process::Command as StdCommand,
    time::Duration,
};
use tokio::sync::Mutex;

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
use std::fs;
#[cfg(target_os = "macos")]
use std::os::unix::fs::PermissionsExt as _;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ServiceStatus {
    Ready,
    NeedsReinstall,
    InstallRequired,
    UninstallRequired,
    ReinstallRequired,
    ForceReinstallRequired,
    Unavailable(String),
}

#[derive(Clone)]
pub struct ServiceManager(ServiceStatus);

#[cfg(target_os = "windows")]
fn uninstall_service() -> Result<()> {
    logging!(info, Type::Service, "uninstall service");

    use deelevate::{PrivilegeLevel, Token};
    use runas::Command as RunasCommand;
    use std::os::windows::process::CommandExt as _;

    // A previous version can still be executing from service-bin. Do not
    // overwrite or delete that binary until the SCM has stopped the service.
    let uninstall_path = dirs::service_path()?.with_file_name(format!("{}.exe", dirs::SERVICE_UNINSTALL_NAME));

    if !uninstall_path.exists() {
        bail!(format!("uninstaller not found: {uninstall_path:?}"));
    }

    let token = Token::with_current_process()?;
    let level = token.privilege_level()?;
    let status = match level {
        PrivilegeLevel::NotPrivileged => RunasCommand::new(uninstall_path).show(false).status()?,
        _ => StdCommand::new(uninstall_path).creation_flags(0x08000000).status()?,
    };

    if !status.success() {
        bail!(
            "failed to uninstall service with status {}",
            status.code().unwrap_or(-1)
        );
    }

    Ok(())
}

#[cfg(target_os = "windows")]
fn install_service() -> Result<()> {
    use std::process::Output;
    logging!(info, Type::Service, "install service");

    use deelevate::{PrivilegeLevel, Token};
    use runas::Command as RunasCommand;
    use std::os::windows::process::CommandExt as _;

    let install_path = prepare_windows_service_binaries()?;

    if !install_path.exists() {
        bail!(format!("installer not found: {install_path:?}"));
    }

    let token = Token::with_current_process()?;
    let level = token.privilege_level()?;
    let output = match level {
        PrivilegeLevel::NotPrivileged => {
            let status = RunasCommand::new(&install_path).show(false).status()?;
            Output {
                status,
                stdout: Vec::new(),
                stderr: Vec::new(),
            }
        }
        _ => {
            // StdCommand returns Output directly
            StdCommand::new(&install_path).creation_flags(0x08000000).output()?
        }
    };

    if let Some((code, err)) = check_output_error(&output) {
        let err = super::service_diagnostics::sanitize(&err);
        logging!(
            error,
            Type::Service,
            "failed to install service code: {}, details: {}",
            code,
            err
        );
        bail!("failed to install service code: {}, details: {}", code, err);
    }

    Ok(())
}

#[cfg(target_os = "windows")]
fn prepare_windows_service_binaries() -> Result<PathBuf> {
    let source_binary = dirs::service_path()?;
    let source_install = source_binary.with_file_name(format!("{}.exe", dirs::SERVICE_INSTALL_NAME));
    for path in [&source_binary, &source_install] {
        if !path.exists() {
            bail!(format!("service binary not found: {path:?}"));
        }
    }

    let stage_dir = dirs::app_home_dir()?.join("service-bin");
    fs::create_dir_all(&stage_dir).with_context(|| format!("failed to create service staging dir: {stage_dir:?}"))?;

    let staged_binary = stage_dir.join(
        source_binary
            .file_name()
            .ok_or_else(|| anyhow!("failed to resolve service binary file name: {source_binary:?}"))?,
    );
    let staged_install = stage_dir.join(
        source_install
            .file_name()
            .ok_or_else(|| anyhow!("failed to resolve service installer file name: {source_install:?}"))?,
    );
    copy_windows_service_binary(&source_binary, &staged_binary)?;
    copy_windows_service_binary(&source_install, &staged_install)?;
    Ok(staged_install)
}

#[cfg(target_os = "windows")]
fn copy_windows_service_binary(source: &Path, target: &Path) -> Result<()> {
    if target.exists() {
        fs::remove_file(target).with_context(|| format!("failed to remove stale staged binary: {target:?}"))?;
    }

    fs::copy(source, target)
        .with_context(|| format!("failed to stage service binary from {source:?} to {target:?}"))?;

    Ok(())
}

#[cfg(target_os = "linux")]
fn uninstall_service() -> Result<()> {
    logging!(info, Type::Service, "uninstall service");

    let staged = prepare_linux_service_binaries()?;
    let uninstall_path = staged.uninstall_path;

    if !uninstall_path.exists() {
        bail!(format!("uninstaller not found: {uninstall_path:?}"));
    }

    let uninstall_shell: String = uninstall_path.to_string_lossy().replace(" ", "\\ ");

    let elevator = crate::utils::help::linux_elevator();
    let status = if linux_running_as_root() {
        StdCommand::new(&uninstall_path).status()?
    } else {
        let result = StdCommand::new(&elevator)
            .arg("sh")
            .arg("-c")
            .arg(&uninstall_shell)
            .status()?;

        // 如果 pkexec 执行失败，回退到 sudo
        if !result.success() && elevator.contains("pkexec") {
            logging!(
                warn,
                Type::Service,
                "pkexec failed with code {}, falling back to sudo",
                result.code().unwrap_or(-1)
            );
            StdCommand::new("sudo")
                .arg("sh")
                .arg("-c")
                .arg(&uninstall_shell)
                .status()?
        } else {
            result
        }
    };
    logging!(
        info,
        Type::Service,
        "uninstall status code:{}",
        status.code().unwrap_or(-1)
    );

    if !status.success() {
        bail!(
            "failed to uninstall service with status {}",
            status.code().unwrap_or(-1)
        );
    }

    Ok(())
}

#[cfg(target_os = "linux")]
fn install_service() -> Result<()> {
    logging!(info, Type::Service, "install service");

    let staged = prepare_linux_service_binaries()?;
    let install_path = staged.install_path;

    if !install_path.exists() {
        bail!(format!("installer not found: {install_path:?}"));
    }

    let install_shell: String = install_path.to_string_lossy().replace(" ", "\\ ");

    let elevator = crate::utils::help::linux_elevator();
    let output = if linux_running_as_root() {
        StdCommand::new(&install_path).output()?
    } else {
        let result = StdCommand::new(&elevator)
            .arg("sh")
            .arg("-c")
            .arg(&install_shell)
            .output()?;

        // 如果 pkexec 执行失败，回退到 sudo
        if !result.status.success() && elevator.contains("pkexec") {
            logging!(
                warn,
                Type::Service,
                "pkexec failed with code {}, falling back to sudo",
                result.status.code().unwrap_or(-1)
            );
            StdCommand::new("sudo")
                .arg("sh")
                .arg("-c")
                .arg(&install_shell)
                .output()?
        } else {
            result
        }
    };

    if let Some((code, err)) = check_output_error(&output) {
        let err = super::service_diagnostics::sanitize(&err);
        logging!(
            error,
            Type::Service,
            "failed to install service code: {}, details: {}",
            code,
            err
        );
        bail!("failed to install service code: {}, details: {}", code, err);
    }

    Ok(())
}

#[cfg(target_os = "linux")]
fn linux_running_as_root() -> bool {
    use crate::core::handle;
    use tauri_plugin_clash_verge_sysinfo::is_current_app_handle_admin;
    let app_handle = handle::Handle::app_handle();
    is_current_app_handle_admin(app_handle)
}

#[cfg(target_os = "linux")]
struct LinuxServiceBinaries {
    install_path: PathBuf,
    uninstall_path: PathBuf,
}

#[cfg(target_os = "linux")]
fn prepare_linux_service_binaries() -> Result<LinuxServiceBinaries> {
    let current_exe = tauri::utils::platform::current_exe()?;
    let current_dir = current_exe
        .parent()
        .ok_or_else(|| anyhow!("failed to get current exe directory"))?;

    let source_binary = current_dir.join(dirs::SERVICE_BINARY_NAME);
    let source_install = current_dir.join(dirs::SERVICE_INSTALL_NAME);
    let source_uninstall = current_dir.join(dirs::SERVICE_UNINSTALL_NAME);

    for path in [&source_binary, &source_install, &source_uninstall] {
        if !path.exists() {
            bail!(format!("service binary not found: {path:?}"));
        }
    }

    let stage_dir = dirs::app_home_dir()?.join("service-bin");
    fs::create_dir_all(&stage_dir).with_context(|| format!("failed to create service staging dir: {stage_dir:?}"))?;

    let staged_binary = stage_dir.join(dirs::SERVICE_BINARY_NAME);
    let staged_install = stage_dir.join(dirs::SERVICE_INSTALL_NAME);
    let staged_uninstall = stage_dir.join(dirs::SERVICE_UNINSTALL_NAME);

    copy_linux_service_binary(&source_binary, &staged_binary)?;
    copy_linux_service_binary(&source_install, &staged_install)?;
    copy_linux_service_binary(&source_uninstall, &staged_uninstall)?;

    Ok(LinuxServiceBinaries {
        install_path: staged_install,
        uninstall_path: staged_uninstall,
    })
}

#[cfg(target_os = "linux")]
fn copy_linux_service_binary(source: &Path, target: &Path) -> Result<()> {
    if target.exists() {
        fs::remove_file(target).with_context(|| format!("failed to remove stale staged binary: {target:?}"))?;
    }

    fs::copy(source, target)
        .with_context(|| format!("failed to stage service binary from {source:?} to {target:?}"))?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        let metadata = fs::metadata(target).with_context(|| format!("failed to read metadata for {target:?}"))?;
        let mut permissions = metadata.permissions();
        let mode = permissions.mode();
        if mode & 0o111 != 0o111 {
            permissions.set_mode(mode | 0o755);
            fs::set_permissions(target, permissions)
                .with_context(|| format!("failed to set executable permission for {target:?}"))?;
        }
    }

    Ok(())
}

#[cfg(target_os = "macos")]
fn uninstall_service() -> Result<()> {
    logging!(info, Type::Service, "uninstall service");

    let staged = prepare_macos_service_binaries()?;
    let uninstall_path = staged.uninstall_path;

    let uninstall_shell = uninstall_path.to_string_lossy().replace('\'', "'\\''");

    // clash_verge_i18n::sync_locale(Config::verge().await.latest_arc().language.as_deref());

    let prompt = clash_verge_i18n::t!("service.adminUninstallPrompt");
    let prompt = prompt.replace('"', "\\\"");
    let shell_command = format!("cd / && '{}'", uninstall_shell);
    let command = format!(r#"do shell script "{shell_command}" with administrator privileges with prompt "{prompt}""#);

    // logging!(debug, Type::Service, "uninstall command: {}", command);

    let status = StdCommand::new("osascript")
        .current_dir("/")
        .args(vec!["-e", &command])
        .status()?;

    if !status.success() {
        bail!(
            "failed to uninstall service with status {}",
            status.code().unwrap_or(-1)
        );
    }

    Ok(())
}

#[cfg(target_os = "macos")]
fn install_service() -> Result<()> {
    logging!(info, Type::Service, "install service");

    let staged = prepare_macos_service_binaries()?;
    let install_path = staged.install_path;

    let install_shell = install_path.to_string_lossy().replace('\'', "'\\''");

    // clash_verge_i18n::sync_locale(Config::verge().await.latest_arc().language.as_deref());

    let gid = tauri_plugin_clash_verge_sysinfo::current_gid();
    let prompt = clash_verge_i18n::t!("service.adminInstallPrompt");
    let prompt = prompt.replace('"', "\\\"");
    let shell_command = format!("cd / && BLUELAYER_SERVICE_GID={gid} '{}'", install_shell);
    let command = format!(r#"do shell script "{shell_command}" with administrator privileges with prompt "{prompt}""#);

    let output = StdCommand::new("osascript")
        .current_dir("/")
        .args(vec!["-e", &command])
        .output()?;
    if let Some((code, err)) = check_output_error(&output) {
        let err = super::service_diagnostics::sanitize(&err);
        logging!(
            error,
            Type::Service,
            "failed to install service code: {}, details: {}",
            code,
            err
        );
        bail!("failed to install service code: {}, details: {}", code, err);
    }

    Ok(())
}

#[cfg(target_os = "macos")]
fn ensure_macos_executable(path: &Path) -> Result<()> {
    let metadata = fs::metadata(path).with_context(|| format!("failed to read metadata for {path:?}"))?;
    let mut permissions = metadata.permissions();
    let mode = permissions.mode();
    if mode & 0o111 != 0o111 {
        permissions.set_mode(mode | 0o755);
        fs::set_permissions(path, permissions)
            .with_context(|| format!("failed to set executable permission for {path:?}"))?;
    }
    Ok(())
}

#[cfg(target_os = "macos")]
struct MacosServiceBinaries {
    install_path: PathBuf,
    uninstall_path: PathBuf,
}

#[cfg(target_os = "macos")]
fn prepare_macos_service_binaries() -> Result<MacosServiceBinaries> {
    let source_binary = dirs::service_path()?;
    let source_install = source_binary.with_file_name(dirs::SERVICE_INSTALL_NAME);
    let source_uninstall = source_binary.with_file_name(dirs::SERVICE_UNINSTALL_NAME);

    for path in [&source_binary, &source_install, &source_uninstall] {
        if !path.exists() {
            bail!(format!("service binary not found: {path:?}"));
        }
    }

    let stage_dir = dirs::app_home_dir()?.join("service-bin");
    fs::create_dir_all(&stage_dir).with_context(|| format!("failed to create service staging dir: {stage_dir:?}"))?;

    let staged_binary = stage_dir.join(dirs::SERVICE_BINARY_NAME);
    let staged_install = stage_dir.join(dirs::SERVICE_INSTALL_NAME);
    let staged_uninstall = stage_dir.join(dirs::SERVICE_UNINSTALL_NAME);

    copy_macos_service_binary(&source_binary, &staged_binary)?;
    copy_macos_service_binary(&source_install, &staged_install)?;
    copy_macos_service_binary(&source_uninstall, &staged_uninstall)?;

    Ok(MacosServiceBinaries {
        install_path: staged_install,
        uninstall_path: staged_uninstall,
    })
}

#[cfg(target_os = "macos")]
fn copy_macos_service_binary(source: &Path, target: &Path) -> Result<()> {
    if target.exists() {
        fs::remove_file(target).with_context(|| format!("failed to remove stale staged binary: {target:?}"))?;
    }

    fs::copy(source, target)
        .with_context(|| format!("failed to stage service binary from {source:?} to {target:?}"))?;
    ensure_macos_executable(target)?;
    Ok(())
}

fn check_output_error(output: &std::process::Output) -> Option<(i32, Cow<'_, str>)> {
    if output.status.success() {
        return None;
    }
    let code = output.status.code().unwrap_or(-1);
    let stderr = String::from_utf8_lossy(&output.stderr);
    if !stderr.is_empty() {
        return Some((code, stderr));
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    if !stdout.is_empty() {
        return Some((code, stdout));
    }
    Some((code, Cow::Borrowed("Unknown error")))
}

fn reinstall_service() -> Result<()> {
    logging!(info, Type::Service, "reinstall service");

    // 先卸载服务
    if let Err(err) = uninstall_service() {
        logging!(warn, Type::Service, "failed to uninstall service: {}", err);
    }

    // 再安装服务
    match install_service() {
        Ok(_) => Ok(()),
        Err(err) => {
            bail!(format!("failed to install service: {err}"))
        }
    }
}

/// 强制重装服务（UI修复按钮）
fn force_reinstall_service() -> Result<()> {
    logging!(info, Type::Service, "用户请求强制重装服务");
    reinstall_service().map_err(|err| {
        logging!(error, Type::Service, "强制重装服务失败: {}", err);
        err
    })
}

/// 尝试使用服务启动core
pub(super) async fn start_with_existing_service(clash_core: &str, config_yaml: &str) -> Result<()> {
    logging!(info, Type::Service, "尝试使用现有服务启动核心");

    let bin_ext = if cfg!(windows) { ".exe" } else { "" };
    let bin_path = current_exe()?.with_file_name(format!("{clash_core}{bin_ext}"));

    let payload = clash_verge_service_ipc::ClashConfig {
        core_config: CoreConfig {
            config_yaml: config_yaml.to_owned(),
            core_path: dirs::path_to_str(&bin_path)?.into(),
            core_ipc_path: dirs::path_to_str(&dirs::ipc_path()?)?.into(),
            config_dir: dirs::path_to_str(&dirs::app_home_dir()?)?.into(),
        },
        log_config: Logger::global().service_writer_config()?,
    };

    let response = clash_verge_service_ipc::start_clash(&payload)
        .await
        .map_err(|_| anyhow!("服务启动失败，请检查服务版本及运行配置大小"))?;
    if response.code != 0 {
        bail!("服务未能启动内核");
    }

    logging!(info, Type::Service, "服务成功启动核心");
    Ok(())
}

// Called only after Mihomo accepted a hot reload. Never keep a stale watchdog
// configuration if the client and daemon disagree about the running core.
pub(crate) async fn sync_service_runtime(config_yaml: &str) -> Result<()> {
    let response = clash_verge_service_ipc::sync_runtime(config_yaml)
        .await
        .map_err(|_| anyhow!("服务同步失败"))?;
    if response.code != 0 {
        bail!("服务需要重新启动内核");
    }
    Ok(())
}

// 以服务启动core
pub(super) async fn run_core_by_service(clash_core: &str, config_yaml: &str) -> Result<()> {
    anyhow::ensure!(!config_yaml.trim().is_empty(), "运行配置为空");
    logging!(info, Type::Service, "正在尝试通过服务启动核心");

    SERVICE_MANAGER.lock().await.refresh().await?;

    logging!(info, Type::Service, "服务已运行且版本匹配，直接使用");
    start_with_existing_service(clash_core, config_yaml).await
}

pub(super) async fn get_clash_logs_by_service() -> Result<Vec<CompactString>> {
    logging!(info, Type::Service, "正在获取服务模式下的 Clash 日志");

    let response = clash_verge_service_ipc::get_clash_logs()
        .await
        .context("无法连接到 Bluelayer Service")?;

    if response.code > 0 {
        let err_msg = response.message;
        logging!(error, Type::Service, "获取服务模式下的 Clash 日志失败: {}", err_msg);
        bail!(err_msg);
    }

    logging!(info, Type::Service, "成功获取服务模式下的 Clash 日志");
    Ok(response.data.unwrap_or_default())
}

/// 通过服务停止core
pub(crate) async fn stop_core_by_service() -> Result<()> {
    logging!(info, Type::Service, "通过服务停止核心 (IPC)");

    let response = clash_verge_service_ipc::stop_clash()
        .await
        .context("无法连接到 Bluelayer Service")?;

    if response.code > 0 {
        let err_msg = response.message;
        logging!(error, Type::Service, "停止核心失败: {}", err_msg);
        bail!(err_msg);
    }

    logging!(info, Type::Service, "服务成功停止核心");
    Ok(())
}

/// Background probes must not enter the retry loop used by installation and core control.
pub async fn is_service_available() -> Result<bool> {
    Ok(probe_service_state().await? == clash_verge_service_ipc::ServiceAvailability::Ready)
}

async fn probe_service_state() -> Result<clash_verge_service_ipc::ServiceAvailability> {
    let probe = async {
        #[cfg(unix)]
        {
            use std::os::unix::fs::FileTypeExt as _;
            match Path::new(clash_verge_service_ipc::IPC_PATH).symlink_metadata() {
                Ok(metadata) => anyhow::ensure!(metadata.file_type().is_socket(), "Unexpected service IPC file"),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    return clash_verge_service_ipc::service_without_endpoint().await;
                }
                Err(error) => return Err(error.into()),
            }
        }
        clash_verge_service_ipc::probe_availability().await
    };
    tokio::time::timeout(Duration::from_millis(750), probe)
        .await
        .context("Service IPC availability check timed out")
        .and_then(|result| result)
        .map_err(|error| {
            let detail = service_diagnostics::sanitize(&format!("{error:#}"));
            logging!(
                warn,
                Type::Service,
                "[ServiceDiag] availability_failed cause={}",
                detail
            );
            anyhow::anyhow!(detail)
        })
}

// TUN startup and explicit enable may wait for a pending daemon. UI/tray
// probes and genuinely absent services never pay this delay.
pub(crate) async fn service_ready_for_tun_startup() -> bool {
    wait_for_pending_service(probe_service_state, crate::constants::timing::SERVICE_WAIT_MAX).await
}

/// Verify the live Windows service before handing it a TUN configuration.
/// ServiceManager::refresh can install or repair a service, so do not use it here.
#[cfg(windows)]
pub(crate) async fn windows_tun_service_ready() -> anyhow::Result<()> {
    if !service_ready_for_tun_startup().await {
        bail!("虚拟网卡服务未就绪，请在设置中安装或修复服务，或以管理员身份重新启动客户端");
    }
    let version = match tokio::time::timeout(Duration::from_millis(750), clash_verge_service_ipc::get_version()).await {
        Ok(Ok(reply)) if reply.code == 0 => reply.data,
        _ => None,
    };
    match version.as_deref() {
        Some(value) if value == clash_verge_service_ipc::VERSION => Ok(()),
        Some(_) => bail!("虚拟网卡服务版本不匹配，请修复服务或以管理员身份重新启动客户端"),
        None => bail!("无法确认虚拟网卡服务版本，请修复服务或以管理员身份重新启动客户端"),
    }
}

async fn wait_for_pending_service<F>(mut probe: impl FnMut() -> F, budget: Duration) -> bool
where
    F: Future<Output = Result<clash_verge_service_ipc::ServiceAvailability>>,
{
    use clash_verge_service_ipc::ServiceAvailability;
    tokio::time::timeout(budget, async {
        loop {
            match probe().await {
                Ok(ServiceAvailability::Ready) => return true,
                Ok(ServiceAvailability::Pending) => {
                    tokio::time::sleep(crate::constants::timing::SERVICE_WAIT_INTERVAL).await
                }
                _ => return false,
            }
        }
    })
    .await
    .unwrap_or(false)
}

#[cfg(test)]
mod startup_tests {
    use super::*;
    use clash_verge_service_ipc::ServiceAvailability::*;
    use std::future::ready;

    #[tokio::test]
    async fn tun_startup_waits_only_for_pending_service() {
        for (states, expected) in [
            (vec![Pending, Ready], true),
            (vec![NotInstalled], false),
            (vec![Stopped], false),
            (vec![Ready], true),
        ] {
            let mut states = states.into_iter();
            let result = wait_for_pending_service(
                || ready(Ok(states.next().expect("unexpected retry"))),
                Duration::from_secs(2),
            )
            .await;
            assert_eq!(result, expected);
            assert!(states.next().is_none());
        }
        assert!(!wait_for_pending_service(|| ready(Ok(Pending)), Duration::from_millis(20)).await);
    }
}

pub async fn wait_and_check_service_available(status: &mut ServiceManager) -> Result<()> {
    wait_for_service_ipc(status, "Waiting for service to be available").await
}

async fn wait_for_service_ipc(status: &mut ServiceManager, reason: &str) -> Result<()> {
    status.0 = ServiceStatus::Unavailable(reason.into());
    let config = ServiceManager::config();
    let started = tokio::time::Instant::now();
    let deadline = started + Duration::from_secs(15);
    let mut attempts = 0;
    let error = loop {
        attempts += 1;
        let attempt_deadline = deadline.min(tokio::time::Instant::now() + Duration::from_millis(750));
        let error = match tokio::time::timeout_at(attempt_deadline, clash_verge_service_ipc::get_version()).await {
            Ok(Ok(version))
                if version.code == 0 && version.data.as_deref() == Some(clash_verge_service_ipc::VERSION) =>
            {
                status.0 = ServiceStatus::Ready;
                logging!(
                    info,
                    Type::Service,
                    "[ServiceDiag] ipc_ready attempts={} elapsed_ms={}",
                    attempts,
                    started.elapsed().as_millis()
                );
                return Ok(());
            }
            Ok(Ok(_)) => anyhow!("Service version mismatch"),
            Ok(Err(error)) => error,
            Err(_) => anyhow!("IPC handshake timed out"),
        };
        if tokio::time::Instant::now() >= deadline {
            break error;
        }
        tokio::time::sleep_until(deadline.min(tokio::time::Instant::now() + config.retry_delay)).await;
        if tokio::time::Instant::now() >= deadline {
            break error;
        }
    };
    logging!(
        error,
        Type::Service,
        "[ServiceDiag] ipc_wait_failed attempts={} elapsed_ms={} cause={}",
        attempts,
        started.elapsed().as_millis(),
        super::service_diagnostics::sanitize(&format!("{error:#}"))
    );
    let error = error.context("虚拟网卡服务未能在 15 秒内就绪，请检查日志中的 [ServiceDiag] 服务状态");
    status.0 = ServiceStatus::Unavailable(error.to_string());
    Err(error)
}

pub fn is_service_ipc_path_exists() -> bool {
    Path::new(clash_verge_service_ipc::IPC_PATH).exists()
}

impl ServiceManager {
    pub fn default() -> Self {
        Self(ServiceStatus::Unavailable("Need Checks".into()))
    }

    pub const fn config() -> clash_verge_service_ipc::IpcConfig {
        clash_verge_service_ipc::IpcConfig {
            default_timeout: Duration::from_millis(150),
            retry_delay: Duration::from_millis(250),
            max_retries: 20,
        }
    }

    pub async fn init(&mut self) -> Result<()> {
        if let Err(e) = clash_verge_service_ipc::connect().await {
            self.0 = ServiceStatus::Unavailable("服务连接失败: {e}".to_string());
            return Err(e);
        }
        Ok(())
    }

    pub fn current(&self) -> ServiceStatus {
        self.0.clone()
    }

    pub async fn refresh(&mut self) -> Result<()> {
        let status = self.check_service_comprehensive().await;
        self.0 = status.clone();
        self.handle_service_status(&status).await
    }

    /// 综合服务状态检查（一次性完成所有检查）
    pub async fn check_service_comprehensive(&self) -> ServiceStatus {
        if clash_verge_service_ipc::is_reinstall_service_needed().await {
            ServiceStatus::NeedsReinstall
        } else {
            ServiceStatus::Ready
        }
    }

    /// 根据服务状态执行相应操作
    pub async fn handle_service_status(&mut self, status: &ServiceStatus) -> Result<()> {
        let result = self.apply_service_status(status).await;
        if let Err(error) = &result {
            let operation = match status {
                ServiceStatus::InstallRequired => "install",
                ServiceStatus::UninstallRequired => "uninstall",
                ServiceStatus::ForceReinstallRequired => "repair",
                ServiceStatus::NeedsReinstall | ServiceStatus::ReinstallRequired => "reinstall",
                _ => "check",
            };
            super::service_diagnostics::log_failure(operation, error).await;
        }
        result
    }

    async fn apply_service_status(&mut self, status: &ServiceStatus) -> Result<()> {
        match status {
            ServiceStatus::Ready => {
                logging!(info, Type::Service, "服务就绪，直接启动");
                self.0 = ServiceStatus::Ready;
            }
            ServiceStatus::NeedsReinstall | ServiceStatus::ReinstallRequired => {
                logging!(info, Type::Service, "服务需要重装，执行重装流程");
                reinstall_service()?;
                wait_and_check_service_available(self).await?;
            }
            ServiceStatus::ForceReinstallRequired => {
                logging!(info, Type::Service, "服务需要强制重装，执行强制重装流程");
                force_reinstall_service()?;
                wait_and_check_service_available(self).await?;
            }
            ServiceStatus::InstallRequired => {
                logging!(info, Type::Service, "需要安装服务，执行安装流程");
                install_service()?;
                wait_and_check_service_available(self).await?;
            }
            ServiceStatus::UninstallRequired => {
                logging!(info, Type::Service, "服务需要卸载，执行卸载流程");
                uninstall_service()?;
                self.0 = ServiceStatus::Unavailable("Service Uninstalled".into());
            }
            ServiceStatus::Unavailable(reason) => {
                logging!(info, Type::Service, "服务不可用: {}，将使用Sidecar模式", reason);
                self.0 = ServiceStatus::Unavailable(reason.clone());
                return Err(anyhow::anyhow!("服务不可用: {}", reason));
            }
        }

        // 防止服务安装成功后，内核未完全启动导致系统托盘无法获取代理节点信息
        Tray::global().update_menu().await?;
        Ok(())
    }
}

pub static SERVICE_MANAGER: Lazy<Mutex<ServiceManager>> = Lazy::new(|| Mutex::new(ServiceManager::default()));
