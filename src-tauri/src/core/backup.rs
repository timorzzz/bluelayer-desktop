use crate::{config::Config, process::AsyncHandler, utils::dirs};
use crate::{
    config::IProfiles,
    constants::files::{CHECK_CONFIG, DNS_CONFIG, RUNTIME_CONFIG},
};
use anyhow::{Error, Result, ensure};
use arc_swap::{ArcSwap, ArcSwapOption};
use backon::{ConstantBuilder, Retryable as _};
use clash_verge_logging::{Type, logging};
use once_cell::sync::OnceCell;
use reqwest_dav::list_cmd::{ListEntity, ListFile};
use smartstring::alias::String;
use std::{
    collections::{HashMap, HashSet},
    env::{consts::OS, temp_dir},
    fs::{self as disk, File},
    io::{Read, Seek, Write},
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};
use tokio::{fs, time::timeout};
use zip::write::SimpleFileOptions;

// 应用版本常量，来自 tauri.conf.json
const APP_VERSION: &str = env!("CARGO_PKG_VERSION");

const TIMEOUT_UPLOAD: u64 = 300; // 上传超时 5 分钟
const TIMEOUT_DOWNLOAD: u64 = 300; // 下载超时 5 分钟
const TIMEOUT_LIST: u64 = 3; // 列表超时 30 秒
const TIMEOUT_DELETE: u64 = 3; // 删除超时 30 秒

#[derive(Clone)]
struct WebDavConfig {
    url: String,
    username: String,
    password: String,
}

#[derive(Debug, Clone, Copy, Hash, Eq, PartialEq)]
enum Operation {
    Upload,
    Download,
    List,
    Delete,
}

impl Operation {
    const fn timeout(&self) -> u64 {
        match self {
            Self::Upload => TIMEOUT_UPLOAD,
            Self::Download => TIMEOUT_DOWNLOAD,
            Self::List => TIMEOUT_LIST,
            Self::Delete => TIMEOUT_DELETE,
        }
    }
}

pub struct WebDavClient {
    config: ArcSwapOption<WebDavConfig>,
    clients: ArcSwap<HashMap<Operation, reqwest_dav::Client>>,
}

