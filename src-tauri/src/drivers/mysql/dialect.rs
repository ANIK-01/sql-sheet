use crate::core::dialect::{quote_with, Dialect};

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
