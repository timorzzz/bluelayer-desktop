use super::state::IpcState;
use crate::core::auth::ipc_request_context_to_auth_context;
use crate::core::logger::set_or_update_writer;
use crate::core::manager::{CORE_MANAGER, LOGGER_MANAGER};
use crate::core::structure::Response;
use crate::{ClashConfig, IpcCommand, VERSION, WriterConfig};
use http::StatusCode;
use kode_bridge::{IpcHttpServer, Result, Router, ipc_http_server::HttpResponse};
use tokio::sync::oneshot;
use tokio::task::JoinHandle;
use tracing::{info, trace};

pub async fn run_ipc_server() -> Result<JoinHandle<Result<()>>> {
    #[cfg(unix)]
    let lease = {
        let lease = lock_ipc_dir()?;
        cleanup_stale_ipc_socket(std::path::Path::new(crate::IPC_PATH)).await?;
        lease
    };
    init_ipc_state().await?;

    let (shutdown_tx, mut shutdown_rx) = oneshot::channel::<()>();
    let (done_tx, done_rx) = oneshot::channel::<()>();

    {
        let guard = IpcState::global().lock().await;
        guard.set_sender(shutdown_tx).await;
        guard.set_done(done_rx).await;
        drop(guard);
    }

    let server_arc = IpcState::global().lock().await.get_server();
    let mut guard = server_arc.lock().await;

    if let Some(mut server) = guard.take() {
        let handle = tokio::spawn(async move {
            #[cfg(unix)]
            let _lease = lease;
            #[cfg(unix)]
            let res = tokio::select! {
                res = unsafe{ platform_lib::umask(0o007); server.serve() } => res,
                _ = &mut shutdown_rx => Ok(()),
            };
            #[cfg(not(unix))]
            let res = tokio::select! {
                res = server.serve() => res,
                _ = &mut shutdown_rx => Ok(()),
            };

            let _ = done_tx.send(());
            res
        });
        #[cfg(unix)]
        let mut handle = handle;
        #[cfg(unix)]
        {
            use crate::IPC_PATH;
            use std::fs::Permissions;
            use std::os::unix::fs::PermissionsExt;
            use std::time::Duration;
            use tokio::fs;

            // Binding is asynchronous; a fixed sleep can terminate a healthy slow startup.
            if let Err(error) = super::readiness::wait_for_listener(
                || async {
                    use std::os::unix::fs::{FileTypeExt, MetadataExt};
                    let m = fs::symlink_metadata(IPC_PATH).await?;
                    if !m.file_type().is_socket() || m.uid() != nix::unistd::Uid::effective().as_raw() {
                        return Err(std::io::Error::new(
                            std::io::ErrorKind::PermissionDenied,
                            "Unexpected service socket",
                        ));
                    }
                    fs::set_permissions(IPC_PATH, Permissions::from_mode(0o660)).await
                },
                &mut handle,
                Duration::from_secs(5),
            )
            .await
            {
                handle.abort();
                return Err(error);
            }
        }
        Ok(handle)
    } else {
        Err(kode_bridge::KodeBridgeError::configuration(
            "IPC server not initialized".to_string(),
        ))
    }
}

pub async fn stop_ipc_server() -> Result<()> {
    CORE_MANAGER.lock().await.stop_core().await.ok();

    if let Some(sender) = IpcState::global().lock().await.take_sender().await {
        let _ = sender.send(());
    }

    if let Some(done) = IpcState::global().lock().await.take_done().await {
        let _ = done.await;
    }

    {
        let server_arc = IpcState::global().lock().await.get_server();
        let mut guard = server_arc.lock().await;
        if let Some(server) = guard.as_mut() {
            server.shutdown();
        }
        *guard = None;
    }

    // Any leftover socket is checked under the next instance's exclusive
    // directory lock. Never remove another listener when releasing our lock.
    #[cfg(windows)]
    tokio::time::sleep(std::time::Duration::from_millis(70)).await;

    Ok(())
}

