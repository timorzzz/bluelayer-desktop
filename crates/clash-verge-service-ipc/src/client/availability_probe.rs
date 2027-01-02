//! Single-shot background checks. Installation, version checks and core control
//! keep the normal retrying client. Never cache the IPC handshake itself.
use super::{IPC_AUTH_EXPECT, IPC_AUTH_HEADER_KEY, IPC_PATH, IpcCommand};
use anyhow::{Context as _, Result, bail, ensure};
use kode_bridge::http_client::{RequestBuilder, send_request};
use std::io;
#[cfg(any(unix, test))]
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWrite};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ServiceAvailability {
    NotInstalled,
    Stopped,
    Pending,
    Ready,
}

/// The caller bounds the complete check, including the service manager lookup.
pub async fn probe_availability() -> Result<ServiceAvailability> {
    probe_at(std::path::Path::new(IPC_PATH)).await
}

pub(crate) async fn probe_at(path: &std::path::Path) -> Result<ServiceAvailability> {
    #[cfg(unix)]
    let connection = tokio::net::UnixStream::connect(path).await;
    #[cfg(windows)]
    let connection = {
        // A healthy pipe can have all instances in use. Retry only ERROR_PIPE_BUSY
        // inside the existing deadline. ERROR_FILE_NOT_FOUND goes straight to SCM.
        let options = tokio::net::windows::named_pipe::ClientOptions::new();
        let mut stream = options.open(path);
        for ms in [15, 30, 60, 120, 240] {
            if !matches!(&stream, Err(error) if error.raw_os_error() == Some(231)) {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(ms)).await;
            stream = options.open(path);
        }
        stream
    };

    check_connection(connection, service_without_endpoint).await
}

async fn check_connection<S, F, Fut>(connection: io::Result<S>, on_absent: F) -> Result<ServiceAvailability>
where
    S: AsyncRead + AsyncWrite + Unpin + Send,
    F: FnOnce() -> Fut + Send,
    Fut: Future<Output = Result<ServiceAvailability>> + Send,
{
    let stream = match connection {
        Ok(stream) => stream,
        Err(error) if matches!(error.kind(), io::ErrorKind::NotFound | io::ErrorKind::ConnectionRefused) => {
            return on_absent().await;
        }
        Err(error) => return Err(error).context("Unable to open service IPC"),
    };

    // Reuse the HTTP codec on this very connection, without a second open or
    // the connection pool's nested retry loops. Never include the body in errors.
    let request = RequestBuilder::new(http::Method::GET, IpcCommand::Magic.as_ref().to_owned())
        .header(IPC_AUTH_HEADER_KEY, IPC_AUTH_EXPECT)
        .build()?;
    let response = send_request(stream, request)
        .await
        .context("Service IPC handshake failed")?;
    ensure!(
        response.status_code() == 200,
        "Service IPC handshake HTTP {}",
        response.status_code()
    );
    ensure!(
        response.body().as_ref() == b"Tunglies!",
        "Unexpected service IPC handshake response"
    );
    #[cfg(unix)]
    if let Ok(mut cache) = LAST_QUERY.try_lock() {
        *cache = None;
    }
    Ok(ServiceAvailability::Ready)
}

// Settings must be able to remove a registered service even when its pipe
// is unavailable. Query only this application's service, without elevation.
#[cfg(windows)]
fn open_windows_service() -> Result<Option<platform_lib::service::Service>> {
    use crate::windows_scm::{NAME, NOT_INSTALLED};
    use platform_lib::{
        service::ServiceAccess,
        service_manager::{ServiceManager, ServiceManagerAccess},
    };
    let manager = ServiceManager::local_computer(None::<&str>, ServiceManagerAccess::CONNECT)
        .context("Unable to connect to Windows SCM")?;
    match manager.open_service(NAME, ServiceAccess::QUERY_STATUS) {
        Ok(service) => Ok(Some(service)),
        Err(platform_lib::Error::Winapi(error)) if error.raw_os_error() == Some(NOT_INSTALLED) => Ok(None),
        Err(error) => Err(error).context("Unable to open Bluelayer service in Windows SCM"),
    }
}

