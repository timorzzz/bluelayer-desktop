//! Strict URL tests over the existing private Mihomo controller.
use super::{SnapshotError, exchange, ipc_request};
use http_body_util::Full;
use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use serde_json::Value;
use std::{
    collections::HashMap,
    sync::{Arc, LazyLock, Weak},
    time::Duration,
};
use tokio::sync::{Mutex, Semaphore};

#[derive(Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DelayTarget {
    Cloudflare,
    Google,
}

impl DelayTarget {
    fn url(self) -> &'static str {
        // Mihomo keys extra by the raw URL. Fixed fragments isolate our expected
        // status from other health checks without growing that map per request.
        match self {
            Self::Cloudflare => "https://cp.cloudflare.com/generate_204#bluelayer-204-v1",
            Self::Google => "https://www.google.com/generate_204#bluelayer-204-v1",
        }
    }
}

fn encode(value: &str) -> String {
    utf8_percent_encode(value, NON_ALPHANUMERIC).to_string()
}

fn proxy_path(name: &str, provider: Option<&str>) -> Result<String, SnapshotError> {
    for part in std::iter::once(name).chain(provider) {
        if part.trim().is_empty() || matches!(part, "." | "..") || part.len() > 2048 || part.contains('\0') {
            return Err(SnapshotError::InvalidShape);
        }
    }
    match provider {
        // The provider router reserves this segment for a whole-provider test.
        Some(_) if name == "healthcheck" => Err(SnapshotError::InvalidShape),
        Some(p) => Ok(format!("/providers/proxies/{}/{}", encode(p), encode(name))),
        None => Ok(format!("/proxies/{}", encode(name))),
    }
}

async fn get(socket: &str, path: &str) -> Result<Value, SnapshotError> {
    let request = ipc_request(path)
        .body(Full::default())
        .map_err(|_| SnapshotError::Http)?;
    #[cfg(windows)]
    let stream = {
        // Retry ERROR_PIPE_BUSY only before sending anything to the controller.
        let mut retries = [5, 10, 20, 40, 80, 160].into_iter();
        loop {
            match tokio::net::windows::named_pipe::ClientOptions::new().open(socket) {
                Ok(stream) => break stream,
                Err(e) if e.raw_os_error() == Some(231) => {
                    let wait = retries.next().ok_or(SnapshotError::Connection)?;
                    tokio::time::sleep(Duration::from_millis(wait)).await;
                }
                Err(e) => return Err(SnapshotError::from_io(e)),
            }
        }
    };
    #[cfg(unix)]
    let stream = super::connect(socket).await?;
    let bytes = exchange(stream, request).await?;
    serde_json::from_slice(&bytes).map_err(|_| SnapshotError::InvalidJson)
}

fn last_record<'a>(proxy: &'a Value, url: &str) -> Option<&'a Value> {
    proxy.get("extra")?.get(url)?.get("history")?.as_array()?.last()
}

