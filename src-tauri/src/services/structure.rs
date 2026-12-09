//! The structure tab: columns, keys, indexes and comments, and the SQL that makes the table.

use super::App;
use crate::core::{TableKind, TableRef, TableStructure};
use crate::error::AppResult;

pub async fn structure(app: &App, source_id: &str, table: &TableRef) -> AppResult<TableStructure> {
    app.sessions.get(source_id)?.driver.structure(table).await
}

/// CREATE TABLE (with its indexes and keys), or CREATE VIEW for a view.
pub async fn create_sql(app: &App, source_id: &str, table: &TableRef) -> AppResult<String> {
    let src = app.sessions.get(source_id)?;
    let db = table.db.clone().unwrap_or_else(|| "main".into());
    let is_view = src.driver.tables(&db).await?.iter().any(|t| t.kind == TableKind::View && t.table.name == table.name && t.table.schema == table.schema);
    if is_view {
        let objects = src.driver.schema_objects(&db, &[], std::slice::from_ref(table), false).await?;
        // without the DROP line that a dump puts first
        return Ok(objects.into_iter().map(|o| o.text.lines().skip(1).collect::<Vec<_>>().join("\n")).collect::<Vec<_>>().join("\n"));
    }
    super::export_sql::preview(app, source_id, table, false).await
}
