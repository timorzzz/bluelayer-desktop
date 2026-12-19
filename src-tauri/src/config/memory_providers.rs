//! Materialize private HTTP providers before Mihomo sees the runtime document.
//! A Mihomo HTTP vehicle writes a cache even when no explicit path is supplied.
//! Inline providers still run Mihomo's normal filters, overrides and health checks.

use anyhow::{Result, anyhow, ensure};
use futures::{StreamExt, TryStreamExt, stream};
use reqwest::{
    Client, Url,
    dns::{Addrs, Name, Resolve, Resolving},
    header::{HeaderMap, HeaderName, HeaderValue},
    redirect::Policy,
};
use serde_yaml_ng::{Mapping, Value};
use std::{
    net::IpAddr,
    sync::atomic::{AtomicUsize, Ordering},
    time::Duration,
};
use tokio::time::Instant;

const PROXIES: &str = "proxy-providers";
const RULES: &str = "rule-providers";
const MAX_PROVIDERS: usize = 32;
const MAX_ITEMS: usize = 200_000;
const MAX_BYTES: usize = 8 * 1024 * 1024;
const TOTAL_BYTES: usize = 32 * 1024 * 1024;
const INVALID: &str = "invalid private provider configuration";
const BAD_DATA: &str = "invalid or unsupported private provider payload";
const TOO_LARGE: &str = "private provider size limit exceeded";

#[derive(Clone, Copy)]
enum Format {
    Proxies,
    RuleYaml,
    RuleText,
}

#[derive(Clone)]
struct Source {
    section: &'static str,
    name: String,
    url: Url,
    headers: HeaderMap,
    format: Format,
    limit: usize,
    interval: u64,
}

// Never send account headers to local services. Filter the addresses actually
// used by the connector, not a separate preflight DNS lookup.
struct PublicDns;

fn public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => {
            let [a, b, c, _] = v.octets();
            !v.is_private()
                && !v.is_loopback()
                && !v.is_link_local()
                && !v.is_documentation()
                && a != 0
                && a < 224
                && !matches!((a, b, c), (100, 64..=127, _) | (198, 18..=19, _) | (192, 0, 0))
        }
        IpAddr::V6(v) => {
            let [a, b, ..] = v.segments();
            (0x2000..=0x3fff).contains(&a) && a != 0x2002 && !matches!((a, b), (0x2001, 0..=0x1ff | 0xdb8))
        }
    }
}

impl Resolve for PublicDns {
    fn resolve(&self, name: Name) -> Resolving {
        Box::pin(async move {
            let addresses = tokio::net::lookup_host((name.as_str().to_owned(), 0)).await?;
            Ok(Box::new(addresses.filter(|addr| public(addr.ip()))) as Addrs)
        })
    }
}

fn https(raw: &str) -> Result<Url> {
    let url = Url::parse(raw).map_err(|_| anyhow!(INVALID))?;
    let host = url.host_str().ok_or_else(|| anyhow!(INVALID))?;
    ensure!(
        url.scheme() == "https"
            && url.username().is_empty()
            && url.password().is_none()
            && host.trim_end_matches('.') != "localhost"
            && !host.trim_end_matches('.').ends_with(".localhost"),
        INVALID
    );
    if let Ok(ip) = host.trim_matches(['[', ']']).parse::<IpAddr>() {
        ensure!(public(ip), INVALID);
    }
    Ok(url)
}

