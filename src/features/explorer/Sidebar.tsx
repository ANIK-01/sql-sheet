import { useMemo } from 'react';
import { ask } from '@tauri-apps/plugin-dialog';
import { revealItemInDir } from '@tauri-apps/plugin-opener';
import { api, type TableInfo } from '../../api';
import { set, toast, useApp } from '../../state/store';
import { fileName, fmt } from '../../shared/format';
import { Icon } from '../../shared/Icon';
import { openTable } from '../tabs/actions';
import { openPaths } from '../files/actions';
import { connectSaved, openDatabase, toggleDb, toggleSource } from './actions';
import { RowButton, TreeNode } from './TreeNode';
import { openMenu } from '../../shared/Menu';
import { canCreateDatabase, databaseMenu, fileMenu, serverMenu, tableMenu } from '../change/actions';
import { savedColor } from '../../shared/connColor';
import { set as setState } from '../../state/store';

const fileIcon = (kind: string) => (kind === 'sqlite' ? 'file' : kind === 'sql' ? 'sql' : kind === 'xlsx' ? 'xlsx' : 'csv');
const rowsLabel = (t: TableInfo) => (t.rows === null ? '' : `${t.approx ? '~' : ''}${fmt(t.rows)}`);
const has = (text: string, q: string) => !q || text.toLowerCase().includes(q);
const filterKey = (sourceId: string, db: string) => `${sourceId}|${db}`;

/** The tables of one opened database, with its own filter box above them. */
function Tables({ sourceId, db, depth }: { sourceId: string; db: string; depth: 1 | 2 }) {
  const node = useApp((s) => s.sources[sourceId]?.dbs?.[db]);
  const key = filterKey(sourceId, db);
  const filter = useApp((s) => s.tableFilters[key] ?? '');
  const cur = useApp((s) => s.tabs.find((t) => t.id === s.activeTab));
  const setFilter = (v: string) => set((s) => ({ tableFilters: { ...s.tableFilters, [key]: v } }));

  if (!node?.tables) return <div className={`empty-line d${depth}`}>Loading…</div>;
  if (!node.tables.length) return <div className={`empty-line d${depth}`}>No tables</div>;
  const q = filter.trim().toLowerCase();
  const list = node.tables.filter((t) => has(t.label, q));
  return (
    <>
      <label className={`tfilter${depth === 1 ? ' d1' : ''}`} title={`Filter the tables of ${db === 'main' ? 'this file' : db}`}>
        <Icon name="search" size={13} />
        <input
          type="search"
          placeholder="Filter tables"
          value={filter}
          data-testid={`tfilter-${db}`}
          onChange={(e) => setFilter(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setFilter('');
            if (e.key === 'Enter' && list[0]) openTable(sourceId, list[0].table, list[0].label);
          }}
        />
        {q && <span className="cnt">{list.length} of {node.tables.length}</span>}
      </label>
      {list.map((t) => (
        <TreeNode
          key={t.label}
          depth={depth}
          icon={t.kind === 'view' ? 'view' : 'table'}
          label={t.label}
          match={q}
          count={rowsLabel(t)}
          testId={`table-${t.label}`}
          selected={cur?.kind === 'table' && cur.sourceId === sourceId && cur.table?.name === t.table.name && cur.table?.schema === t.table.schema && cur.db === t.table.db}
          onClick={() => openTable(sourceId, t.table, t.label)}
          onMenu={(e) => openMenu(e, tableMenu(sourceId, db, t))}
          actions={<RowButton icon="dots" title="More" testId={`more-table-${t.label}`} onClick={(e) => openMenu(e, tableMenu(sourceId, db, t))} />}
        />
      ))}
      {q && !list.length && <div className={`empty-line d${depth}`}>No tables match "{filter.trim()}"</div>}
    </>
  );
}

