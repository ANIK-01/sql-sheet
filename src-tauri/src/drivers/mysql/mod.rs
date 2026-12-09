//! MySQL and MariaDB servers (XAMPP, Laragon, WAMP, MAMP, Docker, remote, cloud).

mod alter;
mod convert;
pub mod dialect;
mod dump;
mod structure;

use super::{errors, ConnectConfig, DriverInfo, Endpoint};
use crate::core::value;
use crate::core::{Script, SchemaObject, TableDdl, TableStructure,
    Column, Dialect, Driver, Param, QueryOutcome, RowSender, Rows, TableInfo, TableKind, TableRef,
};
use crate::error::{AppError, AppResult};
use async_trait::async_trait;
use dialect::MySqlDialect;
use futures::TryStreamExt;
use sqlx::mysql::{MySqlConnectOptions, MySqlConnection, MySqlPool, MySqlPoolOptions, MySqlSslMode};
use sqlx::{Connection as _, Either, Executor, Row as _};
use std::time::Duration;

const SYSTEM_DBS: [&str; 4] = ["information_schema", "performance_schema", "mysql", "sys"];
const BATCH: usize = 5000;

pub fn info() -> DriverInfo {
    DriverInfo {
        id: "mysql",
        label: "MySQL / MariaDB",
        kind: "server",
        default_port: 3306,
        default_user: "root",
        supports_ssh: true,
        supports_tls: true,
        file_extensions: vec![],
    }
}

pub struct MySqlDriver {
    pool: MySqlPool,
    cfg: ConnectConfig,
    version: String,
}

fn ssl_mode(mode: &str) -> MySqlSslMode {
    match mode {
        "disable" => MySqlSslMode::Disabled,
        "require" => MySqlSslMode::Required,
        "verify-ca" => MySqlSslMode::VerifyCa,
        "verify-full" => MySqlSslMode::VerifyIdentity,
        _ => MySqlSslMode::Preferred,
    }
}

/// Text-protocol statements (no bound parameters), so values arrive as the server formats them.
fn sql_with(sql: &str, params: &[Param]) -> AppResult<String> {
    if params.is_empty() {
        Ok(sql.to_string())
    } else {
        Err(AppError::msg("Internal: MySQL statements are built with inline literals."))
    }
}

impl MySqlDriver {
    pub async fn connect(cfg: &ConnectConfig, at: Endpoint) -> AppResult<Self> {
        let mut opts = MySqlConnectOptions::new()
            .host(&at.host)
            .port(at.port)
            .username(if cfg.user.is_empty() { "root" } else { &cfg.user })
            .charset("utf8mb4")
            .ssl_mode(ssl_mode(&cfg.tls.mode))
            .timezone(None) // keep the server's own time zone for TIMESTAMP values
            .pipes_as_concat(false);
        if !cfg.password.is_empty() {
            opts = opts.password(&cfg.password); // XAMPP / Laragon root has no password: send none
        }
        if !cfg.tls.ca_file.trim().is_empty() {
            opts = opts.ssl_ca(cfg.tls.ca_file.trim());
        }
        if !cfg.database.trim().is_empty() {
            opts = opts.database(cfg.database.trim());
        }
        // One direct attempt first, so a wrong password or a stopped server is reported at once
        // (a pool would keep retrying until its timeout).
        let first = tokio::time::timeout(Duration::from_secs(15), MySqlConnection::connect_with(&opts))
            .await
            .map_err(|_| errors::timed_out(&at))?
            .map_err(|e| errors::friendly(e, "MySQL", &at))?;
        let pool = MySqlPoolOptions::new()
            .max_connections(4)
            .acquire_timeout(Duration::from_secs(15))
            .connect_lazy_with(opts);
        drop(first);
        let v: String = sqlx::query_scalar("SELECT VERSION()")
            .fetch_one(&pool)
            .await
            .map_err(errors::query)?;
        let product = if v.to_lowercase().contains("mariadb") { "MariaDB" } else { "MySQL" };
        Ok(MySqlDriver {
            pool,
            cfg: cfg.clone(),
            version: format!("{product} {}", v.split('-').next().unwrap_or(&v)),
        })
    }
}

