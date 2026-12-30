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
    /// One of a list of values (SQL IN); the values are one per line in `value`.
    In,
    /// None of a list of values (SQL NOT IN); NULL counts as none of them.
    NotIn,
}

impl FilterOp {
    /// Ops that need no value typed in.
    pub fn no_value(self) -> bool {
        matches!(self, FilterOp::Empty | FilterOp::NotEmpty | FilterOp::IsNull | FilterOp::NotNull)
    }
}

impl ColumnFilter {
    /// The values of IN and NOT IN: one per line, blanks skipped, each once.
    pub fn list(&self) -> Vec<&str> {
        let mut out: Vec<&str> = Vec::new();
        for v in self.value.split('\n').map(|v| v.trim_end_matches('\r')) {
            if !v.trim().is_empty() && !out.contains(&v) {
                out.push(v);
            }
        }
        out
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
    /// When set, `filter` searches only the columns whose name contains this text.
    pub column_search: String,
    /// Per-column filters, all of which must match.
    pub column_filters: Vec<ColumnFilter>,
}

impl PageRequest {
    pub fn has_filter(&self) -> bool {
        !self.filter.trim().is_empty() || !self.column_filters.is_empty()
    }

    /// Identifies the filtering (not sort or page), e.g. to cache row counts.
    pub fn filter_key(&self) -> String {
        let mut key = self.filter.trim().to_string();
        if !key.is_empty() && !self.column_search.trim().is_empty() {
            key = format!("{key}\u{2}{}", self.column_search.trim().to_lowercase());
        }
        if self.column_filters.is_empty() {
            return key;
        }
        format!("{key}\u{1}{}", serde_json::to_string(&self.column_filters).unwrap_or_default())
    }

    /// Whether `filter` searches the column `name`: every column, or those the column search matches.
    /// A column search that matches no column searches every column.
    pub fn searches<'a>(&self, names: impl Iterator<Item = &'a str> + Clone) -> Vec<bool> {
        let q = self.column_search.trim().to_lowercase();
        let hits: Vec<bool> = names.map(|n| q.is_empty() || n.to_lowercase().contains(&q)).collect();
        if hits.iter().any(|&h| h) { hits } else { vec![true; hits.len()] }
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

/// What a SQL dump writes to rebuild one table, around its data.
#[derive(Debug, Clone, Default)]
pub struct TableDdl {
    /// DROP TABLE IF EXISTS …
    pub drop: String,
    /// CREATE TABLE and what it needs first (schema, sequences), each a whole statement.
    pub before: Vec<String>,
    /// Right after this table's data: indexes, ID counters.
    pub after: Vec<String>,
    /// At the very end, once every table has its rows: foreign keys.
    pub links: Vec<String>,
    /// Columns the database computes itself: left out of INSERTs.
    pub skip_columns: Vec<String>,
    /// Added after the INSERT's column list, e.g. Postgres's OVERRIDING SYSTEM VALUE.
    pub insert_extra: String,
}

/// A view, trigger or routine in a dump, written as-is (MySQL ones come with DELIMITER lines).
#[derive(Debug, Clone)]
pub struct SchemaObject {
    pub kind: String,
    pub name: String,
    pub text: String,
}

/// How a column's values are read and written in a SQL dump.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DumpEnc {
    /// Read as usual; written as a number, TRUE/FALSE or a quoted string.
    Plain,
    /// A number column whose values arrive as text (DECIMAL 9.50): written without quotes.
    Number,
    /// Read as hex text; written as a binary literal (keeps every byte).
    Hex,
    /// The database already wrote the SQL literal (SQLite's quote()).
    Literal,
}

/// A table's structure tab: columns with comments, indexes, foreign keys, table comment.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TableStructure {
    pub columns: Vec<StructureColumn>,
    pub indexes: Vec<IndexInfo>,
    pub foreign_keys: Vec<ForeignKeyInfo>,
    pub comment: String,
    /// The database keeps comments (SQLite doesn't).
    pub has_comments: bool,
    /// What this database can change here.
    pub caps: StructureCaps,
    /// MySQL table options (empty elsewhere).
    pub options: TableOptions,
}

/// MySQL: engine, collation and the next AUTO_INCREMENT value, with the choices.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TableOptions {
    pub engine: String,
    pub collation: String,
    pub auto_increment: Option<u64>,
    pub engines: Vec<String>,
    pub collations: Vec<String>,
}

