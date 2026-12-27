use super::{IClashTemp, IProfiles, IVerge};
use crate::{
    config::{PrfItem, profiles_append_item_safe, runtime::IRuntime},
    constants::timing,
    core::{
        CoreManager,
        handle::{self, Handle},
        service, tray,
        validate::CoreConfigValidator,
    },
    enhance,
    process::AsyncHandler,
};
use anyhow::{Result, anyhow};
use backon::{ExponentialBuilder, Retryable as _};
use clash_verge_draft::Draft;
use clash_verge_logging::{Type, logging, logging_error};
use serde_yaml_ng::{Mapping, Value};
use smartstring::alias::String;
use std::collections::HashSet;
use tauri_plugin_clash_verge_sysinfo::is_current_app_handle_admin;
use tokio::sync::OnceCell;
use tokio::time::sleep;

pub struct Config {
    clash_config: Draft<IClashTemp>,
    verge_config: Draft<IVerge>,
    profiles_config: Draft<IProfiles>,
    runtime_config: Draft<IRuntime>,
}

impl Config {
    pub async fn global() -> &'static Self {
        static CONFIG: OnceCell<Config> = OnceCell::const_new();
        CONFIG
            .get_or_init(|| async {
                Self {
                    clash_config: Draft::new(IClashTemp::new().await),
                    verge_config: Draft::new(IVerge::new().await),
                    profiles_config: Draft::new(IProfiles::new().await),
                    runtime_config: Draft::new(IRuntime::new()),
                }
            })
            .await
    }

    pub async fn clash() -> Draft<IClashTemp> {
        Self::global().await.clash_config.clone()
    }

    pub async fn verge() -> Draft<IVerge> {
        Self::global().await.verge_config.clone()
    }

    pub async fn profiles() -> Draft<IProfiles> {
        Self::global().await.profiles_config.clone()
    }

    pub async fn runtime() -> Draft<IRuntime> {
        Self::global().await.runtime_config.clone()
    }

    /// 初始化订阅
    pub async fn init_config() -> Result<()> {
        Self::ensure_default_profile_items().await?;

        let verge = Self::verge().await.latest_arc();
        clash_verge_i18n::sync_locale(verge.language.as_deref());

        // init Tun mode
        let handle = Handle::app_handle();
        let is_admin = is_current_app_handle_admin(handle);
        let needs_service = !is_admin && verge.enable_tun_mode == Some(true);
        #[cfg(windows)]
        let unavailable = needs_service && service::windows_tun_service_ready().await.is_err();
        #[cfg(not(windows))]
        let unavailable = needs_service && !service::service_ready_for_tun_startup().await;
        if unavailable {
            let verge = Self::verge().await;
            verge.edit_draft(|d| {
                d.enable_tun_mode = Some(false);
            });
            verge.apply();
            let _ = tray::Tray::global().update_menu().await;

            // 分离数据获取和异步调用避免Send问题
            let verge_data = Self::verge().await.latest_arc();
            logging_error!(Type::Core, verge_data.save_file().await);
        }

        let validation_result = Self::generate_and_validate().await?;
        // Keep a known-good baseline if the first subscription fails validation.
        Self::runtime().await.apply();

        if let Some((msg_type, msg_content)) = validation_result {
            sleep(timing::STARTUP_ERROR_DELAY).await;
            handle::Handle::notice_message(msg_type, msg_content);
        }

        {
            let profiles = Self::profiles().await.data_arc();
            // Logging error internally
            let _ = profiles.cleanup_orphaned_files().await;
        }

        Ok(())
    }

    // Ensure "Merge" and "Script" profile items exist, adding them if missing.
    async fn ensure_default_profile_items() -> Result<()> {
        let profiles = Self::profiles().await;
        if profiles.latest_arc().get_item("Merge").is_err() {
            let merge_item = &mut PrfItem::from_merge(Some("Merge".into()))?;
            profiles_append_item_safe(merge_item).await?;
        }
        if profiles.latest_arc().get_item("Script").is_err() {
            let script_item = &mut PrfItem::from_script(Some("Script".into()))?;
            profiles_append_item_safe(script_item).await?;
        }
        Ok(())
    }

    async fn generate_and_validate() -> Result<Option<(&'static str, String)>> {
        // 生成运行时配置
        let generated = Self::generate().await;
        if let Err(err) = &generated {
            logging!(error, Type::Config, "生成运行时配置失败: {}", err);
        } else {
            logging!(info, Type::Config, "生成运行时配置成功");
        }

        // Validation and startup consume the in-memory mapping, never a filename.
        if generated.is_ok() {
            logging!(info, Type::Config, "开始验证配置");

            match CoreConfigValidator::global().validate_config().await {
                Ok((is_valid, error_msg)) => {
                    if !is_valid {
                        logging!(
                            warn,
                            Type::Config,
                            "[首次启动] 配置验证失败，使用默认最小配置启动: {}",
                            error_msg
                        );
                        CoreManager::global()
                            .use_default_config("config_validate::boot_error", &error_msg)
                            .await?;
                        Ok(Some(("config_validate::boot_error", error_msg)))
                    } else {
                        logging!(info, Type::Config, "配置验证成功");
                        // 前端没有必要知道验证成功的消息，也没有事件驱动
                        // Some(("config_validate::success", String::new()))
                        Ok(None)
                    }
                }
                Err(err) => {
                    logging!(warn, Type::Config, "验证过程执行失败: {}", err);
                    CoreManager::global()
                        .use_default_config("config_validate::process_terminated", "")
                        .await?;
                    Ok(Some(("config_validate::process_terminated", String::new())))
                }
            }
        } else {
            logging!(warn, Type::Config, "生成配置失败，使用默认配置");
            CoreManager::global()
                .use_default_config("config_validate::error", "")
                .await?;
            Ok(Some(("config_validate::error", String::new())))
        }
    }

    pub async fn runtime_yaml() -> Result<std::string::String> {
        let runtime = Self::runtime().await.latest_arc();
        let config = runtime
            .config
            .as_ref()
            .filter(|m| !m.is_empty())
            .ok_or_else(|| anyhow!("runtime configuration unavailable"))?;
        super::memory_providers::guard(config)?;
        serde_yaml_ng::to_string(config).map_err(|_| anyhow!("runtime serialization failed"))
    }

    pub async fn generate() -> Result<()> {
        let (mut config, exists_keys, logs) = enhance::enhance().await;

        sync_runtime_ports_from_verge(&mut config, &Self::verge().await.latest_arc());
        sanitize_platform_inbounds(&mut config);
        sanitize_tunnels_proxy(&mut config);
        super::memory::protect_runtime(&mut config);
        super::memory_providers::guard(&config)?;

        Self::runtime().await.edit_draft(|d| {
            *d = IRuntime {
                config: Some(config),
                exists_keys,
                chain_logs: logs,
            }
        });

        Ok(())
    }

    pub async fn verify_config_initialization() {
        let backoff = ExponentialBuilder::default()
            .with_min_delay(std::time::Duration::from_millis(100))
            .with_max_delay(std::time::Duration::from_secs(2))
            .with_factor(2.0)
            .with_max_times(10);

        if let Err(e) = (|| async {
            if Self::runtime().await.latest_arc().config.is_some() {
                return Ok::<(), anyhow::Error>(());
            }
            Self::generate().await
        })
        .retry(backoff)
        .await
        {
            logging!(error, Type::Setup, "Config init verification failed: {}", e);
        }
    }

    // 升级草稿为正式数据，并写入文件。避免用户行为丢失。
    // 仅在应用退出、重启、关机监听事件启用
    pub async fn apply_all_and_save_file() {
        logging!(info, Type::Config, "save all draft data");
        let save_clash_task = AsyncHandler::spawn(|| async {
            let clash = Self::clash().await;
            clash.apply();
            logging_error!(Type::Config, clash.data_arc().save_config().await);
        });

        let save_verge_task = AsyncHandler::spawn(|| async {
            let verge = Self::verge().await;
            verge.apply();
            logging_error!(Type::Config, verge.data_arc().save_file().await);
        });

        let save_profiles_task = AsyncHandler::spawn(|| async {
            let profiles = Self::profiles().await;
            profiles.apply();
            logging_error!(Type::Config, profiles.data_arc().save_file().await);
        });

        let _ = tokio::join!(save_clash_task, save_verge_task, save_profiles_task);
        logging!(info, Type::Config, "save all draft data finished");
    }
}