// Do not infer "public" from a file extension or a missing query alone.
// Keep ordinary public rule sets (including binary MRS) on the native loader.
fn public_rules(provider: &Mapping, url: &Url) -> bool {
    if url.query().is_some()
        || url.fragment().is_some()
        || url.port().is_some()
        || provider.contains_key("header")
        || provider.contains_key("payload")
    {
        return false;
    }
    let path = url.path().to_ascii_lowercase();
    if ![".mrs", ".yaml", ".yml", ".txt", ".list"].iter().any(|suffix| path.ends_with(suffix)) {
        return false;
    }
    let repo = match url.host_str() {
        Some("ruleset.skk.moe") => {
            return path.starts_with("/clash/") || path.starts_with("/mihomo/");
        }
        Some("raw.githubusercontent.com" | "github.com") => path.strip_prefix('/'),
        Some("cdn.jsdelivr.net" | "fastly.jsdelivr.net" | "testingcf.jsdelivr.net" | "gcore.jsdelivr.net") => {
            path.strip_prefix("/gh/")
        }
        _ => None,
    };
    let Some(repo) = repo else {
        return false;
    };
    [
        "metacubex/meta-rules-dat",
        "loyalsoldier/clash-rules",
        "blackmatrix7/ios_rule_script",
        "acl4ssr/acl4ssr",
        "dustinwin/ruleset_geodata",
        "sukkaw/surge",
        "666os/rules",
    ]
    .iter()
    .any(|prefix| repo.strip_prefix(prefix).is_some_and(|s| s.starts_with(['/', '@'])))
}

fn number(map: &Mapping, key: &str) -> Result<u64> {
    let Some(n) = map.get(key) else {
        return Ok(0);
    };
    n.as_u64().or_else(|| n.as_str()?.parse().ok()).ok_or_else(|| anyhow!(INVALID))
}

fn request_headers(provider: &Mapping) -> Result<HeaderMap> {
    let mut result = HeaderMap::new();
    let Some(fields) = provider.get("header") else {
        return Ok(result);
    };
    let fields = fields.as_mapping().ok_or_else(|| anyhow!(INVALID))?;
    for (name, raw) in fields {
        let name: HeaderName = name.as_str().ok_or_else(|| anyhow!(INVALID))?.parse().map_err(|_| anyhow!(INVALID))?;
        ensure!(
            !matches!(
                name.as_str(),
                "host"
                    | "content-length"
                    | "transfer-encoding"
                    | "connection"
                    | "upgrade"
                    | "proxy-authorization"
                    | "range"
                    | "if-none-match"
                    | "if-modified-since"
                    | "accept-encoding"
            ),
            INVALID
        );
        let values = raw.as_sequence().map(Vec::as_slice).unwrap_or(std::slice::from_ref(raw));
        for value in values {
            let mut header =
                HeaderValue::from_str(value.as_str().ok_or_else(|| anyhow!(INVALID))?).map_err(|_| anyhow!(INVALID))?;
            header.set_sensitive(true);
            result.try_append(name.clone(), header).map_err(|_| anyhow!(INVALID))?;
        }
    }
    Ok(result)
}

fn verify_items(format: Format, items: &[Value]) -> Result<()> {
    ensure!(!items.is_empty() && items.len() <= MAX_ITEMS, BAD_DATA);
    let text = |v: &Value| v.as_str().is_some_and(|s| !s.trim().is_empty());
    for item in items {
        match format {
            Format::Proxies => {
                let proxy = item.as_mapping().ok_or_else(|| anyhow!(BAD_DATA))?;
                ensure!(proxy.get("name").is_some_and(text) && proxy.get("type").is_some_and(text), BAD_DATA);
            }
            Format::RuleYaml | Format::RuleText => ensure!(text(item), BAD_DATA),
        }
    }
    Ok(())
}

fn payload(format: Format, bytes: &[u8]) -> Result<Value> {
    let data = std::str::from_utf8(bytes).map_err(|_| anyhow!(BAD_DATA))?.trim_start_matches('\u{feff}');
    ensure!(!data.trim_start().starts_with('<') && !data.contains('\0'), BAD_DATA);
    let items = match format {
        Format::RuleText => data
            .lines()
            .map(str::trim)
            .filter(|s| !s.is_empty() && !s.starts_with('#') && !s.starts_with("//"))
            .take(MAX_ITEMS + 1)
            .map(Value::from)
            .collect(),
        Format::Proxies | Format::RuleYaml => {
            let mut document: Value = serde_yaml_ng::from_str(data).map_err(|_| anyhow!(BAD_DATA))?;
            document.apply_merge().map_err(|_| anyhow!(BAD_DATA))?;
            let root = document.as_mapping_mut().ok_or_else(|| anyhow!(BAD_DATA))?;
            let list = match format {
                Format::Proxies => root.remove("proxies"),
                _ => root.remove("payload").or_else(|| root.remove("rules")),
            };
            let Some(Value::Sequence(items)) = list else {
                return Err(anyhow!(BAD_DATA));
            };
            items
        }
    };
    verify_items(format, &items)?;
    Ok(Value::Sequence(items))
}

