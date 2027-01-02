use super::CmdResult;
use crate::{
    core::{CoreManager, manager::RunningMode},
    utils::dirs,
};
use bluelayer_core_snapshot::{CoreSnapshotKind, SnapshotError, read_snapshot_at};
use clash_verge_logging::{Type, logging};
use serde_json::Value;
use std::time::{Duration, Instant};

// Share the UI's two-second request budget across startup, backoff and IPC.
const UI_SNAPSHOT_TIMEOUT: Duration = Duration::from_secs(2);
const RETRY_DELAYS_MS: [u64; 4] = [50, 100, 200, 400];

async fn read_ui_snapshot<F>(
    manager: &CoreManager,
    mut read: impl FnMut() -> F + Send,
    timeout: Duration,
) -> Result<Value, SnapshotError>
where
    F: Future<Output = Result<Value, SnapshotError>> + Send,
{
    tokio::time::timeout(timeout, async {
        let mut delays = RETRY_DELAYS_MS.into_iter();
        loop {
            // Sidecar startup itself reads /configs before publishing its mode.
            // Only UI reads wait here, without taking the lifecycle lock.
            while *manager.get_running_mode() == RunningMode::NotRunning {
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
            // Service startup can be acknowledged before the controller binds.
            // A timed-out read has already used the entire request budget.
            let result = read().await;
            if let Err(SnapshotError::Connection) = result
                && let Some(delay) = delays.next()
            {
                tokio::time::sleep(Duration::from_millis(delay)).await;
            } else {
                return result;
            }
        }
    })
    .await
    .map_err(|_| SnapshotError::Timeout)?
}

#[tauri::command]
pub async fn read_bluelayer_core_snapshot(kind: CoreSnapshotKind) -> CmdResult<Value> {
    let started = Instant::now();
    let socket = dirs::ipc_path().map_err(|_| SnapshotError::Connection.code())?;
    let socket = socket.to_string_lossy();
    let result = read_ui_snapshot(
        CoreManager::global(),
        || read_snapshot_at(&socket, kind),
        UI_SNAPSHOT_TIMEOUT,
    )
    .await;
    result.map_err(|error| {
        logging!(
            warn,
            Type::Core,
            "[BluelayerDiag] snapshot_failed operation={} reason={} elapsed_ms={}",
            kind.path(),
            error.code(),
            started.elapsed().as_millis()
        );
        error.code().into()
    })
}

#[tauri::command]
pub async fn test_bluelayer_route_delay(
    name: String,
    provider: Option<String>,
    target: bluelayer_core_snapshot::latency::DelayTarget,
    timeout_ms: u32,
) -> CmdResult<u32> {
    let socket = dirs::ipc_path().map_err(|_| SnapshotError::Connection.code())?;
    bluelayer_core_snapshot::latency::probe(
        &socket.to_string_lossy(),
        &name,
        provider.as_deref(),
        target,
        timeout_ms,
    )
    .await
    .map_err(|error| error.code().into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use bluelayer_core_snapshot::normalize_snapshot;
    use serde_json::json;
    use std::future::{pending, ready};

    #[tokio::test]
    async fn ui_snapshot_waits_for_sidecar_before_first_read() {
        let manager = CoreManager::default();
        let read = read_ui_snapshot(
            &manager,
            || {
                assert_eq!(*manager.get_running_mode(), RunningMode::Sidecar);
                ready(Ok(json!({"providers": {}})))
            },
            UI_SNAPSHOT_TIMEOUT,
        );
        let (result, ()) = tokio::join!(biased; read, async {
            manager.set_running_mode(RunningMode::Sidecar);
        });
        assert_eq!(result, Ok(json!({"providers": {}})));
    }

    #[tokio::test]
    async fn ui_snapshot_recovers_when_service_controller_is_late() {
        let manager = CoreManager::default();
        manager.set_running_mode(RunningMode::Service);
        let mut attempts = 0;
        let result = read_ui_snapshot(
            &manager,
            || {
                attempts += 1;
                ready(match attempts {
                    1 | 2 => Err(SnapshotError::Connection),
                    _ => Ok(json!({"providers": {"test": {"proxies": []}}})),
                })
            },
            UI_SNAPSHOT_TIMEOUT,
        )
        .await;
        assert_eq!(attempts, 3);
        assert_eq!(result, Ok(json!({"providers": {"test": {"proxies": []}}})));
    }

    #[tokio::test]
    async fn ui_snapshot_preserves_permanent_errors_without_retry() {
        let manager = CoreManager::default();
        manager.set_running_mode(RunningMode::Sidecar);
        for error in [
            SnapshotError::PermissionDenied,
            SnapshotError::Http,
            SnapshotError::InvalidJson,
            SnapshotError::InvalidShape,
        ] {
            let code = error.code();
            let mut replies = [Err(error)].into_iter();
            let result = read_ui_snapshot(
                &manager,
                || ready(replies.next().unwrap_or_else(|| Ok(json!({})))),
                UI_SNAPSHOT_TIMEOUT,
            )
            .await;
            assert_eq!(result.map_err(|error| error.code()), Err(code));
        }
    }

    #[tokio::test]
    async fn ui_snapshot_limits_retries_and_preserves_ipc_failure() {
        let manager = CoreManager::default();
        manager.set_running_mode(RunningMode::Service);
        let mut attempts = 0;
        let result = read_ui_snapshot(
            &manager,
            || {
                attempts += 1;
                ready(Err(SnapshotError::Connection))
            },
            UI_SNAPSHOT_TIMEOUT,
        )
        .await;
        assert_eq!(attempts, RETRY_DELAYS_MS.len() + 1);
        assert_eq!(result, Err(SnapshotError::Connection));
    }

    #[tokio::test]
    async fn ui_snapshot_bounds_stopped_core_and_stalled_reads() {
        let manager = CoreManager::default();
        let timeout = Duration::from_millis(25);
        let result = read_ui_snapshot(&manager, || ready(Ok(json!({}))), timeout).await;
        assert_eq!(result, Err(SnapshotError::Timeout));
        manager.set_running_mode(RunningMode::Service);
        let result = read_ui_snapshot(&manager, pending, timeout).await;
        assert_eq!(result, Err(SnapshotError::Timeout));
    }

    #[test]
    fn schema_changes_fail_legacy_model_individually_but_keep_snapshot_readable() -> Result<(), SnapshotError> {
        let legacy = json!({"proxies": {"node": {
            "name": "node", "type": "Socks5", "alive": true, "history": [], "extra": {},
            "udp": false, "uot": false, "xudp": false, "tfo": false, "mptcp": false,
            "smux": false, "interface": "", "dialer-proxy": "", "routing-mark": 0
        }}});
        assert!(serde_json::from_value::<tauri_plugin_mihomo::models::Proxies>(legacy.clone()).is_ok());
        let mut missing_metadata = legacy.clone();
        missing_metadata["proxies"]["node"]
            .as_object_mut()
            .ok_or(SnapshotError::InvalidShape)?
            .remove("extra");
        let mut new_type = legacy.clone();
        new_type["proxies"]["node"]["type"] = "FutureProtocol".into();
        let mut wider_mark = legacy;
        wider_mark["proxies"]["node"]["routing-mark"] = 1024.into();
        for input in [missing_metadata, new_type, wider_mark] {
            assert!(serde_json::from_value::<tauri_plugin_mihomo::models::Proxies>(input.clone()).is_err());
            let snapshot = normalize_snapshot(input, CoreSnapshotKind::Proxies)?;
            assert_eq!(snapshot["proxies"]["node"]["name"], "node");
        }
        Ok(())
    }
}
