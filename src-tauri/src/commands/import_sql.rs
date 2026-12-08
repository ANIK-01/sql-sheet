use super::State;
use crate::error::AppResult;
use crate::files::Progress;
use crate::services::import_sql::{self, SqlFileInfo, SqlImportResult};
use tauri::ipc::Channel;

/// Size and kind of a .sql file, before it is run.
#[tauri::command]
pub async fn inspect_sql_file(app: State<'_>, source_id: String, path: String) -> AppResult<SqlFileInfo> {
    import_sql::inspect(&app, &source_id, &path).await
}

/// Runs every statement of a .sql file in a database. Cancel with cancel_open_file(import_id).
#[tauri::command]
pub async fn import_sql_file(
    app: State<'_>,
    source_id: String,
    db: Option<String>,
    path: String,
    import_id: String,
    on_progress: Channel<Progress>,
) -> AppResult<SqlImportResult> {
    import_sql::run(&app, &source_id, db.as_deref(), &path, &import_id, move |p| {
        let _ = on_progress.send(p);
    })
    .await
}
