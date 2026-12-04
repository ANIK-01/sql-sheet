import { useEffect, useMemo } from 'react';
import type { TableInfo } from '../../api';
import { set, useApp } from '../../state/store';
import { fileName, fmt } from '../../shared/format';
import { Icon } from '../../shared/Icon';
import { openTable } from '../tabs/actions';
import { openPaths } from '../files/actions';
import { closeSource, connectSaved, deleteSaved, loadAllTables, openDatabase, toggleDb, toggleSource } from './actions';
import { TreeNode } from './TreeNode';

const fileIcon = (kind: string) => (kind === 'sqlite' ? 'file' : kind === 'sql' ? 'sql' : kind === 'xlsx' ? 'xlsx' : 'csv');
const rowsLabel = (t: TableInfo) => (t.rows === null ? '' : `${t.approx ? '~' : ''}${fmt(t.rows)}`);

function Tables({ sourceId, db, depth }: { sourceId: string; db: string; depth: 1 | 2 }) {
  const node = useApp((s) => s.sources[sourceId]?.dbs?.[db]);
  const search = useApp((s) => s.tableSearch.trim().toLowerCase());
  const cur = useApp((s) => s.tabs.find((t) => t.id === s.activeTab));
  if (!node?.tables) return <div className={`empty-line d${depth}`}>Loading…</div>;
  if (!node.tables.length) return <div className={`empty-line d${depth}`}>No tables</div>;
  const list = search ? node.tables.filter((t) => t.label.toLowerCase().includes(search)) : node.tables;
  return (
    <>
      {list.map((t) => (
        <TreeNode
          key={t.label}
          depth={depth}
          icon={t.kind === 'view' ? 'view' : 'table'}
          label={t.label}
          count={rowsLabel(t)}
          testId={`table-${t.label}`}
          selected={cur?.kind === 'table' && cur.sourceId === sourceId && cur.table?.name === t.table.name && cur.table?.schema === t.table.schema && cur.db === t.table.db}
          onClick={() => openTable(sourceId, t.table, t.label)}
        />
      ))}
    </>
  );
}

function SourceChildren({ sourceId, depth }: { sourceId: string; depth: 1 }) {
  const src = useApp((s) => s.sources[sourceId]);
  const search = useApp((s) => s.tableSearch.trim().toLowerCase());
  const cur = useApp((s) => s.tabs.find((t) => t.id === s.activeTab));
  if (!src || (!src.open && !search)) return null;
  if (!src.dbs) return <div className="empty-line d1">Loading…</div>;
  if (src.info.flat) return <Tables sourceId={sourceId} db="main" depth={1} />;
  if (!src.dbOrder.length) return <div className="empty-line d1">No databases</div>;
  return (
    <>
      {src.dbOrder.map((db) => {
        const node = src.dbs![db];
        const hits = search && node.tables ? node.tables.filter((t) => t.label.toLowerCase().includes(search)).length : null;
        if (search && node.tables && !hits) return null;
        const open = node.open || (!!search && !!hits);
        return (
          <div key={db}>
            <TreeNode
              depth={depth}
              open={open}
              onToggle={() => toggleDb(sourceId, db)}
              icon="db"
              label={db}
              count={hits !== null ? String(hits) : node.tables ? String(node.tables.length) : ''}
              testId={`db-${db}`}
              selected={cur?.kind === 'db' && cur.sourceId === sourceId && cur.db === db}
              onClick={() => openDatabase(sourceId, db)}
            />
            {open && <Tables sourceId={sourceId} db={db} depth={2} />}
          </div>
        );
      })}
    </>
  );
}

