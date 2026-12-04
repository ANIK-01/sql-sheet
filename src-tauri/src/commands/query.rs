use super::State;
use crate::error::AppResult;
use crate::services::query::{self, QueryInfo};

#[tauri::command]
pub async fn run_query(app: State<'_>, source_id: String, db: Option<String>, sql: String) -> AppResult<QueryInfo> {
    query::run(&app, &source_id, db.as_deref(), &sql).await
}
