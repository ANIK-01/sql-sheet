//! Runs a .sql file against a database: every statement, in order, on one connection
//! (like `mysql db < file.sql` or `psql -f file.sql`). The file is read in pieces, so
//! dumps of any size work. Postgres COPY … FROM stdin data becomes INSERTs.

use super::App;
use crate::core::{Cell, Dialect, Row};
use crate::error::{AppError, AppResult};
use crate::files::dump::{self, DumpReader, DumpSink};
use crate::files::Progress;
use serde::Serialize;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::io::AsyncReadExt;

/// What the file looks like, shown before importing.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SqlFileInfo {
    pub size: u64,
    /// "MySQL / MariaDB", "PostgreSQL" or "SQLite".
    pub dialect: String,
    /// Set when the file seems written for another kind of database.
    pub warning: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SqlImportResult {
    pub statements: u64,
    pub rows: u64,
    pub seconds: f64,
    pub note: String,
}

/// One piece of work from the file: a statement, or COPY data rows.
enum Pending {
    Sql(String),
    Rows { table: String, columns: Option<Vec<String>>, rows: Vec<Row> },
}

/// From the reading thread to the database side. `u64` is how far into the file it is.
type Msg = (Pending, u64);

/// Hands whole statements to the database side as the reading thread finds them. A full
/// queue makes reading wait, so memory stays small for any file size.
struct Forward {
    tx: tokio::sync::mpsc::Sender<Msg>,
    read: Arc<AtomicU64>,
}

impl Forward {
    fn send(&self, p: Pending) -> AppResult<()> {
        // the database side stopped (error or Cancel): stop reading
        self.tx.blocking_send((p, self.read.load(Ordering::Relaxed))).map_err(|_| AppError::Canceled)
    }
}

impl DumpSink for Forward {
    fn table(&mut self, _: &str, _: Vec<String>, _: Vec<String>) -> AppResult<()> {
        Ok(())
    }
    fn rows(&mut self, table: &str, columns: Option<Vec<String>>, rows: Vec<Row>) -> AppResult<()> {
        self.send(Pending::Rows { table: table.to_string(), columns, rows })
    }
    fn raw(&mut self, statement: &[u8]) -> AppResult<bool> {
        // COPY … FROM stdin is followed by data lines: let the reader turn them into rows
        if statement.len() >= 4 && statement[..4].eq_ignore_ascii_case(b"COPY") {
            return Ok(false);
        }
        self.send(Pending::Sql(String::from_utf8_lossy(statement).trim_end().to_string()))?;
        Ok(true)
    }
}

/// Reads and splits the file on a blocking thread.
fn read_file(path: String, engine: dump::DumpDialect, tx: tokio::sync::mpsc::Sender<Msg>, read: Arc<AtomicU64>, cancel: Arc<AtomicBool>) -> AppResult<()> {
    let mut file = std::fs::File::open(&path)?;
    let mut sink = Forward { tx, read: read.clone() };
    let mut reader = DumpReader::new(&mut sink, Some(engine)).executing();
    let mut buf = vec![0u8; 1 << 20];
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err(AppError::Canceled);
        }
        let n = std::io::Read::read(&mut file, &mut buf)?;
        if n == 0 {
            return reader.finish();
        }
        read.fetch_add(n as u64, Ordering::Relaxed);
        reader.push(&buf[..n])?;
    }
}

fn literal(d: &dyn Dialect, cell: &Cell) -> String {
    match cell {
        Cell::Null => "NULL".into(),
        Cell::Number(n) => n.to_string(),
        Cell::Bool(b) => if *b { "TRUE" } else { "FALSE" }.into(),
        other => d.readable_text(&crate::core::value::to_text(other)),
    }
}

/// COPY rows as INSERT statements, a few hundred rows each.
fn copy_inserts(d: &dyn Dialect, table: &str, columns: &Option<Vec<String>>, rows: &[Row]) -> Vec<String> {
    let cols = columns.as_ref().map(|c| format!(" ({})", c.iter().map(|n| d.quote(n)).collect::<Vec<_>>().join(", "))).unwrap_or_default();
    rows.chunks(500)
        .map(|chunk| {
            let values: Vec<String> = chunk.iter().map(|r| format!("({})", r.iter().map(|c| literal(d, c)).collect::<Vec<_>>().join(", "))).collect();
            format!("INSERT INTO {table}{cols} VALUES {}", values.join(", "))
        })
        .collect()
}

