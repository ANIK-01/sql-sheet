//! The contract every database implements. Add a database by implementing this in a new
//! `drivers/<name>/` folder and registering it in `drivers/mod.rs`; paging, sorting,
//! filtering, export and the UI then work with it automatically.

use super::{Column, Dialect, Param, QueryOutcome, Row, Rows, TableInfo, TableRef};
use crate::error::AppResult;
use async_trait::async_trait;
use tokio::sync::mpsc;

/// Receives rows in batches while a statement is streamed (exports, big reads).
pub type RowSender = mpsc::Sender<Vec<Row>>;

#[async_trait]
pub trait Driver: Send + Sync {
    fn dialect(&self) -> &dyn Dialect;

    /// Server or file description, e.g. "MySQL 8.0.36" or "SQLite 3.46".
    fn version(&self) -> String;

    /// True when there is only one database (files), so the UI skips the database level.
    fn flat(&self) -> bool {
        false
    }

    async fn databases(&self) -> AppResult<Vec<String>>;
    async fn tables(&self, db: &str) -> AppResult<Vec<TableInfo>>;
    async fn columns(&self, table: &TableRef) -> AppResult<Vec<Column>>;

    /// Runs a read statement and returns all its rows. Used for pages and counts (small results).
    async fn fetch(&self, db: Option<&str>, sql: &str, params: &[Param]) -> AppResult<Rows>;

    /// Streams a read statement's rows in batches to `tx`. Returns the column names first.
    async fn stream(
        &self,
        db: Option<&str>,
        sql: &str,
        params: &[Param],
        tx: RowSender,
    ) -> AppResult<Vec<String>>;

    /// Runs the user's own SQL from the query editor. Results larger than `cap` rows are cut off.
    async fn run(&self, db: Option<&str>, sql: &str, cap: usize) -> AppResult<QueryOutcome>;

    /// Exact row count known without scanning (e.g. counted during a file import).
    async fn known_count(&self, _table: &TableRef) -> Option<u64> {
        None
    }

    /// A faster way to read one unsorted, unfiltered page deep into a table, if the database has one.
    async fn seek_page(&self, _table: &TableRef, _offset: u64, _limit: u64, _total: u64) -> AppResult<Option<Rows>> {
        Ok(None)
    }

    /// Called when the connection or file is closed.
    async fn close(&self) {}
}
