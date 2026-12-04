use crate::core::dialect::{quote_with, Dialect};
use crate::core::TableRef;

pub struct PgDialect;

impl Dialect for PgDialect {
    fn quote(&self, ident: &str) -> String {
        quote_with(ident, '"')
    }
    /// Postgres connects to one database at a time, so tables are named schema.table only.
    fn table(&self, t: &TableRef) -> String {
        match &t.schema {
            Some(s) => format!("{}.{}", self.quote(s), self.quote(&t.name)),
            None => self.quote(&t.name),
        }
    }
    fn as_text(&self, column_sql: &str) -> String {
        format!("{column_sql}::text")
    }
    /// Hex-decoded literal: safe whatever the server's string settings are.
    fn inline_text(&self, value: &str) -> Option<String> {
        let hex: String = value.bytes().map(|b| format!("{b:02x}")).collect();
        Some(format!("convert_from(decode('{hex}', 'hex'), 'UTF8')"))
    }
    /// The safe literal is a text expression, which Postgres won't put in a number, date or
    /// boolean column without a cast.
    fn typed(&self, literal: String, type_name: &str) -> String {
        let t = type_name.trim();
        let text_like = t.is_empty() || t == "text" || t.starts_with("character") || t.starts_with("varchar") || t == "name";
        if text_like { literal } else { format!("CAST({literal} AS {t})") }
    }
    fn like(&self) -> &'static str {
        "ILIKE"
    }
    /// Postgres puts NULLs last when ascending; match the other databases.
    fn nulls_first(&self, desc: bool) -> &'static str {
        if desc { " NULLS LAST" } else { " NULLS FIRST" }
    }
}
