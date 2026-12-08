use super::State;
use crate::core::TableRef;
use crate::error::AppResult;
use crate::services::export_sql::{self, DumpInfo, DumpOptions, DumpProgress};
use tauri::ipc::Channel;

/// How one table is rebuilt in a dump (CREATE, indexes, keys), for the export dialog.
#[tauri::command]
pub async fn dump_preview(app: State<'_>, source_id: String, table: TableRef, drop: bool) -> AppResult<String> {
    export_sql::preview(&app, &source_id, &table, drop).await
}

/// Writes a .sql dump. Cancel with cancel_open_file(job_id).
#[tauri::command]
pub async fn export_sql_dump(
    app: State<'_>,
    source_id: String,
    db: String,
    options: DumpOptions,
    path: String,
    job_id: String,
    on_progress: Channel<DumpProgress>,
) -> AppResult<DumpInfo> {
    export_sql::dump(&app, &source_id, &db, &options, &path, &job_id, move |p| {
        let _ = on_progress.send(p);
    })
    .await
}