pub(crate) fn sync_runtime_ports_from_verge(config: &mut Mapping, verge: &IVerge) {
    if let Some(port) = verge.verge_mixed_port {
        config.insert("mixed-port".into(), port.into());
    }

    if verge.verge_socks_enabled.unwrap_or(false) {
        if let Some(port) = verge.verge_socks_port {
            config.insert("socks-port".into(), port.into());
        }
    } else {
        config.remove("socks-port");
    }

    if verge.verge_http_enabled.unwrap_or(false) || verge.enable_system_proxy.unwrap_or(false) {
        if let Some(port) = verge.verge_port {
            config.insert("port".into(), port.into());
        }
    } else {
        config.remove("port");
    }

    #[cfg(not(target_os = "windows"))]
    {
        if verge.verge_redir_enabled.unwrap_or(false) {
            if let Some(port) = verge.verge_redir_port {
                config.insert("redir-port".into(), port.into());
            }
        } else {
            config.remove("redir-port");
        }
    }

    #[cfg(target_os = "linux")]
    {
        if verge.verge_tproxy_enabled.unwrap_or(false) {
            if let Some(port) = verge.verge_tproxy_port {
                config.insert("tproxy-port".into(), port.into());
            }
        } else {
            config.remove("tproxy-port");
        }
    }
}

