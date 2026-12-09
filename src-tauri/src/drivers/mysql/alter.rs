//! Structure edits for MySQL: one CHANGE or ADD per column with its whole definition, so
//! AUTO_INCREMENT, ON UPDATE and the collation are kept.

use super::dialect::MySqlDialect;
use crate::core::alter::{check_all, current, is_text_type, Check};
use crate::core::{AlterOp, ColumnSpec, Dialect, StructureColumn, TableStructure};

fn definition(s: &ColumnSpec, was: Option<&StructureColumn>) -> String {
    let d = MySqlDialect;
    let mut sql = format!("{} {}", d.quote(&s.name), s.type_name.trim());
    if let Some(c) = was.filter(|c| !c.collation.is_empty() && is_text_type(&c.column.type_name) && is_text_type(&s.type_name)) {
        sql.push_str(&format!(" COLLATE {}", c.collation));
    }
    sql.push_str(if s.nullable { " NULL" } else { " NOT NULL" });
    if let Some(def) = &s.default_sql {
        sql.push_str(&format!(" DEFAULT {}", def.trim()));
    }
    if let Some(c) = was {
        let extra = c.extra.to_ascii_lowercase();
        if extra.contains("auto increment") || extra.contains("auto_increment") {
            sql.push_str(" AUTO_INCREMENT");
        }
        if let Some(i) = extra.find("on update") {
            sql.push_str(&format!(" {}", c.extra[i..].trim().to_ascii_uppercase()));
        }
    }
    if !s.comment.is_empty() {
        sql.push_str(&format!(" COMMENT {}", d.readable_text(&s.comment)));
    }
    sql
}

pub fn alter_table(table: &str, t: &TableStructure, ops: &[AlterOp]) -> Check<Vec<String>> {
    check_all(t, ops)?;
    let d = MySqlDialect;
    ops.iter()
        .map(|op| {
            Ok(match op {
                AlterOp::Change { column, to } => {
                    let was = current(t, column)?;
                    if was.extra.contains("generated") {
                        return Err(format!("{column} is a generated column: change it with SQL in a query tab."));
                    }
                    format!("ALTER TABLE {table} CHANGE {} {};", d.quote(column), definition(to, Some(was)))
                }
                AlterOp::Add { to } => format!("ALTER TABLE {table} ADD COLUMN {};", definition(to, None)),
                AlterOp::Drop { column } => format!("ALTER TABLE {table} DROP COLUMN {};", d.quote(column)),
                AlterOp::TableComment { comment } => format!("ALTER TABLE {table} COMMENT = {};", d.readable_text(comment)),
            })
        })
        .collect()
}
