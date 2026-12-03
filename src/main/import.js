'use strict';
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const ExcelJS = require('exceljs');
const { DumpStream } = require('./parsers/sqldump');
const { META } = require('./sources/sqlite');

const q = (id) => '"' + String(id).replace(/"/g, '""') + '"';

class Canceled extends Error {
  constructor() { super('Opening was canceled.'); this.canceled = true; }
}

/** Writes tables into a fresh SQLite file in big transactions. Columns grow as new ones appear. */
class TableWriter {
  constructor(dbPath) {
    this.db = new Database(dbPath);
    this.db.pragma('page_size = 65536'); // big pages pack long text rows tightly (smaller file)
    this.db.pragma('journal_mode = OFF');
    this.db.pragma('synchronous = OFF');
    this.db.pragma('temp_store = MEMORY');
    this.db.pragma('cache_size = -131072');
    this.db.exec(`CREATE TABLE ${META} (tbl TEXT, col TEXT, type TEXT, pos INTEGER, rows INTEGER)`);
    this.tables = new Map(); // name -> { columns, types, rows, stmts: Map(n -> stmt) }
    this.pending = 0;
    this.totalRows = 0;
    this.db.exec('BEGIN');
  }

  ensure(name, columns = [], types = []) {
    let t = this.tables.get(name);
    if (!t) {
      const cols = columns.length ? columns : ['col1'];
      const uniq = [];
      for (const c of cols) {
        let n = String(c === null || c === undefined || c === '' ? `col${uniq.length + 1}` : c), k = 2;
        while (uniq.some((u) => u.toLowerCase() === n.toLowerCase())) n = `${c}_${k++}`;
        uniq.push(n);
      }
      this.db.exec(`CREATE TABLE ${q(name)} (${uniq.map(q).join(', ')})`);
      t = { columns: uniq, types: uniq.map((_, i) => types[i] || ''), rows: 0, stmt: null };
      this.tables.set(name, t);
    } else if (!t.rows && columns.length && types.some(Boolean)) {
      t.types = t.columns.map((c, i) => types[columns.indexOf(c)] || t.types[i] || '');
    }
    return t;
  }

  _widen(t, width) {
    while (t.columns.length < width) {
      const c = `col${t.columns.length + 1}`;
      this.db.exec(`ALTER TABLE ${q(this._name(t))} ADD COLUMN ${q(c)}`);
      t.columns.push(c); t.types.push('');
      t.stmt = null;
    }
  }

  _name(t) { for (const [n, v] of this.tables) if (v === t) return n; return ''; }

  _addColumn(name, t, col) {
    this.db.exec(`ALTER TABLE ${q(name)} ADD COLUMN ${q(col)}`);
    t.columns.push(col); t.types.push('');
    t.stmt = null;
  }

  /** rows are arrays; cols (optional) names the position of each value */
  insert(name, cols, rows) {
    const t = this.ensure(name, cols || []);
    let map = null;
    if (cols) {
      map = cols.map((c) => {
        let k = t.columns.indexOf(c);
        if (k < 0) { this._addColumn(name, t, String(c)); k = t.columns.length - 1; }
        return k;
      });
    } else {
      let w = 0;
      for (const r of rows) if (r.length > w) w = r.length;
      if (w > t.columns.length) this._widen(t, w);
    }
    if (!t.stmt) t.stmt = this.db.prepare(`INSERT INTO ${q(name)} VALUES (${t.columns.map(() => '?').join(',')})`);
    const n = t.columns.length;
    const vals = new Array(n);
    for (const r of rows) {
      vals.fill(null);
      if (map) for (let i = 0; i < map.length; i++) vals[map[i]] = clean(r[i]);
      else for (let i = 0; i < r.length && i < n; i++) vals[i] = clean(r[i]);
      t.stmt.run(vals);
    }
    t.rows += rows.length;
    this.totalRows += rows.length;
    this.pending += rows.length;
    if (this.pending >= 50000) { this.db.exec('COMMIT; BEGIN'); this.pending = 0; }
  }

  finish() {
    const ins = this.db.prepare(`INSERT INTO ${META} VALUES (?,?,?,?,?)`);
    for (const [name, t] of this.tables) {
      ins.run(name, null, null, null, t.rows);
      t.columns.forEach((c, i) => ins.run(name, c, t.types[i] || '', i, null));
    }
    this.db.exec('COMMIT');
    this.db.close();
  }

  abort() {
    try { this.db.exec('ROLLBACK'); } catch { /* not in a transaction */ }
    try { this.db.close(); } catch { /* closed */ }
  }
}

function clean(v) {
  if (v === undefined) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v instanceof Date) return v.toISOString().replace('T', ' ').replace(/ 00:00:00\.000Z$/, '').replace(/\.000Z$|Z$/, '');
  return v;
}

