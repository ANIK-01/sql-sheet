import { useVirtualizer } from '@tanstack/react-virtual';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Page } from '../../api';
import { patchTab, set, toast, type PageState, type Tab } from '../../state/store';
import { cellText } from '../../shared/format';
import { openTable, setView } from '../tabs/actions';
import { autoWidths, numericColumns, shownColumns } from './columns';
import { Icon } from '../../shared/Icon';
import { openFilterBox } from './filters';
import { canAddRow } from '../edit/actions';
import { canTick, clearPicked, setPicked, togglePicked } from './selection';
import { useApp, type MenuItem } from '../../state/store';
import { openMenu } from '../../shared/Menu';
import { cellKey, original, setCell, undoCell } from './edits';

const BINARY = /blob|binary|bytea/i;

/** A WHERE condition that matches this cell, for pasting into a query. */
function whereOf(driver: string, column: string, v: Page['rows'][number][number]) {
  const q = driver === 'mysql' ? `\`${column.replace(/`/g, '``')}\`` : `"${column.replace(/"/g, '""')}"`;
  if (v === null || v === undefined) return `${q} IS NULL`;
  if (typeof v === 'number' || typeof v === 'boolean') return `${q} = ${v}`;
  return `${q} = '${cellText(v).replace(/'/g, "''")}'`;
}

const ROW = 26;
const ROW_COMPACT = 21;