#[cfg(windows)]
pub async fn windows_service_registered() -> Result<bool> {
    tokio::task::spawn_blocking(|| Ok(open_windows_service()?.is_some())).await?
}

#[cfg(windows)]
async fn service_without_endpoint() -> Result<ServiceAvailability> {
    tokio::task::spawn_blocking(|| {
        let Some(service) = open_windows_service()? else {
            return Ok(ServiceAvailability::NotInstalled);
        };
        let status = service
            .query_status()
            .context("Unable to query Windows service status")?;
        windows_state(status.current_state, status.exit_code)
    })
    .await?
}

#[cfg(windows)]
fn windows_state(
    state: platform_lib::service::ServiceState,
    exit: platform_lib::service::ServiceExitCode,
) -> Result<ServiceAvailability> {
    use platform_lib::service::{ServiceExitCode, ServiceState};
    match state {
        ServiceState::Running => bail!("Windows service running without an IPC listener"),
        // ERROR_SERVICE_NEVER_STARTED is a normal state after registration.
        ServiceState::Stopped if matches!(exit, ServiceExitCode::Win32(0 | 1077)) => Ok(ServiceAvailability::Stopped),
        ServiceState::Stopped => bail!("Windows service stopped with exit code {exit:?}"),
        ServiceState::Paused => Ok(ServiceAvailability::Stopped),
        _ => Ok(ServiceAvailability::Pending),
    }
}

// Only a registered daemon with no listener needs launchctl/systemctl. Share
// lookups across the tray and WebView, including unsuccessful status queries.
#[cfg(unix)]
type CachedQuery = (std::time::Instant, Result<ServiceAvailability, String>);
#[cfg(unix)]
static LAST_QUERY: tokio::sync::Mutex<Option<CachedQuery>> = tokio::sync::Mutex::const_new(None);

/// Registration survives a stopped daemon. Never use the cached runtime probe
/// to decide whether Settings can remove a service.
#[cfg(unix)]
pub fn unix_service_registered() -> Result<bool> {
    #[cfg(target_os = "macos")]
    let registration = "/Library/LaunchDaemons/uk.bluelayer.client.service.plist";
    #[cfg(not(target_os = "macos"))]
    let registration = "/etc/systemd/system/bluelayer-mihomo-service.service";
    std::path::Path::new(registration)
        .try_exists()
        .context("Unable to check service registration")
}

/// Unix callers can skip opening an endpoint already known to be absent.
#[cfg(unix)]
pub async fn service_without_endpoint() -> Result<ServiceAvailability> {
    if !unix_service_registered()? {
        return Ok(ServiceAvailability::NotInstalled);
    }

    let mut cache = LAST_QUERY.lock().await;
    if let Some((when, result)) = cache.as_ref()
        && when.elapsed() < Duration::from_secs(60)
    {
        return result.clone().map_err(anyhow::Error::msg);
    }
    let result = tokio::time::timeout(Duration::from_millis(500), query_manager())
        .await
        .context("Service manager query timed out")
        .and_then(|state| state);
    *cache = Some((
        std::time::Instant::now(),
        result.as_ref().copied().map_err(|error| format!("{error:#}")),
    ));
    result
}

