//! What the app remembers between runs: saved connections, settings, recent files and
//! trusted SSH server keys, in one JSON file in the app's data folder. Passwords are never
//! in that file: they go to the operating system's keychain (see `secrets`).

mod secrets;

use crate::drivers::ConnectConfig;
use crate::error::{AppError, AppResult};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    /// "system" | "light" | "dark"
    pub theme: String,
    /// Where temporary copies of big files go. Empty: automatic.
    pub temp_dir: String,
    pub page_size: u32,
    /// Accent colour: "blue", "teal", "violet", "amber" or "rose".
    pub accent: String,
    /// Shade every other row in the grid.
    pub zebra: bool,
    /// Shorter grid rows.
    pub compact: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Settings { theme: "system".into(), temp_dir: String::new(), page_size: 100, accent: "blue".into(), zebra: false, compact: false }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentFile {
    pub path: String,
    pub kind: String,
}

/// A saved connection as the UI sees it: no secrets, only whether they are stored.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedConnection {
    #[serde(flatten)]
    pub config: ConnectConfig,
    pub has_password: bool,
    pub has_ssh_secret: bool,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Data {
    connections: Vec<ConnectConfig>,
    settings: Settings,
    recent_files: Vec<RecentFile>,
    /// "host:port" -> SHA256 fingerprint of the SSH server key
    known_hosts: HashMap<String, String>,
}

pub struct Store {
    file: PathBuf,
    secrets: secrets::Secrets,
    lock: Mutex<()>,
}

fn new_id() -> String {
    let n = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    format!("c{n:x}")
}

fn strip(mut c: ConnectConfig) -> ConnectConfig {
    c.password.clear();
    c.ssh.password.clear();
    c.ssh.passphrase.clear();
    c
}

impl Store {
    pub fn open(dir: &Path) -> Self {
        let _ = std::fs::create_dir_all(dir);
        Store { file: dir.join("sql-sheet.json"), secrets: secrets::Secrets::new(dir), lock: Mutex::new(()) }
    }

    fn read(&self) -> Data {
        std::fs::read_to_string(&self.file).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
    }

    fn write(&self, d: &Data) -> AppResult<()> {
        let tmp = self.file.with_extension("json.tmp");
        std::fs::write(&tmp, serde_json::to_vec_pretty(d).map_err(|e| AppError::msg(e.to_string()))?)?;
        std::fs::rename(&tmp, &self.file)?;
        Ok(())
    }

    fn update<T>(&self, f: impl FnOnce(&mut Data) -> T) -> AppResult<T> {
        let _g = self.lock.lock().map_err(|_| AppError::msg("Settings are busy."))?;
        let mut d = self.read();
        let out = f(&mut d);
        self.write(&d)?;
        Ok(out)
    }

    // ----- connections -----

    pub fn connections(&self) -> Vec<SavedConnection> {
        self.read()
            .connections
            .into_iter()
            .map(|c| SavedConnection {
                has_password: self.secrets.get(&c.id, "password").is_some(),
                has_ssh_secret: self.secrets.get(&c.id, "ssh").is_some(),
                config: c,
            })
            .collect()
    }

    /// The full config of a saved connection, with its secrets from the keychain.
    pub fn connection(&self, id: &str) -> AppResult<ConnectConfig> {
        let mut c = self.read().connections.into_iter().find(|c| c.id == id).ok_or_else(|| AppError::msg("Saved connection not found."))?;
        c.password = self.secrets.get(id, "password").unwrap_or_default();
        let ssh = self.secrets.get(id, "ssh").unwrap_or_default();
        if c.ssh.auth == "key" { c.ssh.passphrase = ssh } else { c.ssh.password = ssh }
        Ok(c)
    }

