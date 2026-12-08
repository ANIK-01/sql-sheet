//! What a SQL dump needs from SQLite: the CREATE statements it keeps in sqlite_master.

use super::dialect::SqliteDialect;
use super::SqliteDriver;
use crate::core::{value, Dialect, Driver, Param, SchemaObject, TableDdl, TableRef};
use crate::error::{AppError, AppResult};

async fn texts(drv: &SqliteDriver, sql: &str, params: &[&str]) -> AppResult<Vec<Vec<String>>> {
    let params: Vec<Param> = params.iter().map(|p| Param::Text(p.to_string())).collect();
    let r = drv.fetch(None, sql, &params).await?;
    Ok(r.rows.iter().map(|row| row.iter().map(value::to_text).collect()).collect())
}

fn statement(sql: &str) -> String {
    format!("{};", sql.trim_end().trim_end_matches(';'))
}

pub async fn table_ddl(drv: &SqliteDriver, t: &TableRef) -> AppResult<TableDdl> {
    let d = SqliteDialect;
    let create = texts(drv, "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?", &[&t.name])
        .await?
        .into_iter()
        .next()
        .and_then(|r| r.into_iter().next())
        .ok_or_else(|| AppError::msg(format!("Can't read how {} is made.", t.name)))?;
    let indexes = texts(drv, "SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL ORDER BY name", &[&t.name]).await?;
    // generated columns (hidden 2 and 3) are computed again on load
    let generated = texts(drv, "SELECT name FROM pragma_table_xinfo(?) WHERE hidden IN (2, 3)", &[&t.name]).await.unwrap_or_default();
    Ok(TableDdl {
        drop: format!("DROP TABLE IF EXISTS {};", d.quote(&t.name)),
        before: vec![statement(&create)],
        after: indexes.into_iter().filter_map(|r| r.into_iter().next()).map(|s| statement(&s)).collect(),
        skip_columns: generated.into_iter().filter_map(|r| r.into_iter().next()).collect(),
        ..Default::default()
    })
}

pub async fn schema_objects(drv: &SqliteDriver, tables: &[TableRef], views: &[TableRef]) -> AppResult<Vec<SchemaObject>> {
    let d = SqliteDialect;
    let mut out = Vec::new();
    for v in views {
        if let Some(r) = texts(drv, "SELECT sql FROM sqlite_master WHERE type = 'view' AND name = ?", &[&v.name]).await?.into_iter().next() {
            out.push(SchemaObject {
                kind: "view".into(),
                name: v.name.clone(),
                text: format!("DROP VIEW IF EXISTS {};\n{}", d.quote(&v.name), statement(&r[0])),
            });
        }
    }
    let mut out = crate::export::sql_out::order_by_use(out, |o| o.name.clone(), |o| o.text.lines().skip(1).collect::<Vec<_>>().join("\n"));
    for t in tables {
        for r in texts(drv, "SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ? AND sql IS NOT NULL ORDER BY name", &[&t.name]).await? {
            out.push(SchemaObject {
                kind: "trigger".into(),
                text: format!("DROP TRIGGER IF EXISTS {};\n{}", d.quote(&r[0]), statement(&r[1])),
                name: r[0].clone(),
            });
        }
    }
    Ok(out)
}
