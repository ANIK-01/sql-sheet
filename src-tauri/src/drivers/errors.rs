//! Turns connection errors from the server drivers into messages people can act on.

use super::Endpoint;
use crate::error::AppError;

pub fn friendly(e: sqlx::Error, product: &str, at: &Endpoint) -> AppError {
    let where_ = format!("{}:{}", at.host, at.port);
    match &e {
        sqlx::Error::Io(io) => match io.kind() {
            std::io::ErrorKind::ConnectionRefused => AppError::msg(format!(
                "Can't reach {product} at {where_}. Check that the server is running (XAMPP, Laragon, service...) and the port is right."
            )),
            std::io::ErrorKind::TimedOut => AppError::msg(format!(
                "Connecting to {where_} timed out. The server may be behind a firewall: try an SSH tunnel."
            )),
            _ => AppError::msg(format!("Can't reach {product} at {where_}: {io}")),
        },
        sqlx::Error::PoolTimedOut => AppError::msg(format!(
            "Connecting to {where_} timed out. Check the host name, your network, or use an SSH tunnel."
        )),
        sqlx::Error::Tls(t) => AppError::msg(format!("Secure (TLS) connection failed: {t}. Try another SSL mode.")),
        sqlx::Error::Database(db) => {
            let code = db.code().map(|c| c.to_string()).unwrap_or_default();
            match code.as_str() {
                "28000" | "28P01" => AppError::msg(format!("Wrong user name or password. Server says: {}", db.message())),
                "42000" if db.message().contains("Unknown database") => AppError::msg("That database does not exist on the server."),
                "3D000" => AppError::msg("That database does not exist on the server."),
                _ => AppError::msg(db.message().to_string()),
            }
        }
        _ => AppError::msg(e.to_string()),
    }
}

pub fn timed_out(at: &Endpoint) -> AppError {
    AppError::msg(format!(
        "Connecting to {}:{} timed out. Check the host name, your network, or use an SSH tunnel.",
        at.host, at.port
    ))
}

/// Errors from queries the user runs: the server's own message is the most useful.
pub fn query(e: sqlx::Error) -> AppError {
    match e {
        sqlx::Error::Database(db) => {
            // Postgres says where in the text it stopped; the editor marks that spot
            let at = db.try_downcast_ref::<sqlx::postgres::PgDatabaseError>().and_then(|p| match p.position() {
                Some(sqlx::postgres::PgErrorPosition::Original(n)) => Some(n),
                _ => None,
            });
            match at {
                Some(n) => AppError::msg(format!("{} (at character {n})", db.message())),
                None => AppError::msg(db.message().to_string()),
            }
        }
        other => AppError::msg(other.to_string()),
    }
}
