use super::{CmdResult, StringifyErr as _};
use crate::core::{
    service::{self, SERVICE_MANAGER, ServiceStatus},
    service_diagnostics,
};
use smartstring::SmartString;

async fn execute_service_operation_sync(status: ServiceStatus, op_type: &str) -> CmdResult {
    if let Err(e) = SERVICE_MANAGER.lock().await.handle_service_status(&status).await {
        let emsg = format!(
            "{} Service failed: {}",
            op_type,
            service_diagnostics::sanitize(&format!("{e:#}"))
        );
        return Err(SmartString::from(emsg));
    }
    Ok(())
}

#[tauri::command]
pub async fn install_service() -> CmdResult {
    execute_service_operation_sync(ServiceStatus::InstallRequired, "Install").await
}

#[tauri::command]
pub async fn uninstall_service() -> CmdResult {
    #[cfg(windows)]
    {
        let result = crate::core::CoreManager::global().uninstall_windows_service().await;
        crate::core::handle::Handle::refresh_clash();
        result.map_err(|err| service_diagnostics::sanitize(&format!("{err:#}")).into())
    }
    #[cfg(not(windows))]
    execute_service_operation_sync(ServiceStatus::UninstallRequired, "Uninstall").await
}

#[tauri::command]
pub async fn service_registered() -> CmdResult<bool> {
    #[cfg(windows)]
    {
        clash_verge_service_ipc::windows_service_registered()
            .await
            .stringify_err()
    }
    #[cfg(unix)]
    clash_verge_service_ipc::unix_service_registered().stringify_err()
}

#[tauri::command]
pub async fn reinstall_service() -> CmdResult {
    execute_service_operation_sync(ServiceStatus::ReinstallRequired, "Reinstall").await
}

#[tauri::command]
pub async fn repair_service() -> CmdResult {
    execute_service_operation_sync(ServiceStatus::ForceReinstallRequired, "Repair").await
}

#[tauri::command]
pub async fn is_service_available() -> CmdResult<bool> {
    service::is_service_available().await.stringify_err()
}
