use super::{CoreManager, RunningMode, choices::SavedChoices};
use crate::{
    config::{
        Config,
        memory::{APPLY_LOCK, protect_runtime},
        runtime::IRuntime,
    },
    constants::timing,
    core::{handle, service, validate::CoreConfigValidator},
    utils::dirs,
};
use anyhow::{Result, anyhow};
use bluelayer_core_snapshot::{CoreSnapshotKind, read_snapshot_at, reload_config_at};
use clash_verge_logging::{Type, logging};
use serde_yaml_ng::{Mapping, Value};
use smartstring::alias::String;
use std::{
    collections::HashSet,
    time::{Duration, Instant},
};

impl CoreManager {
    pub async fn use_default_config(&self, error_key: &str, error_msg: &str) -> Result<()> {
        let mut clash_config = Config::clash().await.latest_arc().0.clone();
        protect_runtime(&mut clash_config);

        Config::runtime().await.edit_draft(|d| {
            *d = IRuntime {
                config: Some(clash_config),
                exists_keys: HashSet::new(),
                chain_logs: Default::default(),
            }
        });

        handle::Handle::notice_message(error_key, error_msg);
        Ok(())
    }

    pub async fn update_config(&self) -> Result<(bool, String)> {
        if handle::Handle::global().is_exiting() {
            return Ok((true, String::new()));
        }

        if !self.should_update_config() {
            return Ok((true, String::new()));
        }

        self.perform_config_update().await
    }

    pub async fn update_config_immediate(&self) -> Result<(bool, String)> {
        if handle::Handle::global().is_exiting() {
            return Err(anyhow!("application is exiting"));
        }
        // A newly imported managed subscription must not be skipped by the debounce.
        self.set_last_update(Instant::now());
        self.perform_config_update().await
    }

    fn should_update_config(&self) -> bool {
        let now = Instant::now();
        let last = self.get_last_update();

        if let Some(last_time) = last
            && now.duration_since(*last_time) < timing::CONFIG_UPDATE_DEBOUNCE
        {
            return false;
        }

        self.set_last_update(now);
        true
    }

    async fn perform_config_update(&self) -> Result<(bool, String)> {
        let _guard = APPLY_LOCK.lock().await;
        anyhow::ensure!(!handle::Handle::global().is_exiting(), "application is exiting");
        Config::generate().await?;
        self.apply_generate_config().await
    }

    /// The caller holds APPLY_LOCK from the first draft edit through this commit.
    pub async fn apply_generate_config(&self) -> Result<(bool, String)> {
        let result = self.validate_and_apply().await;
        let runtime = Config::runtime().await;
        if matches!(&result, Ok((true, _))) {
            runtime.apply();
        } else {
            runtime.discard();
        }
        result
    }

    async fn validate_and_apply(&self) -> Result<(bool, String)> {
        let yaml = Config::runtime_yaml().await?;
        anyhow::ensure!(!yaml.trim().is_empty(), "Empty runtime configuration");
        let (valid, reason) = CoreConfigValidator::global().validate_runtime_yaml(&yaml).await?;
        if !valid {
            return Ok((false, reason));
        }

        let runtime = Config::runtime().await.latest_arc();
        let config = runtime
            .config
            .as_ref()
            .ok_or_else(|| anyhow!("Missing runtime configuration"))?;
        let path = dirs::ipc_path().map_err(|_| anyhow!("Core IPC unavailable"))?;
        let socket = path.to_string_lossy();
        let _lifecycle = self.lifecycle.lock().await;
        let exit = handle::Handle::global();
        #[cfg(windows)]
        if super::windows_tun::enabled(config)
            && !Config::runtime()
                .await
                .data_arc()
                .config
                .as_ref()
                .is_some_and(super::windows_tun::enabled)
        {
            self.enable_windows_tun(&socket, &yaml, config).await?;
            return Ok((true, String::new()));
        }
        let choices = exit.until_exit(async { Ok(SavedChoices::capture().await) }).await?;
        if exit
            .until_exit(self.reload_config(&socket, &yaml, config))
            .await
            .is_err()
        {
            anyhow::ensure!(!handle::Handle::global().is_exiting(), "application is exiting");
            logging!(
                warn,
                Type::Core,
                "Runtime reload failed, restarting core with in-memory configuration"
            );
            if self.restart_and_confirm(&socket, config).await.is_err() {
                // Both a rejected PUT and an unconfirmed restart may have left
                // the controller running a partial configuration. Restore the
                // committed runtime, never a draft or the just-rejected bytes.
                let runtime = Config::runtime().await;
                runtime.discard();
                if let Some(previous) = runtime.data_arc().config.as_ref()
                    && !handle::Handle::global().is_exiting()
                {
                    if self.restart_and_confirm(&socket, previous).await.is_ok() {
                        SavedChoices::restore(choices).await;
                    } else {
                        logging!(error, Type::Core, "Could not restore previous core configuration");
                    }
                }
                return Err(anyhow!("Core configuration could not be applied"));
            }
        }
        SavedChoices::restore(choices).await;
        logging!(info, Type::Core, "Runtime configuration verified");
        Ok((true, String::new()))
    }

