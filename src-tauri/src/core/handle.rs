use crate::{APP_HANDLE, singleton};
use smartstring::alias::String;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::AppHandle;
use tauri_plugin_mihomo::{Mihomo, MihomoExt as _};
use tokio::sync::{Notify, RwLockReadGuard};

use super::notification::{FrontendEvent, NotificationSystem};

#[derive(Debug)]
pub struct Handle {
    is_exiting: AtomicBool,
    exit_notify: Notify,
}

impl Default for Handle {
    fn default() -> Self {
        Self {
            is_exiting: AtomicBool::new(false),
            exit_notify: Notify::new(),
        }
    }
}

singleton!(Handle, HANDLE);

impl Handle {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn app_handle() -> &'static AppHandle {
        #[allow(clippy::expect_used)]
        APP_HANDLE.get().expect("App handle not initialized")
    }

    pub async fn mihomo() -> RwLockReadGuard<'static, Mihomo> {
        Self::app_handle().mihomo().read().await
    }

    pub fn refresh_clash() {
        Self::send_event(FrontendEvent::RefreshClash);
    }

    pub fn refresh_verge() {
        Self::send_event(FrontendEvent::RefreshVerge);
    }

    pub fn notify_profile_changed(profile_id: &String) {
        Self::send_event(FrontendEvent::ProfileChanged {
            current_profile_id: profile_id,
        });
    }

    pub fn notify_timer_updated(profile_index: &String) {
        Self::send_event(FrontendEvent::TimerUpdated { profile_index });
    }

    pub fn notify_profile_update_started(uid: &String) {
        Self::send_event(FrontendEvent::ProfileUpdateStarted { uid });
    }

    pub fn notify_profile_update_completed(uid: &String) {
        Self::send_event(FrontendEvent::ProfileUpdateCompleted { uid });
    }

    pub fn notice_message<S: AsRef<str>, M: Into<String>>(status: S, msg: M) {
        let status_str = status.as_ref();
        let msg_str = msg.into();

        Self::send_event(FrontendEvent::NoticeMessage {
            status: status_str,
            message: msg_str,
        });
    }

    pub fn set_is_exiting(&self) {
        self.is_exiting.store(true, Ordering::Release);
        self.exit_notify.notify_waiters();
    }

    pub fn is_exiting(&self) -> bool {
        self.is_exiting.load(Ordering::Acquire)
    }

    /// Only wrap waits that can be dropped safely. Process owners must still stop and reap their children.
    pub(crate) async fn until_exit<T>(
        &self,
        work: impl std::future::Future<Output = anyhow::Result<T>>,
    ) -> anyhow::Result<T> {
        let exiting = async {
            // Subscribe before checking the flag so a concurrent exit cannot be missed.
            let notified = self.exit_notify.notified();
            if !self.is_exiting() {
                notified.await;
            }
        };
        tokio::select! {
            biased;
            () = exiting => Err(anyhow::anyhow!("application is exiting")),
            result = work => result,
        }
    }

    fn send_event(event: FrontendEvent) {
        let handle = Self::global();
        if handle.is_exiting() {
            return;
        }

        NotificationSystem::send_event(event);
    }
}

#[cfg(target_os = "macos")]
impl Handle {
    pub fn set_activation_policy(&self, policy: tauri::ActivationPolicy) -> Result<(), String> {
        Self::app_handle()
            .set_activation_policy(policy)
            .map_err(|e| e.to_string().into())
    }

    pub fn set_activation_policy_regular(&self) {
        let _ = self.set_activation_policy(tauri::ActivationPolicy::Regular);
    }

    pub fn set_activation_policy_accessory(&self) {
        let _ = self.set_activation_policy(tauri::ActivationPolicy::Accessory);
    }
}

#[cfg(test)]
mod memory_exit_tests {
    use super::Handle;
    use std::future::pending;
    use tokio::{
        sync::Mutex,
        time::{Duration, timeout},
    };

    #[tokio::test]
    async fn exit_already_requested_skips_ready_work() {
        let handle = Handle::new();
        handle.set_is_exiting();
        let mut started = false;
        let result = handle
            .until_exit(async {
                started = true;
                Ok(())
            })
            .await;
        assert!(result.is_err());
        assert!(!started);
    }

    #[tokio::test]
    async fn exit_wakes_all_pending_waiters() -> anyhow::Result<()> {
        let handle = Handle::new();
        let first = handle.until_exit::<()>(pending());
        let second = handle.until_exit::<()>(pending());
        // Poll both waits before signalling exit.
        let (a, b, ()) = timeout(Duration::from_secs(1), async {
            tokio::join!(biased; first, second, async { handle.set_is_exiting() })
        })
        .await?;
        assert!(a.is_err() && b.is_err());
        Ok(())
    }

    #[tokio::test]
    async fn completed_work_returns_its_result() -> anyhow::Result<()> {
        let handle = Handle::new();
        assert_eq!(handle.until_exit(async { Ok(42) }).await?, 42);
        Ok(())
    }

    #[tokio::test]
    async fn exit_releases_lifecycle_lock_for_stop() -> anyhow::Result<()> {
        let handle = Handle::new();
        let lifecycle = Mutex::new(());
        let reload = async {
            let _guard = lifecycle.lock().await;
            handle.until_exit::<()>(pending()).await
        };
        let stop = async {
            assert!(lifecycle.try_lock().is_err());
            handle.set_is_exiting();
            let _guard = lifecycle.lock().await;
        };
        let (result, ()) = timeout(Duration::from_secs(1), async { tokio::join!(biased; reload, stop) }).await?;
        assert!(result.is_err());
        Ok(())
    }
}
