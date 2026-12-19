use crate::core::ClashConfig;
use crate::core::logger::{get_writer, set_or_update_writer};
use anyhow::{Result, anyhow};
use clash_verge_logger::AsyncLogger;
use compact_str::CompactString;
use flexi_logger::writers::LogWriter;
use flexi_logger::{DeferredNow, Record};
use once_cell::sync::Lazy;
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt as _, AsyncRead, AsyncReadExt as _, AsyncWriteExt as _, BufReader};
use tokio::process::Command;
use tokio::{
    process::Child,
    sync::Mutex,
    task::{JoinHandle, JoinSet},
};
use tracing::{error, info, warn};

#[derive(Debug)]
pub struct CoreExitInfo {
    pub exit_code: Option<i32>,
    #[cfg(unix)]
    pub signal: Option<i32>,
    pub uptime: Duration,
}

impl CoreExitInfo {
    pub fn diagnosis(&self) -> &'static str {
        #[cfg(unix)]
        {
            if let Some(sig) = self.signal {
                return match sig {
                    9 => "Killed by OOM killer or admin (SIGKILL)",
                    11 => "Segmentation fault (SIGSEGV)",
                    15 => "Graceful shutdown (SIGTERM)",
                    6 => "Aborted (SIGABRT)",
                    _ => "Terminated by signal",
                };
            }
        }
        match self.exit_code {
            Some(0) => "Normal exit",
            Some(_) => "Abnormal exit",
            None => "Unknown exit reason",
        }
    }
}

// The only retained copy belongs to the active core. If the watchdog has
// replaced the process since launch, a racing update must restart it with the
// confirmed payload rather than claim the previous process received it.
struct RestartConfig {
    config: ClashConfig,
    restarted: bool,
}

impl RestartConfig {
    fn replace_yaml(&mut self, yaml: String) -> Result<()> {
        anyhow::ensure!(!yaml.trim().is_empty(), "Empty runtime configuration");
        self.config.core_config.config_yaml = yaml;
        anyhow::ensure!(!self.restarted, "Core was restarted during this session");
        Ok(())
    }
}

struct WatchdogConfig {
    max_restarts: u32,
    restart_window: Duration,
    max_backoff: Duration,
}

impl Default for WatchdogConfig {
    fn default() -> Self {
        Self {
            max_restarts: 10,
            restart_window: Duration::from_secs(600),
            max_backoff: Duration::from_secs(30),
        }
    }
}

fn backoff_delay(attempt: u32, max: Duration) -> Duration {
    let base = Duration::from_secs(1u64 << attempt.min(5));
    base.min(max)
}

pub struct CoreManager {
    running_child: Arc<Mutex<Option<Child>>>,
    log_readers: Arc<Mutex<JoinSet<()>>>,
    running_config: Arc<Mutex<Option<RestartConfig>>>,
    core_start_time: Arc<Mutex<Option<Instant>>>,
    watchdog_handle: Arc<Mutex<Option<JoinHandle<()>>>>,
}

impl CoreManager {
    fn new() -> Self {
        CoreManager {
            running_child: Arc::new(Mutex::new(None)),
            log_readers: Arc::new(Mutex::new(JoinSet::new())),
            running_config: Arc::new(Mutex::new(None)),
            core_start_time: Arc::new(Mutex::new(None)),
            watchdog_handle: Arc::new(Mutex::new(None)),
        }
    }

    pub async fn start_core(&self, config: ClashConfig) -> Result<()> {
        anyhow::ensure!(
            !config.core_config.config_yaml.trim().is_empty(),
            "Empty runtime configuration"
        );
        // Serialize restart and shutdown. An old backoff task must never bring
        // back a previous account after a new start or explicit stop.
        self.stop_core().await?;
        set_or_update_writer(&config.log_config).await?;
        let child = spawn_core(&config, &self.log_readers).await?;
        *self.running_child.lock().await = Some(child);
        *self.core_start_time.lock().await = Some(Instant::now());
        *self.running_config.lock().await = Some(RestartConfig {
            config,
            restarted: false,
        });
        self.start_watchdog().await;
        record_status("Core started").await;
        Ok(())
    }

