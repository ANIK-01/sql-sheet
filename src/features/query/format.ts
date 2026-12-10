import type { EditorView } from '@codemirror/view';
import { format, type SqlLanguage } from 'sql-formatter';

const LANGUAGES: Record<string, SqlLanguage> = { mysql: 'mysql', postgres: 'postgresql', sqlite: 'sqlite' };

/** Lays out SQL: one clause per line, keywords in capitals, indented conditions. Same meaning. */
export function formatSql(sql: string, driver: string, version = ''): string {
  const language = driver === 'mysql' && /mariadb/i.test(version) ? 'mariadb' : (LANGUAGES[driver] ?? 'sql');
  return format(sql, { language, keywordCase: 'upper', functionCase: 'upper', dataTypeCase: 'upper', indentStyle: 'tabularLeft', tabWidth: 2, linesBetweenQueries: 1, expressionWidth: 60 });
}

/** Formats the selection, or everything when nothing is selected, as one step Ctrl+Z undoes. */
export function formatEditor(view: EditorView, driver: string, version = ''): string | null {
  const { from, to } = view.state.selection.main;
  const [a, b] = from === to ? [0, view.state.doc.length] : [from, to];
  const text = view.state.sliceDoc(a, b);
  if (!text.trim()) return null;
  try {
    const out = formatSql(text, driver, version);
    if (out !== text) view.dispatch({ changes: { from: a, to: b, insert: out }, selection: { anchor: a, head: a + out.length }, userEvent: 'format' });
    return null;
  } catch (e) {
    return (e as Error).message.split('\n')[0];
  }
}
