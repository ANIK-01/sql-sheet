//! SQLite 3 files (.db, .sqlite, .sqlite3, .db3), read straight from disk with the SQLite
//! engine built into the app. Only the rows on screen are read, so any file size works.
//! Also used for the temporary copy that .sql, CSV and XLSX files are imported into.

mod alter;
mod convert;
pub mod dialect;
mod dump;
mod structure;

use super::DriverInfo;
use crate::core::{Script, SchemaObject, TableDdl, TableStructure,
    Column, Dialect, Driver, Param, QueryOutcome, RowSender, Rows, TableInfo, TableKind, TableRef,
};
use crate::error::{AppError, AppResult};
use async_trait::async_trait;
use dialect::SqliteDialect;
use rusqlite::{Connection, OpenFlags};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

/// Table written by the importer with row counts and original column types.
pub const META_TABLE: &str = "__sqlsheet_meta";
/// Above this size, sidebar row counts are skipped (they would need a full scan).
const BIG_FILE: u64 = 300 * 1024 * 1024;
const BATCH: usize = 5000;

pub fn info() -> DriverInfo {
    DriverInfo {
        id: "sqlite",
        label: "SQLite file",
        kind: "file",
        default_port: 0,
        default_user: "",
        supports_ssh: false,
        supports_tls: false,
        file_extensions: vec!["db", "sqlite", "sqlite3", "db3", "s3db", "sl3"],
    }
}

impl From<rusqlite::Error> for AppError {
    fn from(e: rusqlite::Error) -> Self {
        AppError::msg(e.to_string())
    }
}

pub fn is_sqlite_file(path: &Path) -> bool {
    use std::io::Read;
    let mut head = [0u8; 16];
    std::fs::File::open(path).and_then(|mut f| f.read_exact(&mut head)).is_ok() && &head == b"SQLite format 3\0"
}

pub struct SqliteDriver {
    path: PathBuf,
    conn: Arc<Mutex<Option<Connection>>>,
    readonly: bool,
    /// A temporary import copy, deleted on close.
    temp: bool,
    version: String,
    size: u64,
    /// table -> rowids run 1..n with no gaps (enables instant deep paging)
    contiguous: Mutex<HashMap<String, bool>>,
    /// Set once data is changed, so import-time counts are no longer trusted.
    changed: std::sync::atomic::AtomicBool,
    /// One clone per export still reading the file (Windows can't delete open files).
    readers: Arc<()>,
}

impl SqliteDriver {
    pub async fn open(file: &str, readonly: bool, temp: bool) -> AppResult<Self> {
        let path = PathBuf::from(file);
        if !path.is_file() {
            return Err(AppError::msg(format!("File not found: {file}")));
        }
        if !is_sqlite_file(&path) {
            return Err(AppError::msg("This file is not a SQLite 3 database."));
        }
        let p = path.clone();
        let (conn, ro) = tokio::task::spawn_blocking(move || -> AppResult<(Connection, bool)> {
            let rw = OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_URI | OpenFlags::SQLITE_OPEN_NO_MUTEX;
            let ro = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI | OpenFlags::SQLITE_OPEN_NO_MUTEX;
            if !readonly {
                if let Ok(c) = Connection::open_with_flags(&p, rw) {
                    return Ok((c, false));
                }
            }
            Ok((Connection::open_with_flags(&p, ro)?, true))
        })
        .await
        .map_err(|e| AppError::msg(e.to_string()))??;
        conn.pragma_update(None, "cache_size", -65536)?; // 64 MB page cache
        let v: String = conn.query_row("select sqlite_version()", [], |r| r.get(0))?;
        let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        Ok(SqliteDriver {
            path,
            conn: Arc::new(Mutex::new(Some(conn))),
            readonly: ro,
            temp,
            version: format!("SQLite {v}{}", if ro { " · read-only" } else { "" }),
            size,
            contiguous: Mutex::new(HashMap::new()),
            changed: Default::default(),
            readers: Arc::new(()),
        })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Runs work on the connection in a blocking thread.
    async fn with<T: Send + 'static>(
        &self,
        f: impl FnOnce(&Connection) -> AppResult<T> + Send + 'static,
    ) -> AppResult<T> {
        let conn = self.conn.clone();
        tokio::task::spawn_blocking(move || {
            let guard = conn.lock().map_err(|_| AppError::msg("Database is busy."))?;
            let c = guard.as_ref().ok_or_else(|| AppError::msg("This file is closed."))?;
            f(c)
        })
        .await
        .map_err(|e| AppError::msg(e.to_string()))?
    }

