use crate::core::dialect::{quote_with, Dialect};
use crate::core::{AlterOp, DatabaseOptions, TableRef, TableStructure};

pub struct MySqlDialect;

impl Dialect for MySqlDialect {
    fn quote(&self, ident: &str) -> String {
        quote_with(ident, '`')
    }
    /// Same conversion as the filter literal below, so both sides share one collation.
    fn as_text(&self, column_sql: &str) -> String {
        format!("CONVERT({column_sql} USING utf8mb4)")
    }
    fn as_text_readable(&self, column_sql: &str) -> String {
        column_sql.to_string()
    }
    /// MySQL also treats backslash as an escape inside quotes (unless NO_BACKSLASH_ESCAPES).
    fn readable_text(&self, value: &str) -> String {
        format!("'{}'", value.replace('\\', "\\\\").replace('\'', "''"))
    }
    fn needs_length(&self, type_name: &str) -> bool {
        matches!(type_name.trim().to_ascii_lowercase().as_str(), "varchar" | "varbinary")
    }
    fn auto_column(&self, type_sql: &str) -> String {
        format!("{type_sql} NOT NULL AUTO_INCREMENT")
    }
    fn alter_table(&self, table: &TableRef, current: &TableStructure, ops: &[AlterOp]) -> Result<Vec<String>, String> {
        super::alter::alter_table(self, table, current, ops)
    }
    fn update_first(&self, table_sql: &str, set_sql: &str, where_sql: &str) -> String {
        format!("UPDATE {table_sql}\nSET {set_sql}\nWHERE {where_sql}\nLIMIT 1")
    }
    fn delete_first(&self, table_sql: &str, where_sql: &str) -> String {
        format!("DELETE FROM {table_sql} WHERE {where_sql} LIMIT 1")
    }
    fn create_database(&self, name: &str, o: &DatabaseOptions) -> Option<String> {
        let mut sql = format!("CREATE DATABASE {}", self.quote(name));
        if !o.charset.is_empty() {
            sql.push_str(&format!(" CHARACTER SET {}", o.charset));
        }
        if !o.collation.is_empty() {
            sql.push_str(&format!(" COLLATE {}", o.collation));
        }
        Some(sql)
    }
    fn hex_select(&self, column_sql: &str) -> String {
        format!("HEX({column_sql})")
    }
    fn dump_start(&self) -> Vec<String> {
        vec!["SET NAMES utf8mb4;".into(), "SET FOREIGN_KEY_CHECKS = 0;".into(), "SET UNIQUE_CHECKS = 0;".into()]
    }
    fn dump_end(&self) -> Vec<String> {
        vec!["SET UNIQUE_CHECKS = 1;".into(), "SET FOREIGN_KEY_CHECKS = 1;".into()]
    }
    fn system_databases(&self) -> &'static [&'static str] {
        &["mysql", "information_schema", "performance_schema", "sys"]
    }
    fn insert_defaults(&self, table_sql: &str) -> String {
        format!("INSERT INTO {table_sql} () VALUES ()")
    }
    /// A hex literal converted to text: safe whatever the server's SQL mode is.
    fn inline_text(&self, value: &str) -> Option<String> {
        let hex: String = value.bytes().map(|b| format!("{b:02X}")).collect();
        Some(format!("CONVERT(X'{hex}' USING utf8mb4)"))
    }
    /// CHAR(92) is a backslash; written this way it works with or without NO_BACKSLASH_ESCAPES.
    fn like_escape(&self) -> &'static str {
        " ESCAPE CHAR(92)"
    }
}
