'use strict';
const pg = require('pg');
const { normalizeRows } = require('./normalize');

// Keep dates, timestamps and big numbers as text so nothing shifts by time zone or loses precision.
for (const oid of [1082, 1083, 1114, 1184, 1266, 20, 1700]) pg.types.setTypeParser(oid, (v) => v);

const q = (id) => '"' + String(id).replace(/"/g, '""') + '"';

/** Live PostgreSQL server. One pool per database, since Postgres connects per database. */
class PostgresSource {
  constructor(cfg) {
    this.cfg = cfg;
    this.kind = 'postgres';
    this.pools = new Map();
    this.version = '';
  }

  _pool(db) {
    const name = db || this.cfg.database || 'postgres';
    let p = this.pools.get(name);
    if (!p) {
      p = new pg.Pool({
        host: this.cfg.host || '127.0.0.1',
        port: Number(this.cfg.port) || 5432,
        user: this.cfg.user || 'postgres',
        password: this.cfg.password || '',
        database: name,
        ssl: this.cfg.ssl ? { rejectUnauthorized: false } : undefined,
        max: 3,
        connectionTimeoutMillis: 10000,
      });
      p.on('error', () => {});
      this.pools.set(name, p);
    }
    return p;
  }

  async open() {
    const r = await this._pool().query('SHOW server_version');
    this.version = 'PostgreSQL ' + String(r.rows[0].server_version).split(' ')[0];
  }

  async listDatabases() {
    if (this.cfg.database && !this.cfg.allDatabases) return [this.cfg.database];
    const r = await this._pool().query(
      'SELECT datname FROM pg_database WHERE NOT datistemplate AND datallowconn ORDER BY datname');
    return r.rows.map((x) => x.datname);
  }

  async listTables(db) {
    const r = await this._pool(db).query(`
      SELECT n.nspname AS schema, c.relname AS name, c.relkind AS kind,
             CASE WHEN c.reltuples < 0 THEN NULL ELSE c.reltuples::bigint END AS n
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE c.relkind IN ('r','v','m','p','f')
         AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%'
       ORDER BY n.nspname <> 'public', n.nspname, c.relname`);
    return r.rows.map((x) => ({
      name: x.schema === 'public' ? x.name : `${x.schema}.${x.name}`,
      ref: JSON.stringify([x.schema, x.name]),
      rows: (x.kind === 'r' || x.kind === 'p') && x.n !== null ? Number(x.n) : null, approx: true,
      type: x.kind === 'v' || x.kind === 'm' ? 'view' : 'table',
    }));
  }

  _from(ref) {
    const [schema, name] = JSON.parse(ref);
    return { schema, name, sql: `${q(schema)}.${q(name)}` };
  }

  async columns(db, ref) {
    const { schema, name } = this._from(ref);
    const r = await this._pool(db).query(
      `SELECT a.attname AS c, format_type(a.atttypid, a.atttypmod) AS t
         FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND c.relname = $2 AND a.attnum > 0 AND NOT a.attisdropped
        ORDER BY a.attnum`, [schema, name]);
    return r.rows;
  }

  async _where(db, ref, filter, startIdx) {
    if (!filter || !filter.trim()) return { sql: '', params: [] };
    const cols = await this.columns(db, ref);
    const like = '%' + filter.trim().replace(/[\\%_]/g, (m) => '\\' + m) + '%';
    return {
      sql: ' WHERE ' + cols.map((c) => `${q(c.c)}::text ILIKE $${startIdx}`).join(' OR '),
      params: [like],
    };
  }

  async page(db, ref, { offset = 0, limit = 100, sort = null, dir = 'asc', filter = '' } = {}) {
    const from = this._from(ref).sql;
    const w = await this._where(db, ref, filter, 1);
    const order = sort ? ` ORDER BY ${q(sort)} ${dir === 'desc' ? 'DESC' : 'ASC'} NULLS FIRST` : '';
    const n = w.params.length;
    const pool = this._pool(db);
    const r = await pool.query({
      text: `SELECT * FROM ${from}${w.sql}${order} LIMIT $${n + 1} OFFSET $${n + 2}`,
      values: [...w.params, Number(limit), Number(offset)], rowMode: 'array',
    });
    const c = await pool.query(`SELECT COUNT(*)::bigint AS n FROM ${from}${w.sql}`, w.params);
    const cols = await this.columns(db, ref);
    return {
      columns: r.fields.map((f) => f.name),
      types: r.fields.map((f) => (cols.find((x) => x.c === f.name) || {}).t || ''),
      rows: normalizeRows(r.rows),
      total: Number(c.rows[0].n),
    };
  }

  /** Reads a SELECT through a server-side cursor, 5,000 rows at a time. */
  async *_cursor(db, text, values, cap = Infinity) {
    const client = await this._pool(db).connect();
    let ok = false;
    try {
      await client.query('BEGIN READ ONLY');
      await client.query({ text: `DECLARE sqlsheet_cur NO SCROLL CURSOR FOR ${text}`, values });
      let n = 0;
      for (;;) {
        const r = await client.query({ text: 'FETCH 5000 FROM sqlsheet_cur', rowMode: 'array' });
        if (!r.rows.length) break;
        n += r.rows.length;
        yield { fields: r.fields, rows: normalizeRows(r.rows) };
        if (n >= cap) break;
      }
      await client.query('COMMIT');
      ok = true;
    } finally {
      if (!ok) await client.query('ROLLBACK').catch(() => {});
      client.release();
    }
  }

  async exportRows(db, ref, { sort = null, dir = 'asc', filter = '' } = {}) {
    const w = await this._where(db, ref, filter, 1);
    const order = sort ? ` ORDER BY ${q(sort)} ${dir === 'desc' ? 'DESC' : 'ASC'} NULLS FIRST` : '';
    const columns = (await this.columns(db, ref)).map((c) => c.c);
    const it = this._cursor(db, `SELECT * FROM ${this._from(ref).sql}${w.sql}${order}`, w.params);
    async function* batches() { for await (const b of it) yield b.rows; }
    return { columns, batches: batches() };
  }

  /** Runs any statement. SELECTs go through a cursor and are cut off at cap rows so they can't fill memory. */
  async query(db, sql, cap = 200000) {
    if (/^\s*(select|with|values|table)\b/i.test(sql) && !/;\s*\S/.test(sql.trim().replace(/;\s*$/, ''))) {
      try {
        let columns = null;
        const rows = [];
        let truncated = false;
        for await (const b of this._cursor(db, sql, [], cap + 1)) {
          if (!columns) columns = b.fields.map((f) => f.name);
          for (const r of b.rows) { if (rows.length >= cap) { truncated = true; break; } rows.push(r); }
          if (truncated) break;
        }
        if (columns) return { columns, rows, truncated };
        // no rows: fall through to a plain run to get the column names
      } catch (e) {
        if (!/cannot open|DECLARE CURSOR|read-only transaction|not allowed/i.test(e.message)) throw e;
      }
    }
    const r = await this._pool(db).query({ text: sql, rowMode: 'array' });
    const last = Array.isArray(r) ? r[r.length - 1] : r;
    if (last.fields && last.fields.length) {
      return { columns: last.fields.map((f) => f.name), rows: normalizeRows(last.rows) };
    }
    return { columns: null, rows: [], affected: last.rowCount, message: `${last.command || 'OK'} ${last.rowCount ?? ''}`.trim() };
  }

  async close() {
    await Promise.all([...this.pools.values()].map((p) => p.end().catch(() => {})));
    this.pools.clear();
  }
}

module.exports = { PostgresSource };
