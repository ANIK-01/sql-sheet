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

  async allRows(db, table, { sort = null, dir = 'asc', filter = '' } = {}) {
    const w = await this._where(db, table, filter);
    const order = sort ? ` ORDER BY ${q(sort)} ${dir === 'desc' ? 'DESC' : 'ASC'}` : '';
    const [rows, fields] = await this.pool.query({
      sql: `SELECT * FROM ${q(db)}.${q(table)}${w.sql}${order}`, rowsAsArray: true,
    }, w.params);
    return { columns: fields.map((f) => f.name), rows: normalizeRows(rows) };
  }

  async query(db, sql) {
    const conn = await this.pool.getConnection();
    try {
      if (db) await conn.query(`USE ${q(db)}`);
      const [res, fields] = await conn.query({ sql, rowsAsArray: true });
      if (Array.isArray(res) && fields) {
        return { columns: fields.map((f) => f.name), rows: normalizeRows(res) };
      }
      return { columns: null, rows: [], affected: res.affectedRows, message: `${res.affectedRows} row(s) affected` };
    } finally {
      conn.release();
    }
  }

  async close() {
    if (this.pool) await this.pool.end().catch(() => {});
  }
}

module.exports = { MySQLSource };
