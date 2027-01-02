//! A reachable installation is not proof that the running child is privileged.
//! Decide before the PUT and before stopping a working non-TUN core.
use super::{RunningMode, lifecycle::Launch};
use anyhow::Result;
use serde_yaml_ng::Mapping;
use std::time::Duration;

pub(super) const ADAPTER_TIMEOUT: Duration = Duration::from_secs(50);

pub(super) fn enabled(config: &Mapping) -> bool {
    config
        .get("tun")
        .and_then(|v| v.get("enable"))
        .and_then(|v| v.as_bool())
        == Some(true)
}

async fn select_launch(
    mode: &RunningMode,
    elevated: bool,
    check_service: impl Future<Output = Result<()>>,
) -> Result<Launch> {
    if elevated && *mode != RunningMode::Service {
        return Ok(Launch::TunAdmin);
    }
    check_service.await?;
    Ok(Launch::TunService)
}

pub(super) fn requires_restart(mode: &RunningMode, launch: Launch) -> bool {
    !matches!(
        (mode, launch),
        (RunningMode::Service, Launch::TunService) | (RunningMode::Sidecar, Launch::TunAdmin)
    )
}

// Emit only a fixed category. Never propagate a core log, device name or profile.
fn category(line: &str) -> Option<&'static str> {
    let line = line.to_ascii_lowercase();
    if !["start tun", "[tun]", "wintun", "tun adapter", "tun device"]
        .iter()
        .any(|s| line.contains(s))
    {
        return None;
    }
    let contains = |needles: &[&str]| needles.iter().any(|s| line.contains(s));
    if contains(&[
        "access is denied",
        "access denied",
        "permission denied",
        "privilege",
        "拒绝访问",
        "权限不足",
    ]) {
        Some("permission")
    } else if contains(&["already exists", "already in use", "being used", "已存在", "正在使用"]) {
        Some("conflict")
    } else if contains(&["timeout", "timed out", "超时"]) {
        Some("timeout")
    } else if contains(&["error", "fail", "fatal"]) {
        Some("adapter")
    } else {
        None
    }
}

#[cfg(windows)]
mod native {
    use super::*;
    use crate::{
        config::Config,
        core::{
            handle::Handle,
            manager::{CoreManager, choices::SavedChoices, config::confirm_runtime},
            service,
        },
    };
    use anyhow::{Context as _, anyhow, bail};
    use bluelayer_core_snapshot::{SnapshotError, reload_config_with_timeout};
    use clash_verge_logging::{Type, logging};

    impl CoreManager {
        /// Keep the controller usable while Windows prompts for elevation.
        /// Only a service-owned core needs to move to the ordinary sidecar.
        pub(crate) async fn uninstall_windows_service(&self) -> Result<()> {
            let _settings = crate::feat::VERGE_PATCH_LOCK.lock().await;
            let _apply = crate::config::memory::APPLY_LOCK.lock().await;
            let _lifecycle = self.lifecycle.lock().await;
            let exit = Handle::global();
            anyhow::ensure!(!exit.is_exiting(), "应用正在退出");
            let runtime = Config::runtime().await.data_arc();
            let config = runtime.config.as_ref().context("运行配置不可用")?;
            anyhow::ensure!(!enabled(config), "请先关闭虚拟网卡再卸载服务");

            if *self.get_running_mode() == RunningMode::Service {
                let choices = SavedChoices::capture().await;
                self.stop_inner().await.context("未能确认原内核已停止，已取消卸载")?;
                if self.start_inner(Launch::Sidecar).await.is_err() {
                    // The original service is still registered. Reuse it without
                    // an automatic repair or a second elevation prompt.
                    self.start_inner(Launch::TunService)
                        .await
                        .context("普通内核启动失败，原内核未能恢复，请重启客户端")?;
                    SavedChoices::restore(choices).await;
                    bail!("普通内核启动失败，已恢复原内核并取消卸载");
                }
                SavedChoices::restore(choices).await;
            }
            anyhow::ensure!(!exit.is_exiting(), "应用正在退出");
            service::SERVICE_MANAGER
                .lock()
                .await
                .handle_service_status(&service::ServiceStatus::UninstallRequired)
                .await
                .context("虚拟网卡服务未能卸载")
        }

        pub(in crate::core::manager) async fn windows_tun_launch(&self) -> Result<Launch> {
            let mode = self.get_running_mode();
            let elevated = tauri_plugin_clash_verge_sysinfo::is_current_app_handle_admin(Handle::app_handle());
            let result = Handle::global()
                .until_exit(select_launch(&mode, elevated, service::windows_tun_service_ready()))
                .await;
            let target = result.as_ref().ok();
            logging!(
                info,
                Type::Core,
                "[TunDiag] phase=preflight current={mode} elevated={elevated} target={target:?}"
            );
            result
        }

