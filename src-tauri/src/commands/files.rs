use super::State;
use crate::error::AppResult;
use crate::files::Progress;
use crate::services::connect;
use crate::session::SourceInfo;
use tauri::ipc::Channel;

#[tauri::command]
pub async fn open_file(app: State<'_>, path: String, import_id: String, on_progress: Channel<Progress>) -> AppResult<SourceInfo> {
    connect::open_file(&app, &path, &import_id, move |p| {
        let _ = on_progress.send(p);
    })
    .await
}

#[tauri::command]
pub fn cancel_open_file(app: State<'_>, import_id: String) {
    app.sessions.cancel_import(&import_id);
}
