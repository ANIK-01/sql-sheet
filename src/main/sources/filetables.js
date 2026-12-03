'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { SQLiteSource } = require('./sqlite');
const { importFile } = require('../import');

/**
 * A .sql dump, CSV/TSV or XLSX file, opened with no database server.
 * The file is read once, in pieces, into a temporary SQLite file on disk, so even multi-GB files
 * open without running out of memory. Browsing, sorting, filtering and SQL all run on that copy.
 * The original file is never changed, and the copy is deleted when the file is closed.
 */
class FileTablesSource extends SQLiteSource {
  constructor(cfg) {
    const { dir, owned } = pickTempDir(cfg);
    const tmp = path.join(dir, `${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}.sqlite`);
    super({ ...cfg, file: tmp, temp: true, tempDirOwned: owned, label: path.basename(cfg.file) });
    this.origin = cfg.file;
    this.kind = cfg.kind; // 'sqlfile' | 'csv' | 'xlsx'
    this.note = '';
  }

  async open({ onProgress, isCanceled } = {}) {
    const r = await importFile({ file: this.origin, kind: this.kind, dbPath: this.cfg.file, onProgress, isCanceled });
    await super.open();
    this.version = r.version;
    this.note = r.note;
  }

  async query(db, sql, cap) {
    const r = await super.query(db, sql, cap);
    r.note = 'Ran on a temporary copy. Your file is not changed.';
    return r;
  }
}

const gb = (n) => (n / 1e9).toFixed(1) + ' GB';

function freeSpace(dir) {
  try { const s = fs.statfsSync(dir); return Number(s.bavail) * Number(s.bsize); } catch { return Infinity; }
}

/**
 * The copy needs about as much space as the file (more for .xlsx, which is compressed).
 * Use the system temp folder if it has room, otherwise a hidden folder next to the file
 * (usually a bigger data drive). Fails early with a clear message instead of filling the disk.
 */
function pickTempDir(cfg) {
  const size = fs.statSync(cfg.file).size;
  const need = size * (cfg.kind === 'xlsx' ? 8 : 1.3) + 200e6;
  const sys = cfg.tempDir || path.join(os.tmpdir(), 'sql-sheet');
  const beside = path.join(path.dirname(cfg.file), '.sql-sheet-temp');
  const sysRoot = path.parse(path.resolve(sys)).root;
  const besideRoot = path.parse(path.resolve(beside)).root;
  fs.mkdirSync(sys, { recursive: true });
  if (freeSpace(sys) >= need) return { dir: sys, owned: false };
  if (besideRoot !== sysRoot && freeSpace(path.dirname(cfg.file)) >= need) {
    try { fs.mkdirSync(beside, { recursive: true }); return { dir: beside, owned: true }; } catch { /* read-only folder */ }
  }
  throw new Error(`Not enough free disk space to open this ${gb(size)} file. It needs about ${gb(need)} free for a temporary copy `
    + `(on ${sysRoot} or ${besideRoot}). Free up some space and try again.`);
}

/** Deletes temporary copies left behind by a crash or forced quit. */
function cleanTempDir(dir) {
  try {
    for (const f of fs.readdirSync(dir)) {
      if (/\.sqlite(-wal|-shm|-journal)?$/.test(f)) { try { fs.unlinkSync(path.join(dir, f)); } catch { /* in use */ } }
    }
  } catch { /* no folder yet */ }
}

module.exports = { FileTablesSource, cleanTempDir };