        /// The caller owns both the runtime transaction and the lifecycle lock.
        pub(in crate::core::manager) async fn enable_windows_tun(
            &self,
            socket: &str,
            yaml: &str,
            config: &Mapping,
        ) -> Result<()> {
            let exit = Handle::global();
            let launch = self.windows_tun_launch().await?;
            let original = self.get_running_mode();
            let choices = exit.until_exit(async { Ok(SavedChoices::capture().await) }).await?;
            let before = self.last_tun_failure().await;
            let started = std::time::Instant::now();
            anyhow::ensure!(!exit.is_exiting(), "application is exiting");
            let result = self.apply_windows_tun(launch, socket, yaml, config).await;
            logging!(
                info,
                Type::Core,
                "[TunDiag] phase=complete verified={} elapsed_ms={}",
                result.is_ok(),
                started.elapsed().as_millis()
            );
            let result = match result {
                Ok(()) => Ok(()),
                Err(error) => {
                    anyhow::ensure!(!exit.is_exiting(), "application is exiting");
                    let error = diagnostic(error, before, self.last_tun_failure().await);
                    let rollback = self.restore_without_tun(socket, &original).await;
                    logging!(
                        warn,
                        Type::Core,
                        "[TunDiag] phase=rollback verified={}",
                        rollback.is_ok()
                    );
                    if rollback.is_err() {
                        bail!("{error}，原配置恢复失败，请重启客户端");
                    }
                    Err(error)
                }
            };
            exit.until_exit(async {
                SavedChoices::restore(choices).await;
                Ok(())
            })
            .await?;
            result
        }

        // Avoid retrying a rejected adapter with identical privileges. A service
        // handoff can fail even though the previous sidecar still runs fine.
        async fn restore_without_tun(&self, socket: &str, original: &RunningMode) -> Result<()> {
            let exit = Handle::global();
            anyhow::ensure!(!exit.is_exiting(), "application is exiting");
            let runtime = Config::runtime().await;
            runtime.discard();
            let previous = runtime.data_arc();
            let config = previous.config.as_ref().context("没有可恢复的内核配置")?;
            anyhow::ensure!(!enabled(config), "旧配置仍启用了虚拟网卡");
            self.stop_inner().await?;
            let owner = match original {
                RunningMode::Service => Launch::TunService,
                RunningMode::Sidecar => Launch::Sidecar,
                RunningMode::NotRunning => self.prepare_startup().await?,
            };
            self.start_inner(owner).await?;
            exit.until_exit(confirm_runtime(socket, config, Duration::from_secs(10)))
                .await
        }

        pub(super) async fn apply_windows_tun(
            &self,
            launch: Launch,
            socket: &str,
            yaml: &str,
            config: &Mapping,
        ) -> Result<()> {
            let restart = requires_restart(&self.get_running_mode(), launch);
            let exit = Handle::global();
            if restart {
                // The lifecycle lock belongs to validate_and_apply. Never cancel a
                // stop/start RPC halfway through transferring process ownership.
                logging!(info, Type::Core, "[TunDiag] phase=handoff target={launch:?}");
                self.stop_inner().await.context("无法停止原内核")?;
                self.start_inner(launch)
                    .await
                    .context("虚拟网卡内核启动失败，请检查后台服务")?;
            }
            exit.until_exit(async {
                let mut timeout = ADAPTER_TIMEOUT;
                if !restart {
                    let result = reload_config_with_timeout(socket, yaml, ADAPTER_TIMEOUT).await;
                    if let Err(error) = result {
                        logging!(warn, Type::Core, "[TunDiag] phase=reload reason={}", error.code());
                        if error != SnapshotError::Timeout {
                            bail!("虚拟网卡配置重载失败，请检查内核运行状态");
                        }
                        // The controller may have applied the request just before
                        // its reply timed out. Reconcile before deciding to roll back.
                    }
                    timeout = Duration::from_secs(3);
                }
                if confirm_runtime(socket, config, timeout).await.is_err() {
                    logging!(warn, Type::Core, "[TunDiag] phase=verification target={launch:?}");
                    return Err(anyhow!("内核未确认虚拟网卡已启动，请检查网卡驱动和其他 VPN 占用情况"));
                }
                if !restart && launch == Launch::TunService {
                    service::sync_service_runtime(yaml)
                        .await
                        .context("虚拟网卡服务未能同步配置")?;
                }
                Ok(())
            })
            .await
        }

        async fn last_tun_failure(&self) -> Option<compact_str::CompactString> {
            // Only compare recent evidence in memory, not a stale error from an earlier toggle.
            tokio::time::timeout(Duration::from_millis(350), self.get_clash_logs())
                .await
                .ok()?
                .ok()?
                .into_iter()
                .rev()
                .find(|line| category(line).is_some())
        }
    }

