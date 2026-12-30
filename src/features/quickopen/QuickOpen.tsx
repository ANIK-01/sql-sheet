import { useEffect, useMemo, useRef, useState } from 'react';
import type { TableRef } from '../../api';
import { get, set, useApp } from '../../state/store';
import { Icon } from '../../shared/Icon';
import { savedColor } from '../../shared/connColor';
import { loadTables } from '../explorer/actions';
import { openDbTab, openTable } from '../tabs/actions';

interface Item {
  kind: 'table' | 'view' | 'db';
  name: string;
  where: string;
  sourceId: string;
  db: string;
  table?: TableRef;
  color: string;
}

/** How well `name` matches `q`: start of name, then anywhere, then letters in order. 0 for no match. */
function score(name: string, q: string): number {
  const n = name.toLowerCase();
  if (!q) return 1;
  if (n === q) return 100;
  if (n.startsWith(q)) return 80 - n.length / 100;
  const at = n.indexOf(q);
  if (at >= 0) return (n[at - 1] === '_' || n[at - 1] === '.' ? 70 : 60) - n.length / 100;
  let i = 0;
  for (const ch of n) if (ch === q[i]) i++;
  return i === q.length ? 30 - n.length / 100 : 0;
}

const MAX_DBS = 40;

/** Ctrl+P: find a table or database in any open connection and open it. */
export function QuickOpen() {
  const open = useApp((s) => s.quickOpen);
  const sources = useApp((s) => s.sources);
  const order = useApp((s) => s.sourceOrder);
  const saved = useApp((s) => s.saved);
  const [q, setQ] = useState('');
  const [at, setAt] = useState(0);
  const list = useRef<HTMLDivElement>(null);

  // load the table lists that were never opened, so they can be found too
  useEffect(() => {
    if (!open) return;
    setQ('');
    setAt(0);
    let n = 0;
    for (const sid of get().sourceOrder) {
      const src = get().sources[sid];
      for (const db of src?.dbOrder ?? []) {
        const node = src.dbs?.[db];
        if (node && node.tables === null && !node.loading && n++ < MAX_DBS) loadTables(sid, db);
      }
    }
  }, [open]);

  const items = useMemo(() => {
    const all: Item[] = [];
    for (const sid of order) {
      const src = sources[sid];
      if (!src) continue;
      const color = savedColor(saved.find((c) => c.id === src.info.savedId));
      for (const db of src.dbOrder) {
        const node = src.dbs?.[db];
        if (!src.info.flat) all.push({ kind: 'db', name: db, where: src.info.label, sourceId: sid, db, color });
        for (const t of node?.tables ?? []) {
          all.push({ kind: t.kind === 'view' ? 'view' : 'table', name: t.label, where: src.info.flat ? src.info.label : `${db} · ${src.info.label}`, sourceId: sid, db, table: t.table, color });
        }
      }
    }
    return all;
  }, [sources, order, saved]);

  const query = q.trim().toLowerCase();
  const hits = useMemo(
    () =>
      items
        .map((it) => ({ it, s: score(it.name, query) + (it.kind === 'db' ? -5 : 0) }))
        .filter((x) => x.s > 0)
        .sort((a, b) => b.s - a.s || a.it.name.localeCompare(b.it.name))
        .slice(0, 50)
        .map((x) => x.it),
    [items, query],
  );
  const loading = useApp((s) => Object.values(s.sources).some((src) => Object.values(src.dbs ?? {}).some((d) => d.loading)));

  useEffect(() => setAt(0), [query]);
  useEffect(() => {
    list.current?.querySelector('.qo-row.on')?.scrollIntoView({ block: 'nearest' });
  }, [at]);

  if (!open) return null;
  const close = () => set({ quickOpen: false });
  const go = (it: Item | undefined) => {
    if (!it) return;
    close();
    if (it.kind === 'db') openDbTab(it.sourceId, it.db);
    else openTable(it.sourceId, it.table!, it.name);
  };
  const mark = (name: string) => {
    const i = query ? name.toLowerCase().indexOf(query) : -1;
    return i < 0 ? name : <>{name.slice(0, i)}<mark>{name.slice(i, i + query.length)}</mark>{name.slice(i + query.length)}</>;
  };

  return (
    <div className="overlay qo-overlay" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="qo" role="dialog" aria-label="Go to table" data-testid="quick-open">
        <div className="qo-in">
          <Icon name="search" />
          <input
            autoFocus
            value={q}
            placeholder={order.length ? 'Go to table or database…' : 'Connect to a server or open a file first'}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') { e.preventDefault(); setAt((a) => Math.min(hits.length - 1, a + 1)); }
              else if (e.key === 'ArrowUp') { e.preventDefault(); setAt((a) => Math.max(0, a - 1)); }
              else if (e.key === 'Enter') { e.preventDefault(); go(hits[at]); }
              else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
            }}
            data-testid="quick-open-input"
          />
        </div>
        <div className="qo-list" ref={list}>
          {hits.map((it, i) => (
            <div
              key={`${it.sourceId}|${it.db}|${it.kind}|${it.name}`}
              className={`qo-row${i === at ? ' on' : ''}`}
              onMouseMove={() => setAt(i)}
              onClick={() => go(it)}
              data-testid={`qo-${it.name}`}
            >
              <Icon name={it.kind === 'db' ? 'db' : it.kind === 'view' ? 'view' : 'table'} />
              <span className="qo-name">{mark(it.name)}</span>
              <span className="qo-where">
                {it.color && <span className="conn-mark" style={{ background: it.color }} />}
                {it.where}
              </span>
            </div>
          ))}
          {!hits.length && <div className="qo-none">{loading ? 'Loading table lists…' : order.length ? 'No table or database matches.' : 'Nothing open yet.'}</div>}
        </div>
        <div className="qo-foot">
          <span><kbd>↑</kbd><kbd>↓</kbd> choose</span>
          <span><kbd>Enter</kbd> open</span>
          <span><kbd>Esc</kbd> close</span>
          {loading && <span className="qo-loading">Loading more tables…</span>}
        </div>
      </div>
    </div>
  );
}
