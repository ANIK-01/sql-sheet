//! Opening .sql dumps, CSV/TSV and XLSX files with no database server.
//!
//! The file is read once, in pieces, into a temporary SQLite file on disk (so even
//! multi-GB files never fill memory). Browsing, sorting, filtering and SQL then run on that
//! copy through the normal SQLite driver. The original file is never changed, and the copy
//! is deleted when the file is closed.
//!
//! - `dump`:   streaming .sql reader (MySQL, PostgreSQL and SQLite dumps)
//! - `csv`:    CSV / TSV reader with separator detection
//! - `xlsx`:   streaming Excel reader
//! - `writer`: writes tables into the temporary SQLite file
//! - `temp`:   picks where the copy goes and checks free disk space

pub mod csv;
pub mod dump;
pub mod temp;
pub mod writer;
pub mod xlsx;

use crate::drivers::sqlite::is_sqlite_file;
use crate::error::{AppError, AppResult};
use serde::Serialize;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum FileKind {
    Sqlite,
    Sql,
    Csv,
    Xlsx,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub bytes: u64,
    pub total: u64,
    pub rows: u64,
}

/// Throttles progress reports and checks for Cancel.
pub struct Job<'a> {
    pub total: u64,
    report: &'a (dyn Fn(Progress) + Send + Sync),
    cancel: Arc<AtomicBool>,
    last: Instant,
}

impl<'a> Job<'a> {
    pub fn new(total: u64, report: &'a (dyn Fn(Progress) + Send + Sync), cancel: Arc<AtomicBool>) -> Self {
        Job { total, report, cancel, last: Instant::now() - Duration::from_secs(1) }
    }

    pub fn tick(&mut self, bytes: u64, rows: u64) -> AppResult<()> {
        if self.cancel.load(Ordering::Relaxed) {
            return Err(AppError::Canceled);
        }
        if self.last.elapsed() >= Duration::from_millis(200) {
            self.last = Instant::now();
            (self.report)(Progress { bytes, total: self.total, rows });
        }
        Ok(())
    }

    pub fn done(&self, rows: u64) {
        (self.report)(Progress { bytes: self.total, total: self.total, rows });
    }
}

/// Decides how to open a file, from its first bytes and its extension.
pub fn detect(path: &Path) -> AppResult<FileKind> {
    if is_sqlite_file(path) {
        return Ok(FileKind::Sqlite);
    }
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or_default().to_ascii_lowercase();
    match ext.as_str() {
        "sql" | "dump" | "pgsql" | "mysql" => Ok(FileKind::Sql),
        "csv" | "tsv" | "txt" => Ok(FileKind::Csv),
        "xlsx" | "xlsm" => Ok(FileKind::Xlsx),
        "db" | "sqlite" | "sqlite3" | "db3" | "s3db" | "sl3" => Err(AppError::msg("This file is not a SQLite 3 database.")),
        "xls" => Err(AppError::msg("Old .xls files aren't supported. Save it as .xlsx in Excel first.")),
        "" => Err(AppError::msg("Unsupported file: it has no extension.")),
        other => Err(AppError::msg(format!("Unsupported file type: .{other}"))),
    }
}

/// Imports a .sql / CSV / XLSX file into a temporary SQLite copy and opens it. Blocking: run
/// it on a worker thread.
pub fn import(
    path: &Path,
    kind: FileKind,
    temp_root: &Path,
    report: &(dyn Fn(Progress) + Send + Sync),
    cancel: Arc<AtomicBool>,
) -> AppResult<(std::path::PathBuf, String, String)> {
    let size = std::fs::metadata(path)?.len();
    let copy = temp::new_copy_path(path, kind, size, temp_root)?;
    let mut job = Job::new(size, report, cancel);
    let result = match kind {
        FileKind::Sql => dump::import(path, &copy, &mut job),
        FileKind::Csv => csv::import(path, &copy, &mut job),
        FileKind::Xlsx => xlsx::import(path, &copy, &mut job),
        FileKind::Sqlite => Err(AppError::msg("SQLite files open directly.")),
    };
    match result {
        Ok((version, note)) => Ok((copy, version, note)),
        Err(e) => {
            temp::remove_copy(&copy);
            Err(e)
        }
    }
}
