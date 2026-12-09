//! The contract every database implements. Add a database by implementing this in a new
//! `drivers/<name>/` folder and registering it in `drivers/mod.rs`; paging, sorting,
//! filtering, export and the UI then work with it automatically.

use super::{SchemaObject, TableDdl, TableStructure, Column, Dialect, Param, QueryOutcome, Row, Rows, TableInfo, TableRef};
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
    /// One connection for running a whole file of statements, so settings a file makes
    /// (SET FOREIGN_KEY_CHECKS=0, search_path, …) hold for every statement after them.
    async fn script(&self, db: Option<&str>) -> AppResult<Box<dyn Script + '_>>;

    /// Columns with comments, indexes, foreign keys and the table comment.
    async fn structure(&self, table: &TableRef) -> AppResult<TableStructure>;

    /// How to rebuild a table in a SQL dump: its CREATE TABLE and what goes after the data.
    async fn table_ddl(&self, table: &TableRef) -> AppResult<TableDdl>;

    /// The views in `views` and the triggers of `tables` (plus stored routines when `routines`),
    /// each as statements that recreate it, views after the views they read from.
    async fn schema_objects(&self, db: &str, tables: &[TableRef], views: &[TableRef], routines: bool) -> AppResult<Vec<SchemaObject>>;

    /// Lets go of connections to one database, so it can be dropped.
    async fn release_db(&self, _db: &str) {}

    async fn close(&self) {}
}

/// A connection held for one file's statements. `exec` returns the rows changed.
#[async_trait]
pub trait Script: Send {
    async fn exec(&mut self, sql: &str) -> AppResult<u64>;
}
