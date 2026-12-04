use super::App;
use crate::drivers::{self, ConnectConfig};
use crate::core::Driver as _;
use crate::drivers::sqlite::SqliteDriver;
use crate::error::{AppError, AppResult};
use crate::files::{self, FileKind, Progress};
use crate::net::SshTunnel;
use crate::session::{Source, SourceInfo};
use std::path::Path;
use std::sync::Arc;

/// Opens the SSH tunnel if the connection uses one. Remembers the server's key the first
/// time and refuses if it changes later.
async fn tunnel(app: &App, cfg: &ConnectConfig) -> AppResult<Option<SshTunnel>> {
    if !cfg.ssh.enabled {
        return Ok(None);
    }
    let info = drivers::info(&cfg.driver)?;
    let at = cfg.endpoint(info.default_port);
    let key = format!("{}:{}", cfg.ssh.host.trim(), if cfg.ssh.port == 0 { 22 } else { cfg.ssh.port });
    let trusted = app.store.known_host(&key);
    let t = SshTunnel::open(&cfg.ssh, &at.host, at.port, trusted.clone()).await?;
    if trusted.is_none() && !t.fingerprint.is_empty() {
        app.store.remember_host(&key, &t.fingerprint)?;
    }
    Ok(Some(t))
}

async fn connect_server(app: &App, cfg: &ConnectConfig) -> AppResult<(Arc<dyn crate::core::Driver>, Option<SshTunnel>)> {
    let t = tunnel(app, cfg).await?;
    let endpoint = t.as_ref().map(|t| t.endpoint());
    match drivers::connect(cfg, endpoint).await {
        Ok(d) => Ok((d, t)),
        Err(e) => {
            if let Some(t) = t {
                t.close().await;
            }
            Err(e)
        }
    }
}

/// Tries a connection and closes it again. Returns the server version.
pub async fn test(app: &App, cfg: &ConnectConfig) -> AppResult<String> {
    let (d, t) = connect_server(app, cfg).await?;
    let v = d.version();
    d.close().await;
    if let Some(t) = t {
        t.close().await;
    }
    Ok(v)
}

pub async fn open_server(app: &App, cfg: ConnectConfig) -> AppResult<SourceInfo> {
    let (driver, t) = connect_server(app, &cfg).await?;
    let label = if cfg.name.trim().is_empty() {
        format!("{}@{}", cfg.user, if cfg.host.is_empty() { "127.0.0.1" } else { &cfg.host })
    } else {
        cfg.name.trim().to_string()
    };
    let info = SourceInfo {
        id: app.sessions.next_id("s"),
        label,
        kind: "server".into(),
        driver: cfg.driver.clone(),
        version: driver.version(),
        flat: driver.flat(),
        file: None,
        saved_id: Some(cfg.id.clone()).filter(|s| !s.is_empty()),
        note: String::new(),
        temporary_copy: false,
        via_ssh: t.is_some(),
    };
    Ok(app.sessions.add(Source::new(info, driver, t)))
}

/// Opens a SQLite file directly, or imports a .sql / CSV / XLSX file into a temporary copy.
pub async fn open_file(
    app: &App,
    path: &str,
    import_id: &str,
    report: impl Fn(Progress) + Send + Sync + 'static,
) -> AppResult<SourceInfo> {
    let p = Path::new(path).to_path_buf();
    if !p.is_file() {
        return Err(AppError::msg(format!("File not found: {path}")));
    }
    let kind = files::detect(&p)?;
    let label = p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| path.to_string());
    let (driver, version, note, temp) = if kind == FileKind::Sqlite {
        let d = SqliteDriver::open(path, false, false).await?;
        let v = d.version();
        (d, v, String::new(), false)
    } else {
        let cancel = app.sessions.start_import(import_id);
        let root = app.temp_root();
        let src = p.clone();
        let job = tokio::task::spawn_blocking(move || files::import(&src, kind, &root, &report, cancel)).await;
        app.sessions.end_import(import_id);
        let (copy, version, note) = job.map_err(|e| AppError::msg(e.to_string()))??;
        (SqliteDriver::open(copy.to_str().unwrap_or_default(), false, true).await?, version, note, true)
    };
    let kind_name = serde_json::to_value(kind).ok().and_then(|v| v.as_str().map(String::from)).unwrap_or_default();
    app.store.add_recent(path, &kind_name)?;
    let info = SourceInfo {
        id: app.sessions.next_id("s"),
        label,
        kind: "file".into(),
        driver: kind_name,
        version,
        flat: true,
        file: Some(path.to_string()),
        saved_id: None,
        note,
        temporary_copy: temp,
        via_ssh: false,
    };
    Ok(app.sessions.add(Source::new(info, Arc::new(driver), None)))
}

pub async fn close(app: &App, id: &str) {
    if let Some(s) = app.sessions.remove(id) {
        s.close().await;
    }
}

pub async fn close_all(app: &App) {
    app.sessions.cancel_all_imports();
    for s in app.sessions.all() {
        s.close().await;
    }
}
