use serde::{Deserialize, Serialize};

/// One grid cell: null, number, text or boolean. JSON keeps it simple for the UI.
pub type Cell = serde_json::Value;
pub type Row = Vec<Cell>;

/// Points at one table. `db` is the MySQL database / Postgres database; `schema` is the Postgres schema.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub struct TableRef {
    pub db: Option<String>,
    pub schema: Option<String>,
    pub name: String,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum TableKind {
    Table,
    View,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TableInfo {
    /// What the sidebar shows (e.g. "sales.deals" for a non-public Postgres schema).
    pub label: String,
    pub table: TableRef,
    pub rows: Option<u64>,
    /// True when `rows` is the server's estimate rather than an exact count.
    pub approx: bool,
    pub kind: TableKind,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Column {
    pub name: String,
    pub type_name: String,
    /// Accepts NULL.
    pub nullable: bool,
    /// The column's default, as the database shows it.
    pub default: Option<String>,
    /// Filled in by the database (auto increment, identity, serial, generated): left out of inserts.
    pub auto: bool,
    /// Part of the primary key: used to find rows to delete.
    pub primary: bool,
}

/// How a column filter compares.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub enum FilterOp {
    #[default]
    Contains,
    NotContains,
    StartsWith,
    EndsWith,
    Equals,
    NotEquals,
    Gt,
    Gte,
    Lt,
    Lte,
    Between,
    Empty,
    NotEmpty,
    IsNull,
    NotNull,
}

impl FilterOp {
    /// Ops that need no value typed in.
    pub fn no_value(self) -> bool {
        matches!(self, FilterOp::Empty | FilterOp::NotEmpty | FilterOp::IsNull | FilterOp::NotNull)
    }
}

/// A filter on one column, from the filter icon in its header.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase", default)]
pub struct ColumnFilter {
    pub column: String,
    pub op: FilterOp,
    pub value: String,
    /// Upper bound for Between.
    pub value2: String,
}

/// What the grid asks for: one page, optionally sorted and filtered.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PageRequest {
    pub offset: u64,
    pub limit: u64,
    pub sort: Option<String>,
    pub desc: bool,
    /// Text searched in every column.
    pub filter: String,
    /// Per-column filters, all of which must match.
    pub column_filters: Vec<ColumnFilter>,
}

impl PageRequest {
    pub fn has_filter(&self) -> bool {
        !self.filter.trim().is_empty() || !self.column_filters.is_empty()
    }

    /// Identifies the filtering (not sort or page), e.g. to cache row counts.
    pub fn filter_key(&self) -> String {
        if self.column_filters.is_empty() {
            return self.filter.trim().to_string();
        }
        format!("{}\u{1}{}", self.filter.trim(), serde_json::to_string(&self.column_filters).unwrap_or_default())
    }
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    pub columns: Vec<String>,
    pub types: Vec<String>,
    pub rows: Vec<Row>,
    pub total: u64,
}

/// Rows read by a statement.
#[derive(Debug, Clone, Default)]
pub struct Rows {
    pub columns: Vec<String>,
    pub rows: Vec<Row>,
}

/// What running a user's SQL produced.
#[derive(Debug, Clone)]
pub enum QueryOutcome {
    Rows { columns: Vec<String>, rows: Vec<Row>, truncated: bool },
    Changed { affected: u64, message: String },
}

/// A bound value for a statement.
#[derive(Debug, Clone)]
pub enum Param {
    Text(String),
}

/// Options for CREATE DATABASE. MySQL reads charset and collation; Postgres encoding and owner.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DatabaseOptions {
    pub charset: String,
    pub collation: String,
    pub encoding: String,
    pub owner: String,
}

/// What a new column's default is.
#[derive(Debug, Clone, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", tag = "kind", content = "value")]
pub enum ColumnDefault {
    #[default]
    None,
    Null,
    /// The current date and time.
    Now,
    Value(String),
}

/// One column in Create table.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ColumnDef {
    pub name: String,
    pub type_name: String,
    /// "120" or "10,2"; empty when the type takes none.
    pub length: String,
    pub nullable: bool,
    pub primary: bool,
    pub auto: bool,
    pub default: ColumnDefault,
}

/// A table to create.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TableDef {
    pub name: String,
    pub columns: Vec<ColumnDef>,
}
