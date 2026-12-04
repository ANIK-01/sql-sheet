import { useEffect, useRef, useState } from 'react';
import type { FilterOp } from '../../api';
import { set, useApp } from '../../state/store';
import { numericColumns } from './columns';
import { OPS, opInfo, setColumnFilter } from './filters';

/** The small box under a column header: pick a condition, type a value, Apply. */
export function ColumnFilterBox() {
  const box = useApp((s) => s.colFilter);
  const tab = useApp((s) => s.tabs.find((t) => t.id === box?.tabId));
  const page = useApp((s) => (box ? s.pages[box.tabId]?.page : null));
  const ref = useRef<HTMLDivElement>(null);
  const first = useRef<HTMLInputElement>(null);

  const existing = tab?.view.columnFilters.find((f) => f.column === box?.column);
  const idx = page?.columns.indexOf(box?.column ?? '') ?? -1;
  const numeric = page && idx >= 0 ? numericColumns(page)[idx] : false;
  const [op, setOp] = useState<FilterOp>(existing?.op ?? (numeric ? 'equals' : 'contains'));
  const [value, setValue] = useState(existing?.value ?? '');
  const [value2, setValue2] = useState(existing?.value2 ?? '');
  const [error, setError] = useState('');

  useEffect(() => {
    first.current?.focus();
    const away = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) set({ colFilter: null });
    };
    const key = (e: KeyboardEvent) => e.key === 'Escape' && set({ colFilter: null });
    window.addEventListener('mousedown', away);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('mousedown', away);
      window.removeEventListener('keydown', key);
    };
  }, []);

  if (!box || !tab) return null;
  const info = opInfo(op);
  const close = () => set({ colFilter: null });
  const apply = () => {
    if (info.values >= 1 && value === '' && op !== 'equals' && op !== 'notEquals') return setError('Type a value first.');
    if (info.values === 2 && value2 === '') return setError('Type both values.');
    setColumnFilter(tab.id, box.column, { column: box.column, op, value: info.values ? value : '', value2: info.values === 2 ? value2 : '' });
    close();
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') apply();
  };

  return (
    <div className="colfilter" ref={ref} style={{ left: box.x, top: box.y }} role="dialog" aria-label={`Filter ${box.column}`} data-testid="colfilter">
      <div className="cf-title">Filter <b>{box.column}</b></div>
      <select value={op} onChange={(e) => { setOp(e.target.value as FilterOp); setError(''); }} data-testid="cf-op">
        {OPS.map((o) => <option key={o.op} value={o.op}>{o.label}</option>)}
      </select>
      {info.values >= 1 && (
        <input ref={first} value={value} placeholder={info.values === 2 ? 'From' : 'Value'} onChange={(e) => { setValue(e.target.value); setError(''); }} onKeyDown={onKey} data-testid="cf-value" />
      )}
      {info.values === 2 && <input value={value2} placeholder="To" onChange={(e) => { setValue2(e.target.value); setError(''); }} onKeyDown={onKey} data-testid="cf-value2" />}
      {error && <div className="cf-error">{error}</div>}
      <div className="cf-actions">
        {existing ? <button onClick={() => { setColumnFilter(tab.id, box.column, null); close(); }}>Remove</button> : <button onClick={close}>Cancel</button>}
        <span className="spacer" />
        <button className="primary" onClick={apply} data-testid="cf-apply">Apply</button>
      </div>
    </div>
  );
}
