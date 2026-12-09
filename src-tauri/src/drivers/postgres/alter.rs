//! Structure edits for Postgres: one statement per thing that changed; comments with COMMENT ON.

use super::dialect::PgDialect;
use crate::core::alter::{check_all, current, foreign_key, index, index_columns, Check};
use crate::core::{AlterOp, Dialect, TableRef, TableStructure};

fn comment(d: &PgDialect, on: String, text: &str) -> String {
    let value = if text.is_empty() { "NULL".to_string() } else { d.readable_text(text) };
    format!("COMMENT ON {on} IS {value};")
}

pub fn alter_table(dia: &PgDialect, tref: &TableRef, t: &TableStructure, ops: &[AlterOp]) -> Check<Vec<String>> {
    check_all(t, ops)?;
    let table = &dia.table(tref);
    let d = PgDialect;
    let schema = d.quote(tref.schema.as_deref().unwrap_or("public"));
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
            AlterOp::AddIndex { name, index_type: kind, columns } => {
                let cols = index_columns(&d, columns);
                out.push(match kind.as_str() {
                    "primary" if name.trim().is_empty() => format!("ALTER TABLE {table} ADD PRIMARY KEY ({cols});"),
                    "primary" => format!("ALTER TABLE {table} ADD CONSTRAINT {} PRIMARY KEY ({cols});", d.quote(name)),
                    "unique" => format!("CREATE UNIQUE INDEX {} ON {table} ({cols});", d.quote(name)),
                    "fulltext" => return Err("Postgres has no FULLTEXT index: use a GIN index from a query tab.".into()),
                    _ => format!("CREATE INDEX {} ON {table} ({cols});", d.quote(name)),
                });
            }
            AlterOp::AddForeignKey { name, columns, ref_table, ref_schema, ref_columns, on_delete, on_update } => {
                let target = if ref_schema.is_empty() || ref_schema == "public" { d.quote(ref_table) } else { format!("{}.{}", d.quote(ref_schema), d.quote(ref_table)) };
                out.push(format!("ALTER TABLE {table} ADD CONSTRAINT {} {};", d.quote(name), foreign_key(&d, columns, &target, ref_columns, on_delete, on_update)));
            }
            AlterOp::DropForeignKey { name } => out.push(format!("ALTER TABLE {table} DROP CONSTRAINT {};", d.quote(name))),
            AlterOp::MoveColumn { .. } => return Err("This database can't change the order of columns.".into()),
            AlterOp::RenameTable { to } => out.push(format!("ALTER TABLE {table} RENAME TO {};", d.quote(to))),
            AlterOp::SetEngine { .. } | AlterOp::SetCollation { .. } | AlterOp::SetAutoIncrement { .. } => return Err("Engine, collation and next auto ID are MySQL table options.".into()),
            AlterOp::DropIndex { name } => {
                let i = index(t, name)?;
                out.push(if i.constraint || i.primary {
                    format!("ALTER TABLE {table} DROP CONSTRAINT {};", d.quote(name))
                } else {
                    format!("DROP INDEX {schema}.{};", d.quote(name))
                });
            }
        }
    }
    Ok(out)
}
