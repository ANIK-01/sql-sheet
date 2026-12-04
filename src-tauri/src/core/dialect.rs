//! The few SQL details that differ between databases. Each driver folder has a small
//! `dialect.rs` implementing this; everything else is shared.

use super::TableRef;

pub trait Dialect: Send + Sync {
    /// Quote an identifier: `name` (MySQL) or "name" (Postgres, SQLite).
    fn quote(&self, ident: &str) -> String;

    /// Fully qualified table name, from whichever parts this database uses.
    fn table(&self, t: &TableRef) -> String {
        [t.db.as_deref(), t.schema.as_deref(), Some(t.name.as_str())]
            .into_iter()
            .flatten()
            .map(|p| self.quote(p))
            .collect::<Vec<_>>()
            .join(".")
    }

    /// Placeholder for the n-th parameter (1-based): `?` or `$n`.
    fn param(&self, _n: usize) -> String {
        "?".into()
    }

    /// Some databases are read through a protocol without bound parameters (MySQL text
    /// protocol). They return a safe inline literal for the value instead of a placeholder.
    fn inline_text(&self, _value: &str) -> Option<String> {
        None
    }

    /// A column expression converted to text, so any column can be searched.
    fn as_text(&self, column_sql: &str) -> String;

    /// Same, for SQL a person reads and copies (no conversion where the database doesn't need one).
    fn as_text_readable(&self, column_sql: &str) -> String {
        self.as_text(column_sql)
    }

    /// A plain string literal for SQL a person reads, copies or runs: 'it''s'.
    fn readable_text(&self, value: &str) -> String {
        format!("'{}'", value.replace('\'', "''"))
    }

    /// A literal that is safe to run when no bound parameters can be used.
    fn exec_text(&self, value: &str) -> String {
        self.inline_text(value).unwrap_or_else(|| self.readable_text(value))
    }

    /// A text literal given to a typed column when inserting. Databases that won't convert
    /// text by themselves wrap it in a cast.
    fn typed(&self, literal: String, _type_name: &str) -> String {
        literal
    }

    /// INSERT of a row that takes every column's default.
    fn insert_defaults(&self, table_sql: &str) -> String {
        format!("INSERT INTO {table_sql} DEFAULT VALUES")
    }

    /// Case-insensitive LIKE operator.
    fn like(&self) -> &'static str {
        "LIKE"
    }

    /// Extra clause after LIKE that makes backslash the escape character, if needed.
    fn like_escape(&self) -> &'static str {
        ""
    }

    /// NULL ordering so NULLs come first ascending, like the other databases.
    fn nulls_first(&self, _desc: bool) -> &'static str {
        ""
    }
}

/// Doubles the quote character inside an identifier and wraps it.
pub fn quote_with(ident: &str, q: char) -> String {
    let mut s = String::with_capacity(ident.len() + 2);
    s.push(q);
    for c in ident.chars() {
        if c == q {
            s.push(q);
        }
        s.push(c);
    }
    s.push(q);
    s
}