#[async_trait]
impl Driver for MySqlDriver {
    fn dialect(&self) -> &dyn Dialect {
        &MySqlDialect
    }

    fn version(&self) -> String {
        self.version.clone()
    }

    async fn databases(&self) -> AppResult<Vec<String>> {
        if !self.cfg.database.trim().is_empty() {
            return Ok(vec![self.cfg.database.trim().to_string()]);
        }
        let rows = self.fetch(None, "SHOW DATABASES", &[]).await?;
        Ok(rows
            .rows
            .into_iter()
            .filter_map(|r| r.into_iter().next().and_then(|c| c.as_str().map(String::from)))
            .filter(|n| self.cfg.show_system || !SYSTEM_DBS.contains(&n.to_lowercase().as_str()))
            .collect())
    }

    async fn tables(&self, db: &str) -> AppResult<Vec<TableInfo>> {
        let lit = MySqlDialect.inline_text(db).unwrap_or_default();
        let sql = format!(
            "SELECT TABLE_NAME, TABLE_TYPE, TABLE_ROWS FROM information_schema.TABLES WHERE TABLE_SCHEMA = {lit} ORDER BY TABLE_NAME"
        );
        let rows = self.fetch(None, &sql, &[]).await?;
        Ok(rows
            .rows
            .into_iter()
            .map(|r| {
                let name = r[0].as_str().unwrap_or_default().to_string();
                let view = r[1].as_str().map(|t| t.contains("VIEW")).unwrap_or(false);
                TableInfo {
                    label: name.clone(),
                    table: TableRef { db: Some(db.to_string()), schema: None, name },
                    rows: r[2].as_u64(),
                    approx: true,
                    kind: if view { TableKind::View } else { TableKind::Table },
                }
            })
            .collect())
    }

    async fn columns(&self, t: &TableRef) -> AppResult<Vec<Column>> {
        let db = MySqlDialect.inline_text(t.db.as_deref().unwrap_or_default()).unwrap_or_default();
        let name = MySqlDialect.inline_text(&t.name).unwrap_or_default();
        let sql = format!(
            "SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT, EXTRA, COLUMN_KEY FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = {db} AND TABLE_NAME = {name} ORDER BY ORDINAL_POSITION"
        );
        Ok(self
            .fetch(None, &sql, &[])
            .await?
            .rows
            .into_iter()
            .map(|r| {
                let extra = value::to_text(&r[4]).to_ascii_lowercase();
                Column {
                    name: r[0].as_str().unwrap_or_default().to_string(),
                    type_name: r[1].as_str().unwrap_or_default().to_string(),
                    nullable: value::to_text(&r[2]).eq_ignore_ascii_case("YES"),
                    // MariaDB shows "NULL" for "no default"
                    default: value::opt_text(&r[3]).filter(|d| d != "NULL"),
                    auto: extra.contains("auto_increment") || extra.contains("virtual generated") || extra.contains("stored generated"),
                    primary: value::to_text(&r[5]).eq_ignore_ascii_case("PRI"),
                }
            })
            .collect())
    }

    async fn fetch(&self, _db: Option<&str>, sql: &str, params: &[Param]) -> AppResult<Rows> {
        let sql = sql_with(sql, params)?;
        let rows = self.pool.fetch_all(sqlx::raw_sql(&sql)).await.map_err(errors::query)?;
        Ok(Rows { columns: rows.first().map(convert::columns).unwrap_or_default(), rows: rows.iter().map(convert::row).collect() })
    }

