import { useEffect, useState } from 'react';
import { useApp, type Tab } from '../../state/store';
import { fmt } from '../../shared/format';
import { Icon } from '../../shared/Icon';
import { useDebounced } from '../../shared/useDebounced';
import { setView } from '../tabs/actions';

const SIZES = [50, 100, 250, 500, 1000];

/** Source badge, filter box, row range and paging for the current tab. */
export function GridBar({ tab }: { tab: Tab }) {
  const src = useApp((s) => s.sources[tab.sourceId]);
  const state = useApp((s) => s.pages[tab.id]);
  const [filter, setFilter] = useState(tab.view.filter);
  const debounced = useDebounced(filter, 250);

  useEffect(() => setFilter(tab.view.filter), [tab.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (debounced !== tab.view.filter) setView(tab.id, { filter: debounced });
  }, [debounced]); // eslint-disable-line react-hooks/exhaustive-deps

  const total = state?.page?.total ?? 0;
  const { offset, limit } = tab.view;
  const last = Math.max(0, Math.floor((total - 1) / limit) * limit);
  const go = (o: number) => setView(tab.id, { offset: Math.min(last, Math.max(0, o)) });
  const live = src?.info.kind === 'server';
  const range = state?.loading ? (tab.view.filter ? 'Searching…' : 'Loading…') : state?.page ? `${fmt(total ? offset + 1 : 0)}–${fmt(offset + state.page.rows.length)} of ${fmt(total)}` : '';

  return (
    <div className="gridbar">
      {src && (
        <span className={`badge ${live ? 'live' : 'file'}`} title={src.info.note || undefined}>
          {live ? 'Live · ' : ''}{src.info.version}{src.info.viaSsh ? ' · SSH' : ''}
        </span>
      )}
      <label className="filter">
        <Icon name="search" />
        <input id="row-filter" type="search" placeholder={tab.kind === 'db' ? 'Filter tables' : 'Filter rows'} value={filter} onChange={(e) => setFilter(e.target.value)} />
      </label>
      <span className="spacer" />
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