function showCell(tab: Tab, page: Page, r: number, c: number) {
  const v = page.rows[r][c];
  let text = v === null ? 'NULL' : cellText(v);
  if (typeof v === 'string' && /^[[{]/.test(v.trim())) {
    try { text = JSON.stringify(JSON.parse(v), null, 2); } catch { /* not JSON */ }
  }
  const type = page.types[c] ? ` · ${page.types[c]}` : '';
  // table cells can be changed in the popup (not views, results or binary values)
  const binary = /blob|binary|bytea/i.test(page.types[c] ?? '');
  const edit = canAddRow(tab) && !binary
    ? { tabId: tab.id, columns: page.columns, row: page.rows[r], column: page.columns[c], value: v === null ? null : cellText(v) }
    : undefined;
  set({ cell: { title: page.columns[c], text, meta: `Row ${tab.view.offset + r + 1}${type} · ${text.length.toLocaleString()} characters`, edit } });
}

/** The sheet: sticky header and row numbers, only visible rows are drawn. */
/** The name with the part that matches the column search marked. */
function marked(name: string, q: string) {
  const at = q ? name.toLowerCase().indexOf(q.toLowerCase()) : -1;
  if (at < 0) return name;
  return (
    <>
      {name.slice(0, at)}
      <mark>{name.slice(at, at + q.length)}</mark>
      {name.slice(at + q.length)}
    </>
  );
}

/** What kind of value a column holds, for how it is drawn. */
function valueKind(type: string): 'bool' | 'when' | '' {
  const t = type.toLowerCase();
  if (/^(bool|boolean|tinyint\(1\)|bit\(1\))(?![\w(])/.test(t)) return 'bool';
  if (/^(date|datetime|timestamp|time|year)\b|timestamp|^interval/.test(t)) return 'when';
  return '';
}

/** true or false for 1/0 and true/false; null for anything else (left as it is). */
function yesNo(text: string): boolean | null {
  const t = text.toLowerCase();
  return t === '1' || t === 'true' || t === 't' ? true : t === '0' || t === 'false' || t === 'f' ? false : null;
}

export function DataGrid({ tab, state }: { tab: Tab; state: PageState | undefined }) {
  const wrap = useRef<HTMLDivElement>(null);
  const page = state?.page ?? null;
  const [sel, setSel] = useState<{ r: number; c: number } | null>(null);
  const [editing, setEditing] = useState<{ r: number; c: number } | null>(null);
  // Esc (or a commit by key) is final: the blur that follows must not keep the text again
  const settled = useRef(false);
  useEffect(() => { settled.current = false; }, [editing]);
  const edits = useApp((s) => s.gridEdits[tab.id]?.cells);
  const driver = useApp((s) => s.sources[tab.sourceId]?.info.driver ?? '');
  // cells of tables can be changed in place (not views, results or binary values)
  const canEditTable = tab.kind === 'table' && canAddRow(tab);
  const canEdit = (c: number) => canEditTable && !!page && !BINARY.test(page.types[c] ?? '');
  // highlighted row (click a cell or a row number) and column (click a header), kept while scrolling
  const [hiRow, setHiRow] = useState<number | null>(null);
  const [hiCol, setHiCol] = useState<string | null>(null);
  const numeric = useMemo(() => state?.numeric ?? (page ? numericColumns(page) : []), [page, state?.numeric]);
  // yes/no columns show ✓ and ✗; dates and times are drawn a little softer
  const rowH = useApp((st) => (st.settings.compact ? ROW_COMPACT : ROW));
  const kinds = useMemo(() => (page ? page.types.map(valueKind) : []), [page]);
  const auto = useMemo(() => (page ? autoWidths(page) : []), [page]);
  const widths = page ? page.columns.map((c, i) => tab.widths?.[c] ?? auto[i]) : [];
  // the column search shows only the columns whose name matches; indexes stay those of the page
  const colSearch = (tab.view.columnSearch ?? '').trim();
  const vis = useMemo(() => (page ? shownColumns(page.columns, colSearch) : []), [page, colSearch]);
  const shown = useMemo(() => new Set(vis), [vis]);
  // rows of tables, views and results can be ticked for export; table rows also for deleting
  const canPick = canTick(tab);
  const canDelete = canAddRow(tab);
  const picked = useApp((s) => s.selection[tab.id]);
  const pickedSet = useMemo(() => new Set(picked ?? []), [picked]);
  const lastPick = useRef<number | null>(null);
  useEffect(() => {
    // a new page (paging, sorting, filtering, reloading) starts with nothing ticked
    if (pickedSet.size) clearPicked(tab.id);
    lastPick.current = null;
  }, [page]); // eslint-disable-line react-hooks/exhaustive-deps
  const rnWidth = Math.max(44, String(tab.view.offset + (page?.rows.length ?? 0)).length * 8 + 18) + (canPick ? 22 : 0);

  const v = useVirtualizer({ count: page?.rows.length ?? 0, getScrollElement: () => wrap.current, estimateSize: () => rowH, overscan: 24 });
  useEffect(() => v.measure(), [rowH]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setSel(null);
    setEditing(null);
    setHiRow(null);
    setHiCol((c) => (c && page?.columns.includes(c) ? c : null)); // new page: keep the column
  }, [page]);
  useEffect(() => {
    wrap.current?.scrollTo({ top: 0 });
  }, [tab.view.offset, tab.view.filter, tab.view.columnFilters, tab.view.sort, tab.view.desc]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!page || document.querySelector('.overlay')) return;
      if (document.activeElement && ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) return;
      if (e.key === 'Escape' && (hiRow !== null || hiCol !== null || sel)) {
        setHiRow(null);
        setHiCol(null);
        setSel(null);
        return;
      }
      if (!sel) return;
      if ((e.key === 'Enter' || e.key === 'F2') && canEdit(sel.c)) {
        e.preventDefault();
        setEditing(sel); // edit in place; the popup is on the right-click menu
        return;
      }
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'c') return;
      if (window.getSelection()?.toString()) return;
      navigator.clipboard.writeText(cellText(page.rows[sel.r]?.[sel.c] ?? null)).then(() => toast('Cell copied'));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [sel, page, hiRow, hiCol, tab]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Keeps what was typed in the cell being edited; `move` goes on to the next editable cell. */
  const commit = (value: string | null, move?: 1 | -1) => {
    if (!editing || !page) return;
    setCell(tab.id, page, editing.r, editing.c, value);
    if (!move) return setEditing(null);
    let c = editing.c + move;
    while (c >= 0 && c < page.columns.length && !(canEdit(c) && shown.has(c))) c += move;
    if (c >= 0 && c < page.columns.length) {
      setSel({ r: editing.r, c });
      setEditing({ r: editing.r, c });
    } else setEditing(null);
  };

  const cellMenu = (e: React.MouseEvent, r: number, c: number) => {
    if (!page || tab.kind === 'db') return;
    e.preventDefault();
    setSel({ r, c });
    const v = page.rows[r][c];
    const changed = !!edits && cellKey(r, c) in edits;
    const items: MenuItem[] = [];
    if (canEdit(c)) items.push({ label: 'Edit here', icon: 'pencil', onClick: () => setEditing({ r, c }) });
    items.push(
      { label: 'Open in popup', icon: 'maximize', onClick: () => showCell(tab, page, r, c) },
      { label: 'Copy value', icon: 'copy', divider: true, onClick: () => navigator.clipboard.writeText(cellText(changed ? edits![cellKey(r, c)] : v)).then(() => toast('Cell copied')) },
      { label: 'Copy as WHERE', icon: 'code', onClick: () => navigator.clipboard.writeText(whereOf(driver, page.columns[c], v)).then(() => toast('Condition copied')) },
    );
    if (canEdit(c)) items.push({ label: 'Set NULL', icon: 'circleOff', divider: true, onClick: () => setCell(tab.id, page, r, c, null) });
    if (changed) items.push({ label: 'Undo change', icon: 'undo', onClick: () => undoCell(tab.id, r, c) });
    openMenu(e, items);
  };

  const sortBy = (col: string) => {
    if (tab.view.sort !== col) setView(tab.id, { sort: col, desc: false });
    else if (!tab.view.desc) setView(tab.id, { desc: true });
    else setView(tab.id, { sort: null, desc: false });
  };

  const startResize = (e: React.MouseEvent, col: string, start: number) => {
    e.preventDefault();
    e.stopPropagation();
    const x0 = e.clientX;
    const move = (m: MouseEvent) => patchTab(tab.id, { widths: { ...(tab.widths ?? {}), [col]: Math.max(48, start + m.clientX - x0) } });
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  if (state?.error) return <div className="grid-wrap"><div className="grid-error">{state.error}</div></div>;
  if (!page) {
    const text = tab.message || (tab.kind === 'query' ? 'Write a query and press Run (Ctrl+Enter).' : state?.loading ? 'Loading…' : '');
    return <div className="grid-wrap"><div className="grid-empty">{text}</div></div>;
  }
  if (!vis.length) {
    return <div className="grid-wrap"><div className="grid-empty" data-testid="no-columns">No columns match “{colSearch}”. Press Esc in the column box to show them all.</div></div>;
  }

  const items = v.getVirtualItems();
  const top = items[0]?.start ?? 0;
  const bottom = v.getTotalSize() - (items[items.length - 1]?.end ?? 0);
  const totalWidth = rnWidth + vis.reduce((a, i) => a + widths[i], 0);
  const isOverview = tab.kind === 'db';

  return (
    <div className="grid-wrap" ref={wrap}>
      <table className="grid" style={{ width: totalWidth }} data-testid="grid">
        <colgroup>
          <col style={{ width: rnWidth }} />
          {vis.map((i) => <col key={i} style={{ width: widths[i] }} />)}
        </colgroup>
        <thead>
          <tr>
            <th className="rn" title="Click a column header or a row number to highlight it. Double-click a cell to edit it; right-click for its full value. Esc clears.">
              {canPick && (
                <input
                  type="checkbox"
                  className="pick"
                  aria-label="Tick every row on this page"
                  title="Tick every row on this page"
                  checked={pickedSet.size > 0 && pickedSet.size === page.rows.length}
                  ref={(el) => {
                    if (el) el.indeterminate = pickedSet.size > 0 && pickedSet.size < page.rows.length;
                  }}
                  onChange={() => setPicked(tab.id, pickedSet.size === page.rows.length ? [] : page.rows.map((_, i) => i))}
                  data-testid="pick-all"
                />
              )}
              #
            </th>
            {vis.map((i) => {
              const c = page.columns[i];
              const sorted = tab.view.sort === c;
              const filtered = tab.view.columnFilters.some((f) => f.column === c);
              return (
                <th key={i} title={`Highlight column ${c}`} onClick={() => setHiCol((x) => (x === c ? null : c))} data-col={c} className={hiCol === c ? 'xc' : undefined}>
                  <span className="hd">{marked(c, colSearch)}</span>
                  {page.types[i] && <span className="ty">{page.types[i]}</span>}
                  <button
                    className={`sortbtn${sorted ? ' on' : ''}`}
                    title={!sorted ? `Sort by ${c} (A→Z)` : tab.view.desc ? 'Clear sort' : 'Sort Z→A'}
                    onClick={(e) => {
                      e.stopPropagation();
                      sortBy(c);
                    }}
                  >
                    {sorted ? (tab.view.desc ? '▼' : '▲') : '⇅'}
                  </button>
                  {!isOverview && (
                    <button
                      className={`filtbtn${filtered ? ' on' : ''}`}
                      title={filtered ? `Change the filter on ${c}` : `Filter ${c}`}
                      aria-label={`Filter ${c}`}
                      data-testid={`filter-${c}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        openFilterBox(tab.id, c, e.currentTarget.closest('th') as HTMLElement);
                      }}
                    >
                      <Icon name="filter" size={13} />
                    </button>
                  )}
                  <span className="grip" onMouseDown={(e) => startResize(e, c, widths[i])} onClick={(e) => e.stopPropagation()} />
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {top > 0 && <tr style={{ height: top }} />}
          {items.map((it) => {
            const r = it.index;
            const row = page.rows[r];
            const inRow = hiRow === r;
            return (
              <tr key={r} style={{ height: rowH }} className={pickedSet.has(r) ? 'picked' : undefined}>
                <td className={inRow ? 'rn xr' : 'rn'} title="Highlight this row" onClick={() => setHiRow((x) => (x === r ? null : r))}>
                  {canPick && (
                    <input
                      type="checkbox"
                      className="pick"
                      aria-label={`Tick row ${tab.view.offset + r + 1}`}
                      title={canDelete ? 'Tick to export or delete (Shift+click ticks a range)' : 'Tick to export (Shift+click ticks a range)'}
                      checked={pickedSet.has(r)}
                      onClick={(e) => {
                        e.stopPropagation();
                        togglePicked(tab.id, r, e.shiftKey, lastPick.current);
                        lastPick.current = r;
                      }}
                      onChange={() => {}}
                      data-testid={`pick-${r}`}
                    />
                  )}
                  {(tab.view.offset + r + 1).toLocaleString()}
                </td>
                {vis.map((c) => {
                  const orig = row[c];
                  const key = cellKey(r, c);
                  const changed = !!edits && key in edits;
                  const val = changed ? edits![key] : orig;
                  const isNull = val === null;
                  const text = isNull ? 'NULL' : cellText(val);
                  const shown = text.length > 300 ? `${text.slice(0, 300)}…` : text;
                  const cls = [
                    isNull ? 'nul' : kinds[c] === 'bool' && yesNo(text) !== null ? 'bool' : numeric[c] ? 'num' : kinds[c] === 'when' ? 'when' : '',
                    sel?.r === r && sel?.c === c ? 'sel' : '',
                    isOverview && c === 0 ? 'link' : '',
                    inRow ? 'xr' : '',
                    hiCol === page.columns[c] ? 'xc' : '',
                    changed ? 'chg' : '',
                  ].filter(Boolean).join(' ');
                  if (editing?.r === r && editing?.c === c) {
                    return (
                      <td key={c} className="editing">
                        <input
                          autoFocus
                          defaultValue={val === null ? '' : cellText(val)}
                          placeholder={val === null ? 'NULL' : ''}
                          spellCheck={false}
                          onFocus={(e) => e.currentTarget.select()}
                          onKeyDown={(e) => {
                            const input = e.currentTarget;
                            const typed = () => (val === null && input.value === '' ? null : input.value);
                            if (e.key === 'Enter') { e.preventDefault(); settled.current = true; commit(typed()); }
                            else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); settled.current = true; setEditing(null); }
                            else if (e.key === 'Tab') { e.preventDefault(); settled.current = true; commit(typed(), e.shiftKey ? -1 : 1); }
                          }}
                          onBlur={(e) => !settled.current && commit(val === null && e.currentTarget.value === '' ? null : e.currentTarget.value)}
                          data-testid="cell-input"
                        />
                      </td>
                    );
                  }
                  return (
                    <td
                      key={c}
                      className={cls || undefined}
                      title={changed ? `Was: ${original(page, r, c) ?? 'NULL'}` : undefined}
                      onClick={() => {
                        setSel({ r, c });
                        if (isOverview && c === 0 && state?.refs?.[r]) openTable(tab.sourceId, state.refs[r], String(val));
                      }}
                      onDoubleClick={() => canEdit(c) && setEditing({ r, c })}
                      onContextMenu={(e) => cellMenu(e, r, c)}
                      data-testid={`cell-${r}-${c}`}
                    >
                      {isOverview && c === 2 && typeof val === 'number'
                        ? val.toLocaleString()
                        : !isNull && kinds[c] === 'bool' && yesNo(text) !== null
                          ? <span className={yesNo(text) ? 'yes' : 'no'} title={text}>{yesNo(text) ? '✓' : '✗'}</span>
                          : shown.replace(/\r?\n/g, ' ↵ ')}
                      {changed && (
                        <button className="cell-undo" title={`Undo: was ${original(page, r, c) ?? 'NULL'}`} onClick={(e) => { e.stopPropagation(); undoCell(tab.id, r, c); }}>
                          <Icon name="undo" />
                        </button>
                      )}
                    </td>
                  );
                })}
              </tr>
            );
          })}
          {bottom > 0 && <tr style={{ height: bottom }} />}
        </tbody>
      </table>
      {page.rows.length === 0 && (
        <div className="grid-empty">
          {tab.view.filter || tab.view.columnFilters.length ? (isOverview ? 'No tables match the filter.' : 'No rows match the filters.') : isOverview ? 'This database has no tables.' : 'No rows.'}
        </div>
      )}
    </div>
  );
}
