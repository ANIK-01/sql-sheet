import type { Completion, CompletionContext, CompletionResult } from '@codemirror/autocomplete';
import { api, type TableInfo } from '../../api';
import { get } from '../../state/store';
import { loadTables } from '../explorer/actions';

/** Where the query runs: which open source and database. */
export interface Where {
  sourceId: string;
  db: string | null;
}

type Column = { name: string; type: string };

// columns of each table, asked for once per session (tables rarely change while you type)
const cache = new Map<string, Promise<Column[]>>();

/** Forget a table's columns, after its structure changed. */
export function forgetColumns(sourceId: string) {
  for (const k of [...cache.keys()]) if (k.startsWith(`${sourceId}|`)) cache.delete(k);
}

function tablesOf(w: Where): TableInfo[] {
  const src = get().sources[w.sourceId];
  if (!src) return [];
  const db = w.db ?? (src.info.flat ? src.dbOrder[0] : null);
  if (!db) return [];
  const node = src.dbs?.[db];
  if (node && node.tables === null && !node.loading) loadTables(w.sourceId, db);
  return node?.tables ?? [];
}

function columnsOf(w: Where, t: TableInfo): Promise<Column[]> {
  const key = `${w.sourceId}|${t.table.db ?? ''}|${t.table.schema ?? ''}|${t.table.name}`;
  let p = cache.get(key);
  if (!p) {
    p = api.structure
      .get(w.sourceId, t.table)
      .then((s) => s.columns.map((c) => ({ name: c.name, type: c.typeName })))
      .catch(() => {
        cache.delete(key);
        return [];
      });
    cache.set(key, p);
  }
  return p;
}

const bare = (s: string) => s.replace(/^[`"[]|[`"\]]$/g, '');

/** Tables named after FROM, JOIN, UPDATE or INTO, with their aliases: alias (or name) -> table name. */
function tablesInQuery(sql: string): Map<string, string> {
  const found = new Map<string, string>();
  const re = /\b(?:from|join|update|into)\s+((?:[`"[]?[\w$]+[`"\]]?\.)?[`"[]?[\w$]+[`"\]]?)(?:\s+(?:as\s+)?([`"[]?[\w$]+[`"\]]?))?/gi;
  const words = /^(where|on|join|left|right|inner|outer|cross|full|natural|group|order|limit|having|set|values|union|select|using)$/i;
  for (let m = re.exec(sql); m; m = re.exec(sql)) {
    const name = bare(m[1].split('.').pop()!);
    found.set(name.toLowerCase(), name);
    if (m[2] && !words.test(bare(m[2]))) found.set(bare(m[2]).toLowerCase(), name);
  }
  return found;
}

const tableOption = (t: TableInfo): Completion => ({ label: t.label, type: t.kind === 'view' ? 'class' : 'type', detail: t.kind === 'view' ? 'view' : 'table', boost: 2 });
const columnOption = (c: Column, table?: string): Completion => ({ label: c.name, type: 'property', detail: table ? `${c.type} · ${table}` : c.type, boost: 3 });

/** Completes table names (after FROM, JOIN...) and column names (after `alias.`, and of the tables in the query). */
export function schemaCompletion(where: () => Where | null) {
  return async (ctx: CompletionContext): Promise<CompletionResult | null> => {
    const w = where();
    if (!w) return null;
    const dotted = ctx.matchBefore(/[`"[]?[\w$]+[`"\]]?\.[`"[]?[\w$]*/);
    const tables = tablesOf(w);
    const find = (name: string) => tables.find((t) => t.table.name.toLowerCase() === name.toLowerCase() || t.label.toLowerCase() === name.toLowerCase());
    if (dotted) {
      const dot = dotted.text.lastIndexOf('.');
      const head = bare(dotted.text.slice(0, dot)).toLowerCase();
      const used = tablesInQuery(ctx.state.doc.toString());
      const t = find(used.get(head) ?? head);
      if (!t) return null;
      const cols = await columnsOf(w, t);
      if (ctx.aborted) return null;
      return { from: dotted.from + dot + 1, options: cols.map((c) => columnOption(c)), validFor: /^[`"[]?[\w$]*$/ };
    }
    const word = ctx.matchBefore(/[\w$]+/);
    if (!word && !ctx.explicit) return null;
    const from = word ? word.from : ctx.pos;
    const before = ctx.state.sliceDoc(Math.max(0, from - 40), from);
    if (/\b(from|join|update|into|table|describe|desc)\s+$/i.test(before)) return { from, options: tables.map(tableOption), validFor: /^[\w$]*$/ };
    // elsewhere: the columns of the tables in this query, then all tables
    const used = tablesInQuery(ctx.state.doc.toString());
    const names = [...new Set(used.values())];
    const lists = await Promise.all(names.map((n) => find(n)).filter((t): t is TableInfo => !!t).map(async (t) => ({ t, cols: await columnsOf(w, t) })));
    if (ctx.aborted) return null;
    const seen = new Set<string>();
    const options: Completion[] = [];
    for (const { t, cols } of lists)
      for (const c of cols) {
        if (seen.has(c.name)) continue;
        seen.add(c.name);
        options.push(columnOption(c, lists.length > 1 ? t.label : undefined));
      }
    options.push(...tables.map((t) => ({ ...tableOption(t), boost: 1 })));
    return options.length ? { from, options, validFor: /^[\w$]*$/ } : null;
  };
}
