'use strict';
const { app, BrowserWindow, ipcMain, dialog, Menu, clipboard, shell, nativeTheme } = require('electron');
const fs = require('fs');
const path = require('path');
const store = require('./store');
const { MySQLSource } = require('./sources/mysql');
const { PostgresSource } = require('./sources/postgres');
const { SQLiteSource } = require('./sources/sqlite');
const { FileTablesSource, cleanTempDir } = require('./sources/filetables');
const { MemTable } = require('./sources/memtable');
const { writeCSV, writeXLSX, toTSV } = require('./export');

const tempDir = () => path.join(app.getPath('temp'), 'sql-sheet');
const imports = new Map(); // importId -> { canceled }

let win = null;
const sources = new Map(); // id -> source
const results = new Map(); // id -> MemTable (query results)
let seq = 0;
const newId = (p) => `${p}${++seq}`;

// ---------- helpers ----------

function friendlyError(err, cfg) {
  const code = err && err.code;
  const where = cfg ? `${cfg.host || '127.0.0.1'}:${cfg.port || (cfg.type === 'postgres' ? 5432 : 3306)}` : '';
  if (code === 'ECONNREFUSED') {
    return cfg && cfg.type === 'postgres'
      ? `Can't reach PostgreSQL at ${where}. Check that the Postgres server is running.`
      : `Can't reach MySQL at ${where}. Check that MySQL is started in XAMPP, Laragon or your server.`;
  }
  if (code === 'ETIMEDOUT' || code === 'ENOTFOUND') return `Can't reach ${where}. Check the host name and your network.`;
  if (code === 'ER_ACCESS_DENIED_ERROR' || code === '28P01') return 'Wrong user name or password.';
  if (code === 'ER_BAD_DB_ERROR' || code === '3D000') return 'That database does not exist on the server.';
  return (err && err.message) || String(err);
}

function handle(channel, fn) {
  ipcMain.handle(channel, async (_e, ...args) => {
    try { return await fn(...args); } catch (err) {
      const cfg = err && err.cfgForMsg ? err.cfgForMsg : (args[0] && args[0].type ? args[0] : null);
      return { __error: friendlyError(err, cfg) };
    }
  });
}

function makeSource(cfg) {
  switch (cfg.type) {
    case 'mysql': return new MySQLSource(cfg);
    case 'postgres': return new PostgresSource(cfg);
    case 'sqlite': return new SQLiteSource(cfg);
    case 'sqlfile': case 'csv': case 'xlsx': return new FileTablesSource({ ...cfg, kind: cfg.type, tempDir: tempDir() });
    default: throw new Error('Unknown connection type: ' + cfg.type);
  }
}

function describe(id, src, cfg) {
  return {
    id, kind: src.kind, flat: !!src.flat, version: src.version, note: src.note || '',
    label: cfg.name || (cfg.file ? path.basename(cfg.file) : `${cfg.user || ''}@${cfg.host || '127.0.0.1'}`),
    file: cfg.file || null,
    savedId: cfg.id || null,
  };
}

const SQLITE_EXT = new Set(['.db', '.sqlite', '.sqlite3', '.db3', '.s3db', '.sl3', '.db2']);

function detectFileType(file) {
  const fd = fs.openSync(file, 'r');
  const head = Buffer.alloc(16);
  fs.readSync(fd, head, 0, 16, 0);
  fs.closeSync(fd);
  if (head.toString('latin1') === 'SQLite format 3\u0000') return 'sqlite';
  const ext = path.extname(file).toLowerCase();
  if (head[0] === 0x50 && head[1] === 0x4b && (ext === '.xlsx' || ext === '.xlsm')) return 'xlsx';
  if (ext === '.sql' || ext === '.dump' || ext === '.pgsql' || ext === '.mysql') return 'sqlfile';
  if (ext === '.csv' || ext === '.tsv' || ext === '.txt') return 'csv';
  if (SQLITE_EXT.has(ext)) return 'sqlite';
  if (ext === '.xls') throw new Error('Old .xls files are not supported. Save it as .xlsx in Excel first.');
  throw new Error('Unsupported file type: ' + (ext || 'no extension'));
}

function resolveSpec(spec) {
  if (spec.type === 'result') {
    const r = results.get(spec.resultId);
    if (!r) throw new Error('This result has expired. Run the query again.');
    return { kind: 'result', table: r };
  }
  const src = sources.get(spec.sourceId);
  if (!src) throw new Error('This connection is closed.');
  return { kind: 'table', src };
}

/** { columns, batches } for any table or query result, read in pieces. */
async function exportOf(spec, opts) {
  const r = resolveSpec(spec);
  if (r.kind === 'result') return r.table.exportRows(opts);
  return r.src.exportRows(spec.db, spec.ref, opts);
}

const safeName = (s) => String(s || 'export').replace(/[^\p{L}\p{N} ._-]+/gu, '_').replace(/^_+|_+$/g, '').slice(0, 80) || 'export';

// ---------- IPC ----------

const THEMES = ['system', 'light', 'dark'];

