//! Structure edits for SQLite: it can rename, add and remove columns, but not change a
//! column's type, NULL or default in place.

use super::dialect::SqliteDialect;
use crate::core::alter::{check_all, current, index, index_columns, Check};
use crate::core::{AlterOp, Dialect, TableRef, TableStructure};

pub fn alter_table(dia: &SqliteDialect, tref: &TableRef, t: &TableStructure, ops: &[AlterOp]) -> Check<Vec<String>> {
    check_all(t, ops)?;
    let table = &dia.table(tref);
    let d = SqliteDialect;
    let mut out = Vec::new();
    for op in ops {
        match op {
            AlterOp::Change { column, to } => {
                let was = current(t, column)?;
                if to.type_name.trim() != was.column.type_name || to.nullable != was.column.nullable || to.default_sql != was.default_sql || to.auto != crate::core::alter::is_auto(was) {
                    return Err(format!("SQLite can't change the type, NULL or default of {column}. Only renaming, adding and removing columns work here."));
                }
                if to.name != *column {
                    out.push(format!("ALTER TABLE {table} RENAME COLUMN {} TO {};", d.quote(column), d.quote(&to.name)));
                }
            }
            AlterOp::Add { to } => {
                if to.auto {
                    return Err("SQLite can't add a column that fills itself to an existing table.".into());
                }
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
            AlterOp::AddIndex { name, index_type: kind, columns } => {
                let cols = index_columns(&d, columns);
                out.push(match kind.as_str() {
                    "unique" => format!("CREATE UNIQUE INDEX {} ON {table} ({cols});", d.quote(name)),
                    "index" => format!("CREATE INDEX {} ON {table} ({cols});", d.quote(name)),
                    _ => return Err("SQLite can only add plain and unique indexes to an existing table.".into()),
                });
            }
            AlterOp::AddForeignKey { .. } | AlterOp::DropForeignKey { .. } => return Err("SQLite can't add or remove foreign keys on an existing table.".into()),
            AlterOp::MoveColumn { .. } => return Err("This database can't change the order of columns.".into()),
            AlterOp::RenameTable { to } => out.push(format!("ALTER TABLE {table} RENAME TO {};", d.quote(to))),
            AlterOp::SetEngine { .. } | AlterOp::SetCollation { .. } | AlterOp::SetAutoIncrement { .. } => return Err("Engine, collation and next auto ID are MySQL table options.".into()),
            AlterOp::DropIndex { name } => {
                let i = index(t, name)?;
                if i.primary || i.name.starts_with("sqlite_autoindex") {
                    return Err(format!("{name} belongs to the table's definition: SQLite can't remove it."));
                }
                out.push(format!("DROP INDEX {};", d.quote(name)));
            }
        }
    }
    Ok(out)
}
