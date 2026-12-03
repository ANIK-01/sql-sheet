'use strict';
/**
 * Reads a .sql dump (MySQL/MariaDB, PostgreSQL or SQLite) and returns its
 * tables and rows directly, without creating any database.
 *
 * Understands:
 *   CREATE TABLE ... (column definitions)
 *   INSERT / INSERT IGNORE / REPLACE INTO t [(cols)] VALUES (...),(...);
 *   COPY t (cols) FROM stdin;  <tab separated lines>  \.     (pg_dump)
 * Everything else (SET, LOCK, ALTER, indexes, functions...) is skipped.
 */

function detectDialect(head) {
  if (/pg_dump|PostgreSQL database dump|SET search_path|^COPY\s/im.test(head)) return 'postgres';
  if (/ENGINE\s*=|\/\*!\d+|`|MySQL dump|MariaDB dump|AUTO_INCREMENT/i.test(head)) return 'mysql';
  return 'sqlite';
}

function unquoteIdent(s) {
  s = s.trim();
  const f = s[0], l = s[s.length - 1];
  if ((f === '`' && l === '`') || (f === '"' && l === '"') || (f === '[' && l === ']')) {
    const inner = s.slice(1, -1);
    return f === '`' ? inner.replace(/``/g, '`') : f === '"' ? inner.replace(/""/g, '"') : inner;
  }
  return s;
}

/** Splits "a.b" / `a`.`b` / "public"."t" into parts, respecting quotes. */
function splitQualified(name) {
  const parts = [];
  let cur = '', q = null;
  for (const ch of name) {
    if (q) { cur += ch; if (ch === q) q = null; continue; }
    if (ch === '`' || ch === '"') { q = ch; cur += ch; continue; }
    if (ch === '[') { q = ']'; cur += ch; continue; }
    if (ch === '.') { parts.push(cur); cur = ''; continue; }
    cur += ch;
  }
  parts.push(cur);
  return parts.map(unquoteIdent);
}

function tableKey(rawName) {
  const parts = splitQualified(rawName.trim());
  if (parts.length > 1 && (parts[0] === 'public' || parts[0] === 'main')) parts.shift();
  return parts.join('.');
}

/** Reads an identifier (possibly schema-qualified, possibly quoted) at position i. */
function readName(s, i) {
  while (/\s/.test(s[i])) i++;
  const start = i;
  for (;;) {
    const c = s[i];
    if (c === '`' || c === '"') {
      i++;
      while (i < s.length) { if (s[i] === c) { if (s[i + 1] === c) { i += 2; continue; } break; } i++; }
      i++;
    } else if (c === '[') {
      i = s.indexOf(']', i) + 1;
    } else {
      while (i < s.length && /[A-Za-z0-9_$\u0080-￿]/.test(s[i])) i++;
    }
    if (s[i] === '.') { i++; continue; }
    break;
  }
  return { name: s.slice(start, i), end: i };
}

/** Splits by commas at paren depth 0, ignoring commas inside quotes. */
function splitTopLevel(s, backslash) {
  const out = [];
  let depth = 0, cur = 0, i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === "'" || c === '"' || c === '`') { i = skipQuoted(s, i, backslash && c !== '`'); continue; }
    if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === ',' && depth === 0) { out.push(s.slice(cur, i)); cur = i + 1; }
    i++;
  }
  out.push(s.slice(cur));
  return out;
}

function skipQuoted(s, i, backslash) {
  const q = s[i++];
  while (i < s.length) {
    const c = s[i];
    if (backslash && c === '\\') { i += 2; continue; }
    if (c === q) { if (s[i + 1] === q) { i += 2; continue; } return i + 1; }
    i++;
  }
  return i;
}

const CONSTRAINT_WORDS = /^(PRIMARY|KEY|UNIQUE|CONSTRAINT|INDEX|FOREIGN|CHECK|FULLTEXT|SPATIAL|EXCLUDE|PERIOD)\b/i;

function parseCreate(stmt, backslash) {
  const m = /^CREATE\s+(?:(?:GLOBAL\s+|LOCAL\s+)?(?:TEMPORARY|TEMP|UNLOGGED)\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?/i.exec(stmt);
  if (!m) return null;
  const { name, end } = readName(stmt, m[0].length);
  const open = stmt.indexOf('(', end);
  if (open < 0) return null;
  let depth = 0, close = -1;
  for (let i = open; i < stmt.length; i++) {
    const c = stmt[i];
    if (c === "'" || c === '"' || c === '`') { i = skipQuoted(stmt, i, backslash && c !== '`') - 1; continue; }
    if (c === '(') depth++;
    else if (c === ')') { depth--; if (depth === 0) { close = i; break; } }
  }
  if (close < 0) return null;
  const columns = [], types = [];
  for (let item of splitTopLevel(stmt.slice(open + 1, close), backslash)) {
    item = item.trim();
    if (!item || CONSTRAINT_WORDS.test(item)) continue;
    const r = readName(item, 0);
    if (!r.name) continue;
    columns.push(unquoteIdent(r.name));
    const t = /^\s*([A-Za-z_][\w ]*?(?:\([^)]*\))?)(?=\s|$|,)/.exec(item.slice(r.end));
    types.push(t ? t[1].trim() : '');
  }
  return { key: tableKey(name), columns, types };
}