export function Sidebar({ width }: { width: number }) {
  const saved = useApp((s) => s.saved);
  const sources = useApp((s) => s.sources);
  const order = useApp((s) => s.sourceOrder);
  const savedToSource = useApp((s) => s.savedToSource);
  const recent = useApp((s) => s.recent);
  const search = useApp((s) => s.tableSearch);
  const cur = useApp((s) => s.tabs.find((t) => t.id === s.activeTab));

  useEffect(() => {
    if (search.trim()) loadAllTables();
  }, [search]);

  const matches = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return null;
    let n = 0;
    for (const s of Object.values(sources)) for (const d of Object.values(s.dbs ?? {})) n += d.tables?.filter((t) => t.label.toLowerCase().includes(q)).length ?? 0;
    return n;
  }, [search, sources]);

  const files = order.filter((id) => sources[id]?.info.kind === 'file');
  const openFiles = new Set(files.map((id) => sources[id].info.file));
  const recentClosed = recent.filter((r) => !openFiles.has(r.path));

  return (
    <aside className="sidebar" style={{ width }}>
      <label className="sb-search" title="Search table names in every open database and file (Enter opens the first match, Esc clears)">
        <Icon name="search" />
        <input
          id="table-search"
          type="search"
          placeholder="Search tables"
          value={search}
          onChange={(e) => set({ tableSearch: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === 'Escape') set({ tableSearch: '' });
            if (e.key === 'Enter') (document.querySelector('.sidebar [data-testid^="table-"]') as HTMLElement | null)?.click();
          }}
        />
        {matches !== null && <span className="ts-count">{matches} match{matches === 1 ? '' : 'es'}</span>}
      </label>

      <div className="sb-head">Live servers</div>
      {saved.length === 0 && <div className="empty-line">No servers yet. Use New connection.</div>}
      {saved.map((c) => {
        const sid = savedToSource[c.id];
        const src = sid ? sources[sid] : undefined;
        return (
          <div key={c.id}>
            <TreeNode
              open={src ? src.open : false}
              onToggle={() => (sid ? toggleSource(sid) : connectSaved(c.id))}
              dot={!!src}
              icon={c.driver === 'postgres' ? 'db' : 'server'}
              label={c.name || `${c.user}@${c.host}`}
              title={`${c.name} · ${c.user}@${c.host}:${c.port}${c.ssh.enabled ? ` via SSH ${c.ssh.host}` : ''}`}
              count={src ? '' : c.driver === 'postgres' ? 'PG' : 'MySQL'}
              testId={`saved-${c.name}`}
              onClick={() => (sid ? toggleSource(sid) : connectSaved(c.id))}
              actions={
                <>
                  {c.ssh.enabled && <span className="tag" title="Through an SSH tunnel">SSH</span>}
                  <button className="x" title="Edit connection" onClick={(e) => { e.stopPropagation(); set({ connDialog: { editing: c } }); }}>
                    <Icon name="edit" />
                  </button>
                  <button
                    className="x"
                    title={sid ? 'Disconnect' : 'Remove saved connection'}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (sid) closeSource(sid);
                      else if (confirm(`Remove the saved connection "${c.name}"?`)) deleteSaved(c.id);
                    }}
                  >
                    <Icon name="x" />
                  </button>
                </>
              }
            />
            {sid && <SourceChildren sourceId={sid} depth={1} />}
          </div>
        );
      })}

      <div className="sb-head">Offline files</div>
      {files.length === 0 && <div className="empty-line">{search ? 'No matching tables' : 'No files open'}</div>}
      {files.map((id) => {
        const s = sources[id];
        return (
          <div key={id}>
            <TreeNode
              open={s.open}
              onToggle={() => toggleSource(id)}
              icon={fileIcon(s.info.driver)}
              label={s.info.label}
              title={`${s.info.file}\n${s.info.version}`}
              testId={`file-${s.info.label}`}
              selected={cur?.kind === 'db' && cur.sourceId === id}
              onClick={() => openDatabase(id, 'main')}
              actions={
                <button className="x" title="Close file" onClick={(e) => { e.stopPropagation(); closeSource(id); }}>
                  <Icon name="x" />
                </button>
              }
            />
            <SourceChildren sourceId={id} depth={1} />
          </div>
        );
      })}

      {recentClosed.length > 0 && <div className="sb-head">Recent files</div>}
      {recentClosed.map((r) => (
        <TreeNode key={r.path} icon={fileIcon(r.kind)} label={fileName(r.path)} title={r.path} onClick={() => openPaths([r.path])} />
      ))}
    </aside>
  );
}