    pub async fn sync_runtime(&self, yaml: String) -> Result<()> {
        let mut guard = self.running_config.lock().await;
        let saved = guard.as_mut().ok_or_else(|| anyhow!("No running core"))?;
        saved.replace_yaml(yaml)
    }

    pub async fn stop_core(&self) -> Result<()> {
        self.stop_watchdog().await;
        self.running_config.lock().await.take();
        *self.core_start_time.lock().await = None;
        // Cancel and join both readers before clearing the account's history.
        // A descendant can inherit either pipe, so do not wait for EOF here.
        self.log_readers.lock().await.shutdown().await;
        LOGGER_MANAGER.clear_logs().await;
        if let Some(mut child) = self.running_child.lock().await.take() {
            // Reap the previous process before replacing its IPC endpoint.
            if child.try_wait()?.is_none() {
                child.kill().await?;
            }
        }
        Ok(())
    }

    async fn start_watchdog(&self) {
        let child_arc = Arc::clone(&self.running_child);
        let log_readers = Arc::clone(&self.log_readers);
        let config_arc = Arc::clone(&self.running_config);
        let start_time_arc = Arc::clone(&self.core_start_time);
        let watchdog_config = WatchdogConfig::default();

        let handle = tokio::spawn(async move {
            let mut restart_timestamps: Vec<Instant> = Vec::new();
            let mut consecutive_attempt = 0u32;

            loop {
                tokio::time::sleep(Duration::from_secs(3)).await;

                let mut child_lock = child_arc.lock().await;
                if let Some(child) = child_lock.as_mut() {
                    match child.try_wait() {
                        Ok(Some(status)) => {
                            let uptime = start_time_arc.lock().await.map(|t| t.elapsed()).unwrap_or_default();

                            let exit_info = CoreExitInfo {
                                exit_code: status.code(),
                                #[cfg(unix)]
                                signal: {
                                    #[cfg(unix)]
                                    {
                                        use std::os::unix::process::ExitStatusExt;
                                        status.signal()
                                    }
                                },
                                uptime,
                            };

                            error!(
                                "Core exited unexpectedly — code: {:?}, diagnosis: {}, uptime: {:.1}s",
                                exit_info.exit_code,
                                exit_info.diagnosis(),
                                exit_info.uptime.as_secs_f64()
                            );

                            #[cfg(unix)]
                            if let Some(sig) = exit_info.signal {
                                error!("Core terminated by signal: {}", sig);
                            }

                            child_lock.take();
                            drop(child_lock);
                            log_readers.lock().await.shutdown().await;

                            let now = Instant::now();
                            restart_timestamps.retain(|t| now.duration_since(*t) < watchdog_config.restart_window);
                            restart_timestamps.push(now);

                            if restart_timestamps.len() as u32 > watchdog_config.max_restarts {
                                error!(
                                    "Core restarted {} times in {}s, giving up",
                                    restart_timestamps.len(),
                                    watchdog_config.restart_window.as_secs()
                                );
                                *config_arc.lock().await = None;
                                break;
                            }

                            let delay = backoff_delay(consecutive_attempt, watchdog_config.max_backoff);
                            info!(
                                "Restart attempt #{} after {}ms backoff",
                                consecutive_attempt + 1,
                                delay.as_millis()
                            );
                            tokio::time::sleep(delay).await;

                            let mut config_guard = config_arc.lock().await;
                            if let Some(saved) = config_guard.as_mut() {
                                saved.restarted = true;
                                match spawn_core(&saved.config, &log_readers).await {
                                    Ok(new_child) => {
                                        *child_arc.lock().await = Some(new_child);
                                        *start_time_arc.lock().await = Some(Instant::now());
                                        consecutive_attempt += 1;
                                        record_status("Core restarted").await;
                                    }
                                    Err(_) => {
                                        error!("Failed to restart core");
                                        *config_guard = None;
                                        break;
                                    }
                                }
                            } else {
                                warn!("No saved config for restart, watchdog stopping");
                                break;
                            }
                        }
                        Ok(None) => {
                            consecutive_attempt = 0;
                        }
                        Err(e) => {
                            warn!("Failed to check child process status: {}", e);
                        }
                    }
                } else {
                    break;
                }
            }
        });

        *self.watchdog_handle.lock().await = Some(handle);
    }

