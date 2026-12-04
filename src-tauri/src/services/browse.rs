use super::{App, Target};
use crate::core::{query, Column, Page, PageRequest, TableInfo};
use crate::error::AppResult;

pub async fn databases(app: &App, source_id: &str) -> AppResult<Vec<String>> {
    app.sessions.get(source_id)?.driver.databases().await
}

pub async fn tables(app: &App, source_id: &str, db: &str) -> AppResult<Vec<TableInfo>> {
    app.sessions.get(source_id)?.driver.tables(db).await
}

/// One page of a table or a query result, sorted and filtered.
pub async fn page(app: &App, target: &Target, req: &PageRequest) -> AppResult<Page> {
    match target {
        Target::Result { result_id } => {
            let t = app.sessions.result(result_id)?;
            let page = t.lock().map_err(|_| crate::error::AppError::msg("Result is busy."))?.page(req);
            Ok(page)
        }
        Target::Table { source_id, table } => {
            let src = app.sessions.get(source_id)?;
            let d = &src.driver;
            let cols = src.columns(table).await?;
            let filter = req.filter_key();

            let total = match src.cached_count(table, &filter) {
                Some(n) => n,
                None => {
                    let known = if !req.has_filter() { d.known_count(table).await } else { None };
                    let n = match known {
                        Some(n) => n,
                        None => {
                            let c = query::count(d.dialect(), table, &cols, req);
                            let r = d.fetch(table.db.as_deref(), &c.sql, &c.params).await?;
                            r.rows.first().and_then(|x| x.first()).and_then(|v| v.as_u64().or_else(|| v.as_str().and_then(|s| s.parse().ok()))).unwrap_or(0)
                        }
                    };
                    src.set_count(table, &filter, n);
                    n
                }
            };

            let seek = if req.sort.is_none() && !req.has_filter() {
                d.seek_page(table, req.offset, req.limit, total).await?
            } else {
                None
            };
            let rows = match seek {
                Some(r) => r,
                None => {
                    let s = query::select_page(d.dialect(), table, &cols, req);
                    d.fetch(table.db.as_deref(), &s.sql, &s.params).await?
                }
            };
            let columns = if rows.columns.is_empty() { cols.iter().map(|c| c.name.clone()).collect() } else { rows.columns };
            let types = columns.iter().map(|n| cols.iter().find(|c| &c.name == n).map(|c| c.type_name.clone()).unwrap_or_default()).collect();
            Ok(Page { columns, types, rows: rows.rows, total })
        }
    }
}

/// What a query tab's result came from, so its view can be copied as SQL.
#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuerySource {
    pub source_id: String,
    pub sql: String,
}

/// The grid's current view (filters and sort) as SQL a person can copy and run.
pub async fn view_sql(app: &App, target: &Target, req: &PageRequest, query: Option<&QuerySource>) -> AppResult<String> {
    match target {
        Target::Table { source_id, table } => {
            let src = app.sessions.get(source_id)?;
            let cols = src.columns(table).await?;
            let d = src.driver.dialect();
            Ok(query::readable_select(d, &d.table(table), &cols, req))
        }
        Target::Result { result_id } => {
            let q = query.ok_or_else(|| crate::error::AppError::msg("Run the query again to copy its SQL."))?;
            let src = app.sessions.get(&q.source_id)?;
            let names = app.sessions.result(result_id)?.lock().map_err(|_| crate::error::AppError::msg("Result is busy."))?.columns.clone();
            let cols: Vec<Column> = names.into_iter().map(|name| Column { name, ..Default::default() }).collect();
            let inner = q.sql.trim().trim_end_matches(';').trim();
            if !req.has_filter() && req.sort.is_none() {
                return Ok(format!("{inner};"));
            }
            let from = format!("(\n{inner}\n) AS q");
            Ok(query::readable_select(src.driver.dialect(), &from, &cols, req))
        }
    }
}
