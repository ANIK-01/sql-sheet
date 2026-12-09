//! PostgreSQL servers (local, remote, cloud: AWS RDS, Supabase, Neon, DigitalOcean...).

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
use dialect::PgDialect;
use futures::TryStreamExt;
use sqlx::postgres::{PgConnectOptions, PgConnection, PgPool, PgPoolOptions, PgSslMode};
use sqlx::{Connection as _, Either, Executor};
use std::collections::HashMap;
use std::time::Duration;
use tokio::sync::Mutex;

const BATCH: usize = 5000;

pub fn info() -> DriverInfo {
    DriverInfo {
        id: "postgres",
        label: "PostgreSQL",
        kind: "server",
        default_port: 5432,
        default_user: "postgres",
        supports_ssh: true,
        supports_tls: true,
        file_extensions: vec![],
    }
}

fn ssl_mode(mode: &str) -> PgSslMode {
    match mode {
        "disable" => PgSslMode::Disable,
        "require" => PgSslMode::Require,
        "verify-ca" => PgSslMode::VerifyCa,
        "verify-full" => PgSslMode::VerifyFull,
        _ => PgSslMode::Prefer,
    }
}

pub struct PgDriver {
    base: PgConnectOptions,
    default_db: String,
    pools: Mutex<HashMap<String, PgPool>>,
    cfg: ConnectConfig,
    version: String,
}

fn lit(s: &str) -> String {
    PgDialect.inline_text(s).unwrap_or_default()
}

fn no_params(sql: &str, params: &[Param]) -> AppResult<String> {
    if params.is_empty() {
        Ok(sql.to_string())
    } else {
        Err(AppError::msg("Internal: Postgres statements are built with inline literals."))
    }
}

impl PgDriver {
    pub async fn connect(cfg: &ConnectConfig, at: Endpoint) -> AppResult<Self> {
        let default_db = if cfg.database.trim().is_empty() { "postgres".to_string() } else { cfg.database.trim().to_string() };
        let mut base = PgConnectOptions::new()
            .host(&at.host)
            .port(at.port)
            .username(if cfg.user.is_empty() { "postgres" } else { &cfg.user })
            .ssl_mode(ssl_mode(&cfg.tls.mode))
            .application_name("SQL Sheet");
        if !cfg.password.is_empty() {
            base = base.password(&cfg.password);
        }
        if !cfg.tls.ca_file.trim().is_empty() {
            base = base.ssl_root_cert(cfg.tls.ca_file.trim());
        }
        // one direct attempt first, so errors come back at once
        let mut first = tokio::time::timeout(Duration::from_secs(15), PgConnection::connect_with(&base.clone().database(&default_db)))
            .await
            .map_err(|_| errors::timed_out(&at))?
            .map_err(|e| errors::friendly(e, "PostgreSQL", &at))?;
        let v: String = sqlx::query_scalar("SHOW server_version").fetch_one(&mut first).await.map_err(errors::query)?;
        let _ = first.close().await;
        Ok(PgDriver {
            base,
            default_db,
            pools: Mutex::new(HashMap::new()),
            cfg: cfg.clone(),
            version: format!("PostgreSQL {}", v.split_whitespace().next().unwrap_or(&v)),
        })
    }

    /// One small pool per database, opened the first time that database is used.
    async fn pool(&self, db: Option<&str>) -> PgPool {
        let name = db.filter(|d| !d.is_empty()).unwrap_or(&self.default_db).to_string();
        let mut pools = self.pools.lock().await;
        pools
            .entry(name.clone())
            .or_insert_with(|| {
                PgPoolOptions::new()
                    .max_connections(3)
                    .acquire_timeout(Duration::from_secs(15))
                    .connect_lazy_with(self.base.clone().database(&name))
            })
            .clone()
    }
}

#[async_trait]
impl Driver for PgDriver {
    fn dialect(&self) -> &dyn Dialect {
        &PgDialect
    }

    fn version(&self) -> String {
        self.version.clone()
    }

    async fn databases(&self) -> AppResult<Vec<String>> {
        if !self.cfg.database.trim().is_empty() {
            return Ok(vec![self.default_db.clone()]);
        }
        let r = self
            .fetch(None, "SELECT datname FROM pg_database WHERE NOT datistemplate AND datallowconn ORDER BY datname", &[])
            .await?;
        Ok(r.rows.into_iter().filter_map(|x| x[0].as_str().map(String::from)).collect())
    }

    async fn tables(&self, db: &str) -> AppResult<Vec<TableInfo>> {
        let sql = "SELECT n.nspname, c.relname, c.relkind::text,
                          CASE WHEN c.reltuples < 0 THEN NULL ELSE c.reltuples::bigint END
                     FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                    WHERE c.relkind IN ('r','v','m','p','f')
                      AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%'
                    ORDER BY n.nspname <> 'public', n.nspname, c.relname";
        let r = self.fetch(Some(db), sql, &[]).await?;
        Ok(r.rows
            .into_iter()
            .map(|x| {
                let schema = x[0].as_str().unwrap_or_default().to_string();
                let name = x[1].as_str().unwrap_or_default().to_string();
                let kind = x[2].as_str().unwrap_or_default();
                let is_table = kind == "r" || kind == "p";
                TableInfo {
                    label: if schema == "public" { name.clone() } else { format!("{schema}.{name}") },
                    table: TableRef { db: Some(db.to_string()), schema: Some(schema), name },
                    rows: if is_table { x[3].as_u64() } else { None },
                    approx: true,
                    kind: if kind == "v" || kind == "m" { TableKind::View } else { TableKind::Table },
                }
            })
            .collect())
    }

