#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
fn main() {
    panic!("This program is not intended to run on this platform.");
}

#[cfg(windows)]
fn main() -> anyhow::Result<()> {
    clash_verge_service_ipc::windows_service::uninstall()
}

#[cfg(unix)]
use anyhow::{Context as _, Result, bail};
#[cfg(unix)]
use std::{fs, path::Path};

#[cfg(target_os = "macos")]
fn main() -> Result<()> {
    let plist = Path::new("/Library/LaunchDaemons/uk.bluelayer.client.service.plist");
    let bundle = Path::new("/Library/PrivilegedHelperTools/uk.bluelayer.client.service.bundle");
    unload_launchd(command("/bin/launchctl"))?;
    remove_if_present(fs::remove_dir_all(bundle)).context("Failed to remove service bundle")?;
    remove_if_present(fs::remove_file(plist)).context("Failed to remove service plist")
}

#[cfg(target_os = "linux")]
fn main() -> Result<()> {
    uninstall_systemd(
        Path::new("/etc/systemd/system/bluelayer-mihomo-service.service"),
        command("/usr/bin/systemctl"),
    )
}

#[cfg(unix)]
fn remove_if_present(result: std::io::Result<()>) -> Result<()> {
    match result {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        other => Ok(other?),
    }
}

#[cfg(unix)]
fn command(program: &'static str) -> impl FnMut(&[&str]) -> Result<Option<String>> {
    let debug = std::env::args().any(|arg| arg == "--debug");
    move |args| {
        if debug {
            println!("Executing: {} {}", program, args.join(" "));
        }
        let output = std::process::Command::new(program)
            .env("LC_ALL", "C")
            .args(args)
            .output()
            .with_context(|| format!("Failed to execute {program}"))?;
        let stdout = String::from_utf8_lossy(&output.stdout);
        if output.status.success()
            || (program == "/usr/bin/systemctl"
                && args[0] == "show"
                && output.status.code() == Some(4)
                && stdout.lines().any(|line| line == "LoadState=not-found"))
        {
            return Ok(Some(stdout.into_owned()));
        }
        // launchctl print returns 113 for a missing service in an existing domain.
        // Neither a missing executable nor a permissions error means "unloaded".
        if program == "/bin/launchctl" && args[0] == "print" && output.status.code() == Some(113) {
            return Ok(None);
        }
        bail!(
            "{program} {} failed ({}): {}",
            args[0],
            output.status,
            String::from_utf8_lossy(&output.stderr).trim()
        )
    }
}

