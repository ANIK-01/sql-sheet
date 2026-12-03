'use strict';
const mysql = require('mysql2/promise');
const { normalizeRows } = require('./normalize');

const SYSTEM_DBS = new Set(['information_schema', 'performance_schema', 'mysql', 'sys']);
const q = (id) => '`' + String(id).replace(/`/g, '``') + '`';

/** Live MySQL / MariaDB server (XAMPP, Laragon, WAMP, Docker, remote...). */
class MySQLSource {
  constructor(cfg) {
    this.cfg = cfg;
    this.kind = 'mysql';
    this.pool = null;
    this.version = '';
  }

  async open() {
    this.pool = mysql.createPool({
      host: this.cfg.host || '127.0.0.1',
      port: Number(this.cfg.port) || 3306,
      user: this.cfg.user || 'root',
      password: this.cfg.password || '',
      database: this.cfg.database || undefined,
      ssl: this.cfg.ssl ? { rejectUnauthorized: false } : undefined,
      connectionLimit: 4,
      dateStrings: true,
      supportBigNumbers: true,
      bigNumberStrings: true,
      multipleStatements: false,
      connectTimeout: 10000,
      charset: 'utf8mb4',
    });
    const [rows] = await this.pool.query('SELECT VERSION() AS v');
    const v = rows[0].v;
    this.version = (/mariadb/i.test(v) ? 'MariaDB ' : 'MySQL ') + v.split('-')[0];
  }

  async listDatabases() {
    if (this.cfg.database) return [this.cfg.database];
    const [rows] = await this.pool.query('SHOW DATABASES');
    const names = rows.map((r) => r.Database);
    const showSys = !!this.cfg.showSystem;
    return names.filter((n) => showSys || !SYSTEM_DBS.has(n.toLowerCase()));
  }

  async listTables(db) {
    const [rows] = await this.pool.query(
      `SELECT TABLE_NAME AS name, TABLE_ROWS AS n, TABLE_TYPE AS type
         FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME`, [db]);
    return rows.map((r) => ({
      name: r.name, ref: r.name,
      rows: r.n === null ? null : Number(r.n), approx: true,
      type: /VIEW/i.test(r.type) ? 'view' : 'table',
    }));
  }

  async columns(db, table) {
    const [rows] = await this.pool.query(
      `SELECT COLUMN_NAME AS c, COLUMN_TYPE AS t FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION`, [db, table]);
    return rows;
  }

  async _where(db, table, filter) {
    if (!filter || !filter.trim()) return { sql: '', params: [] };
    const cols = await this.columns(db, table);
    const like = '%' + filter.trim().replace(/[\\%_]/g, (m) => '\\' + m) + '%';
    return {
      sql: ' WHERE ' + cols.map((c) => `CAST(${q(c.c)} AS CHAR) LIKE ?`).join(' OR '),
      params: cols.map(() => like),
    };
  }

  async page(db, table, { offset = 0, limit = 100, sort = null, dir = 'asc', filter = '' } = {}) {
    const from = `${q(db)}.${q(table)}`;
    const w = await this._where(db, table, filter);
    const order = sort ? ` ORDER BY ${q(sort)} ${dir === 'desc' ? 'DESC' : 'ASC'}` : '';
    const [rows, fields] = await this.pool.query({
      sql: `SELECT * FROM ${from}${w.sql}${order} LIMIT ? OFFSET ?`, rowsAsArray: true,
    }, [...w.params, Number(limit), Number(offset)]);
    const [[cnt]] = await this.pool.query(`SELECT COUNT(*) AS n FROM ${from}${w.sql}`, w.params);
    const cols = await this.columns(db, table);
    return {
      columns: fields.map((f) => f.name),
      types: fields.map((f) => (cols.find((c) => c.c === f.name) || {}).t || ''),
      rows: normalizeRows(rows),
      total: Number(cnt.n),
    };
  }

  /** Streams a statement's rows in batches through one connection; stops early if the reader does. */
  async *_stream(sql, params) {
    const pc = await this.pool.getConnection();
    let finished = false;
    try {
      const st = pc.connection.query({ sql, rowsAsArray: true }, params).stream({ highWaterMark: 2000 });
      let batch = [];
      for await (const row of st) {
        batch.push(row);
        if (batch.length >= 5000) { yield normalizeRows(batch); batch = []; }
      }
      if (batch.length) yield normalizeRows(batch);
      finished = true;
    } finally {
      if (finished) pc.release(); else pc.destroy(); // a half-read result can't be reused
    }
  }

  async exportRows(db, table, { sort = null, dir = 'asc', filter = '' } = {}) {
    const w = await this._where(db, table, filter);
    const order = sort ? ` ORDER BY ${q(sort)} ${dir === 'desc' ? 'DESC' : 'ASC'}` : '';
    const columns = (await this.columns(db, table)).map((c) => c.c);
    return { columns, batches: this._stream(`SELECT * FROM ${q(db)}.${q(table)}${w.sql}${order}`, w.params) };
  }

  /** Runs any statement. Results bigger than cap rows are cut off so they can't fill memory. */
  async query(db, sql, cap = 200000) {
    const pc = await this.pool.getConnection();
    let reusable = true;
    try {
      if (db) await pc.query(`USE ${q(db)}`);
      return await new Promise((resolve, reject) => {
        let columns = null, header = null, truncated = false;
        const rows = [];
        const st = pc.connection.query({ sql, rowsAsArray: true });
        st.on('fields', (f) => { if (f) columns = f.map((x) => x.name); });
        st.on('result', (r) => {
          if (!columns) { header = r; return; }
          if (rows.length >= cap) {
            if (!truncated) { truncated = true; reusable = false; pc.connection.destroy(); finish(); }
            return;
          }
          rows.push(r);
        });
        st.on('error', (e) => { if (!truncated) reject(e); });
        st.on('end', () => finish());
        let done = false;
        function finish() {
          if (done) return;
          done = true;
          if (columns) resolve({ columns, rows: normalizeRows(rows), truncated });
          else {
            const n = header && header.affectedRows !== undefined ? header.affectedRows : 0;
            resolve({ columns: null, rows: [], affected: n, message: `${n} row(s) affected` });
          }
        }
      });
    } finally {
      if (reusable) pc.release(); else pc.destroy();
    }
  }

  async close() {
    if (this.pool) await this.pool.end().catch(() => {});
  }
}

module.exports = { MySQLSource };
