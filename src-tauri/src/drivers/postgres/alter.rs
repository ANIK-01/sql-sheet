//! Structure edits for Postgres: one statement per thing that changed; comments with COMMENT ON.

use super::dialect::PgDialect;
use crate::core::alter::{check_all, current, Check};
use crate::core::{AlterOp, Dialect, TableStructure};

fn comment(d: &PgDialect, on: String, text: &str) -> String {
    let value = if text.is_empty() { "NULL".to_string() } else { d.readable_text(text) };
    format!("COMMENT ON {on} IS {value};")
}

pub fn alter_table(table: &str, t: &TableStructure, ops: &[AlterOp]) -> Check<Vec<String>> {
    check_all(t, ops)?;
    let d = PgDialect;
    let mut out = Vec::new();
    for op in ops {
        match op {
            AlterOp::Change { column, to } => {
                let was = current(t, column)?;
                let c = d.quote(&to.name);
                if to.name != *column {
                    out.push(format!("ALTER TABLE {table} RENAME COLUMN {} TO {c};", d.quote(column)));
                }
                let ty = to.type_name.trim();
                if ty != was.column.type_name {
                    out.push(format!("ALTER TABLE {table} ALTER COLUMN {c} TYPE {ty} USING {c}::{ty};"));
                }
                if to.nullable != was.column.nullable {
                    out.push(format!("ALTER TABLE {table} ALTER COLUMN {c} {} NOT NULL;", if to.nullable { "DROP" } else { "SET" }));
                }
                if to.default_sql != was.default_sql {
                    out.push(match &to.default_sql {
                        Some(def) => format!("ALTER TABLE {table} ALTER COLUMN {c} SET DEFAULT {};", def.trim()),
                        None => format!("ALTER TABLE {table} ALTER COLUMN {c} DROP DEFAULT;"),
                    });
                }
                if to.comment != was.comment {
                    out.push(comment(&d, format!("COLUMN {table}.{c}"), &to.comment));
                }
            }
            AlterOp::Add { to } => {
                let c = d.quote(&to.name);
                let mut sql = format!("ALTER TABLE {table} ADD COLUMN {c} {}", to.type_name.trim());
                if !to.nullable {
                    sql.push_str(" NOT NULL");
                }
                if let Some(def) = &to.default_sql {
                    sql.push_str(&format!(" DEFAULT {}", def.trim()));
                }
                out.push(format!("{sql};"));
                if !to.comment.is_empty() {
                    out.push(comment(&d, format!("COLUMN {table}.{c}"), &to.comment));
                }
            }
            AlterOp::Drop { column } => out.push(format!("ALTER TABLE {table} DROP COLUMN {};", d.quote(column))),
            AlterOp::TableComment { comment: text } => out.push(comment(&d, format!("TABLE {table}"), text)),
        }
    }
    Ok(out)
}
