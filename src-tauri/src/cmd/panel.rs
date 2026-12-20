use super::{CmdResult, StringifyErr as _};
use nanoid::nanoid;
use serde_json::json;
use std::time::Duration;
use tauri::{AppHandle, Url, WebviewUrl, WebviewWindowBuilder, webview::PageLoadEvent};
use tokio::sync::mpsc;

pub mod checkout;

pub(crate) const PANEL_WINDOW_PREFIX: &str = "bluelayer-panel-";
const LOAD_TIMEOUT: Duration = Duration::from_secs(18);

fn cookie_script(target: &Url, cookie: Option<&str>, issuer: Option<&str>) -> Option<String> {
    let issuer = Url::parse(issuer?).ok()?;
    if target.scheme() != "https" || issuer.origin() != target.origin() {
        return None;
    }

    let pairs: Vec<_> = cookie?
        .split(';')
        .map(str::trim)
        .filter(|pair| pair.contains('='))
        .collect();
    if pairs.is_empty() {
        return None;
    }

    // The document may have changed since the native Finished event. Check again
    // in the top frame, and return to the requested page after a login redirect.
    Some(format!(
        r#"(() => {{
  if (window !== window.top || location.origin !== {origin}) return;
  const target = {target};
  for (const pair of {pairs}) {{
    document.cookie = pair + "; Path=/; SameSite=Lax; Secure";
  }}
  if (location.href === target) location.reload();
  else location.replace(target);
}})();"#,
        origin = json!(target.origin().ascii_serialization()),
        target = json!(target.as_str()),
        pairs = json!(pairs),
    ))
}

async fn wait_for_page(
    target: &Url,
    support: bool,
    mut script: Option<String>,
    mut events: mpsc::UnboundedReceiver<(PageLoadEvent, Url)>,
    inject: impl Fn(String) -> CmdResult,
) -> CmdResult {
    let authenticated = script.is_some();
    let mut waiting_for_reload = false;
    while let Some((event, url)) = events.recv().await {
        if !matches!(url.scheme(), "http" | "https") {
            continue;
        }
        if event == PageLoadEvent::Started {
            waiting_for_reload = false;
            continue;
        }
        if waiting_for_reload {
            continue;
        }
        // A support link may use a panel URL that redirects to a public chat.
        // Never run the session script on that destination.
        if authenticated && url.origin() != target.origin() {
            return if support {
                Ok(())
            } else {
                Err("panel_origin_changed".into())
            };
        }
        if let Some(script) = script.take() {
            inject(script)?;
            // A duplicate Finished from the first document is not the reload.
            waiting_for_reload = true;
            continue;
        }
        if authenticated && matches!(url.path().trim_end_matches('/'), "/auth/login" | "/login") {
            return Err("panel_auth_required".into());
        }
        return Ok(());
    }
    Err("panel_closed".into())
}

#[tauri::command]
pub async fn open_bluelayer_panel_window(
    app_handle: AppHandle,
    url: String,
    title: Option<String>,
    cookie: Option<String>,
    cookie_origin: Option<String>,
    mode: Option<String>,
    checkout: Option<checkout::Request>,
) -> CmdResult<Option<String>> {
    let target = Url::parse(&url).stringify_err()?;
    if !matches!(target.scheme(), "http" | "https") {
        return Err("unsupported_panel_url".into());
    }
    let script = cookie_script(&target, cookie.as_deref(), cookie_origin.as_deref());
    let support = mode.as_deref() == Some("support");
    let label = format!("{PANEL_WINDOW_PREFIX}{}", nanoid!(8));
    let watched = checkout
        .filter(|_| mode.as_deref() == Some("account") && script.is_some())
        .and_then(|request| checkout::Checkout::new(request, &label));
    // This command is asynchronous. Tauri dispatches creation to the event
    // loop. Load the external page directly, without booting a second app.
    let builder = WebviewWindowBuilder::new(
        &app_handle,
        label.clone(),
        WebviewUrl::External(target.clone()),
    )
    .devtools(false)
    .title(title.unwrap_or_else(|| "Bluelayer".into()))
    .inner_size(1180.0, 820.0)
    .min_inner_size(960.0, 680.0)
    .disable_drag_drop_handler()
    .center();

    let builder = if let Some(pending) = &watched {
        let marker = format!("bl-checkout-{}-", nanoid!(21));
        builder
            .initialization_script(pending.script(&target, &marker))
            .on_document_title_changed(move |panel, title| {
                if let Some(hint) = title.strip_prefix(&marker) {
                    checkout::observe(panel.label(), hint);
                }
            })
    } else {
        builder
    };

    let (events, receiver) = mpsc::unbounded_channel();
    let window = builder
        .visible(false)
        .focused(false)
        .on_page_load(move |_, payload| {
            if !events.is_closed() {
                let _ = events.send((payload.event(), payload.url().clone()));
            }
        })
        .build()
        .stringify_err()?;

    let tracked = watched.is_some();
    if tracked {
        let label = label.clone();
        window.on_window_event(move |event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                checkout::closed(&label, false);
            }
        });
    }
    let load = wait_for_page(&target, support, script, receiver, |js| {
        window.eval(js).stringify_err()
    });
    let result = match tokio::time::timeout(LOAD_TIMEOUT, load).await {
        Ok(Ok(())) => {
            if let Some(pending) = watched {
                pending.register();
            }
            window
                .show()
                .and_then(|_| window.set_focus())
                .stringify_err()
        }
        Ok(Err(error)) => Err(error),
        Err(_) => Err("panel_timeout".into()),
    };
    if result.is_err() {
        if tracked {
            checkout::closed(&label, true);
        }
        let _ = window.destroy();
    }
    result.map(|_| tracked.then_some(label))
}