/** Light, dark, or follow Windows. Saved, and applied to every window at once. */
function applyTheme(theme, save) {
  if (!THEMES.includes(theme)) theme = 'system';
  nativeTheme.themeSource = theme;
  if (save) store.setSetting('theme', theme);
  buildMenu();
  if (win) {
    win.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#15171a' : '#f6f7f9');
    win.webContents.send('menu', 'theme:' + theme);
  }
  return theme;
}

handle('settings:get', async () => ({ theme: store.getSetting('theme', 'system') }));
handle('settings:theme', async (theme) => applyTheme(theme, true));

handle('saved:list', async () => store.list());
handle('saved:save', async (cfg) => store.save(cfg));
handle('saved:remove', async (id) => { store.remove(id); return true; });

handle('conn:test', async (cfg) => {
  const full = cfg.keepPassword && cfg.id ? { ...cfg, password: (store.get(cfg.id) || {}).password } : cfg;
  const src = makeSource(full);
  try { await src.open(); return { version: src.version }; } finally { await src.close(); }
});

handle('conn:open', async (arg) => {
  const cfg = arg.savedId ? store.get(arg.savedId) : arg;
  if (!cfg) throw new Error('Saved connection not found.');
  const src = makeSource(cfg);
  try { await src.open(); } catch (e) { await src.close().catch(() => {}); throw Object.assign(e, { cfgForMsg: cfg }); }
  const id = newId('s');
  sources.set(id, src);
  return describe(id, src, cfg);
});

handle('file:openDialog', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Open a database or data file',
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: 'All supported', extensions: ['db', 'sqlite', 'sqlite3', 'db3', 's3db', 'sl3', 'sql', 'dump', 'csv', 'tsv', 'txt', 'xlsx', 'xlsm'] },
      { name: 'SQLite 3 database', extensions: ['db', 'sqlite', 'sqlite3', 'db3', 's3db', 'sl3'] },
      { name: 'SQL dump file', extensions: ['sql', 'dump'] },
      { name: 'CSV / TSV', extensions: ['csv', 'tsv', 'txt'] },
      { name: 'Excel workbook', extensions: ['xlsx', 'xlsm'] },
      { name: 'All files', extensions: ['*'] },
    ],
  });
  return r.canceled ? [] : r.filePaths;
});

handle('file:open', async (file, importId) => {
  const type = detectFileType(file);
  const cfg = { type, file, name: path.basename(file) };
  const src = makeSource(cfg);
  const job = { canceled: false };
  if (importId) imports.set(importId, job);
  try {
    await src.open({
      isCanceled: () => job.canceled,
      onProgress: (p) => { if (win && importId) win.webContents.send('progress', { importId, file, ...p }); },
    });
  } catch (e) {
    await src.close().catch(() => {});
    throw e;
  } finally {
    imports.delete(importId);
  }
  const id = newId('s');
  sources.set(id, src);
  store.addRecent({ file, type });
  return describe(id, src, cfg);
});

handle('file:cancel', async (importId) => {
  const j = imports.get(importId);
  if (j) j.canceled = true;
  return true;
});

handle('source:close', async (id) => {
  const s = sources.get(id);
  if (s) { await s.close().catch(() => {}); sources.delete(id); }
  return true;
});

handle('source:databases', async (id) => resolveSpec({ sourceId: id }).src.listDatabases());
handle('source:tables', async (id, db) => resolveSpec({ sourceId: id }).src.listTables(db));

handle('data:page', async (spec, opts) => {
  const r = resolveSpec(spec);
  if (r.kind === 'result') return r.table.page(opts);
  return r.src.page(spec.db, spec.ref, opts);
});

handle('data:query', async (sourceId, db, sql) => {
  const src = resolveSpec({ sourceId }).src;
  const t0 = Date.now();
  const r = await src.query(db, sql);
  const ms = Date.now() - t0;
  if (!r.columns) return { resultId: null, message: r.message, note: r.note, ms };
  const id = newId('r');
  results.set(id, new MemTable(r.columns, r.rows));
  while (results.size > 10) results.delete(results.keys().next().value);
  const note = r.truncated
    ? `Showing the first ${r.rows.length.toLocaleString()} rows. Add a LIMIT or WHERE, or export the table itself for every row.`
    : r.note;
  return { resultId: id, columns: r.columns, total: r.rows.length, note, ms, truncated: !!r.truncated };
});

handle('data:export', async (spec, opts, format, name) => {
  const ext = format === 'csv' ? 'csv' : 'xlsx';
  const r = await dialog.showSaveDialog(win, {
    title: `Export as ${ext.toUpperCase()}`,
    defaultPath: `${safeName(name)}.${ext}`,
    filters: [ext === 'csv' ? { name: 'CSV', extensions: ['csv'] } : { name: 'Excel workbook', extensions: ['xlsx'] }],
  });
  if (r.canceled || !r.filePath) return { canceled: true };
  const data = await exportOf(spec, opts);
  const rows = ext === 'csv'
    ? await writeCSV(r.filePath, data.columns, data.batches)
    : await writeXLSX(r.filePath, [{ name: safeName(name), columns: data.columns, rows: data.batches }]);
  return { file: r.filePath, rows };
});

