'use strict';
const fs = require('fs');
const path = require('path');
const ExcelJS = require('exceljs');
const { parseDump } = require('../parsers/sqldump');
const { MemTable } = require('./memtable');
const { SQLiteSource } = require('./sqlite');

/** CSV/TSV text to rows. Detects , ; tab or | as the separator. */
function parseCSV(text) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const firstLine = text.slice(0, text.indexOf('\n') > 0 ? text.indexOf('\n') : 2000);
  const seps = [',', ';', '\t', '|'];
  const sep = seps.map((s) => [s, firstLine.split(s).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = [];
  let row = [], cur = '', inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else inQ = false; }
      else cur += c;
      continue;
    }
    if (c === '"' && cur === '') { inQ = true; continue; }
    if (c === sep) { row.push(cur); cur = ''; continue; }
    if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cur); rows.push(row); row = []; cur = '';
      continue;
    }
    cur += c;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  return rows;
}

/** Converts numeric-looking text to numbers, keeps leading-zero codes as text. */
function typed(v) {
  if (v === '' || v === null || v === undefined) return null;
  if (typeof v !== 'string') return v;
  if (/^-?(0|[1-9]\d{0,14})(\.\d+)?$/.test(v)) return Number(v);
  return v;
}

function headerize(first, width) {
  const seen = new Map();
  const cols = [];
  for (let i = 0; i < width; i++) {
    let h = first[i] === null || first[i] === undefined || String(first[i]).trim() === '' ? `col${i + 1}` : String(first[i]).trim();
    const n = seen.get(h) || 0;
    seen.set(h, n + 1);
    if (n) h = `${h}_${n + 1}`;
    cols.push(h);
  }
  return cols;
}

function cellValue(v) {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString().replace('T', ' ').replace(/ 00:00:00\.000Z$/, '').replace(/\.000Z$|Z$/, '');
  if (typeof v === 'object') {
    if ('result' in v) return cellValue(v.result);
    if (v.richText) return v.richText.map((r) => r.text).join('');
    if ('text' in v) return v.text;
    if (v.error) return v.error;
    return JSON.stringify(v);
  }
  return v;
}

async function readXlsx(file) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file);
  const tables = [];
  wb.eachSheet((ws) => {
    const raw = [];
    ws.eachRow({ includeEmpty: false }, (r) => {
      const vals = r.values.slice(1).map(cellValue);
      raw.push(vals);
    });
    if (!raw.length) { tables.push({ name: ws.name, columns: ['col1'], rows: [] }); return; }
    const width = Math.max(...raw.map((r) => r.length));
    const columns = headerize(raw[0], width);
    const rows = raw.slice(1).map((r) => { const o = r.slice(0, width); while (o.length < width) o.push(null); return o.map((x) => (x === undefined ? null : x)); });
    tables.push({ name: ws.name, columns, rows });
  });
  return tables;
}

/**
 * Tables read straight from a file with no database: .sql dumps, .csv/.tsv and .xlsx.
 * Browsing, sorting and filtering happen in memory. Running SQL builds a temporary
 * in-memory SQLite copy the first time; the file itself is never changed.
 */
class FileTablesSource {
  constructor(cfg) {
    this.cfg = cfg;
    this.kind = cfg.kind; // 'sqlfile' | 'csv' | 'xlsx'
    this.flat = true;
    this.tables = new Map();
    this.sqlite = null;
    this.version = '';
    this.note = '';
  }

  async open() {
    const file = this.cfg.file;
    const ext = path.extname(file).toLowerCase();
    let list;
    if (this.kind === 'sqlfile') {
      const r = parseDump(fs.readFileSync(file, 'utf8'));
      list = r.tables;
      this.version = `.sql file · ${r.dialect === 'postgres' ? 'PostgreSQL' : r.dialect === 'mysql' ? 'MySQL' : 'SQLite'} dump`;
      this.note = `${r.tables.length} table(s), ${r.statements} statement(s) read`;
    } else if (this.kind === 'xlsx') {
      list = await readXlsx(file);
      this.version = 'Excel workbook';
    } else {
      const raw = parseCSV(fs.readFileSync(file, 'utf8'));
      const width = Math.max(1, ...raw.map((r) => r.length));
      const columns = headerize(raw[0] || [], width);
      const rows = raw.slice(1).filter((r) => !(r.length === 1 && r[0] === '')).map((r) => {
        const o = r.slice(0, width).map(typed); while (o.length < width) o.push(null); return o;
      });
      list = [{ name: path.basename(file, ext), columns, rows }];
      this.version = ext === '.tsv' ? 'TSV file' : 'CSV file';
    }
    for (const t of list) this.tables.set(t.name, new MemTable(t.columns, t.rows, t.types));
  }

  async listDatabases() { return ['main']; }

  async listTables() {
    return [...this.tables.entries()].map(([name, t]) => ({ name, ref: name, rows: t.rows.length, approx: false, type: 'table' }));
  }

  _t(ref) {
    const t = this.tables.get(ref);
    if (!t) throw new Error(`Table ${ref} not found`);
    return t;
  }

  async page(_db, ref, opts) { return this._t(ref).page(opts); }

  async allRows(_db, ref, opts) { return this._t(ref).all(opts); }

  async query(_db, sql) {
    if (!this.sqlite) {
      const list = [...this.tables.entries()].map(([name, t]) => ({ name, columns: t.columns, rows: t.rows }));
      this.sqlite = await SQLiteSource.fromTables(list);
    }
    const r = await this.sqlite.query(null, sql);
    r.note = 'Ran on a temporary in-memory copy. Your file is not changed.';
    return r;
  }

  async close() {
    if (this.sqlite) await this.sqlite.close();
  }
}

module.exports = { FileTablesSource, parseCSV };
