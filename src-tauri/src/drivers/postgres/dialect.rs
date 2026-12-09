use crate::core::dialect::{quote_with, Dialect};
use crate::core::{AlterOp, TableStructure, DatabaseOptions, TableRef};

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
    fn new_table(&self, db: Option<&str>, name: &str) -> TableRef {
        TableRef { db: db.filter(|d| !d.is_empty()).map(String::from), schema: Some("public".into()), name: name.to_string() }
    }
    fn alter_table(&self, table: &TableRef, current: &TableStructure, ops: &[AlterOp]) -> Result<Vec<String>, String> {
        super::alter::alter_table(self, table, current, ops)
    }
    fn update_first(&self, table_sql: &str, set_sql: &str, where_sql: &str) -> String {
        format!("UPDATE {table_sql}\nSET {set_sql}\nWHERE ctid IN (SELECT ctid FROM {table_sql} WHERE {where_sql} LIMIT 1)")
    }
    fn delete_first(&self, table_sql: &str, where_sql: &str) -> String {
        format!("DELETE FROM {table_sql} WHERE ctid IN (SELECT ctid FROM {table_sql} WHERE {where_sql} LIMIT 1)")
    }
    fn create_database(&self, name: &str, o: &DatabaseOptions) -> Option<String> {
        let mut sql = format!("CREATE DATABASE {}", self.quote(name));
        if !o.encoding.is_empty() {
            // template0 lets any encoding be chosen, whatever template1 uses
            sql.push_str(&format!(" ENCODING '{}' TEMPLATE template0", o.encoding));
        }
        if !o.owner.is_empty() {
            sql.push_str(&format!(" OWNER {}", self.quote(&o.owner)));
        }
        Some(sql)
    }
    fn hex_select(&self, column_sql: &str) -> String {
        format!("encode({column_sql}, 'hex')")
    }
    fn hex_literal(&self, hex: &str) -> String {
        format!("'\\x{hex}'::bytea")
    }
    fn dump_start(&self) -> Vec<String> {
        vec!["SET client_encoding = 'UTF8';".into(), "SET standard_conforming_strings = on;".into()]
    }
    fn system_databases(&self) -> &'static [&'static str] {
        &["postgres", "template0", "template1"]
    }
    fn like(&self) -> &'static str {
        "ILIKE"
    }
    /// Postgres puts NULLs last when ascending; match the other databases.
    fn nulls_first(&self, desc: bool) -> &'static str {
        if desc { " NULLS LAST" } else { " NULLS FIRST" }
    }
}
