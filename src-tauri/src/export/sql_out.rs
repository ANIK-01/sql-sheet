//! SQL output: INSERT statements from a row stream, used by database dumps and by the
//! SQL export of a table, a query result or ticked rows.

use crate::core::{Cell, Dialect, DumpEnc};
use crate::error::{AppError, AppResult};
use std::io::Write;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use tokio::sync::mpsc;

/// A .sql file being written. Lines end in \n; every statement ends in ;.
pub struct SqlFile {
    w: std::io::BufWriter<std::fs::File>,
}

impl SqlFile {
    pub fn create(path: &Path) -> AppResult<Self> {
        let file = std::fs::File::create(path).map_err(|e| AppError::msg(format!("Can't write {}: {e}", path.display())))?;
        Ok(SqlFile { w: std::io::BufWriter::with_capacity(1 << 20, file) })
    }

    pub fn line(&mut self, s: &str) -> AppResult<()> {
        self.w.write_all(s.as_bytes())?;
        self.w.write_all(b"\n")?;
        Ok(())
    }

    /// One statement, with a ; added if it has none.
    pub fn statement(&mut self, s: &str) -> AppResult<()> {
        let s = s.trim_end();
        if s.ends_with(';') { self.line(s) } else { self.line(&format!("{s};")) }
    }

    pub fn comment(&mut self, s: &str) -> AppResult<()> {
        self.line(&format!("-- {s}"))
    }

    pub fn blank(&mut self) -> AppResult<()> {
        self.line("")
    }

    pub fn finish(mut self) -> AppResult<()> {
        self.w.flush()?;
        Ok(())
    }
}

/// One value as a SQL literal.
pub fn literal(d: &dyn Dialect, c: &Cell, enc: DumpEnc) -> String {
    match (c, enc) {
        (Cell::Null, _) => "NULL".into(),
        (Cell::String(s), DumpEnc::Literal) => s.clone(),
        (Cell::String(s), DumpEnc::Hex) => d.hex_literal(s),
        (Cell::Number(n), _) => n.to_string(),
        (Cell::Bool(b), _) => if *b { "TRUE" } else { "FALSE" }.into(),
        (Cell::String(s), DumpEnc::Number) if crate::core::query::is_number(s) => s.trim().to_string(),
        (Cell::String(s), _) => d.readable_text(s),
        (other, _) => d.readable_text(&other.to_string()),
    }
}

/// Where the rows go: `INSERT INTO t (a, b)` plus anything after the column list.
pub struct InsertTarget {
    pub head: String,
    pub enc: Vec<DumpEnc>,
    /// Rows in one INSERT statement.
    pub per_insert: usize,
}

impl InsertTarget {
    pub fn new(d: &dyn Dialect, table_sql: &str, columns: &[String], extra: &str, enc: Vec<DumpEnc>, per_insert: usize) -> Self {
        let names: Vec<String> = columns.iter().map(|c| d.quote(c)).collect();
        let extra = if extra.is_empty() { String::new() } else { format!(" {extra}") };
        InsertTarget { head: format!("INSERT INTO {table_sql} ({}){extra} VALUES", names.join(", ")), enc, per_insert: per_insert.max(1) }
    }
}

/// Writes every row from `rx` as multi-row INSERTs. Blocking: call it on a worker thread.
/// `progress` gets the running row count after each batch. Returns the rows written.
pub fn write_inserts(
    f: &mut SqlFile,
    d: &dyn Dialect,
    t: &InsertTarget,
    rx: &mut mpsc::Receiver<Vec<crate::core::Row>>,
    cancel: &AtomicBool,
    mut progress: impl FnMut(u64),
) -> AppResult<u64> {
    let mut count = 0u64;
    let mut in_stmt = 0usize;
    let mut buf = String::new();
    while let Some(batch) = rx.blocking_recv() {
        if cancel.load(Ordering::Relaxed) {
            return Err(AppError::Canceled);
        }
        for row in &batch {
            if in_stmt == 0 {
                buf.push_str(&t.head);
                buf.push('\n');
            } else {
                buf.push_str(",\n");
            }
            buf.push('(');
            for (i, c) in row.iter().enumerate() {
                if i > 0 {
                    buf.push_str(", ");
                }
                buf.push_str(&literal(d, c, t.enc.get(i).copied().unwrap_or(DumpEnc::Plain)));
            }
            buf.push(')');
            in_stmt += 1;
            if in_stmt >= t.per_insert {
                buf.push_str(";\n");
                in_stmt = 0;
            }
        }
        count += batch.len() as u64;
        f.w.write_all(buf.as_bytes())?;
        buf.clear();
        progress(count);
    }
    if in_stmt > 0 {
        f.w.write_all(b";\n")?;
    }
    Ok(count)
}

/// Puts views after the views they read from (by name in their text); the rest keep their order.
pub fn order_by_use<T>(items: Vec<T>, name: impl Fn(&T) -> String, text: impl Fn(&T) -> String) -> Vec<T> {
    let names: Vec<String> = items.iter().map(&name).collect();
    let texts: Vec<String> = items.iter().map(&text).collect();
    let n = items.len();
    let uses = |i: usize, j: usize| i != j && texts[i].contains(&names[j]);
    let mut placed = vec![false; n];
    let mut order = Vec::with_capacity(n);
    while order.len() < n {
        let before = order.len();
        for i in 0..n {
            if !placed[i] && (0..n).all(|j| placed[j] || !uses(i, j)) {
                placed[i] = true;
                order.push(i);
            }
        }
        if order.len() == before {
            // a cycle (or a name inside another's text by chance): keep the rest as they are
            order.extend((0..n).filter(|&i| !placed[i]));
            break;
        }
    }
    let mut slots: Vec<Option<T>> = items.into_iter().map(Some).collect();
    order.into_iter().filter_map(|i| slots[i].take()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn views_after_what_they_use() {
        let v = vec![("b", "select * from `a`"), ("a", "select 1"), ("c", "select * from `b`")];
        let out = order_by_use(v, |x| format!("`{}`", x.0), |x| x.1.to_string());
        assert_eq!(out.iter().map(|x| x.0).collect::<Vec<_>>(), ["a", "b", "c"]);
    }
}