#[cfg(test)]
mod tests {
    use super::*;
    use PageLoadEvent::{Finished, Started};
    use std::cell::Cell;

    fn panel() -> Url {
        Url::parse("https://panel.example.test/user/code").unwrap()
    }

    #[test]
    fn only_the_issuing_https_origin_can_receive_the_session() {
        let target = panel();
        let fixture = Some("test=1");
        assert!(cookie_script(&target, fixture, Some(target.as_str())).is_some());
        assert!(cookie_script(&target, fixture, None).is_none());
        assert!(cookie_script(&target, fixture, Some("https://support.example.test")).is_none());
        assert!(cookie_script(&target, fixture, Some("https://panel.example.test:8443")).is_none());
        let http = Url::parse("http://panel.example.test").unwrap();
        assert!(cookie_script(&http, fixture, Some(http.as_str())).is_none());
    }

    #[tokio::test]
    async fn public_forms_wait_for_the_first_real_page_without_injecting_or_reloading() {
        for path in ["/auth/register", "/password/reset"] {
            let target = panel().join(path).unwrap();
            let (send, receive) = mpsc::unbounded_channel();
            send.send((Finished, Url::parse("about:blank").unwrap()))
                .unwrap();
            send.send((Started, target.clone())).unwrap();
            let load = wait_for_page(&target, false, None, receive, |_| {
                panic!("public form injection")
            });
            tokio::pin!(load);
            assert!(
                tokio::time::timeout(Duration::from_millis(10), &mut load)
                    .await
                    .is_err()
            );
            send.send((Finished, target.clone())).unwrap();
            drop(send);
            load.await.unwrap();
        }
    }

    #[tokio::test]
    async fn hidden_login_redirect_needs_a_new_navigation_after_injection() {
        let target = panel();
        let login = target.join("/auth/login").unwrap();
        let (send, receive) = mpsc::unbounded_channel();
        send.send((Finished, login.clone())).unwrap();
        send.send((Finished, login)).unwrap();
        let count = Cell::new(0);
        let load = wait_for_page(&target, false, Some("test".into()), receive, |_| {
            count.set(count.get() + 1);
            Ok(())
        });
        tokio::pin!(load);
        assert!(
            tokio::time::timeout(Duration::from_millis(10), &mut load)
                .await
                .is_err()
        );
        assert_eq!(count.get(), 1);
        send.send((Started, target.clone())).unwrap();
        send.send((Finished, target.clone())).unwrap();
        load.await.unwrap();
        assert_eq!(count.get(), 1);
    }

    #[tokio::test]
    async fn a_second_login_redirect_is_not_an_authenticated_page() {
        for path in ["/auth/login/?next=account", "/login"] {
            let target = panel();
            let login = target.join(path).unwrap();
            let (send, receive) = mpsc::unbounded_channel();
            send.send((Finished, login.clone())).unwrap();
            send.send((Started, target.clone())).unwrap();
            send.send((Finished, login)).unwrap();
            drop(send);
            let result =
                wait_for_page(&target, false, Some("test".into()), receive, |_| Ok(())).await;
            assert_eq!(result.unwrap_err().as_str(), "panel_auth_required");
        }
    }

    #[tokio::test]
    async fn external_support_redirects_only_without_injection() {
        let other = Url::parse("https://help.example.test/chat").unwrap();
        for (support, with_session) in [(true, false), (true, true), (false, true)] {
            let (send, receive) = mpsc::unbounded_channel();
            send.send((Finished, Url::parse("about:blank").unwrap()))
                .unwrap();
            send.send((Finished, other.clone())).unwrap();
            drop(send);
            let result = wait_for_page(
                &panel(),
                support,
                with_session.then(|| "test".into()),
                receive,
                |_| panic!("no injection on external pages"),
            )
            .await;
            assert_eq!(result.is_ok(), support);
        }
    }

    #[tokio::test]
    async fn evaluation_failure_or_closed_window_never_counts_as_ready() {
        for fail in [true, false] {
            let (send, receive) = mpsc::unbounded_channel();
            send.send((Finished, panel())).unwrap();
            drop(send);
            let result = wait_for_page(&panel(), false, Some("test".into()), receive, |_| {
                if fail { Err("failed".into()) } else { Ok(()) }
            })
            .await;
            assert_eq!(
                result.unwrap_err().as_str(),
                if fail { "failed" } else { "panel_closed" }
            );
        }
    }
}
