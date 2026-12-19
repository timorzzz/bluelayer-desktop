use super::{CLASH_LOGGER, CoreManager, RunningMode, input};
use crate::{
    config::Config,
    core::{handle, service},
    logging,
    utils::dirs,
};
use anyhow::{Context as _, Result, bail};
use bluelayer_core_snapshot::{CoreSnapshotKind, read_snapshot_at};
use clash_verge_logging::Type;
use compact_str::CompactString;
use scopeguard::defer;
use std::{sync::Arc, time::Duration};
use tauri_plugin_shell::ShellExt as _;
use tokio::{
    io::{AsyncBufReadExt as _, AsyncRead, AsyncReadExt as _, BufReader},
    process::Child,
    sync::oneshot,
    task::JoinHandle,
};

/// Keep a single owner for the process. The waiter reaps it on natural exit,
/// explicit shutdown and when a replacement drops the previous stop sender.
#[derive(Debug)]
pub(super) struct Sidecar {
    stop: oneshot::Sender<()>,
    finished: JoinHandle<std::io::Result<()>>,
}

impl Sidecar {
    fn monitor(mut child: Child, manager: &CoreManager, mode: Arc<RunningMode>) -> Self {
        let state = Arc::downgrade(&manager.state.load_full());
        let (stop, stopped) = oneshot::channel();
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        let finished = tokio::spawn(async move {
            let wait = async {
                let status = tokio::select! {
                    result = child.wait() => result?,
                    _ = stopped => {
                        child.start_kill()?;
                        child.wait().await?
                    }
                };
                logging!(trace, Type::Core, "Sidecar exited: {}", status);
                Ok(())
            };
            // A descendant may inherit either pipe. Stop both readers with the
            // core rather than letting an open descriptor block logout forever.
            tokio::pin!(wait);
            let result = tokio::select! {
                status = &mut wait => status,
                _ = async { tokio::join!(Self::read_logs(stdout), Self::read_logs(stderr)); } => wait.await,
            };
            CLASH_LOGGER.clear_logs().await;
            if let Some(state) = state.upgrade() {
                // A late exit from an older process must not reset its replacement.
                let previous = state
                    .running_mode
                    .compare_and_swap(&mode, Arc::new(RunningMode::NotRunning));
                if Arc::ptr_eq(&previous, &mode) && !handle::Handle::global().is_exiting() {
                    tauri_plugin_clash_verge_sysinfo::set_app_core_mode(
                        handle::Handle::app_handle(),
                        RunningMode::NotRunning.to_string(),
                    );
                }
            }
            result
        });
        Self { stop, finished }
    }

    async fn ready(mut self, endpoint: &str) -> Result<Self> {
        // Successful delivery alone does not mean Mihomo accepted the document.
        // Read only the base configuration. No active subscription is required.
        let check = async {
            loop {
                if handle::Handle::global().is_exiting() {
                    bail!("Application is exiting");
                }
                if read_snapshot_at(endpoint, CoreSnapshotKind::Config).await.is_ok() {
                    return Ok(());
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        };
        let result = tokio::select! {
            biased;
            _ = &mut self.finished => bail!("Core exited before its controller became ready"),
            result = tokio::time::timeout(Duration::from_secs(6), check) => result.context("Core controller startup timed out").and_then(|r|r),
        };
        if let Err(err) = result {
            self.stop().await?;
            return Err(err);
        }
        Ok(self)
    }

    async fn read_logs(stream: Option<impl AsyncRead + Unpin>) {
        let Some(stream) = stream else { return };
        // Core output can include proxy details. Keep the UI's in-memory log only.
        let mut reader = BufReader::new(stream);
        let mut bytes = Vec::new();
        loop {
            bytes.clear();
            match (&mut reader).take(16 * 1024).read_until(b'\n', &mut bytes).await {
                Ok(0) | Err(_) => break,
                Ok(_) => {}
            }
            let line = String::from_utf8_lossy(&bytes);
            CLASH_LOGGER
                .append_log(CompactString::from(line.trim_end_matches(['\r', '\n'])))
                .await;
        }
    }

    async fn stop(self) -> Result<()> {
        let _ = self.stop.send(());
        self.finished.await.context("Core monitor failed")??;
        Ok(())
    }
}

impl CoreManager {
    pub async fn get_clash_logs(&self) -> Result<Vec<CompactString>> {
        match *self.get_running_mode() {
            RunningMode::Service => service::get_clash_logs_by_service().await,
            RunningMode::Sidecar => Ok(CLASH_LOGGER.get_logs().await),
            RunningMode::NotRunning => Ok(Vec::new()),
        }
    }

    pub(super) async fn start_core_by_sidecar(&self) -> Result<()> {
        logging!(info, Type::Core, "Starting core in sidecar mode");
        let yaml = Config::runtime_yaml().await?;
        let clash_core = Config::verge().await.latest_arc().get_valid_clash_core();
        let command = handle::Handle::app_handle().shell().sidecar(clash_core.as_str())?;
        let path = dirs::ipc_path()?;
        #[cfg(unix)]
        clash_verge_service_ipc::ensure_ipc_idle(&path).await?;
        let endpoint = dirs::path_to_str(&path)?;
        let command = input::core_command(command.into(), &dirs::app_home_dir()?, Some(endpoint));
        let child = input::spawn_with_config(command, &yaml).await?;
        logging!(trace, Type::Core, "Sidecar started with PID: {:?}", child.id());
        let mode = Arc::new(RunningMode::Sidecar);
        let child = Sidecar::monitor(child, self, Arc::clone(&mode)).ready(endpoint).await?;
        self.state.load().running_mode.store(mode);
        if child.stop.is_closed() {
            self.set_running_mode(RunningMode::NotRunning);
            bail!("Core exited during startup");
        }
        self.set_running_child_sidecar(child);
        Ok(())
    }

    pub(super) async fn stop_core_by_sidecar(&self) -> Result<()> {
        logging!(info, Type::Core, "Stopping sidecar");
        defer! {
            self.set_running_mode(RunningMode::NotRunning);
        }
        if let Some(child) = self.take_child_sidecar() {
            child.stop().await?;
        }
        Ok(())
    }

    pub(super) async fn start_core_by_service(&self) -> Result<()> {
        logging!(info, Type::Core, "Starting core in service mode");
        let yaml = Config::runtime_yaml().await?;
        input::require_config(&yaml)?;
        service::run_core_by_service(&yaml).await?;
        self.set_running_mode(RunningMode::Service);
        Ok(())
    }

    pub(super) async fn stop_core_by_service(&self) -> Result<()> {
        logging!(info, Type::Core, "Stopping service");
        defer! {
            self.set_running_mode(RunningMode::NotRunning);
        }
        service::stop_core_by_service().await?;
        Ok(())
    }
}
