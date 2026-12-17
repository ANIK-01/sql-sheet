import { useEffect, useState } from 'react';
import { useApp, type Tab } from '../../state/store';
import { fmt } from '../../shared/format';
import { Icon } from '../../shared/Icon';
import { useDebounced } from '../../shared/useDebounced';
import { refreshTab, setView } from '../tabs/actions';
import { copyViewSql } from './filters';
import { canAddRow } from '../edit/actions';
import { shownColumns } from './columns';
import { ModeSwitch } from '../structure/ModeSwitch';
import { set } from '../../state/store';

const SIZES = [50, 100, 250, 500, 1000];

/** Source badge, filter box, row range and paging for the current tab. */
export function GridBar({ tab }: { tab: Tab }) {
  const src = useApp((s) => s.sources[tab.sourceId]);
  const state = useApp((s) => s.pages[tab.id]);
  const [filter, setFilter] = useState(tab.view.filter);
  const debounced = useDebounced(filter, 250);
  const [colSearch, setColSearch] = useState(tab.view.columnSearch ?? '');
  const colDebounced = useDebounced(colSearch, 120);

  useEffect(() => setFilter(tab.view.filter), [tab.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setColSearch(tab.view.columnSearch ?? ''), [tab.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (colDebounced !== (tab.view.columnSearch ?? '')) setView(tab.id, { columnSearch: colDebounced });
  }, [colDebounced]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (debounced !== tab.view.filter) setView(tab.id, { filter: debounced });
  }, [debounced]); // eslint-disable-line react-hooks/exhaustive-deps

  const total = state?.page?.total ?? 0;
  const { offset, limit } = tab.view;
  const last = Math.max(0, Math.floor((total - 1) / limit) * limit);
  const go = (o: number) => setView(tab.id, { offset: Math.min(last, Math.max(0, o)) });
  const live = src?.info.kind === 'server';
  const columns = state?.page?.columns ?? [];
  const searchingColumns = !!(tab.view.columnSearch ?? '').trim();
  const shownCount = searchingColumns ? shownColumns(columns, tab.view.columnSearch).length : columns.length;
  const clearOnEsc = (e: React.KeyboardEvent<HTMLInputElement>, clear: () => void) => {
    if (e.key === 'Escape' && e.currentTarget.value) {
      e.preventDefault();
      e.stopPropagation();
      clear();
    }
  };
  const filtering = tab.view.filter || tab.view.columnFilters.length;
  const range = state?.loading ? (filtering ? 'Searching…' : 'Loading…') : state?.page ? `${fmt(total ? offset + 1 : 0)}–${fmt(offset + state.page.rows.length)} of ${fmt(total)}` : '';

  return (
    <div className="gridbar">
      <ModeSwitch tab={tab} />
      {src && (
        <span className={`badge ${live ? 'live' : 'file'}`} title={[live ? `Live · ${src.info.version}` : src.info.version, src.info.note].filter(Boolean).join('\n')}>
          {live ? <>Live<span className="gb-wide"> · {src.info.version}</span></> : src.info.version}{src.info.viaSsh ? ' · SSH' : ''}
        </span>
      )}
      <label className="filter">
        <Icon name="search" />
        <input id="row-filter" type="search" placeholder={tab.kind === 'db' ? 'Filter tables' : 'Filter rows'} value={filter} onChange={(e) => setFilter(e.target.value)} onKeyDown={(e) => clearOnEsc(e, () => setFilter(''))} />
      </label>
      {tab.kind !== 'db' && (
        <label className="filter colsearch" title="Show only the columns whose name contains this text">
          <Icon name="columns" />
          <input id="column-search" type="search" placeholder="Find columns" value={colSearch} onChange={(e) => setColSearch(e.target.value)} onKeyDown={(e) => clearOnEsc(e, () => setColSearch(''))} data-testid="column-search" />
          {searchingColumns && columns.length > 0 && (
            <span className={`colcount${shownCount ? '' : ' warn-text'}`} title={`${shownCount} of ${columns.length} columns shown`} data-testid="column-count">
              {shownCount}/{columns.length}
            </span>
          )}
        </label>
      )}
      <span className="spacer" />
      {(tab.kind === 'table' || tab.kind === 'db') && (
        <button className="icon" onClick={() => refreshTab(tab.id)} title="Refresh (F5): reload from the database, keeping filters and sort" data-testid="refresh-tab" disabled={state?.loading}>
          <Icon name="refresh" />
        </button>
      )}
      {canAddRow(tab) && (
        <button onClick={() => set({ addRow: tab.id })} title="Add a row to this table" data-testid="add-row">
          <Icon name="plus" /><span className="gb-wide">Add row</span>
        </button>
      )}
      {(tab.kind === 'table' || (tab.kind === 'query' && tab.resultId)) && (
        <button onClick={() => copyViewSql(tab.id)} title="Copy the SELECT for what you see: filters and sort included" data-testid="copy-sql">
          <Icon name="copy" /><span className="gb-wide">Copy SQL</span>
        </button>
      )}
      <span className="range muted small" data-testid="range">{range}</span>
      <select value={limit} title="Rows per page" onChange={(e) => setView(tab.id, { limit: Number(e.target.value) })}>
        {SIZES.map((n) => <option key={n} value={n}>{n}</option>)}
      </select>
      <button className="icon" title="First page" onClick={() => go(0)} disabled={offset === 0}><Icon name="first" /></button>
      <button className="icon" title="Previous page" onClick={() => go(offset - limit)} disabled={offset === 0}><Icon name="prev" /></button>
      <button className="icon" title="Next page" onClick={() => go(offset + limit)} disabled={offset >= last}><Icon name="next" /></button>
      <button className="icon" title="Last page" onClick={() => go(last)} disabled={offset >= last}><Icon name="last" /></button>
    </div>
  );
}