handle('data:exportAll', async (sourceId, db, name, format) => {
  const src = resolveSpec({ sourceId }).src;
  const tables = (await src.listTables(db)).filter((t) => t.type !== 'view' || format === 'xlsx');
  if (!tables.length) throw new Error('There are no tables to export.');
  if (format === 'csv') {
    const r = await dialog.showOpenDialog(win, { title: 'Choose a folder for the CSV files', properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths[0]) return { canceled: true };
    const dir = r.filePaths[0];
    for (const t of tables) {
      const d = await src.exportRows(db, t.ref);
      await writeCSV(path.join(dir, `${safeName(t.name)}.csv`), d.columns, d.batches);
    }
    return { file: dir, tables: tables.length };
  }
  const r = await dialog.showSaveDialog(win, {
    title: 'Export all tables to one workbook',
    defaultPath: `${safeName(name)}.xlsx`,
    filters: [{ name: 'Excel workbook', extensions: ['xlsx'] }],
  });
  if (r.canceled || !r.filePath) return { canceled: true };
  await writeXLSX(r.filePath, async function* gen() {
    for (const t of tables) {
      const d = await src.exportRows(db, t.ref);
      yield { name: t.name, columns: d.columns, rows: d.batches };
    }
  });
  return { file: r.filePath, tables: tables.length };
});

handle('data:copy', async (spec, opts) => {
  const r = resolveSpec(spec);
  const data = r.kind === 'result' ? r.table.page(opts) : await r.src.page(spec.db, spec.ref, opts);
  clipboard.writeText(toTSV(data.columns, data.rows));
  return { rows: data.rows.length };
});

// ---------- window ----------

function sendMenu(cmd) { if (win) win.webContents.send('menu', cmd); }

function buildMenu() {
  const isMac = process.platform === 'darwin';
  const tpl = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'New connection…', accelerator: 'CmdOrCtrl+N', click: () => sendMenu('new-connection') },
        { label: 'Open file…', accelerator: 'CmdOrCtrl+O', click: () => sendMenu('open-file') },
        { type: 'separator' },
        { label: 'Export current view as CSV…', accelerator: 'CmdOrCtrl+Shift+C', click: () => sendMenu('export-csv') },
        { label: 'Export current view as XLSX…', accelerator: 'CmdOrCtrl+Shift+X', click: () => sendMenu('export-xlsx') },
        { label: 'Export all tables as XLSX…', click: () => sendMenu('export-all') },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    { role: 'editMenu' },
    {
      label: 'Query',
      submenu: [
        { label: 'Run query', accelerator: 'CmdOrCtrl+Enter', click: () => sendMenu('run') },
        { label: 'New query tab', accelerator: 'CmdOrCtrl+T', click: () => sendMenu('new-query') },
        { label: 'Close tab', accelerator: 'CmdOrCtrl+W', click: () => sendMenu('close-tab') },
      ],
    },
    {
      label: 'View',
      submenu: [
        {
          label: 'Theme',
          submenu: [
            { label: 'System (follow Windows)', type: 'radio', checked: nativeTheme.themeSource === 'system', click: () => applyTheme('system', true) },
            { label: 'Light', type: 'radio', checked: nativeTheme.themeSource === 'light', click: () => applyTheme('light', true) },
            { label: 'Dark', type: 'radio', checked: nativeTheme.themeSource === 'dark', click: () => applyTheme('dark', true) },
          ],
        },
        { type: 'separator' },
        { role: 'reload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      role: 'help',
      submenu: [{ label: 'Project page', click: () => shell.openExternal('https://github.com/ANIK-01/sql-sheet') }],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(tpl));
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 760,
    minHeight: 480,
    title: 'SQL Sheet',
    icon: path.join(__dirname, '..', 'renderer', 'assets', 'icon.png'),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#15171a' : '#f6f7f9',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  // a file passed on the command line (e.g. "Open with SQL Sheet")
  const OPENABLE = /\.(db|sqlite|sqlite3|db3|s3db|sl3|sql|dump|csv|tsv|xlsx|xlsm)$/i;
  const arg = process.argv.slice(1).find((a) => OPENABLE.test(a) && fs.existsSync(a) && fs.statSync(a).isFile());
  if (arg) win.webContents.once('did-finish-load', () => win.webContents.send('menu', 'open-path:' + path.resolve(arg)));
}

app.whenReady().then(() => {
  cleanTempDir(tempDir());
  nativeTheme.themeSource = THEMES.includes(store.getSetting('theme')) ? store.getSetting('theme') : 'system';
  buildMenu();
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

let quitting = false;
app.on('before-quit', (e) => {
  // close files first so temporary copies are deleted
  if (quitting || !sources.size) return;
  e.preventDefault();
  quitting = true;
  for (const j of imports.values()) j.canceled = true;
  Promise.all([...sources.values()].map((s) => s.close().catch(() => {}))).finally(() => { sources.clear(); app.quit(); });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