    async fn reload_config(&self, socket: &str, yaml: &str, config: &Mapping) -> Result<()> {
        reload_config_at(socket, yaml).await?;
        confirm_runtime(socket, config, Duration::from_secs(3)).await?;
        if *self.get_running_mode() == RunningMode::Service {
            service::sync_service_runtime(yaml).await?;
        }
        Ok(())
    }

    async fn restart_and_confirm(&self, socket: &str, config: &Mapping) -> Result<()> {
        self.restart_inner().await?;
        // A spawned process may still be booting or may have exited without applying the draft.
        handle::Handle::global()
            .until_exit(confirm_runtime(socket, config, Duration::from_secs(10)))
            .await
    }
}

pub(super) async fn confirm_runtime(socket: &str, expected: &Mapping, timeout: Duration) -> Result<()> {
    tokio::time::timeout(timeout, async {
        loop {
            if let Ok(general) = read_snapshot_at(socket, CoreSnapshotKind::Config).await
                && let Ok(routes) = read_snapshot_at(socket, CoreSnapshotKind::Proxies).await
                && runtime_matches(expected, &general, &routes)
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(150)).await;
        }
    })
    .await
    .map_err(|_| anyhow!("Core runtime confirmation failed"))
}

fn runtime_matches(expected: &Mapping, general: &serde_json::Value, routes: &serde_json::Value) -> bool {
    let mode = expected.get("mode").and_then(Value::as_str).unwrap_or("rule");
    if !general["mode"]
        .as_str()
        .is_some_and(|live| live.eq_ignore_ascii_case(mode))
    {
        return false;
    }
    for key in ["mixed-port", "port", "socks-port", "redir-port", "tproxy-port"] {
        let port = expected.get(key).and_then(Value::as_u64).unwrap_or(0);
        if general[key].as_u64() != Some(port) {
            return false;
        }
    }
    if let Some(enabled) = expected
        .get("tun")
        .and_then(|tun| tun.get("enable"))
        .and_then(Value::as_bool)
        && general["tun"]["enable"].as_bool() != Some(enabled)
    {
        return false;
    }

    // The controller may answer before routes have been replaced. Require the
    // configured set, including its removals when logging out or changing users.
    let Some(proxies) = routes["proxies"].as_object() else {
        return false;
    };
    let names = ["proxies", "proxy-groups"]
        .into_iter()
        .filter_map(|key| expected.get(key).and_then(Value::as_sequence))
        .flatten()
        .filter_map(|entry| entry.get("name").and_then(Value::as_str))
        .collect::<HashSet<_>>();
    names.iter().all(|name| proxies.contains_key(*name))
        && proxies.keys().all(|name| {
            names.contains(name.as_str())
                || matches!(
                    name.as_str(),
                    "GLOBAL" | "DIRECT" | "REJECT" | "REJECT-DROP" | "PASS" | "PASS-RULE" | "COMPATIBLE"
                )
        })
}

#[cfg(test)]
mod memory_tests {
    use super::{confirm_runtime, reload_config_at, runtime_matches};
    use crate::core::manager::input;
    use anyhow::{Context as _, Result, ensure};
    use serde_json::json;
    use serde_yaml_ng::Mapping;
    use std::{env, fs, net::TcpListener, path::Path, process::Command, time::Duration};

