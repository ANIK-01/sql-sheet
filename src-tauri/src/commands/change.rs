use super::State;
use crate::error::AppResult;
use crate::services::change::{self, Applied, Change, Preview};

/// The SQL a change will run (and, for deletes, how many rows), before it runs.
#[tauri::command]
pub async fn preview_change(app: State<'_>, source_id: String, change: Change) -> AppResult<Preview> {
    change::preview(&app, &source_id, &change).await
}

#[tauri::command]
pub async fn apply_change(app: State<'_>, source_id: String, change: Change) -> AppResult<Applied> {
    change::apply(&app, &source_id, &change).await
}