/// Structure edits a database supports (the editor hides the rest).
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StructureCaps {
    /// Add or remove the primary key of an existing table.
    pub primary_key: bool,
    /// FULLTEXT indexes.
    pub fulltext: bool,
    /// Add or remove foreign keys of an existing table.
    pub foreign_keys: bool,
    /// Engine, collation and next auto ID (MySQL).
    pub table_options: bool,
    /// Change the order of columns (MySQL).
    pub move_columns: bool,
    /// Switch auto increment (MySQL) or identity (Postgres) on and off.
    pub auto: bool,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StructureColumn {
    #[serde(flatten)]
    pub column: Column,
    pub comment: String,
    /// auto_increment, identity, generated…, as a short word for the Default column.
    pub extra: String,
    /// The default as SQL (quoted text, a number, an expression), ready to edit and run.
    pub default_sql: Option<String>,
    /// MySQL: the column's collation, kept when the column is changed.
    #[serde(skip)]
    pub collation: String,
}

/// A column as the structure editor wants it.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ColumnSpec {
    pub name: String,
    pub type_name: String,
    pub nullable: bool,
    /// SQL, as typed (`'new'`, `0`, `CURRENT_TIMESTAMP`); None for no default.
    pub default_sql: Option<String>,
    pub comment: String,
    /// Fills itself: AUTO_INCREMENT (MySQL) or identity (Postgres).
    #[serde(default)]
    pub auto: bool,
}

/// One edit on the structure tab.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", rename_all_fields = "camelCase", tag = "kind")]
pub enum AlterOp {
    /// `column` (its current name) becomes `to`.
    Change { column: String, to: ColumnSpec },
    Add { to: ColumnSpec },
    Drop { column: String },
    TableComment { comment: String },
    /// index_type: index, unique, fulltext or primary. Columns may end in " DESC".
    AddIndex { name: String, index_type: String, columns: Vec<String> },
    DropIndex { name: String },
    AddForeignKey { name: String, columns: Vec<String>, ref_table: String, ref_schema: String, ref_columns: Vec<String>, on_delete: String, on_update: String },
    DropForeignKey { name: String },
    /// Puts a column after another, or first when `after` is None. `column` is its name before
    /// these edits (None for a column added in the same batch); `to` is the column as edited.
    MoveColumn { column: Option<String>, to: ColumnSpec, after: Option<String> },
    /// Runs last: the statements before it use the old name.
    RenameTable { to: String },
    SetEngine { engine: String },
    /// Converts the table and its text columns.
    SetCollation { collation: String },
    SetAutoIncrement { value: u64 },
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexInfo {
    pub name: String,
    /// Column names; " DESC" at the end when sorted high first.
    pub columns: Vec<String>,
    pub unique: bool,
    pub primary: bool,
    /// Full text index (MySQL).
    pub fulltext: bool,
    /// Made by a constraint (Postgres UNIQUE / PRIMARY KEY): removed with DROP CONSTRAINT.
    pub constraint: bool,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ForeignKeyInfo {
    pub name: String,
    pub columns: Vec<String>,
    pub ref_table: String,
    /// Postgres: the referenced table's schema (empty elsewhere).
    pub ref_schema: String,
    pub ref_columns: Vec<String>,
    /// CASCADE, RESTRICT, SET NULL, SET DEFAULT or NO ACTION.
    pub on_delete: String,
    pub on_update: String,
}

impl IndexInfo {
    /// Rows of (index, unique, primary, column), ordered, folded into one entry per index.
    pub fn group(rows: impl IntoIterator<Item = (String, bool, bool, String)>) -> Vec<IndexInfo> {
        let mut out: Vec<IndexInfo> = Vec::new();
        for (name, unique, primary, column) in rows {
            match out.last_mut() {
                Some(last) if last.name == name => last.columns.push(column),
                _ => out.push(IndexInfo { name, columns: vec![column], unique, primary, ..Default::default() }),
            }
        }
        out
    }
}

impl ForeignKeyInfo {
    /// Rows of (key, column, referenced table, referenced column), ordered, one entry per key.
    pub fn group(rows: impl IntoIterator<Item = (String, String, String, String)>) -> Vec<ForeignKeyInfo> {
        let mut out: Vec<ForeignKeyInfo> = Vec::new();
        for (name, column, ref_table, ref_column) in rows {
            match out.last_mut() {
                Some(last) if last.name == name => {
                    last.columns.push(column);
                    last.ref_columns.push(ref_column);
                }
                _ => out.push(ForeignKeyInfo { name, columns: vec![column], ref_table, ref_columns: vec![ref_column], ..Default::default() }),
            }
        }
        out
    }
}
