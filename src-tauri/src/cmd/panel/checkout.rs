//! A checkout outlives the main WebView in lightweight mode. Keep only a
//! login digest and short-lived window state here. External pages get no
//! Tauri permissions. Only the local main window can consume a receipt.
use super::CmdResult;
use serde::{Deserialize, Serialize};
use std::{
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{Manager as _, Url, WebviewWindow};

const TTL: Duration = Duration::from_secs(30 * 60);
static WINDOWS: Mutex<Vec<Checkout>> = Mutex::new(Vec::new());

#[derive(Deserialize, Serialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Recharge,
    Purchase,
}

#[derive(Deserialize, Clone)]
pub struct Request {
    owner: String,
    kind: Kind,
    before: Baseline,
}

#[derive(Clone, Deserialize, Serialize)]
struct Baseline {
    cents: Option<i64>,
    tier: Option<i32>,
    expiry: Option<String>,
    total: Option<f64>,
}

#[derive(Clone, Serialize)]
pub struct Checkout {
    label: String,
    kind: Kind,
    receipt: Option<String>,
    before: Baseline,
    #[serde(skip)]
    owner: String,
    #[serde(skip)]
    received: Option<Instant>,
    #[serde(skip)]
    closed: bool,
}

fn windows() -> std::sync::MutexGuard<'static, Vec<Checkout>> {
    let mut list = WINDOWS.lock().unwrap_or_else(|error| error.into_inner());
    list.retain_mut(|entry| {
        if entry.received.is_some_and(|time| time.elapsed() >= TTL) {
            entry.received = None;
            entry.receipt = None;
        }
        !entry.closed || entry.receipt.is_some()
    });
    list
}

impl Checkout {
    pub(super) fn new(request: Request, label: &str) -> Option<Self> {
        if request.owner.len() != 64 || !request.owner.bytes().all(|b| b.is_ascii_hexdigit()) {
            return None;
        }
        Some(Self {
            label: label.to_owned(),
            kind: request.kind,
            receipt: None,
            before: request.before,
            owner: request.owner,
            received: None,
            closed: false,
        })
    }

    pub(super) fn register(self) {
        let mut list = windows();
        list.retain(|old| old.label != self.label);
        list.push(self);
    }

    // Wry exposes title changes on all three platforms. Send a short-lived,
    // per-window marker without navigating, exposing application APIs, or
    // forwarding request bodies, URLs, credentials or account details.
    pub(super) fn script(&self, url: &Url, marker: &str) -> String {
        format!(
            r#";(() => {{
  let original, last;
  ({observer})({kind}, {origin}, {path}, function(signal) {{
    if (document.title !== last) original = document.title;
    const hint = {marker} + signal;
    last = hint;
    document.title = hint;
    setTimeout(() => {{ if (document.title === hint) document.title = original; }}, 100);
  }});
}})();"#,
            observer = include_str!("../checkout-observer.js"),
            kind = serde_json::json!(self.kind),
            origin = serde_json::json!(url.origin().ascii_serialization()),
            path = serde_json::json!(url.path()),
            marker = serde_json::json!(marker),
        )
    }

    fn observe(&mut self, hint: &str) {
        let previous = self.receipt.as_deref();
        if matches!(previous, Some("cash" | "purchase"))
            || previous.is_some_and(|r| r.starts_with("paid:"))
        {
            return;
        }
        match (self.kind, hint) {
            (Kind::Purchase, "purchase") | (Kind::Recharge, "cash") => {}
            (Kind::Recharge, value) => {
                let Some((event, pid)) = value.split_once(':') else {
                    return;
                };
                if pid.len() != 8 || !pid.bytes().all(|b| b.is_ascii_hexdigit()) {
                    return;
                }
                if event != "order"
                    && !(event == "paid"
                        && previous.and_then(|r| r.strip_prefix("order:")) == Some(pid))
                {
                    return;
                }
            }
            _ => return,
        }
        if previous != Some(hint) {
            self.receipt = Some(hint.to_owned());
            self.received = Some(Instant::now());
        }
    }
}

