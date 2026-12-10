/**
 * Checks SQL while it is typed, without running it: things that are surely broken (errors)
 * and names that don't exist in the database (warnings). The database has the final word;
 * these marks never block Run.
 */

export interface Problem {
  from: number;
  to: number;
  severity: 'error' | 'warning';
  message: string;
  /** A one-click fix: replace from..to with this text. */
  fix?: { label: string; insert: string };
}

export interface Names {
  /** Tables and views of the database the query runs on (lower case). */
  tables: Set<string>;
  /** Columns of a table (lower case), when known. */
  columns: (table: string) => string[] | undefined;
}

type Kind = 'word' | 'ident' | 'string' | 'number' | 'comment' | 'sym' | 'space';
interface Token {
  kind: Kind;
  text: string;
  from: number;
  to: number;
  /** Words in upper case, quoted names without their quotes. */
  value: string;
}

const STARTERS = new Set(
  'SELECT INSERT UPDATE DELETE CREATE ALTER DROP TRUNCATE WITH SHOW DESCRIBE DESC EXPLAIN USE SET BEGIN START COMMIT ROLLBACK GRANT REVOKE REPLACE CALL PRAGMA VACUUM ANALYZE COPY VALUES TABLE RENAME LOCK UNLOCK OPTIMIZE REPAIR CHECK DECLARE DO MERGE COMMENT SAVEPOINT RELEASE REINDEX ATTACH DETACH HANDLER LOAD FLUSH KILL RESET LISTEN NOTIFY PREPARE EXECUTE DEALLOCATE CLUSTER REFRESH DELIMITER SOURCE END'.split(' '),
);
const CLAUSES = new Set('FROM WHERE GROUP ORDER HAVING LIMIT UNION INTERSECT EXCEPT JOIN ON SET VALUES INTO OFFSET RETURNING WINDOW INNER LEFT RIGHT FULL CROSS'.split(' '));
const KEYWORDS = new Set([...STARTERS, ...CLAUSES, ...'AS AND OR NOT IN IS NULL LIKE ILIKE BETWEEN EXISTS CASE WHEN THEN ELSE BY ASC DESC DISTINCT ALL ANY OUTER NATURAL USING LATERAL OVER PARTITION FOR UPDATE SHARE NOWAIT SKIP LOCKED IGNORE DUPLICATE KEY CONFLICT NOTHING DEFAULT TRUE FALSE INTERVAL STRAIGHT_JOIN FORCE INDEX USE'.split(' ')]);
/** After these a value or condition must follow. */
const NEEDS_MORE = new Set(['AND', 'OR', 'WHERE', 'ON', 'HAVING', 'SET', 'BY', 'SELECT', 'FROM', 'JOIN', 'NOT']);
const NEXT_CLAUSE = new Set(['FROM', 'WHERE', 'GROUP', 'ORDER', 'HAVING', 'LIMIT', 'UNION', 'INTERSECT', 'EXCEPT', 'OFFSET', 'RETURNING']);