/** A connected server's databases (or a file's tables). With a search, only matching databases. */
function SourceChildren({ sourceId, q, showAll }: { sourceId: string; q: string; showAll: boolean }) {
  const src = useApp((s) => s.sources[sourceId]);
  const cur = useApp((s) => s.tabs.find((t) => t.id === s.activeTab));
  if (!src) return null;
  if (!src.dbs) return src.open ? <div className="empty-line d1">Loading…</div> : null;
  if (src.info.flat) return src.open ? <Tables sourceId={sourceId} db="main" depth={1} /> : null;
  const dbs = showAll ? src.dbOrder : src.dbOrder.filter((db) => has(db, q));
  if (!src.open && !(q && dbs.length)) return null;
  if (!src.dbOrder.length) return <div className="empty-line d1">No databases</div>;
  return (
    <>
      {dbs.map((db) => {
        const node = src.dbs![db];
        return (
          <div key={db}>
            <TreeNode
              depth={1}
              open={node.open}
              onToggle={() => toggleDb(sourceId, db)}
              icon="db"
              label={db}
              match={q}
              count={node.tables ? String(node.tables.length) : ''}
              testId={`db-${db}`}
              selected={cur?.kind === 'db' && cur.sourceId === sourceId && cur.db === db}
              onClick={() => openDatabase(sourceId, db)}
              onMenu={(e) => openMenu(e, databaseMenu(sourceId, db))}
              actions={
                <>
                  <RowButton icon="tablePlus" title="New table" testId={`newtable-${db}`} onClick={() => setState({ newTable: { sourceId, db } })} />
                  <RowButton icon="dots" title="More" testId={`more-db-${db}`} onClick={(e) => openMenu(e, databaseMenu(sourceId, db))} />
                </>
              }
            />
            {node.open && <Tables sourceId={sourceId} db={db} depth={2} />}
          </div>
        );
      })}
    </>
  );
}

/** Takes one file off Recent files. */
async function forgetRecent(path: string) {
  try {
    set({ recent: await api.files.forgetRecent(path) });
  } catch (e) {
    toast(String((e as Error).message ?? e), true);
  }
}

/** Empties Recent files after asking. */
async function clearRecent() {
  const yes = await ask('Remove every file from Recent files? The files themselves are not touched.', { title: 'Clear recent files', kind: 'warning', okLabel: 'Clear', cancelLabel: 'Cancel' }).catch(() => false);
  if (!yes) return;
  try {
    set({ recent: await api.files.clearRecent() });
  } catch (e) {
    toast(String((e as Error).message ?? e), true);
  }
}