/// Only the daemon may modify the directory. The group assigned by launchd or
/// systemd can traverse it and use the socket, without a world-writable endpoint.
#[cfg(unix)]
fn lock_ipc_dir() -> std::io::Result<std::fs::File> {
    use std::{
        fs::{self, DirBuilder, OpenOptions},
        io::{Error, ErrorKind},
        os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt},
        path::Path,
    };
    let dir = Path::new(crate::IPC_PATH)
        .parent()
        .ok_or_else(|| Error::other("IPC directory required"))?;
    if let Err(e) = DirBuilder::new().mode(0o750).create(dir)
        && e.kind() != ErrorKind::AlreadyExists
    {
        return Err(e);
    }
    let lease = OpenOptions::new()
        .read(true)
        .custom_flags(platform_lib::O_DIRECTORY | platform_lib::O_NOFOLLOW)
        .open(dir)?;
    lease
        .try_lock()
        .map_err(|_| Error::new(ErrorKind::AddrInUse, "Service directory is already in use"))?;
    let meta = lease.metadata()?;
    if meta.uid() != nix::unistd::Uid::effective().as_raw() {
        return Err(Error::new(
            ErrorKind::PermissionDenied,
            "Unexpected service directory owner",
        ));
    }
    let gid = nix::unistd::Gid::effective().as_raw();
    if meta.gid() != gid {
        std::os::unix::fs::fchown(&lease, None, Some(gid))?;
    }
    lease.set_permissions(fs::Permissions::from_mode(0o2750))?;
    Ok(lease)
}

#[cfg(unix)]
async fn cleanup_stale_ipc_socket(path: &std::path::Path) -> std::io::Result<()> {
    use std::{
        io::{Error, ErrorKind},
        os::unix::fs::{FileTypeExt, MetadataExt},
    };
    let first = match tokio::fs::symlink_metadata(path).await {
        Ok(m) => m,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e),
    };
    if !first.file_type().is_socket() || first.uid() != nix::unistd::Uid::effective().as_raw() {
        return Err(Error::new(ErrorKind::PermissionDenied, "Unexpected service endpoint"));
    }
    crate::ensure_ipc_idle(path).await?;
    let last = tokio::fs::symlink_metadata(path).await?;
    if first.dev() != last.dev() || first.ino() != last.ino() || !last.file_type().is_socket() {
        return Err(Error::new(ErrorKind::AddrInUse, "Service endpoint changed"));
    }
    tokio::fs::remove_file(path).await
}

async fn init_ipc_state() -> Result<()> {
    let server = create_ipc_server(crate::IPC_PATH)?;
    let router = create_ipc_router()?;
    let server = server.router(router);
    IpcState::global().lock().await.set_server(server).await;
    Ok(())
}

fn create_ipc_server(path: impl AsRef<std::path::Path>) -> Result<IpcHttpServer> {
    let server = IpcHttpServer::new(path)?;

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        use platform_lib::{S_IRGRP, S_IRUSR, S_IWGRP, S_IWUSR, mode_t};

        let mode: mode_t = platform_lib::mode_t::from(S_IRUSR | S_IWUSR | S_IRGRP | S_IWGRP);
        let server = server.with_listener_mode(mode);
        Ok(server)
    }

    #[cfg(target_os = "macos")]
    {
        // Listener mode uses pre-bind fchmod, unsupported on macOS. Keep the existing
        // umask/directory restrictions and post-bind socket permission handling instead.
        Ok(server)
    }

    #[cfg(windows)]
    {
        let server = server.with_listener_security_descriptor("D:(D;;GA;;;NU)(A;;GA;;;SY)(A;;GA;;;BA)(A;;GRGW;;;IU)");
        Ok(server)
    }
}

