//! Connection settings shared by every driver, the saved-connections store and the UI.

use serde::{Deserialize, Serialize};

/// TLS / SSL for server connections. Modes follow the usual libpq / MySQL names.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TlsConfig {
    /// "disable" | "prefer" | "require" | "verify-ca" | "verify-full"
    pub mode: String,
    /// CA certificate file, for "verify-ca" / "verify-full" with a private CA (e.g. AWS RDS bundle).
    pub ca_file: String,
}

impl Default for TlsConfig {
    fn default() -> Self {
        TlsConfig { mode: "prefer".into(), ca_file: String::new() }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ConnectConfig {
    /// Saved connection id (empty for a one-off connection).
    pub id: String,
    pub name: String,
    /// Driver id from the registry: "mysql", "postgres", "sqlite"...
    pub driver: String,
    pub host: String,
    pub port: u16,
    pub user: String,
    /// Never written to disk; kept in the OS keychain.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub password: String,
    /// Optional: only this database. Empty shows all databases.
    pub database: String,
    /// File path for file-based drivers.
    pub file: String,
    /// Show MySQL's own databases (mysql, sys...).
    pub show_system: bool,
    pub tls: TlsConfig,
    /// Optional SSH tunnel to reach a server that isn't open to the internet.
    pub ssh: crate::net::SshConfig,
    /// Colour that marks this connection's tabs and sidebar entry: "red", "green"... Empty: none.
    pub color: String,
}

/// Where a server driver actually connects. Usually host:port from the config; with an
/// SSH tunnel it is a local port that forwards to the server.
#[derive(Debug, Clone)]
pub struct Endpoint {
    pub host: String,
    pub port: u16,
}

impl ConnectConfig {
    pub fn endpoint(&self, default_port: u16) -> Endpoint {
        Endpoint {
            host: if self.host.trim().is_empty() { "127.0.0.1".into() } else { self.host.trim().into() },
            port: if self.port == 0 { default_port } else { self.port },
        }
    }
}