/** Splits SQL into tokens. `open` reports a quote or comment that never ends. */
export function tokenize(sql: string, driver: string): { tokens: Token[]; open?: { from: number; what: string } } {
  const tokens: Token[] = [];
  const mysql = driver === 'mysql';
  let i = 0;
  const push = (kind: Kind, from: number, to: number, value?: string) => {
    const text = sql.slice(from, to);
    tokens.push({ kind, text, from, to, value: value ?? (kind === 'word' ? text.toUpperCase() : text) });
  };
  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];
    const start = i;
    if (/\s/.test(ch)) {
      while (i < sql.length && /\s/.test(sql[i])) i++;
      push('space', start, i);
    } else if ((ch === '-' && next === '-') || (mysql && ch === '#')) {
      while (i < sql.length && sql[i] !== '\n') i++;
      push('comment', start, i);
    } else if (ch === '/' && next === '*') {
      const end = sql.indexOf('*/', i + 2);
      if (end < 0) return { tokens, open: { from: start, what: 'comment' } };
      i = end + 2;
      push('comment', start, i);
    } else if (ch === "'" || (ch === '"' && mysql) || ((ch === 'E' || ch === 'e') && next === "'" && driver === 'postgres')) {
      const q = ch === 'E' || ch === 'e' ? "'" : ch;
      i += ch === q ? 1 : 2;
      const escapes = mysql || ch !== q;
      let closed = false;
      while (i < sql.length) {
        if (escapes && sql[i] === '\\') { i += 2; continue; }
        if (sql[i] === q) {
          if (sql[i + 1] === q) { i += 2; continue; }
          i++;
          closed = true;
          break;
        }
        i++;
      }
      if (!closed) return { tokens, open: { from: start, what: 'text' } };
      push('string', start, i);
    } else if (ch === '"' || ch === '`' || (ch === '[' && driver === 'sqlite')) {
      const q = ch === '[' ? ']' : ch;
      let j = i + 1;
      while (j < sql.length && !(sql[j] === q && sql[j + 1] !== q)) j += sql[j] === q ? 2 : 1;
      if (j >= sql.length) return { tokens, open: { from: start, what: 'name' } };
      i = j + 1;
      push('ident', start, i, sql.slice(start + 1, j).split(q + q).join(q));
    } else if (ch === '$' && driver === 'postgres' && /^\$[A-Za-z_]*\$/.test(sql.slice(i))) {
      const tag = /^\$[A-Za-z_]*\$/.exec(sql.slice(i))![0];
      const end = sql.indexOf(tag, i + tag.length);
      if (end < 0) return { tokens, open: { from: start, what: 'text' } };
      i = end + tag.length;
      push('string', start, i);
    } else if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(next ?? ''))) {
      while (i < sql.length && /[0-9a-fA-FxX._]/.test(sql[i])) i++;
      push('number', start, i);
    } else if (/[A-Za-z_\u0080-￿]/.test(ch)) {
      while (i < sql.length && /[A-Za-z0-9_$\u0080-￿]/.test(sql[i])) i++;
      push('word', start, i);
    } else {
      const two = sql.slice(i, i + 2);
      i += ['<=', '>=', '<>', '!=', '::', '||', '->', ':='].includes(two) ? 2 : 1;
      push('sym', start, i);
    }
  }
  return { tokens };
}

/** Edit distance, for "did you mean". */
export function distance(a: string, b: string): number {
  const d = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0];
    d[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = d[j];
      d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return d[b.length];
}

/** The closest of `options` within two edits, if any. */
export function closest(word: string, options: Iterable<string>): string | undefined {
  let best: string | undefined;
  let bestD = 3;
  const w = word.toLowerCase();
  for (const o of options) {
    const dd = distance(w, o.toLowerCase());
    if (dd < bestD && dd <= Math.max(1, Math.floor(w.length / 3))) [best, bestD] = [o, dd];
  }
  return best;
}

/** A name as it was typed (words keep their case; quoted names lose their quotes). */
const shown = (t: Token) => (t.kind === 'word' ? t.text : t.value);

const isName = (t: Token | undefined) => !!t && (t.kind === 'ident' || (t.kind === 'word' && !KEYWORDS.has(t.value)));

/** Every problem in `sql`. `names` adds warnings for unknown tables and columns. */
export function checkSql(sql: string, driver: string, names?: Names): Problem[] {
  const out: Problem[] = [];
  const { tokens: all, open } = tokenize(sql, driver);
  if (open) {
    const what = open.what === 'comment' ? 'This comment is never closed (*/ missing)' : open.what === 'name' ? 'This quoted name is never closed' : 'This text is never closed: a quote is missing';
    out.push({ from: open.from, to: Math.min(sql.length, open.from + 1), severity: 'error', message: what });
  }
  const tokens = all.filter((t) => t.kind !== 'space' && t.kind !== 'comment');

  // brackets
  const stack: Token[] = [];
  for (const t of tokens) {
    if (t.text === '(') stack.push(t);
    else if (t.text === ')') {
      if (!stack.pop()) out.push({ from: t.from, to: t.to, severity: 'error', message: 'This ) has no ( to close' });
    } else if (t.text === ';') {
      for (const o of stack.splice(0)) out.push({ from: o.from, to: o.to, severity: 'error', message: 'This ( is never closed' });
    }
  }
  if (!open) for (const o of stack) out.push({ from: o.from, to: o.to, severity: 'error', message: 'This ( is never closed' });

  // statement by statement
  let stmt: Token[] = [];
  const flush = () => {
    if (stmt.length) checkStatement(stmt, driver, out, names);
    stmt = [];
  };
  for (const t of tokens) {
    if (t.text === ';') flush();
    else stmt.push(t);
  }
  flush();
  return out.sort((a, b) => a.from - b.from);
}

