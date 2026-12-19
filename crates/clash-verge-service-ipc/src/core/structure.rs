use serde::{Deserialize, Serialize};
#[cfg(feature = "client")]
use serde_json::Value;

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
pub struct ClashConfig {
    pub core_config: CoreConfig,
    pub log_config: WriterConfig,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct CoreConfig {
    pub core_path: String,
    pub core_ipc_path: String,
    pub config_yaml: String,
    pub config_dir: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WriterConfig {
    pub directory: String,
    pub max_log_size: u64,
    pub max_log_files: usize,
}

#[cfg(feature = "response")]
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Response<T> {
    pub code: u16,
    pub message: String,
    pub data: Option<T>,
}

// The nested config contains credentials. Debug for ClashConfig must also be safe.
impl std::fmt::Debug for CoreConfig {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.debug_struct("CoreConfig").finish_non_exhaustive()
    }
}

impl Default for CoreConfig {
    fn default() -> Self {
        let core_ipc_path = if cfg!(windows) {
            r"\\.\pipe\uk-bluelayer-client-mihomo".to_string()
        } else {
            "/tmp/bluelayer/mihomo.sock".to_string()
        };
        Self {
            core_path: "./clash".to_string(),
            core_ipc_path,
            config_yaml: String::new(),
            config_dir: "./configs".to_string(),
        }
    }
}

impl Default for WriterConfig {
    fn default() -> Self {
        Self {
            directory: "./logs".to_string(),
            max_log_size: 10 * 1024 * 1024, // 10 MB
            max_log_files: 8,
        }
    }
}

#[cfg(feature = "client")]
pub trait JsonConvert: Serialize + for<'de> Deserialize<'de> {
    /// 转换为 JSON Value
    fn to_json_value(&self) -> Result<Value, serde_json::Error> {
        serde_json::to_value(self)
    }

    // /// 从 JSON Value 转换
    // fn from_json_value(value: Value) -> Result<Self, serde_json::Error> {
    //     serde_json::from_value(value)
    // }

    // /// 序列化为 JSON 字符串
    // fn to_json_string(&self) -> Result<String, serde_json::Error> {
    //     serde_json::to_string(self)
    // }

    // /// 从 JSON 字符串转换
    // fn from_json_string(json: &str) -> Result<Self, serde_json::Error> {
    //     serde_json::from_str(json)
    // }
}
#[cfg(feature = "client")]
impl<T> JsonConvert for T where T: Serialize + for<'de> Deserialize<'de> {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn config_debug_excludes_credential_data() {
        let mut config = ClashConfig::default();
        config.core_config.config_yaml = "password: test-only-credential".to_owned();
        assert!(!format!("{config:?}").contains("test-only-credential"));
    }

    #[cfg(feature = "standalone")]
    #[test]
    fn old_path_only_requests_are_rejected() {
        let legacy = r#"{"core_path":"core","core_ipc_path":"ipc","config_dir":"dir","config_path":"old.yaml"}"#;
        assert!(serde_json::from_str::<CoreConfig>(legacy).is_err());
    }
}
