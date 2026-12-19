use super::CmdResult;
use crate::config::decrypt_data;
#[cfg(not(windows))]
use crate::config::encrypt_data;
use crate::core::autostart;
use crate::{cmd::StringifyErr as _, feat, utils::dirs};
use smartstring::alias::String;
use std::collections::HashMap;
use std::string::String as StdString;
use std::time::{Duration, Instant};
use sysproxy::Sysproxy;
use tauri::{AppHandle, Manager as _};

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BluelayerHttpRequest {
    url: StdString,
    method: Option<StdString>,
    headers: Option<HashMap<StdString, StdString>>,
    body: Option<StdString>,
    timeout: Option<u64>,
    proxy_strategy: Option<StdString>,
    // Only native subscription loading may opt into this path.
    #[serde(skip)]
    managed: bool,
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BluelayerHttpResponse {
    status: u16,
    headers: Vec<(StdString, StdString)>,
    text: StdString,
}

// Use the same network policy as login without returning the subscription to the webview.
pub(super) async fn fetch_managed_yaml(url: StdString) -> CmdResult<StdString> {
    let parsed = reqwest::Url::parse(&url).map_err(|_| String::from("invalid subscription URL"))?;
    if parsed.scheme() != "https"
        || parsed.host_str().is_none()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
    {
        return Err("invalid subscription URL".into());
    }
    let response = bluelayer_http_text(BluelayerHttpRequest {
        url,
        method: None,
        headers: Some(HashMap::from([
            ("Cache-Control".into(), "no-cache".into()),
            ("Pragma".into(), "no-cache".into()),
        ])),
        body: None,
        timeout: Some(30_000),
        proxy_strategy: None,
        managed: true,
    })
    .await?;
    if !(200..300).contains(&response.status) {
        return Err(format!("HTTP {}", response.status).into());
    }
    Ok(response.text)
}

#[tauri::command]
pub async fn bluelayer_http_text(request: BluelayerHttpRequest) -> CmdResult<BluelayerHttpResponse> {
    let timeout_ms = request.timeout.unwrap_or(12_000).clamp(1_000, 120_000);
    let timeout = Duration::from_millis(timeout_ms);
    let url = reqwest::Url::parse(&request.url).stringify_err()?;

    if !matches!(url.scheme(), "http" | "https") {
        return Err("unsupported url scheme".into());
    }

    let method = request
        .method
        .as_deref()
        .unwrap_or("GET")
        .parse::<reqwest::Method>()
        .stringify_err()?;

    let strategy = request
        .proxy_strategy
        .as_deref()
        .unwrap_or("directThenSystem")
        .to_ascii_lowercase();

    match strategy.as_str() {
        "direct" => send_bluelayer_http_request(&request, &method, &url, timeout, None).await,
        "system" => {
            let proxy_url = read_system_proxy_url();
            send_bluelayer_http_request(&request, &method, &url, timeout, proxy_url.as_deref()).await
        }
        _ => match send_bluelayer_http_request(&request, &method, &url, timeout, None).await {
            Ok(response) => Ok(response),
            Err(direct_err) => {
                let Some(proxy_url) = read_system_proxy_url() else {
                    return Err(direct_err);
                };
                match send_bluelayer_http_request(&request, &method, &url, timeout, Some(proxy_url.as_str())).await {
                    Ok(response) => Ok(response),
                    Err(system_err) => Err(format!("{direct_err}; system proxy retry failed: {system_err}").into()),
                }
            }
        },
    }
}

fn read_system_proxy_url() -> Option<StdString> {
    let proxy = Sysproxy::get_system_proxy().ok()?;
    if !proxy.enable {
        return None;
    }
    Some(format!("http://{}:{}", proxy.host, proxy.port))
}

async fn send_bluelayer_http_request(
    request: &BluelayerHttpRequest,
    method: &reqwest::Method,
    url: &reqwest::Url,
    timeout: Duration,
    proxy_url: Option<&str>,
) -> CmdResult<BluelayerHttpResponse> {
    let started = Instant::now();
    let mut client_builder = reqwest::Client::builder()
        .use_rustls_tls()
        .https_only(request.managed)
        .no_proxy()
        .connect_timeout(timeout)
        .timeout(timeout)
        .redirect(reqwest::redirect::Policy::limited(10))
        .user_agent(format!("Bluelayer/{}", env!("CARGO_PKG_VERSION")));

    if let Some(proxy_url) = proxy_url {
        client_builder = client_builder.proxy(reqwest::Proxy::all(proxy_url).stringify_err()?);
    }

    let client = client_builder.build().stringify_err()?;

    let mut builder = client.request(method.clone(), url.clone());

    if let Some(headers) = request.headers.as_ref() {
        for (key, value) in headers {
            builder = builder.header(key.as_str(), value.as_str());
        }
    }

    if let Some(body) = request.body.as_ref() {
        builder = builder.body(body.to_string());
    }

    let mut response = builder
        .send()
        .await
        .inspect_err(|error| {
            super::log_bluelayer_http_failure(url, proxy_url.is_some(), started.elapsed(), None, Some(error));
        })
        .map_err(|error| {
            String::from(format!(
                "bluelayer_http:{}",
                super::bluelayer_http_failure_reason(&error)
            ))
        })?;
    let status = response.status().as_u16();
    if !(200..300).contains(&status) {
        super::log_bluelayer_http_failure(url, proxy_url.is_some(), started.elapsed(), Some(status), None);
    }
    if request.managed {
        use crate::config::memory::MAX_BYTES;
        let mut body = Vec::new();
        if (200..300).contains(&status) {
            if response.content_length().is_some_and(|n| n > MAX_BYTES as u64) {
                return Err("订阅内容过大".into());
            }
            while let Some(chunk) = response.chunk().await.map_err(|_| "订阅读取失败")? {
                if chunk.len() > MAX_BYTES.saturating_sub(body.len()) {
                    return Err("订阅内容过大".into());
                }
                body.extend_from_slice(&chunk);
            }
        }
        let text = StdString::from_utf8(body).map_err(|_| "订阅编码无效")?;
        return Ok(BluelayerHttpResponse {
            status,
            headers: Vec::new(),
            text,
        });
    }
    let headers = response
        .headers()
        .iter()
        .filter_map(|(key, value)| {
            value
                .to_str()
                .ok()
                .map(|value| (key.as_str().to_string(), value.to_string()))
        })
        .collect();
    let text = response
        .text()
        .await
        .inspect_err(|error| {
            super::log_bluelayer_http_failure(url, proxy_url.is_some(), started.elapsed(), Some(status), Some(error));
        })
        .map_err(|error| {
            String::from(format!(
                "bluelayer_http:{}",
                super::bluelayer_http_failure_reason(&error)
            ))
        })?;

    Ok(BluelayerHttpResponse { status, headers, text })
}

#[tauri::command]
pub async fn open_app_dir() -> CmdResult<()> {
    let app_dir = dirs::app_home_dir().stringify_err()?;
    open::that(app_dir).stringify_err()
}

#[tauri::command]
pub async fn open_core_dir() -> CmdResult<()> {
    let core_dir = tauri::utils::platform::current_exe().stringify_err()?;
    let core_dir = core_dir.parent().ok_or("failed to get core dir")?;
    open::that(core_dir).stringify_err()
}

#[tauri::command]
pub async fn open_logs_dir() -> CmdResult<()> {
    let log_dir = dirs::app_logs_dir().stringify_err()?;
    open::that(log_dir).stringify_err()
}

#[tauri::command]
pub fn open_web_url(url: String) -> CmdResult<()> {
    open::that(url.as_str()).stringify_err()
}

#[tauri::command]
pub fn encrypt_local_data(data: String) -> CmdResult<String> {
    #[cfg(windows)]
    return Ok(super::windows_credentials::seal(data.as_str()).stringify_err()?.into());
    #[cfg(not(windows))]
    Ok(encrypt_data(data.as_str()).stringify_err()?.into())
}

#[tauri::command]
pub fn decrypt_local_data(payload: String) -> CmdResult<String> {
    #[cfg(windows)]
    if let Some(data) = payload.strip_prefix("dpapi:") {
        return Ok(super::windows_credentials::unseal(data).stringify_err()?.into());
    }
    Ok(decrypt_data(payload.as_str()).stringify_err()?.into())
}

#[tauri::command]
pub async fn open_app_log() -> CmdResult<()> {
    let log_path = dirs::app_latest_log().stringify_err()?;
    #[cfg(target_os = "windows")]
    let log_path = crate::utils::help::snapshot_path(&log_path).stringify_err()?;
    open::that(log_path).stringify_err()
}

#[tauri::command]
pub async fn open_core_log() -> CmdResult<()> {
    let log_path = dirs::clash_latest_log().stringify_err()?;
    #[cfg(target_os = "windows")]
    let log_path = crate::utils::help::snapshot_path(&log_path).stringify_err()?;
    open::that(log_path).stringify_err()
}

#[tauri::command]
pub fn open_devtools(app_handle: AppHandle) {
    if let Some(window) = app_handle.get_webview_window("main") {
        if !window.is_devtools_open() {
            window.open_devtools();
        } else {
            window.close_devtools();
        }
    }
}

#[tauri::command]
pub async fn exit_app() {
    feat::quit().await;
}

#[tauri::command]
pub async fn restart_app() -> CmdResult<()> {
    feat::restart_app().await;
    Ok(())
}

#[tauri::command]
pub fn get_portable_flag() -> bool {
    *dirs::PORTABLE_FLAG.get().unwrap_or(&false)
}

#[tauri::command]
pub fn get_app_dir() -> CmdResult<String> {
    let app_home_dir = dirs::app_home_dir().stringify_err()?.to_string_lossy().into();
    Ok(app_home_dir)
}

#[tauri::command]
pub fn get_auto_launch_status() -> CmdResult<bool> {
    autostart::get_launch_status().stringify_err()
}

#[tauri::command]
pub async fn download_icon_cache(url: String, name: String) -> CmdResult<String> {
    feat::download_icon_cache(url, name).await
}

#[tauri::command]
pub async fn copy_icon_file(path: String, icon_info: feat::IconInfo) -> CmdResult<String> {
    feat::copy_icon_file(path, icon_info).await
}
