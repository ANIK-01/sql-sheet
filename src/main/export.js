'use strict';
const fs = require('fs');
const ExcelJS = require('exceljs');

function csvCell(v) {
  if (v === null || v === undefined) return '';
  const s = typeof v === 'string' ? v : String(v);
  return /[",\r\n;]/.test(s) || /^\s|\s$/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

/** Writes UTF-8 CSV with a BOM so Excel shows accents and non-English text correctly. */
async function writeCSV(file, columns, rows) {
  const out = fs.createWriteStream(file, { encoding: 'utf8' });
  const write = (s) => (out.write(s) ? Promise.resolve() : new Promise((r) => out.once('drain', r)));
  await write('﻿' + columns.map(csvCell).join(',') + '\r\n');
  let buf = '';
  for (let i = 0; i < rows.length; i++) {
    buf += rows[i].map(csvCell).join(',') + '\r\n';
    if (buf.length > 1 << 20) { await write(buf); buf = ''; }
  }
  if (buf) await write(buf);
  await new Promise((res, rej) => { out.end(res); out.on('error', rej); });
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
 * Writes one or more sheets to an .xlsx file with a bold, frozen header row.
 * @param {Array<{name:string, columns:string[], rows:any[][]}>|Function} sheets
 *   an array, or an async iterator function that yields sheets one at a time (saves memory)
 */
async function writeXLSX(file, sheets) {
  const wb = new ExcelJS.stream.xlsx.WorkbookWriter({ filename: file, useStyles: true, useSharedStrings: false });
  wb.creator = 'SQL Sheet';
  const used = new Set();
  const iter = typeof sheets === 'function' ? sheets() : sheets;
  for await (const s of iter) {
    const parts = Math.max(1, Math.ceil(s.rows.length / MAX_ROWS));
    for (let p = 0; p < parts; p++) {
      const ws = wb.addWorksheet(sheetName(parts > 1 ? `${s.name} ${p + 1}` : s.name, used), {
        views: [{ state: 'frozen', ySplit: 1 }],
      });
      ws.columns = s.columns.map((c, i) => {
        let w = String(c).length;
        for (let r = 0; r < Math.min(200, s.rows.length); r++) {
          const v = s.rows[r][i];
          if (v !== null && v !== undefined) w = Math.max(w, Math.min(60, String(v).length));
        }
        return { header: String(c), width: Math.max(8, w + 2) };
      });
      ws.getRow(1).font = { bold: true };
      ws.getRow(1).commit();
      const end = Math.min(s.rows.length, (p + 1) * MAX_ROWS);
      for (let r = p * MAX_ROWS; r < end; r++) ws.addRow(s.rows[r].map(excelValue)).commit();
      await ws.commit();
    }
  }
  await wb.commit();
}

module.exports = { writeCSV, writeXLSX, toTSV, csvCell };
