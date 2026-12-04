//! Rows held in memory (query results), with the same sort, filter and paging as tables.

use super::{value::to_text, Cell, Page, PageRequest, Row};
use serde_json::Value;
use std::cmp::Ordering;

pub struct MemTable {
    pub columns: Vec<String>,
    pub rows: Vec<Row>,
    cache_key: Option<(Option<String>, bool, String)>,
    view: Vec<usize>,
}

/// NULL first, numbers by value, text in natural order ("a2" before "a10").
pub fn compare(a: &Cell, b: &Cell) -> Ordering {
    match (a, b) {
        (Value::Null, Value::Null) => Ordering::Equal,
        (Value::Null, _) => Ordering::Less,
        (_, Value::Null) => Ordering::Greater,
        (Value::Number(x), Value::Number(y)) => {
            x.as_f64().unwrap_or(0.0).partial_cmp(&y.as_f64().unwrap_or(0.0)).unwrap_or(Ordering::Equal)
        }
        _ => {
            let (x, y) = (to_text(a), to_text(b));
            match (x.parse::<f64>(), y.parse::<f64>()) {
                (Ok(p), Ok(q)) => p.partial_cmp(&q).unwrap_or(Ordering::Equal),
                _ => natural(&x.to_lowercase(), &y.to_lowercase()),
            }
        }
    }
}

fn natural(a: &str, b: &str) -> Ordering {
    let (mut ai, mut bi) = (a.chars().peekable(), b.chars().peekable());
    loop {
        match (ai.peek().copied(), bi.peek().copied()) {
            (None, None) => return Ordering::Equal,
            (None, _) => return Ordering::Less,
            (_, None) => return Ordering::Greater,
            (Some(x), Some(y)) if x.is_ascii_digit() && y.is_ascii_digit() => {
                let mut na = String::new();
                while let Some(c) = ai.peek().copied().filter(char::is_ascii_digit) {
                    na.push(c);
                    ai.next();
                }
                let mut nb = String::new();
                while let Some(c) = bi.peek().copied().filter(char::is_ascii_digit) {
                    nb.push(c);
                    bi.next();
                }
                let o = na.trim_start_matches('0').len().cmp(&nb.trim_start_matches('0').len())
                    .then_with(|| na.trim_start_matches('0').cmp(nb.trim_start_matches('0')));
                if o != Ordering::Equal {
                    return o;
                }
            }
            (Some(x), Some(y)) => {
                if x != y {
                    return x.cmp(&y);
                }
                ai.next();
                bi.next();
            }
        }
    }
}

impl MemTable {
    pub fn new(columns: Vec<String>, rows: Vec<Row>) -> Self {
        let view = (0..rows.len()).collect();
        MemTable { columns, rows, cache_key: None, view }
    }

    /// Indexes of rows matching the filter, in sorted order. Cached until the request changes.
    fn view(&mut self, req: &PageRequest) -> &[usize] {
        let key = (req.sort.clone(), req.desc, req.filter.trim().to_lowercase());
        if self.cache_key.as_ref() != Some(&key) {
            let f = &key.2;
            let mut v: Vec<usize> = (0..self.rows.len())
                .filter(|&i| f.is_empty() || self.rows[i].iter().any(|c| to_text(c).to_lowercase().contains(f)))
                .collect();
            if let Some(k) = key.0.as_ref().and_then(|s| self.columns.iter().position(|c| c == s)) {
                v.sort_by(|&a, &b| {
                    let o = compare(&self.rows[a][k], &self.rows[b][k]);
                    if key.1 { o.reverse() } else { o }
                });
            }
            self.view = v;
            self.cache_key = Some(key);
        }
        &self.view
    }

    pub fn page(&mut self, req: &PageRequest) -> Page {
        let (offset, limit) = (req.offset as usize, req.limit.max(1) as usize);
        let idx: Vec<usize> = self.view(req).iter().skip(offset).take(limit).copied().collect();
        Page {
            columns: self.columns.clone(),
            types: vec![String::new(); self.columns.len()],
            rows: idx.iter().map(|&i| self.rows[i].clone()).collect(),
            total: self.view.len() as u64,
        }
    }

    /// All matching rows, in batches (for export).
    pub fn batches(&mut self, req: &PageRequest, size: usize) -> Vec<Vec<Row>> {
        let idx = self.view(req).to_vec();
        idx.chunks(size.max(1)).map(|ch| ch.iter().map(|&i| self.rows[i].clone()).collect()).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::value::{int, text};

    #[test]
    fn sort_filter_page() {
        let mut m = MemTable::new(
            vec!["id".into(), "name".into()],
            vec![vec![int(2), text("a10")], vec![int(1), text("a2")], vec![int(3), Value::Null]],
        );
        let p = m.page(&PageRequest { limit: 10, sort: Some("name".into()), ..Default::default() });
        assert_eq!(p.rows.iter().map(|r| r[0].clone()).collect::<Vec<_>>(), vec![int(3), int(1), int(2)]);
        let p = m.page(&PageRequest { limit: 10, filter: "A1".into(), ..Default::default() });
        assert_eq!(p.total, 1);
    }
}
