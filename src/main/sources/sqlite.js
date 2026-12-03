'use strict';
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const { normalizeRows } = require('./normalize');

const q = (id) => '"' + String(id).replace(/"/g, '""') + '"';
const META = '__sqlsheet_meta';
const BIG_FILE = 300 * 1024 * 1024; // above this, row counts in the sidebar are skipped (they need a full scan)

/**
 * SQLite 3 database (.db, .sqlite, .sqlite3, .db3) read straight from disk with the native engine,
 * so files of any size open instantly: only the rows on screen are read.
 * Also used for the temporary database that .sql, CSV and XLSX files are imported into.
 */
class SQLiteSource {
  constructor(cfg) {
    this.cfg = cfg;
    this.kind = 'sqlite';
    this.flat = true;
    this.db = null;
    this.version = '';
    this.readonly = false;
    this.counts = new Map(); // "table|filter" -> total rows
  }

  async open() {
    const file = this.cfg.file;
    const fd = fs.openSync(file, 'r');
    const head = Buffer.alloc(16);
    fs.readSync(fd, head, 0, 16, 0);
    fs.closeSync(fd);
    if (head.toString('latin1') !== 'SQLite format 3\u0000') throw new Error('This file is not a SQLite 3 database.');
    try {
      this.db = new Database(file, { fileMustExist: true, readonly: !!this.cfg.readonly });
      this.readonly = !!this.cfg.readonly;
    } catch (e) {
      if (!/readonly|read-only|EACCES|EPERM|SQLITE_CANTOPEN/i.test(e.message + e.code)) throw e;
      this.db = new Database(file, { fileMustExist: true, readonly: true });
      this.readonly = true;
    }
    this.db.pragma('cache_size = -65536'); // 64 MB page cache
    this.version = 'SQLite ' + this.db.prepare('select sqlite_version() v').get().v + (this.readonly ? ' · read-only' : '');
    this.size = fs.statSync(file).size;
  }

  _all(sql, params = []) {
    const st = this.db.prepare(sql);
    st.raw(true).safeIntegers(true);
    return { columns: st.columns().map((c) => c.name), rows: st.all(params) };
  }

  _hasMeta() {
    if (this._meta === undefined) {
      this._meta = !!this.db.prepare("select 1 from sqlite_master where type='table' and name=?").get(META);
    }
    return this._meta;
  }

  async listDatabases() { return ['main']; }

  async listTables() {
    const rows = this.db.prepare(`SELECT name, type FROM sqlite_master
      WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '__sqlsheet%' ORDER BY name`).all();
    const known = new Map();
    if (this._hasMeta() && !this.dirtyMeta) {
      for (const r of this.db.prepare(`SELECT tbl, rows FROM ${META} WHERE col IS NULL`).all()) known.set(r.tbl, r.rows);
    }
    let stats = new Map();
    try {
      for (const r of this.db.prepare('SELECT tbl, stat FROM sqlite_stat1 WHERE idx IS NULL OR idx = tbl').all()) stats.set(r.tbl, Number(String(r.stat).split(' ')[0]));
    } catch { stats = new Map(); }
    return rows.map(({ name, type }) => {
      let n = null, approx = false;
      if (known.has(name)) n = known.get(name);
      else if (type === 'table' && this.size < BIG_FILE) {
        try { n = Number(this.db.prepare(`SELECT COUNT(*) n FROM ${q(name)}`).get().n); } catch { n = null; }
      } else if (stats.has(name)) { n = stats.get(name); approx = true; }
      return { name, ref: name, rows: n, approx, type };
    });
  }

  columns(table) {
    const cols = this.db.prepare(`PRAGMA table_info(${q(table)})`).all().map((r) => ({ c: r.name, t: r.type }));
    if (this._hasMeta()) {
      const types = new Map(this.db.prepare(`SELECT col, type FROM ${META} WHERE tbl = ? AND col IS NOT NULL`).all(table).map((r) => [r.col, r.type]));
      for (const c of cols) if (types.get(c.c)) c.t = types.get(c.c);
    }
    return cols;
  }

  _where(table, filter) {
    if (!filter || !filter.trim()) return { sql: '', params: [] };
    const cols = this.columns(table);
    const like = '%' + filter.trim().replace(/[\\%_]/g, (m) => '\\' + m) + '%';
    return {
      sql: ' WHERE ' + cols.map((c) => `CAST(${q(c.c)} AS TEXT) LIKE ? ESCAPE '\\'`).join(' OR '),
      params: cols.map(() => like),
    };
  }

  _select(table, { sort = null, dir = 'asc', filter = '' } = {}) {
    const w = this._where(table, filter);
    const order = sort ? ` ORDER BY ${q(sort)} ${dir === 'desc' ? 'DESC' : 'ASC'}` : '';
    return { sql: `SELECT * FROM ${q(table)}${w.sql}${order}`, params: w.params, where: w };
  }

  _knownCount(table) {
    if (!this._hasMeta() || this.dirtyMeta) return undefined;
    const r = this.db.prepare(`SELECT rows FROM ${META} WHERE tbl = ? AND col IS NULL`).get(table);
    return r ? Number(r.rows) : undefined;
  }

  /** True when rowids run 1..total with no gaps, so page N can be found by rowid instead of skipping rows. */
  _contiguous(table, total) {
    const key = `contig|${table}`;
    if (this.counts.has(key)) return this.counts.get(key);
    let ok = false;
    try {
      // two separate queries: SQLite answers a lone MIN or MAX on rowid instantly
      const lo = this.db.prepare(`SELECT MIN(rowid) v FROM ${q(table)}`).get().v;
      const hi = this.db.prepare(`SELECT MAX(rowid) v FROM ${q(table)}`).get().v;
      ok = Number(lo) === 1 && Number(hi) === total;
    } catch { ok = false; } // WITHOUT ROWID table or a view
    this.counts.set(key, ok);
    return ok;
  }

  async page(_db, table, opts = {}) {
    const { offset = 0, limit = 100 } = opts;
    const s = this._select(table, opts);
    const key = `${table}|${opts.filter || ''}`;
    let total = this.counts.get(key);
    if (total === undefined) {
      total = !opts.filter ? this._knownCount(table) : undefined;
      if (total === undefined) total = Number(this.db.prepare(`SELECT COUNT(*) n FROM ${q(table)}${s.where.sql}`).get(s.where.params).n);
      this.counts.set(key, total);
    }
    let r;
    if (!opts.filter && !opts.sort && offset > 5000 && this._contiguous(table, total)) {
      r = this._all(`SELECT * FROM ${q(table)} WHERE rowid > ? ORDER BY rowid LIMIT ?`, [Number(offset), Number(limit)]);
    } else {
      r = this._all(`${s.sql} LIMIT ? OFFSET ?`, [...s.params, Number(limit), Number(offset)]);
    }
    const cols = this.columns(table);
    return {
      columns: r.columns,
      types: r.columns.map((c) => (cols.find((x) => x.c === c) || {}).t || ''),
      rows: normalizeRows(r.rows),
      total,
    };
  }

  /** Streams every row in batches, for export. Uses its own connection so browsing keeps working meanwhile. */
  async exportRows(_db, table, opts = {}) {
    const s = this._select(table, opts);
    const reader = new Database(this.cfg.file, { readonly: true, fileMustExist: true });
    const st = reader.prepare(s.sql);
    st.raw(true).safeIntegers(true);
    const columns = st.columns().map((c) => c.name);
    async function* batches() {
      try {
        let batch = [];
        for (const row of st.iterate(s.params)) {
          batch.push(row);
          if (batch.length >= 5000) { yield normalizeRows(batch); batch = []; }
        }
        if (batch.length) yield normalizeRows(batch);
      } finally {
        reader.close();
      }
    }
    return { columns, batches: batches() };
  }

  async query(_db, sql, cap = 200000) {
    let st;
    try {
      st = this.db.prepare(sql);
    } catch (e) {
      if (!/more than one statement/i.test(e.message)) throw e;
      this.db.exec(sql);
      this.counts.clear();
      this.dirtyMeta = true;
      return { columns: null, rows: [], message: 'Done' };
    }
    if (st.reader) {
      st.raw(true).safeIntegers(true);
      const columns = st.columns().map((c) => c.name);
      const rows = [];
      let truncated = false;
      for (const r of st.iterate()) {
        if (rows.length >= cap) { truncated = true; break; }
        rows.push(r);
      }
      return { columns, rows: normalizeRows(rows), truncated };
    }
    const info = st.run();
    this.counts.clear();
    this.dirtyMeta = true;
    return { columns: null, rows: [], affected: info.changes, message: `${info.changes} row(s) affected` };
  }

  async close() {
    if (this.db && this.db.open) this.db.close();
    if (this.cfg.temp) {
      for (const f of [this.cfg.file, this.cfg.file + '-wal', this.cfg.file + '-shm', this.cfg.file + '-journal']) {
        try { fs.unlinkSync(f); } catch { /* already gone */ }
      }
      if (this.cfg.tempDirOwned) { try { fs.rmdirSync(path.dirname(this.cfg.file)); } catch { /* not empty */ } }
    }
  }

  get label() { return this.cfg.label || path.basename(this.cfg.file); }
}

module.exports = { SQLiteSource, META };
