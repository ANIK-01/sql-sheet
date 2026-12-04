use super::RowStream;
use crate::core::{value, value::to_text, Cell};
use crate::error::{AppError, AppResult};
use rust_xlsxwriter::{Format, Workbook, Worksheet};
use serde_json::Value;
use std::collections::HashSet;
use std::path::Path;

/// Excel's row limit minus the header row.
pub const MAX_SHEET_ROWS: u64 = 1_048_575;
const MAX_TEXT: usize = 32_767;

/// One sheet to write. `open` is called right before the sheet is written, so with many
/// tables only one is being read at a time.
pub trait SheetSource: Send {
    fn name(&self) -> String;
    fn open(&mut self) -> AppResult<RowStream>;
}

fn xerr(e: rust_xlsxwriter::XlsxError) -> AppError {
    AppError::msg(format!("Excel export failed: {e}"))
}

/// Sheet names: at most 31 characters, none of []:*?/\ and unique (case-insensitive).
fn sheet_name(name: &str, used: &mut HashSet<String>) -> String {
    let base: String = name.chars().map(|c| if "[]:*?/\\".contains(c) { '_' } else { c }).collect();
    let base = base.trim_matches('\'').chars().take(31).collect::<String>();
    let base = if base.is_empty() { "Sheet".to_string() } else { base };
    let (mut n, mut i) = (base.clone(), 2);
    while used.contains(&n.to_lowercase()) {
        let sfx = format!(" ({i})");
        n = format!("{}{sfx}", base.chars().take(31 - sfx.chars().count()).collect::<String>());
        i += 1;
    }
    used.insert(n.to_lowercase());
    n
}

fn write_cell(ws: &mut Worksheet, row: u32, col: u16, c: &Cell) -> AppResult<()> {
    match c {
        Value::Null => {}
        Value::Bool(b) => {
            ws.write_boolean(row, col, *b).map_err(xerr)?;
        }
        Value::Number(n) => {
            ws.write_number(row, col, n.as_f64().unwrap_or(0.0)).map_err(xerr)?;
        }
        Value::String(s) if value::plain_number(s).is_some() => {
            // exact decimals from the database (e.g. "482.50") become real Excel numbers
            ws.write_number(row, col, value::plain_number(s).unwrap_or(0.0)).map_err(xerr)?;
        }
        other => {
            let s = to_text(other);
            let s: String = if s.chars().count() > MAX_TEXT { s.chars().take(MAX_TEXT).collect() } else { s };
            ws.write_string(row, col, s).map_err(xerr)?;
        }
    }
    Ok(())
}

/// Writes the sheets to an .xlsx file with a bold, frozen header row. Tables over Excel's
/// row limit continue on "name 2", "name 3"... Blocking: call on a worker thread.
pub fn write_xlsx(path: &Path, sheets: Vec<Box<dyn SheetSource>>, max_rows: u64) -> AppResult<u64> {
    let mut book = Workbook::new();
    let bold = Format::new().set_bold();
    let mut used = HashSet::new();
    let mut count = 0u64;
    for mut src in sheets {
        let base = src.name();
        let mut stream = src.open()?;
        let columns = stream.columns.clone();
        let mut part = 0;
        let mut rows_in_sheet = max_rows; // forces a new sheet on the first row
        let mut sheet_index: Option<usize> = None;
        let mut new_sheet = |book: &mut Workbook, sample: &[Vec<Cell>], part: &mut u32| -> AppResult<usize> {
            *part += 1;
            let ws = book.add_worksheet_with_constant_memory().map_err(xerr)?;
            let title = if *part > 1 { format!("{base} {part}") } else { base.clone() };
            ws.set_name(sheet_name(&title, &mut used)).map_err(xerr)?;
            for (i, c) in columns.iter().enumerate() {
                ws.write_string_with_format(0, i as u16, c, &bold).map_err(xerr)?;
                let mut width = c.chars().count();
                for r in sample.iter().take(200) {
                    if let Some(v) = r.get(i) {
                        width = width.max(to_text(v).chars().count().min(60));
                    }
                }
                ws.set_column_width(i as u16, (width.max(6) + 2) as f64).map_err(xerr)?;
            }
            ws.set_freeze_panes(1, 0).map_err(xerr)?;
            Ok(book.worksheets().len() - 1)
        };
        while let Some(batch) = stream.rx.blocking_recv() {
            for r in &batch {
                if rows_in_sheet >= max_rows {
                    sheet_index = Some(new_sheet(&mut book, &batch, &mut part)?);
                    rows_in_sheet = 0;
                }
                let ws = book.worksheet_from_index(sheet_index.unwrap()).map_err(xerr)?;
                let row = (rows_in_sheet + 1) as u32;
                for (c, v) in r.iter().enumerate().take(16_384) {
                    write_cell(ws, row, c as u16, v)?;
                }
                rows_in_sheet += 1;
                count += 1;
            }
        }
        if sheet_index.is_none() {
            new_sheet(&mut book, &[], &mut part)?; // empty table: header only
        }
    }
    if book.worksheets().is_empty() {
        return Err(AppError::msg("There is nothing to export."));
    }
    book.save(path).map_err(xerr)?;
    Ok(count)
}
