//! SQL Sheet back end. This file only wires the app together; logic lives in the modules:
//!
//! - `core`:     shared traits (Driver, Dialect), query builder, models
//! - `drivers`:  one folder per database (mysql, postgres, sqlite) + registry
//! - `net`:      SSH tunnel
//! - `files`:    .sql / CSV / XLSX import into a temporary SQLite copy
//! - `export`:   CSV / XLSX writers
//! - `store`:    saved connections, settings, keychain passwords
//! - `session`:  what's open right now
//! - `services`: what the app does (connect, browse, query, export)
//! - `commands`: thin functions the React UI calls

pub mod commands;
pub mod core;
pub mod drivers;
pub mod error;
pub mod export;
pub mod files;
pub mod net;
pub mod services;
pub mod session;
pub mod store;

use services::App;
use tauri::Manager;

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init()) // open the release page in the browser
        .plugin(tauri_plugin_process::init()) // restart after an update
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let data = app.path().app_data_dir()?;
            let temp_root = app.path().app_cache_dir()?.join("temp");
            files::temp::clean_leftovers(&temp_root); // copies left by a crash
            app.manage(App { sessions: Default::default(), store: store::Store::open(&data), temp_root });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::connections::driver_catalog,
            commands::connections::saved_connections,
            commands::connections::save_connection,
            commands::connections::delete_connection,
            commands::connections::test_connection,
            commands::connections::open_connection,
            commands::connections::close_source,
            commands::connections::forget_ssh_host,
            commands::files::open_file,
            commands::files::cancel_open_file,
            commands::browse::list_databases,
            commands::browse::list_tables,
            commands::browse::get_page,
            commands::browse::copy_page,
            commands::query::run_query,
            commands::export::export_view,
            commands::export::export_database,
            commands::settings::get_settings,
            commands::settings::save_settings,
            commands::settings::recent_files,
        ])
        .build(tauri::generate_context!())
        .expect("error while starting SQL Sheet")
        .run(|handle, event| {
            // close connections and delete temporary copies on the way out
            if let tauri::RunEvent::Exit = event {
                let app = handle.state::<App>();
                tauri::async_runtime::block_on(services::connect::close_all(&app));
            }
        });
}