    async fn stream(&self, _db: Option<&str>, sql: &str, params: &[Param], tx: RowSender) -> AppResult<Vec<String>> {
        let sql = sql_with(sql, params)?;
        let mut conn = self.pool.acquire().await.map_err(errors::query)?;
        // column names come from a quick prepare, so an empty table still exports its header
        let described = conn.describe(&sql).await.map_err(errors::query)?;
        let columns: Vec<String> = described.columns().iter().map(|c| sqlx::Column::name(c).to_string()).collect();
        tokio::spawn(async move {
            let mut finished = false;
            {
                let mut s = conn.fetch(sqlx::raw_sql(&sql));
                let mut batch = Vec::with_capacity(BATCH);
                loop {
                    match s.try_next().await {
                        Ok(Some(r)) => {
                            batch.push(convert::row(&r));
                            if batch.len() >= BATCH && tx.send(std::mem::take(&mut batch)).await.is_err() {
                                break; // reader stopped early
                            }
                        }
                        Ok(None) => {
                            if !batch.is_empty() {
                                let _ = tx.send(batch).await;
                            }
                            finished = true;
                            break;
                        }
                        Err(_) => break,
                    }
                }
            }
            if !finished {
                drop(conn.detach()); // a half-read result can't be reused: close this connection
            }
        });
        Ok(columns)
    }

    async fn run(&self, db: Option<&str>, sql: &str, cap: usize) -> AppResult<QueryOutcome> {
        let mut conn = self.pool.acquire().await.map_err(errors::query)?;
        if let Some(db) = db.filter(|d| !d.is_empty()) {
            conn.execute(sqlx::raw_sql(&format!("USE {}", MySqlDialect.quote(db)))).await.map_err(errors::query)?;
        }
        let (mut columns, mut rows, mut affected, mut truncated, mut saw_rows) = (Vec::new(), Vec::new(), 0u64, false, false);
        {
            let mut s = conn.fetch_many(sqlx::raw_sql(sql));
            loop {
                match s.try_next().await.map_err(errors::query)? {
                    Some(Either::Left(done)) => affected += done.rows_affected(),
                    Some(Either::Right(r)) => {
                        saw_rows = true;
                        if columns.is_empty() {
                            columns = convert::columns(&r);
                        }
                        if rows.len() >= cap {
                            truncated = true;
                            break;
                        }
                        rows.push(convert::row(&r));
                    }
                    None => break,
                }
            }
        }
        if truncated {
            drop(conn.detach());
        }
        let is_read = {
            let head = sql.trim_start().to_ascii_lowercase();
            ["select", "show", "describe", "desc ", "explain", "with", "values", "table "].iter().any(|k| head.starts_with(k))
        };
        if saw_rows || is_read {
            if columns.is_empty() && is_read {
                if let Ok(d) = self.pool.describe(sql).await {
                    columns = d.columns().iter().map(|c| sqlx::Column::name(c).to_string()).collect();
                }
            }
            Ok(QueryOutcome::Rows { columns, rows, truncated })
        } else {
            Ok(QueryOutcome::Changed { affected, message: format!("{affected} row(s) affected") })
        }
    }

    async fn script(&self, db: Option<&str>) -> AppResult<Box<dyn Script + '_>> {
        let mut conn = self.pool.acquire().await.map_err(errors::query)?;
        if let Some(db) = db.filter(|d| !d.is_empty()) {
            conn.execute(sqlx::raw_sql(&format!("USE {}", MySqlDialect.quote(db)))).await.map_err(errors::query)?;
        }
        Ok(Box::new(MySqlScript { conn }))
    }

    async fn structure(&self, t: &TableRef) -> AppResult<TableStructure> {
        structure::structure(self, t).await
    }

    async fn table_ddl(&self, t: &TableRef) -> AppResult<TableDdl> {
        dump::table_ddl(self, t).await
    }

    async fn schema_objects(&self, db: &str, tables: &[TableRef], views: &[TableRef], routines: bool) -> AppResult<Vec<SchemaObject>> {
        dump::schema_objects(self, db, tables, views, routines).await
    }

    async fn close(&self) {
        self.pool.close().await;
    }
}

#[allow(dead_code)]
fn _row_trait_in_scope(r: &sqlx::mysql::MySqlRow) -> usize {
    r.len()
}

/// A file's statements on one pooled connection; it goes back to the pool afterwards.
struct MySqlScript {
    conn: sqlx::pool::PoolConnection<sqlx::MySql>,
}

#[async_trait]
impl Script for MySqlScript {
    async fn exec(&mut self, sql: &str) -> AppResult<u64> {
        let r = (&mut *self.conn).execute(sqlx::raw_sql(sql)).await.map_err(errors::query)?;
        Ok(r.rows_affected())
    }
}