fn create_ipc_router() -> Result<Router> {
    let router = Router::new()
        .get(IpcCommand::Magic.as_ref(), |ctx| async move {
            trace!("Received Magic command");
            ipc_request_context_to_auth_context(&ctx)?;
            Ok(HttpResponse::builder().text("Tunglies!").build())
        })
        .get(IpcCommand::GetVersion.as_ref(), |ctx| async move {
            ipc_request_context_to_auth_context(&ctx)?;
            let json_value = Response {
                code: 0,
                message: "Success".to_string(),
                data: Some(VERSION.to_string()),
            };
            Ok(HttpResponse::builder()
                .status(StatusCode::OK)
                .json(&json_value)?
                .build())
        })
        .post(IpcCommand::StartClash.as_ref(), |ctx| async move {
            trace!("Received StartClash command");
            ipc_request_context_to_auth_context(&ctx)?;
            match ctx.json::<ClashConfig>() {
                Ok(start_clash) => {
                    match CORE_MANAGER.lock().await.start_core(start_clash).await {
                        Ok(_) => info!("Core started successfully"),
                        Err(_) => {
                            let json_value: Response<()> = Response {
                                code: 1,
                                message: "Failed to start core".to_owned(),
                                data: None,
                            };
                            return Ok(HttpResponse::builder()
                                .status(StatusCode::SERVICE_UNAVAILABLE)
                                .json(&json_value)?
                                .build());
                        }
                    }
                    let json_value: Response<()> = Response {
                        code: 0,
                        message: "Core started successfully".to_string(),
                        data: None,
                    };
                    Ok(HttpResponse::builder()
                        .status(StatusCode::OK)
                        .json(&json_value)?
                        .build())
                }
                Err(_) => Ok(HttpResponse::builder()
                    .status(StatusCode::BAD_REQUEST)
                    .text("Invalid IPC request")
                    .build()),
            }
        })
        .put(IpcCommand::SyncRuntime.as_ref(), |ctx| async move {
            ipc_request_context_to_auth_context(&ctx)?;
            let accepted = match ctx.json::<String>() {
                Ok(yaml) => CORE_MANAGER.lock().await.sync_runtime(yaml).await.is_ok(),
                Err(_) => false,
            };
            let response: Response<()> = Response {
                code: if accepted { 0 } else { 1 },
                message: if accepted {
                    "Synchronized"
                } else {
                    "Runtime synchronization rejected"
                }
                .to_owned(),
                data: None,
            };
            Ok(HttpResponse::builder().status(StatusCode::OK).json(&response)?.build())
        })
        .get(IpcCommand::GetClashLogs.as_ref(), |ctx| async move {
            trace!("Received GetClashLogs command");
            ipc_request_context_to_auth_context(&ctx)?;
            let json_value = Response {
                code: 0,
                message: "Success".to_string(),
                data: Some(LOGGER_MANAGER.get_logs().await),
            };
            Ok(HttpResponse::builder()
                .status(StatusCode::OK)
                .json(&json_value)?
                .build())
        })
        .delete(IpcCommand::StopClash.as_ref(), |ctx| async move {
            trace!("Received StopClash command");
            ipc_request_context_to_auth_context(&ctx)?;
            match CORE_MANAGER.lock().await.stop_core().await {
                Ok(_) => info!("Core stopped successfully"),
                Err(e) => {
                    let json_value: Response<()> = Response {
                        code: 1,
                        message: format!("Failed to stop core: {}", e),
                        data: None,
                    };
                    return Ok(HttpResponse::builder()
                        .status(StatusCode::SERVICE_UNAVAILABLE)
                        .json(&json_value)?
                        .build());
                }
            }
            let json_value: Response<()> = Response {
                code: 0,
                message: "Core stopped successfully".to_string(),
                data: None,
            };
            Ok(HttpResponse::builder()
                .status(StatusCode::OK)
                .json(&json_value)?
                .build())
        })
        .put(IpcCommand::UpdateWriter.as_ref(), |ctx| async move {
            trace!("Received UpdateWriter command");
            ipc_request_context_to_auth_context(&ctx)?;
            match ctx.json::<WriterConfig>() {
                Ok(writer_config) => {
                    match set_or_update_writer(&writer_config).await {
                        Ok(_) => info!("Update writer successfully"),
                        Err(e) => {
                            let json_value: Response<()> = Response {
                                code: 1,
                                message: format!("Failed to update writer: {}", e),
                                data: None,
                            };
                            return Ok(HttpResponse::builder()
                                .status(StatusCode::SERVICE_UNAVAILABLE)
                                .json(&json_value)?
                                .build());
                        }
                    };
                    let json_value: Response<()> = Response {
                        code: 0,
                        message: "Update Writer successfully".to_string(),
                        data: None,
                    };
                    Ok(HttpResponse::builder()
                        .status(StatusCode::OK)
                        .json(&json_value)?
                        .build())
                }
                Err(_) => Ok(HttpResponse::builder()
                    .status(StatusCode::BAD_REQUEST)
                    .text("Invalid IPC request")
                    .build()),
            }
        });
    Ok(router)
}

#[cfg(test)]
#[path = "server_tests.rs"]
mod tests;