function checkStatement(t: Token[], driver: string, out: Problem[], names?: Names) {
  const first = t[0];
  if (first.kind === 'word' && !STARTERS.has(first.value)) {
    const guess = closest(first.value, STARTERS);
    out.push({
      from: first.from,
      to: first.to,
      severity: 'error',
      message: guess ? `Unknown command ${first.text}. Did you mean ${guess}?` : `A statement can't start with ${first.text}`,
      fix: guess ? { label: `Change to ${guess}`, insert: guess } : undefined,
    });
  }
  let depth = 0;
  const fromAt = new Map<number, boolean>(); // depth → a FROM was seen in this SELECT
  for (let i = 0; i < t.length; i++) {
    const a = t[i];
    const b = t[i + 1];
    if (a.text === '(') { depth++; fromAt.delete(depth); continue; }
    if (a.text === ')') { depth--; continue; }
    if (a.kind === 'word' && a.value === 'SELECT') fromAt.set(depth, false);
    if (a.kind === 'word' && a.value === 'FROM') fromAt.set(depth, true);
    const end = !b || b.text === ')';
    if (a.kind === 'word' && (a.value === 'AND' || a.value === 'OR') && b?.kind === 'word' && (b.value === 'AND' || b.value === 'OR')) {
      out.push({ from: a.from, to: b.to, severity: 'error', message: `${a.value} ${b.value}: a condition is missing between them` });
      i++;
      continue;
    }
    if (a.kind === 'word' && b?.kind === 'word' && a.value === b.value && ['FROM', 'WHERE', 'SELECT', 'SET', 'ON', 'BY', 'JOIN'].includes(a.value)) {
      out.push({ from: a.from, to: b.to, severity: 'error', message: `${a.value} twice in a row`, fix: { label: `Remove one ${a.value}`, insert: a.text } });
      continue;
    }
    if (a.kind === 'word' && NEEDS_MORE.has(a.value) && (end || (b.kind === 'word' && NEXT_CLAUSE.has(b.value)))) {
      // "SELECT FROM", "WHERE ORDER BY", "AND" at the end…
      if (!(a.value === 'BY' && end)) out.push({ from: a.from, to: a.to, severity: 'error', message: end ? `Nothing after ${a.value}` : `${a.value} needs something before ${b.value}` });
      continue;
    }
    if (a.text === ',') {
      if (end || (b.kind === 'word' && NEXT_CLAUSE.has(b.value))) out.push({ from: a.from, to: a.to, severity: 'error', message: end ? 'Extra comma at the end' : `Extra comma before ${b.value}`, fix: { label: 'Remove the comma', insert: '' } });
      else if (b.text === ',') out.push({ from: a.from, to: b.to, severity: 'error', message: 'Two commas in a row: something is missing between them' });
      continue;
    }
    if (a.kind === 'sym' && ['=', '<', '>', '<=', '>=', '<>', '!='].includes(a.text) && b?.kind === 'sym' && ['=', '<', '>', '<=', '>=', '<>', '!='].includes(b.text)) {
      out.push({ from: a.from, to: b.to, severity: 'error', message: `${a.text} ${b.text}: a value is missing between them` });
      continue;
    }
    if (a.kind === 'word' && (a.value === 'WHERE' || a.value === 'GROUP' || a.value === 'HAVING') && first.value === 'SELECT' && fromAt.get(depth) === false) {
      out.push({ from: a.from, to: a.to, severity: 'error', message: `${a.value} needs a FROM before it` });
    }
  }
  if (names) checkNames(t, driver, out, names);
}