/** Parses one literal value from an INSERT tuple. */
function parseValue(raw, dialect) {
  let v = raw.trim();
  if (v === '') return null;
  // strip postgres casts: 'x'::text, 1::integer
  if (dialect === 'postgres') {
    const cast = /^('(?:[^']|'')*'|[^:']+)::[\w\s."\[\]()]+$/s.exec(v);
    if (cast) v = cast[1].trim();
  }
  const up = v.toUpperCase();
  if (up === 'NULL') return null;
  if (up === 'TRUE') return dialect === 'mysql' ? 1 : true;
  if (up === 'FALSE') return dialect === 'mysql' ? 0 : false;
  const f = v[0];
  if (f === "'" || ((f === 'E' || f === 'e' || f === 'N' || f === 'n' || f === '_') && /^[EeNn_]\w*'/.test(v))) {
    const qi = v.indexOf("'");
    const prefix = v.slice(0, qi).toUpperCase();
    const body = v.slice(qi + 1, v.lastIndexOf("'"));
    const backslash = dialect === 'mysql' || prefix === 'E';
    return unescapeString(body, backslash);
  }
  if ((f === 'X' || f === 'x') && v[1] === "'") return '0x' + v.slice(2, -1).toUpperCase();
  if (/^-?\d+$/.test(v)) {
    const n = Number(v);
    return Number.isSafeInteger(n) ? n : v;
  }
  if (/^-?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(v)) return Number(v);
  if (/^0x[0-9a-f]+$/i.test(v)) return v;
  return v; // function call or expression, keep as text
}

function unescapeString(s, backslash) {
  if (!backslash) return s.replace(/''/g, "'");
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "'" && s[i + 1] === "'") { out += "'"; i++; continue; }
    if (c !== '\\') { out += c; continue; }
    const n = s[++i];
    switch (n) {
      case 'n': out += '\n'; break;
      case 'r': out += '\r'; break;
      case 't': out += '\t'; break;
      case '0': out += '\0'; break;
      case 'b': out += '\b'; break;
      case 'Z': out += '\x1a'; break;
      case undefined: break;
      default: out += n;
    }
  }
  return out;
}

function parseInsert(stmt, dialect) {
  const m = /^(?:INSERT|REPLACE)\s+(?:(?:LOW_PRIORITY|DELAYED|HIGH_PRIORITY|IGNORE|OR\s+\w+)\s+)*INTO\s+/i.exec(stmt);
  if (!m) return null;
  const backslash = dialect === 'mysql';
  const { name, end } = readName(stmt, m[0].length);
  let i = end;
  while (/\s/.test(stmt[i])) i++;
  let columns = null;
  if (stmt[i] === '(') {
    const close = stmt.indexOf(')', i);
    columns = stmt.slice(i + 1, close).split(',').map((c) => unquoteIdent(c));
    i = close + 1;
  }
  const vm = /^\s*VALUES?\s*/i.exec(stmt.slice(i));
  if (!vm) return { key: tableKey(name), columns, rows: [], unsupported: true };
  i += vm[0].length;
  const rows = [];
  const s = stmt;
  while (i < s.length) {
    while (i < s.length && s[i] !== '(') {
      if (/[A-Za-z]/.test(s[i])) { i = s.length; break; } // ON DUPLICATE KEY / RETURNING etc.
      i++;
    }
    if (i >= s.length) break;
    // read one tuple
    let depth = 0, start = i + 1, j = i;
    const vals = [];
    for (; j < s.length; j++) {
      const c = s[j];
      if (c === "'") { j = skipQuoted(s, j, backslash || /[Ee]$/.test(s.slice(Math.max(0, j - 1), j))) - 1; continue; }
      if (c === '"' || c === '`') { j = skipQuoted(s, j, false) - 1; continue; }
      if (c === '(') { depth++; if (depth === 1) start = j + 1; continue; }
      if (c === ')') {
        depth--;
        if (depth === 0) { vals.push(s.slice(start, j)); break; }
        continue;
      }
      if (c === ',' && depth === 1) { vals.push(s.slice(start, j)); start = j + 1; }
    }
    rows.push(vals.map((v) => parseValue(v, dialect)));
    i = j + 1;
  }
  return { key: tableKey(name), columns, rows };
}

