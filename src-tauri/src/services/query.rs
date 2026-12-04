use super::App;
use crate::core::memtable::MemTable;
use crate::core::QueryOutcome;
use crate::error::AppResult;
use serde::Serialize;
use std::time::Instant;

/// Results bigger than this are cut off (export the table itself for every row).
pub const RESULT_CAP: usize = 200_000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueryInfo {
    /// Set when the statement returned rows; page them with Target::Result.
    pub result_id: Option<String>,
    pub columns: Vec<String>,
    pub total: u64,
    pub truncated: bool,
    /// For statements that change data: "3 row(s) affected".
    pub message: String,
    pub note: String,
    pub ms: u64,
}

pub async fn run(app: &App, source_id: &str, db: Option<&str>, sql: &str) -> AppResult<QueryInfo> {
    let src = app.sessions.get(source_id)?;
    let sql = sql.trim().trim_end_matches(';').trim();
    let t0 = Instant::now();
    let outcome = src.driver.run(db, sql, RESULT_CAP).await?;
    let ms = t0.elapsed().as_millis() as u64;
    let mut note = if src.info.temporary_copy { "Ran on a temporary copy. Your file is not changed.".to_string() } else { String::new() };
    Ok(match outcome {
        QueryOutcome::Rows { columns, rows, truncated } => {
            if truncated {
                note = format!("Showing the first {RESULT_CAP} rows. Add a LIMIT or WHERE, or export the table itself for every row.");
            }
            let total = rows.len() as u64;
            let id = app.sessions.add_result(MemTable::new(columns.clone(), rows));
            QueryInfo { result_id: Some(id), columns, total, truncated, message: String::new(), note, ms }
        }
        QueryOutcome::Changed { message, .. } => {
            src.forget_cached();
            QueryInfo { result_id: None, columns: vec![], total: 0, truncated: false, message, note, ms }
        }
    })
}