/** Numeric-looking CSV text becomes a number; codes with leading zeros stay text. */
function typed(v) {
  if (v === '') return null;
  if (/^-?(0|[1-9]\d{0,14})(\.\d+)?$/.test(v)) return Number(v);
  return v;
}

/** Incremental CSV reader. Detects , ; tab or | from the first line. */
class CSVStream {
  constructor(onRow) {
    this.onRow = onRow;
    this.sep = null;
    this.row = [];
    this.cur = '';
    this.inQ = false;
    this.afterQ = false;
    this.pendingCR = false;
    this.first = true;
  }

  push(text) {
    if (this.first) { if (text.charCodeAt(0) === 0xfeff) text = text.slice(1); this.first = false; }
    if (!this.sep) {
      this.head = (this.head || '') + text;
      const nl = this.head.indexOf('\n');
      if (nl < 0 && this.head.length < 65536) return;
      const line = this.head.slice(0, nl < 0 ? this.head.length : nl);
      this.sep = [',', ';', '\t', '|'].map((s) => [s, line.split(s).length]).sort((a, b) => b[1] - a[1])[0][0];
      text = this.head; this.head = null;
    }
    const sep = this.sep;
    let i = 0;
    const n = text.length;
    while (i < n) {
      if (this.inQ) {
        const j = text.indexOf('"', i);
        if (j < 0) { this.cur += text.slice(i); return; }
        this.cur += text.slice(i, j);
        if (j + 1 >= n) { this.inQ = false; this.afterQ = true; i = j + 1; continue; } // maybe a doubled quote split across chunks
        if (text[j + 1] === '"') { this.cur += '"'; i = j + 2; continue; }
        this.inQ = false; this.afterQ = true; i = j + 1; continue;
      }
      const c = text[i];
      if (this.afterQ && c === '"') { this.cur += '"'; this.inQ = true; this.afterQ = false; i++; continue; }
      this.afterQ = false;
      if (c === '"' && this.cur === '') { this.inQ = true; i++; continue; }
      if (c === sep) { this.row.push(this.cur); this.cur = ''; i++; continue; }
      if (c === '\n' || c === '\r') {
        if (c === '\n' && this.pendingCR) { this.pendingCR = false; i++; continue; }
        this.pendingCR = c === '\r';
        this.row.push(this.cur); this.cur = '';
        this.onRow(this.row); this.row = [];
        i++; continue;
      }
      this.pendingCR = false;
      // plain run of characters up to the next special one
      let k = i + 1;
      while (k < n) { const d = text[k]; if (d === sep || d === '\n' || d === '\r' || d === '"') break; k++; }
      this.cur += text.slice(i, k);
      i = k;
    }
  }

  end() {
    if (this.head) { const h = this.head; this.head = null; this.sep = this.sep || ','; this.push(h); }
    if (this.cur !== '' || this.row.length) { this.row.push(this.cur); this.onRow(this.row); }
    this.row = []; this.cur = '';
  }
}

function cellValue(v) {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return clean(v);
  if (typeof v === 'object') {
    if ('result' in v) return cellValue(v.result);
    if (v.richText) return v.richText.map((r) => r.text).join('');
    if ('text' in v) return v.text;
    if (v.error) return v.error;
    return JSON.stringify(v);
  }
  return v;
}

/**
 * Imports a .sql dump, CSV/TSV or XLSX file into a new SQLite file at dbPath.
 * @param {object} o  { file, kind: 'sqlfile'|'csv'|'xlsx', dbPath, onProgress({bytes,total,rows}), isCanceled() }
 * @returns {Promise<{note:string, version:string}>}
 */
