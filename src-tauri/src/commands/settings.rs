use super::State;
use crate::error::AppResult;
use crate::store::{RecentFile, Settings};

#[tauri::command]
pub fn get_settings(app: State<'_>) -> Settings {
    app.store.settings()
}

#[tauri::command]
pub fn save_settings(app: State<'_>, settings: Settings) -> AppResult<Settings> {
    app.store.set_settings(settings)
}

#[tauri::command]
pub fn recent_files(app: State<'_>) -> Vec<RecentFile> {
    app.store.recent_files()
}

/// Removes one file from Recent files; the file stays where it is.
#[tauri::command]
pub fn forget_recent_file(app: State<'_>, path: String) -> AppResult<Vec<RecentFile>> {
    app.store.forget_recent(&path)?;
    Ok(app.store.recent_files())
}

/// Empties Recent files; no file is touched.
#[tauri::command]
pub fn clear_recent_files(app: State<'_>) -> AppResult<Vec<RecentFile>> {
    app.store.clear_recent()?;
    Ok(app.store.recent_files())
}
