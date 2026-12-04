//! SSH tunnel: log in to a server over SSH, then reach the database through it.
//! A local port (127.0.0.1:random) forwards every connection to `db_host:db_port` as seen
//! from the SSH server, so drivers connect to the tunnel exactly as to a normal server.

use crate::drivers::Endpoint;
use crate::error::{AppError, AppResult};
use russh::client::{self, Handle};
use russh::keys::{load_secret_key, HashAlg, PrivateKeyWithHashAlg, PublicKeyOrCertificate};
use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::net::TcpListener;
use tokio::task::JoinHandle;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct SshConfig {
    pub enabled: bool,
    pub host: String,
    pub port: u16,
    pub user: String,
    /// "password" or "key"
    pub auth: String,
    /// Never written to disk; kept in the OS keychain.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub password: String,
    pub key_file: String,
    /// Passphrase of the key file, if it has one. Kept in the OS keychain.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub passphrase: String,
}

/// Remembers the server's key fingerprint seen during the handshake and checks it against
/// the one trusted earlier (trust on first use, like OpenSSH's known_hosts).
struct HostKeyCheck {
    trusted: Option<String>,
    seen: Arc<Mutex<Option<String>>>,
}

impl client::Handler for HostKeyCheck {
    type Error = russh::Error;

    async fn check_server_key(&mut self, key: &PublicKeyOrCertificate) -> Result<bool, Self::Error> {
        let fp = match key {
            PublicKeyOrCertificate::PublicKey { key, .. } => key.fingerprint(HashAlg::Sha256).to_string(),
            PublicKeyOrCertificate::Certificate(c) => c.public_key().fingerprint(HashAlg::Sha256).to_string(),
        };
        let ok = self.trusted.as_deref().map(|t| t == fp).unwrap_or(true);
        *self.seen.lock().unwrap() = Some(fp);
        Ok(ok)
    }
}

pub struct SshTunnel {
    local_port: u16,
    /// The server key fingerprint, to remember for next time.
    pub fingerprint: String,
    session: Arc<Handle<HostKeyCheck>>,
    listener: JoinHandle<()>,
}

impl SshTunnel {
    /// Connects, logs in and starts forwarding. `trusted` is the fingerprint remembered from
    /// an earlier connection to this server, if any.
    pub async fn open(cfg: &SshConfig, db_host: &str, db_port: u16, trusted: Option<String>) -> AppResult<Self> {
        let ssh_host = cfg.host.trim();
        if ssh_host.is_empty() {
            return Err(AppError::msg("Enter the SSH server's host name."));
        }
        let ssh_port = if cfg.port == 0 { 22 } else { cfg.port };
        let config = Arc::new(client::Config {
            inactivity_timeout: None,
            keepalive_interval: Some(Duration::from_secs(30)),
            keepalive_max: 4,
            ..Default::default()
        });
        let seen = Arc::new(Mutex::new(None));
        let check = HostKeyCheck { trusted: trusted.clone(), seen: seen.clone() };
        let connect = client::connect(config, (ssh_host, ssh_port), check);
        let mut session = match tokio::time::timeout(Duration::from_secs(15), connect).await {
            Err(_) => return Err(AppError::msg(format!("SSH server {ssh_host}:{ssh_port} did not answer (timed out)."))),
            Ok(Err(e)) => {
                let fp = seen.lock().unwrap().clone();
                return Err(match (trusted, fp) {
                    (Some(t), Some(f)) if t != f => AppError::msg(format!(
                        "The SSH server's key has changed (expected {t}, got {f}). If the server was reinstalled, \
                         clear its saved key in the connection settings; otherwise someone may be intercepting the connection."
                    )),
                    _ => AppError::msg(format!("Can't reach SSH server {ssh_host}:{ssh_port}: {e}")),
                });
            }
            Ok(Ok(s)) => s,
        };
        let fingerprint = seen.lock().unwrap().clone().unwrap_or_default();

        let user = if cfg.user.trim().is_empty() { "root" } else { cfg.user.trim() };
        let auth = if cfg.auth == "key" {
            let pass = Some(cfg.passphrase.as_str()).filter(|p| !p.is_empty());
            let key = load_secret_key(cfg.key_file.trim(), pass).map_err(|e| {
                AppError::msg(format!("Can't read the SSH key file: {e}. If it has a passphrase, enter it."))
            })?;
            let hash = session.best_supported_rsa_hash().await.ok().flatten().flatten();
            session.authenticate_publickey(user, PrivateKeyWithHashAlg::new(Arc::new(key), hash)).await
        } else {
            session.authenticate_password(user, cfg.password.as_str()).await
        }
        .map_err(|e| AppError::msg(format!("SSH login failed: {e}")))?;
        if !auth.success() {
            return Err(AppError::msg(format!(
                "SSH login refused for user {user}. Check the {}.",
                if cfg.auth == "key" { "key file and that its public key is in authorized_keys" } else { "password" }
            )));
        }

        let session = Arc::new(session);
        let listener = TcpListener::bind(("127.0.0.1", 0)).await?;
        let local_port = listener.local_addr()?.port();
        let (target_host, target_port) = (db_host.to_string(), db_port);
        let s = session.clone();
        let task = tokio::spawn(async move {
            while let Ok((mut socket, peer)) = listener.accept().await {
                let s = s.clone();
                let host = target_host.clone();
                tokio::spawn(async move {
                    let channel = s.channel_open_direct_tcpip(host, target_port as u32, peer.ip().to_string(), peer.port() as u32).await;
                    if let Ok(ch) = channel {
                        let mut stream = ch.into_stream();
                        let _ = tokio::io::copy_bidirectional(&mut socket, &mut stream).await;
                    }
                });
            }
        });

        // check the database is reachable from the SSH server before handing the tunnel over
        let probe = session.channel_open_direct_tcpip(db_host, db_port as u32, "127.0.0.1", local_port as u32).await;
        match probe {
            Ok(ch) => {
                let _ = ch.close().await;
            }
            Err(_) => {
                task.abort();
                return Err(AppError::msg(format!(
                    "Logged in over SSH, but the SSH server can't reach the database at {db_host}:{db_port}. \
                     Usually the database host should be 127.0.0.1 (as seen from the SSH server)."
                )));
            }
        }
        Ok(SshTunnel { local_port, fingerprint, session, listener: task })
    }

    /// Where drivers should connect.
    pub fn endpoint(&self) -> Endpoint {
        Endpoint { host: "127.0.0.1".into(), port: self.local_port }
    }

    pub async fn close(&self) {
        self.listener.abort();
        let _ = self.session.disconnect(russh::Disconnect::ByApplication, "", "en").await;
    }
}
