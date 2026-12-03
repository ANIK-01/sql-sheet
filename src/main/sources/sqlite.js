'use strict';
const fs = require('fs');
const path = require('path');
const initSqlJs = require('sql.js');
const { normalizeRows } = require('./normalize');

let SQL = null;
async function sqljs() {
  if (!SQL) {
    const wasm = fs.readFileSync(require.resolve('sql.js/dist/sql-wasm.wasm'));
    SQL = await initSqlJs({ wasmBinary: wasm });
  }
  return SQL;
}

const q = (id) => '"' + String(id).replace(/"/g, '""') + '"';

function runAll(db, sql, params) {
  const st = db.prepare(sql);
  try {
    if (params && params.length) st.bind(params);
    const columns = st.getColumnNames();
    const rows = [];
    while (st.step()) rows.push(st.get());
    return { columns, rows };
  } finally {
    st.free();
  }
}

/**
 * SQLite 3 database (.db, .sqlite, .sqlite3, .db3), opened in memory with sql.js,
 * so it works offline with no install. Edits stay in memory until "Save" is used.
 */
class SQLiteSource {
  constructor(cfg) {
    this.cfg = cfg;
    this.kind = 'sqlite';
    this.flat = true;
    this.db = null;
    this.dirty = false;
    this.version = '';
  }

  async open(buffer) {
    const S = await sqljs();
    const data = buffer || (this.cfg.file ? fs.readFileSync(this.cfg.file) : null);
    if (data && data.length && data.slice(0, 16).toString('latin1') !== 'SQLite format 3\u0000') {
      throw new Error('This file is not a SQLite 3 database.');
    }
    this.db = data ? new S.Database(data) : new S.Database();
    this.version = 'SQLite ' + this.db.exec('select sqlite_version()')[0].values[0][0];
  }

  static async fromTables(tables, label) {
    const s = new SQLiteSource({ label });
    await s.open(null);
    s.db.run('BEGIN');
    for (const t of tables) {
      const cols = t.columns.length ? t.columns : ['col1'];
      s.db.run(`CREATE TABLE ${q(t.name)} (${cols.map(q).join(', ')})`);
      const st = s.db.prepare(`INSERT INTO ${q(t.name)} VALUES (${cols.map(() => '?').join(',')})`);
      for (const r of t.rows) {
        const row = new Array(cols.length);
        for (let i = 0; i < cols.length; i++) {
          const v = r[i];
          row[i] = v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v;
        }
        st.run(row);
      }
      st.free();
    }
    s.db.run('COMMIT');
    return s;
  }

  async listDatabases() { return ['main']; }

  async listTables() {
    const r = runAll(this.db, `SELECT name, type FROM sqlite_master
      WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name`);
    return r.rows.map(([name, type]) => {
      let n = null;
      if (type === 'table') { try { n = runAll(this.db, `SELECT COUNT(*) FROM ${q(name)}`).rows[0][0]; } catch { /* ignore */ } }
      return { name, ref: name, rows: n, approx: false, type };
    });
  }

  columns(table) {
    return runAll(this.db, `PRAGMA table_info(${q(table)})`).rows.map((r) => ({ c: r[1], t: r[2] }));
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

  async page(_db, table, { offset = 0, limit = 100, sort = null, dir = 'asc', filter = '' } = {}) {
    const w = this._where(table, filter);
    const order = sort ? ` ORDER BY ${q(sort)} ${dir === 'desc' ? 'DESC' : 'ASC'}` : '';
    const r = runAll(this.db, `SELECT * FROM ${q(table)}${w.sql}${order} LIMIT ? OFFSET ?`,
      [...w.params, Number(limit), Number(offset)]);
    const total = runAll(this.db, `SELECT COUNT(*) FROM ${q(table)}${w.sql}`, w.params).rows[0][0];
    const cols = this.columns(table);
    return {
      columns: r.columns,
      types: r.columns.map((c) => (cols.find((x) => x.c === c) || {}).t || ''),
      rows: normalizeRows(r.rows),
      total,
    };
  }

  async allRows(_db, table, { sort = null, dir = 'asc', filter = '' } = {}) {
    const w = this._where(table, filter);
    const order = sort ? ` ORDER BY ${q(sort)} ${dir === 'desc' ? 'DESC' : 'ASC'}` : '';
    const r = runAll(this.db, `SELECT * FROM ${q(table)}${w.sql}${order}`, w.params);
    return { columns: r.columns, rows: normalizeRows(r.rows) };
  }

  async query(_db, sql) {
    const before = this.db.getRowsModified ? this.db.getRowsModified() : 0;
    const res = this.db.exec(sql);
    const changed = this.db.getRowsModified();
    if (!/^\s*(select|with|pragma|explain|values)\b/i.test(sql) && changed !== before) this.dirty = true;
    if (/^\s*(create|drop|alter|insert|update|delete|replace)\b/im.test(sql)) this.dirty = true;
    if (res.length) {
      const last = res[res.length - 1];
      return { columns: last.columns, rows: normalizeRows(last.values) };
    }
    return { columns: null, rows: [], affected: changed, message: `${changed} row(s) affected` };
  }

  /** Writes the in-memory database to disk (the original file, or a new path). */
  save(target) {
    const file = target || this.cfg.file;
    if (!file) throw new Error('No file to save to.');
    fs.writeFileSync(file, Buffer.from(this.db.export()));
    this.dirty = false;
    return file;
  }

  async close() {
    if (this.db) this.db.close();
  }

  get label() { return this.cfg.label || (this.cfg.file ? path.basename(this.cfg.file) : 'SQLite'); }
}

module.exports = { SQLiteSource, sqljs };
