use super::State;
use crate::drivers::{self, ConnectConfig, DriverInfo};
use crate::error::AppResult;
use crate::services::connect;
use crate::session::SourceInfo;
use crate::store::SavedConnection;

#[tauri::command]
pub fn driver_catalog() -> Vec<DriverInfo> {
    drivers::catalog()
}

#[tauri::command]
pub fn saved_connections(app: State<'_>) -> Vec<SavedConnection> {
    app.store.connections()
}

/// `keep_secrets`: empty password fields keep the stored passwords (editing a connection).
#[tauri::command]
pub fn save_connection(app: State<'_>, config: ConnectConfig, keep_secrets: bool) -> AppResult<String> {
    app.store.save_connection(config, keep_secrets)
}

#[tauri::command]
pub fn delete_connection(app: State<'_>, id: String) -> AppResult<()> {
    app.store.delete_connection(&id)
}

/// Fills in stored passwords when testing an edited, saved connection.
fn with_secrets(app: &State<'_>, mut config: ConnectConfig, keep_secrets: bool) -> ConnectConfig {
    if keep_secrets && !config.id.is_empty() {
        if let Ok(saved) = app.store.connection(&config.id) {
            if config.password.is_empty() {
                config.password = saved.password;
            }
            if config.ssh.password.is_empty() {
                config.ssh.password = saved.ssh.password;
            }
            if config.ssh.passphrase.is_empty() {
                config.ssh.passphrase = saved.ssh.passphrase;
            }
        }
    }
    config
}

#[tauri::command]
pub async fn test_connection(app: State<'_>, config: ConnectConfig, keep_secrets: bool) -> AppResult<String> {
    let cfg = with_secrets(&app, config, keep_secrets);
    connect::test(&app, &cfg).await
}

#[tauri::command]
pub async fn open_connection(app: State<'_>, saved_id: String) -> AppResult<SourceInfo> {
    let cfg = app.store.connection(&saved_id)?;
    connect::open_server(&app, cfg).await
}

#[tauri::command]
pub async fn close_source(app: State<'_>, source_id: String) -> AppResult<()> {
    connect::close(&app, &source_id).await;
    Ok(())
}

/// After a server was reinstalled, its SSH key changes; this forgets the old one.
#[tauri::command]
pub fn forget_ssh_host(app: State<'_>, host_port: String) -> AppResult<()> {
    app.store.forget_host(&host_port)
}
