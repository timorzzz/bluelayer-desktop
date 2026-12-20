use super::{create_ipc_router, create_ipc_server};
use crate::{IPC_AUTH_EXPECT, IpcCommand, VERSION, core::structure::Response};
use anyhow::{Result, bail};
use kode_bridge::IpcHttpClient;
use std::{path::PathBuf, time::Duration};
use tokio::{task::JoinHandle, time::Instant};

struct ListenerTask(JoinHandle<kode_bridge::Result<()>>);

impl Drop for ListenerTask {
    fn drop(&mut self) {
        self.0.abort();
    }
}

#[cfg(unix)]
struct SocketCleanup(PathBuf);

#[cfg(unix)]
impl Drop for SocketCleanup {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

#[tokio::test]
async fn configured_listener_serves_authenticated_version() -> Result<()> {
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)?
        .as_nanos();
    let name = format!("bl-listener-{}-{nonce}", std::process::id());
    #[cfg(unix)]
    let path = PathBuf::from("/tmp").join(format!("{name}.sock"));
    #[cfg(windows)]
    let path = PathBuf::from(format!(r"\\.\pipe\{name}"));
    #[cfg(unix)]
    let _cleanup = SocketCleanup(path.clone());

    // Exercise the production builder and kode-bridge listener, not a raw Tokio socket.
    // The unique endpoint never touches the installed service or its shared IPC directory.
    let mut server = create_ipc_server(&path)?.router(create_ipc_router()?);
    let mut listener = ListenerTask(tokio::spawn(async move { server.serve().await }));
    let client = IpcHttpClient::new(&path)?;
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        if listener.0.is_finished() {
            let result = (&mut listener.0).await?;
            bail!("Configured IPC listener exited before serving a request: {result:?}");
        }
        let request = async {
            client
                .get(IpcCommand::GetVersion.as_ref())
                .header("X-IPC-Magic", IPC_AUTH_EXPECT)
                .send()
                .await?
                .json::<Response<String>>()
        };
        let result = tokio::time::timeout(Duration::from_millis(250), request).await;
        if let Ok(Ok(response)) = &result {
            assert_eq!(response.code, 0);
            assert_eq!(response.data.as_deref(), Some(VERSION));
            #[cfg(feature = "client")]
            {
                let state = tokio::time::timeout(Duration::from_millis(750), crate::client::probe_at(&path)).await??;
                assert_eq!(state, crate::ServiceAvailability::Ready);
            }
            return Ok(());
        }
        if Instant::now() >= deadline {
            bail!("Configured IPC listener did not serve the version request: {result:?}");
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

// This runs without an installed daemon and never binds a production socket.
#[tokio::test]
async fn memory_ipc_rejects_invalid_requests_without_echoing_payloads() -> Result<()> {
    use http::{Method, StatusCode};
    use kode_bridge::ipc_http_server::{ClientInfo, RequestContext};

    let router = create_ipc_router()?;
    for (method, command, body, status) in [
        (
            Method::POST,
            IpcCommand::StartClash,
            r#"{"core_config":"test-secret"}"#,
            StatusCode::BAD_REQUEST,
        ),
        (
            Method::PUT,
            IpcCommand::SyncRuntime,
            r#""mode: rule\n#test-secret""#,
            StatusCode::OK,
        ),
    ] {
        let (handler, params) = router
            .find_handler_and_params(&method, command.as_ref())
            .ok_or_else(|| anyhow::anyhow!("Missing runtime handler"))?;
        let now = std::time::Instant::now();
        let mut request = RequestContext {
            method,
            uri: command.as_ref().parse()?,
            path_params: params,
            headers: http::HeaderMap::new(),
            body: body.as_bytes().to_vec().into(),
            client_info: ClientInfo {
                connection_id: 1,
                connected_at: now,
            },
            timestamp: now,
        };
        assert!(handler(request.clone()).await.is_err());
        request.headers.insert("x-ipc-magic", IPC_AUTH_EXPECT.parse()?);
        let response = handler(request).await?;
        assert_eq!(response.status, status);
        assert!(!std::str::from_utf8(&response.body)?.contains("test-secret"));
        if status == StatusCode::OK {
            let result: Response<()> = serde_json::from_slice(&response.body)?;
            assert_ne!(result.code, 0, "cannot save a snapshot for a stopped core");
        }
    }
    Ok(())
}

#[cfg(unix)]
#[tokio::test]
async fn memory_ipc_leaves_other_instances_and_unrelated_files_intact() -> std::io::Result<()> {
    use super::cleanup_stale_ipc_socket;
    use std::io::ErrorKind;
    let path = std::env::temp_dir().join(format!("bluelayer-test-{}-active.sock", std::process::id()));
    let live = tokio::net::UnixListener::bind(&path)?;
    let result = cleanup_stale_ipc_socket(&path).await;
    assert!(matches!(result, Err(e) if e.kind()==ErrorKind::AddrInUse));
    assert!(path.exists());
    drop(live);
    cleanup_stale_ipc_socket(&path).await?;
    assert!(!path.exists());
    let mut file = std::fs::File::create_new(&path)?;
    std::io::Write::write_all(&mut file, b"fixture")?;
    assert!(cleanup_stale_ipc_socket(&path).await.is_err());
    assert_eq!(std::fs::read(&path)?, b"fixture");
    std::fs::remove_file(path)
}
