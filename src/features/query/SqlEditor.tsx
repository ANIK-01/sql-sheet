import { autocompletion, type CompletionContext, type CompletionSource } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { keywordCompletionSource, MySQL, PostgreSQL, SQLite, sql, type SQLDialect } from '@codemirror/lang-sql';
import { bracketMatching, HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search';
import { Compartment, EditorState, type Extension } from '@codemirror/state';
import { drawSelection, EditorView, highlightActiveLine, keymap, lineNumbers, placeholder } from '@codemirror/view';
import { tags as t } from '@lezer/highlight';
import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';

/** Colours by role; the shades live in CSS (--sx-*), so light and dark themes each get their own. */
const colours = HighlightStyle.define([
  { tag: [t.keyword, t.operatorKeyword, t.modifier, t.controlKeyword, t.definitionKeyword], class: 'sx-kw' },
  { tag: [t.bool, t.null], class: 'sx-kw' },
  { tag: [t.standard(t.name), t.function(t.variableName)], class: 'sx-fn' },
  { tag: t.typeName, class: 'sx-ty' },
  { tag: t.string, class: 'sx-st' },
  { tag: t.number, class: 'sx-nu' },
  { tag: [t.lineComment, t.blockComment, t.comment], class: 'sx-cm' },
  // Quoted names (`id`, "id") are tagged special(string) by lang-sql: colour them as names.
  { tag: [t.name, t.special(t.name), t.special(t.string), t.propertyName, t.variableName], class: 'sx-id' },
  { tag: [t.operator, t.punctuation, t.separator, t.bracket], class: 'sx-op' },
]);

export const DIALECTS: Record<string, SQLDialect> = { mysql: MySQL, postgres: PostgreSQL, sqlite: SQLite };

export interface SqlEditorHandle {
  /** The selected text, or "" when nothing is selected. */
  selection(): string;
  view(): EditorView | null;
}

interface Props {
  value: string;
  driver: string;
  onChange: (sql: string) => void;
  onRun: () => void;
  /** More extensions (lint, format keys…), set once. */
  extra?: Extension[];
  /** Completes table and column names, beside the SQL keywords. Set once. */
  complete?: CompletionSource;
}

/** The SQL editor: colours per database, line numbers, bracket matching, undo; Ctrl+Enter runs. */
export const SqlEditor = forwardRef<SqlEditorHandle, Props>(function SqlEditor({ value, driver, onChange, onRun, extra = [], complete }, handle) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const lang = useRef(new Compartment());
  const latest = useRef({ onChange, onRun, driver });
  latest.current = { onChange, onRun, driver };
  // keywords for this database, but not right after `alias.` (only columns go there)
  const keywords = (ctx: CompletionContext) => {
    if (ctx.matchBefore(/[\w$`"\]]\.[\w$]*/)) return null;
    return keywordCompletionSource(DIALECTS[latest.current.driver] ?? MySQL, true)(ctx);
  };

  useImperativeHandle(handle, () => ({
    selection: () => {
      const v = view.current;
      if (!v) return '';
      return v.state.selection.ranges.map((r) => v.state.sliceDoc(r.from, r.to)).join('\n');
    },
    view: () => view.current,
  }));

  useEffect(() => {
    const v = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: value,
        extensions: [
          lineNumbers(),
          history(),
          drawSelection(),
          highlightActiveLine(),
          bracketMatching(),
          highlightSelectionMatches(),
          EditorView.lineWrapping,
          lang.current.of(sql({ dialect: DIALECTS[driver] ?? MySQL, upperCaseKeywords: true })),
          syntaxHighlighting(colours),
          autocompletion({ activateOnTyping: true, maxRenderedOptions: 60, override: complete ? [complete, keywords] : [keywords] }),
          placeholder('SELECT * FROM table_name LIMIT 100;'),
          keymap.of([{ key: 'Mod-Enter', run: () => (latest.current.onRun(), true), preventDefault: true }, indentWithTab, ...defaultKeymap, ...historyKeymap, ...searchKeymap]),
          EditorView.updateListener.of((u) => u.docChanged && latest.current.onChange(u.state.doc.toString())),
          EditorView.contentAttributes.of({ spellcheck: 'false', 'data-testid': 'sql-editor', 'aria-label': 'SQL' }),
          ...extra,
        ],
      }),
    });
    view.current = v;
    v.focus();
    return () => v.destroy();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // another database type: other keywords and functions
  useEffect(() => {
    view.current?.dispatch({ effects: lang.current.reconfigure(sql({ dialect: DIALECTS[driver] ?? MySQL, upperCaseKeywords: true })) });
  }, [driver]);

  // text set from outside (a new query, "Open in query tab")
  useEffect(() => {
    const v = view.current;
    if (v && v.state.doc.toString() !== value) v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: value } });
  }, [value]);

  return <div ref={host} className="sql-editor" />;
});