function copyUnescape(v) {
  if (v === '\\N') return null;
  if (v.indexOf('\\') < 0) return v;
  return v.replace(/\\(.)/g, (_, c) => ({ n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v' }[c] ?? c));
}

/**
 * Reads a dump in pieces, so files of any size work. Feed text with push(), then call end().
 * Calls back with what it finds:
 *   onCreate(table, columns, types)
 *   onRows(table, columns | null, rows)      INSERT or COPY data, in batches
 * Statements it doesn't need (SET, LOCK, ALTER, functions...) are skipped.
 */
class DumpStream {
  constructor(handlers, dialect) {
    this.h = handlers;
    this.dialect = dialect || null;
    this.buf = '';
    this.pos = 0;
    this.start = -1; // start of the statement being read
    this.quote = null;
    this.quoteBs = false;
    this.dollar = null;
    this.mode = 'sql'; // 'sql' | 'copy-skipline' | 'copy'
    this.copy = null;
    this.copyRows = [];
    this.statements = 0;
    this.skipped = 0;
    this.ended = false;
  }

  push(chunk) {
    if (this.buf.length === 0 && this.pos === 0 && !this.statements && chunk.charCodeAt(0) === 0xfeff) chunk = chunk.slice(1);
    this.buf += chunk;
    if (!this.dialect) {
      if (this.buf.length < 200000) return; // wait for enough text to tell the dialect
      this.dialect = detectDialect(this.buf.slice(0, 200000));
    }
    this._run();
  }

  end() {
    this.ended = true;
    if (!this.dialect) this.dialect = detectDialect(this.buf.slice(0, 200000));
    this._run();
    if (this.start >= 0) {
      const tail = this.buf.slice(this.start).trim();
      if (tail) this._statement(tail);
      this.start = -1;
    }
    this._flushCopy();
  }

  _run() {
    const b = this.buf;
    const n = b.length;
    const limit = this.ended ? n : n - 64; // keep lookahead room at chunk edges
    const bs = this.dialect === 'mysql';
    const isPg = this.dialect === 'postgres';
    let i = this.pos;
    const special = /['"`;\-\/$#]/g;

    while (i < limit) {
      if (this.mode !== 'sql') {
        const nl = b.indexOf('\n', i);
        if (nl < 0) { if (this.ended) i = n; break; }
        if (this.mode === 'copy-skipline') { this.mode = 'copy'; i = nl + 1; continue; }
        let line = b.slice(i, nl);
        if (line.endsWith('\r')) line = line.slice(0, -1);
        i = nl + 1;
        if (line === '\\.') { this._flushCopy(); this.mode = 'sql'; this.copy = null; continue; }
        this._copyLine(line);
        continue;
      }

      if (this.quote) {
        const q = this.quote;
        let j = b.indexOf(q, i);
        if (this.quoteBs) {
          const k = b.indexOf('\\', i);
          if (k >= 0 && (j < 0 || k < j)) { if (k + 1 >= limit && !this.ended) { i = k; break; } i = k + 2; continue; }
        }
        if (j < 0 || (j + 1 >= limit && !this.ended)) { i = j < 0 ? Math.max(i, limit) : j; if (j < 0) i = limit; break; }
        if (b[j + 1] === q) { i = j + 2; continue; }
        this.quote = null;
        i = j + 1;
        continue;
      }

      if (this.dollar) {
        const j = b.indexOf(this.dollar, i);
        if (j < 0) { i = Math.max(i, limit - this.dollar.length); break; }
        i = j + this.dollar.length;
        this.dollar = null;
        continue;
      }

      if (this.start < 0) {
        // between statements: skip blanks and comments
        const c = b[i];
        if (c === ' ' || c === '\n' || c === '\r' || c === '\t' || c === ';') { i++; continue; }
        if ((c === '-' && b[i + 1] === '-') || (c === '#' && bs)) {
          const e = b.indexOf('\n', i);
          if (e < 0) { if (this.ended) i = n; break; }
          i = e + 1; continue;
        }
        if (c === '/' && b[i + 1] === '*') {
          const e = b.indexOf('*/', i + 2);
          if (e < 0) { if (this.ended) i = n; break; }
          i = e + 2; continue;
        }
        this.start = i;
      }

      special.lastIndex = i;
      const m = special.exec(b);
      if (!m || m.index >= limit) { i = limit; break; }
      i = m.index;
      const c = m[0];
      if (c === "'") {
        this.quote = "'";
        this.quoteBs = bs || (isPg && /[Ee]/.test(b[i - 1] || '') && !/\w/.test(b[i - 2] || ''));
        i++; continue;
      }
      if (c === '"' || c === '`') { this.quote = c; this.quoteBs = false; i++; continue; }
      if (c === '-') {
        if (b[i + 1] === '-') { const e = b.indexOf('\n', i); if (e < 0) { if (this.ended) i = n; break; } i = e + 1; } else i++;
        continue;
      }
      if (c === '/') {
        if (b[i + 1] === '*') { const e = b.indexOf('*/', i + 2); if (e < 0) { if (this.ended) i = n; break; } i = e + 2; } else i++;
        continue;
      }
      if (c === '$') {
        if (isPg) {
          const dm = /^\$[A-Za-z_]*\$/.exec(b.slice(i, i + 64));
          if (dm) { this.dollar = dm[0]; i += dm[0].length; continue; }
        }
        i++; continue;
      }
      if (c === '#') { i++; continue; }
      // ';' ends the statement
      const stmt = b.slice(this.start, i).trim();
      this.start = -1;
      i++;
      this._statement(stmt);
    }

    // drop text that has been fully read
    const keep = this.start >= 0 ? Math.min(this.start, i) : i;
    if (keep > 1 << 20 || keep === n) {
      this.buf = b.slice(keep);
      i -= keep;
      if (this.start >= 0) this.start -= keep;
    }
    this.pos = i;
  }

  _statement(stmt) {
    if (!stmt) return;
    this.statements++;
    const head = stmt.slice(0, 12).toUpperCase();
    const bs = this.dialect === 'mysql';
    if (head.startsWith('CREATE')) {
      const c = parseCreate(stmt, bs);
      if (c) this.h.onCreate(c.key, c.columns, c.types); else this.skipped++;
      return;
    }
    if (head.startsWith('INSERT') || head.startsWith('REPLACE')) {
      const r = parseInsert(stmt, this.dialect);
      if (!r || r.unsupported) { this.skipped++; return; }
      if (r.rows.length) this.h.onRows(r.key, r.columns && r.columns.length ? r.columns : null, r.rows);
      return;
    }
    if (head.startsWith('COPY')) {
      const m = /^COPY\s+(\S+(?:\s*\.\s*\S+)?)\s*(?:\(([^)]*)\))?\s+FROM\s+stdin/i.exec(stmt);
      if (!m) { this.skipped++; return; }
      this.copy = { key: tableKey(m[1]), columns: m[2] ? m[2].split(',').map((x) => unquoteIdent(x)) : null };
      this.mode = 'copy-skipline';
      return;
    }
    this.skipped++;
  }

  _copyLine(line) {
    this.copyRows.push(line.split('\t').map(copyUnescape));
    if (this.copyRows.length >= 5000) this._flushCopy();
  }

  _flushCopy() {
    if (this.copy && this.copyRows.length) {
      this.h.onRows(this.copy.key, this.copy.columns, this.copyRows);
      this.copyRows = [];
    }
  }
}

/**
 * Reads a whole dump held in a string. Used by tests and small files.
 * @returns {{dialect:string, tables:Array<{name,columns,types,rows}>, statements:number, skipped:number}}
 */
function parseDump(text) {
  const tables = new Map();
  const get = (key) => {
    let t = tables.get(key);
    if (!t) { t = { name: key, columns: [], types: [], rows: [] }; tables.set(key, t); }
    return t;
  };
  const ds = new DumpStream({
    onCreate(key, columns, types) {
      const t = get(key);
      if (!t.columns.length) { t.columns = columns; t.types = types; }
    },
    onRows(key, cols, rows) {
      const t = get(key);
      if (cols) {
        if (!t.columns.length) { t.columns = cols.slice(); t.types = cols.map(() => ''); }
        const map = cols.map((c) => {
          let k = t.columns.indexOf(c);
          if (k < 0) { t.columns.push(c); t.types.push(''); k = t.columns.length - 1; }
          return k;
        });
        for (const row of rows) {
          const full = new Array(t.columns.length).fill(null);
          map.forEach((k, idx) => { full[k] = row[idx]; });
          t.rows.push(full);
        }
      } else for (const row of rows) t.rows.push(row);
    },
  });
  ds.push(text);
  ds.end();
  const out = [];
  for (const t of tables.values()) {
    const width = Math.max(t.columns.length, ...t.rows.slice(0, 1000).map((r) => r.length));
    while (t.columns.length < width) { t.columns.push('col' + (t.columns.length + 1)); t.types.push(''); }
    out.push(t);
  }
  return { dialect: ds.dialect, tables: out, statements: ds.statements, skipped: ds.skipped };
}

module.exports = { parseDump, DumpStream, detectDialect };
