//! Structure edits for SQLite: it can rename, add and remove columns, but not change a
//! column's type, NULL or default in place.

use super::dialect::SqliteDialect;
use crate::core::alter::{check_all, current, Check};
use crate::core::{AlterOp, Dialect, TableStructure};

pub fn alter_table(table: &str, t: &TableStructure, ops: &[AlterOp]) -> Check<Vec<String>> {
    check_all(t, ops)?;
    let d = SqliteDialect;
    let mut out = Vec::new();
    for op in ops {
        match op {
            AlterOp::Change { column, to } => {
                let was = current(t, column)?;
                if to.type_name.trim() != was.column.type_name || to.nullable != was.column.nullable || to.default_sql != was.default_sql {
                    return Err(format!("SQLite can't change the type, NULL or default of {column}. Only renaming, adding and removing columns work here."));
                }
                if to.name != *column {
                    out.push(format!("ALTER TABLE {table} RENAME COLUMN {} TO {};", d.quote(column), d.quote(&to.name)));
                }
            }
            AlterOp::Add { to } => {
                let mut sql = format!("ALTER TABLE {table} ADD COLUMN {} {}", d.quote(&to.name), to.type_name.trim());
                if !to.nullable {
                    sql.push_str(" NOT NULL");
                }
                if let Some(def) = &to.default_sql {
                    sql.push_str(&format!(" DEFAULT {}", def.trim()));
                }
                out.push(format!("{sql};"));
            }
            AlterOp::Drop { column } => out.push(format!("ALTER TABLE {table} DROP COLUMN {};", d.quote(column))),
            AlterOp::TableComment { .. } => return Err("SQLite keeps no table comments.".into()),
        }
    }
    Ok(out)
}