    #[tokio::test]
    async fn real_core_confirms_startup_hot_reload_and_clear() -> Result<()> {
        let Ok(target) = env::var("BLUELAYER_BUILD_TARGET") else {
            ensure!(env::var_os("CI").is_none(), "Missing BLUELAYER_BUILD_TARGET in CI");
            return Ok(());
        };
        ensure!(
            matches!(
                target.as_str(),
                "x86_64-pc-windows-msvc" | "x86_64-unknown-linux-gnu" | "aarch64-apple-darwin" | "x86_64-apple-darwin"
            ),
            "Unexpected test target"
        );
        for core in ["bluelayer-mihomo", "bluelayer-mihomo-alpha"] {
            let binary = Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("sidecar")
                .join(format!("{core}-{target}{}", env::consts::EXE_SUFFIX));
            exercise_memory_core(&binary)
                .await
                .with_context(|| format!("Testing {core}"))?;
        }
        Ok(())
    }

    async fn exercise_memory_core(binary: &Path) -> Result<()> {
        let id = nanoid::nanoid!(12);
        let home = env::temp_dir().join(format!("bl-{id}"));
        fs::create_dir(&home)?;
        scopeguard::defer! { let _ = fs::remove_dir_all(&home); }
        #[cfg(windows)]
        let socket = format!(r"\\.\pipe\bl-{id}");
        #[cfg(unix)]
        let socket = home.join("m.sock").to_string_lossy().into_owned();
        let command = || {
            let mut cmd = Command::new(binary);
            cmd.current_dir(&home);
            // In particular, don't inherit TCP controller overrides or post-up scripts.
            for (key, _) in env::vars_os() {
                if key.to_string_lossy().to_ascii_uppercase().starts_with("CLASH_") {
                    cmd.env_remove(key);
                }
            }
            input::core_command(cmd, &home, Some(&socket))
        };
        // Reserve distinct loopback proxy ports. The controller is local IPC only.
        let first = TcpListener::bind(("127.0.0.1", 0))?;
        let second = TcpListener::bind(("127.0.0.1", 0))?;
        let fixture = |mode: &str, port: u16, name: &str| {
            let routes = if name.is_empty() {
                "proxies: []\nproxy-groups: []".to_owned()
            } else {
                format!(
                    "proxies: [{{name: {name}, type: socks5, server: 127.0.0.1, port: 65534}}]\nproxy-groups: [{{name: {name}-group, type: select, proxies: [{name}, DIRECT]}}]"
                )
            };
            format!(
                "mode: {mode}\nport: {port}\nallow-lan: false\ntun: {{enable: false}}\nexternal-controller: ''\nexternal-controller-tls: ''\nlog-level: silent\ndns: {{enable: false}}\nprofile: {{store-selected: false}}\n{routes}\nrules: [\"MATCH,DIRECT\"]\n"
            )
        };
        let initial = fixture("rule", first.local_addr()?.port(), "old-node");
        let updated = fixture("global", second.local_addr()?.port(), "new-node");
        let cleared = fixture("direct", 0, "");
        let timeout = Duration::from_secs(20);
        drop(first);
        let mut child = input::spawn_with_config(command(), &initial).await?;
        let result = async {
            confirm_runtime(&socket, &serde_yaml_ng::from_str(&initial)?, timeout)
                .await
                .context("startup")?;
            drop(second);
            reload_config_at(&socket, &updated).await?;
            confirm_runtime(&socket, &serde_yaml_ng::from_str(&updated)?, timeout)
                .await
                .context("hot reload")?;
            reload_config_at(&socket, &cleared).await?;
            confirm_runtime(&socket, &serde_yaml_ng::from_str(&cleared)?, timeout)
                .await
                .context("clear")?;
            Ok::<_, anyhow::Error>(())
        }
        .await;
        child.kill().await?;
        result?;

        // Logout restarts the process, so verify that no prior route survives a fresh stdin start.
        let mut child = input::spawn_with_config(command(), &cleared).await?;
        let result = confirm_runtime(&socket, &serde_yaml_ng::from_str(&cleared)?, timeout).await;
        child.kill().await?;
        result.context("restart after clear")?;
        verify_saved_mixed_port(&home, &socket, command, &cleared).await?;
        for entry in fs::read_dir(&home)? {
            let path = entry?.path();
            ensure!(
                !matches!(path.extension().and_then(|ext| ext.to_str()), Some("yaml" | "yml")),
                "Unexpected YAML file"
            );
        }
        Ok(())
    }

