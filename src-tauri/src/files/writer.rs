//! Writes imported tables into the temporary SQLite file: big transactions, tables created
//! on first sight, columns added when rows turn out wider.

use crate::core::{Cell, Row};
use crate::drivers::sqlite::META_TABLE;
use crate::error::AppResult;
use rusqlite::{types::Value, Connection};
use std::collections::HashMap;
use std::path::Path;

fn q(id: &str) -> String {
    format!("\"{}\"", id.replace('"', "\"\""))
}

struct Table {
    columns: Vec<String>,
    types: Vec<String>,
    rows: u64,
}

pub struct TableWriter {
    db: Connection,
    tables: HashMap<String, Table>,
    order: Vec<String>,
    pending: u64,
    pub total_rows: u64,
}

fn to_sql(c: &Cell) -> Value {
    match c {
        Cell::Null => Value::Null,
        Cell::Bool(b) => Value::Integer(*b as i64),
        Cell::Number(n) => n.as_i64().map(Value::Integer).unwrap_or_else(|| Value::Real(n.as_f64().unwrap_or(0.0))),
        Cell::String(s) => Value::Text(s.clone()),
        other => Value::Text(other.to_string()),
    }
}

impl TableWriter {
    pub fn create(path: &Path) -> AppResult<Self> {
        let db = Connection::open(path)?;
        // big pages pack long text rows tightly; no journal: it's a throwaway copy
        db.execute_batch(&format!(
            "PRAGMA page_size = 65536; PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF;
             PRAGMA temp_store = MEMORY; PRAGMA cache_size = -131072;
             CREATE TABLE {META_TABLE} (tbl TEXT, col TEXT, type TEXT, pos INTEGER, rows INTEGER);
             BEGIN;"
        ))?;
        Ok(TableWriter { db, tables: HashMap::new(), order: vec![], pending: 0, total_rows: 0 })
    }

    pub fn table_count(&self) -> usize {
        self.tables.len()
    }

    /// Creates the table if it's new. Column names are made unique; empty ones become colN.
    pub fn ensure(&mut self, name: &str, columns: &[String], types: &[String]) -> AppResult<()> {
        if let Some(t) = self.tables.get_mut(name) {
            if t.rows == 0 && types.iter().any(|t| !t.is_empty()) {
                for (i, c) in t.columns.iter().enumerate() {
                    if let Some(k) = columns.iter().position(|x| x == c) {
                        t.types[i] = types.get(k).cloned().unwrap_or_default();
                    }
                }
            }
            return Ok(());
        }
        let mut cols: Vec<String> = Vec::new();
        for (i, c) in columns.iter().enumerate() {
            let base = if c.trim().is_empty() { format!("col{}", i + 1) } else { c.trim().to_string() };
            let (mut n, mut k) = (base.clone(), 2);
            while cols.iter().any(|u| u.eq_ignore_ascii_case(&n)) {
                n = format!("{base}_{k}");
                k += 1;
            }
            cols.push(n);
        }
        if cols.is_empty() {
            cols.push("col1".into());
        }
        self.db.execute_batch(&format!("CREATE TABLE {} ({})", q(name), cols.iter().map(|c| q(c)).collect::<Vec<_>>().join(", ")))?;
        let types = (0..cols.len()).map(|i| types.get(i).cloned().unwrap_or_default()).collect();
        self.tables.insert(name.to_string(), Table { columns: cols, types, rows: 0 });
        self.order.push(name.to_string());
        Ok(())
    }

    fn add_column(&mut self, name: &str, col: &str) -> AppResult<usize> {
        self.db.execute_batch(&format!("ALTER TABLE {} ADD COLUMN {}", q(name), q(col)))?;
        let t = self.tables.get_mut(name).expect("table exists");
        t.columns.push(col.to_string());
        t.types.push(String::new());
        Ok(t.columns.len() - 1)
    }

    /// Adds rows. `columns` (optional) names the position of each value, as in INSERT (a, b) VALUES.
    pub fn insert(&mut self, name: &str, columns: Option<&[String]>, rows: Vec<Row>) -> AppResult<()> {
        if rows.is_empty() {
            return Ok(());
        }
        if !self.tables.contains_key(name) {
            let cols = columns.map(|c| c.to_vec()).unwrap_or_default();
            self.ensure(name, &cols, &[])?;
        }
        let map: Option<Vec<usize>> = match columns {
            Some(cols) => {
                let mut m = Vec::with_capacity(cols.len());
                for c in cols {
                    let pos = self.tables[name].columns.iter().position(|x| x == c);
                    m.push(match pos {
                        Some(p) => p,
                        None => self.add_column(name, c)?,
                    });
                }
                Some(m)
            }
            None => {
                let wide = rows.iter().map(|r| r.len()).max().unwrap_or(0);
                while self.tables[name].columns.len() < wide {
                    let c = format!("col{}", self.tables[name].columns.len() + 1);
                    self.add_column(name, &c)?;
                }
                None
            }
        };
        let n = self.tables[name].columns.len();
        let sql = format!("INSERT INTO {} VALUES ({})", q(name), vec!["?"; n].join(","));
        {
            let mut st = self.db.prepare_cached(&sql)?;
            let mut vals = vec![Value::Null; n];
            for r in &rows {
                vals.iter_mut().for_each(|v| *v = Value::Null);
                match &map {
                    Some(m) => m.iter().zip(r).for_each(|(&k, c)| vals[k] = to_sql(c)),
                    None => r.iter().take(n).enumerate().for_each(|(k, c)| vals[k] = to_sql(c)),
                }
                st.execute(rusqlite::params_from_iter(vals.iter()))?;
            }
        }
        let added = rows.len() as u64;
        self.tables.get_mut(name).unwrap().rows += added;
        self.total_rows += added;
        self.pending += added;
        if self.pending >= 50_000 {
            self.db.execute_batch("COMMIT; BEGIN")?;
            self.pending = 0;
        }
        Ok(())
    }

    /// Saves row counts and original column types, then closes the file.
    pub fn finish(self) -> AppResult<()> {
        {
            let mut st = self.db.prepare(&format!("INSERT INTO {META_TABLE} VALUES (?1, ?2, ?3, ?4, ?5)"))?;
            for name in &self.order {
                let t = &self.tables[name];
                st.execute(rusqlite::params![name, Option::<String>::None, Option::<String>::None, Option::<i64>::None, t.rows as i64])?;
                for (i, c) in t.columns.iter().enumerate() {
                    st.execute(rusqlite::params![name, c, t.types[i], i as i64, Option::<i64>::None])?;
                }
            }
        }
        self.db.execute_batch("COMMIT")?;
        Ok(())
    }
}
