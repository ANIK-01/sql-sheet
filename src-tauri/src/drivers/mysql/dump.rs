//! What a SQL dump needs from MySQL: SHOW CREATE output, without DEFINER and database names,
//! so the file loads into any database on any server.

use super::dialect::MySqlDialect;
use super::MySqlDriver;
use crate::core::{value, Dialect, Driver, SchemaObject, TableDdl, TableRef};
use crate::error::{AppError, AppResult};

fn lit(s: &str) -> String {
    MySqlDialect.inline_text(s).unwrap_or_default()
}

fn full(db: &str, name: &str) -> String {
    format!("{}.{}", MySqlDialect.quote(db), MySqlDialect.quote(name))
}

/// Drops `DEFINER=user@host`, which would need the same account on the other server.
pub fn strip_definer(sql: &str) -> String {
    let Some(i) = sql.find("DEFINER=") else { return sql.to_string() };
    let rest = &sql[i + "DEFINER=".len()..];
    let mut quote = None;
    let mut end = rest.len();
    for (k, ch) in rest.char_indices() {
        match quote {
            Some(q) if ch == q => quote = None,
            Some(_) => {}
            None if matches!(ch, '`' | '\'' | '"') => quote = Some(ch),
            None if ch.is_whitespace() => {
                end = k;
                break;
            }
            None => {}
        }
    }
    format!("{}{}", &sql[..i], rest[end..].trim_start())
}

/// `db`.name → name, so views and routines work in whichever database the file is loaded into.
fn unqualify(sql: &str, db: &str) -> String {
    sql.replace(&format!("{}.", MySqlDialect.quote(db)), "")
}

/// A statement whose body has ; inside, in a DELIMITER block.
fn delimited(drop: String, create: &str) -> String {
    format!("{drop};\nDELIMITER ;;\n{} ;;\nDELIMITER ;", create.trim_end().trim_end_matches(';'))
}

async fn text_at(drv: &MySqlDriver, sql: &str, col: usize) -> AppResult<Option<String>> {
    let r = drv.fetch(None, sql, &[]).await?;
    Ok(r.rows.first().and_then(|row| row.get(col)).and_then(value::opt_text))
}

pub async fn table_ddl(drv: &MySqlDriver, t: &TableRef) -> AppResult<TableDdl> {
    let db = t.db.as_deref().unwrap_or_default();
    let d = MySqlDialect;
    let create = text_at(drv, &format!("SHOW CREATE TABLE {}", full(db, &t.name)), 1)
        .await?
        .ok_or_else(|| AppError::msg(format!("Can't read how {} is made.", t.name)))?;
    let generated = drv
        .fetch(
            None,
            &format!(
                "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = {} AND TABLE_NAME = {} \
                 AND (EXTRA LIKE '%VIRTUAL GENERATED%' OR EXTRA LIKE '%STORED GENERATED%' OR EXTRA LIKE '%PERSISTENT GENERATED%')",
                lit(db),
                lit(&t.name)
            ),
            &[],
        )
        .await?;
    Ok(TableDdl {
        drop: format!("DROP TABLE IF EXISTS {};", d.quote(&t.name)),
        before: vec![format!("{};", unqualify(&create, db))],
        skip_columns: generated.rows.iter().map(|r| value::to_text(&r[0])).collect(),
        ..Default::default()
    })
}

pub async fn schema_objects(drv: &MySqlDriver, db: &str, tables: &[TableRef], views: &[TableRef], routines: bool) -> AppResult<Vec<SchemaObject>> {
    let d = MySqlDialect;
    let mut view_objs = Vec::new();
    for v in views {
        let Some(create) = text_at(drv, &format!("SHOW CREATE VIEW {}", full(db, &v.name)), 1).await? else { continue };
        // CREATE ALGORITHM=… DEFINER=… SQL SECURITY … VIEW `v` AS … → CREATE VIEW `v` AS …
        let body = create.find(" VIEW ").map(|i| &create[i + 1..]).unwrap_or(&create);
        view_objs.push(SchemaObject {
            kind: "view".into(),
            name: v.name.clone(),
            text: format!("DROP VIEW IF EXISTS {};\nCREATE {};", d.quote(&v.name), unqualify(body, db)),
        });
    }
    let mut out = crate::export::sql_out::order_by_use(view_objs, |o| d.quote(&o.name), |o| o.text.clone());

    let names: Vec<&str> = tables.iter().map(|t| t.name.as_str()).collect();
    let triggers = drv
        .fetch(
            None,
            &format!(
                "SELECT TRIGGER_NAME, EVENT_OBJECT_TABLE FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = {} ORDER BY EVENT_OBJECT_TABLE, ACTION_ORDER",
                lit(db)
            ),
            &[],
        )
        .await?;
    for r in &triggers.rows {
        let (name, table) = (value::to_text(&r[0]), value::to_text(&r[1]));
        if !names.contains(&table.as_str()) {
            continue;
        }
        let Some(create) = text_at(drv, &format!("SHOW CREATE TRIGGER {}", full(db, &name)), 2).await? else { continue };
        out.push(SchemaObject {
            kind: "trigger".into(),
            text: delimited(format!("DROP TRIGGER IF EXISTS {}", d.quote(&name)), &unqualify(&strip_definer(&create), db)),
            name,
        });
    }

    if routines {
        let list = drv
            .fetch(
                None,
                &format!("SELECT ROUTINE_NAME, ROUTINE_TYPE FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = {} ORDER BY ROUTINE_TYPE, ROUTINE_NAME", lit(db)),
                &[],
            )
            .await?;
        for r in &list.rows {
            let (name, kind) = (value::to_text(&r[0]), value::to_text(&r[1]).to_ascii_uppercase());
            if kind != "PROCEDURE" && kind != "FUNCTION" {
                continue;
            }
            // NULL when this account may not read the routine's body
            let Some(create) = text_at(drv, &format!("SHOW CREATE {kind} {}", full(db, &name)), 2).await.ok().flatten() else { continue };
            out.push(SchemaObject {
                kind: kind.to_ascii_lowercase(),
                text: delimited(format!("DROP {kind} IF EXISTS {}", d.quote(&name)), &unqualify(&strip_definer(&create), db)),
                name,
            });
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn definer_is_dropped() {
        assert_eq!(
            strip_definer("CREATE DEFINER=`root`@`%` TRIGGER `t` BEFORE INSERT ON `a` FOR EACH ROW SET NEW.x = 1"),
            "CREATE TRIGGER `t` BEFORE INSERT ON `a` FOR EACH ROW SET NEW.x = 1"
        );
        assert_eq!(strip_definer("CREATE DEFINER=`a b`@`localhost` PROCEDURE `p`()"), "CREATE PROCEDURE `p`()");
        assert_eq!(strip_definer("CREATE TABLE x"), "CREATE TABLE x");
    }
}
