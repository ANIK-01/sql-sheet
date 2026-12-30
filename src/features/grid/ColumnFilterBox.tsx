import { useEffect, useRef, useState } from 'react';
import type { FilterOp } from '../../api';
import { set, useApp } from '../../state/store';
import { numericColumns } from './columns';
import { listValues, OPS, opInfo, setColumnFilter } from './filters';

/** Splits typed or pasted text into values: commas, tabs and new lines separate them. */
const split = (text: string) => text.split(/[,\t\r\n]+/).map((v) => v.trim()).filter(Boolean);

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
  const [value, setValue] = useState(existing && !opInfo(existing.op).list ? existing.value : '');
  const [value2, setValue2] = useState(existing?.value2 ?? '');
  // IN and NOT IN: the values as chips, and what is being typed
  const [items, setItems] = useState<string[]>(existing && opInfo(existing.op).list ? listValues(existing.value) : []);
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
  useEffect(() => first.current?.focus(), [op]);

  if (!box || !tab) return null;
  const info = opInfo(op);
  const close = () => set({ colFilter: null });
  const add = (text: string) => {
    const more = split(text);
    if (more.length) setItems((xs) => [...new Set([...xs, ...more])]);
    setValue('');
    setError('');
  };
  const apply = () => {
    if (info.list) {
      const all = [...new Set([...items, ...split(value)])];
      if (!all.length) return setError('Add at least one value.');
      setColumnFilter(tab.id, box.column, { column: box.column, op, value: all.join('\n'), value2: '' });
      return close();
    }
    if (info.values >= 1 && value === '' && op !== 'equals' && op !== 'notEquals') return setError('Type a value first.');
    if (info.values === 2 && value2 === '') return setError('Type both values.');
    setColumnFilter(tab.id, box.column, { column: box.column, op, value: info.values ? value : '', value2: info.values === 2 ? value2 : '' });
    close();
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') apply();
  };
  const changeOp = (next: FilterOp) => {
    const to = opInfo(next);
    // moving between one value and a list keeps what was typed
    if (to.list && !info.list && value.trim()) {
      setItems((xs) => [...new Set([...xs, ...split(value)])]);
      setValue('');
    } else if (!to.list && info.list && items.length) {
      setValue(items[0]);
    }
    setOp(next);
    setError('');
  };

  return (
    <div className="colfilter" ref={ref} style={{ left: box.x, top: box.y }} role="dialog" aria-label={`Filter ${box.column}`} data-testid="colfilter">
      <div className="cf-title">Filter <b>{box.column}</b></div>
      <select value={op} onChange={(e) => changeOp(e.target.value as FilterOp)} data-testid="cf-op">
        {OPS.map((o) => <option key={o.op} value={o.op}>{o.label}</option>)}
      </select>
      {info.list ? (
        <>
          <div className="cf-list" onClick={() => first.current?.focus()} data-testid="cf-list">
            {items.map((v, i) => (
              <span key={v} className="cf-chip">
                {v}
                <button title={`Remove ${v}`} onClick={(e) => { e.stopPropagation(); setItems((xs) => xs.filter((_, j) => j !== i)); }}>×</button>
              </span>
            ))}
            <input
              ref={first}
              value={value}
              placeholder={items.length ? 'Add more' : 'Type a value, then Enter'}
              onChange={(e) => {
                // a comma ends a value
                if (e.target.value.includes(',')) add(e.target.value);
                else { setValue(e.target.value); setError(''); }
              }}
              onPaste={(e) => {
                e.preventDefault();
                add(e.clipboardData.getData('text'));
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  if (value.trim()) add(value);
                  else apply();
                } else if (e.key === 'Backspace' && !value && items.length) {
                  setItems((xs) => xs.slice(0, -1));
                }
              }}
              data-testid="cf-value"
            />
          </div>
          <div className="cf-hint">
            {items.length ? `${items.length} value${items.length === 1 ? '' : 's'} · ` : ''}Paste a list: one per line, or 1, 5, 9
          </div>
        </>
      ) : (
        <>
          {info.values >= 1 && (
            <input ref={first} value={value} placeholder={info.values === 2 ? 'From' : 'Value'} onChange={(e) => { setValue(e.target.value); setError(''); }} onKeyDown={onKey} data-testid="cf-value" />
          )}
          {info.values === 2 && <input value={value2} placeholder="To" onChange={(e) => { setValue2(e.target.value); setError(''); }} onKeyDown={onKey} data-testid="cf-value2" />}
        </>
      )}
      {error && <div className="cf-error">{error}</div>}
      <div className="cf-actions">
        {existing ? <button onClick={() => { setColumnFilter(tab.id, box.column, null); close(); }}>Remove</button> : <button onClick={close}>Cancel</button>}
        <span className="spacer" />
        <button className="primary" onClick={apply} data-testid="cf-apply">Apply</button>
      </div>
    </div>
  );
}
