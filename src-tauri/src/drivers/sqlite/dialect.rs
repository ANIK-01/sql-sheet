use crate::core::dialect::{quote_with, Dialect};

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
    fn like_escape(&self) -> &'static str {
        " ESCAPE '\\'"
    }
}