    fn has_meta(c: &Connection) -> bool {
        c.query_row("select 1 from sqlite_master where type='table' and name=?1", [META_TABLE], |_| Ok(()))
            .is_ok()
    }
}

fn read_rows(c: &Connection, sql: &str, params: &[Param]) -> AppResult<Rows> {
    let mut st = c.prepare(sql)?;
    let columns: Vec<String> = st.column_names().iter().map(|s| s.to_string()).collect();
    let n = columns.len();
    let mut out = Vec::new();
    let mut rows = st.query(convert::params(params).as_slice())?;
    while let Some(r) = rows.next()? {
        out.push((0..n).map(|i| r.get_ref(i).map(convert::cell).unwrap_or_default()).collect());
    }
    Ok(Rows { columns, rows: out })
}

#[async_trait]
impl Driver for SqliteDriver {
    fn dialect(&self) -> &dyn Dialect {
        &SqliteDialect
    }

    fn version(&self) -> String {
        self.version.clone()
    }

    fn flat(&self) -> bool {
        true
    }

    async fn databases(&self) -> AppResult<Vec<String>> {
        Ok(vec!["main".into()])
    }

    async fn tables(&self, _db: &str) -> AppResult<Vec<TableInfo>> {
        let size = self.size;
        let trust_meta = !self.changed.load(std::sync::atomic::Ordering::Relaxed);
        self.with(move |c| {
            let mut st = c.prepare(
                "SELECT name, type FROM sqlite_master WHERE type IN ('table','view')
                 AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '__sqlsheet%' ORDER BY name",
            )?;
            let list: Vec<(String, String)> =
                st.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<Result<_, _>>()?;
            let mut known: HashMap<String, u64> = HashMap::new();
            if trust_meta && SqliteDriver::has_meta(c) {
                let mut m = c.prepare(&format!("SELECT tbl, rows FROM {META_TABLE} WHERE col IS NULL"))?;
                for r in m.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))? {
                    let (t, n) = r?;
                    known.insert(t, n as u64);
                }
            }
            let mut stats: HashMap<String, u64> = HashMap::new();
            if let Ok(mut s) = c.prepare("SELECT tbl, stat FROM sqlite_stat1 WHERE idx IS NULL OR idx = tbl") {
                if let Ok(it) = s.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))) {
                    for (t, stat) in it.flatten() {
                        if let Some(n) = stat.split(' ').next().and_then(|x| x.parse().ok()) {
                            stats.insert(t, n);
                        }
                    }
                }
            }
            Ok(list
                .into_iter()
                .map(|(name, kind)| {
                    let is_table = kind == "table";
                    let (rows, approx) = if let Some(n) = known.get(&name) {
                        (Some(*n), false)
                    } else if is_table && size < BIG_FILE {
                        let q = format!("SELECT COUNT(*) FROM {}", SqliteDialect.quote(&name));
                        (c.query_row(&q, [], |r| r.get::<_, i64>(0)).ok().map(|n| n as u64), false)
                    } else if let Some(n) = stats.get(&name) {
                        (Some(*n), true)
                    } else {
                        (None, false)
                    };
                    TableInfo {
                        label: name.clone(),
                        table: TableRef { db: None, schema: None, name },
                        rows,
                        approx,
                        kind: if is_table { TableKind::Table } else { TableKind::View },
                    }
                })
                .collect())
        })
        .await
    }

    async fn columns(&self, table: &TableRef) -> AppResult<Vec<Column>> {
        let name = table.name.clone();
        self.with(move |c| {
            let mut st = c.prepare(&format!("PRAGMA table_info({})", SqliteDialect.quote(&name)))?;
            let rows: Vec<(Column, i64)> = st
                .query_map([], |r| {
                    let pk: i64 = r.get(5)?;
                    let col = Column {
                        name: r.get(1)?,
                        type_name: r.get::<_, String>(2)?,
                        nullable: r.get::<_, i64>(3)? == 0 && pk == 0,
                        default: r.get::<_, Option<String>>(4)?,
                        auto: false,
                        primary: pk > 0,
                    };
                    Ok((col, pk))
                })?
                .collect::<Result<_, _>>()?;
            // a single INTEGER PRIMARY KEY is the rowid: SQLite numbers it when left out
            let pks: Vec<usize> = rows.iter().enumerate().filter(|(_, (_, pk))| *pk > 0).map(|(i, _)| i).collect();
            let mut cols: Vec<Column> = rows.into_iter().map(|(c, _)| c).collect();
            if let [i] = pks.as_slice() {
                if cols[*i].type_name.eq_ignore_ascii_case("INTEGER") {
                    cols[*i].auto = true;
                }
            }
            if SqliteDriver::has_meta(c) {
                let mut m = c.prepare(&format!("SELECT col, type FROM {META_TABLE} WHERE tbl = ?1 AND col IS NOT NULL"))?;
                let types: HashMap<String, String> = m
                    .query_map([&name], |r| Ok((r.get(0)?, r.get(1)?)))?
                    .collect::<Result<_, _>>()?;
                for col in &mut cols {
                    if let Some(t) = types.get(&col.name).filter(|t| !t.is_empty()) {
                        col.type_name = t.clone();
                    }
                }
            }
            Ok(cols)
        })
        .await
    }

    async fn fetch(&self, _db: Option<&str>, sql: &str, params: &[Param]) -> AppResult<Rows> {
        let (sql, params) = (sql.to_string(), params.to_vec());
        self.with(move |c| read_rows(c, &sql, &params)).await
    }

    /// Uses a second, read-only connection so browsing keeps working during an export.
    async fn stream(&self, _db: Option<&str>, sql: &str, params: &[Param], tx: RowSender) -> AppResult<Vec<String>> {
        let (path, sql, params) = (self.path.clone(), sql.to_string(), params.to_vec());
        let (col_tx, col_rx) = tokio::sync::oneshot::channel();
        let reading = self.readers.clone();
        let job = tokio::task::spawn_blocking(move || -> AppResult<()> {
            let _reading = reading;
            let c = Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
            let mut st = c.prepare(&sql)?;
            let columns: Vec<String> = st.column_names().iter().map(|s| s.to_string()).collect();
            let n = columns.len();
            let _ = col_tx.send(columns);
            let mut rows = st.query(convert::params(&params).as_slice())?;
            let mut batch = Vec::with_capacity(BATCH);
            while let Some(r) = rows.next()? {
                batch.push((0..n).map(|i| r.get_ref(i).map(convert::cell).unwrap_or_default()).collect());
                if batch.len() >= BATCH && tx.blocking_send(std::mem::take(&mut batch)).is_err() {
                    return Ok(()); // reader stopped
                }
            }
            if !batch.is_empty() {
                let _ = tx.blocking_send(batch);
            }
            Ok(())
        });
        match col_rx.await {
            Ok(cols) => {
                tokio::spawn(async move {
                    let _ = job.await;
                });
                Ok(cols)
            }
            Err(_) => Err(job.await.map_err(|e| AppError::msg(e.to_string()))?.err().unwrap_or_else(|| AppError::msg("Query failed."))),
        }
    }

    async fn script(&self, _db: Option<&str>) -> AppResult<Box<dyn Script + '_>> {
        Ok(Box::new(SqliteScript { d: self }))
    }

    async fn run(&self, _db: Option<&str>, sql: &str, cap: usize) -> AppResult<QueryOutcome> {
        let sql = sql.to_string();
        let out = self
            .with(move |c| {
                let mut st = match c.prepare(&sql) {
                    Ok(st) => st,
                    Err(rusqlite::Error::MultipleStatement) => {
                        c.execute_batch(&sql)?;
                        return Ok(QueryOutcome::Changed { affected: c.changes(), message: "Done".into() });
                    }
                    Err(e) => return Err(e.into()),
                };
                if st.column_count() > 0 {
                    let columns: Vec<String> = st.column_names().iter().map(|s| s.to_string()).collect();
                    let n = columns.len();
                    let mut rows = st.query([])?;
                    let (mut out, mut truncated) = (Vec::new(), false);
                    while let Some(r) = rows.next()? {
                        if out.len() >= cap {
                            truncated = true;
                            break;
                        }
                        out.push((0..n).map(|i| r.get_ref(i).map(convert::cell).unwrap_or_default()).collect());
                    }
                    Ok(QueryOutcome::Rows { columns, rows: out, truncated })
                } else {
                    let n = st.execute([])? as u64;
                    Ok(QueryOutcome::Changed { affected: n, message: format!("{n} row(s) affected") })
                }
            })
            .await?;
        if let QueryOutcome::Changed { .. } = out {
            self.changed.store(true, std::sync::atomic::Ordering::Relaxed);
            self.contiguous.lock().map(|mut m| m.clear()).ok();
        }
        Ok(out)
    }

    async fn known_count(&self, table: &TableRef) -> Option<u64> {
        if self.changed.load(std::sync::atomic::Ordering::Relaxed) {
            return None;
        }
        let name = table.name.clone();
        self.with(move |c| {
            if !SqliteDriver::has_meta(c) {
                return Ok(None);
            }
            Ok(c.query_row(&format!("SELECT rows FROM {META_TABLE} WHERE tbl = ?1 AND col IS NULL"), [&name], |r| r.get::<_, i64>(0))
                .ok()
                .map(|n| n as u64))
        })
        .await
        .ok()
        .flatten()
    }

    /// When rowids run 1..total with no gaps, page N starts right after rowid N*size.
    async fn seek_page(&self, table: &TableRef, offset: u64, limit: u64, total: u64) -> AppResult<Option<Rows>> {
        if offset < 5000 {
            return Ok(None);
        }
        let name = table.name.clone();
        let cached = self.contiguous.lock().ok().and_then(|m| m.get(&name).copied());
        let contiguous = match cached {
            Some(v) => v,
            None => {
                let n = name.clone();
                // two separate queries: SQLite answers a lone MIN or MAX on rowid instantly
                let ok = self
                    .with(move |c| {
                        let q = SqliteDialect.quote(&n);
                        let lo: Option<i64> = c.query_row(&format!("SELECT MIN(rowid) FROM {q}"), [], |r| r.get(0)).ok();
                        let hi: Option<i64> = c.query_row(&format!("SELECT MAX(rowid) FROM {q}"), [], |r| r.get(0)).ok();
                        Ok(lo == Some(1) && hi == Some(total as i64))
                    })
                    .await
                    .unwrap_or(false);
                if let Ok(mut m) = self.contiguous.lock() {
                    m.insert(name.clone(), ok);
                }
                ok
            }
        };
        if !contiguous {
            return Ok(None);
        }
        let sql = format!("SELECT * FROM {} WHERE rowid > {offset} ORDER BY rowid LIMIT {}", SqliteDialect.quote(&name), limit.max(1));
        self.with(move |c| read_rows(c, &sql, &[])).await.map(Some)
    }

    async fn structure(&self, t: &TableRef) -> AppResult<TableStructure> {
        structure::structure(self, t).await
    }

    async fn table_ddl(&self, t: &TableRef) -> AppResult<TableDdl> {
        dump::table_ddl(self, t).await
    }

    async fn schema_objects(&self, _db: &str, tables: &[TableRef], views: &[TableRef], _routines: bool) -> AppResult<Vec<SchemaObject>> {
        dump::schema_objects(self, tables, views).await
    }

    async fn close(&self) {
        if let Ok(mut g) = self.conn.lock() {
            g.take(); // closes the connection
        }
        // let exports still reading the file finish (up to 3 s), so it can be deleted
        for _ in 0..30 {
            if Arc::strong_count(&self.readers) == 1 {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        if self.temp {
            for ext in ["", "-wal", "-shm", "-journal"] {
                let _ = std::fs::remove_file(format!("{}{ext}", self.path.display()));
            }
            if let Some(dir) = self.path.parent() {
                if dir.file_name().map(|n| n == ".sql-sheet-temp").unwrap_or(false) {
                    let _ = std::fs::remove_dir(dir); // only if empty
                }
            }
        }
    }
}

impl SqliteDriver {
    pub fn is_readonly(&self) -> bool {
        self.readonly
    }
}

/// SQLite already uses one connection for changes.
struct SqliteScript<'a> {
    d: &'a SqliteDriver,
}

#[async_trait]
impl Script for SqliteScript<'_> {
    async fn exec(&mut self, sql: &str) -> AppResult<u64> {
        let sql = sql.to_string();
        self.d
            .with(move |c| {
                c.execute_batch(&sql)?;
                Ok(c.changes())
            })
            .await
    }
}