fn verify(before: &Value, response: &Value, after: &Value, url: &str) -> Result<u32, SnapshotError> {
    // /delay can report HTTP 200 and a positive value even when the upstream
    // status is wrong. Only extra[url] reflects the result of expected=204.
    let delay = response["delay"]
        .as_u64()
        .filter(|n| (1..=32767).contains(n))
        .ok_or(SnapshotError::InvalidShape)?;
    let record = last_record(after, url).ok_or(SnapshotError::InvalidShape)?;
    let stamp = record["time"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or(SnapshotError::InvalidShape)?;
    if last_record(before, url).and_then(|old| old["time"].as_str()) == Some(stamp) {
        return Err(SnapshotError::InvalidShape);
    }
    if after["extra"][url]["alive"] != true || record["delay"].as_u64() != Some(delay) {
        return Err(SnapshotError::Http);
    }
    u32::try_from(delay).map_err(|_| SnapshotError::InvalidShape)
}

async fn measure(socket: &str, path: &str, url: &str, timeout_ms: u32) -> Result<u32, SnapshotError> {
    // Mihomo parses timeout as a signed 16-bit number of milliseconds.
    if !(1..=32767).contains(&timeout_ms) {
        return Err(SnapshotError::InvalidShape);
    }
    let action = if path.starts_with("/providers/") {
        "healthcheck"
    } else {
        "delay"
    };
    let request = format!("{path}/{action}?timeout={timeout_ms}&expected=204&url={}", encode(url));
    let budget = Duration::from_millis(u64::from(timeout_ms) + 1500);
    tokio::time::timeout(budget, async {
        let before = get(socket, path).await?;
        let response = get(socket, &request).await?;
        let after = get(socket, path).await?;
        verify(&before, &response, &after, url)
    })
    .await
    .map_err(|_| SnapshotError::Timeout)?
}

// A webview can disappear while a request is still running. Keep the cap global
// and serialize re-tests of the same route through the final history read.
type RouteLocks = HashMap<String, Weak<Mutex<()>>>;
static ACTIVE: LazyLock<Mutex<RouteLocks>> = LazyLock::new(Mutex::default);
static SLOTS: Semaphore = Semaphore::const_new(10);

pub async fn probe(
    socket: &str,
    name: &str,
    provider: Option<&str>,
    target: DelayTarget,
    timeout_ms: u32,
) -> Result<u32, SnapshotError> {
    let path = proxy_path(name, provider)?;
    let route = {
        let mut locks = ACTIVE.lock().await;
        locks.retain(|_, lock| lock.strong_count() > 0);
        if let Some(lock) = locks.get(name).and_then(Weak::upgrade) {
            lock
        } else {
            let lock = Arc::new(Mutex::new(()));
            locks.insert(name.to_owned(), Arc::downgrade(&lock));
            lock
        }
    };
    let _guard = route.lock().await;
    let _permit = SLOTS.acquire().await.map_err(|_| SnapshotError::Connection)?;
    measure(socket, &path, target.url(), timeout_ms).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_fresh_204_records_can_confirm_a_sample() {
        let url = DelayTarget::Google.url();
        let reply = json!({"delay": 52});
        let empty = json!({});
        let mut after = json!({"alive": true, "history":[{"delay":52}],
            "extra":{(url): {"alive":true, "history":[{"time":"now", "delay":52}]}}});
        assert_eq!(verify(&empty, &reply, &after, url), Ok(52));
        assert!(verify(&after, &reply, &after, url).is_err());
        assert!(verify(&empty, &reply, &after, DelayTarget::Cloudflare.url()).is_err());
        for bad in [json!(0), json!(-1), json!(53), json!(52.5), json!("52"), Value::Null] {
            assert!(verify(&empty, &json!({"delay":bad}), &after, url).is_err());
        }
        after["extra"][url]["alive"] = json!(false);
        assert!(verify(&empty, &reply, &after, url).is_err());
        after["extra"][url]["alive"] = json!(true);
        after["extra"][url]["history"][0]["delay"] = json!(0);
        assert!(verify(&empty, &reply, &after, url).is_err());
    }

    #[test]
    fn paths_and_targets_are_bounded() {
        assert_eq!(
            proxy_path("港/a?b%", Some("p #")).as_deref(),
            Ok("/providers/proxies/p%20%23/%E6%B8%AF%2Fa%3Fb%25")
        );
        assert!(proxy_path("..", None).is_err());
        assert!(proxy_path("a", Some("")).is_err());
        assert!(proxy_path("healthcheck", Some("p")).is_err());
        assert!(serde_json::from_value::<DelayTarget>(json!("https://other.example")).is_err());
        for target in [DelayTarget::Google, DelayTarget::Cloudflare] {
            assert!(target.url().starts_with("https://"));
            assert!(encode(target.url()).contains("%23"));
        }
    }

    #[tokio::test]
    #[ignore = "requires scripts/tests/strict-delay-smoke.mjs"]
    async fn strict_delay_loopback() -> Result<(), Box<dyn std::error::Error>> {
        let socket = std::env::var("BLUELAYER_DELAY_SOCKET")?;
        let base = std::env::var("BLUELAYER_DELAY_URL")?;
        assert!(base.starts_with("https://127.0.0.1:"));
        for path in [
            proxy_path("fixture", None)?,
            proxy_path("direct fixture", Some("test provider"))?,
        ] {
            for code in ["204", "200", "302", "500", "slow", "204"] {
                let url = format!("{base}/{code}#bluelayer-204-v1");
                let result = measure(&socket, &path, &url, if code == "slow" { 250 } else { 3000 }).await;
                assert_eq!(result.is_ok(), code == "204", "status {code}, result {result:?}");
            }
        }
        Ok(())
    }
}