    async fn verify_saved_mixed_port(
        home: &Path,
        socket: &str,
        command: impl Fn() -> Command,
        base: &str,
    ) -> Result<()> {
        use crate::config::{IVerge, sync_runtime_ports_from_verge};
        use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};

        // Only preferences are persisted. The core gets a fresh in-memory profile on each boot.
        let settings = home.join("settings");
        fs::create_dir(&settings)?;
        let path = settings.join("verge.yaml");
        let mut prefs = IVerge::template();
        prefs.patch_config(&IVerge {
            verge_mixed_port: Some(7897),
            ..IVerge::default()
        });
        prefs.save_to_path(&path).await?;
        for boot in 1..=2 {
            let prefs = IVerge::load_from_path(&path).await?;
            let mut expected: Mapping = serde_yaml_ng::from_str(base)?;
            expected.insert("mixed-port".into(), 17897_u16.into());
            sync_runtime_ports_from_verge(&mut expected, &prefs);
            ensure!(
                expected.get("mixed-port").and_then(|port| port.as_u64()) == Some(7897),
                "Mixed port reset on boot {boot}"
            );
            let yaml = serde_yaml_ng::to_string(&expected)?;
            let mut child = input::spawn_with_config(command(), &yaml).await?;
            let result = async {
                confirm_runtime(socket, &expected, Duration::from_secs(20)).await?;
                // A SOCKS greeting confirms the listener without contacting any external host.
                tokio::time::timeout(Duration::from_secs(5), async {
                    let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", 7897)).await?;
                    stream.write_all(&[5, 1, 0]).await?;
                    let mut reply = [0; 2];
                    stream.read_exact(&mut reply).await?;
                    ensure!(reply == [5, 0], "Unexpected mixed-port handshake");
                    Ok::<_, anyhow::Error>(())
                })
                .await?
            }
            .await;
            child.kill().await?;
            result.with_context(|| format!("Saved mixed port 7897 on boot {boot}"))?;
        }
        Ok(())
    }

    #[test]
    fn checks_ports_mode_tun_and_complete_routes_before_commit() -> anyhow::Result<()> {
        let draft: Mapping = serde_yaml_ng::from_str(
            "mode: Rule\nmixed-port: 17897\ntun: {enable: true}\nproxies: [{name: node}]\nproxy-groups: [{name: group}]",
        )?;
        let general = json!({"mode":"rule","mixed-port":17897,"port":0,"socks-port":0,"redir-port":0,"tproxy-port":0,
            "tun":{"enable":true}});
        let routes = json!({"proxies":{"GLOBAL":{},"DIRECT":{},"PASS-RULE":{},"node":{},"group":{}}});
        assert!(runtime_matches(&draft, &general, &routes));
        for (key, wrong) in [
            ("mode", json!("global")),
            ("mixed-port", json!(7890)),
            ("socks-port", json!(1080)),
            ("tun", json!({"enable":false})),
        ] {
            let mut stale = general.clone();
            stale[key] = wrong;
            assert!(!runtime_matches(&draft, &stale, &routes));
        }
        for missing in ["node", "group"] {
            let mut partial = routes.clone();
            if let Some(proxies) = partial["proxies"].as_object_mut() {
                proxies.remove(missing);
            }
            assert!(!runtime_matches(&draft, &general, &partial));
        }
        let cleared: Mapping = serde_yaml_ng::from_str("mode: rule\nmixed-port: 17897")?;
        assert!(!runtime_matches(&cleared, &general, &routes));
        let empty = json!({"proxies":{"GLOBAL":{}, "DIRECT":{}, "PASS-RULE":{}, "COMPATIBLE":{}}});
        assert!(runtime_matches(&cleared, &general, &empty));
        Ok(())
    }
}
