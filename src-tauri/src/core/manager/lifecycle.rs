use super::{CoreManager, RunningMode, choices::SavedChoices};
use crate::config::Config;
use crate::core::handle::Handle;
use crate::core::manager::CLASH_LOGGER;
use crate::core::service::{SERVICE_MANAGER, ServiceStatus};
use anyhow::Result;
use clash_verge_logging::{Type, logging};
use scopeguard::defer;
use tauri_plugin_clash_verge_sysinfo;

/// A TUN launch is selected and checked before stopping the old process.
/// Never silently downgrade a verified service launch to a user process.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Launch {
    Service,
    Sidecar,
    #[cfg(any(windows, test))]
    TunService,
    #[cfg(any(windows, test))]
    TunAdmin,
}

impl Launch {
    pub(super) fn startup_timeout(self) -> std::time::Duration {
        match self {
            #[cfg(any(windows, test))]
            Self::TunService | Self::TunAdmin => super::windows_tun::ADAPTER_TIMEOUT,
            _ => std::time::Duration::from_secs(10),
        }
    }
}

impl CoreManager {
    pub async fn start_core(&self) -> Result<()> {
        let _guard = self.lifecycle.lock().await;
        if *self.get_running_mode() == RunningMode::Sidecar {
            return Ok(());
        }
        self.start_inner(self.prepare_startup().await?).await
    }

    pub(super) async fn start_inner(&self, launch: Launch) -> Result<()> {
        let core = Config::verge().await.latest_arc().get_valid_clash_core();
        let yaml = Config::runtime_yaml().await?;
        self.start_named(&core, &yaml, launch).await
    }

    pub(super) async fn start_named(&self, core: &str, yaml: &str, launch: Launch) -> Result<()> {
        defer! {
            self.after_core_process();
        }

        anyhow::ensure!(!Handle::global().is_exiting(), "Application is exiting");
        match launch {
            Launch::Service => self.start_core_by_service(core, yaml).await,
            Launch::Sidecar => self.start_core_by_sidecar(core, yaml).await,
            #[cfg(any(windows, test))]
            Launch::TunAdmin => self.start_core_by_sidecar(core, yaml).await,
            #[cfg(any(windows, test))]
            Launch::TunService => {
                logging!(info, Type::Core, "Starting core in verified service mode");
                // The daemon can start a watchdog even if the reply is lost.
                // Rollback and quit must obtain a stop ACK before replacing it.
                self.set_running_mode(RunningMode::Service);
                crate::core::service::start_with_existing_service(core, yaml).await
            }
        }
    }

    pub async fn stop_core(&self) -> Result<()> {
        let _guard = self.lifecycle.lock().await;
        self.stop_inner().await
    }

    pub(super) async fn stop_inner(&self) -> Result<()> {
        CLASH_LOGGER.clear_logs().await;
        defer! {
            self.after_core_process();
        }

        match *self.get_running_mode() {
            RunningMode::Service => self.stop_core_by_service().await,
            RunningMode::Sidecar => self.stop_core_by_sidecar().await,
            RunningMode::NotRunning => Ok(()),
        }
    }

    pub async fn restart_core(&self) -> Result<()> {
        let _guard = self.lifecycle.lock().await;
        let choices = SavedChoices::capture().await;
        self.restart_inner().await?;
        SavedChoices::restore(choices).await;
        Ok(())
    }

    /// Caller owns the lifecycle lock and restores its original selection after verification.
    pub(super) async fn restart_inner(&self) -> Result<()> {
        let launch = self.prepare_startup().await?;
        logging!(info, Type::Core, "Restarting core");
        self.stop_inner().await?;
        self.start_inner(launch).await
    }

    pub(super) async fn prepare_startup(&self) -> Result<Launch> {
        // Rollback restores the committed runtime while the preference draft
        // can still say "enable". Only the document being launched matters.
        #[cfg(windows)]
        if Config::runtime()
            .await
            .latest_arc()
            .config
            .as_ref()
            .is_some_and(super::windows_tun::enabled)
        {
            return self.windows_tun_launch().await;
        }
        Ok(match SERVICE_MANAGER.lock().await.current() {
            ServiceStatus::Ready => Launch::Service,
            _ => Launch::Sidecar,
        })
    }

    fn after_core_process(&self) {
        let app_handle = Handle::app_handle();
        tauri_plugin_clash_verge_sysinfo::set_app_core_mode(app_handle, self.get_running_mode().to_string());
    }
}
