'use strict';
{
  const api = window.api;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (n) => (n === null || n === undefined ? '' : Number(n).toLocaleString());

  // ---------- icons ----------
  const ICONS = {
    plug: '<path d="M9 7V3M15 7V3M7 7h10v4a5 5 0 0 1-10 0V7zM12 16v5"/>',
    folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    code: '<path d="M8 8l-4 4 4 4M16 8l4 4-4 4M14 5l-4 14"/>',
    copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
    csv: '<path d="M14 3v5h5M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M9 13h6M9 17h6"/>',
    xlsx: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M4 10h16M4 15h16M10 4v16"/>',
    files: '<path d="M8 4h8l4 4v10a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z"/><path d="M4 8v12a2 2 0 0 0 2 2h10"/>',
    db: '<ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v6c0 1.7 3.1 3 7 3s7-1.3 7-3V6M5 12v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6"/>',
    file: '<path d="M14 3v5h5M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><ellipse cx="12" cy="13" rx="3.5" ry="1.5"/><path d="M8.5 13v3c0 .8 1.6 1.5 3.5 1.5s3.5-.7 3.5-1.5v-3"/>',
    table: '<rect x="4" y="5" width="16" height="14" rx="2"/><path d="M4 10h16M10 10v9"/>',
    view: '<path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12z"/><circle cx="12" cy="12" r="2.5"/>',
    server: '<rect x="4" y="4" width="16" height="7" rx="2"/><rect x="4" y="13" width="16" height="7" rx="2"/><path d="M8 7.5h.01M8 16.5h.01"/>',
    play: '<path d="M7 5l12 7-12 7z"/>',
    search: '<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/>',
    first: '<path d="M7 6v12M17 6l-6 6 6 6"/>',
    prev: '<path d="M15 6l-6 6 6 6"/>',
    next: '<path d="M9 6l6 6-6 6"/>',
    last: '<path d="M17 6v12M7 6l6 6-6 6"/>',
    chev: '<path d="M9 6l6 6-6 6"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    theme: '<circle cx="12" cy="12" r="8"/><path d="M12 4a8 8 0 0 0 0 16z" fill="currentColor"/>',
    sql: '<path d="M14 3v5h5M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M9 13l-1.5 2L9 17M15 13l1.5 2L15 17"/>',
  };
  const icon = (n, cls = 'ic') => `<span class="${cls}"><svg viewBox="0 0 24 24">${ICONS[n] || ''}</svg></span>`;
  const fillIcons = (root = document) => root.querySelectorAll('[data-ic]').forEach((el) => { el.innerHTML = `<svg viewBox="0 0 24 24">${ICONS[el.dataset.ic] || ''}</svg>`; });
  fillIcons();

  // ---------- state ----------
  const S = {
    saved: [],
    recent: [],
    sources: new Map(), // sourceId -> { info, open, dbs: Map(name -> { open, tables, loading }) }
    savedToSource: new Map(),
    tabs: [],
    active: null,
    lastMs: null,
    tableFilter: '', // sidebar "Search tables"
  };
  let tabSeq = 0;
  const activeTab = () => S.tabs.find((t) => t.id === S.active) || null;

  // ---------- toasts ----------
  function toast(msg, isErr) {
    const el = document.createElement('div');
    el.className = 'toast' + (isErr ? ' err' : '');
    el.textContent = msg;
    $('toasts').appendChild(el);
    setTimeout(() => el.remove(), isErr ? 7000 : 3500);
  }
  const fail = (e) => toast(e && e.message ? e.message : String(e), true);

  // ---------- sidebar ----------
  function nodeHTML({ depth = 0, chev = null, dot = null, ic, label, cnt = '', sel = false, close = false, data }) {
    const attrs = Object.entries(data).map(([k, v]) => `data-${k}="${esc(v)}"`).join(' ');
    return `<div class="node d${depth}${sel ? ' sel' : ''}" role="treeitem" tabindex="0" ${attrs}>`
      + (chev === null ? '<span style="width:12px"></span>' : `<span class="chev${chev ? ' open' : ''}"><svg viewBox="0 0 24 24" style="width:12px;height:12px;stroke:currentColor;fill:none;stroke-width:2">${ICONS.chev}</svg></span>`)
      + (dot === null ? '' : `<span class="dot${dot ? ' on' : ''}"></span>`)
      + icon(ic)
      + `<span class="lbl" title="${esc(label)}">${esc(label)}</span>`
      + (cnt !== '' ? `<span class="cnt">${esc(cnt)}</span>` : '')
      + (close ? `<button class="x" data-act="close" title="${close}">${icon('x')}</button>` : '')
      + '</div>';
  }

  const matchTables = (tables) => (S.tableFilter && tables ? tables.filter((tb) => tb.name.toLowerCase().includes(S.tableFilter)) : tables);

  function tablesHTML(sourceId, db, all, depth) {
    if (!all) return `<div class="empty d${depth}">Loading…</div>`;
    if (!all.length) return `<div class="empty d${depth}">No tables</div>`;
    const tables = matchTables(all);
    if (!tables.length) return '';
    const t = activeTab();
    return tables.map((tb) => nodeHTML({
      depth, ic: tb.type === 'view' ? 'view' : 'table', label: tb.name,
      cnt: tb.rows === null ? '' : (tb.approx ? '~' : '') + fmt(tb.rows),
      sel: !!(t && t.kind === 'table' && t.sourceId === sourceId && t.db === db && t.ref === tb.ref),
      data: { kind: 'table', src: sourceId, db: db ?? '', ref: tb.ref, name: tb.name },
    })).join('');
  }

  function sourceChildren(sourceId, depthBase) {
    const s = S.sources.get(sourceId);
    if (!s || !s.open) return '';
    if (!s.dbs) return `<div class="empty d${depthBase}">Loading…</div>`;
    if (s.info.flat) {
      const d = s.dbs.get('main');
      return tablesHTML(sourceId, 'main', d && d.tables, depthBase);
    }
    if (!s.dbs.size) return `<div class="empty d${depthBase}">No databases</div>`;
    const t = activeTab();
    let h = '';
    for (const [name, d] of s.dbs) {
      const hits = matchTables(d.tables);
      if (S.tableFilter && d.tables && !hits.length) continue; // nothing matches in this database
      const open = d.open || (!!S.tableFilter && !!hits && hits.length > 0);
      const cnt = S.tableFilter && hits ? `${hits.length}` : d.tables ? `${d.tables.length}` : '';
      const sel = !!(t && t.kind === 'db' && t.sourceId === sourceId && t.db === name);
      h += nodeHTML({ depth: depthBase, chev: open, ic: 'db', label: name, cnt, sel, data: { kind: 'db', src: sourceId, db: name } });
      if (open) h += tablesHTML(sourceId, name, d.tables, depthBase + 1);
    }
    return h;
  }

  function renderTree() {
    // live servers = saved connections
    let h = '';
    for (const c of S.saved) {
      const sid = S.savedToSource.get(c.id);
      const s = sid && S.sources.get(sid);
      h += nodeHTML({
        chev: s ? s.open : false, dot: !!s, ic: c.type === 'postgres' ? 'db' : 'server',
        label: c.name || `${c.user}@${c.host}`, cnt: s ? '' : `${c.type === 'postgres' ? 'PG' : 'MySQL'}`,
        close: s ? 'Disconnect' : 'Remove saved connection',
        data: { kind: 'saved', id: c.id, src: sid || '' },
      });
      if (s) h += sourceChildren(sid, 1);
    }
    $('treeServers').innerHTML = h || '<div class="empty">No servers yet. Use New connection.</div>';

    // offline files = open file sources
    h = '';
    for (const [sid, s] of S.sources) {
      if (!s.info.file) continue;
      const ic = s.info.kind === 'sqlite' ? 'file' : s.info.kind === 'sqlfile' ? 'sql' : s.info.kind === 'xlsx' ? 'xlsx' : 'csv';
      const main = s.dbs && s.dbs.get('main');
      if (S.tableFilter && main && main.tables && !matchTables(main.tables).length) continue;
      const at = activeTab();
      const sel = !!(at && at.kind === 'db' && at.sourceId === sid);
      h += nodeHTML({ chev: s.open || !!S.tableFilter, ic, label: s.info.label, sel, close: 'Close file', data: { kind: 'file', src: sid } });
      if (S.tableFilter && !s.open) { s.open = true; }
      h += sourceChildren(sid, 1);
    }
    $('treeFiles').innerHTML = h || `<div class="empty">${S.tableFilter ? 'No matching tables' : 'No files open'}</div>`;
    $('tsCount').textContent = S.tableFilter ? countMatches() : '';

    const openFiles = new Set([...S.sources.values()].map((s) => s.info.file).filter(Boolean));
    const rec = S.recent.filter((r) => !openFiles.has(r.file));
    $('recentHead').hidden = !rec.length;
    $('recent').innerHTML = rec.map((r) => nodeHTML({
      ic: r.type === 'sqlite' ? 'file' : r.type === 'sqlfile' ? 'sql' : r.type === 'xlsx' ? 'xlsx' : 'csv',
      label: r.file.split(/[\\/]/).pop(), data: { kind: 'recent', file: r.file },
    })).join('');
  }

  function countMatches() {
    let n = 0;
    for (const s of S.sources.values()) {
      if (!s.dbs) continue;
      for (const d of s.dbs.values()) if (d.tables) n += matchTables(d.tables).length;
    }
    return `${n} match${n === 1 ? '' : 'es'}`;
  }

  /** Loads table lists of every database not loaded yet, so the search can look in them. */
  let searchLoading = false;
  async function loadAllTablesForSearch() {
    if (searchLoading) return;
    searchLoading = true;
    try {
      for (const [sid, s] of S.sources) {
        if (!s.dbs) continue;
        for (const [db, d] of s.dbs) {
          if (d.tables || d.loading) continue;
          d.loading = true;
          try { d.tables = await api.tables(sid, db); } catch { d.tables = []; } finally { d.loading = false; }
          renderTree();
        }
      }
    } finally { searchLoading = false; }
  }

  async function loadDbs(sourceId) {
    const s = S.sources.get(sourceId);
    const names = await api.databases(sourceId);
    s.dbs = new Map(names.map((n) => [n, { open: false, tables: null }]));
    if (names.length === 1) {
      const only = s.dbs.get(names[0]);
      only.open = true;
      renderTree();
      await loadTables(sourceId, names[0]);
    }
    renderTree();
  }

  async function loadTables(sourceId, db) {
    const s = S.sources.get(sourceId);
    const d = s.dbs.get(db);
    d.tables = null;
    renderTree();
    try { d.tables = await api.tables(sourceId, db); } catch (e) { d.tables = []; fail(e); }
    renderTree();
    for (const t of S.tabs) if (t.kind === 'db' && t.sourceId === sourceId && t.db === db) loadPage(t);
    return d.tables;
  }

  function sidebarClick(ev) {
    const node = ev.target.closest('.node');
    if (!node) return;
    const d = node.dataset;
    const closeBtn = ev.target.closest('[data-act="close"]');
    if (d.kind === 'saved') {
      if (closeBtn) {
        if (d.src) disconnect(d.src);
        else if (confirm('Remove this saved connection?')) api.savedRemove(d.id).then(refreshSaved).catch(fail);
        return;
      }
      if (d.src) { const s = S.sources.get(d.src); s.open = !s.open; renderTree(); }
      else connectSaved(d.id);
      return;
    }
    const onChevron = !!ev.target.closest('.chev');
    if (d.kind === 'file') {
      if (closeBtn) { disconnect(d.src); return; }
      const s = S.sources.get(d.src);
      if (onChevron) { s.open = !s.open; renderTree(); return; }
      s.open = true;
      openDbTab(d.src, 'main');
      return;
    }
    if (d.kind === 'db') {
      const s = S.sources.get(d.src);
      const dbs = s.dbs.get(d.db);
      if (onChevron) {
        dbs.open = !dbs.open;
        renderTree();
        if (dbs.open && !dbs.tables) loadTables(d.src, d.db);
        return;
      }
      dbs.open = true;
      if (!dbs.tables) loadTables(d.src, d.db);
      openDbTab(d.src, d.db);
      return;
    }
    if (d.kind === 'table') { openTableTab(d.src, d.db, d.ref, d.name); return; }
    if (d.kind === 'recent') openPaths([d.file]);
  }

  function sidebarContext(ev) {
    const node = ev.target.closest('.node[data-kind="saved"]');
    if (!node) return;
    ev.preventDefault();
    const c = S.saved.find((x) => x.id === node.dataset.id);
    if (c) openConnDialog(c);
  }

  // ---------- connections ----------
  async function refreshSaved() {
    const r = await api.savedList();
    S.saved = r.connections;
    S.recent = r.recentFiles;
    renderTree();
  }

  function addSource(info) {
    S.sources.set(info.id, { info, open: true, dbs: null });
    if (info.savedId) S.savedToSource.set(info.savedId, info.id);
    renderTree();
  }

  async function connectSaved(savedId) {
    const c = S.saved.find((x) => x.id === savedId);
    toast(`Connecting to ${c ? c.name || c.host : 'server'}…`);
    try {
      const info = await api.connOpen({ savedId });
      addSource(info);
      await loadDbs(info.id);
      updateStatus();
      return info;
    } catch (e) { fail(e); return null; }
  }

  async function disconnect(sourceId) {
    await api.close(sourceId).catch(() => {});
    const s = S.sources.get(sourceId);
    if (s && s.info.savedId) S.savedToSource.delete(s.info.savedId);
    S.sources.delete(sourceId);
    S.tabs = S.tabs.filter((t) => t.sourceId !== sourceId);
    if (!S.tabs.find((t) => t.id === S.active)) S.active = S.tabs.length ? S.tabs[S.tabs.length - 1].id : null;
    renderTabs(); renderTree(); showActive();
  }

  const size = (b) => (b >= 1e9 ? (b / 1e9).toFixed(2) + ' GB' : (b / 1e6).toFixed(1) + ' MB');
  let currentImport = null;
  api.onProgress((p) => {
    if (!currentImport || p.importId !== currentImport) return;
    const pct = p.total ? Math.min(100, (p.bytes / p.total) * 100) : 0;
    $('pgBar').style.width = pct.toFixed(1) + '%';
    $('pgText').textContent = `${size(p.bytes)} of ${size(p.total)} · ${fmt(p.rows)} rows · ${Math.floor(pct)}%`;
  });
  $('pgCancel').addEventListener('click', () => { if (currentImport) api.cancelImport(currentImport); $('pgText').textContent = 'Canceling…'; });

  async function openPaths(paths) {
    for (const p of paths) {
      const importId = 'i' + Date.now() + Math.random().toString(36).slice(2, 6);
      const isImport = !/\.(db|sqlite|sqlite3|db3|s3db|sl3)$/i.test(p);
      if (isImport) {
        currentImport = importId;
        $('pgName').textContent = 'Opening ' + p.split(/[\\/]/).pop();
        $('pgBar').style.width = '0%';
        $('pgText').textContent = 'Starting…';
        $('progress').hidden = false;
      }
      try {
        const info = await api.fileOpen(p, importId);
        addSource(info);
        await loadDbs(info.id);
        if (info.note) toast(`${info.label}: ${info.note}`);
        const tables = S.sources.get(info.id).dbs.get('main').tables || [];
        if (tables.length) openTableTab(info.id, 'main', tables[0].ref, tables[0].name);
      } catch (e) {
        if (/canceled/i.test(e.message)) toast('Opening canceled.');
        else fail(new Error(`${p.split(/[\\/]/).pop()}: ${e.message}`));
      } finally {
        if (currentImport === importId) { currentImport = null; $('progress').hidden = true; }
      }
    }
    refreshSaved().catch(() => {});
  }

  async function openFiles() {
    const paths = await api.fileOpenDialog().catch(fail);
    if (paths && paths.length) { closeConnDialog(); openPaths(paths); }
  }

  // ---------- tabs ----------
  function newTab(props) {
    const tab = {
      id: 't' + (++tabSeq), kind: 'table', sourceId: null, db: null, ref: null, name: '',
      opts: { offset: 0, limit: Number($('pageSize').value) || 100, sort: null, dir: 'asc', filter: '' },
      data: null, resultId: null, sql: '', message: '', ...props,
    };
    S.tabs.push(tab);
    S.active = tab.id;
    return tab;
  }

  function openTableTab(sourceId, db, ref, name) {
    let tab = S.tabs.find((t) => t.kind === 'table' && t.sourceId === sourceId && t.db === db && t.ref === ref);
    if (!tab) tab = newTab({ kind: 'table', sourceId, db, ref, name });
    S.active = tab.id;
    renderTabs(); renderTree(); showActive();
    if (!tab.data) loadPage(tab);
  }

  /** A tab listing a database's tables, with filter and sort. Double-click a row to open that table. */
  function openDbTab(sourceId, db) {
    const s = S.sources.get(sourceId);
    let tab = S.tabs.find((t) => t.kind === 'db' && t.sourceId === sourceId && t.db === db);
    if (!tab) tab = newTab({ kind: 'db', sourceId, db, name: s.info.flat ? s.info.label : db });
    S.active = tab.id;
    renderTabs(); renderTree(); showActive();
    loadPage(tab);
  }

  function openQueryTab(sql) {
    const cur = activeTab();
    let sourceId = cur ? cur.sourceId : null;
    let db = cur ? cur.db : null;
    if (!sourceId) {
      const first = [...S.sources.keys()][0];
      if (!first) { toast('Connect to a server or open a file first.', true); return; }
      sourceId = first;
      const s = S.sources.get(first);
      db = s.info.flat ? 'main' : (s.dbs && [...s.dbs.keys()][0]) || null;
    }
    const s = S.sources.get(sourceId);
    let text = sql;
    if (!text && cur && cur.kind === 'table') {
      const ident = s.info.kind === 'mysql' ? '`' + cur.ref.replace(/`/g, '``') + '`'
        : s.info.kind === 'postgres' ? JSON.parse(cur.ref).map((p) => '"' + p.replace(/"/g, '""') + '"').join('.')
          : '"' + cur.ref.replace(/"/g, '""') + '"';
      text = `SELECT * FROM ${ident} LIMIT 100;`;
    }
    const n = S.tabs.filter((t) => t.kind === 'query').length + 1;
    newTab({ kind: 'query', sourceId, db, name: `Query ${n}`, sql: text || '' });
    renderTabs(); showActive();
    $('editor').focus();
  }

  function closeTab(id) {
    const i = S.tabs.findIndex((t) => t.id === id);
    if (i < 0) return;
    S.tabs.splice(i, 1);
    if (S.active === id) S.active = S.tabs.length ? S.tabs[Math.min(i, S.tabs.length - 1)].id : null;
    renderTabs(); renderTree(); showActive();
  }

  function renderTabs() {
    $('tabs').innerHTML = S.tabs.map((t) => {
      const s = S.sources.get(t.sourceId);
      const pre = s && !s.info.flat && t.db ? `${t.db}.` : '';
      const label = t.kind === 'query' || t.kind === 'db' ? t.name : `${pre}${t.name}`;
      return `<div class="tab${t.id === S.active ? ' on' : ''}" data-id="${t.id}" title="${esc(s ? s.info.label + ' › ' + label : label)}">`
        + icon(t.kind === 'query' ? 'code' : t.kind === 'db' ? 'db' : 'table') + `<span class="t">${esc(label)}</span>`
        + `<button class="close" data-close="${t.id}" title="Close tab">${icon('x')}</button></div>`;
    }).join('');
  }

  function showActive() {
    const t = activeTab();
    $('welcome').hidden = !!t;
    $('workspace').hidden = !t;
    if (!t) { updateStatus(); return; }
    const s = S.sources.get(t.sourceId);
    $('editorWrap').hidden = t.kind !== 'query';
    if (t.kind === 'query') {
      $('editor').value = t.sql;
      const sel = $('dbSelect');
      if (s && !s.info.flat && s.dbs) {
        sel.hidden = false;
        sel.innerHTML = [...s.dbs.keys()].map((d) => `<option${d === t.db ? ' selected' : ''}>${esc(d)}</option>`).join('');
        if (!t.db && s.dbs.size) t.db = [...s.dbs.keys()][0];
      } else sel.hidden = true;
      $('editorHint').textContent = s && s.info.file && s.info.kind !== 'sqlite'
        ? 'Ctrl+Enter to run · queries run on a temporary copy, your file is not changed'
        : 'Ctrl+Enter to run · select text to run only that part';
    }
    $('filter').value = t.opts.filter;
    $('filter').placeholder = t.kind === 'db' ? 'Filter tables' : 'Filter rows';
    $('pageSize').value = String(t.opts.limit);
    const b = $('badge');
    if (s) {
      const live = s.info.kind === 'mysql' || s.info.kind === 'postgres';
      b.className = 'badge ' + (live ? 'live' : 'file');
      b.textContent = (live ? 'Live · ' : '') + s.info.version;
    }
    renderGrid(t);
    updateStatus();
  }

  // ---------- grid ----------
  const isNumType = (ty) => /int|dec|num|real|float|double|money|serial/i.test(ty || '');

  function renderGrid(t) {
    const grid = $('grid'), empty = $('gridEmpty');
    const d = t.data;
    if (!d) {
      grid.innerHTML = '';
      empty.hidden = false;
      empty.textContent = t.message || (t.kind === 'query' ? 'Write a query and press Run.' : 'Loading…');
      $('range').textContent = '';
      return;
    }
    empty.hidden = d.rows.length > 0;
    if (!d.rows.length) empty.textContent = t.opts.filter ? (t.kind === 'db' ? 'No tables match the filter.' : 'No rows match the filter.') : (t.kind === 'db' ? 'This database has no tables.' : 'This table has no rows.');
    const types = d.types || [];
    let h = '<thead><tr><th class="rn">#</th>';
    d.columns.forEach((c, i) => {
      const ar = t.opts.sort === c ? `<span class="ar">${t.opts.dir === 'desc' ? '▼' : '▲'}</span>` : '';
      h += `<th data-col="${esc(c)}" title="Sort by ${esc(c)}">${esc(c)}${ar}${types[i] ? `<span class="ty">${esc(types[i])}</span>` : ''}</th>`;
    });
    h += '</tr></thead><tbody>';
    const numCol = d.numeric || d.columns.map((_, i) => isNumType(types[i]) || (!types[i] && d.rows.slice(0, 30).every((r) => r[i] === null || typeof r[i] === 'number')));
    const off = t.opts.offset;
    for (let r = 0; r < d.rows.length; r++) {
      const row = d.rows[r];
      h += `<tr><td class="rn">${off + r + 1}</td>`;
      for (let c = 0; c < d.columns.length; c++) {
        const v = row[c];
        if (v === null || v === undefined) { h += `<td class="nul" data-r="${r}" data-c="${c}">NULL</td>`; continue; }
        const s = typeof v === 'boolean' ? (v ? 'true' : 'false') : String(v);
        const shown = s.length > 300 ? s.slice(0, 300) + '…' : s;
        h += `<td${numCol[c] ? ' class="num"' : ''} data-r="${r}" data-c="${c}">${esc(shown.replace(/\r?\n/g, ' ↵ '))}</td>`;
      }
      h += '</tr>';
    }
    grid.innerHTML = h + '</tbody>';
    const start = d.total ? off + 1 : 0;
    $('range').textContent = `${fmt(start)}–${fmt(off + d.rows.length)} of ${fmt(d.total)}`;
  }

  function dbOverview(t) {
    const s = S.sources.get(t.sourceId);
    const d = s && s.dbs && s.dbs.get(t.db);
    if (!d || !d.tables) return null;
    const f = (t.opts.filter || '').trim().toLowerCase();
    let list = d.tables.filter((tb) => !f || tb.name.toLowerCase().includes(f));
    if (t.opts.sort) {
      const k = { table: 'name', type: 'type', rows: 'rows' }[t.opts.sort];
      const m = t.opts.dir === 'desc' ? -1 : 1;
      list = list.slice().sort((a, b) => {
        const x = a[k], y = b[k];
        if (x === y) return 0;
        if (x === null || x === undefined) return -1 * m;
        if (y === null || y === undefined) return 1 * m;
        return (typeof x === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true })) * m;
      });
    }
    const page = list.slice(t.opts.offset, t.opts.offset + t.opts.limit);
    return {
      columns: ['table', 'type', 'rows'],
      types: ['', '', d.tables.some((x) => x.approx) ? 'estimated' : ''],
      numeric: [false, false, true],
      rows: page.map((x) => [x.name, x.type, x.rows === null ? null : (x.approx ? '~' : '') + fmt(x.rows)]),
      refs: page.map((x) => ({ ref: x.ref, name: x.name })),
      total: list.length,
    };
  }

  async function loadPage(t) {
    if (t.kind === 'db') {
      t.data = dbOverview(t);
      t.message = t.data ? '' : 'Loading tables…';
      if (t.id === S.active) renderGrid(t);
      return;
    }
    if (t.kind === 'query' && !t.resultId) { renderGrid(t); return; }
    const spec = t.kind === 'query' ? { type: 'result', resultId: t.resultId } : { type: 'table', sourceId: t.sourceId, db: t.db, ref: t.ref };
    const token = (t.req = (t.req || 0) + 1);
    const slow = setTimeout(() => { if (t.id === S.active && t.req === token) $('range').textContent = t.opts.filter ? 'Searching…' : 'Loading…'; }, 300);
    try {
      let data = await api.page(spec, { ...t.opts });
      if (t.req !== token) return; // a newer request replaced this one
      if (data.total > 0 && t.opts.offset >= data.total) {
        t.opts.offset = Math.max(0, Math.floor((data.total - 1) / t.opts.limit) * t.opts.limit);
        data = await api.page(spec, { ...t.opts });
        if (t.req !== token) return;
      }
      t.data = data;
    } catch (e) { if (t.req !== token) return; t.data = null; t.message = e.message; fail(e); } finally { clearTimeout(slow); }
    if (t.id === S.active) renderGrid(t);
  }

  function specOf(t) {
    return t.kind === 'query' ? (t.resultId ? { type: 'result', resultId: t.resultId } : null)
      : { type: 'table', sourceId: t.sourceId, db: t.db, ref: t.ref };
  }

  // ---------- query ----------
  async function runQuery() {
    const t = activeTab();
    if (!t || t.kind !== 'query') { openQueryTab(); return; }
    const ed = $('editor');
    const sel = ed.value.slice(ed.selectionStart, ed.selectionEnd).trim();
    const sql = (sel || ed.value).trim().replace(/;\s*$/, '');
    if (!sql) { toast('Write a query first.', true); return; }
    t.sql = ed.value;
    t.db = $('dbSelect').hidden ? t.db : $('dbSelect').value;
    $('btnRun').disabled = true;
    try {
      const r = await api.query(t.sourceId, t.db, sql);
      S.lastMs = r.ms;
      t.opts.offset = 0; t.opts.sort = null; t.opts.filter = '';
      $('filter').value = '';
      if (r.resultId) {
        t.resultId = r.resultId;
        t.message = '';
        await loadPage(t);
      } else {
        t.resultId = null; t.data = null;
        t.message = r.message || 'Done.';
        renderGrid(t);
        toast(r.message || 'Done.');
        // schema may have changed
        const s = S.sources.get(t.sourceId);
        if (s && s.dbs && s.dbs.get(t.db || 'main')) loadTables(t.sourceId, t.db || 'main');
      }
      updateStatus(r.note || '');
      if (r.truncated) toast(r.note);
    } catch (e) {
      t.data = null; t.resultId = null; t.message = e.message; renderGrid(t); fail(e);
    } finally { $('btnRun').disabled = false; }
  }

  // ---------- export ----------
  async function exportCurrent(format) {
    const t = activeTab();
    const spec = t && specOf(t);
    if (!spec) { toast('Open a table or run a query first.', true); return; }
    try {
      const r = await api.exportData(spec, { sort: t.opts.sort, dir: t.opts.dir, filter: t.opts.filter }, format, t.kind === 'query' ? 'query_result' : t.name);
      if (!r.canceled) toast(`Saved ${fmt(r.rows)} rows to ${r.file}`);
    } catch (e) { fail(e); }
  }

  async function exportAll() {
    const t = activeTab();
    if (!t || !t.sourceId) { toast('Open a table first, then export all tables of its database.', true); return; }
    const s = S.sources.get(t.sourceId);
    const db = t.db || 'main';
    const name = s.info.flat ? s.info.label.replace(/\.[^.]+$/, '') : db;
    toast('Exporting all tables…');
    try {
      const r = await api.exportAll(t.sourceId, db, name, 'xlsx');
      if (!r.canceled) toast(`Saved ${r.tables} sheet(s) to ${r.file}`);
    } catch (e) { fail(e); }
  }

  async function copyPage() {
    const t = activeTab();
    const spec = t && specOf(t);
    if (!spec) { toast('Nothing to copy yet.', true); return; }
    try {
      const r = await api.copyTSV(spec, t.opts);
      toast(`Copied ${fmt(r.rows)} rows. Paste into Excel or Google Sheets.`);
    } catch (e) { fail(e); }
  }

  // ---------- status ----------
  function updateStatus(note) {
    const t = activeTab();
    const s = t && S.sources.get(t.sourceId);
    $('stConn').textContent = s ? `${s.info.label} · ${s.info.version}` : `${S.sources.size} open`;
    $('stTime').textContent = S.lastMs !== null && t && t.kind === 'query' ? `Query ${S.lastMs} ms` : '';
    if (note !== undefined) $('stNote').textContent = note || '';
    else if (s && s.info.kind !== 'sqlite' && s.info.file) $('stNote').textContent = 'Viewing a temporary copy. Your file is not changed.';
    else if (s && s.info.kind === 'sqlite') $('stNote').textContent = 'Changes from queries are saved straight to the file';
    else $('stNote').textContent = '';
  }

  // ---------- connection dialog ----------
  const PRESETS = {
    mysql: [
      ['XAMPP / Laragon / WAMP', { host: '127.0.0.1', port: 3306, user: 'root', password: '' }],
      ['MAMP', { host: '127.0.0.1', port: 8889, user: 'root', password: 'root' }],
      ['Docker', { host: '127.0.0.1', port: 3306, user: 'root' }],
    ],
    postgres: [
      ['Local PostgreSQL', { host: '127.0.0.1', port: 5432, user: 'postgres' }],
      ['Laragon PostgreSQL', { host: '127.0.0.1', port: 5432, user: 'postgres', password: '' }],
    ],
  };
  let dlg = { type: 'mysql', editing: null };

  function setConnType(type) {
    dlg.type = type;
    document.querySelectorAll('#connType button').forEach((b) => b.classList.toggle('on', b.dataset.t === type));
    const server = type === 'mysql' || type === 'postgres';
    $('serverFields').hidden = !server;
    $('fileFields').hidden = server;
    $('btnTest').hidden = !server;
    $('btnConnect').hidden = !server;
    $('connMsg').textContent = '';
    if (server) {
      const port = $('fPort');
      if (type === 'postgres' && (port.value === '3306' || port.value === '8889')) { port.value = '5432'; if ($('fUser').value === 'root') $('fUser').value = 'postgres'; }
      if (type === 'mysql' && port.value === '5432') { port.value = '3306'; if ($('fUser').value === 'postgres') $('fUser').value = 'root'; }
      $('sysWrap').hidden = type !== 'mysql';
      $('presets').innerHTML = PRESETS[type].map(([n], i) => `<button type="button" data-p="${i}">${esc(n)}</button>`).join('');
      $('fName').placeholder = type === 'mysql' ? 'Laragon MySQL' : 'Local Postgres';
    } else {
      $('fileHelp').textContent = type === 'file'
        ? 'Open a SQLite 3 database (.db, .sqlite, .sqlite3, .db3). It works offline, with no server needed.'
        : 'Open a .sql dump from MySQL, PostgreSQL or SQLite. Its tables show straight away, without creating a database. CSV and XLSX files open the same way.';
    }
  }

  function openConnDialog(edit, type) {
    dlg.editing = edit || null;
    $('connTitle').textContent = edit ? 'Edit connection' : 'New connection';
    const c = edit || {};
    $('fName').value = c.name || '';
    $('fHost').value = c.host || '127.0.0.1';
    $('fPort').value = c.port || (c.type === 'postgres' || type === 'postgres' ? 5432 : 3306);
    $('fUser').value = c.user || (c.type === 'postgres' || type === 'postgres' ? 'postgres' : 'root');
    $('fPass').value = '';
    $('fPass').placeholder = edit && edit.hasPassword ? 'unchanged' : 'empty';
    $('fDb').value = c.database || '';
    $('fSSL').checked = !!c.ssl;
    $('fSys').checked = !!c.showSystem;
    setConnType(c.type || type || 'mysql');
    $('connDlg').hidden = false;
    setTimeout(() => (dlg.type === 'mysql' || dlg.type === 'postgres' ? $('fHost') : $('btnPickFile')).focus(), 30);
  }
  const closeConnDialog = () => { $('connDlg').hidden = true; };

  function formConfig() {
    const ed = dlg.editing;
    const pw = $('fPass').value;
    return {
      id: ed ? ed.id : undefined,
      type: dlg.type,
      name: $('fName').value.trim() || `${dlg.type === 'postgres' ? 'PostgreSQL' : 'MySQL'} ${$('fHost').value.trim()}:${$('fPort').value.trim()}`,
      host: $('fHost').value.trim() || '127.0.0.1',
      port: Number($('fPort').value) || (dlg.type === 'postgres' ? 5432 : 3306),
      user: $('fUser').value.trim(),
      password: pw,
      keepPassword: !!(ed && ed.hasPassword && pw === ''),
      database: $('fDb').value.trim(),
      ssl: $('fSSL').checked,
      showSystem: $('fSys').checked,
      allDatabases: dlg.type === 'postgres' && !$('fDb').value.trim(),
    };
  }

  function setMsg(text, ok) { const m = $('connMsg'); m.textContent = text; m.className = 'msg ' + (ok ? 'ok' : 'err'); }

  async function testConn() {
    setMsg('Testing…', true);
    try { const r = await api.connTest(formConfig()); setMsg(`Connected · ${r.version}`, true); } catch (e) { setMsg(e.message, false); }
  }

  async function saveAndConnect(ev) {
    ev.preventDefault();
    if (dlg.type !== 'mysql' && dlg.type !== 'postgres') return;
    const cfg = formConfig();
    if (!cfg.user) { setMsg('Enter a user name.', false); return; }
    setMsg('Connecting…', true);
    try {
      const id = await api.savedSave(cfg);
      await refreshSaved();
      const existing = S.savedToSource.get(id);
      if (existing) await disconnect(existing);
      const info = await api.connOpen({ savedId: id });
      addSource(info);
      closeConnDialog();
      await loadDbs(info.id);
      toast(`Connected to ${info.label} · ${info.version}`);
    } catch (e) { setMsg(e.message, false); }
  }

  // ---------- cell viewer ----------
  function showCell(td) {
    const t = activeTab();
    if (!t || !t.data) return;
    const r = Number(td.dataset.r), c = Number(td.dataset.c);
    let v = t.data.rows[r][c];
    let text = v === null || v === undefined ? 'NULL' : String(v);
    if (typeof v === 'string' && /^[\[{]/.test(v.trim())) { try { text = JSON.stringify(JSON.parse(v), null, 2); } catch { /* not json */ } }
    $('cellTitle').textContent = t.data.columns[c];
    $('cellBody').textContent = text;
    $('cellMeta').textContent = `Row ${t.opts.offset + r + 1}${t.data.types && t.data.types[c] ? ' · ' + t.data.types[c] : ''} · ${text.length.toLocaleString()} characters`;
    $('cellDlg').hidden = false;
    $('cellClose').focus();
  }

  // ---------- events ----------
  let tsTimer = null;
  $('tableSearch').addEventListener('input', () => {
    clearTimeout(tsTimer);
    tsTimer = setTimeout(() => {
      S.tableFilter = $('tableSearch').value.trim().toLowerCase();
      renderTree();
      if (S.tableFilter) loadAllTablesForSearch();
    }, 150);
  });
  $('tableSearch').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { $('tableSearch').value = ''; S.tableFilter = ''; renderTree(); }
    if (e.key === 'Enter') { const first = document.querySelector('#sidebar .node[data-kind="table"]'); if (first) first.click(); }
  });
  $('treeServers').addEventListener('click', sidebarClick);
  $('treeFiles').addEventListener('click', sidebarClick);
  $('recent').addEventListener('click', sidebarClick);
  $('treeServers').addEventListener('contextmenu', sidebarContext);
  $('sidebar').addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.classList.contains('node')) e.target.click(); });

  $('tabs').addEventListener('click', (e) => {
    const c = e.target.closest('[data-close]');
    if (c) { closeTab(c.dataset.close); return; }
    const tab = e.target.closest('.tab');
    if (tab) {
      const cur = activeTab();
      if (cur && cur.kind === 'query') cur.sql = $('editor').value;
      S.active = tab.dataset.id; renderTabs(); renderTree(); showActive();
    }
  });
  $('tabs').addEventListener('auxclick', (e) => { const tab = e.target.closest('.tab'); if (tab && e.button === 1) closeTab(tab.dataset.id); });

  $('btnNewConn').addEventListener('click', () => openConnDialog());
  $('btnOpenFile').addEventListener('click', openFiles);
  $('btnNewQuery').addEventListener('click', () => { const cur = activeTab(); if (cur && cur.kind === 'query') cur.sql = $('editor').value; openQueryTab(); });
  $('btnRun').addEventListener('click', runQuery);
  $('btnCSV').addEventListener('click', () => exportCurrent('csv'));
  $('btnXLSX').addEventListener('click', () => exportCurrent('xlsx'));
  $('btnAll').addEventListener('click', exportAll);
  $('btnCopy').addEventListener('click', copyPage);
  document.querySelectorAll('.welcome .card').forEach((b) => b.addEventListener('click', () => {
    const a = b.dataset.act;
    if (a === 'file') openFiles(); else openConnDialog(null, a);
  }));

  $('editor').addEventListener('input', () => { const t = activeTab(); if (t && t.kind === 'query') t.sql = $('editor').value; });
  $('editor').addEventListener('keydown', (e) => {
    if (e.key === 'Tab' && !e.shiftKey) {
      e.preventDefault();
      const ed = e.target, s = ed.selectionStart;
      ed.setRangeText('  ', s, ed.selectionEnd, 'end');
    }
  });
  $('dbSelect').addEventListener('change', () => { const t = activeTab(); if (t) { t.db = $('dbSelect').value; renderTabs(); } });

  let filterTimer = null;
  $('filter').addEventListener('input', () => {
    clearTimeout(filterTimer);
    filterTimer = setTimeout(() => {
      const t = activeTab(); if (!t) return;
      t.opts.filter = $('filter').value; t.opts.offset = 0; loadPage(t);
    }, 250);
  });
  $('pageSize').addEventListener('change', () => { const t = activeTab(); if (!t) return; t.opts.limit = Number($('pageSize').value); t.opts.offset = 0; loadPage(t); });
  const go = (fn) => () => {
    const t = activeTab(); if (!t || !t.data) return;
    const last = Math.max(0, Math.floor((t.data.total - 1) / t.opts.limit) * t.opts.limit);
    const next = Math.min(last, Math.max(0, fn(t.opts.offset, t.opts.limit, last)));
    if (next !== t.opts.offset) { t.opts.offset = next; loadPage(t); $('gridWrap').scrollTop = 0; }
  };
  $('pFirst').addEventListener('click', go(() => 0));
  $('pPrev').addEventListener('click', go((o, l) => o - l));
  $('pNext').addEventListener('click', go((o, l) => o + l));
  $('pLast').addEventListener('click', go((_o, _l, last) => last));

  $('grid').addEventListener('click', (e) => {
    const th = e.target.closest('thead th[data-col]');
    if (th) {
      const t = activeTab(); if (!t) return;
      const col = th.dataset.col;
      if (t.opts.sort !== col) { t.opts.sort = col; t.opts.dir = 'asc'; }
      else if (t.opts.dir === 'asc') t.opts.dir = 'desc';
      else { t.opts.sort = null; t.opts.dir = 'asc'; }
      t.opts.offset = 0;
      loadPage(t);
      return;
    }
    const td = e.target.closest('td[data-r]');
    document.querySelectorAll('.grid td.sel').forEach((x) => x.classList.remove('sel'));
    if (td) td.classList.add('sel');
  });
  $('grid').addEventListener('dblclick', (e) => {
    const td = e.target.closest('td[data-r]');
    if (!td) return;
    const t = activeTab();
    if (t && t.kind === 'db' && t.data && t.data.refs) {
      const r = t.data.refs[Number(td.dataset.r)];
      if (r) openTableTab(t.sourceId, t.db, r.ref, r.name);
      return;
    }
    showCell(td);
  });
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c' && document.activeElement === document.body) {
      const td = document.querySelector('.grid td.sel');
      const t = activeTab();
      if (td && t && t.data) {
        const v = t.data.rows[td.dataset.r][td.dataset.c];
        navigator.clipboard.writeText(v === null || v === undefined ? '' : String(v)).then(() => toast('Cell copied'), () => {});
      }
    }
    if (e.key === 'Escape') { if (!$('cellDlg').hidden) $('cellDlg').hidden = true; else if (!$('connDlg').hidden) closeConnDialog(); }
  });

  $('cellClose').addEventListener('click', () => { $('cellDlg').hidden = true; });
  $('cellCopy').addEventListener('click', () => navigator.clipboard.writeText($('cellBody').textContent).then(() => toast('Copied'), fail));
  $('cellDlg').addEventListener('click', (e) => { if (e.target.id === 'cellDlg') $('cellDlg').hidden = true; });

  $('connType').addEventListener('click', (e) => { const b = e.target.closest('button[data-t]'); if (b) setConnType(b.dataset.t); });
  $('presets').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-p]'); if (!b) return;
    const p = PRESETS[dlg.type][Number(b.dataset.p)][1];
    $('fHost').value = p.host; $('fPort').value = p.port; $('fUser').value = p.user;
    if ('password' in p) $('fPass').value = p.password;
    if (!$('fName').value) $('fName').value = b.textContent.split(' / ')[0] + (dlg.type === 'mysql' ? ' MySQL' : '');
  });
  $('btnPickFile').addEventListener('click', openFiles);
  $('btnCancel').addEventListener('click', closeConnDialog);
  $('btnTest').addEventListener('click', testConn);
  $('connForm').addEventListener('submit', saveAndConnect);
  $('connDlg').addEventListener('click', (e) => { if (e.target.id === 'connDlg') closeConnDialog(); });

  // sidebar resize
  {
    const rz = $('resizer'), sb = $('sidebar');
    let startX = 0, startW = 0;
    const move = (e) => { sb.style.width = Math.min(520, Math.max(160, startW + e.clientX - startX)) + 'px'; };
    const up = () => { document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up); };
    rz.addEventListener('mousedown', (e) => { startX = e.clientX; startW = sb.offsetWidth; document.addEventListener('mousemove', move); document.addEventListener('mouseup', up); e.preventDefault(); });
  }

  // drag and drop files
  let dragDepth = 0;
  document.addEventListener('dragenter', (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) { dragDepth++; document.body.classList.add('dragging'); } });
  document.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) document.body.classList.remove('dragging'); });
  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0; document.body.classList.remove('dragging');
    const paths = [...(e.dataTransfer.files || [])].map((f) => api.pathForFile(f)).filter(Boolean);
    if (paths.length) openPaths(paths);
  });

  // menu commands from the main process
  // theme: System / Light / Dark, saved between runs
  api.getSettings().then((st) => { $('themeSelect').value = st.theme || 'system'; }).catch(() => {});
  $('themeSelect').addEventListener('change', () => { api.setTheme($('themeSelect').value).catch(fail); });

  api.onMenu((cmd) => {
    if (cmd.startsWith('open-path:')) { openPaths([cmd.slice(10)]); return; }
    if (cmd.startsWith('theme:')) { $('themeSelect').value = cmd.slice(6); return; }
    switch (cmd) {
      case 'new-connection': openConnDialog(); break;
      case 'open-file': openFiles(); break;
      case 'export-csv': exportCurrent('csv'); break;
      case 'export-xlsx': exportCurrent('xlsx'); break;
      case 'export-all': exportAll(); break;
      case 'run': runQuery(); break;
      case 'new-query': openQueryTab(); break;
      case 'close-tab': if (S.active) closeTab(S.active); break;
      default: break;
    }
  });

  refreshSaved().catch(fail);
  showActive();
}
