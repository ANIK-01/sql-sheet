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