impl WebDavClient {
    pub fn global() -> &'static Self {
        static WEBDAV_CLIENT: OnceCell<WebDavClient> = OnceCell::new();
        WEBDAV_CLIENT.get_or_init(|| Self {
            config: ArcSwapOption::new(None),
            clients: ArcSwap::new(Arc::new(HashMap::new())),
        })
    }

    async fn get_client(&self, op: Operation) -> Result<reqwest_dav::Client, Error> {
        // 先尝试从缓存获取
        {
            let clients_map = self.clients.load();
            if let Some(client) = clients_map.get(&op) {
                return Ok(client.clone());
            }
        }

        // 获取或创建配置
        let config = {
            // 首先检查是否已有配置
            let existing_config = self.config.load();

            if let Some(cfg_arc) = existing_config.clone() {
                (*cfg_arc).clone()
            } else {
                // 释放锁后获取异步配置
                let verge = Config::verge().await.data_arc();
                if verge.webdav_url.is_none() || verge.webdav_username.is_none() || verge.webdav_password.is_none() {
                    let msg: String =
                        "Unable to create web dav client, please make sure the webdav config is correct".into();
                    return Err(anyhow::Error::msg(msg));
                }

                let config = WebDavConfig {
                    url: verge
                        .webdav_url
                        .clone()
                        .unwrap_or_default()
                        .trim_end_matches('/')
                        .into(),
                    username: verge.webdav_username.clone().unwrap_or_default(),
                    password: verge.webdav_password.clone().unwrap_or_default(),
                };

                // 存储配置到 ArcSwapOption
                self.config.store(Some(Arc::new(config.clone())));
                config
            }
        };

        // 创建新的客户端
        let client = reqwest_dav::ClientBuilder::new()
            .set_agent(
                reqwest::Client::builder()
                    .use_rustls_tls()
                    .danger_accept_invalid_certs(true)
                    .timeout(Duration::from_secs(op.timeout()))
                    .user_agent(format!("clash-verge/{APP_VERSION} ({OS} WebDAV-Client)"))
                    .redirect(reqwest::redirect::Policy::custom(|attempt| {
                        // 允许所有请求类型的重定向，包括PUT
                        if attempt.previous().len() >= 5 {
                            attempt.error("重定向次数过多")
                        } else {
                            attempt.follow()
                        }
                    }))
                    .build()?,
            )
            .set_host(config.url.into())
            .set_auth(reqwest_dav::Auth::Basic(config.username.into(), config.password.into()))
            .build()?;

        // 尝试检查目录是否存在，如果不存在尝试创建
        if client
            .list(dirs::BACKUP_DIR, reqwest_dav::Depth::Number(0))
            .await
            .is_err()
        {
            match client.mkcol(dirs::BACKUP_DIR).await {
                Ok(_) => logging!(info, Type::Backup, "Successfully created backup directory"),
                Err(e) => {
                    logging!(warn, Type::Backup, "Warning: Failed to create backup directory: {}", e);
                    // 清除缓存，强制下次重新尝试
                    self.reset();
                    return Err(anyhow::Error::msg(format!("Failed to create backup directory: {}", e)));
                }
            }
        }

        {
            self.clients.rcu(|clients_map| {
                let mut new_map = (**clients_map).clone();
                new_map.insert(op, client.clone());
                Arc::new(new_map)
            });
        }

        Ok(client)
    }

    pub fn reset(&self) {
        self.config.store(None);
        self.clients.store(Arc::new(HashMap::new()));
    }

    pub async fn upload(&self, file_path: PathBuf, file_name: String) -> Result<(), Error> {
        let client = self.get_client(Operation::Upload).await?;
        let webdav_path: String = format!("{}/{}", dirs::BACKUP_DIR, file_name).into();

        let file_content = fs::read(&file_path).await?;

        let backoff = ConstantBuilder::default()
            .with_delay(Duration::from_millis(500))
            .with_max_times(1);

        (|| async {
            timeout(
                Duration::from_secs(TIMEOUT_UPLOAD),
                client.put(&webdav_path, file_content.clone()),
            )
            .await??;
            Ok::<(), Error>(())
        })
        .retry(backoff)
        .notify(|err, dur| {
            logging!(warn, Type::Backup, "Upload failed: {err}, retrying in {dur:?}");
        })
        .await
    }

    pub async fn download(&self, filename: String) -> Result<Vec<u8>> {
        let client = self.get_client(Operation::Download).await?;
        let path = format!("{}/{}", dirs::BACKUP_DIR, filename);

        let fut = async {
            // Old archives may contain managed profiles. Never stage the raw ZIP in app data.
            let mut response = client.get(path.as_str()).await?.error_for_status()?;
            let mut content = Vec::new();
            while let Some(chunk) = response.chunk().await? {
                ensure!(
                    chunk.len() <= MAX_BACKUP_BYTES - content.len(),
                    "WebDAV backup too large"
                );
                content.extend_from_slice(&chunk);
            }
            Ok::<_, Error>(content)
        };

        timeout(Duration::from_secs(TIMEOUT_DOWNLOAD), fut).await?
    }

    pub async fn list(&self) -> Result<Vec<ListFile>, Error> {
        let client = self.get_client(Operation::List).await?;
        let path = format!("{}/", dirs::BACKUP_DIR);

        let fut = async {
            let files = client.list(path.as_str(), reqwest_dav::Depth::Number(1)).await?;
            let mut final_files = Vec::new();
            for file in files {
                if let ListEntity::File(file) = file {
                    final_files.push(file);
                }
            }
            Ok::<Vec<ListFile>, Error>(final_files)
        };

        timeout(Duration::from_secs(TIMEOUT_LIST), fut).await?
    }

    pub async fn delete(&self, file_name: String) -> Result<(), Error> {
        let client = self.get_client(Operation::Delete).await?;
        let path = format!("{}/{}", dirs::BACKUP_DIR, file_name);

        let fut = client.delete(&path);
        timeout(Duration::from_secs(TIMEOUT_DELETE), fut).await??;
        Ok(())
    }
}

// Limit both the network buffer and total decompressed data held during restore.
const MAX_BACKUP_BYTES: usize = 512 * 1024 * 1024;

fn safe_profile_file(file: &str) -> bool {
    !file.is_empty()
        && !file.contains(['/', '\\', ':', '\0'])
        && !file.ends_with(['.', ' '])
        && ![RUNTIME_CONFIG, CHECK_CONFIG, "bluelayer-memory.yaml"]
            .iter()
            .any(|name| file.eq_ignore_ascii_case(name))
}

fn check_profiles_dir(home: &Path) -> Result<()> {
    match disk::symlink_metadata(home.join("profiles")) {
        Ok(meta) => ensure!(meta.is_dir(), "Invalid profiles directory"),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
        Err(err) => return Err(err.into()),
    }
    Ok(())
}

/// The same allowlist is applied to automatic/manual backups and historical archives.
/// Always read the index first. Never scan an entire profiles directory or extract a raw ZIP.
pub(crate) struct Backup {
    entries: Vec<(String, Vec<u8>)>,
}

