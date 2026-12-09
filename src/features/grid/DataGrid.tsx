import { useVirtualizer } from '@tanstack/react-virtual';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Page } from '../../api';
import { patchTab, set, toast, type PageState, type Tab } from '../../state/store';
import { cellText } from '../../shared/format';
import { openTable, setView } from '../tabs/actions';
import { autoWidths, numericColumns } from './columns';
import { Icon } from '../../shared/Icon';
import { openFilterBox } from './filters';
import { canAddRow } from '../edit/actions';
import { canTick, clearPicked, setPicked, togglePicked } from './selection';
import { useApp } from '../../state/store';

const ROW = 26;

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
export function DataGrid({ tab, state }: { tab: Tab; state: PageState | undefined }) {
  const wrap = useRef<HTMLDivElement>(null);
  const page = state?.page ?? null;
  const [sel, setSel] = useState<{ r: number; c: number } | null>(null);
  // highlighted row (click a cell or a row number) and column (click a header), kept while scrolling
  const [hiRow, setHiRow] = useState<number | null>(null);
  const [hiCol, setHiCol] = useState<string | null>(null);
  const numeric = useMemo(() => state?.numeric ?? (page ? numericColumns(page) : []), [page, state?.numeric]);
  const auto = useMemo(() => (page ? autoWidths(page) : []), [page]);
  const widths = page ? page.columns.map((c, i) => tab.widths?.[c] ?? auto[i]) : [];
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

  const v = useVirtualizer({ count: page?.rows.length ?? 0, getScrollElement: () => wrap.current, estimateSize: () => ROW, overscan: 24 });

  useEffect(() => {
    setSel(null);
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
      if (e.key === 'Enter' && tab.kind !== 'db') {
        e.preventDefault();
        showCell(tab, page, sel.r, sel.c); // full value viewer
        return;
      }
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'c') return;
      if (window.getSelection()?.toString()) return;
      navigator.clipboard.writeText(cellText(page.rows[sel.r]?.[sel.c] ?? null)).then(() => toast('Cell copied'));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [sel, page, hiRow, hiCol, tab]);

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

  const items = v.getVirtualItems();
  const top = items[0]?.start ?? 0;
  const bottom = v.getTotalSize() - (items[items.length - 1]?.end ?? 0);
  const totalWidth = rnWidth + widths.reduce((a, b) => a + b, 0);
  const isOverview = tab.kind === 'db';

  return (
    <div className="grid-wrap" ref={wrap}>
      <table className="grid" style={{ width: totalWidth }} data-testid="grid">
        <colgroup>
          <col style={{ width: rnWidth }} />
          {widths.map((w, i) => <col key={i} style={{ width: w }} />)}
        </colgroup>
        <thead>
          <tr>
            <th className="rn" title="Click a column header or a row number to highlight it. Double-click a cell to see its full value. Esc clears.">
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
            {page.columns.map((c, i) => {
              const sorted = tab.view.sort === c;
              const filtered = tab.view.columnFilters.some((f) => f.column === c);
              return (
                <th key={i} title={`Highlight column ${c}`} onClick={() => setHiCol((x) => (x === c ? null : c))} data-col={c} className={hiCol === c ? 'xc' : undefined}>
                  <span className="hd">{c}</span>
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
              <tr key={r} style={{ height: ROW }} className={pickedSet.has(r) ? 'picked' : undefined}>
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
                {row.map((val, c) => {
                  const isNull = val === null;
                  const text = isNull ? 'NULL' : cellText(val);
                  const shown = text.length > 300 ? `${text.slice(0, 300)}…` : text;
                  const cls = [
                    isNull ? 'nul' : numeric[c] ? 'num' : '',
                    sel?.r === r && sel?.c === c ? 'sel' : '',
                    isOverview && c === 0 ? 'link' : '',
                    inRow ? 'xr' : '',
                    hiCol === page.columns[c] ? 'xc' : '',
                  ].filter(Boolean).join(' ');
                  return (
                    <td
                      key={c}
                      className={cls || undefined}
                      onClick={() => {
                        setSel({ r, c });
                        if (isOverview && c === 0 && state?.refs?.[r]) openTable(tab.sourceId, state.refs[r], String(val));
                      }}
                      onDoubleClick={() => !isOverview && showCell(tab, page, r, c)}
                    >
                      {isOverview && c === 2 && typeof val === 'number' ? val.toLocaleString() : shown.replace(/\r?\n/g, ' ↵ ')}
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
