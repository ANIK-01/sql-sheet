use super::RowStream;
use crate::core::{value::to_text, Cell, Row};
use crate::error::{AppError, AppResult};
use std::io::Write;
use std::path::Path;

fn needs_quotes(s: &str) -> bool {
    s.contains([',', '"', '\r', '\n', ';']) || s.starts_with(' ') || s.ends_with(' ')
}

fn field(c: &Cell, out: &mut String) {
    let s = to_text(c);
    if needs_quotes(&s) {
        out.push('"');
        out.push_str(&s.replace('"', "\"\""));
        out.push('"');
    } else {
        out.push_str(&s);
    }
}

fn line(cells: &[Cell], out: &mut String) {
    for (i, c) in cells.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        field(c, out);
    }
    out.push_str("\r\n");
}

/// UTF-8 with a BOM so Excel shows accents and non-English text correctly. Blocking: call it
/// on a worker thread. Returns the number of rows written.
pub fn write_csv(path: &Path, mut stream: RowStream) -> AppResult<u64> {
    let file = std::fs::File::create(path).map_err(|e| AppError::msg(format!("Can't write {}: {e}", path.display())))?;
    let mut w = std::io::BufWriter::with_capacity(1 << 20, file);
    w.write_all("\u{feff}".as_bytes())?;
    let mut buf = String::new();
    let header: Vec<Cell> = stream.columns.iter().map(|c| Cell::String(c.clone())).collect();
    line(&header, &mut buf);
    let mut count = 0u64;
    while let Some(batch) = stream.rx.blocking_recv() {
        for r in &batch {
            line(r, &mut buf);
        }
        count += batch.len() as u64;
        w.write_all(buf.as_bytes())?;
        buf.clear();
    }
    w.write_all(buf.as_bytes())?;
    w.flush()?;
    Ok(count)
}

/// Tab-separated text for the clipboard (pastes straight into Excel / Google Sheets).
pub fn to_tsv(columns: &[String], rows: &[Row]) -> String {
    let clean = |s: String| s.replace(['\t', '\r', '\n'], " ");
    let mut out = columns.iter().map(|c| clean(c.clone())).collect::<Vec<_>>().join("\t");
    for r in rows {
        out.push('\n');
        out.push_str(&r.iter().map(|c| clean(to_text(c))).collect::<Vec<_>>().join("\t"));
    }
    out
}