#[cfg(unix)]
fn await_removal(mut removed: impl FnMut() -> Result<bool>) -> Result<()> {
    for _ in 0..30 {
        if removed()? {
            return Ok(());
        }
        #[cfg(not(test))]
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    bail!("Service removal did not complete")
}

#[cfg(any(target_os = "macos", all(unix, test)))]
fn unload_launchd(mut run: impl FnMut(&[&str]) -> Result<Option<String>>) -> Result<()> {
    const SERVICE: &str = "system/uk.bluelayer.client.service";
    if run(&["print", SERVICE])?.is_none() {
        return Ok(());
    }
    // bootout stops and unregisters even a KeepAlive job. A separate stop
    // would let launchd restart it. Target the label even if the plist is gone.
    let result = run(&["disable", SERVICE]).and_then(|_| run(&["bootout", SERVICE]));
    // Another uninstaller may already be removing the job.
    if let Err(err) = await_removal(|| Ok(run(&["print", SERVICE])?.is_none())) {
        result.context("Failed to unload launchd service")?;
        return Err(err);
    }
    Ok(())
}

#[cfg(any(target_os = "linux", all(unix, test)))]
fn uninstall_systemd(unit: &Path, mut run: impl FnMut(&[&str]) -> Result<Option<String>>) -> Result<()> {
    use anyhow::ensure;
    const SERVICE: &str = "bluelayer-mihomo-service.service";
    const SHOW: &[&str] = &["show", "--property=LoadState,ActiveState", SERVICE];

    fn state(output: Option<String>) -> Result<(bool, bool)> {
        let output = output.context("No systemd state")?;
        let field = |prefix| {
            output
                .lines()
                .find_map(|line| line.strip_prefix(prefix))
                .filter(|v| !v.is_empty())
        };
        let missing = field("LoadState=").context("Missing systemd LoadState")? == "not-found";
        let stopped = matches!(
            field("ActiveState=").context("Missing systemd ActiveState")?,
            "inactive" | "failed"
        );
        Ok((missing, stopped))
    }

    let (mut missing, mut stopped) = state(run(SHOW)?)?;
    if missing && unit.try_exists()? {
        // An interrupted install can leave a unit not yet known to systemd.
        run(&["daemon-reload"])?;
        (missing, stopped) = state(run(SHOW)?)?;
    }
    if !stopped {
        let stop = run(&["stop", SERVICE]);
        // A concurrently removed unit can cause stop to fail; verify instead.
        (missing, stopped) = state(run(SHOW)?)?;
        if !missing {
            stop.context("Failed to stop systemd service")?;
        }
        ensure!(stopped, "Service is still running");
    }
    if !missing && unit.try_exists()? {
        run(&["disable", SERVICE])?;
    }
    let (missing, stopped) = state(run(SHOW)?)?;
    ensure!(stopped, "Service restarted during removal");
    // Move the registration aside until systemd confirms it is gone. Retain
    // the original metadata and restore the file on reload or query errors.
    let backup = unit.with_extension("service.removing");
    if unit.try_exists()? {
        ensure!(!backup.try_exists()?, "Previous uninstall backup still exists");
        fs::rename(unit, &backup).context("Failed to move systemd unit")?;
    } else if missing && !backup.try_exists()? {
        return Ok(());
    }
    let removal = run(&["daemon-reload"]).and_then(|_| await_removal(|| Ok(state(run(SHOW)?)? == (true, true))));
    if let Err(err) = removal {
        if backup.try_exists()? && !unit.try_exists()? {
            fs::rename(&backup, unit).context("Failed to restore systemd unit")?;
        }
        return Err(err);
    }
    remove_if_present(fs::remove_file(backup)).context("Failed to remove systemd unit")
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    const MISSING: &str = "LoadState=not-found\nActiveState=inactive";
    const STOPPED: &str = "ActiveState=inactive\nLoadState=loaded";
    const RUNNING: &str = "LoadState=loaded\nActiveState=active";

    #[test]
    fn launchd_absence_is_distinct_from_probe_failure() {
        assert!(
            unload_launchd(|args| {
                assert_eq!(args[0], "print");
                Ok(None)
            })
            .is_ok()
        );
        assert!(unload_launchd(|_| bail!("access denied")).is_err());
    }

    #[test]
    fn launchd_waits_for_pending_removal_and_rejects_stuck_job() -> Result<()> {
        let mut prints = 0;
        unload_launchd(|args| {
            if args[0] == "print" {
                prints += 1;
            }
            Ok((prints < 3).then(String::new))
        })?;
        assert_eq!(prints, 3);
        for failed in ["disable", "bootout", "none"] {
            assert!(
                unload_launchd(|args| {
                    if args[0] == failed {
                        bail!("denied")
                    }
                    Ok(Some(String::new()))
                })
                .is_err()
            );
        }
        Ok(())
    }

    #[test]
    fn systemd_preserves_unit_on_failure_and_allows_repeated_removal() -> Result<()> {
        let dir = std::env::temp_dir().join(format!("bluelayer-removal-{}", std::process::id()));
        fs::create_dir(&dir)?;
        let unit = dir.join("test.service");
        fs::write(&unit, "original")?;
        for failed in ["stop", "disable", "daemon-reload", "still-loaded"] {
            let result = uninstall_systemd(&unit, |args| {
                if args[0] == failed {
                    bail!("denied")
                }
                Ok(Some(if failed == "stop" { RUNNING } else { STOPPED }.into()))
            });
            assert!(result.is_err());
            assert_eq!(fs::read_to_string(&unit)?, "original");
        }
        let mut running = true;
        let mut reloaded = false;
        uninstall_systemd(&unit, |args| {
            match args[0] {
                "stop" => running = false,
                "daemon-reload" => reloaded = true,
                _ => {}
            }
            Ok(Some(
                if running {
                    RUNNING
                } else if reloaded {
                    MISSING
                } else {
                    STOPPED
                }
                .into(),
            ))
        })?;
        assert!(!unit.try_exists()?);
        fs::write(&unit, "original")?;
        for _ in 0..2 {
            uninstall_systemd(&unit, |args| {
                assert_ne!(args[0], "stop");
                Ok(Some(if unit.try_exists()? { STOPPED } else { MISSING }.into()))
            })?;
            assert!(!unit.try_exists()?);
        }
        fs::remove_dir(dir)?;
        Ok(())
    }
}