#[cfg(not(target_os = "linux"))]
fn remove_config_key(config: &mut Mapping, key: &'static str, reason: &'static str) {
    if config.remove(key).is_some() {
        logging!(
            warn,
            Type::Config,
            "Removed unsupported `{key}` from runtime config: {reason}"
        );
    }
}

fn sanitize_platform_inbounds(config: &mut Mapping) {
    // Linux supports both inbound types; preserve its configuration unchanged.
    #[cfg(target_os = "linux")]
    let _ = config;

    #[cfg(target_os = "windows")]
    remove_config_key(config, "redir-port", "mihomo redir inbound is not supported on Windows");

    #[cfg(not(target_os = "linux"))]
    remove_config_key(
        config,
        "tproxy-port",
        "mihomo tproxy inbound is only supported on Linux",
    );
}

fn sanitize_tunnels_proxy(config: &mut Mapping) {
    // 检查是否存在 tunnels
    if !config
        .get("tunnels")
        .and_then(|v| v.as_sequence())
        .is_some_and(|t| tunnels_need_validation(t))
    {
        return;
    }

    // 在需要时，收集可用目标（proxies + proxy-groups + 内建）
    let mut valid: HashSet<String> = HashSet::with_capacity(64);
    collect_names(config, "proxies", &mut valid);
    collect_names(config, "proxy-groups", &mut valid);

    valid.insert("DIRECT".into());
    valid.insert("REJECT".into());

    let Some(tunnels) = config.get_mut("tunnels").and_then(|v| v.as_sequence_mut()) else {
        return;
    };

    // 修改 tunnels：删除无效 proxy
    for item in tunnels {
        let Some(tunnel) = item.as_mapping_mut() else { continue };

        let Some(proxy_name) = tunnel.get("proxy").and_then(|v| v.as_str()) else {
            continue;
        };

        if proxy_name == "DIRECT" || proxy_name == "REJECT" {
            continue;
        }

        if !valid.contains(proxy_name) {
            tunnel.remove("proxy");
        }
    }
}

// tunnels 存在且至少有一条 tunnel 的 proxy 需要校验时才返回 true
fn tunnels_need_validation(tunnels: &[Value]) -> bool {
    tunnels.iter().any(|item| {
        item.as_mapping()
            .and_then(|t| t.get("proxy"))
            .and_then(|p| p.as_str())
            .is_some_and(|name| name != "DIRECT" && name != "REJECT")
    })
}

fn collect_names(config: &Mapping, list_key: &str, out: &mut HashSet<String>) {
    let Some(Value::Sequence(seq)) = config.get(list_key) else {
        return;
    };

    for item in seq {
        let Value::Mapping(map) = item else {
            continue;
        };
        if let Some(Value::String(n)) = map.get("name")
            && !n.is_empty()
        {
            out.insert(n.into());
        }
    }
}

