use super::State;
use crate::core::{TableRef, TableStructure};
use crate::error::AppResult;
use crate::services::structure;

/// Columns with comments, indexes, foreign keys and the table comment.
#[tauri::command]
pub async fn table_structure(app: State<'_>, source_id: String, table: TableRef) -> AppResult<TableStructure> {
    structure::structure(&app, &source_id, &table).await
}

/// The CREATE statement of a table or view.
#[tauri::command]
pub async fn table_create_sql(app: State<'_>, source_id: String, table: TableRef) -> AppResult<String> {
    structure::create_sql(&app, &source_id, &table).await
}
