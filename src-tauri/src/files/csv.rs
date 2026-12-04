//! CSV / TSV files. The separator (, ; tab |) is detected from the first line; the first
//! row is the header. Numeric-looking values become numbers; codes like "00123" stay text.

use super::{writer::TableWriter, Job};
use crate::core::{value, Row};
use crate::error::{AppError, AppResult};
use std::io::{BufRead, BufReader, Read};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

/// Counts bytes read, for progress.
struct Counting<R> {
    inner: R,
    read: Arc<AtomicU64>,
}

impl<R: Read> Read for Counting<R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let n = self.inner.read(buf)?;
        self.read.fetch_add(n as u64, Ordering::Relaxed);
        Ok(n)
    }
}

pub fn detect_separator(first_line: &str) -> u8 {
    [b',', b';', b'\t', b'|']
        .into_iter()
        .max_by_key(|s| first_line.bytes().filter(|b| b == s).count())
        .unwrap_or(b',')
}

/// Reads rows from any CSV source, calling `on_row` for each (header included).
pub fn read_rows(source: impl Read, sep: u8, mut on_row: impl FnMut(Vec<String>) -> AppResult<()>) -> AppResult<()> {
    let mut rdr = csv::ReaderBuilder::new().has_headers(false).flexible(true).delimiter(sep).from_reader(source);
    let mut rec = csv::ByteRecord::new();
    loop {
        match rdr.read_byte_record(&mut rec) {
            Ok(false) => break,
            Ok(true) => on_row(rec.iter().map(|f| String::from_utf8_lossy(f).into_owned()).collect())?,
            Err(e) => return Err(AppError::msg(format!("CSV problem near line {}: {e}", rec.position().map(|p| p.line()).unwrap_or(0)))),
        }
    }
    Ok(())
}

pub fn import(path: &Path, copy: &Path, job: &mut Job) -> AppResult<(String, String)> {
    // separator from the first line (BOM skipped)
    let mut first = String::new();
    BufReader::new(std::fs::File::open(path)?).read_line(&mut first)?;
    let first = first.trim_start_matches('\u{feff}');
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or_default().to_ascii_lowercase();
    let sep = if ext == "tsv" { b'\t' } else { detect_separator(first) };

    let mut file = BufReader::new(std::fs::File::open(path)?);
    {
        let peek = file.fill_buf()?;
        if peek.starts_with(&[0xEF, 0xBB, 0xBF]) {
            file.consume(3);
        }
    }
    let read = Arc::new(AtomicU64::new(0));
    let source = Counting { inner: file, read: read.clone() };

    let name = path.file_stem().and_then(|s| s.to_str()).unwrap_or("data").to_string();
    let mut w = TableWriter::create(copy)?;
    let mut header: Option<usize> = None;
    let mut batch: Vec<Row> = Vec::with_capacity(5000);
    read_rows(source, sep, |row| {
        if row.len() == 1 && row[0].is_empty() {
            return Ok(()); // blank line
        }
        if header.is_none() {
            w.ensure(&name, &row, &[])?;
            header = Some(row.len());
            return Ok(());
        }
        batch.push(row.iter().map(|v| value::number_or_text(v)).collect());
        if batch.len() >= 5000 {
            w.insert(&name, None, std::mem::take(&mut batch))?;
            job.tick(read.load(Ordering::Relaxed), w.total_rows)?;
        }
        Ok(())
    })?;
    if header.is_none() {
        w.ensure(&name, &["col1".to_string()], &[])?;
    }
    w.insert(&name, None, batch)?;
    let rows = w.total_rows;
    w.finish()?;
    job.done(rows);
    Ok((if sep == b'\t' { "TSV file".into() } else { "CSV file".into() }, format!("{rows} row(s) read")))
}
