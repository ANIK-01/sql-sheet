//! Database drivers, one folder each, plus the registry that picks one.
//!
//! To add a database: create `drivers/<name>/` implementing `core::Driver` (and its
//! `Dialect`), then add it to `catalog()` and `connect()` below. Nothing else changes.

pub mod config;
mod errors;
pub mod mysql;
pub mod postgres;
pub mod sqlite;

use crate::core::Driver;
use crate::error::{AppError, AppResult};
pub use config::{ConnectConfig, Endpoint, TlsConfig};
use serde::Serialize;
use std::sync::Arc;

/// Describes a driver to the UI, so the connection form is built from this list.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DriverInfo {
    pub id: &'static str,
    pub label: &'static str,
    /// "server" (host, port, user...) or "file".
    pub kind: &'static str,
    pub default_port: u16,
    pub default_user: &'static str,
    pub supports_ssh: bool,
    pub supports_tls: bool,
    pub file_extensions: Vec<&'static str>,
}

pub fn catalog() -> Vec<DriverInfo> {
    vec![mysql::info(), postgres::info(), sqlite::info()]
}

pub fn info(id: &str) -> AppResult<DriverInfo> {
    catalog().into_iter().find(|d| d.id == id).ok_or_else(|| AppError::msg(format!("Unknown database type: {id}")))
}

/// Opens a connection. `endpoint` is where to connect (the server, or a local SSH tunnel port).
pub async fn connect(cfg: &ConnectConfig, endpoint: Option<Endpoint>) -> AppResult<Arc<dyn Driver>> {
    let server_at = |default_port| endpoint.clone().unwrap_or_else(|| cfg.endpoint(default_port));
    match cfg.driver.as_str() {
        "mysql" => Ok(Arc::new(mysql::MySqlDriver::connect(cfg, server_at(3306)).await?)),
        "postgres" => Ok(Arc::new(postgres::PgDriver::connect(cfg, server_at(5432)).await?)),
        "sqlite" => Ok(Arc::new(sqlite::SqliteDriver::open(&cfg.file, false, false).await?)),
        other => Err(AppError::msg(format!("Unknown database type: {other}"))),
    }
}
