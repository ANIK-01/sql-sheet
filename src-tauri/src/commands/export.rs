use super::State;
use crate::error::AppResult;
use crate::services::export::{self, ExportInfo};
use crate::services::{Target, View};

/// Format comes from the file name: .xlsx or .csv.
#[tauri::command]
pub async fn export_view(app: State<'_>, target: Target, view: View, path: String, name: String) -> AppResult<ExportInfo> {
    export::export_one(&app, &target, &view, &path, &name).await
}

/// `path` ending in .xlsx: one workbook, a sheet per table. Otherwise a folder of CSV files.
#[tauri::command]
pub async fn export_database(app: State<'_>, source_id: String, db: String, path: String) -> AppResult<ExportInfo> {
    export::export_database(&app, &source_id, &db, &path).await
}