// Validate every provider before any network I/O. Mihomo matches mapping keys
// case-insensitively, so never let a noncanonical alias escape classification.
fn sources(config: &Mapping) -> Result<Vec<Source>> {
    let mut result = Vec::new();
    ensure!(!config.contains_key("<<"), INVALID);
    for section in [PROXIES, RULES] {
        ensure!(
            !config.keys().filter_map(Value::as_str).any(|s| s != section && s.eq_ignore_ascii_case(section)),
            INVALID
        );
        let Some(entries) = config.get(section) else {
            continue;
        };
        if entries.is_null() {
            continue;
        }
        let entries = entries.as_mapping().ok_or_else(|| anyhow!(INVALID))?;
        for (key, entry) in entries {
            let provider = entry.as_mapping().ok_or_else(|| anyhow!(INVALID))?;
            let name = key.as_str().ok_or_else(|| anyhow!(INVALID))?;
            ensure!(!name.is_empty() && name != "<<", INVALID);
            ensure!(
                provider.keys().all(|key| key
                    .as_str()
                    .is_some_and(|s| { s != "<<" && s.is_ascii() && !s.bytes().any(|c| c.is_ascii_uppercase()) })),
                INVALID
            );
            let format = if section == PROXIES { Format::Proxies } else { Format::RuleYaml };
            if provider.get("type").and_then(Value::as_str) == Some("inline") {
                ensure!(
                    !["url", "path", "header", "path-in-bundle", "age-secret-key"]
                        .iter()
                        .any(|k| provider.contains_key(*k)),
                    INVALID
                );
                verify_items(
                    format,
                    provider.get("payload").and_then(Value::as_sequence).ok_or_else(|| anyhow!(INVALID))?,
                )?;
                continue;
            }
            ensure!(provider.get("type").and_then(Value::as_str) == Some("http"), INVALID);
            let url = https(provider.get("url").and_then(Value::as_str).ok_or_else(|| anyhow!(INVALID))?)?;
            if section == RULES && public_rules(provider, &url) {
                continue;
            }
            ensure!(result.len() < MAX_PROVIDERS, "too many private providers");
            ensure!(!provider.contains_key("age-secret-key") && !provider.contains_key("path-in-bundle"), INVALID);
            ensure!(provider.get("proxy").is_none_or(|v| matches!(v.as_str(), Some("" | "DIRECT"))), INVALID);
            let format = match provider.get("format").map(Value::as_str) {
                None | Some(Some("" | "yaml")) => format,
                Some(Some("text")) if section == RULES => Format::RuleText,
                _ => return Err(anyhow!(BAD_DATA)),
            };
            let limit = match number(provider, "size-limit")? {
                0 => MAX_BYTES,
                n => n.min(MAX_BYTES as u64) as usize,
            };
            let interval = number(provider, "interval")?;
            ensure!(interval <= u64::from(u32::MAX), INVALID);
            result.push(Source {
                section,
                name: name.to_owned(),
                url,
                headers: request_headers(provider)?,
                format,
                limit,
                interval,
            });
        }
    }
    Ok(result)
}

fn client(config: &Mapping) -> Result<Client> {
    let agent = config.get("global-ua").and_then(Value::as_str).unwrap_or("clash.meta/1.19.34");
    Client::builder()
        .tls_backend_rustls()
        .no_proxy()
        .https_only(true)
        .dns_resolver(PublicDns)
        .user_agent(agent)
        .referer(false)
        .redirect(Policy::custom(|attempt| {
            if attempt.previous().len() <= 5
                && attempt.previous().first().is_some_and(|origin| origin.origin() == attempt.url().origin())
            {
                attempt.follow()
            } else {
                attempt.stop()
            }
        }))
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|_| anyhow!("private provider client unavailable"))
}