/** Unknown tables after FROM / JOIN / UPDATE / INTO, and unknown columns as alias.column. */
function checkNames(t: Token[], _driver: string, out: Problem[], names: Names) {
  if (!names.tables.size) return;
  const start = t[0].value;
  if (['CREATE', 'DROP', 'ALTER', 'RENAME', 'USE', 'SHOW', 'SET', 'GRANT', 'REVOKE', 'TRUNCATE'].includes(start)) return;
  const ctes = new Set<string>();
  // WITH a AS (…), b AS (…)
  for (let i = 0; i < t.length - 2; i++) if (isName(t[i]) && t[i + 1].value === 'AS' && t[i + 2].text === '(' && (t[i - 1]?.value === 'WITH' || t[i - 1]?.text === ',' || t[i - 1]?.value === 'RECURSIVE')) ctes.add(t[i].value.toLowerCase());
  const aliases = new Map<string, string>(); // alias → table (lower case)
  const known = (n: string) => names.tables.has(n) || ctes.has(n);
  for (let i = 0; i < t.length; i++) {
    const k = t[i];
    const opens = k.kind === 'word' && (k.value === 'FROM' || k.value === 'JOIN' || (k.value === 'UPDATE' && i === 0) || (k.value === 'INTO' && start !== 'SELECT'));
    if (!opens) continue;
    let j = i + 1;
    // FROM a, b: each table in the list
    for (;;) {
      const n = t[j];
      if (!isName(n)) break;
      let name = n;
      if (t[j + 1]?.text === '.' && isName(t[j + 2])) {
        name = t[j + 2]; // db.table / schema.table: checked only by its last part when that db is ours
        j += 2;
        if (!names.tables.has(name.value.toLowerCase())) { j++; break; }
      }
      const lower = name.value.toLowerCase();
      if (!known(lower) && t[j + 1]?.text !== '(') {
        const guess = closest(name.value, [...names.tables]);
        out.push({ from: name.from, to: name.to, severity: 'warning', message: `No table named ${shown(name)} here${guess ? `. Did you mean ${guess}?` : ''}`, fix: guess && name.kind === 'word' ? { label: `Change to ${guess}`, insert: guess } : undefined });
      }
      aliases.set(lower, lower);
      j++;
      if (t[j]?.value === 'AS') j++;
      if (isName(t[j]) && t[j].value !== 'SET') {
        aliases.set(t[j].value.toLowerCase(), lower);
        j++;
      }
      if (k.value === 'FROM' && t[j]?.text === ',') { j++; continue; }
      break;
    }
  }
  // alias.column
  for (let i = 0; i + 2 < t.length; i++) {
    if (!isName(t[i]) || t[i + 1].text !== '.' || !isName(t[i + 2])) continue;
    if (t[i + 3]?.text === '.' || t[i + 3]?.text === '(' || t[i - 1]?.text === '.') continue;
    const table = aliases.get(t[i].value.toLowerCase());
    if (!table || ctes.has(table)) continue;
    const cols = names.columns(table);
    const col = t[i + 2];
    if (!cols || cols.includes(col.value.toLowerCase())) continue;
    const guess = closest(col.value, cols);
    out.push({ from: col.from, to: col.to, severity: 'warning', message: `No column ${shown(col)} in ${table}${guess ? `. Did you mean ${guess}?` : ''}`, fix: guess && col.kind === 'word' ? { label: `Change to ${guess}`, insert: guess } : undefined });
  }
}

/** The tables a query reads (lower case), to load their columns before checking. */
export function tablesUsed(sql: string, driver: string): string[] {
  const { tokens } = tokenize(sql, driver);
  const t = tokens.filter((x) => x.kind !== 'space' && x.kind !== 'comment');
  const out = new Set<string>();
  for (let i = 0; i < t.length - 1; i++) {
    if (t[i].kind === 'word' && ['FROM', 'JOIN', 'UPDATE', 'INTO'].includes(t[i].value)) {
      let j = i + 1;
      while (isName(t[j])) {
        const n = t[j + 1]?.text === '.' && isName(t[j + 2]) ? t[j + 2] : t[j];
        out.add(n.value.toLowerCase());
        j += n === t[j] ? 1 : 3;
        if (t[j]?.value === 'AS') j++;
        if (isName(t[j])) j++;
        if (t[j]?.text === ',') j++;
        else break;
      }
    }
  }
  return [...out];
}

/**
 * Where the database's own error points, in the text that ran: MySQL says "at line N",
 * Postgres "(at character N)", SQLite 'near "X"'.
 */
export function errorSpot(message: string, ran: string): { from: number; to: number } | null {
  const lineAt = (n: number) => {
    let from = 0;
    for (let k = 1; k < n; k++) {
      const nl = ran.indexOf('\n', from);
      if (nl < 0) return null;
      from = nl + 1;
    }
    const nl = ran.indexOf('\n', from);
    return { from, to: nl < 0 ? ran.length : nl };
  };
  const ch = /\(at character (\d+)\)/.exec(message);
  if (ch) {
    const at = Math.max(0, Math.min(ran.length, Number(ch[1]) - 1));
    const word = /^[\w$]+|^./.exec(ran.slice(at));
    return { from: at, to: at + (word?.[0].length ?? 1) };
  }
  const near = /near ['"]([\s\S]*?)['"](?: at line (\d+))?/.exec(message);
  if (near) {
    const line = near[2] ? lineAt(Number(near[2])) : { from: 0, to: ran.length };
    if (!line) return null;
    const snippet = near[1].slice(0, 40);
    const at = snippet ? ran.indexOf(snippet, line.from) : -1;
    if (at >= 0) {
      const word = /^[\w$]+|^\S/.exec(ran.slice(at));
      return { from: at, to: at + (word?.[0].length ?? 1) };
    }
    return near[2] ? line : null;
  }
  const line = /at line (\d+)/.exec(message);
  return line ? lineAt(Number(line[1])) : null;
}