impl Backup {
    fn collect(mut read: impl FnMut(&str) -> Result<Option<Vec<u8>>>) -> Result<Self> {
        let index = read(dirs::PROFILE_YAML)?.ok_or_else(|| Error::msg("Missing profiles.yaml"))?;
        let profiles: IProfiles = serde_yaml_ng::from_slice(&index)?;
        let reserved: HashSet<_> = profiles
            .items
            .iter()
            .flatten()
            .filter(|item| IProfiles::is_managed_item(item))
            .filter_map(|item| item.file.as_deref().map(str::to_lowercase))
            .collect();
        let mut snapshot = profiles.disk_snapshot();
        if let Some(items) = &mut snapshot.items {
            items.retain(|item| {
                item.file
                    .as_deref()
                    .is_none_or(|file| safe_profile_file(file) && !reserved.contains(&file.to_lowercase()))
            });
            if !items.iter().any(|item| item.uid == snapshot.current) {
                snapshot.current = None;
            }
        }

        let mut entries = Vec::new();
        let mut seen = HashSet::new();
        for file in snapshot.items.iter().flatten().filter_map(|item| item.file.as_deref()) {
            if seen.insert(file) {
                let name = format!("profiles/{file}");
                if let Some(contents) = read(&name)? {
                    entries.push((name.into(), contents));
                }
            }
        }
        let clash = read(dirs::CLASH_CONFIG)?.ok_or_else(|| Error::msg("Missing config.yaml"))?;
        entries.push((dirs::CLASH_CONFIG.into(), clash));
        let data = read(dirs::VERGE_CONFIG)?.ok_or_else(|| Error::msg("Missing verge.yaml"))?;
        let mut verge: serde_json::Value = serde_yaml_ng::from_slice(&data)?;
        let settings = verge.as_object_mut().ok_or_else(|| Error::msg("Invalid verge.yaml"))?;
        for field in ["webdav_username", "webdav_password", "webdav_url"] {
            settings.remove(field);
        }
        entries.push((
            dirs::VERGE_CONFIG.into(),
            serde_yaml_ng::to_string(&verge)?.into_bytes(),
        ));
        if let Some(dns) = read(DNS_CONFIG)? {
            entries.push((DNS_CONFIG.into(), dns));
        }
        entries.push((
            dirs::PROFILE_YAML.into(),
            serde_yaml_ng::to_string(&snapshot)?.into_bytes(),
        ));
        Ok(Self { entries })
    }

    fn from_directory(home: &Path) -> Result<Self> {
        check_profiles_dir(home)?;
        Self::collect(|name| {
            let path = home.join(name);
            match disk::symlink_metadata(&path) {
                Ok(meta) => ensure!(meta.is_file(), "Invalid backup source"),
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
                Err(err) => return Err(err.into()),
            }
            Ok(Some(disk::read(path)?))
        })
    }

    pub(crate) fn from_archive(reader: impl Read + Seek) -> Result<Self> {
        let mut archive = zip::ZipArchive::new(reader)?;
        let mut remaining = MAX_BACKUP_BYTES;
        Self::collect(|name| {
            let file = match archive.by_name(name) {
                Ok(file) => file,
                Err(zip::result::ZipError::FileNotFound) => return Ok(None),
                Err(err) => return Err(err.into()),
            };
            ensure!(file.is_file(), "Invalid entry in backup");
            ensure!(file.size() <= remaining as u64, "Backup too large");
            let mut content = Vec::new();
            file.take(remaining as u64 + 1).read_to_end(&mut content)?;
            ensure!(content.len() <= remaining, "Backup too large");
            remaining -= content.len();
            Ok(Some(content))
        })
    }

    fn write_archive(&self, writer: impl Write + Seek) -> Result<()> {
        let mut zip = zip::ZipWriter::new(writer);
        let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        zip.add_directory("profiles/", options)?;
        for (name, contents) in &self.entries {
            zip.start_file(name.as_str(), options)?;
            zip.write_all(contents)?;
        }
        zip.finish()?;
        Ok(())
    }

    pub(crate) fn save_new(&self, path: &Path) -> Result<()> {
        let file = File::create_new(path)?;
        if let Err(err) = self.write_archive(file) {
            let _ = disk::remove_file(path);
            return Err(err);
        }
        Ok(())
    }

    pub(crate) fn restore(&self, home: &Path) -> Result<()> {
        check_profiles_dir(home)?;
        for (name, _) in &self.entries {
            let path = home.join(name.as_str());
            match disk::symlink_metadata(path) {
                Ok(meta) => ensure!(meta.is_file(), "Invalid backup destination"),
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
                Err(err) => return Err(err.into()),
            }
        }
        disk::create_dir_all(home.join("profiles"))?;
        for (name, contents) in &self.entries {
            disk::write(home.join(name.as_str()), contents)?;
        }
        Ok(())
    }
}

pub async fn create_backup() -> Result<(String, PathBuf)> {
    let now = chrono::Local::now().format("%Y-%m-%d_%H-%M-%S").to_string();
    let zip_file_name: String = format!("{OS}-backup-{now}.zip").into();
    let zip_path = temp_dir().join(zip_file_name.as_str());
    let home = dirs::app_home_dir()?;
    let output = zip_path.clone();
    AsyncHandler::spawn_blocking(move || Backup::from_directory(&home)?.save_new(&output)).await??;
    Ok((zip_file_name, zip_path))
}

