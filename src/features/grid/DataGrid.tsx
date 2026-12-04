import { useVirtualizer } from '@tanstack/react-virtual';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Page } from '../../api';
import { patchTab, set, toast, type PageState, type Tab } from '../../state/store';
import { cellText } from '../../shared/format';
import { openTable, setView } from '../tabs/actions';
import { autoWidths, numericColumns } from './columns';

const ROW = 26;

function showCell(tab: Tab, page: Page, r: number, c: number) {
  const v = page.rows[r][c];
  let text = v === null ? 'NULL' : cellText(v);
  if (typeof v === 'string' && /^[[{]/.test(v.trim())) {
    try { text = JSON.stringify(JSON.parse(v), null, 2); } catch { /* not JSON */ }
  }
  const type = page.types[c] ? ` · ${page.types[c]}` : '';
  set({ cell: { title: page.columns[c], text, meta: `Row ${tab.view.offset + r + 1}${type} · ${text.length.toLocaleString()} characters` } });
}

/** The sheet: sticky header and row numbers, only visible rows are drawn. */
export function DataGrid({ tab, state }: { tab: Tab; state: PageState | undefined }) {
  const wrap = useRef<HTMLDivElement>(null);
  const page = state?.page ?? null;
  const [sel, setSel] = useState<{ r: number; c: number } | null>(null);
  // double-click crosshair: one row (on this page) and one column (by name, kept across pages)
  const [cross, setCross] = useState<{ r: number | null; col: string } | null>(null);
  const numeric = useMemo(() => state?.numeric ?? (page ? numericColumns(page) : []), [page, state?.numeric]);
  const auto = useMemo(() => (page ? autoWidths(page) : []), [page]);
  const widths = page ? page.columns.map((c, i) => tab.widths?.[c] ?? auto[i]) : [];
  const rnWidth = Math.max(44, String(tab.view.offset + (page?.rows.length ?? 0)).length * 8 + 18);

  const v = useVirtualizer({ count: page?.rows.length ?? 0, getScrollElement: () => wrap.current, estimateSize: () => ROW, overscan: 24 });

  useEffect(() => {
    setSel(null);
    setCross((x) => (x && page?.columns.includes(x.col) ? { r: null, col: x.col } : null)); // new page: keep the column
  }, [page]);
  useEffect(() => {
    wrap.current?.scrollTo({ top: 0 });
  }, [tab.view.offset, tab.view.filter, tab.view.sort, tab.view.desc]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!page || document.querySelector('.overlay')) return;
      if (document.activeElement && ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) return;
      if (e.key === 'Escape' && cross) {
        setCross(null);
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
  }, [sel, page, cross, tab]);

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
            <th className="rn" title="Double-click a cell to highlight its row and column (Esc clears). Enter shows the full value.">#</th>
            {page.columns.map((c, i) => (
              <th key={i} title={`Sort by ${c}`} onClick={() => sortBy(c)} data-col={c} className={cross?.col === c ? 'xc' : undefined}>
                {c}
                {tab.view.sort === c && <span className="ar">{tab.view.desc ? '▼' : '▲'}</span>}
                {page.types[i] && <span className="ty">{page.types[i]}</span>}
                <span className="grip" onMouseDown={(e) => startResize(e, c, widths[i])} onClick={(e) => e.stopPropagation()} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {top > 0 && <tr style={{ height: top }} />}
          {items.map((it) => {
            const r = it.index;
            const row = page.rows[r];
            const inRow = cross?.r === r;
            return (
              <tr key={r} style={{ height: ROW }}>
                <td className={inRow ? 'rn xr' : 'rn'}>{(tab.view.offset + r + 1).toLocaleString()}</td>
                {row.map((val, c) => {
                  const isNull = val === null;
                  const text = isNull ? 'NULL' : cellText(val);
                  const shown = text.length > 300 ? `${text.slice(0, 300)}…` : text;
                  const cls = [
                    isNull ? 'nul' : numeric[c] ? 'num' : '',
                    sel?.r === r && sel?.c === c ? 'sel' : '',
                    isOverview && c === 0 ? 'link' : '',
                    inRow ? 'xr' : '',
                    cross?.col === page.columns[c] ? 'xc' : '',
                  ].filter(Boolean).join(' ');
                  return (
                    <td
                      key={c}
                      className={cls || undefined}
                      onClick={() => {
                        setSel({ r, c });
                        if (isOverview && c === 0 && state?.refs?.[r]) openTable(tab.sourceId, state.refs[r], String(val));
                      }}
                      onDoubleClick={() => {
                        const col = page.columns[c];
                        setCross((x) => (x?.r === r && x.col === col ? null : { r, col }));
                        window.getSelection()?.removeAllRanges();
                      }}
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
          {tab.view.filter ? (isOverview ? 'No tables match the filter.' : 'No rows match the filter.') : isOverview ? 'This database has no tables.' : 'No rows.'}
        </div>
      )}
    </div>
  );
}
