//! Switch binaries using a single in-memory configuration. A candidate must
//! pass validation before stopping the current process, and must answer on the
//! controller before it can become the saved preference.
use super::{CoreManager, choices::SavedChoices, config::confirm_runtime};
use crate::{
    config::{Config, IVerge, memory::APPLY_LOCK},
    core::{handle::Handle, validate::CoreConfigValidator},
    feat::VERGE_PATCH_LOCK,
    utils::{dirs, help},
};
use anyhow::{Context as _, Result, bail, ensure};
use clash_verge_logging::{Type, logging, logging_error};
use std::{
    fs,
    io::{self, Write as _},
    path::Path,
};

impl CoreManager {
    pub async fn change_core(&self, requested: &str) -> Result<&'static str> {
        let target = IVerge::canonical_core(requested).context("不支持的内核")?;
        // Same lock order as changing ports from settings. Never call the public
        // restart/update commands under these locks, as they acquire them again.
        let _settings = VERGE_PATCH_LOCK.lock().await;
        let _apply = APPLY_LOCK.lock().await;
        let _lifecycle = self.lifecycle.lock().await;
        let settings = Config::verge().await;
        let previous = settings.data_arc().get_valid_clash_core();
        if previous.as_str() == target {
            return Ok(target);
        }

        let yaml = Config::runtime_yaml().await?;
        let runtime = Config::runtime().await.latest_arc();
        let config = runtime.config.as_ref().context("运行配置不可用")?;
        let path = dirs::ipc_path()?;
        let socket = dirs::path_to_str(&path)?;
        let (valid, reason) = CoreConfigValidator::global()
            .validate_for_core(target, &yaml)
            .await
            .context("无法运行目标内核进行校验")?;
        ensure!(valid, "{reason}");
        logging_error!(Type::Core, Config::profiles().await.data_arc().save_file().await);
        let choices = SavedChoices::capture().await;
        ensure!(!Handle::global().is_exiting(), "应用正在退出");
        let launch = self.prepare_startup().await?;
        self.stop_inner().await.context("无法停止当前内核")?;

        let start = async |core: &str| {
            self.start_named(core, &yaml, launch).await.context("内核启动失败")?;
            Handle::global()
                .until_exit(confirm_runtime(socket, config, launch.startup_timeout()))
                .await
                .context("内核运行配置未生效")
        };
        let result = activate_or_restore(
            start(target),
            async {
                ensure!(!Handle::global().is_exiting(), "应用正在退出");
                let mut next = (*settings.data_arc()).clone();
                next.clash_core = Some(target.into());
                save_preference(&next).await.context("无法保存内核设置")?;
                settings.edit_draft(|draft| draft.clash_core = next.clash_core);
                settings.apply();
                Ok(())
            },
            self.stop_inner(),
            start(&previous),
        )
        .await;
        if !Handle::global().is_exiting() && *self.get_running_mode() != super::RunningMode::NotRunning {
            SavedChoices::restore(choices).await;
        }
        result.map(|()| target)
    }
}

// Only the application's preferences go through this path, never the runtime
// configuration. Keep the old settings readable even when the disk fills up.
async fn save_preference(next: &IVerge) -> Result<()> {
    let path = dirs::verge_path()?;
    let doc = help::serialize_yaml(next, Some("# Clash Verge Config")).await?;
    tokio::task::spawn_blocking(move || replace_preferences(&path, |file| file.write_all(doc.as_bytes()))).await??;
    Ok(())
}

fn replace_preferences(path: &Path, write: impl FnOnce(&mut fs::File) -> io::Result<()>) -> io::Result<()> {
    let tmp = path.with_file_name(format!(".prefs-{}.tmp", nanoid::nanoid!(12)));
    let mut options = fs::OpenOptions::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        options.mode(0o600);
    }
    let mut file = options.write(true).create_new(true).open(&tmp)?;
    let result = write(&mut file).and_then(|()| file.sync_all());
    drop(file);
    let result = result.and_then(|()| fs::rename(&tmp, path));
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

