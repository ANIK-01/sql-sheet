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
 * @param {string} text  full file contents
 * @returns {{dialect:string, tables:Array<{name,columns,types,rows}>, statements:number, skipped:number}}
 */
function parseDump(text) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const dialect = detectDialect(text.slice(0, 200000));
  const backslash = dialect === 'mysql';
  const tables = new Map();
  const get = (key) => {
    let t = tables.get(key);
    if (!t) { t = { name: key, columns: [], types: [], rows: [] }; tables.set(key, t); }
    return t;
  };
  let statements = 0, skipped = 0;
  const n = text.length;
  let i = 0;

  const handle = (stmt, endIdx) => {
    statements++;
    const head = stmt.slice(0, 12).toUpperCase();
    if (head.startsWith('CREATE')) {
      const c = parseCreate(stmt, backslash);
      if (c) {
        const t = get(c.key);
        if (!t.columns.length) { t.columns = c.columns; t.types = c.types; }
      } else skipped++;
      return endIdx;
    }
    if (head.startsWith('INSERT') || head.startsWith('REPLACE')) {
      const r = parseInsert(stmt, dialect);
      if (!r || r.unsupported) { skipped++; return endIdx; }
      const t = get(r.key);
      if (r.columns && r.columns.length) {
        if (!t.columns.length) { t.columns = r.columns.slice(); t.types = r.columns.map(() => ''); }
        const map = r.columns.map((c) => {
          let k = t.columns.indexOf(c);
          if (k < 0) { t.columns.push(c); t.types.push(''); k = t.columns.length - 1; }
          return k;
        });
        for (const row of r.rows) {
          const full = new Array(t.columns.length).fill(null);
          map.forEach((k, idx) => { full[k] = row[idx]; });
          t.rows.push(full);
        }
      } else {
        for (const row of r.rows) t.rows.push(row);
      }
      return endIdx;
    }
    if (head.startsWith('COPY')) {
      const m = /^COPY\s+(\S+(?:\s*\.\s*\S+)?)\s*(?:\(([^)]*)\))?\s+FROM\s+stdin/i.exec(stmt);
      if (!m) { skipped++; return endIdx; }
      const t = get(tableKey(m[1]));
      const cols = m[2] ? m[2].split(',').map((c) => unquoteIdent(c)) : null;
      if (cols && !t.columns.length) { t.columns = cols; t.types = cols.map(() => ''); }
      const map = cols ? cols.map((c) => t.columns.indexOf(c)) : null;
      // data starts on the next line
      let p = text.indexOf('\n', endIdx);
      if (p < 0) return n;
      p++;
      while (p < n) {
        let e = text.indexOf('\n', p);
        if (e < 0) e = n;
        let line = text.slice(p, e);
        if (line.endsWith('\r')) line = line.slice(0, -1);
        p = e + 1;
        if (line === '\\.') break;
        const vals = line.split('\t').map(copyUnescape);
        if (map && map.every((k) => k >= 0)) {
          const full = new Array(t.columns.length).fill(null);
          map.forEach((k, idx) => { full[k] = vals[idx]; });
          t.rows.push(full);
        } else t.rows.push(vals);
      }
      return p;
    }
    skipped++;
    return endIdx;
  };

  while (i < n) {
    // skip whitespace and comments
    const c = text[i];
    if (c === ' ' || c === '\n' || c === '\r' || c === '\t' || c === ';') { i++; continue; }
    if (c === '-' && text[i + 1] === '-') { const e = text.indexOf('\n', i); i = e < 0 ? n : e + 1; continue; }
    if (c === '#' && dialect === 'mysql') { const e = text.indexOf('\n', i); i = e < 0 ? n : e + 1; continue; }
    if (c === '/' && text[i + 1] === '*') { const e = text.indexOf('*/', i + 2); i = e < 0 ? n : e + 2; continue; }
    // read statement until ; outside quotes
    const start = i;
    let j = i;
    let dollarTag = null;
    for (; j < n; j++) {
      const ch = text[j];
      if (dollarTag) {
        if (ch === '$' && text.startsWith(dollarTag, j)) { j += dollarTag.length - 1; dollarTag = null; }
        continue;
      }
      if (ch === "'") {
        const eStr = dialect === 'postgres' && /[Ee]/.test(text[j - 1] || '') && !/\w/.test(text[j - 2] || '');
        j = skipQuoted(text, j, backslash || eStr) - 1; continue;
      }
      if (ch === '"' || ch === '`') { j = skipQuoted(text, j, false) - 1; continue; }
      if (ch === '-' && text[j + 1] === '-') { const e = text.indexOf('\n', j); j = (e < 0 ? n : e) - 1; continue; }
      if (ch === '/' && text[j + 1] === '*') { const e = text.indexOf('*/', j + 2); j = (e < 0 ? n : e + 2) - 1; continue; }
      if (ch === '$' && dialect === 'postgres') {
        const m = /^\$[A-Za-z_]*\$/.exec(text.slice(j, j + 64));
        if (m) { dollarTag = m[0]; j += m[0].length - 1; continue; }
      }
      if (ch === ';') break;
    }
    const stmt = text.slice(start, j).trim();
    i = handle(stmt, j + 1);
  }

  const out = [];
  for (const t of tables.values()) {
    const width = Math.max(t.columns.length, ...t.rows.slice(0, 1000).map((r) => r.length));
    while (t.columns.length < width) { t.columns.push('col' + (t.columns.length + 1)); t.types.push(''); }
    out.push(t);
  }
  return { dialect, tables: out, statements, skipped };
}

module.exports = { parseDump, detectDialect };