fn append(body: &mut Vec<u8>, chunk: &[u8], limit: usize, remaining: &AtomicUsize) -> Result<()> {
    ensure!(chunk.len() <= limit.saturating_sub(body.len()), TOO_LARGE);
    remaining
        .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |n| n.checked_sub(chunk.len()))
        .map_err(|_| anyhow!(TOO_LARGE))?;
    body.extend_from_slice(chunk);
    Ok(())
}

async fn download(client: &Client, source: &Source, remaining: &AtomicUsize) -> Result<Value> {
    let mut response = client
        .get(source.url.clone())
        .headers(source.headers.clone())
        .send()
        .await
        .map_err(|_| anyhow!("private provider request failed"))?;
    ensure!(response.status() == reqwest::StatusCode::OK, "private provider request rejected");
    let limit = source.limit.min(remaining.load(Ordering::Relaxed));
    ensure!(response.content_length().is_none_or(|n| n <= limit as u64), TOO_LARGE);
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| anyhow!("private provider read failed"))? {
        append(&mut body, &chunk, limit, remaining)?;
    }
    payload(source.format, &body)
}

fn install(provider: &mut Mapping, items: Value) {
    for key in ["url", "path", "header", "interval", "proxy", "size-limit", "format"] {
        provider.shift_remove(key);
    }
    provider.insert("type".into(), "inline".into());
    provider.insert("payload".into(), items);
}

/// Only publish replacements after the entire subscription has been materialized.
pub async fn prepare(config: &mut Mapping) -> Result<()> {
    let sources = sources(config)?;
    materialize(config, sources).await
}

async fn materialize(config: &mut Mapping, sources: Vec<Source>) -> Result<()> {
    if sources.is_empty() {
        return Ok(());
    }
    let client = client(config)?;
    let remaining = AtomicUsize::new(TOTAL_BYTES);
    let jobs = stream::iter(sources)
        .map(|source| {
            let client = &client;
            let remaining = &remaining;
            async move {
                let items = download(client, &source, remaining).await?;
                Ok::<_, anyhow::Error>((source.section, source.name, items))
            }
        })
        .buffer_unordered(4)
        .try_collect::<Vec<_>>();
    let completed = tokio::time::timeout(Duration::from_secs(25), jobs)
        .await
        .map_err(|_| anyhow!("private provider timed out"))??;
    for (section, name, items) in completed {
        let provider = config
            .get_mut(section)
            .and_then(Value::as_mapping_mut)
            .and_then(|entries| entries.get_mut(name.as_str()))
            .and_then(Value::as_mapping_mut)
            .ok_or_else(|| anyhow!(INVALID))?;
        install(provider, items);
    }
    config.insert("etag-support".into(), false.into());
    guard(config)
}

/// Last check immediately before handing the final runtime document to the core.
pub fn guard(config: &Mapping) -> Result<()> {
    ensure!(sources(config)?.is_empty(), "private provider was not materialized");
    Ok(())
}

/// No clones of the subscription or non-periodic URLs are kept by the timer.
pub struct RefreshPlan(Vec<(Source, Instant)>);

impl RefreshPlan {
    pub fn new(config: &Mapping) -> Result<Option<Self>> {
        let now = Instant::now();
        let scheduled: Vec<_> = sources(config)?
            .into_iter()
            .filter(|s| s.interval != 0)
            .map(|s| {
                let when = now + Duration::from_secs(s.interval.max(60));
                (s, when)
            })
            .collect();
        Ok((!scheduled.is_empty()).then_some(Self(scheduled)))
    }

    pub fn deadline(&self) -> Option<Instant> {
        self.0.iter().map(|(_, when)| *when).min()
    }

    fn due(&mut self, now: Instant) -> Vec<Source> {
        let mut due = Vec::new();
        for (source, when) in &mut self.0 {
            if *when <= now {
                // Advance before fetching: a failure must not busy-loop or
                // trigger catch-up downloads after a suspended laptop wakes.
                *when = now + Duration::from_secs(source.interval.max(60));
                due.push(source.clone());
            }
        }
        due
    }

