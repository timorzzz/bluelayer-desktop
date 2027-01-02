//! The renderer supplies a subscription address and receives a status, never the body.
use super::{CmdResult, app::fetch_managed_yaml};
use crate::{
    config::{
        Config, IProfiles,
        memory::{self, APPLY_LOCK, UID},
        memory_providers,
        runtime::IRuntime,
    },
    core::{CoreManager, handle::Handle, tray::Tray},
    module::lightweight_session,
};
use anyhow::{Result, ensure};
use parking_lot::Mutex;
use serde_yaml_ng::Mapping;
use std::{
    sync::atomic::{AtomicU64, Ordering},
    time::Duration,
};
use tauri::Emitter as _;
use tokio::task::AbortHandle;

// Network waits are outside APPLY_LOCK. Invalidate old downloads on logout, including
// incomplete native work left by a closed/recreated webview.
static GENERATION: AtomicU64 = AtomicU64::new(0);
static REFRESH: Mutex<Option<AbortHandle>> = Mutex::new(None);

fn cancel_refresh() {
    if let Some(old) = REFRESH.lock().take() {
        old.abort();
    }
}

async fn notify() {
    Handle::refresh_clash();
    Handle::notify_profile_changed(&UID.into());
    let _ = Tray::global().update_tooltip().await;
    let _ = Tray::global().update_menu().await;
}

async fn prepare(mut source: Mapping) -> Result<Mapping> {
    tokio::time::timeout(Duration::from_secs(45), memory_providers::prepare(&mut source)).await??;
    Ok(source)
}

// Call only while holding APPLY_LOCK. Neither a bad subscription nor a rejected
// reload may replace the last good profile, or its selected node.
async fn apply(config: Mapping) -> Result<()> {
    ensure!(!Handle::global().is_exiting(), "application exiting");
    let profiles = Config::profiles().await;
    profiles.edit_draft(|p| p.set_memory(config));
    let result = async {
        Config::generate().await?;
        let snapshot = Config::runtime().await.latest_arc();
        ensure!(
            snapshot.config.as_ref().is_some_and(memory::has_routes),
            "missing routes"
        );
        let (accepted, _) = CoreManager::global().apply_generate_config().await?;
        ensure!(accepted, "configuration rejected");
        Ok(())
    }
    .await;
    if result.is_err() {
        profiles.discard();
        Config::runtime().await.discard();
    } else {
        profiles.apply();
    }
    result
}

fn schedule(mut plan: memory_providers::RefreshPlan) {
    let task = tokio::spawn(async move {
        while let Some(when) = plan.deadline() {
            tokio::time::sleep_until(when).await;
            let current = Config::profiles().await.data_arc();
            let Some(active) = current.memory.as_ref().filter(|_| current.memory_active()) else {
                return;
            };
            let Ok(next) = plan.refresh(active.mapping()).await else {
                continue;
            };
            let _guard = APPLY_LOCK.lock().await;
            if !Config::profiles().await.data_arc().memory_active() || Handle::global().is_exiting() {
                return;
            }
            if apply(next).await.is_ok() {
                // The subscription URL and route names can stay the same across provider changes.
                let _ = Handle::app_handle().emit("bluelayer://managed-routes-updated", ());
                Handle::refresh_clash();
            }
        }
    });
    *REFRESH.lock() = Some(task.abort_handle());
}

#[tauri::command]
pub async fn load_managed_subscription(url: String, session_key: Option<String>) -> CmdResult<&'static str> {
    let generation = GENERATION.fetch_add(1, Ordering::AcqRel).wrapping_add(1);
    let text = fetch_managed_yaml(url).await?;
    let source = memory::parse(&text).map_err(|_| "订阅内容不完整")?;
    drop(text);
    if memory::notice_only(&source) {
        return Ok("notice");
    }
    let schedule_info = memory_providers::RefreshPlan::new(&source).map_err(|_| "无法安全加载订阅中的线路或规则")?;
    let config = prepare(source).await.map_err(|_| "无法安全加载订阅中的线路或规则")?;

    // On auto-login the window can finish loading before the core has been started.
    // Do not initiate a concurrent second start while service detection is in progress.
    tokio::time::timeout(Duration::from_secs(30), async {
        while !crate::utils::resolve::is_resolve_done() {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .map_err(|_| "内核启动超时")?;
    {
        let _guard = APPLY_LOCK.lock().await;
        if GENERATION.load(Ordering::Acquire) != generation {
            return Err("订阅请求已取消".into());
        }
        apply(config).await.map_err(|_| "订阅配置未能激活")?;
        lightweight_session::session().bind(session_key);
        cancel_refresh();
        if let Some(plan) = schedule_info {
            schedule(plan);
        }
    }
    notify().await;
    Ok("ready")
}

#[tauri::command]
pub async fn has_managed_subscription() -> bool {
    Config::profiles().await.data_arc().memory_active()
}

#[tauri::command]
pub async fn take_lightweight_resume() -> Option<String> {
    if !lightweight_session::session().pending() {
        return None;
    }
    let profiles = Config::profiles().await;
    let binding = lightweight_session::session().take()?;
    profiles.data_arc().memory_active().then_some(binding)
}

#[tauri::command]
pub async fn clear_managed_subscription() -> CmdResult {
    GENERATION.fetch_add(1, Ordering::AcqRel);
    let result = {
        let _guard = APPLY_LOCK.lock().await;
        lightweight_session::session().bind(None);
        cancel_refresh();
        let profiles = Config::profiles().await;
        if profiles.latest_arc().memory.is_none() && profiles.data_arc().memory.is_none() {
            return Ok(());
        }
        profiles.edit_draft(|p| *p = IProfiles::disk_snapshot(p));
        profiles.apply();
        let runtime = Config::runtime().await;
        runtime.edit_draft(|r| *r = IRuntime::new());
        runtime.apply();
        // A restart drops active sessions, the core's startup bytes and the service's
        // watchdog copy. Do not revive a previous subscription on a failed reset.
        let core = CoreManager::global();
        async {
            core.stop_core().await?;
            if !Handle::global().is_exiting() {
                Config::generate().await?;
                core.start_core().await?;
                runtime.apply();
            }
            Ok::<_, anyhow::Error>(())
        }
        .await
    };
    notify().await;
    result.map_err(|_| "清除线路后内核未能正常重启".into())
}
