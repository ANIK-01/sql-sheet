use super::{App, Target, View};
use crate::core::{query, PageRequest, TableKind};
use crate::error::{AppError, AppResult};
use crate::export::{self, RowStream, SheetSource, MAX_SHEET_ROWS};
use crate::session::Source;
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::Arc;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportInfo {
    pub path: String,
    pub rows: u64,
    pub tables: usize,
}

/// Starts reading every row of a table or result (filtered and sorted like the grid), or
/// only the ticked rows of one page.
pub(super) async fn open_stream(app: &App, target: &Target, view: &View) -> AppResult<RowStream> {
    if let Some(pick) = &view.pick {
        let page = super::browse::page(app, target, &pick.page(view.request())).await?;
        return Ok(RowStream::from_batches(page.columns, vec![pick.take(page.rows)]));
    }
    match target {
        Target::Result { result_id } => {
            let t = app.sessions.result(result_id)?;
            let mut t = t.lock().map_err(|_| AppError::msg("Result is busy."))?;
            let batches = t.batches(&view.request(), 5000);
            Ok(RowStream::from_batches(t.columns.clone(), batches))
        }
        Target::Table { source_id, table } => {
            let src = app.sessions.get(source_id)?;
            table_stream(&src, table, &view.request()).await
        }
    }
}

async fn table_stream(src: &Source, table: &crate::core::TableRef, req: &PageRequest) -> AppResult<RowStream> {
    let cols = src.columns(table).await?;
    let s = query::select_all(src.driver.dialect(), table, &cols, req);
    let (tx, rx) = tokio::sync::mpsc::channel(4);
    let columns = src.driver.stream(table.db.as_deref(), &s.sql, &s.params, tx).await?;
    Ok(RowStream { columns, rx })
}

/// Exports one table or query result to CSV or XLSX (by the file's extension).
pub async fn export_one(app: &App, target: &Target, view: &View, path: &str, name: &str) -> AppResult<ExportInfo> {
    let stream = open_stream(app, target, view).await?;
    let p = PathBuf::from(path);
    let xlsx = is_xlsx(&p);
    let name = name.to_string();
    let rows = tokio::task::spawn_blocking(move || -> AppResult<u64> {
        if xlsx {
            struct Once(String, Option<RowStream>);
            impl SheetSource for Once {
                fn name(&self) -> String {
                    self.0.clone()
                }
                fn open(&mut self) -> AppResult<RowStream> {
                    self.1.take().ok_or_else(|| AppError::msg("Already exported."))
                }
            }
            export::write_xlsx(&p, vec![Box::new(Once(name, Some(stream)))], MAX_SHEET_ROWS)
        } else {
            export::write_csv(&p, stream)
        }
    })
    .await
    .map_err(|e| AppError::msg(e.to_string()))??;
    Ok(ExportInfo { path: path.to_string(), rows, tables: 1 })
}

fn is_xlsx(p: &Path) -> bool {
    p.extension().map(|e| e.eq_ignore_ascii_case("xlsx")).unwrap_or(false)
}

/// Every table of a database: one workbook with a sheet per table, or one CSV per table
/// into a folder.
pub async fn export_database(app: &App, source_id: &str, db: &str, path: &str) -> AppResult<ExportInfo> {
    let src = app.sessions.get(source_id)?;
    let tables: Vec<_> = src.driver.tables(db).await?.into_iter().filter(|t| t.kind == TableKind::Table).collect();
    if tables.is_empty() {
        return Err(AppError::msg("There are no tables to export."));
    }
    let n = tables.len();
    let target = PathBuf::from(path);
    if is_xlsx(&target) {
        // each sheet's rows are read only when that sheet is written
        struct Lazy {
            src: Arc<Source>,
            table: crate::core::TableRef,
            label: String,
            rt: tokio::runtime::Handle,
        }
        impl SheetSource for Lazy {
            fn name(&self) -> String {
                self.label.clone()
            }
            fn open(&mut self) -> AppResult<RowStream> {
                self.rt.block_on(table_stream(&self.src, &self.table, &PageRequest::default()))
            }
        }
        let rt = tokio::runtime::Handle::current();
        let sheets: Vec<Box<dyn SheetSource>> = tables
            .into_iter()
            .map(|t| Box::new(Lazy { src: src.clone(), table: t.table, label: t.label, rt: rt.clone() }) as Box<dyn SheetSource>)
            .collect();
        let rows = tokio::task::spawn_blocking(move || export::write_xlsx(&target, sheets, MAX_SHEET_ROWS))
            .await
            .map_err(|e| AppError::msg(e.to_string()))??;
        Ok(ExportInfo { path: path.to_string(), rows, tables: n })
    } else {
        std::fs::create_dir_all(&target)?;
        let mut rows = 0;
        for t in tables {
            let stream = table_stream(&src, &t.table, &PageRequest::default()).await?;
            let file = target.join(format!("{}.csv", export::safe_file_name(&t.label)));
            rows += tokio::task::spawn_blocking(move || export::write_csv(&file, stream))
                .await
                .map_err(|e| AppError::msg(e.to_string()))??;
        }
        Ok(ExportInfo { path: path.to_string(), rows, tables: n })
    }
}

/// The page on screen as tab-separated text, for the clipboard.
pub async fn copy_page(app: &App, target: &Target, req: &PageRequest) -> AppResult<String> {
    let page = super::browse::page(app, target, req).await?;
    Ok(export::to_tsv(&page.columns, &page.rows))
}