    pub async fn refresh(&mut self, current: &Mapping) -> Result<Mapping> {
        let mut next = current.clone();
        materialize(&mut next, self.due(Instant::now())).await?;
        Ok(next)
    }
}

/// Delay before the first refresh of the original in-memory source.
pub fn next_refresh(config: &Mapping) -> Option<Duration> {
    sources(config)
        .ok()?
        .iter()
        .map(|s| s.interval)
        .filter(|&seconds| seconds != 0)
        .min()
        .map(|seconds| Duration::from_secs(seconds.max(60)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(yaml: &str) -> Mapping {
        serde_yaml_ng::from_str(yaml).unwrap()
    }

    #[test]
    fn refresh_plan_never_reloads_disabled_or_unrelated_sources() -> Result<()> {
        let cfg = config(
            r#"
proxy-providers:
  slow: {type: http, url: https://proxy.example.test/b, interval: 150}
  once: {type: http, url: https://proxy.example.test/c, interval: 0}
rule-providers:
  fast: {type: http, url: https://rules.example.test/a, behavior: domain, interval: 60}
  public: {type: http, url: https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geoip/cn.mrs, interval: 10}
"#,
        );
        let mut plan = RefreshPlan::new(&cfg)?.unwrap();
        let first = plan.deadline().unwrap();
        assert_eq!(plan.due(first)[0].name, "fast");
        assert!(plan.due(first).is_empty());
        assert_eq!(plan.due(first + Duration::from_secs(60))[0].name, "fast");
        assert_eq!(plan.due(first + Duration::from_secs(90))[0].name, "slow");
        let wake = first + Duration::from_secs(3600);
        assert_eq!(plan.due(wake).len(), 2);
        assert!(plan.due(wake).is_empty());
        assert_eq!(plan.deadline(), Some(wake + Duration::from_secs(60)));
        Ok(())
    }

    #[test]
    fn converted_proxy_keeps_group_filters_and_health_checks_only() -> Result<()> {
        let mut cfg = config(
            r#"
proxy-providers:
  feed:
    type: http
    url: https://provider.example.test/link/private
    path: ./feed.yaml
    interval: 900
    size-limit: 48000
    header:
      Authorization: ["test-only"]
    filter: 'hk|us'
    exclude-type: direct
    dialer-proxy: transit
    override: {udp: true}
    health-check: {enable: true, interval: 300, url: https://check.example.test/}
proxy-groups:
  - {name: selector, type: select, use: [feed]}
"#,
        );
        assert!(guard(&cfg).is_err());
        let job = sources(&cfg)?.pop().unwrap();
        assert_eq!(job.limit, 48000);
        assert!(job.headers["authorization"].is_sensitive());
        assert_eq!(next_refresh(&cfg), Some(Duration::from_secs(900)));
        let old = cfg[PROXIES]["feed"].clone();
        let list = payload(job.format, b"proxies: [{name: hk, type: direct}]")?;
        install(cfg[PROXIES]["feed"].as_mapping_mut().unwrap(), list);
        guard(&cfg)?;
        let new = &cfg[PROXIES]["feed"];
        assert_eq!(new["type"], "inline");
        assert_eq!(new["payload"][0]["name"], "hk");
        for key in ["filter", "exclude-type", "dialer-proxy", "override", "health-check"] {
            assert_eq!(new[key], old[key]);
        }
        for key in ["url", "header", "path", "interval", "size-limit"] {
            assert!(new.get(key).is_none());
        }
        assert_eq!(cfg["proxy-groups"][0]["use"][0], "feed");
        assert_eq!(next_refresh(&cfg), None);
        Ok(())
    }

    #[test]
    fn private_rule_yaml_and_text_preserve_the_behavior() -> Result<()> {
        let mut cfg = config(
            r#"
rule-providers:
  a: {type: http, behavior: domain, url: https://rules.example.test/private, interval: 600}
  b: {type: http, behavior: classical, format: text, url: https://rules.example.test/second, interval: 120}
rules: [MATCH,DIRECT]
"#,
        );
        assert_eq!(next_refresh(&cfg), Some(Duration::from_secs(120)));
        let items = payload(Format::RuleYaml, b"payload: ['+.example.test']")?;
        assert_eq!(items, payload(Format::RuleYaml, b"rules: ['+.example.test']")?);
        install(cfg[RULES]["a"].as_mapping_mut().unwrap(), items);
        let items = payload(Format::RuleText, b"# title\n// comment\n DOMAIN,a.test\r\n\n")?;
        install(cfg[RULES]["b"].as_mapping_mut().unwrap(), items);
        assert_eq!(cfg[RULES]["b"]["behavior"], "classical");
        assert_eq!(cfg[RULES]["b"]["payload"][0], "DOMAIN,a.test");
        guard(&cfg)
    }

    #[tokio::test]
    async fn untouched_public_geo_and_binary_mrs_are_not_private_subscriptions() -> Result<()> {
        let mut cfg = config(
            r#"
geox-url: {geoip: https://geo.example.test/geoip.dat}
rule-providers:
  cn: {type: http, behavior: ipcidr, format: mrs, url: https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geoip/cn.mrs, interval: 300}
  geo: {type: http, behavior: domain, format: mrs, url: https://cdn.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@meta/geo/geosite/cn.mrs}
rules: ['RULE-SET,cn,DIRECT', 'GEOIP,CN,DIRECT', 'MATCH,DIRECT']
"#,
        );
        let original = cfg.clone();
        fn send<T: Send>(_: T) {}
        send(prepare(&mut cfg));
        prepare(&mut cfg).await?;
        assert_eq!(cfg, original);
        assert_eq!(next_refresh(&cfg), None);
        guard(&cfg)?;
        cfg[RULES]["cn"]["url"] =
            "https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geoip/cn.mrs?private=1".into();
        assert!(guard(&cfg).is_err());
        Ok(())
    }

    #[tokio::test]
    async fn unsafe_inputs_fail_before_fetch_without_exposing_the_source() {
        for fields in [
            "type: file, path: /private",
            "type: http, url: http://provider.example.test/private",
            "type: http, url: https://127.0.0.1/private",
            "type: http, url: 'https://[::1]/private'",
            "type: http, url: https://provider.example.test/private, proxy: indirect",
            "type: http, url: https://provider.example.test/private, format: mrs",
            "type: inline, URL: https://provider.example.test/private, payload: [foo]",
            "type: http, url: https://provider.example.test/private, header: {Host: another.test}",
        ] {
            let mut cfg = config(&format!("rule-providers: {{key: {{behavior: domain, {fields}}}}}"));
            let original = cfg.clone();
            let error = prepare(&mut cfg).await.unwrap_err();
            assert!(!format!("{error:?}").contains("example.test"));
            assert_eq!(cfg, original);
            assert!(guard(&cfg).is_err());
        }
    }

    #[test]
    fn empty_or_unsupported_responses_never_replace_providers() {
        for body in ["proxies: []", "proxies: [invalid]", "proxies: [{name: x}]", "uri://link", "not: [yaml"] {
            assert!(payload(Format::Proxies, body.as_bytes()).is_err());
        }
        assert!(payload(Format::RuleText, b"<!doctype html>").is_err());
        assert!(payload(Format::RuleText, b"// comments only").is_err());
        assert!(payload(Format::RuleYaml, b"payload: [false]").is_err());
    }

    #[test]
    fn chunked_downloads_obey_individual_and_shared_limits_without_truncation() -> Result<()> {
        let remaining = AtomicUsize::new(5);
        let mut body = vec![];
        append(&mut body, b"abc", 4, &remaining)?;
        assert!(append(&mut body, b"de", 4, &remaining).is_err());
        assert_eq!(body, b"abc");
        let mut second = vec![];
        assert!(append(&mut second, b"123", 10, &remaining).is_err());
        append(&mut second, b"12", 10, &remaining)?;
        assert_eq!(remaining.load(Ordering::Relaxed), 0);
        Ok(())
    }
}