#[cfg(test)]
mod port_tests {
    use super::{IVerge, Mapping, Value, sync_runtime_ports_from_verge};
    use std::{env, fs};

    #[tokio::test]
    async fn saved_ports_survive_repeated_loads_and_profile_overrides() -> anyhow::Result<()> {
        let home = env::temp_dir().join(format!("bl-ports-{}", nanoid::nanoid!(12)));
        fs::create_dir(&home)?;
        scopeguard::defer! { let _ = fs::remove_dir_all(&home); }
        let path = home.join("verge.yaml");
        let mut preferences = IVerge::template();
        assert_eq!(preferences.verge_mixed_port, Some(17897));
        assert_eq!(preferences.verge_socks_port, Some(17898));
        assert_eq!(preferences.verge_port, Some(17899));

        for mixed in [7897, 24010, 17897, 65535] {
            preferences.patch_config(&IVerge {
                verge_mixed_port: Some(mixed),
                verge_socks_enabled: Some(true),
                verge_socks_port: Some(7898),
                verge_http_enabled: Some(true),
                verge_port: Some(7899),
                #[cfg(not(target_os = "windows"))]
                verge_redir_enabled: Some(true),
                #[cfg(not(target_os = "windows"))]
                verge_redir_port: Some(7895),
                #[cfg(target_os = "linux")]
                verge_tproxy_enabled: Some(true),
                #[cfg(target_os = "linux")]
                verge_tproxy_port: Some(7896),
                ..IVerge::default()
            });
            preferences.save_to_path(&path).await?;
            let saved = fs::read(&path)?;
            for _ in 0..2 {
                preferences = IVerge::load_from_path(&path).await?;
                assert_eq!(preferences.verge_mixed_port, Some(mixed));
                assert_eq!(fs::read(&path)?, saved);
                let mut runtime: Mapping =
                    serde_yaml_ng::from_str("mixed-port: 17897\nport: 17899\nsocks-port: 17898")?;
                sync_runtime_ports_from_verge(&mut runtime, &preferences);
                assert_eq!(runtime.get("mixed-port"), Some(&Value::from(mixed)));
                assert_eq!(runtime.get("socks-port"), Some(&Value::from(7898)));
                assert_eq!(runtime.get("port"), Some(&Value::from(7899)));
                #[cfg(not(target_os = "windows"))]
                assert_eq!(runtime.get("redir-port"), Some(&Value::from(7895)));
                #[cfg(target_os = "linux")]
                assert_eq!(runtime.get("tproxy-port"), Some(&Value::from(7896)));
                // The next startup reads the preferences persisted on exit.
                preferences.save_to_path(&path).await?;
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::mem;

    #[test]
    #[allow(unused_variables)]
    #[allow(clippy::expect_used)]
    fn test_prfitem_from_merge_size() {
        let merge_item = PrfItem::from_merge(Some("Merge".into())).expect("Failed to create merge item in test");
        let prfitem_size = mem::size_of_val(&merge_item);
        // Boxed version
        let boxed_merge_item = Box::new(merge_item);
        let box_prfitem_size = mem::size_of_val(&boxed_merge_item);
        // The size of Box<T> is always pointer-sized (usually 8 bytes on 64-bit)
        // assert_eq!(box_prfitem_size, mem::size_of::<Box<PrfItem>>());
        assert!(box_prfitem_size < prfitem_size);
    }

    #[test]
    #[allow(unused_variables)]
    fn test_draft_size_non_boxed() {
        let draft = Draft::new(IRuntime::new());
        let iruntime_size = std::mem::size_of_val(&draft);
        assert_eq!(iruntime_size, std::mem::size_of::<Draft<IRuntime>>());
    }

    #[test]
    #[allow(unused_variables)]
    fn test_draft_size_boxed() {
        let draft = Draft::new(Box::new(IRuntime::new()));
        let box_iruntime_size = std::mem::size_of_val(&draft);
        assert_eq!(box_iruntime_size, std::mem::size_of::<Draft<Box<IRuntime>>>());
    }
}
