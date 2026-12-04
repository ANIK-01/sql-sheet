//! Passwords in the operating system's keychain: Windows Credential Manager, macOS
//! Keychain, or the Secret Service on Linux. If no keychain is available (some minimal
//! Linux setups), they fall back to a file only the current user can read.

use crate::error::AppResult;
use std::collections::HashMap;
use std::path::{Path, PathBuf};

const SERVICE: &str = "SQL Sheet";

pub struct Secrets {
    fallback: PathBuf,
}

impl Secrets {
    pub fn new(dir: &Path) -> Self {
        Secrets { fallback: dir.join("secrets.json") }
    }

    fn key(id: &str, kind: &str) -> String {
        format!("{id}:{kind}")
    }

    fn entry(id: &str, kind: &str) -> Option<keyring::Entry> {
        keyring::Entry::new(SERVICE, &Self::key(id, kind)).ok()
    }

    pub fn get(&self, id: &str, kind: &str) -> Option<String> {
        if let Some(Ok(v)) = Self::entry(id, kind).map(|e| e.get_password()) {
            return Some(v);
        }
        self.read_fallback().get(&Self::key(id, kind)).cloned()
    }

    pub fn set(&self, id: &str, kind: &str, value: &str) -> AppResult<()> {
        if value.is_empty() {
            self.delete(id, kind);
            return Ok(());
        }
        if let Some(e) = Self::entry(id, kind) {
            if e.set_password(value).is_ok() && e.get_password().ok().as_deref() == Some(value) {
                self.remove_fallback(&Self::key(id, kind));
                return Ok(());
            }
        }
        let mut m = self.read_fallback();
        m.insert(Self::key(id, kind), value.into());
        self.write_fallback(&m)
    }

    pub fn delete(&self, id: &str, kind: &str) {
        if let Some(e) = Self::entry(id, kind) {
            let _ = e.delete_credential();
        }
        self.remove_fallback(&Self::key(id, kind));
    }

    fn read_fallback(&self) -> HashMap<String, String> {
        std::fs::read_to_string(&self.fallback).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
    }

    fn remove_fallback(&self, key: &str) {
        let mut m = self.read_fallback();
        if m.remove(key).is_some() {
            let _ = self.write_fallback(&m);
        }
    }

    fn write_fallback(&self, m: &HashMap<String, String>) -> AppResult<()> {
        std::fs::write(&self.fallback, serde_json::to_vec(m).unwrap_or_default())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&self.fallback, std::fs::Permissions::from_mode(0o600));
        }
        Ok(())
    }
}