pub(super) fn observe(label: &str, hint: &str) {
    if let Some(entry) = windows().iter_mut().find(|entry| entry.label == label) {
        entry.observe(hint);
    }
}

pub(super) fn closed(label: &str, failed: bool) {
    // After a redirect the user can finish paying outside the original window.
    windows().retain_mut(|entry| {
        if entry.label != label {
            return true;
        }
        entry.closed = true;
        !failed && entry.receipt.is_some()
    });
}

fn require_main(window: &WebviewWindow) -> CmdResult {
    if window.label() != "main" {
        return Err("checkout_forbidden".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn bluelayer_checkouts(window: WebviewWindow, owner: String) -> CmdResult<Vec<Checkout>> {
    require_main(&window)?;
    Ok(windows()
        .iter()
        .filter(|entry| entry.owner == owner)
        .cloned()
        .collect())
}

fn claim(list: &mut Vec<Checkout>, owner: &str, label: &str, receipt: Option<&str>) -> bool {
    if receipt.is_none() {
        return false;
    }
    let Some(i) = list
        .iter()
        .position(|e| e.owner == owner && e.label == label && e.receipt.as_deref() == receipt)
    else {
        return false;
    };
    list.swap_remove(i);
    true
}

#[tauri::command]
pub async fn finish_bluelayer_checkout(
    window: WebviewWindow,
    owner: String,
    label: String,
    receipt: Option<String>,
) -> CmdResult<bool> {
    require_main(&window)?;
    if !claim(&mut windows(), &owner, &label, receipt.as_deref()) {
        return Ok(false);
    }
    // Never hold the registry lock across a platform window operation.
    if let Some(panel) = window.app_handle().get_webview_window(&label) {
        // A user may also have closed the panel while the status was in flight.
        let _ = panel.destroy();
    }
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
    Ok(true)
}

#[tauri::command]
pub async fn cancel_bluelayer_checkouts(window: WebviewWindow, owner: String) -> CmdResult {
    require_main(&window)?;
    let labels = {
        let mut list = windows();
        let labels: Vec<_> = list
            .iter()
            .filter(|e| e.owner == owner)
            .map(|e| e.label.clone())
            .collect();
        list.retain(|e| e.owner != owner);
        labels
    };
    for label in labels {
        if let Some(panel) = window.app_handle().get_webview_window(&label) {
            let _ = panel.destroy();
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(kind: Kind) -> Checkout {
        Checkout::new(
            Request {
                owner: "a".repeat(64),
                kind,
                before: Baseline {
                    cents: Some(0),
                    tier: Some(0),
                    expiry: None,
                    total: None,
                },
            },
            "test",
        )
        .unwrap()
    }

    #[test]
    fn accepts_only_scoped_receipts_and_matching_order_ids() {
        let mut active = entry(Kind::Recharge);
        for event in [
            "purchase",
            "paid:0123abcd",
            "order:123",
            "order:0123456z",
            "order:01234567&x",
        ] {
            active.observe(event);
            assert!(active.receipt.is_none());
        }
        active.observe("order:12345678");
        active.observe("paid:0123abcd");
        assert_eq!(active.receipt.as_deref(), Some("order:12345678"));
        active.observe("paid:12345678");
        active.observe("order:11111111");
        assert_eq!(active.receipt.as_deref(), Some("paid:12345678"));
        let mut shop = entry(Kind::Purchase);
        shop.observe("cash");
        assert!(shop.receipt.is_none());
        shop.observe("purchase");
        assert_eq!(shop.receipt.as_deref(), Some("purchase"));
    }

    #[test]
    fn only_the_original_session_and_current_order_can_close_a_window_once() {
        let owner = "a".repeat(64);
        let mut list = vec![entry(Kind::Recharge)];
        list[0].observe("order:12345678");
        assert!(!claim(
            &mut list,
            &owner,
            "unrelated",
            Some("order:12345678")
        ));
        assert!(!claim(&mut list, "other", "test", Some("order:12345678")));
        assert!(!claim(&mut list, &owner, "test", None));
        assert!(claim(&mut list, &owner, "test", Some("order:12345678")));
        assert!(!claim(&mut list, &owner, "test", Some("order:12345678")));
    }
}
