//! Exercise a standalone daemon or an already running SCM service on a disposable Windows host.
#![cfg(all(windows, feature = "client"))]

use anyhow::{Context as _, Result, ensure};
use clash_verge_service_ipc::{
    ClashConfig, CoreConfig, IpcConfig, ServiceAvailability, VERSION, WriterConfig, get_version, probe_availability,
    set_config, start_clash, stop_clash, sync_runtime,
};
use std::{env, fs, net::TcpListener, path::Path, time::Duration};
use tokio::{
    io::{AsyncReadExt as _, AsyncWriteExt as _},
    net::TcpStream,
    process::Command,
    time::{sleep, timeout},
};

// The Windows recovery job runs this before and after explicit removal.
#[tokio::test]
async fn settings_service_registration() -> Result<()> {
    let Ok(expected) = env::var("BLUELAYER_EXPECT_REGISTRATION") else {
        return Ok(());
    };
    let registered = clash_verge_service_ipc::windows_service_registered().await?;
    assert_eq!(registered, expected.parse::<bool>()?);
    // A stopped service must never satisfy the desktop's fallback after exit 1.
    let confirmed = clash_verge_service_ipc::confirm_windows_service_removal();
    assert_eq!(confirmed.is_ok(), !registered);
    assert_ne!(probe_availability().await?, ServiceAvailability::Ready);
    Ok(())
}

#[tokio::test]
async fn packaged_daemon_runs_both_tun_cores() -> Result<()> {
    if env::var("BLUELAYER_TUN_TEST_RUNNER").as_deref() != Ok("github-hosted")
        || env::var("GITHUB_ACTIONS").as_deref() != Ok("true")
    {
        return Ok(());
    }
    let (original, daemon) = if let Some(path) = env::var_os("BLUELAYER_INSTALLED_ROOT") {
        let path = Path::new(&path);
        ensure!(path.is_absolute(), "BLUELAYER_INSTALLED_ROOT must be absolute");
        for file in ["bluelayer-mihomo.exe", "bluelayer-mihomo-alpha.exe"] {
            ensure!(path.join(file).is_file(), "Missing packaged core: {file}");
        }
        (path.to_path_buf(), None)
    } else {
        ensure!(probe_availability().await? == ServiceAvailability::NotInstalled);
        let original = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../original")
            .canonicalize()?;
        let daemon = original.join("resources/bluelayer-mihomo-service.exe");
        ensure!(daemon.is_file(), "Missing packaged service");
        (original, Some(daemon))
    };
    let root = env::temp_dir().join(format!("bl-service-tun-{}", std::process::id()));
    fs::create_dir(&root)?;
    let child = daemon
        .map(|path| Command::new(path).current_dir(&root).kill_on_drop(true).spawn())
        .transpose()?;
    let result = async {
        set_config(Some(IpcConfig {
            default_timeout: Duration::from_millis(150),
            retry_delay: Duration::from_millis(250),
            max_retries: 20,
        }))
        .await;
        timeout(Duration::from_secs(10), async {
            while !matches!(probe_availability().await, Ok(ServiceAvailability::Ready)) {
                sleep(Duration::from_millis(100)).await;
            }
        })
        .await
        .context("Service did not become ready")?;
        if child.is_none() {
            assert!(clash_verge_service_ipc::windows_service_registered().await?);
            use platform_lib::{
                service::{ServiceAccess, ServiceState},
                service_manager::{ServiceManager, ServiceManagerAccess},
            };
            let scm = ServiceManager::local_computer(None::<&str>, ServiceManagerAccess::CONNECT)?;
            let service = scm.open_service("bluelayer_mihomo_service", ServiceAccess::QUERY_STATUS)?;
            ensure!(
                service.query_status()?.current_state == ServiceState::Running,
                "SCM service is not running"
            );
            println!("SCM service running, IPC ready");
        }
        let version = timeout(Duration::from_millis(750), get_version()).await??;
        ensure!(
            version.code == 0 && version.data.as_deref() == Some(VERSION),
            "Service version mismatch"
        );
        for (core, device) in [
            ("bluelayer-mihomo", "BLServiceA"),
            ("bluelayer-mihomo-alpha", "BLServiceB"),
        ] {
            let running = exercise(&original, &root, core, device).await;
            let stopped = stop_clash().await?;
            ensure!(stopped.code == 0, "Service stop rejected");
            running?;
            timeout(Duration::from_secs(5), async {
                while TcpListener::bind(("127.0.0.1", 7897)).is_err() {
                    sleep(Duration::from_millis(100)).await;
                }
            })
            .await
            .context("Mixed port still occupied after stop")?;
            println!("PASS {core}: service start, adapter Up, SOCKS response, sync, stop and release");
        }
        Ok::<(), anyhow::Error>(())
    }
    .await;
    if let Some(mut child) = child {
        child.kill().await?;
    }
    let _ = fs::remove_dir_all(root);
    result
}

async fn exercise(original: &Path, root: &Path, core: &str, device: &str) -> Result<()> {
    let dir = root.join(core);
    fs::create_dir(&dir)?;
    let yaml = serde_json::json!({
        "mode":"rule","mixed-port":7897,"allow-lan":false,"rules":["MATCH,REJECT"],
        "dns":{"enable":true,"enhanced-mode":"fake-ip","nameserver":["127.0.0.1:65534"]},
        "tun":{"enable":true,"device":device,"stack":"gvisor","auto-route":true,
            "auto-detect-interface":true,"strict-route":false,"route-address":["198.19.255.252/30"]}
    })
    .to_string();
    let payload = ClashConfig {
        core_config: CoreConfig {
            core_path: original.join(format!("{core}.exe")).display().to_string(),
            core_ipc_path: format!(r"\\.\pipe\bl-test-{}-{device}", std::process::id()),
            config_yaml: yaml.clone(),
            config_dir: dir.display().to_string(),
        },
        log_config: WriterConfig {
            directory: root.join("logs").display().to_string(),
            ..Default::default()
        },
    };
    ensure!(start_clash(&payload).await?.code == 0, "Service start rejected");
    let script =
        format!("if ((Get-NetAdapter -Name '{device}' -ErrorAction SilentlyContinue).Status -ne 'Up') {{exit 1}}");
    timeout(Duration::from_secs(50), async {
        loop {
            if Command::new("powershell.exe")
                .args(["-NoProfile", "-NonInteractive", "-Command", &script])
                .kill_on_drop(true)
                .status()
                .await?
                .success()
            {
                break;
            }
            sleep(Duration::from_millis(200)).await;
        }
        let mut stream = TcpStream::connect(("127.0.0.1", 7897)).await?;
        stream.write_all(&[5, 1, 0]).await?;
        let mut reply = [0; 2];
        stream.read_exact(&mut reply).await?;
        ensure!(reply == [5, 0], "Unexpected SOCKS handshake");
        Ok::<(), anyhow::Error>(())
    })
    .await
    .context("Adapter or port not ready")??;
    ensure!(sync_runtime(&yaml).await?.code == 0, "Service sync rejected");
    Ok(())
}