    async fn stop_watchdog(&self) {
        if let Some(handle) = self.watchdog_handle.lock().await.take() {
            handle.abort();
            let _ = handle.await;
            info!("Watchdog stopped");
        }
    }
}

async fn read_core_logs(stream: impl AsyncRead + Unpin) {
    let mut reader = BufReader::new(stream);
    let mut line = Vec::new();
    loop {
        // Bound individual entries even for malformed output with no newline.
        line.clear();
        match (&mut reader).take(16 * 1024).read_until(b'\n', &mut line).await {
            Ok(0) | Err(_) => break,
            Ok(_) => {
                let text = String::from_utf8_lossy(&line);
                LOGGER_MANAGER
                    .append_log(CompactString::from(text.trim_end_matches(['\r', '\n'])))
                    .await;
            }
        }
    }
}

async fn spawn_core(config: &ClashConfig, log_readers: &Mutex<JoinSet<()>>) -> Result<Child> {
    let core = &config.core_config;
    anyhow::ensure!(!core.config_yaml.trim().is_empty(), "Empty runtime configuration");
    // Mihomo replaces its own Unix endpoint on startup. Never let it replace
    // a live listener or any non-socket. The client creates a private directory.
    #[cfg(unix)]
    crate::ensure_ipc_idle(std::path::Path::new(&core.core_ipc_path)).await?;
    let mut command = Command::new(&core.core_path);
    command
        .args([
            "-d",
            core.config_dir.as_str(),
            "-f",
            "-",
            if cfg!(windows) {
                "-ext-ctl-pipe"
            } else {
                "-ext-ctl-unix"
            },
            core.core_ipc_path.as_str(),
        ])
        .env_remove("CLASH_CONFIG_STRING")
        .env_remove("CLASH_CONFIG_FILE")
        .stdin(Stdio::piped())
        // Mihomo may print YAML fragments, URLs or credentials on parse errors.
        // Persist only known service lifecycle events, never raw child output.
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    #[cfg(unix)]
    unsafe {
        command.pre_exec(|| {
            platform_lib::umask(0o007);
            Ok(())
        });
    }

    let mut readers = log_readers.lock().await;
    let mut child = command.spawn()?;
    // Drain both pipes before writing stdin to avoid blocking on verbose startup.
    let stdout = child.stdout.take().ok_or_else(|| anyhow!("Missing core stdout"))?;
    let stderr = child.stderr.take().ok_or_else(|| anyhow!("Missing core stderr"))?;
    let stdin = child.stdin.as_mut().ok_or_else(|| anyhow!("Missing core stdin"))?;
    readers.spawn(read_core_logs(stdout));
    readers.spawn(read_core_logs(stderr));
    let write = tokio::time::timeout(Duration::from_secs(10), stdin.write_all(core.config_yaml.as_bytes())).await;
    if !matches!(write, Ok(Ok(()))) {
        // Keep stdin open until termination, so a partial payload cannot be
        // accepted as a complete configuration (or load the default file).
        let _ = child.kill().await;
        readers.shutdown().await;
        LOGGER_MANAGER.clear_logs().await;
        return Err(anyhow!("Core configuration transfer failed"));
    }
    drop(child.stdin.take()); // Mihomo reads until EOF, including for '-t'.
    Ok(child)
}

async fn record_status(status: &'static str) {
    if let Some(writer) = get_writer() {
        let writer = writer.lock().await;
        let mut now = DeferredNow::default();
        let args = format_args!("{status}");
        let record = Record::builder()
            .args(args)
            .level(log::Level::Info)
            .target("service")
            .build();
        let _ = writer.write(&mut now, &record);
    }
    LOGGER_MANAGER.append_log(CompactString::from(status)).await;
}

pub static CORE_MANAGER: Lazy<Arc<Mutex<CoreManager>>> = Lazy::new(|| Arc::new(Mutex::new(CoreManager::new())));

