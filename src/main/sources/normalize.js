'use strict';
/** Turns driver values into plain values the grid and exporters can show. */
function normalizeValue(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'bigint') return Number.isSafeInteger(Number(v)) ? Number(v) : v.toString();
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString().replace('T', ' ').replace(/\.000Z$|Z$/, '');
  if (Buffer.isBuffer(v) || v instanceof Uint8Array) {
    const b = Buffer.from(v);
    if (b.length <= 64) return '0x' + b.toString('hex').toUpperCase();
    return `(binary ${b.length} bytes)`;
  }
  if (typeof v === 'object') {
    try { return JSON.stringify(v); } catch { return String(v); }
  }
  return v;
}

const normalizeRows = (rows) => rows.map((r) => r.map(normalizeValue));

module.exports = { normalizeValue, normalizeRows };