    async fn columns(&self, t: &TableRef) -> AppResult<Vec<Column>> {
        let sql = format!(
            "SELECT a.attname, format_type(a.atttypid, a.atttypmod), NOT a.attnotnull, pg_get_expr(ad.adbin, ad.adrelid),
                    a.attidentity::text, a.attgenerated::text,
                    EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = a.attrelid AND i.indisprimary AND a.attnum = ANY(i.indkey))
               FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
               LEFT JOIN pg_attrdef ad ON ad.adrelid = a.attrelid AND ad.adnum = a.attnum
              WHERE n.nspname = {} AND c.relname = {} AND a.attnum > 0 AND NOT a.attisdropped
              ORDER BY a.attnum",
            lit(t.schema.as_deref().unwrap_or("public")),
            lit(&t.name)
        );
        Ok(self
            .fetch(t.db.as_deref(), &sql, &[])
            .await?
            .rows
            .into_iter()
            .map(|r| {
                let default = value::opt_text(&r[3]);
                let serial = default.as_deref().is_some_and(|d| d.starts_with("nextval("));
                Column {
                    name: r[0].as_str().unwrap_or_default().to_string(),
                    type_name: r[1].as_str().unwrap_or_default().to_string(),
                    nullable: value::truthy(&r[2]),
                    auto: serial || value::opt_text(&r[4]).is_some() || value::opt_text(&r[5]).is_some(),
                    primary: value::truthy(&r[6]),
                    default,
                }
            })
            .collect())
    }

    async fn fetch(&self, db: Option<&str>, sql: &str, params: &[Param]) -> AppResult<Rows> {
        let sql = no_params(sql, params)?;
        let rows = self.pool(db).await.fetch_all(sqlx::raw_sql(&sql)).await.map_err(errors::query)?;
        Ok(Rows { columns: rows.first().map(convert::columns).unwrap_or_default(), rows: rows.iter().map(convert::row).collect() })
    }

    async fn stream(&self, db: Option<&str>, sql: &str, params: &[Param], tx: RowSender) -> AppResult<Vec<String>> {
        let sql = no_params(sql, params)?;
        let mut conn = self.pool(db).await.acquire().await.map_err(errors::query)?;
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
                                break;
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
                drop(conn.detach());
            }
        });
        Ok(columns)
    }

    async fn run(&self, db: Option<&str>, sql: &str, cap: usize) -> AppResult<QueryOutcome> {
        let pool = self.pool(db).await;
        let mut conn = pool.acquire().await.map_err(errors::query)?;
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
        let head = sql.trim_start().to_ascii_lowercase();
        let is_read = ["select", "with", "values", "table ", "show", "explain"].iter().any(|k| head.starts_with(k));
        if saw_rows || is_read {
            if columns.is_empty() && is_read {
                if let Ok(d) = pool.describe(sql).await {
                    columns = d.columns().iter().map(|c| sqlx::Column::name(c).to_string()).collect();
                }
            }
            Ok(QueryOutcome::Rows { columns, rows, truncated })
        } else {
            Ok(QueryOutcome::Changed { affected, message: format!("{affected} row(s) affected") })
        }
    }

    async fn script(&self, db: Option<&str>) -> AppResult<Box<dyn Script + '_>> {
        let conn = self.pool(db).await.acquire().await.map_err(errors::query)?;
        Ok(Box::new(PgScript { conn }))
    }

    async fn structure(&self, t: &TableRef) -> AppResult<TableStructure> {
        structure::structure(self, t).await
    }

    async fn table_ddl(&self, t: &TableRef) -> AppResult<TableDdl> {
        dump::table_ddl(self, t).await
    }

    async fn schema_objects(&self, db: &str, _tables: &[TableRef], views: &[TableRef], _routines: bool) -> AppResult<Vec<SchemaObject>> {
        dump::schema_objects(self, db, views).await
    }

    async fn release_db(&self, db: &str) {
        let pool = self.pools.lock().await.remove(db);
        if let Some(p) = pool {
            p.close().await;
        }
    }

    async fn close(&self) {
        for (_, p) in self.pools.lock().await.drain() {
            p.close().await;
        }
    }
}

/// A file's statements on one pooled connection (pg_dump sets search_path once at the top).
struct PgScript {
    conn: sqlx::pool::PoolConnection<sqlx::Postgres>,
}

#[async_trait]
impl Script for PgScript {
    async fn exec(&mut self, sql: &str) -> AppResult<u64> {
        let r = (&mut *self.conn).execute(sqlx::raw_sql(sql)).await.map_err(errors::query)?;
        Ok(r.rows_affected())
    }
}
