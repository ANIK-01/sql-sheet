use super::State;
use crate::core::{Column, TableRef};
use crate::error::AppResult;
use crate::services::edit::{self, CellValue, InsertResult};

#[tauri::command]
pub async fn table_columns(app: State<'_>, source_id: String, table: TableRef) -> AppResult<Vec<Column>> {
    edit::columns(&app, &source_id, &table).await
}

#[tauri::command]
pub async fn insert_sql(app: State<'_>, source_id: String, table: TableRef, values: Vec<CellValue>) -> AppResult<String> {
    edit::insert_sql(&app, &source_id, &table, &values).await
}

#[tauri::command]
pub async fn insert_row(app: State<'_>, source_id: String, table: TableRef, values: Vec<CellValue>) -> AppResult<InsertResult> {
    edit::insert_row(&app, &source_id, &table, &values).await
}
