use crate::core::dialect::{quote_with, Dialect};
use crate::core::{AlterOp, TableStructure, DumpEnc, TableRef};

pub struct SqliteDialect;

impl Dialect for SqliteDialect {
    fn quote(&self, ident: &str) -> String {
        quote_with(ident, '"')
    }
    fn as_text(&self, column_sql: &str) -> String {
        format!("CAST({column_sql} AS TEXT)")
    }
    fn as_text_readable(&self, column_sql: &str) -> String {
        column_sql.to_string()
    }
    fn new_table(&self, _db: Option<&str>, name: &str) -> TableRef {
        TableRef { db: None, schema: None, name: name.to_string() }
    }
    /// The rowid: SQLite numbers it when left out.
    fn auto_column(&self, _type_sql: &str) -> String {
        "INTEGER PRIMARY KEY".to_string()
    }
    fn auto_is_primary_key(&self) -> bool {
        true
    }
    fn empty_table(&self, table_sql: &str) -> String {
        format!("DELETE FROM {table_sql}")
    }
    fn alter_table(&self, table: &TableRef, current: &TableStructure, ops: &[AlterOp]) -> Result<Vec<String>, String> {
        super::alter::alter_table(self, table, current, ops)
    }
    fn update_first(&self, table_sql: &str, set_sql: &str, where_sql: &str) -> String {
        format!("UPDATE {table_sql}\nSET {set_sql}\nWHERE rowid IN (SELECT rowid FROM {table_sql} WHERE {where_sql} LIMIT 1)")
    }
    fn delete_first(&self, table_sql: &str, where_sql: &str) -> String {
        format!("DELETE FROM {table_sql} WHERE rowid IN (SELECT rowid FROM {table_sql} WHERE {where_sql} LIMIT 1)")
    }
    /// quote() gives the exact literal for any value, whatever the column's declared type.
    fn dump_value(&self, column_sql: &str, _type_name: &str) -> (String, DumpEnc) {
        (format!("quote({column_sql})"), DumpEnc::Literal)
    }
    fn dump_start(&self) -> Vec<String> {
        vec!["PRAGMA foreign_keys = OFF;".into(), "BEGIN TRANSACTION;".into()]
    }
    fn dump_end(&self) -> Vec<String> {
        vec!["COMMIT;".into()]
    }
    fn like_escape(&self) -> &'static str {
        " ESCAPE '\\'"
    }
}