#[cfg(unix)]
async fn query_manager() -> Result<ServiceAvailability> {
    #[cfg(target_os = "macos")]
    let (program, args) = ("/bin/launchctl", &["print", "system/uk.bluelayer.client.service"][..]);
    #[cfg(not(target_os = "macos"))]
    let (program, args) = (
        "/usr/bin/systemctl",
        &[
            "show",
            "bluelayer-mihomo-service.service",
            "--no-pager",
            "--property=ActiveState",
            "--value",
        ][..],
    );
    let output = tokio::process::Command::new(program)
        .args(args)
        .kill_on_drop(true)
        .output()
        .await
        .context("Unable to query service manager")?;
    // A registered but unloaded launchd job has no live service to print.
    #[cfg(target_os = "macos")]
    if output.status.code() == Some(113)
        || (!output.status.success() && String::from_utf8_lossy(&output.stderr).contains("Could not find service"))
    {
        return Ok(ServiceAvailability::Stopped);
    }
    ensure!(
        output.status.success(),
        "Service manager query failed ({})",
        output.status
    );
    let text = String::from_utf8_lossy(&output.stdout);
    #[cfg(target_os = "macos")]
    return launchd_state(&text);
    #[cfg(not(target_os = "macos"))]
    return systemd_state(text.trim());
}

#[cfg(any(all(unix, not(target_os = "macos")), test))]
fn systemd_state(state: &str) -> Result<ServiceAvailability> {
    match state {
        "inactive" => Ok(ServiceAvailability::Stopped),
        "activating" | "deactivating" => Ok(ServiceAvailability::Pending),
        "active" | "reloading" => bail!("systemd service running without an IPC listener"),
        "failed" => bail!("systemd service failed"),
        _ => bail!("Unrecognized systemd service state"),
    }
}

