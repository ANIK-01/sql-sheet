//! CSV, XLSX and SQL export. Both read rows in batches from a channel, so tables of any size
//! export without filling memory. Every source (tables, query results, files) feeds the
//! same writers.

mod csv_out;
mod xlsx_out;
pub mod sql_out;

pub use csv_out::{to_tsv, write_csv};
pub use xlsx_out::{write_xlsx, SheetSource, MAX_SHEET_ROWS};

use crate::core::Row;
use crate::error::AppResult;
use tokio::sync::mpsc;

/// Column names plus a receiver of row batches.
pub struct RowStream {
    pub columns: Vec<String>,
    pub rx: mpsc::Receiver<Vec<Row>>,
}

impl RowStream {
    /// An already-loaded set of rows (query results) as a stream.
    pub fn from_batches(columns: Vec<String>, batches: Vec<Vec<Row>>) -> Self {
        let (tx, rx) = mpsc::channel(batches.len().max(1));
        for b in batches {
            let _ = tx.try_send(b);
        }
        RowStream { columns, rx }
    }
}

/// File names keep only letters, digits, spaces and . _ - (safe on every system).
pub fn safe_file_name(name: &str) -> String {
    let s: String = name.chars().map(|c| if c.is_alphanumeric() || " ._-".contains(c) { c } else { '_' }).collect();
    let s = s.trim_matches(|c| c == '_' || c == ' ' || c == '.').chars().take(80).collect::<String>();
    if s.is_empty() { "export".into() } else { s }
}

pub type ExportResult = AppResult<u64>;
