//! Both normal startup and validation feed a single, complete in-memory snapshot to Mihomo.
use anyhow::{Context as _, Result, bail, ensure};
use std::{
    path::Path,
    process::{Command, Stdio},
    time::Duration,
};
use tokio::{io::AsyncWriteExt as _, process::Child, time::timeout};

const WRITE_TIMEOUT: Duration = Duration::from_secs(15);
const CHECK_TIMEOUT: Duration = Duration::from_secs(30);

pub(crate) fn require_config(yaml: &str) -> Result<()> {
    // Empty input makes Mihomo fall back to a config file. Reject it before spawning.
    ensure!(
        yaml.lines()
            .map(str::trim)
            .any(|line| { !line.is_empty() && !line.starts_with('#') && line != "---" && line != "..." }),
        "Empty core configuration"
    );
    Ok(())
}

/// Keep Tauri's executable resolution and Windows creation flags. Its CommandChild
/// wrapper cannot close stdin independently, which is required for `-f -`.
pub(crate) fn core_command(mut command: Command, home: &Path, controller: Option<&str>) -> Command {
    command
        .env_remove("CLASH_CONFIG_STRING")
        .env_remove("CLASH_CONFIG_FILE")
        .stdin(Stdio::piped());
    if controller.is_none() {
        // A validation diagnostic may quote the YAML. Never capture it in the application log.
        command.arg("-t").stdout(Stdio::null()).stderr(Stdio::null());
    }
    command.arg("-d").arg(home).args(["-f", "-"]);
    if let Some(endpoint) = controller {
        let flag = if cfg!(windows) {
            "-ext-ctl-pipe"
        } else {
            "-ext-ctl-unix"
        };
        command
            .args([flag, endpoint])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt as _;
            // SAFETY: umask is async-signal-safe and applies only to this child.
            unsafe {
                command.pre_exec(|| {
                    tauri_plugin_clash_verge_sysinfo::libc::umask(0o007);
                    Ok(())
                });
            }
        }
    }
    command
}

pub(crate) async fn spawn_with_config(command: Command, yaml: &str) -> Result<Child> {
    require_config(yaml)?;
    let mut child = tokio::process::Command::from(command)
        .kill_on_drop(true)
        .spawn()
        .context("Cannot start the core")?;

    let write = async {
        let stdin = child.stdin.as_mut().context("Missing core stdin")?;
        stdin
            .write_all(yaml.as_bytes())
            .await
            .context("Cannot write core configuration")?;
        stdin.flush().await.context("Cannot flush core configuration")
    };
    let result = timeout(WRITE_TIMEOUT, write)
        .await
        .context("Core stdin timed out")
        .and_then(|r| r);
    if let Err(err) = result {
        // Terminate before closing stdin so a partial document cannot be applied.
        let _ = child.kill().await;
        return Err(err);
    }
    drop(child.stdin.take()); // EOF ends the document. No extra newline, file, argv or environment payload.
    Ok(child)
}

pub(crate) async fn validate(command: Command, yaml: &str) -> Result<bool> {
    let mut child = spawn_with_config(command, yaml).await?;
    match timeout(CHECK_TIMEOUT, child.wait()).await {
        Ok(status) => Ok(status.context("Cannot wait for core validation")?.success()),
        Err(_) => {
            let _ = child.kill().await;
            bail!("Core configuration validation timed out")
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn command_uses_stdin_and_preserves_controller() {
        for endpoint in [None, Some("local-ipc")] {
            let command = core_command(Command::new("mihomo"), Path::new("test home"), endpoint);
            let args: Vec<_> = command.get_args().collect();
            let ipc = if cfg!(windows) {
                "-ext-ctl-pipe"
            } else {
                "-ext-ctl-unix"
            };
            if let Some(endpoint) = endpoint {
                assert_eq!(args, ["-d", "test home", "-f", "-", ipc, endpoint]);
            } else {
                assert_eq!(args, ["-t", "-d", "test home", "-f", "-"]);
            }
            for key in ["CLASH_CONFIG_STRING", "CLASH_CONFIG_FILE"] {
                assert!(command.get_envs().any(|(name, value)| name == key && value.is_none()));
            }
        }
    }

    #[tokio::test]
    async fn reject_empty_before_spawn() {
        for yaml in ["", " \r\n\t ", "---\n# header\n..."] {
            let result = spawn_with_config(Command::new("nonexistent-test-program"), yaml).await;
            assert!(matches!(result, Err(err) if err.to_string() == "Empty core configuration"));
        }
    }

    // Run this test in a subprocess to verify the actual pipe and EOF on all three platforms.
    #[test]
    fn core_stdin_reader() -> Result<()> {
        if std::env::var_os("BLUELAYER_TEST_READ_STDIN").is_some() {
            let input = std::io::read_to_string(std::io::stdin())?;
            ensure!(input == "线路: 中文\n".repeat(32_768), "Incomplete stdin document");
        }
        Ok(())
    }

    #[tokio::test]
    async fn missing_pipe_fails_without_echoing_the_document() -> Result<()> {
        let mut command = Command::new(std::env::current_exe()?);
        command
            .arg("--list")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        let result = spawn_with_config(command, "secret: dummy-value").await;
        assert!(matches!(result, Err(err) if err.to_string() == "Missing core stdin"));
        Ok(())
    }

    #[tokio::test]
    async fn sends_large_utf8_document_and_eof_and_checks_exit_code() -> Result<()> {
        let fixture = || -> Result<Command> {
            let mut command = Command::new(std::env::current_exe()?);
            command
                .args([
                    "--exact",
                    &format!(
                        "{}::core_stdin_reader",
                        module_path!().split_once("::").map_or("", |(_, module)| module)
                    ),
                ])
                .env("BLUELAYER_TEST_READ_STDIN", "1")
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null());
            Ok(command)
        };
        assert!(validate(fixture()?, &"线路: 中文\n".repeat(32_768)).await?);
        assert!(!validate(fixture()?, "bad: input").await?);
        Ok(())
    }
}
