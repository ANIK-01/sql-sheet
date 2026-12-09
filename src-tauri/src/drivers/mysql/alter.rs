//! Structure edits for MySQL: one CHANGE or ADD per column with its whole definition, so
//! AUTO_INCREMENT, ON UPDATE and the collation are kept.

use super::dialect::MySqlDialect;
use crate::core::alter::{check_all, current, foreign_key, index, index_columns, is_auto, is_text_type, Check};
use crate::core::{AlterOp, ColumnSpec, Dialect, StructureColumn, TableRef, TableStructure};

fn definition(s: &ColumnSpec, was: Option<&StructureColumn>) -> String {
    let d = MySqlDialect;
    let mut sql = format!("{} {}", d.quote(&s.name), s.type_name.trim());
    if let Some(c) = was.filter(|c| !c.collation.is_empty() && is_text_type(&c.column.type_name) && is_text_type(&s.type_name)) {
        sql.push_str(&format!(" COLLATE {}", c.collation));
    }
    sql.push_str(if s.nullable && !s.auto { " NULL" } else { " NOT NULL" });
    if let Some(def) = &s.default_sql {
        sql.push_str(&format!(" DEFAULT {}", def.trim()));
    }
    if let Some(c) = was {
        let extra = c.extra.to_ascii_lowercase();
        if let Some(i) = extra.find("on update") {
            sql.push_str(&format!(" {}", c.extra[i..].trim().to_ascii_uppercase()));
        }
    }
    if s.auto {
        sql.push_str(" AUTO_INCREMENT");
    }
    if !s.comment.is_empty() {
        sql.push_str(&format!(" COMMENT {}", d.readable_text(&s.comment)));
    }
    sql
}

/// MySQL keeps one auto increment column per table, and it must lead some index.
fn check_auto(t: &TableStructure, ops: &[AlterOp]) -> Check<()> {
    let mut auto: Vec<String> = t.columns.iter().filter(|c| is_auto(c)).map(|c| c.column.name.clone()).collect();
    for op in ops {
        match op {
            AlterOp::Change { column, to } => {
                auto.retain(|n| n != column);
                if to.auto {
                    auto.push(to.name.clone());
                }
            }
            AlterOp::Add { to } if to.auto => auto.push(to.name.clone()),
            AlterOp::Drop { column } => auto.retain(|n| n != column),
            _ => {}
        }
    }
    if auto.len() > 1 {
        return Err(format!("MySQL allows one auto increment column per table: {}.", auto.join(", ")));
    }
    Ok(())
}

/// ", ADD UNIQUE INDEX …" when a column turning auto increment leads no index yet.
fn auto_key(d: &MySqlDialect, t: &TableStructure, was: &str, to: &ColumnSpec) -> String {
    let led = t.indexes.iter().any(|i| i.columns.first().map(|c| c.trim_end_matches(" DESC")) == Some(was));
    if led { String::new() } else { format!(", ADD UNIQUE INDEX {} ({})", d.quote(&to.name), d.quote(&to.name)) }
}

pub fn alter_table(d: &MySqlDialect, tref: &TableRef, t: &TableStructure, ops: &[AlterOp]) -> Check<Vec<String>> {
    check_all(t, ops)?;
    check_auto(t, ops)?;
    let table = &d.table(tref);
    ops.iter()
        .map(|op| {
            Ok(match op {
                AlterOp::Change { column, to } => {
                    let was = current(t, column)?;
                    if was.extra.contains("generated") {
                        return Err(format!("{column} is a generated column: change it with SQL in a query tab."));
                    }
                    let key = if to.auto && !is_auto(was) { auto_key(d, t, column, to) } else { String::new() };
                    format!("ALTER TABLE {table} CHANGE {} {}{key};", d.quote(column), definition(to, Some(was)))
                }
                AlterOp::Add { to } => {
                    let key = if to.auto { format!(", ADD UNIQUE INDEX {} ({})", d.quote(&to.name), d.quote(&to.name)) } else { String::new() };
                    format!("ALTER TABLE {table} ADD COLUMN {}{key};", definition(to, None))
                }
                AlterOp::Drop { column } => format!("ALTER TABLE {table} DROP COLUMN {};", d.quote(column)),
                AlterOp::TableComment { comment } => format!("ALTER TABLE {table} COMMENT = {};", d.readable_text(comment)),
                AlterOp::AddIndex { name, index_type: kind, columns } => {
                    let cols = index_columns(d, columns);
                    match kind.as_str() {
                        "primary" => format!("ALTER TABLE {table} ADD PRIMARY KEY ({cols});"),
                        "unique" => format!("ALTER TABLE {table} ADD UNIQUE INDEX {} ({cols});", d.quote(name)),
                        "fulltext" => format!("ALTER TABLE {table} ADD FULLTEXT INDEX {} ({cols});", d.quote(name)),
                        _ => format!("ALTER TABLE {table} ADD INDEX {} ({cols});", d.quote(name)),
                    }
                }
                AlterOp::AddForeignKey { name, columns, ref_table, ref_columns, on_delete, on_update, .. } => {
                    format!("ALTER TABLE {table} ADD CONSTRAINT {} {};", d.quote(name), foreign_key(d, columns, &d.quote(ref_table), ref_columns, on_delete, on_update))
                }
                AlterOp::MoveColumn { column, to, after } => {
                    let was = column.as_deref().map(|c| current(t, c)).transpose()?;
                    let place = match after {
                        Some(a) => format!("AFTER {}", d.quote(a)),
                        None => "FIRST".into(),
                    };
                    format!("ALTER TABLE {table} MODIFY {} {place};", definition(to, was))
                }
                AlterOp::RenameTable { to } => format!("ALTER TABLE {table} RENAME TO {};", d.table(&TableRef { name: to.clone(), ..tref.clone() })),
                AlterOp::SetEngine { engine } => format!("ALTER TABLE {table} ENGINE = {engine};"),
                AlterOp::SetCollation { collation } => {
                    let charset = collation.split('_').next().unwrap_or(collation);
                    format!("ALTER TABLE {table} CONVERT TO CHARACTER SET {charset} COLLATE {collation};")
                }
                AlterOp::SetAutoIncrement { value } => format!("ALTER TABLE {table} AUTO_INCREMENT = {value};"),
                AlterOp::DropForeignKey { name } => format!("ALTER TABLE {table} DROP FOREIGN KEY {};", d.quote(name)),
                AlterOp::DropIndex { name } => {
                    if index(t, name)?.primary {
                        format!("ALTER TABLE {table} DROP PRIMARY KEY;")
                    } else {
                        format!("ALTER TABLE {table} DROP INDEX {};", d.quote(name))
                    }
                }
            })
        })
        .collect()
}
