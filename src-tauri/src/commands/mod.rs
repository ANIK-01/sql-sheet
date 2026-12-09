//! The functions the React UI can call. Each one is a thin wrapper around a service, so
//! the logic stays testable without the UI. Names match `src/api/` on the front end.

pub mod browse;
pub mod change;
pub mod connections;
pub mod edit;
pub mod export;
pub mod export_sql;
pub mod files;
pub mod import_sql;
pub mod query;
pub mod settings;
pub mod structure;

pub type State<'a> = tauri::State<'a, crate::services::App>;