/// The caller already stopped the original. Reap a failed candidate before
/// attempting to reclaim the same ports and local controller endpoint.
async fn activate_or_restore(
    start_candidate: impl Future<Output = Result<()>>,
    commit: impl Future<Output = Result<()>>,
    stop_candidate: impl Future<Output = Result<()>>,
    restart_previous: impl Future<Output = Result<()>>,
) -> Result<()> {
    let result = async {
        start_candidate.await?;
        commit.await
    }
    .await;
    let Err(error) = result else { return Ok(()) };
    logging!(warn, Type::Core, "Core switch failed: {error}; attempting rollback");
    stop_candidate.await.context("切换失败，无法停止目标内核")?;
    if restart_previous.await.is_err() {
        bail!("切换失败，原内核也未能恢复");
    }
    Err(error.context("切换失败，已恢复原内核"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::future::ready;
    use std::time::Duration;

    #[test]
    fn only_known_ids_or_their_exact_legacy_aliases_are_accepted() {
        for (id, alias) in [
            ("bluelayer-mihomo", "verge-mihomo"),
            ("bluelayer-mihomo-alpha", "verge-mihomo-alpha"),
        ] {
            assert_eq!(IVerge::canonical_core(id), Some(id));
            assert_eq!(IVerge::canonical_core(alias), Some(id));
            let settings = IVerge {
                clash_core: Some(alias.into()),
                ..Default::default()
            };
            assert_eq!(settings.get_valid_clash_core().as_str(), id);
        }
        for invalid in [
            "",
            "mihomo",
            "../bluelayer-mihomo",
            "bluelayer-mihomo.exe",
            "verge-mihomo-beta",
        ] {
            assert_eq!(IVerge::canonical_core(invalid), None);
        }
    }

    #[tokio::test]
    async fn rejected_candidates_cannot_overwrite_the_saved_choice() {
        for (launch_ok, save_ok, expected) in [
            (true, true, vec!["new", "save"]),
            (false, true, vec!["new", "stop", "old"]),
            (true, false, vec!["new", "save", "stop", "old"]),
        ] {
            let calls = RefCell::new(Vec::<String>::new());
            let result = activate_or_restore(
                async {
                    calls.borrow_mut().push("new".into());
                    ensure!(launch_ok, "test rejection");
                    Ok(())
                },
                async {
                    calls.borrow_mut().push("save".into());
                    ensure!(save_ok, "test write error");
                    Ok(())
                },
                async {
                    calls.borrow_mut().push("stop".into());
                    Ok(())
                },
                async {
                    calls.borrow_mut().push("old".into());
                    Ok(())
                },
            )
            .await;
            assert_eq!(result.is_ok(), launch_ok && save_ok);
            assert_eq!(calls.into_inner(), expected);
        }
    }

    #[tokio::test]
    async fn failed_rollback_is_reported() {
        let error = activate_or_restore(async { bail!("test rejection") }, ready(Ok(())), ready(Ok(())), async {
            bail!("no rollback")
        })
        .await
        .unwrap_err();
        assert!(error.to_string().contains("原内核也未能恢复"));
    }

    // real IPC: stable -> alpha -> stable, then roll back an uncommitted switch.
    #[tokio::test]
    async fn real_core_switch_reuses_controller_and_preserves_live_config() -> Result<()> {
        use crate::core::manager::input;
        use std::{env, net::TcpListener, process::Command};
        use tokio::{process::Child, sync::Mutex};
        let Ok(target) = env::var("BLUELAYER_BUILD_TARGET") else {
            ensure!(env::var_os("CI").is_none(), "Missing BLUELAYER_BUILD_TARGET in CI");
            return Ok(());
        };
        ensure!(matches!(
            target.as_str(),
            "x86_64-pc-windows-msvc" | "x86_64-unknown-linux-gnu" | "aarch64-apple-darwin" | "x86_64-apple-darwin"
        ));
        let id = nanoid::nanoid!(10);
        let home = env::temp_dir().join(format!("bl-{id}"));
        fs::create_dir(&home)?;
        scopeguard::defer! { let _ = fs::remove_dir_all(&home); }
        #[cfg(windows)]
        let socket = format!(r"\\.\pipe\bl-{id}");
        #[cfg(unix)]
        let socket = home.join("m.sock").to_string_lossy().into_owned();
        let command = |name: &str, ipc| {
            let exe = Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("sidecar")
                .join(format!("{name}-{target}{}", env::consts::EXE_SUFFIX));
            let mut cmd = Command::new(exe);
            cmd.current_dir(&home);
            for (key, _) in env::vars_os() {
                if key.to_string_lossy().to_ascii_uppercase().starts_with("CLASH_") {
                    cmd.env_remove(key);
                }
            }
            input::core_command(cmd, &home, ipc)
        };
        let port = TcpListener::bind(("127.0.0.1", 0))?.local_addr()?.port();
        let yaml = format!(
            "mode: rule\nport: {port}\nallow-lan: false\ntun: {{enable: false}}\nexternal-controller: ''\ndns: {{enable: false}}\nprofile: {{store-selected: false}}\nproxies: [{{name: choice, type: socks5, server: 127.0.0.1, port: 65534}}]\nproxy-groups: [{{name: test-group, type: select, proxies: [choice, DIRECT]}}]\nrules: [\"MATCH,DIRECT\"]\n"
        );
        let config = serde_yaml_ng::from_str(&yaml)?;
        let child = Mutex::new(None::<Child>);
        let start = async |name: &str| {
            #[cfg(unix)]
            clash_verge_service_ipc::ensure_ipc_idle(Path::new(&socket)).await?;
            *child.lock().await = Some(input::spawn_with_config(command(name, Some(&socket)), &yaml).await?);
            confirm_runtime(&socket, &config, Duration::from_secs(10)).await
        };
        let stop = async || {
            if let Some(mut process) = child.lock().await.take() {
                process.kill().await?;
            }
            Ok::<(), anyhow::Error>(())
        };
        let (stable, alpha) = ("bluelayer-mihomo", "bluelayer-mihomo-alpha");
        start(stable).await?;
        ensure!(!input::validate(command(alpha, None), "proxies: [").await?);
        confirm_runtime(&socket, &config, Duration::from_secs(3)).await?;
        for (old, new, fail_save) in [(stable, alpha, false), (alpha, stable, false), (stable, alpha, true)] {
            ensure!(input::validate(command(new, None), &yaml).await?);
            stop().await?;
            let result = activate_or_restore(
                start(new),
                async {
                    ensure!(!fail_save, "simulated save failure");
                    Ok(())
                },
                stop(),
                start(old),
            )
            .await;
            if fail_save {
                ensure!(result.unwrap_err().root_cause().to_string() == "simulated save failure");
            } else {
                result?;
            }
            confirm_runtime(&socket, &config, Duration::from_secs(3)).await?;
        }
        stop().await?;
        for entry in fs::read_dir(&home)? {
            ensure!(!matches!(
                entry?.path().extension().and_then(|e| e.to_str()),
                Some("yaml" | "yml")
            ));
        }
        Ok(())
    }

    #[test]
    fn preference_write_failure_retains_original_and_cleans_partial_file() -> Result<()> {
        let home = std::env::temp_dir().join(format!("prefs-test-{}", nanoid::nanoid!(12)));
        fs::create_dir(&home)?;
        scopeguard::defer! { let _ = fs::remove_dir_all(&home); }
        let path = home.join("prefs");
        fs::write(&path, b"original")?;
        let failed = replace_preferences(&path, |file| {
            file.write_all(b"partial")?;
            Err(io::Error::other("simulated disk error"))
        });
        assert!(failed.is_err());
        assert_eq!(fs::read(&path)?, b"original");
        assert_eq!(fs::read_dir(&home)?.count(), 1);
        replace_preferences(&path, |file| file.write_all(b"complete"))?;
        assert_eq!(fs::read(&path)?, b"complete");
        assert_eq!(fs::read_dir(&home)?.count(), 1);
        Ok(())
    }
}
