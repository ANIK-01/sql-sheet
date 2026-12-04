//! SQL Sheet back end. This file only wires the app together; logic lives in the modules.

pub mod core;
pub mod drivers;
pub mod error;
pub mod export;
pub mod files;
pub mod net;
pub mod store;

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .run(tauri::generate_context!())
        .expect("error while running SQL Sheet");
}