async function importFile({ file, kind, dbPath, onProgress = () => {}, isCanceled = () => false }) {
  const total = fs.statSync(file).size;
  const w = new TableWriter(dbPath);
  let lastReport = 0;
  const report = (bytes, force) => {
    const now = Date.now();
    if (force || now - lastReport > 200) { lastReport = now; onProgress({ bytes, total, rows: w.totalRows }); }
  };
  try {
    if (kind === 'sqlfile') {
      const ds = new DumpStream({
        // sqlite_sequence / sqlite_stat1 are SQLite's own bookkeeping tables, not data
        onCreate: (name, columns, types) => { if (!/^sqlite_/i.test(name)) w.ensure(name, columns, types); },
        onRows: (name, cols, rows) => { if (!/^sqlite_/i.test(name)) w.insert(name, cols, rows); },
      });
      const stream = fs.createReadStream(file, { encoding: 'utf8', highWaterMark: 4 << 20 });
      for await (const chunk of stream) {
        if (isCanceled()) { stream.destroy(); throw new Canceled(); }
        ds.push(chunk);
        report(stream.bytesRead);
      }
      ds.end();
      w.finish();
      report(total, true);
      const d = ds.dialect === 'postgres' ? 'PostgreSQL' : ds.dialect === 'mysql' ? 'MySQL' : 'SQLite';
      return { version: `.sql file · ${d} dump`, note: `${w.tables.size} table(s), ${w.totalRows.toLocaleString()} row(s) read` };
    }

    if (kind === 'csv') {
      const name = path.basename(file, path.extname(file));
      let header = null;
      let batch = [];
      const flush = () => { if (batch.length) { w.insert(name, null, batch); batch = []; } };
      const cs = new CSVStream((row) => {
        if (!header) {
          if (row.length === 1 && row[0] === '') return;
          header = row.map((h, i) => (h.trim() === '' ? `col${i + 1}` : h.trim()));
          w.ensure(name, header);
          return;
        }
        if (row.length === 1 && row[0] === '') return;
        batch.push(row.map(typed));
        if (batch.length >= 5000) flush();
      });
      const stream = fs.createReadStream(file, { encoding: 'utf8', highWaterMark: 4 << 20 });
      for await (const chunk of stream) {
        if (isCanceled()) { stream.destroy(); throw new Canceled(); }
        cs.push(chunk);
        flush();
        report(stream.bytesRead);
      }
      cs.end();
      flush();
      if (!header) w.ensure(name, ['col1']);
      w.finish();
      report(total, true);
      return { version: path.extname(file).toLowerCase() === '.tsv' ? 'TSV file' : 'CSV file', note: `${w.totalRows.toLocaleString()} row(s) read` };
    }

    if (kind === 'xlsx') {
      const stream = fs.createReadStream(file);
      const reader = new ExcelJS.stream.xlsx.WorkbookReader(stream, {
        sharedStrings: 'cache', hyperlinks: 'ignore', styles: 'cache', worksheets: 'emit', entries: 'emit',
      });
      let sheetNo = 0;
      for await (const ws of reader) {
        sheetNo++;
        const name = ws.name || `Sheet${sheetNo}`;
        let header = null;
        let batch = [];
        for await (const row of ws) {
          if (isCanceled()) { stream.destroy(); throw new Canceled(); }
          const vals = row.values.slice(1).map(cellValue);
          if (!header) {
            header = vals.map((h, i) => (h === null || h === undefined || String(h).trim() === '' ? `col${i + 1}` : String(h).trim()));
            w.ensure(name, header);
            continue;
          }
          batch.push(vals);
          if (batch.length >= 5000) { w.insert(name, null, batch); batch = []; report(stream.bytesRead); }
        }
        if (batch.length) w.insert(name, null, batch);
        if (!header) w.ensure(name, ['col1']);
        report(stream.bytesRead);
      }
      w.finish();
      report(total, true);
      return { version: 'Excel workbook', note: `${w.tables.size} sheet(s), ${w.totalRows.toLocaleString()} row(s) read` };
    }
    throw new Error('Unknown file kind: ' + kind);
  } catch (e) {
    w.abort();
    try { fs.unlinkSync(dbPath); } catch { /* not created */ }
    throw e;
  }
}

module.exports = { importFile, CSVStream, Canceled };