#[cfg(test)]
mod memory_tests {
    use super::*;
    use std::io::Cursor;

    const INDEX: &str = r#"
current: Lold
items:
 - { uid: Lold, type: local, file: Lold.yaml, desc: bluelayer-managed-profile, url: hidden-marker }
 - { uid: bluelayer-memory, type: local, file: virtual.yaml }
 - { uid: Luser, type: local, file: Luser.yaml, name: Bluelayer }
 - { uid: Script, type: script, file: Script.js }
 - { uid: Ralias, type: remote, file: LOLD.yaml }
 - { uid: Rbad, type: local, file: ../outside.yaml }
 - { uid: Rrun, type: local, file: clash-verge-check.yaml }
"#;
    const FIXTURE: &[(&str, &str)] = &[
        ("profiles.yaml", INDEX),
        ("config.yaml", "mixed-port: 24010"),
        ("verge.yaml", "language: zh\nwebdav_password: hidden-marker"),
        ("dns_config.yaml", "dns: {}"),
        ("profiles/Luser.yaml", "my own settings"),
        ("profiles/Script.js", "my own script"),
        ("profiles/Lold.yaml", "hidden-marker"),
        ("profiles/virtual.yaml", "hidden-marker"),
        ("profiles/Lorphan.yaml", "hidden-marker"),
        ("profiles/clash-verge-check.yaml", "hidden-marker"),
        ("clash-verge.yaml", "hidden-marker"),
        ("clash-verge-check.yaml", "hidden-marker"),
    ];

    #[test]
    fn memory_backup_reads_only_indexed_user_files() -> Result<()> {
        let home = temp_dir().join(nanoid::nanoid!());
        disk::create_dir(&home)?;
        let _cleanup = scopeguard::guard(home.clone(), |dir| {
            let _ = disk::remove_dir_all(dir);
        });
        disk::create_dir(home.join("profiles"))?;
        for &(name, contents) in FIXTURE {
            disk::write(home.join(name), contents)?;
        }
        let data = Backup::from_directory(&home)?;
        let path = home.join("backup.zip");
        data.save_new(&path)?;
        let original = disk::read(&path)?;
        assert!(data.save_new(&path).is_err());
        assert_eq!(disk::read(&path)?, original);
        let mut zip = zip::ZipArchive::new(Cursor::new(original))?;
        assert_eq!(zip.len(), 7);
        for i in 0..zip.len() {
            let mut text = std::string::String::new();
            zip.by_index(i)?.read_to_string(&mut text)?;
            assert!(!text.contains("hidden-marker") && !text.contains("bluelayer-memory"));
        }
        assert!(home.join("profiles/Lold.yaml").exists());
        assert!(home.join("profiles/Lorphan.yaml").exists());
        Ok(())
    }

    #[test]
    fn memory_restore_sanitizes_legacy_archives_before_writing() -> Result<()> {
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for &(name, contents) in FIXTURE {
            zip.start_file(
                name,
                SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored),
            )?;
            zip.write_all(contents.as_bytes())?;
        }
        let raw = zip.finish()?.into_inner();
        let home = temp_dir().join(nanoid::nanoid!());
        disk::create_dir(&home)?;
        let _cleanup = scopeguard::guard(home.clone(), |dir| {
            let _ = disk::remove_dir_all(dir);
        });
        let original = home.join("old.zip");
        disk::write(&original, &raw)?;
        Backup::from_archive(Cursor::new(&raw))?.restore(&home)?;
        assert_eq!(disk::read(original)?, raw);
        assert_eq!(
            disk::read_to_string(home.join("profiles/Luser.yaml"))?,
            "my own settings"
        );
        assert_eq!(disk::read_to_string(home.join("profiles/Script.js"))?, "my own script");
        assert_eq!(
            disk::read_to_string(home.join(dirs::CLASH_CONFIG))?,
            "mixed-port: 24010"
        );
        assert_eq!(disk::read_dir(home.join("profiles"))?.count(), 2);
        assert!(!home.join(RUNTIME_CONFIG).exists() && !home.join(CHECK_CONFIG).exists());
        let text = disk::read_to_string(home.join(dirs::PROFILE_YAML))?;
        assert!(!text.contains("hidden-marker"));
        let index: IProfiles = serde_yaml_ng::from_str(&text)?;
        assert!(index.current.is_none());
        assert_eq!(index.items.unwrap_or_default().len(), 2);
        assert!(!disk::read_to_string(home.join(dirs::VERGE_CONFIG))?.contains("webdav_password"));
        Ok(())
    }
}
