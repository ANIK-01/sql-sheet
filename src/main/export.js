'use strict';
const fs = require('fs');
const ExcelJS = require('exceljs');

function csvCell(v) {
  if (v === null || v === undefined) return '';
  const s = typeof v === 'string' ? v : String(v);
  return /[",\r\n;]/.test(s) || /^\s|\s$/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

/** Accepts an array of rows or an async iterable of row batches. */
async function* asBatches(rows) {
  if (Array.isArray(rows)) { for (let i = 0; i < rows.length; i += 5000) yield rows.slice(i, i + 5000); return; }
  for await (const b of rows) yield b;
}

/** Writes UTF-8 CSV with a BOM so Excel shows accents and non-English text correctly. Streams, so size doesn't matter. */
async function writeCSV(file, columns, rows) {
  const out = fs.createWriteStream(file, { encoding: 'utf8' });
  const done = new Promise((res, rej) => { out.on('finish', res); out.on('error', rej); });
  const write = (s) => (out.write(s) ? Promise.resolve() : new Promise((r) => out.once('drain', r)));
  let count = 0;
  try {
    await write('\ufeff' + columns.map(csvCell).join(',') + '\r\n');
    for await (const batch of asBatches(rows)) {
      let buf = '';
      for (const r of batch) buf += r.map(csvCell).join(',') + '\r\n';
      count += batch.length;
      await write(buf);
    }
  } finally {
    out.end();
  }
  await done;
  return count;
}

function toTSV(columns, rows) {
  const cell = (v) => (v === null || v === undefined ? '' : String(v).replace(/[\t\r\n]+/g, ' '));
  return [columns.map(cell).join('\t'), ...rows.map((r) => r.map(cell).join('\t'))].join('\n');
}

const MAX_ROWS = 1048575; // Excel limit minus the header row

function sheetName(name, used) {
  let base = String(name || 'Sheet').replace(/[\[\]:*?/\\]/g, '_').replace(/^'+|'+$/g, '').slice(0, 31) || 'Sheet';
  let n = base, i = 2;
  while (used.has(n.toLowerCase())) { const sfx = ` (${i++})`; n = base.slice(0, 31 - sfx.length) + sfx; }
  used.add(n.toLowerCase());
  return n;
}

function excelValue(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string') {
    // decimals and big ints come back from servers as text; store them as numbers when Excel can hold them exactly
    if (/^-?(0|[1-9]\d{0,14})(\.\d{1,6})?$/.test(v) && v.replace(/[-.]/g, '').replace(/^0+/, '').length <= 15) return Number(v);
    if (v.length > 32767) return v.slice(0, 32767);
  }
  return v;
}

/**
 * Writes sheets to an .xlsx file with a bold, frozen header row. Streams rows, and starts a new
 * sheet ("name 2", "name 3"...) when one passes Excel's row limit.
 * @param {string} file
 * @param {Iterable|AsyncIterable<{name:string, columns:string[], rows:any[][]|AsyncIterable<any[][]>}>} sheets
 */
async function writeXLSX(file, sheets) {
  const wb = new ExcelJS.stream.xlsx.WorkbookWriter({ filename: file, useStyles: true, useSharedStrings: false });
  wb.creator = 'SQL Sheet';
  const used = new Set();
  let count = 0;
  for await (const s of sheets) {
    let part = 0, ws = null, inSheet = 0;
    const open = (sample) => {
      part++;
      ws = wb.addWorksheet(sheetName(part > 1 ? `${s.name} ${part}` : s.name, used), { views: [{ state: 'frozen', ySplit: 1 }] });
      ws.columns = s.columns.map((c, i) => {
        let w = String(c).length;
        for (const r of sample) { const v = r[i]; if (v !== null && v !== undefined) w = Math.max(w, Math.min(60, String(v).length)); }
        return { header: String(c), width: Math.max(8, w + 2) };
      });
      ws.getRow(1).font = { bold: true };
      ws.getRow(1).commit();
      inSheet = 0;
    };
    for await (const batch of asBatches(s.rows)) {
      if (!ws) open(batch.slice(0, 200));
      for (const r of batch) {
        if (inSheet >= MAX_ROWS) { await ws.commit(); open(batch.slice(0, 200)); }
        ws.addRow(r.map(excelValue)).commit();
        inSheet++; count++;
      }
    }
    if (!ws) open([]);
    await ws.commit();
  }
  await wb.commit();
  return count;
}

module.exports = { writeCSV, writeXLSX, toTSV, csvCell, asBatches };
