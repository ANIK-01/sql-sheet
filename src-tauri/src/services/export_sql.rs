//! SQL dumps: CREATE statements and INSERTs for a whole database or chosen tables, in a
//! file that loads back into the same kind of database (any name, any server).

use super::export::ExportInfo;
use super::{App, Target, View};
use crate::core::{query, Column, Driver, DumpEnc, TableDdl, TableInfo, TableKind, TableRef};
use crate::error::{AppError, AppResult};
use crate::export::sql_out::{write_inserts, InsertTarget, SqlFile};
use crate::session::Source;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DumpOptions {
    /// Tables and views to write, in this order (views go after every table).
    pub tables: Vec<TableRef>,
    pub structure: bool,
    pub data: bool,
    /// DROP … IF EXISTS before each CREATE.
    pub drop: bool,
    /// CREATE DATABASE and USE at the top (MySQL).
    pub create_database: bool,
    /// Triggers of the chosen tables; stored routines too when every table is chosen.
    pub objects: bool,
    pub rows_per_insert: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DumpProgress {
    pub table: String,
    pub done: usize,
    pub total: usize,
    pub rows: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DumpInfo {
    pub path: String,
    pub tables: usize,
    pub views: usize,
    pub objects: usize,
    pub rows: u64,
    pub seconds: f64,
}

fn same(a: &TableRef, b: &TableRef) -> bool {
    a.name == b.name && a.schema.as_deref().unwrap_or_default() == b.schema.as_deref().unwrap_or_default()
}

/// The chosen names, matched to what the database has now: (tables, views).
async fn chosen(src: &Source, db: &str, picks: &[TableRef]) -> AppResult<(Vec<TableInfo>, Vec<TableInfo>, bool)> {
    let all = src.driver.tables(db).await?;
    let all_tables = all.iter().filter(|t| t.kind == TableKind::Table).count();
    let found: Vec<TableInfo> = picks.iter().filter_map(|p| all.iter().find(|t| same(&t.table, p)).cloned()).collect();
    if found.is_empty() {
        return Err(AppError::msg("Choose at least one table to export."));
    }
    let (tables, views): (Vec<_>, Vec<_>) = found.into_iter().partition(|t| t.kind == TableKind::Table);
    let every = tables.len() == all_tables;
    Ok((tables, views, every))
}

/// How one table is rebuilt, as the file would have it (for the dialog's preview).
pub async fn preview(app: &App, source_id: &str, table: &TableRef, drop: bool) -> AppResult<String> {
    let src = app.sessions.get(source_id)?;
    let ddl = src.driver.table_ddl(table).await?;
    let mut out: Vec<String> = Vec::new();
    if drop {
        out.push(ddl.drop);
    }
    out.extend(ddl.before);
    out.extend(ddl.after);
    out.extend(ddl.links);
    Ok(out.join("\n"))
}

/// How each column is read and written in INSERTs: binary as hex, numbers without quotes.
fn encodings(d: &dyn crate::core::Dialect, cols: &[Column]) -> (Vec<String>, Vec<DumpEnc>) {
    cols
        .iter()
        .map(|c| match d.dump_value(&d.quote(&c.name), &c.type_name) {
            (e, DumpEnc::Plain) if query::is_numeric_type(&c.type_name) => (e, DumpEnc::Number),
            other => other,
        })
        .unzip()
}

/// The SELECT a dump reads a table with: generated columns left out, binary as hex.
async fn data_query(src: &Source, t: &TableRef, ddl: &TableDdl) -> AppResult<(String, Vec<String>, Vec<DumpEnc>)> {
    let d = src.driver.dialect();
    let cols: Vec<_> = src.columns(t).await?.into_iter().filter(|c| !ddl.skip_columns.contains(&c.name)).collect();
    let (exprs, enc) = encodings(d, &cols);
    let names = cols.into_iter().map(|c| c.name).collect();
    Ok((format!("SELECT {} FROM {}", exprs.join(", "), d.table(t)), names, enc))
}

/// The rows a table or query result shows (same filters and sort), as INSERTs into a table
/// named like it. Query results go into `name`, written for the database of `source_id`.
pub async fn export_inserts(app: &App, source_id: &str, target: &Target, view: &View, path: &str, name: &str) -> AppResult<ExportInfo> {
    let (d, table_sql, columns, enc, mut rx): (Arc<dyn Driver>, String, Vec<String>, Vec<DumpEnc>, _) = match target {
        Target::Table { source_id, table } => {
            let src = app.sessions.get(source_id)?;
            let d = src.driver.dialect();
            let cols = src.columns(table).await?;
            let ddl = src.driver.table_ddl(table).await.unwrap_or_default();
            let cols: Vec<Column> = cols.into_iter().filter(|c| !ddl.skip_columns.contains(&c.name)).collect();
            let (exprs, enc) = encodings(d, &cols);
            let mut s = query::select_exprs(d, table, &cols, &exprs.join(", "), &view.request());
            let (tx, rx) = tokio::sync::mpsc::channel(4);
            if let Some(pick) = &view.pick {
                // the ticked rows of the page they were ticked on
                s.sql.push_str(&format!(" LIMIT {} OFFSET {}", pick.limit.max(1), pick.offset));
                let page = src.driver.fetch(table.db.as_deref(), &s.sql, &s.params).await?;
                let _ = tx.send(pick.take(page.rows)).await;
            } else {
                src.driver.stream(table.db.as_deref(), &s.sql, &s.params, tx).await?;
            }
            let table_sql = d.dump_table(table);
            (src.driver.clone(), table_sql, cols.into_iter().map(|c| c.name).collect(), enc, rx)
        }
        Target::Result { .. } => {
            let stream = super::export::open_stream(app, target, view).await?;
            let src = app.sessions.get(source_id)?;
            let enc = vec![DumpEnc::Plain; stream.columns.len()];
            (src.driver.clone(), src.driver.dialect().quote(name), stream.columns, enc, stream.rx)
        }
    };
    let path_buf = PathBuf::from(path);
    let rows = tokio::task::spawn_blocking(move || -> AppResult<u64> {
        let dialect = d.dialect();
        let mut f = SqlFile::create(&path_buf)?;
        f.comment(&format!("SQL Sheet {} · {}", env!("CARGO_PKG_VERSION"), d.version()))?;
        let target = InsertTarget::new(dialect, &table_sql, &columns, "", enc, 500);
        let n = write_inserts(&mut f, dialect, &target, &mut rx, &AtomicBool::new(false), |_| {})?;
        f.finish()?;
        Ok(n)
    })
    .await
    .map_err(|e| AppError::msg(e.to_string()))?;
    match rows {
        Ok(rows) => Ok(ExportInfo { path: path.to_string(), rows, tables: 1 }),
        Err(e) => {
            let _ = std::fs::remove_file(path);
            Err(e)
        }
    }
}

pub async fn dump(app: &App, source_id: &str, db: &str, opts: &DumpOptions, path: &str, job_id: &str, report: impl Fn(DumpProgress)) -> AppResult<DumpInfo> {
    let src = app.sessions.get(source_id)?;
    let cancel = app.sessions.start_import(job_id);
    let started = Instant::now();
    let result = write_dump(&src, db, opts, path, &cancel, &report).await;
    app.sessions.end_import(job_id);
    match result {
        Ok((tables, views, objects, rows)) => Ok(DumpInfo { path: path.to_string(), tables, views, objects, rows, seconds: started.elapsed().as_secs_f64() }),
        Err(e) => {
            let _ = std::fs::remove_file(path); // no half-written file left behind
            Err(e)
        }
    }
}

async fn write_dump(src: &Arc<Source>, db: &str, opts: &DumpOptions, path: &str, cancel: &Arc<AtomicBool>, report: &impl Fn(DumpProgress)) -> AppResult<(usize, usize, usize, u64)> {
    let d = src.driver.dialect();
    let (tables, views, every) = chosen(src, db, &opts.tables).await?;
    let mut f = SqlFile::create(&PathBuf::from(path))?;
    f.comment(&format!("SQL Sheet {} SQL dump", env!("CARGO_PKG_VERSION")))?;
    f.comment(&format!("Server: {}", src.driver.version()))?;
    if !src.driver.flat() {
        f.comment(&format!("Database: {db}"))?;
    }
    f.blank()?;
    for l in d.dump_start() {
        f.line(&l)?;
    }
    if opts.create_database && src.info.driver == "mysql" {
        if let Some(create) = d.create_database(db, &Default::default()) {
            f.statement(&create.replacen("CREATE DATABASE ", "CREATE DATABASE IF NOT EXISTS ", 1))?;
            f.statement(&format!("USE {}", d.quote(db)))?;
        }
    }

    let total = tables.len();
    let mut rows = 0u64;
    let mut links = Vec::new();
    for (i, t) in tables.iter().enumerate() {
        if cancel.load(Ordering::Relaxed) {
            return Err(AppError::Canceled);
        }
        report(DumpProgress { table: t.label.clone(), done: i, total, rows });
        let ddl = src.driver.table_ddl(&t.table).await?;
        let name = d.dump_table(&t.table);
        f.blank()?;
        f.comment(&format!("Table {}", t.label))?;
        if opts.structure {
            if opts.drop {
                f.line(&ddl.drop)?;
            }
            for s in &ddl.before {
                f.line(s)?;
            }
        }
        if opts.data {
            let (sql, columns, enc) = data_query(src, &t.table, &ddl).await?;
            if !columns.is_empty() {
                let (tx, mut rx) = tokio::sync::mpsc::channel(4);
                src.driver.stream(t.table.db.as_deref(), &sql, &[], tx).await?;
                let target = InsertTarget::new(d, &name, &columns, &ddl.insert_extra, enc, opts.rows_per_insert);
                let written = Arc::new(AtomicU64::new(0));
                let mut writing = tokio::task::spawn_blocking({
                    let (driver, cancel, written) = (src.driver.clone(), cancel.clone(), written.clone());
                    move || {
                        let n = write_inserts(&mut f, driver.dialect(), &target, &mut rx, &cancel, |n| written.store(n, Ordering::Relaxed));
                        (f, n)
                    }
                });
                let (back, n) = loop {
                    tokio::select! {
                        done = &mut writing => break done.map_err(|e| AppError::msg(e.to_string()))?,
                        _ = tokio::time::sleep(Duration::from_millis(200)) => {
                            report(DumpProgress { table: t.label.clone(), done: i, total, rows: rows + written.load(Ordering::Relaxed) });
                        }
                    }
                };
                f = back;
                rows += n?;
            }
        }
        if opts.structure {
            for s in &ddl.after {
                f.line(s)?;
            }
            links.extend(ddl.links);
        }
    }
    if !links.is_empty() {
        f.blank()?;
        f.comment("Foreign keys")?;
        for l in &links {
            f.line(l)?;
        }
    }

    let mut objects = 0;
    if opts.structure && (!views.is_empty() || opts.objects) {
        let table_refs: Vec<TableRef> = if opts.objects { tables.iter().map(|t| t.table.clone()).collect() } else { vec![] };
        let view_refs: Vec<TableRef> = views.iter().map(|t| t.table.clone()).collect();
        for o in src.driver.schema_objects(db, &table_refs, &view_refs, opts.objects && every).await? {
            f.blank()?;
            f.comment(&format!("{} {}", capitalize(&o.kind), o.name))?;
            f.line(&o.text)?;
            if o.kind != "view" {
                objects += 1;
            }
        }
    }
    f.blank()?;
    for l in d.dump_end() {
        f.line(&l)?;
    }
    f.finish()?;
    report(DumpProgress { table: String::new(), done: total, total, rows });
    Ok((total, views.len(), objects, rows))
}

fn capitalize(s: &str) -> String {
    let mut c = s.chars();
    c.next().map(|f| f.to_uppercase().collect::<String>() + c.as_str()).unwrap_or_default()
}
