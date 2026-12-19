//! The managed profile is a virtual entry. Its mapping participates in Draft rollback,
//! but has no filename, no serialization implementation and no printable payload.
use super::{IProfiles, PrfItem, PrfOption};
use crate::constants::files;
use anyhow::{Result, anyhow, ensure};
use clash_verge_logging::{Type, logging};
use serde_yaml_ng::{Mapping, Value};
use std::{fmt, path::Path, sync::Arc};
use tokio::{fs, sync::Mutex};

pub(crate) const UID: &str = "bluelayer-memory";
const DESCRIPTION: &str = "bluelayer-managed-profile";
pub(crate) static APPLY_LOCK: Mutex<()> = Mutex::const_new(());
pub(crate) const MAX_BYTES: usize = 8 * 1024 * 1024;

#[derive(Clone)]
pub(crate) struct Subscription(Arc<Mapping>);

impl fmt::Debug for Subscription {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Subscription(<in memory>)")
    }
}

impl Subscription {
    pub(crate) fn mapping(&self) -> &Mapping {
        &self.0
    }
}

pub(crate) fn parse(text: &str) -> Result<Mapping> {
    ensure!(
        !text.trim().is_empty() && text.len() <= MAX_BYTES,
        "invalid subscription size"
    );
    // Neither serde's input excerpts nor the raw document should reach logs or IPC errors.
    let mut doc: Value = serde_yaml_ng::from_str(text).map_err(|_| anyhow!("invalid subscription YAML"))?;
    doc.apply_merge().map_err(|_| anyhow!("invalid subscription merge"))?;
    let Value::Mapping(config) = doc else {
        return Err(anyhow!("invalid subscription root"));
    };
    ensure!(has_routes(&config), "subscription contains no routes");
    Ok(config)
}

pub(crate) fn has_routes(config: &Mapping) -> bool {
    config
        .get("proxies")
        .and_then(Value::as_sequence)
        .is_some_and(|v| !v.is_empty())
        || config
            .get("proxy-providers")
            .and_then(Value::as_mapping)
            .is_some_and(|v| !v.is_empty())
}

pub(crate) fn notice_only(config: &Mapping) -> bool {
    if config
        .get("proxy-providers")
        .and_then(Value::as_mapping)
        .is_some_and(|v| !v.is_empty())
    {
        return false;
    }
    let Some([node]) = config.get("proxies").and_then(Value::as_sequence).map(Vec::as_slice) else {
        return false;
    };
    let Some(name) = node.get("name").and_then(Value::as_str) else {
        return false;
    };
    regex::Regex::new("提示线路|(?:套餐|订阅).{0,6}(?:已过期|已到期)").is_ok_and(|r| r.is_match(name))
}

pub(crate) fn protect_runtime(config: &mut Mapping) {
    // A hot reload must not let a provider or enhancement turn disk caches back on.
    let mut profile = config
        .remove("profile")
        .and_then(|v| match v {
            Value::Mapping(m) => Some(m),
            _ => None,
        })
        .unwrap_or_default();
    profile.insert("store-selected".into(), false.into());
    config.insert("profile".into(), profile.into());
    config.insert("etag-support".into(), false.into());
}

async fn unlink(path: &Path) -> bool {
    match fs::remove_file(path).await {
        Ok(()) => true,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => true,
        Err(_) => {
            logging!(warn, Type::Config, "Old managed configuration could not be removed");
            false
        }
    }
}

pub(crate) async fn remove_legacy_runtime(root: &Path) {
    for name in [files::RUNTIME_CONFIG, files::CHECK_CONFIG] {
        unlink(&root.join(name)).await;
    }
}

impl IProfiles {
    pub(crate) fn is_managed_item(item: &PrfItem) -> bool {
        item.uid.as_deref() == Some(UID) || item.desc.as_deref() == Some(DESCRIPTION)
    }

    pub(crate) fn memory_active(&self) -> bool {
        self.current.as_deref() == Some(UID) && self.memory.is_some()
    }

    pub(crate) fn set_memory(&mut self, config: Mapping) {
        let items = self.items.get_or_insert_with(Vec::new);
        let selected = items
            .iter_mut()
            .find(|item| item.uid.as_deref() == Some(UID))
            .and_then(|item| item.selected.take());
        items.retain(|item| !Self::is_managed_item(item));
        items.push(PrfItem {
            uid: Some(UID.into()),
            itype: Some("local".into()),
            name: Some("Bluelayer".into()),
            desc: Some(DESCRIPTION.into()),
            selected,
            updated: Some(chrono::Utc::now().timestamp() as usize),
            option: Some(PrfOption {
                allow_auto_update: Some(false),
                ..PrfOption::default()
            }),
            ..PrfItem::default()
        });
        self.current = Some(UID.into());
        self.memory = Some(Subscription(Arc::new(config)));
    }

