use super::State;
use crate::core::{Page, PageRequest, TableInfo};
use crate::error::AppResult;
use crate::services::browse::QuerySource;
use crate::services::{browse, export, Target};

#[tauri::command]
pub async fn list_databases(app: State<'_>, source_id: String) -> AppResult<Vec<String>> {
    browse::databases(&app, &source_id).await
}

#[tauri::command]
pub async fn list_tables(app: State<'_>, source_id: String, db: String) -> AppResult<Vec<TableInfo>> {
    browse::tables(&app, &source_id, &db).await
}

#[tauri::command]
pub async fn get_page(app: State<'_>, target: Target, request: PageRequest) -> AppResult<Page> {
    browse::page(&app, &target, &request).await
}

/// The page on screen as tab-separated text (the UI puts it on the clipboard).
#[tauri::command]
pub async fn copy_page(app: State<'_>, target: Target, request: PageRequest) -> AppResult<String> {
    export::copy_page(&app, &target, &request).await
}

/// The grid's view (filters and sort) as SQL to copy.
#[tauri::command]
pub async fn view_sql(app: State<'_>, target: Target, request: PageRequest, query: Option<QuerySource>) -> AppResult<String> {
    browse::view_sql(&app, &target, &request, query.as_ref()).await
}

/// Forgets cached columns and row counts, so the next page reads the table as it is now.
#[tauri::command]
pub fn refresh_source(app: State<'_>, source_id: String) -> AppResult<()> {
    app.sessions.get(&source_id)?.forget_cached();
    Ok(())
}
