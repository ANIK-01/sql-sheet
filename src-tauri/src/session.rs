//! Everything open right now: connections, files and query results.

use crate::core::memtable::MemTable;
use crate::core::{Column, Driver, TableRef};
use crate::error::{AppError, AppResult};
use crate::net::SshTunnel;
use serde::Serialize;
use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

/// What the UI shows about an open connection or file.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceInfo {
    pub id: String,
    pub label: String,
    /// "server" | "file"
    pub kind: String,
    /// Driver id ("mysql", "postgres", "sqlite") or file kind ("sql", "csv", "xlsx").
    pub driver: String,
    pub version: String,
    /// One database only (files): the UI skips the database level.
    pub flat: bool,
    pub file: Option<String>,
    pub saved_id: Option<String>,
    /// e.g. "8 table(s), 150776 row(s) read"
    pub note: String,
    /// True for .sql / CSV / XLSX: changes go to a temporary copy only.
    pub temporary_copy: bool,
    pub via_ssh: bool,
}

pub struct Source {
    pub info: SourceInfo,
    pub driver: Arc<dyn Driver>,
    pub tunnel: Option<SshTunnel>,
    /// (table, filter) -> row count
    counts: Mutex<HashMap<(TableRef, String), u64>>,
    columns: Mutex<HashMap<TableRef, Vec<Column>>>,
}

impl Source {
    pub fn new(info: SourceInfo, driver: Arc<dyn Driver>, tunnel: Option<SshTunnel>) -> Self {
        Source { info, driver, tunnel, counts: Default::default(), columns: Default::default() }
    }

    pub fn cached_count(&self, t: &TableRef, filter: &str) -> Option<u64> {
        self.counts.lock().ok()?.get(&(t.clone(), filter.to_string())).copied()
    }

    pub fn set_count(&self, t: &TableRef, filter: &str, n: u64) {
        if let Ok(mut m) = self.counts.lock() {
            m.insert((t.clone(), filter.to_string()), n);
        }
    }

    pub async fn columns(&self, t: &TableRef) -> AppResult<Vec<Column>> {
        if let Some(c) = self.columns.lock().ok().and_then(|m| m.get(t).cloned()) {
            return Ok(c);
        }
        let c = self.driver.columns(t).await?;
        if let Ok(mut m) = self.columns.lock() {
            m.insert(t.clone(), c.clone());
        }
        Ok(c)
    }

    /// After the user changes data or tables with SQL.
    pub fn forget_cached(&self) {
        if let Ok(mut m) = self.counts.lock() {
            m.clear();
        }
        if let Ok(mut m) = self.columns.lock() {
            m.clear();
        }
    }

    pub async fn close(&self) {
        self.driver.close().await;
        if let Some(t) = &self.tunnel {
            t.close().await;
        }
    }
}

const KEEP_RESULTS: usize = 10;

#[derive(Default)]
pub struct Sessions {
    sources: Mutex<HashMap<String, Arc<Source>>>,
    results: Mutex<VecDeque<(String, Arc<Mutex<MemTable>>)>>,
    imports: Mutex<HashMap<String, Arc<AtomicBool>>>,
    seq: AtomicU64,
}

impl Sessions {
    pub fn next_id(&self, prefix: &str) -> String {
        format!("{prefix}{}", self.seq.fetch_add(1, Ordering::Relaxed) + 1)
    }

    pub fn add(&self, source: Source) -> SourceInfo {
        let info = source.info.clone();
        self.sources.lock().unwrap().insert(info.id.clone(), Arc::new(source));
        info
    }

    pub fn get(&self, id: &str) -> AppResult<Arc<Source>> {
        self.sources.lock().unwrap().get(id).cloned().ok_or_else(|| AppError::msg("This connection is closed."))
    }

    pub fn remove(&self, id: &str) -> Option<Arc<Source>> {
        self.sources.lock().unwrap().remove(id)
    }

    pub fn all(&self) -> Vec<Arc<Source>> {
        self.sources.lock().unwrap().drain().map(|(_, s)| s).collect()
    }

    pub fn add_result(&self, table: MemTable) -> String {
        let id = self.next_id("r");
        let mut r = self.results.lock().unwrap();
        r.push_back((id.clone(), Arc::new(Mutex::new(table))));
        while r.len() > KEEP_RESULTS {
            r.pop_front();
        }
        id
    }

    pub fn result(&self, id: &str) -> AppResult<Arc<Mutex<MemTable>>> {
        self.results
            .lock()
            .unwrap()
            .iter()
            .find(|(k, _)| k == id)
            .map(|(_, t)| t.clone())
            .ok_or_else(|| AppError::msg("This result has expired. Run the query again."))
    }

    pub fn start_import(&self, id: &str) -> Arc<AtomicBool> {
        let flag = Arc::new(AtomicBool::new(false));
        self.imports.lock().unwrap().insert(id.to_string(), flag.clone());
        flag
    }

    pub fn end_import(&self, id: &str) {
        self.imports.lock().unwrap().remove(id);
    }

    pub fn cancel_import(&self, id: &str) {
        if let Some(f) = self.imports.lock().unwrap().get(id) {
            f.store(true, Ordering::Relaxed);
        }
    }

    pub fn cancel_all_imports(&self) {
        for f in self.imports.lock().unwrap().values() {
            f.store(true, Ordering::Relaxed);
        }
    }
}
