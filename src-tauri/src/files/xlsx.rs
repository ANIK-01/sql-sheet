//! Excel .xlsx files, read cell by cell (streaming), one table per sheet.
//! The first row of each sheet is the header.

use super::{writer::TableWriter, Job};
use crate::core::{value, Cell, Row};
use crate::error::{AppError, AppResult};
use calamine::{open_workbook, DataRef, Reader, Xlsx};
use std::path::Path;

fn cell(v: &DataRef) -> Cell {
    match v {
        DataRef::Empty => value::null(),
        DataRef::Int(i) => value::int(*i),
        DataRef::Float(f) => {
            if f.fract() == 0.0 && f.abs() < 9e15 { value::int(*f as i64) } else { value::float(*f) }
        }
        DataRef::String(s) => value::text(s.clone()),
        DataRef::SharedString(s) => value::text(*s),
        DataRef::Bool(b) => value::boolean(*b),
        DataRef::DateTime(d) => match d.as_datetime() {
            Some(dt) => {
                let s = dt.to_string(); // "2026-12-04 10:30:00"
                value::text(s.strip_suffix(" 00:00:00").unwrap_or(&s))
            }
            None => value::float(d.as_f64()),
        },
        DataRef::DateTimeIso(s) | DataRef::DurationIso(s) => value::text(s.clone()),
        DataRef::Error(e) => value::text(format!("#{e:?}")),
    }
}

pub fn import(path: &Path, copy: &Path, job: &mut Job) -> AppResult<(String, String)> {
    let mut book: Xlsx<_> = open_workbook(path).map_err(|e| AppError::msg(format!("Can't open this Excel file: {e}")))?;
    let names = book.sheet_names();
    let mut w = TableWriter::create(copy)?;
    for name in &names {
        let mut reader = book.worksheet_cells_reader(name).map_err(|e| AppError::msg(format!("Sheet {name}: {e}")))?;
        let mut header: Option<Vec<String>> = None;
        let (mut row_no, mut row): (Option<u32>, Row) = (None, Vec::new());
        let mut batch: Vec<Row> = Vec::with_capacity(5000);
        let flush_row = |row: Row, header: &mut Option<Vec<String>>, batch: &mut Vec<Row>, w: &mut TableWriter| -> AppResult<()> {
            if row.iter().all(|c| c.is_null()) {
                return Ok(());
            }
            if header.is_none() {
                let h: Vec<String> = row.iter().map(value::to_text).collect();
                w.ensure(name, &h, &[])?;
                *header = Some(h);
            } else {
                batch.push(row);
            }
            Ok(())
        };
        while let Some(c) = reader.next_cell().map_err(|e| AppError::msg(format!("Sheet {name}: {e}")))? {
            let (r, col) = c.get_position();
            if row_no != Some(r) {
                if row_no.is_some() {
                    flush_row(std::mem::take(&mut row), &mut header, &mut batch, &mut w)?;
                }
                row_no = Some(r);
            }
            let col = col as usize;
            if row.len() <= col {
                row.resize(col + 1, value::null());
            }
            row[col] = cell(c.get_value());
            if batch.len() >= 5000 {
                w.insert(name, None, std::mem::take(&mut batch))?;
                job.tick(0, w.total_rows)?;
            }
        }
        flush_row(row, &mut header, &mut batch, &mut w)?;
        if header.is_none() {
            w.ensure(name, &["col1".to_string()], &[])?;
        }
        w.insert(name, None, batch)?;
        job.tick(0, w.total_rows)?;
    }
    let (sheets, rows) = (w.table_count(), w.total_rows);
    w.finish()?;
    job.done(rows);
    Ok(("Excel workbook".into(), format!("{sheets} sheet(s), {rows} row(s) read")))
}