export function Sidebar({ width }: { width: number }) {
  const saved = useApp((s) => s.saved);
  const sources = useApp((s) => s.sources);
  const order = useApp((s) => s.sourceOrder);
  const savedToSource = useApp((s) => s.savedToSource);
  const recent = useApp((s) => s.recent);
  const search = useApp((s) => s.sidebarSearch);
  const cur = useApp((s) => s.tabs.find((t) => t.id === s.activeTab));
  const q = search.trim().toLowerCase();

  const files = order.filter((id) => sources[id]?.info.kind === 'file');
  const openFiles = new Set(files.map((id) => sources[id].info.file));
  const recentClosed = recent.filter((r) => !openFiles.has(r.path));

  // what the top search shows: servers, databases and files whose name matches
  const view = useMemo(() => {
    const servers = saved
      .map((c) => {
        const sid = savedToSource[c.id];
        const nameHit = has(c.name || `${c.user}@${c.host}`, q);
        const dbHits = sid ? (sources[sid]?.dbOrder ?? []).filter((db) => has(db, q)) : [];
        return { c, sid, nameHit, dbHits, show: !q || nameHit || dbHits.length > 0 };
      })
      .filter((x) => x.show);
    const shownFiles = files.filter((id) => has(sources[id].info.label, q));
    const shownRecent = recentClosed.filter((r) => has(fileName(r.path), q));
    const matches = q ? servers.reduce((n, x) => n + (x.nameHit ? 1 : 0) + x.dbHits.length, 0) + shownFiles.length + shownRecent.length : null;
    return { servers, shownFiles, shownRecent, matches };
  }, [saved, savedToSource, sources, files, recentClosed, q]);

  const openFirstMatch = () => {
    const first = document.querySelector('.sidebar [data-testid^="db-"], .sidebar [data-testid^="saved-"], .sidebar [data-testid^="file-"], .sidebar [data-testid^="recent-"]') as HTMLElement | null;
    first?.click();
  };

  return (
    <aside className="sidebar" style={{ width }}>
      <label className="sb-search" title="Find servers, databases and files by name. Enter opens the first match, Esc clears.">
        <Icon name="search" />
        <input
          id="sidebar-search"
          type="search"
          placeholder="Search"
          value={search}
          onChange={(e) => set({ sidebarSearch: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === 'Escape') set({ sidebarSearch: '' });
            if (e.key === 'Enter') openFirstMatch();
          }}
        />
        {view.matches !== null && <span className="ts-count">{view.matches} match{view.matches === 1 ? '' : 'es'}</span>}
      </label>

      <div className="sb-head">Live servers</div>
      {saved.length === 0 && <div className="empty-line">No servers yet. Use New connection.</div>}
      {saved.length > 0 && q && view.servers.length === 0 && <div className="empty-line">No matching servers</div>}
      {view.servers.map(({ c, sid, nameHit }) => {
        const src = sid ? sources[sid] : undefined;
        return (
          <div key={c.id}>
            <TreeNode
              open={src ? src.open : false}
              onToggle={() => (sid ? toggleSource(sid) : connectSaved(c.id))}
              dot={!!src}
              color={savedColor(c)}
              icon={c.driver === 'postgres' ? 'db' : 'server'}
              label={c.name || `${c.user}@${c.host}`}
              match={q}
              title={`${c.name} · ${c.user}@${c.host}:${c.port}${c.ssh.enabled ? ` via SSH ${c.ssh.host}` : ''}`}
              count={src ? '' : c.driver === 'postgres' ? 'PG' : 'MySQL'}
              testId={`saved-${c.name}`}
              onClick={() => (sid ? toggleSource(sid) : connectSaved(c.id))}
              onMenu={(e) => openMenu(e, serverMenu(c, sid))}
              actions={
                <>
                  {c.ssh.enabled && <span className="tag" title="Through an SSH tunnel">SSH</span>}
                  {sid && canCreateDatabase(sid) && <RowButton icon="dbPlus" title="New database" testId={`newdb-${c.name}`} onClick={() => setState({ newDb: sid })} />}
                  <RowButton icon="dots" title="More" testId={`more-server-${c.name}`} onClick={(e) => openMenu(e, serverMenu(c, sid))} />
                </>
              }
            />
            {sid && <SourceChildren sourceId={sid} q={q} showAll={!q || nameHit} />}
          </div>
        );
      })}

      <div className="sb-head">Offline files</div>
      {view.shownFiles.length === 0 && <div className="empty-line">{q && files.length ? 'No matching files' : 'No files open'}</div>}
      {view.shownFiles.map((id) => {
        const s = sources[id];
        return (
          <div key={id}>
            <TreeNode
              open={s.open}
              onToggle={() => toggleSource(id)}
              icon={fileIcon(s.info.driver)}
              label={s.info.label}
              match={q}
              title={`${s.info.file}\n${s.info.version}`}
              testId={`file-${s.info.label}`}
              selected={cur?.kind === 'db' && cur.sourceId === id}
              onClick={() => openDatabase(id, 'main')}
              onMenu={(e) => openMenu(e, fileMenu(id))}
              actions={
                <>
                  <RowButton icon="tablePlus" title="New table" testId={`newtable-file-${s.info.label}`} onClick={() => setState({ newTable: { sourceId: id, db: 'main' } })} />
                  <RowButton icon="dots" title="More" onClick={(e) => openMenu(e, fileMenu(id))} />
                </>
              }
            />
            <SourceChildren sourceId={id} q="" showAll />
          </div>
        );
      })}

      {view.shownRecent.length > 0 && (
        <div className="sb-head sb-head-row">
          Recent files
          <button className="link small" onClick={clearRecent} title="Empty this list (your files are not touched)" data-testid="clear-recent">Clear</button>
        </div>
      )}
      {view.shownRecent.map((r) => (
        <TreeNode
          key={r.path}
          icon={fileIcon(r.kind)}
          label={fileName(r.path)}
          match={q}
          title={r.path}
          testId={`recent-${fileName(r.path)}`}
          onClick={() => openPaths([r.path])}
          onMenu={(e) =>
            openMenu(e, [
              { label: 'Open', icon: 'fileImport', onClick: () => openPaths([r.path]) },
              { label: 'Show in folder', icon: 'folder', onClick: () => revealItemInDir(r.path).catch(() => toast('Could not open the folder.', true)) },
              { label: 'Remove from recent', icon: 'x', divider: true, onClick: () => forgetRecent(r.path) },
            ])
          }
          actions={<RowButton icon="x" title="Remove from recent (the file stays)" testId={`forget-${fileName(r.path)}`} onClick={() => forgetRecent(r.path)} />}
        />
      ))}
    </aside>
  );
}