    /// Saves a connection. With `keep_secrets`, empty password fields keep the stored ones.
    pub fn save_connection(&self, mut cfg: ConnectConfig, keep_secrets: bool) -> AppResult<String> {
        if cfg.id.is_empty() {
            cfg.id = new_id();
        }
        let id = cfg.id.clone();
        if !(keep_secrets && cfg.password.is_empty()) {
            self.secrets.set(&id, "password", &cfg.password)?;
        }
        let ssh_secret = if cfg.ssh.auth == "key" { &cfg.ssh.passphrase } else { &cfg.ssh.password };
        if !(keep_secrets && ssh_secret.is_empty()) {
            self.secrets.set(&id, "ssh", ssh_secret)?;
        }
        let clean = strip(cfg);
        self.update(|d| match d.connections.iter_mut().find(|c| c.id == id) {
            Some(c) => *c = clean,
            None => d.connections.push(clean),
        })?;
        Ok(id)
    }

    pub fn delete_connection(&self, id: &str) -> AppResult<()> {
        self.secrets.delete(id, "password");
        self.secrets.delete(id, "ssh");
        self.update(|d| d.connections.retain(|c| c.id != id))
    }

    // ----- settings -----

    pub fn settings(&self) -> Settings {
        self.read().settings
    }

    pub fn set_settings(&self, s: Settings) -> AppResult<Settings> {
        self.update(|d| {
            d.settings = s.clone();
            s
        })
    }

    // ----- recent files -----

    pub fn recent_files(&self) -> Vec<RecentFile> {
        self.read().recent_files.into_iter().filter(|f| Path::new(&f.path).is_file()).collect()
    }

    pub fn add_recent(&self, path: &str, kind: &str) -> AppResult<()> {
        self.update(|d| {
            d.recent_files.retain(|f| f.path != path);
            d.recent_files.insert(0, RecentFile { path: path.into(), kind: kind.into() });
            d.recent_files.truncate(10);
        })
    }

    /// Takes one file off the list (the file itself is not touched).
    pub fn forget_recent(&self, path: &str) -> AppResult<()> {
        self.update(|d| d.recent_files.retain(|f| f.path != path))
    }

    pub fn clear_recent(&self) -> AppResult<()> {
        self.update(|d| d.recent_files.clear())
    }

    // ----- SSH server keys -----

    pub fn known_host(&self, host_port: &str) -> Option<String> {
        self.read().known_hosts.get(host_port).cloned()
    }

    pub fn remember_host(&self, host_port: &str, fingerprint: &str) -> AppResult<()> {
        self.update(|d| {
            d.known_hosts.insert(host_port.into(), fingerprint.into());
        })
    }

    pub fn forget_host(&self, host_port: &str) -> AppResult<()> {
        self.update(|d| {
            d.known_hosts.remove(host_port);
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn connections_settings_hosts() {
        let dir = std::env::temp_dir().join(format!("sqlsheet-store-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let s = Store::open(&dir);
        let mut c = ConnectConfig { name: "Laragon".into(), driver: "mysql".into(), password: "secret".into(), ..Default::default() };
        c.ssh.password = "sshpw".into();
        let id = s.save_connection(c, false).unwrap();
        let file = std::fs::read_to_string(dir.join("sql-sheet.json")).unwrap();
        assert!(!file.contains("secret") && !file.contains("sshpw"), "no passwords in the settings file");
        let listed = &s.connections()[0];
        assert!(listed.has_password && listed.has_ssh_secret && listed.config.password.is_empty());
        let full = s.connection(&id).unwrap();
        assert_eq!((full.password.as_str(), full.ssh.password.as_str()), ("secret", "sshpw"));
        // edit without retyping the password keeps it
        let mut edit = strip(full);
        edit.name = "Laragon MySQL".into();
        s.save_connection(edit, true).unwrap();
        assert_eq!(s.connection(&id).unwrap().password, "secret");
        assert_eq!(s.connection(&id).unwrap().name, "Laragon MySQL");

        s.set_settings(Settings { theme: "dark".into(), ..Default::default() }).unwrap();
        assert_eq!(s.settings().theme, "dark");
        s.remember_host("example.com:22", "SHA256:abc").unwrap();
        assert_eq!(s.known_host("example.com:22").as_deref(), Some("SHA256:abc"));
        s.delete_connection(&id).unwrap();
        assert!(s.connections().is_empty());
        assert!(s.secrets_for_test(&id).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
impl Store {
    fn secrets_for_test(&self, id: &str) -> Option<String> {
        self.secrets.get(id, "password")
    }
}