    pub(crate) fn disk_snapshot(&self) -> Self {
        let mut disk = self.clone();
        disk.memory = None;
        if disk.current.as_deref() == Some(UID) {
            disk.current = None;
        }
        if let Some(items) = &mut disk.items {
            items.retain(|item| {
                if !Self::is_managed_item(item) {
                    return true;
                }
                if disk.current == item.uid {
                    disk.current = None;
                }
                false
            });
        }
        disk
    }

    // Only unlink the generated local file belonging to an explicitly marked old profile.
    // A custom profile named "Bluelayer", a shared file, or a path outside profiles/ is not ours.
    pub(crate) async fn migrate_managed(&mut self, dir: &Path) -> bool {
        let items = self.items.as_deref().unwrap_or_default();
        if !items.iter().any(Self::is_managed_item) && self.current.as_deref() != Some(UID) {
            return false;
        }
        let safe = fs::symlink_metadata(dir).await.is_ok_and(|m| m.file_type().is_dir());
        let mut removed = true;
        for item in items.iter().filter(|item| Self::is_managed_item(item)) {
            if let (Some(uid), Some(file)) = (item.uid.as_deref(), item.file.as_deref())
                && item.itype.as_deref() == Some("local")
                && uid.starts_with('L')
                && uid.bytes().all(|b| b.is_ascii_alphanumeric())
                && file == format!("{uid}.yaml")
                && !items
                    .iter()
                    .any(|i| !Self::is_managed_item(i) && i.file.as_deref() == Some(file))
                && safe
            {
                removed &= unlink(&dir.join(file)).await;
            }
        }
        *self = self.disk_snapshot();
        removed
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const EXAMPLE: &str =
        "proxies:\n  - {name: example, type: ss, password: unique-private-marker}\nprofile: {store-selected: true}";

    #[tokio::test]
    async fn memory_only_profile_is_not_in_backups_or_serialization() -> Result<()> {
        let mut p = IProfiles::default();
        p.set_memory(parse(EXAMPLE)?);
        assert!(p.memory_active());
        assert!(p.get_item(UID)?.file.is_none());
        assert_eq!(p.current_mapping().await?, parse(EXAMPLE)?);
        for text in [
            format!("{p:?}"),
            serde_yaml_ng::to_string(&p)?,
            serde_json::to_string(&p)?,
        ] {
            assert!(!text.contains("unique-private-marker"));
        }
        let disk = p.disk_snapshot();
        assert!(!serde_yaml_ng::to_string(&disk)?.contains(UID));
        assert!(!disk.memory_active() && disk.current.is_none() && disk.current_mapping().await?.is_empty());
        assert!(!p.current_mapping().await?.is_empty());
        Ok(())
    }

    #[test]
    fn memory_parse_rejects_empty_and_keeps_notice_semantics() -> Result<()> {
        for bad in ["", "hello", "proxies: []", "proxies: [unique-private-marker"] {
            let error = parse(bad).err().ok_or_else(|| anyhow!("accepted bad input"))?;
            assert!(!error.to_string().contains("unique-private-marker"));
        }
        assert!(notice_only(&parse("proxies: [{name: 套餐已过期}]")?));
        assert!(!notice_only(&parse("proxies: [{name: 提示线路}, {name: 正常}]")?));
        let mut cfg = parse(EXAMPLE)?;
        protect_runtime(&mut cfg);
        assert_eq!(cfg["profile"]["store-selected"], Value::Bool(false));
        assert_eq!(cfg["etag-support"], Value::Bool(false));
        Ok(())
    }

    #[tokio::test]
    async fn memory_migration_only_removes_owned_files() -> Result<()> {
        let dir = std::env::temp_dir().join(nanoid::nanoid!());
        fs::create_dir(&dir).await?;
        let _cleanup = scopeguard::guard(dir.clone(), |d| {
            let _ = std::fs::remove_dir_all(d);
        });
        for name in [
            "L123.yaml",
            "L456.yaml",
            files::CHECK_CONFIG,
            files::RUNTIME_CONFIG,
            "config.yaml",
        ] {
            fs::write(dir.join(name), "old fixture").await?;
        }
        let mut profiles: IProfiles = serde_yaml_ng::from_str(
            "current: L123
items:
  - {uid: L123, type: local, file: L123.yaml, desc: bluelayer-managed-profile}
  - {uid: L789, type: local, file: L456.yaml, desc: bluelayer-managed-profile}
  - {uid: L456, type: local, file: L456.yaml, name: Bluelayer}",
        )?;
        remove_legacy_runtime(&dir).await;
        assert!(profiles.migrate_managed(&dir).await);
        assert!(profiles.current.is_none());
        assert!(profiles.get_item("L456").is_ok());
        assert!(!dir.join("L123.yaml").exists() && dir.join("L456.yaml").exists());
        assert!(dir.join("config.yaml").exists());
        assert!(!dir.join(files::RUNTIME_CONFIG).exists() && !dir.join(files::CHECK_CONFIG).exists());
        assert!(!profiles.migrate_managed(&dir).await);
        Ok(())
    }
}
