//! What the app does, independent of the UI. Commands call these; tests can too.
//!
//! - `connect`: open servers (with SSH tunnel) and files (with import progress)
//! - `browse`:  databases, tables, pages with sort / filter / count
//! - `query`:   the SQL editor
//! - `export`:  CSV / XLSX of a table, a query result or a whole database
//! - `export_sql`: SQL dump of a database or chosen tables
//! - `structure`: the structure tab (columns, keys, comments, CREATE)
//! - `edit`:    add a row (with the INSERT shown first)
//! - `change`:  create and delete databases and tables, delete rows (SQL shown first)
//! - `import_sql`: run a .sql file in a database, statement by statement

pub mod browse;
pub mod change;
pub mod connect;
pub mod edit;
pub mod export;
pub mod export_sql;
pub mod structure;
pub mod import_sql;
pub mod query;

use crate::core::{ColumnFilter, PageRequest, TableRef};
use crate::session::Sessions;
use crate::store::Store;
use serde::Deserialize;
use std::path::PathBuf;

/// Shared app state.
pub struct App {
    pub sessions: Sessions,
    pub store: Store,
    /// Default folder for temporary copies of big files.
    pub temp_root: PathBuf,
}

impl App {
    pub fn temp_root(&self) -> PathBuf {
        let custom = self.store.settings().temp_dir;
        if custom.trim().is_empty() { self.temp_root.clone() } else { PathBuf::from(custom.trim()) }
    }
}

/// What the grid shows: a table of an open source, or a query result. Paging and export
/// work the same for both.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Target {
    #[serde(rename_all = "camelCase")]
    Table { source_id: String, table: TableRef },
    #[serde(rename_all = "camelCase")]
    Result { result_id: String },
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct View {
    pub sort: Option<String>,
    pub desc: bool,
    pub filter: String,
    pub column_search: String,
    pub column_filters: Vec<ColumnFilter>,
    /// Export only these rows of one page (ticked in the grid).
    pub pick: Option<Pick>,
}

/// Ticked rows: indexes into the page at `offset` with `limit` rows.
#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Pick {
    pub offset: u64,
    pub limit: u64,
    pub rows: Vec<usize>,
}

impl Pick {
    /// The ticked rows of a page, in page order.
    pub fn take(&self, rows: Vec<crate::core::Row>) -> Vec<crate::core::Row> {
        rows.into_iter().enumerate().filter(|(i, _)| self.rows.contains(i)).map(|(_, r)| r).collect()
    }

    /// The page request the rows were ticked on.
    pub fn page(&self, req: PageRequest) -> PageRequest {
        PageRequest { offset: self.offset, limit: self.limit, ..req }
    }
}

impl View {
    pub fn request(&self) -> PageRequest {
        PageRequest {
            offset: 0,
            limit: 0,
            sort: self.sort.clone(),
            desc: self.desc,
            filter: self.filter.clone(),
            column_search: self.column_search.clone(),
            column_filters: self.column_filters.clone(),
        }
    }
}
