//! Adding rows. The form shows the INSERT as readable SQL first; running it uses safe
//! literals for the database, so text with quotes or backslashes is stored exactly.

use super::App;
use crate::core::query::{self, Render};
use crate::core::{Column, QueryOutcome, TableRef};
use crate::error::{AppError, AppResult};
use serde::{Deserialize, Serialize};

/// One column set in the form. `value: None` means NULL. Columns not sent take their default.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CellValue {
    pub column: String,
    pub value: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InsertResult {
    pub affected: u64,
    /// Set for temporary copies: the row is gone when the file is closed.
    pub note: String,
}

fn pairs(cols: &[Column], values: &[CellValue]) -> AppResult<Vec<(String, Option<String>)>> {
    values
        .iter()
        .map(|v| {
            let col = cols.iter().find(|c| c.name == v.column).ok_or_else(|| AppError::msg(format!("No column named {}.", v.column)))?;
            if let Some(text) = &v.value {
                if query::is_numeric_type(&col.type_name) && !text.trim().is_empty() && !query::is_number(text) {
                    return Err(AppError::msg(format!("{} needs a number.", col.name)));
                }
            }
            Ok((v.column.clone(), v.value.clone()))
        })
        .collect()
}

/// Columns with what the form needs: type, NULL allowed, default, filled in automatically.
pub async fn columns(app: &App, source_id: &str, table: &TableRef) -> AppResult<Vec<Column>> {
    app.sessions.get(source_id)?.columns(table).await
}

/// The INSERT the form will run, for the preview and Copy SQL.
pub async fn insert_sql(app: &App, source_id: &str, table: &TableRef, values: &[CellValue]) -> AppResult<String> {
    let src = app.sessions.get(source_id)?;
    let cols = src.columns(table).await?;
    // the preview shows what was typed even before it's valid
    let raw: Vec<(String, Option<String>)> = values.iter().map(|v| (v.column.clone(), v.value.clone())).collect();
    Ok(query::insert(src.driver.dialect(), table, &cols, &raw, Render::Readable))
}

/// Adds the row.
pub async fn insert_row(app: &App, source_id: &str, table: &TableRef, values: &[CellValue]) -> AppResult<InsertResult> {
    let src = app.sessions.get(source_id)?;
    let cols = src.columns(table).await?;
    let pairs = pairs(&cols, values)?;
    let sql = query::insert(src.driver.dialect(), table, &cols, &pairs, Render::Run);
    let sql = sql.trim_end_matches(';');
    let affected = match src.driver.run(table.db.as_deref(), sql, 0).await? {
        QueryOutcome::Changed { affected, .. } => affected,
        QueryOutcome::Rows { .. } => 1,
    };
    src.forget_cached();
    let note = if src.info.temporary_copy {
        "Added to the temporary copy only. Your file is not changed; export the table to keep it.".to_string()
    } else {
        String::new()
    };
    Ok(InsertResult { affected, note })
}