#[cfg(any(target_os = "macos", test))]
fn launchd_state(output: &str) -> Result<ServiceAvailability> {
    // launchctl print may contain credentials in job environment variables.
    let field = |name: &str| output.lines().find_map(|line| line.trim().strip_prefix(name));
    let state = field("state = ");
    if let Some(code) = field("last exit code = ").and_then(|value| value.parse::<i32>().ok())
        && code != 0
    {
        bail!("launchd service exited with code {code}");
    }
    match state {
        Some("not running" | "waiting" | "exited") => Ok(ServiceAvailability::Stopped),
        Some("starting" | "spawn scheduled" | "stopping") => Ok(ServiceAvailability::Pending),
        Some("running") => bail!("launchd service running without an IPC listener"),
        _ => bail!("Unrecognized launchd service state"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncBufReadExt as _, AsyncWriteExt as _, BufReader, DuplexStream, duplex};

    #[tokio::test]
    async fn clean_runner_probes_do_not_enter_the_retry_pool() -> Result<()> {
        if std::env::var_os("BLUELAYER_TEST_NO_SERVICE").is_none() {
            return Ok(());
        }
        struct WarnCounter(std::sync::atomic::AtomicUsize);
        impl log::Log for WarnCounter {
            fn enabled(&self, metadata: &log::Metadata<'_>) -> bool {
                metadata.level() <= log::Level::Warn
            }
            fn log(&self, record: &log::Record<'_>) {
                if self.enabled(record.metadata()) && record.args().to_string().contains("Connection attempt") {
                    self.0.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                }
            }
            fn flush(&self) {}
        }
        static LOG: WarnCounter = WarnCounter(std::sync::atomic::AtomicUsize::new(0));
        log::set_logger(&LOG).expect("install test logger");
        log::set_max_level(log::LevelFilter::Warn);
        for _ in 0..12 {
            let state = tokio::time::timeout(Duration::from_millis(750), probe_availability()).await??;
            assert_eq!(state, ServiceAvailability::NotInstalled);
        }
        assert_eq!(LOG.0.load(std::sync::atomic::Ordering::Relaxed), 0);
        Ok(())
    }

    #[tokio::test]
    async fn only_absent_or_refused_endpoints_consult_registration() -> Result<()> {
        use io::ErrorKind;
        for kind in [ErrorKind::NotFound, ErrorKind::ConnectionRefused] {
            for state in [
                ServiceAvailability::NotInstalled,
                ServiceAvailability::Stopped,
                ServiceAvailability::Pending,
            ] {
                let connection: io::Result<DuplexStream> = Err(kind.into());
                let observed = check_connection(connection, || async { Ok(state) }).await?;
                assert_eq!(observed, state);
                assert_ne!(observed, ServiceAvailability::Ready);
            }
        }
        for kind in [
            ErrorKind::PermissionDenied,
            ErrorKind::TimedOut,
            ErrorKind::ConnectionReset,
        ] {
            let connection: io::Result<DuplexStream> = Err(kind.into());
            let error = check_connection(connection, || async { Ok(ServiceAvailability::NotInstalled) })
                .await
                .unwrap_err();
            assert_eq!(error.downcast_ref::<io::Error>().map(io::Error::kind), Some(kind));
        }
        Ok(())
    }

    async fn handshake(status: &str, body: &str) -> Result<ServiceAvailability> {
        let (client, server) = duplex(2048);
        let mock = async {
            let mut reader = BufReader::new(server);
            let mut line = String::new();
            reader.read_line(&mut line).await?;
            assert_eq!(line, "GET /magic HTTP/1.1\r\n");
            let mut authenticated = false;
            loop {
                line.clear();
                ensure!(reader.read_line(&mut line).await? > 0, "Incomplete request");
                if line == "\r\n" {
                    break;
                }
                if let Some((key, value)) = line.split_once(':') {
                    authenticated |= key.eq_ignore_ascii_case(IPC_AUTH_HEADER_KEY) && value.trim() == IPC_AUTH_EXPECT;
                }
            }
            assert!(authenticated);
            let response = format!("HTTP/1.1 {status}\r\nContent-Length: {}\r\n\r\n{body}", body.len());
            reader.get_mut().write_all(response.as_bytes()).await?;
            Ok::<_, anyhow::Error>(())
        };
        let probe = check_connection(Ok(client), || async { bail!("Unexpected service registration lookup") });
        let (result, served) = tokio::join!(probe, mock);
        served?;
        result
    }

    #[tokio::test]
    async fn only_an_authenticated_magic_response_is_ready() -> Result<()> {
        assert_eq!(handshake("200 OK", "Tunglies!").await?, ServiceAvailability::Ready);
        for status in ["401 Unauthorized", "200 OK"] {
            let error = handshake(status, "private-response").await.unwrap_err();
            assert!(!format!("{error:#}").contains("private-response"));
        }
        Ok(())
    }

    #[tokio::test]
    async fn unresponsive_listener_is_not_an_absent_service() {
        let (client, _unresponsive_server) = duplex(2048);
        let probe = check_connection(Ok(client), || async { Ok(ServiceAvailability::NotInstalled) });
        assert!(tokio::time::timeout(Duration::from_millis(50), probe).await.is_err());
    }

    #[test]
    fn unix_service_managers_distinguish_stopped_from_broken() -> Result<()> {
        assert_eq!(systemd_state("inactive")?, ServiceAvailability::Stopped);
        assert_eq!(systemd_state("activating")?, ServiceAvailability::Pending);
        assert!(systemd_state("active").is_err());
        assert!(systemd_state("failed").is_err());
        assert_eq!(
            launchd_state("  state = not running\nlast exit code = 0")?,
            ServiceAvailability::Stopped
        );
        assert!(launchd_state("state = spawn scheduled\nlast exit code = 78").is_err());
        let error = launchd_state("state = running\nTOKEN = private-value").unwrap_err();
        assert!(!error.to_string().contains("private-value"));
        Ok(())
    }

    #[cfg(windows)]
    #[test]
    fn windows_service_without_a_pipe_must_not_be_marked_ready() -> Result<()> {
        use platform_lib::service::{ServiceExitCode, ServiceState};
        let ok = ServiceExitCode::NO_ERROR;
        assert_eq!(windows_state(ServiceState::Stopped, ok)?, ServiceAvailability::Stopped);
        assert_eq!(
            windows_state(ServiceState::StartPending, ok)?,
            ServiceAvailability::Pending
        );
        assert!(windows_state(ServiceState::Stopped, ServiceExitCode::Win32(1067)).is_err());
        assert!(windows_state(ServiceState::Running, ok).is_err());
        Ok(())
    }
}