    fn diagnostic(
        error: anyhow::Error,
        before: Option<compact_str::CompactString>,
        after: Option<compact_str::CompactString>,
    ) -> anyhow::Error {
        let reason = if before == after {
            None
        } else {
            after.as_deref().and_then(category)
        };
        logging!(
            warn,
            Type::Core,
            "[TunDiag] phase=apply failed=true core_reason={}",
            reason.unwrap_or("unknown")
        );
        match reason {
            Some("permission") => anyhow!("创建虚拟网卡被拒绝，请检查后台服务或以管理员身份重启"),
            Some("conflict") => anyhow!("虚拟网卡已被占用，请关闭其他使用该网卡的程序后重试"),
            Some("timeout") => anyhow!("虚拟网卡初始化超时，请检查网卡驱动后重试"),
            _ => error,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use anyhow::anyhow;
    use std::future::ready;

    // Never modify the host networking of a developer or a self-hosted runner.
    #[cfg(windows)]
    #[tokio::test]
    async fn hosted_windows_real_adapter_and_missing_service() -> Result<()> {
        use crate::core::{
            manager::{CoreManager, config::confirm_runtime, input},
            service,
        };
        use std::{env, fs, net::TcpListener, path::Path, process::Command};
        if env::var("BLUELAYER_TUN_TEST_RUNNER").as_deref() != Ok("github-hosted") {
            return Ok(());
        }
        let missing = select_launch(&RunningMode::Sidecar, false, service::windows_tun_service_ready()).await;
        assert!(missing.is_err());
        assert!(!clash_verge_service_ipc::windows_service_registered().await?);
        let manager = CoreManager::default();
        manager.set_running_mode(RunningMode::Sidecar);
        for name in ["bluelayer-mihomo", "bluelayer-mihomo-alpha"] {
            let id = nanoid::nanoid!(9);
            let home = env::temp_dir().join(format!("bl-tun-{id}"));
            fs::create_dir(&home)?;
            scopeguard::defer! { let _ = fs::remove_dir_all(&home); }
            let socket = format!(r"\\.\pipe\test-tun-{id}");
            let target = env::var("BLUELAYER_BUILD_TARGET")?;
            let path = Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("sidecar")
                .join(format!("{name}-{target}.exe"));
            let mut cmd = Command::new(path);
            cmd.current_dir(&home);
            let port = TcpListener::bind(("127.0.0.1", 0))?.local_addr()?.port();
            let config = |on: bool| {
                serde_json::json!({
                    "mode":"rule", "mixed-port":port, "allow-lan":false, "rules":["MATCH,REJECT"],
                    "dns":{"enable":true, "enhanced-mode":"fake-ip", "nameserver":["127.0.0.1:65534"]},
                    "tun":{"enable":on, "device":format!("BL{id}"), "stack":"gvisor", "auto-route":true,
                        "route-address":["198.19.255.252/30"], "auto-detect-interface":true, "strict-route":false}
                })
                .to_string()
            };
            let off = config(false);
            let on = config(true);
            let baseline = serde_yaml_ng::from_str(&off)?;
            let mut child = input::spawn_with_config(input::core_command(cmd, &home, Some(&socket)), &off).await?;
            confirm_runtime(&socket, &baseline, Duration::from_secs(10)).await?;
            let expected = serde_yaml_ng::from_str(&on)?;
            manager
                .apply_windows_tun(Launch::TunAdmin, &socket, &on, &expected)
                .await?;
            bluelayer_core_snapshot::reload_config_at(&socket, &off).await?;
            confirm_runtime(&socket, &baseline, Duration::from_secs(5)).await?;
            child.kill().await?;
        }
        Ok(())
    }

    #[tokio::test]
    async fn ordinary_sidecar_must_handoff_before_sending_tun() {
        for mode in [RunningMode::Sidecar, RunningMode::NotRunning, RunningMode::Service] {
            for failure in ["missing", "stopped", "outdated", "timeout"] {
                let result = select_launch(&mode, false, ready(Err(anyhow!(failure)))).await;
                assert_eq!(result.unwrap_err().to_string(), failure);
            }
            let launch = select_launch(&mode, false, ready(Ok(()))).await.unwrap();
            assert_eq!(launch, Launch::TunService);
            assert_eq!(requires_restart(&mode, launch), mode != RunningMode::Service);
        }
    }

    #[tokio::test]
    async fn admin_sidecar_does_not_probe_or_restart() {
        let mode = RunningMode::Sidecar;
        let launch = select_launch(&mode, true, std::future::pending()).await.unwrap();
        assert_eq!(launch, Launch::TunAdmin);
        assert!(!requires_restart(&mode, launch));
        assert_eq!(launch.startup_timeout(), ADAPTER_TIMEOUT);
        assert_eq!(Launch::Sidecar.startup_timeout(), Duration::from_secs(10));
    }

    #[test]
    fn rollback_uses_document_not_pending_switch() {
        for (yaml, requested) in [
            ("tun: {enable: true}", true),
            ("tun: {enable: false}", false),
            ("{}", false),
        ] {
            assert_eq!(enabled(&serde_yaml_ng::from_str(yaml).unwrap()), requested);
        }
    }

    #[test]
    fn categories_are_fixed_and_ignore_unrelated_lines() {
        assert_eq!(
            category("Start TUN listening error: Access is denied."),
            Some("permission")
        );
        assert_eq!(category("Wintun: already exists"), Some("conflict"));
        assert_eq!(category("[TUN] device timed out"), Some("timeout"));
        assert_eq!(category("Start TUN listening error: arbitrary secret"), Some("adapter"));
        assert_eq!(category("dial tcp: timeout"), None);
        assert_eq!(category("[TUN] Tun adapter listening at: test"), None);
    }
}
