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
            if let Some(win) = app.get_webview_window("main") {
                fit_to_screen(&win); // hidden in tauri.conf.json until sized, so it doesn't jump
            }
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
            commands::browse::refresh_source,
            commands::structure::table_structure,
            commands::structure::table_create_sql,
            commands::browse::copy_page,
            commands::browse::view_sql,
            commands::edit::table_columns,
            commands::edit::insert_sql,
            commands::edit::insert_row,
            commands::change::preview_change,
            commands::change::apply_change,
            commands::export_sql::dump_preview,
            commands::export_sql::export_sql_dump,
            commands::export_sql::export_view_sql,
            commands::import_sql::inspect_sql_file,
            commands::import_sql::import_sql_file,
            commands::query::run_query,
            commands::export::export_view,
            commands::export::export_database,
            commands::settings::get_settings,
            commands::settings::save_settings,
            commands::settings::recent_files,
            commands::settings::forget_recent_file,
            commands::settings::clear_recent_files,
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

/// Opens at 1280×800 when it fits, otherwise smaller, so the bottom never sits under the
/// taskbar on small or scaled screens. Centered in the space the taskbar leaves free.
fn fit_to_screen(win: &tauri::WebviewWindow) {
    let Ok(Some(monitor)) = win.current_monitor().or_else(|_| win.primary_monitor()) else {
        let _ = win.show();
        return;
    };
    let area = monitor.work_area(); // the screen minus the taskbar, in physical pixels
    let scale = monitor.scale_factor();
    let (free_w, free_h) = (area.size.width as f64 / scale, area.size.height as f64 / scale);
    let width = 1280f64.min(free_w * 0.94);
    let height = 800f64.min(free_h * 0.92 - 32.0); // room for the title bar
    let _ = win.set_size(tauri::LogicalSize::new(width, height));
    // center the whole window, title bar included; its real size is only known once shown,
    // so fall back to the inner size plus a typical title bar
    let (w, h) = ((width * scale) as i32, ((height + 32.0) * scale) as i32);
    let (w, h) = match win.outer_size() {
        Ok(o) if o.width as i32 >= w && o.height as i32 >= h - (32.0 * scale) as i32 => (o.width as i32, o.height as i32),
        _ => (w, h),
    };
    let x = area.position.x + (area.size.width as i32 - w).max(0) / 2;
    let y = area.position.y + (area.size.height as i32 - h).max(0) / 2;
    let _ = win.set_position(tauri::PhysicalPosition::new(x, y));
    let _ = win.show();
}