fn engine_of(driver: &str) -> dump::DumpDialect {
    match driver {
        "mysql" => dump::DumpDialect::MySql,
        "postgres" => dump::DumpDialect::Postgres,
        _ => dump::DumpDialect::Sqlite,
    }
}

pub async fn inspect(app: &App, source_id: &str, path: &str) -> AppResult<SqlFileInfo> {
    let src = app.sessions.get(source_id)?;
    let mut f = tokio::fs::File::open(path).await?;
    let size = f.metadata().await?.len();
    let mut head = vec![0u8; 200_000];
    let n = f.read(&mut head).await?;
    let found = dump::detect(&head[..n]);
    let target = engine_of(&src.info.driver);
    let warning = if found != target {
        format!("This looks like a {} file, and this database is {}. Statements written for another database may fail.", found.label(), target.label())
    } else {
        String::new()
    };
    Ok(SqlFileInfo { size, dialect: found.label().to_string(), warning })
}

/// Runs the file. Stops at the first statement that fails, saying which one and why.
pub async fn run(app: &App, source_id: &str, db: Option<&str>, path: &str, import_id: &str, report: impl Fn(Progress)) -> AppResult<SqlImportResult> {
    let src = app.sessions.get(source_id)?;
    let d = src.driver.dialect();
    let cancel = app.sessions.start_import(import_id);
    let started = Instant::now();
    let total = tokio::fs::metadata(path).await.map(|m| m.len()).unwrap_or(0);

    let result = async {
        let mut script = src.driver.script(db).await?;
        let (tx, mut rx) = tokio::sync::mpsc::channel::<Msg>(64);
        let read = Arc::new(AtomicU64::new(0));
        // read the file as the database it goes into: quotes, comments and $$ follow its rules
        let reading = tokio::task::spawn_blocking({
            let (path, engine, read, cancel) = (path.to_string(), engine_of(&src.info.driver), read.clone(), cancel.clone());
            move || read_file(path, engine, tx, read, cancel)
        });

        let (mut statements, mut rows) = (0u64, 0u64);
        let mut last = Instant::now() - Duration::from_secs(1);
        while let Some((p, at)) = rx.recv().await {
            if cancel.load(Ordering::Relaxed) {
                return Err(AppError::Canceled);
            }
            let sqls = match &p {
                Pending::Sql(s) => vec![s.clone()],
                Pending::Rows { table, columns, rows: r } => copy_inserts(d, table, columns, r),
            };
            for sql in sqls {
                statements += 1;
                match script.exec(&sql).await {
                    Ok(n) => rows += n,
                    Err(e) => {
                        cancel.store(true, Ordering::Relaxed); // stops the reading thread
                        let shown: String = sql.chars().take(160).collect();
                        let more = if sql.chars().count() > 160 { "…" } else { "" };
                        return Err(AppError::msg(format!("Statement {statements} failed: {e}\n\n{shown}{more}\n\nThe statements before it were run and stay in the database.")));
                    }
                }
            }
            if last.elapsed() > Duration::from_millis(150) {
                report(Progress { bytes: at, total, rows: statements });
                last = Instant::now();
            }
        }
        // the queue closed: reading finished, or stopped with an error
        reading.await.map_err(|e| AppError::msg(e.to_string()))??;
        report(Progress { bytes: total, total, rows: statements });
        Ok::<_, AppError>((statements, rows))
    }
    .await;

    cancel.store(true, Ordering::Relaxed);
    app.sessions.end_import(import_id);
    src.forget_cached();
    let (statements, rows) = result?;
    let note = if src.info.temporary_copy { "Added to the temporary copy only; export to keep it.".to_string() } else { String::new() };
    Ok(SqlImportResult { statements, rows, seconds: started.elapsed().as_secs_f64(), note })
}
