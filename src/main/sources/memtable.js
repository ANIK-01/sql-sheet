'use strict';
/** In-memory rows with sort, filter and paging. Used for .sql dumps and query results. */

function cmp(a, b) {
  if (a === b) return 0;
  if (a === null || a === undefined) return -1;
  if (b === null || b === undefined) return 1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  const na = Number(a), nb = Number(b);
  if (a !== '' && b !== '' && !Number.isNaN(na) && !Number.isNaN(nb)) return na - nb;
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
}

class MemTable {
  constructor(columns, rows, types) {
    this.columns = columns;
    this.types = types || columns.map(() => '');
    this.rows = rows;
    this._cacheKey = null;
    this._view = rows;
  }

  view({ sort = null, dir = 'asc', filter = '' } = {}) {
    const key = `${sort}|${dir}|${filter}`;
    if (key === this._cacheKey) return this._view;
    let v = this.rows;
    const f = (filter || '').trim().toLowerCase();
    if (f) v = v.filter((r) => r.some((c) => c !== null && c !== undefined && String(c).toLowerCase().includes(f)));
    if (sort !== null && sort !== undefined && sort !== '') {
      const k = typeof sort === 'number' ? sort : this.columns.indexOf(sort);
      if (k >= 0) {
        const m = dir === 'desc' ? -1 : 1;
        v = v.slice().sort((a, b) => m * cmp(a[k], b[k]));
      }
    }
    this._cacheKey = key;
    this._view = v;
    return v;
  }

  page({ offset = 0, limit = 100, ...opts } = {}) {
    const v = this.view(opts);
    return { columns: this.columns, types: this.types, rows: v.slice(offset, offset + limit), total: v.length };
  }

  all(opts) {
    return { columns: this.columns, rows: this.view(opts || {}) };
  }

  async exportRows(opts) {
    return { columns: this.columns, batches: this.view(opts || {}) };
  }
}

module.exports = { MemTable };