pub static LOGGER_MANAGER: Lazy<Arc<AsyncLogger>> = Lazy::new(|| Arc::new(AsyncLogger::new()));

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    #[serial_test::serial]
    async fn memory_watchdog_replaces_only_nonempty_yaml_and_clears_on_stop() -> Result<()> {
        let manager = CoreManager::new();
        assert!(manager.start_core(ClashConfig::default()).await.is_err());
        assert!(manager.sync_runtime("mode: rule".into()).await.is_err());

        let mut config = ClashConfig::default();
        config.core_config.core_ipc_path.clear();
        config.core_config.config_yaml = "mode: rule".into();
        *manager.running_config.lock().await = Some(RestartConfig {
            config,
            restarted: false,
        });
        manager.sync_runtime("mode: global".into()).await?;
        assert!(manager.sync_runtime("  \n".into()).await.is_err());
        {
            let mut guard = manager.running_config.lock().await;
            let saved = guard.as_mut().ok_or_else(|| anyhow!("Missing snapshot"))?;
            assert_eq!(saved.config.core_config.config_yaml, "mode: global");
            saved.restarted = true;
        }
        assert!(manager.sync_runtime("mode: direct".into()).await.is_err());
        manager.stop_core().await?;
        assert!(manager.running_config.lock().await.is_none());
        assert!(manager.sync_runtime("mode: rule".into()).await.is_err());
        Ok(())
    }

    #[cfg(unix)]
    #[tokio::test]
    #[serial_test::serial]
    async fn memory_service_stdin_eof_and_watchdog_replay() -> Result<()> {
        use std::os::unix::fs::{DirBuilderExt as _, PermissionsExt as _};
        use std::time::{SystemTime, UNIX_EPOCH};
        struct TempDir(std::path::PathBuf);
        impl Drop for TempDir {
            fn drop(&mut self) {
                let _ = std::fs::remove_dir_all(&self.0);
            }
        }
        let nonce = SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos();
        let dir = std::env::temp_dir().join(format!("bluelayer-test-{}-{nonce}", std::process::id()));
        std::fs::DirBuilder::new().mode(0o700).create(&dir)?;
        let _cleanup = TempDir(dir.clone());
        let program = dir.join("mock-core");
        std::fs::write(
            &program,
            r#"#!/bin/sh
set -eu
[ "$#" = 6 ] && [ "$1" = -d ] && [ "$3" = -f ] && [ "$4" = - ] || exit 11
[ "$5" = -ext-ctl-unix ] || exit 12
[ -z "${CLASH_CONFIG_FILE-}${CLASH_CONFIG_STRING-}" ] || exit 13
yaml=$(cat)
printf 'in-memory-out %s\r\n' "$yaml"
printf 'in-memory-err %s\n' "$yaml" >&2
case "$yaml" in
    "mode: rule") touch "$2/first"; exit 17 ;;
    "mode: global") touch "$2/second"; exec sleep 30 ;;
    *) exit 14 ;;
esac
"#,
        )?;
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o700))?;
        let mut config = ClashConfig::default();
        config.core_config.config_dir = dir.display().to_string();
        config.core_config.core_path = program.display().to_string();
        config.core_config.core_ipc_path = dir.join("ipc.sock").display().to_string();
        config.core_config.config_yaml = "mode: rule\n".into();
        config.log_config.directory = dir.display().to_string();
        let manager = CoreManager::new();
        manager.start_core(config).await?;
        manager.sync_runtime("mode: global\n".into()).await?;
        let result = tokio::time::timeout(Duration::from_secs(12), async {
            loop {
                let history = LOGGER_MANAGER.get_logs().await;
                if dir.join("second").exists()
                    && [
                        "in-memory-out mode: rule",
                        "in-memory-err mode: rule",
                        "in-memory-out mode: global",
                        "in-memory-err mode: global",
                    ]
                    .iter()
                    .all(|expected| history.iter().any(|line| line.as_str() == *expected))
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        })
        .await;
        manager.stop_core().await?;
        result?;
        assert!(dir.join("first").is_file());
        assert!(manager.log_readers.lock().await.is_empty());
        assert!(LOGGER_MANAGER.get_logs().await.is_empty());
        assert!(manager.watchdog_handle.lock().await.is_none());
        assert!(manager.running_config.lock().await.is_none());
        assert!(manager.running_child.lock().await.is_none());
        for entry in std::fs::read_dir(&dir)? {
            let path = entry?.path();
            if path != program {
                let contents = std::fs::read_to_string(path)?;
                assert!(!contents.contains("mode:"));
                assert!(!contents.contains("in-memory-"));
            }
        }
        Ok(())
    }
}
