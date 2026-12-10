//! Changes to databases, tables and rows. Each change can be previewed as readable SQL
//! (shown, with Copy SQL, before anything runs) and then applied.

use super::App;
use crate::core::change::{self, RowPlan};
use crate::core::query::Render;
use crate::core::{AlterOp, Cell, DatabaseOptions, PageRequest, QueryOutcome, TableDef, TableRef};
use crate::error::{AppError, AppResult};
use crate::session::Source;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum Change {
    CreateDatabase { name: String, options: DatabaseOptions },
    DropDatabase { name: String },
    CreateTable { db: Option<String>, table: TableDef },
    DropTable { table: TableRef },
    EmptyTable { table: TableRef },
    /// Rows ticked in the grid: `columns` are the page's columns, `rows` their values.
    DeleteRows { table: TableRef, columns: Vec<String>, rows: Vec<Vec<Cell>> },
    /// Every row matching the grid's filters.
    DeleteMatching { table: TableRef, request: PageRequest },
    /// One cell edited in its popup: the row as shown (`columns`, `row`), the column and its new
    /// value (None = NULL).
    UpdateCell { table: TableRef, columns: Vec<String>, row: Vec<Cell>, column: String, value: Option<String> },
    /// Cells edited in the grid, saved together: each row as shown and its new values.
    UpdateRows { table: TableRef, columns: Vec<String>, rows: Vec<RowEdit> },
    /// Edits made on the structure tab.
    AlterTable { table: TableRef, ops: Vec<AlterOp> },
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub sql: String,
    /// How rows are found, for deletes.
    pub note: String,
    /// Rows affected, where it can be known first (delete matching).
    pub count: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Applied {
    pub affected: u64,
    /// The table or database it made, so the UI can open it.
    pub table: Option<TableRef>,
    pub note: String,
}

fn check<T>(r: Result<T, String>) -> AppResult<T> {
    r.map_err(AppError::msg)
}

/// The SQL statements a change runs, in the form asked for.
async fn statements(src: &Source, change: &Change, render: Render) -> AppResult<(Vec<String>, String, Option<TableRef>)> {
    let d = src.driver.dialect();
    Ok(match change {
        Change::CreateDatabase { name, options } => (vec![check(change::create_database(d, name, options))?], String::new(), None),
        Change::DropDatabase { name } => (vec![check(change::drop_database(d, name))?], String::new(), None),
        Change::CreateTable { db, table } => {
            let t = d.new_table(db.as_deref(), &table.name);
            (vec![check(change::create_table(d, &t, table))?], String::new(), Some(t))
        }
        Change::DropTable { table } => (vec![change::drop_table(d, table)], String::new(), None),
        Change::EmptyTable { table } => (vec![change::empty_table(d, table)], String::new(), None),
        Change::DeleteRows { table, columns, rows } => {
            let cols = src.columns(table).await?;
            let RowPlan { statements, how } = check(change::delete_rows(d, table, &cols, columns, rows, render))?;
            (statements, how, None)
        }
        Change::DeleteMatching { table, request } => {
            let cols = src.columns(table).await?;
            (vec![check(change::delete_matching(d, table, &cols, request, render))?], String::new(), None)
        }
        Change::AlterTable { table, ops } => {
            let current = src.driver.structure(table).await?;
            (check(d.alter_table(table, &current, ops))?, String::new(), None)
        }
        Change::UpdateRows { table, columns, rows } => {
            let cols = src.columns(table).await?;
            let mut stmts = Vec::new();
            let mut how = String::new();
            for (i, r) in rows.iter().enumerate() {
                let sets: Vec<(String, Option<String>)> = r.set.iter().map(|c| (c.column.clone(), c.value.clone())).collect();
                let plan = change::update_row(d, table, &cols, columns, &r.row, &sets, render).map_err(|e| AppError::msg(format!("Row {}: {e}", i + 1)))?;
                stmts.extend(plan.statements);
                how = plan.how;
            }
            (stmts, how, None)
        }
        Change::UpdateCell { table, columns, row, column, value } => {
            let cols = src.columns(table).await?;
            let RowPlan { statements, how } = check(change::update_cell(d, table, &cols, columns, row, column, value.as_deref(), render))?;
            (statements, how, None)
        }
    })
}

/// Which database a change runs in.
fn run_db(change: &Change) -> Option<String> {
    match change {
        Change::CreateDatabase { .. } | Change::DropDatabase { .. } => None,
        Change::CreateTable { db, .. } => db.clone(),
        Change::DropTable { table } | Change::EmptyTable { table } | Change::DeleteRows { table, .. } | Change::DeleteMatching { table, .. } | Change::UpdateCell { table, .. } | Change::UpdateRows { table, .. } | Change::AlterTable { table, .. } => table.db.clone(),
    }
}

pub async fn preview(app: &App, source_id: &str, change: &Change) -> AppResult<Preview> {
    let src = app.sessions.get(source_id)?;
    let (stmts, note, _) = statements(&src, change, Render::Readable).await?;
    let count = match change {
        Change::DeleteMatching { table, request } => {
            let cols = src.columns(table).await?;
            let c = crate::core::query::count(src.driver.dialect(), table, &cols, request);
            let r = src.driver.fetch(table.db.as_deref(), &c.sql, &c.params).await?;
            r.rows.first().and_then(|r| r.first()).and_then(|v| v.as_u64().or_else(|| v.as_str().and_then(|s| s.parse().ok())))
        }
        Change::DeleteRows { rows, .. } => Some(rows.len() as u64),
        Change::UpdateCell { .. } => Some(1),
        _ => None,
    };
    Ok(Preview { sql: stmts.join("\n"), note, count })
}

pub async fn apply(app: &App, source_id: &str, change: &Change) -> AppResult<Applied> {
    let src = app.sessions.get(source_id)?;
    let (stmts, _, table) = statements(&src, change, Render::Run).await?;
    if matches!(change, Change::UpdateRows { .. }) {
        return save_rows(&src, change, &stmts, table).await;
    }
    if let Change::DropDatabase { name } = change {
        src.driver.release_db(name).await; // Postgres can't drop a database it is connected to
    }
    let db = run_db(change);
    let mut affected = 0;
    for (i, sql) in stmts.iter().enumerate() {
        let outcome = src.driver.run(db.as_deref(), sql.trim().trim_end_matches(';'), 0).await;
        let outcome = match outcome {
            Ok(o) => o,
            // say which statement failed, and that the ones before it ran (DDL can't be undone)
            Err(e) if i > 0 => {
                src.forget_cached();
                return Err(AppError::msg(format!("{e}\n\nIt stopped at:\n{sql}\nThe {i} statement(s) before it were applied.")));
            }
            Err(e) => return Err(e),
        };
        match outcome {
            QueryOutcome::Changed { affected: n, .. } => affected += n,
            QueryOutcome::Rows { .. } => {}
        }
    }
    src.forget_cached();
    if matches!(change, Change::UpdateCell { .. }) && affected == 0 {
        return Ok(Applied { affected, table, note: "No row changed. It may already hold this value, or it was changed or deleted since the page loaded: refresh to check.".into() });
    }
    let note = if src.info.temporary_copy {
        "Changed in the temporary copy only. Your file is not changed; export to keep it.".to_string()
    } else {
        String::new()
    };
    Ok(Applied { affected, table, note })
}

/// One row edited in the grid: the row as the page shows it, and the cells that change.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RowEdit {
    pub row: Vec<Cell>,
    pub set: Vec<CellSet>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CellSet {
    pub column: String,
    pub value: Option<String>,
}

/// Saves grid edits on one connection in one transaction: all rows change, or none do.
async fn save_rows(src: &crate::session::Source, change: &Change, stmts: &[String], table: Option<TableRef>) -> AppResult<Applied> {
    let db = run_db(change);
    let mut script = src.driver.script(db.as_deref()).await?;
    script.exec("BEGIN").await?;
    let mut affected = 0;
    let mut missed = 0;
    for (i, sql) in stmts.iter().enumerate() {
        match script.exec(sql.trim().trim_end_matches(';')).await {
            Ok(n) => {
                affected += n;
                if n == 0 {
                    missed += 1;
                }
            }
            Err(e) => {
                let _ = script.exec("ROLLBACK").await;
                return Err(AppError::msg(format!("Row {} of {}: {e}\nNothing was saved.", i + 1, stmts.len())));
            }
        }
    }
    script.exec("COMMIT").await?;
    drop(script);
    src.forget_cached();
    let note = if missed > 0 {
        format!("{missed} row(s) didn't change: they may already hold these values, or were changed or deleted since the page loaded. Refresh to check.")
    } else if src.info.temporary_copy {
        "Changed in the temporary copy only. Your file is not changed; export to keep it.".to_string()
    } else {
        String::new()
    };
    Ok(Applied { affected, table, note })
}
