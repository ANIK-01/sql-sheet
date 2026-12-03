const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const { SQLiteSource } = require('../src/main/sources/sqlite');
const { FileTablesSource } = require('../src/main/sources/filetables');
const { CSVStream } = require('../src/main/import');
const { writeCSV, writeXLSX } = require('../src/main/export');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sqlsheet-test-'));
const tempDir = path.join(tmp, 'copies');
const collect = async (it) => { const out = []; for await (const b of it) out.push(...b); return out; };

test('sqlite file: browse, filter, sort, page deep, query, write, export', async () => {
  const file = path.join(tmp, 'p.sqlite3');
  const d = new Database(file);
  d.exec('CREATE TABLE people (id INTEGER PRIMARY KEY, name TEXT, city TEXT, big INTEGER)');
  const ins = d.prepare('INSERT INTO people (name, city, big) VALUES (?, ?, ?)');
  d.transaction(() => { for (let i = 1; i <= 12000; i++) ins.run(`P${i}`, i % 3 ? 'Lisbon' : 'Berlin', 9007199254740993n); })();
  d.close();

  const s = new SQLiteSource({ file });
  await s.open();
  assert.match(s.version, /^SQLite 3/);
  assert.deepEqual((await s.listTables()).map((x) => [x.name, x.rows]), [['people', 12000]]);
  const p = await s.page(null, 'people', { filter: 'berlin', sort: 'id', dir: 'desc', limit: 2 });
  assert.equal(p.total, 4000);
  assert.deepEqual(p.rows.map((r) => r[0]), [12000, 11997]);
  assert.equal(p.rows[0][3], '9007199254740993'); // big integers stay exact
  const deep = await s.page(null, 'people', { offset: 11000, limit: 3 });
  assert.deepEqual(deep.rows.map((r) => r[0]), [11001, 11002, 11003]);
  const q = await s.query(null, 'SELECT city, COUNT(*) n FROM people GROUP BY city ORDER BY n DESC');
  assert.deepEqual(q.rows[0], ['Lisbon', 8000]);
  const capped = await s.query(null, 'SELECT * FROM people', 100);
  assert.equal(capped.rows.length, 100);
  assert.equal(capped.truncated, true);
  const w = await s.query(null, "DELETE FROM people WHERE city = 'Berlin'");
  assert.equal(w.affected, 4000);
  assert.equal((await s.page(null, 'people', {})).total, 8000);
  const ex = await s.exportRows(null, 'people', { sort: 'id' });
  assert.deepEqual(ex.columns, ['id', 'name', 'city', 'big']);
  assert.equal((await collect(ex.batches)).length, 8000);
  await s.close();
  // changes went straight to the file
  assert.equal(new Database(file, { readonly: true }).prepare('select count(*) n from people').get().n, 8000);
});

test('sql dump opens without a database, can be queried, copy is removed on close', async () => {
  const src = new FileTablesSource({ kind: 'sqlfile', file: path.join(__dirname, 'fixtures_mysql.sql'), tempDir });
  let progress = 0;
  await src.open({ onProgress: () => progress++ });
  assert.ok(progress > 0);
  const t = await src.listTables();
  assert.deepEqual(t.map((x) => [x.name, x.rows]).sort(), [['orders', 2], ['users', 3]]);
  const p = await src.page(null, 'users', { limit: 2, sort: 'id', dir: 'desc' });
  assert.equal(p.total, 3);
  assert.equal(p.rows[0][0], 3);
  assert.equal(p.types[0], 'int(11)');
  const q = await src.query(null, 'SELECT u.name, o.note FROM users u JOIN orders o ON o.user_id = u.id ORDER BY o.id');
  assert.deepEqual(q.rows, [["O'Brien", 'first'], ['Ana (Souza)', "it's ok"]]);
  const copy = src.cfg.file;
  assert.ok(fs.existsSync(copy));
  await src.close();
  assert.ok(!fs.existsSync(copy));
});

test('opening can be canceled', async () => {
  const src = new FileTablesSource({ kind: 'sqlfile', file: path.join(__dirname, 'fixtures_pg.sql'), tempDir });
  await assert.rejects(src.open({ isCanceled: () => true }), /canceled/);
  await src.close();
});

test('csv: quotes, separators and line breaks survive any chunk size', () => {
  const text = '﻿id;name;note\r\n1;"Ana; ""A""";"multi\r\nline"\r\n2;Tom;\r\n3;Zoë;"x"';
  const expected = [['id', 'name', 'note'], ['1', 'Ana; "A"', 'multi\r\nline'], ['2', 'Tom', ''], ['3', 'Zoë', 'x']];
  for (const size of [1, 2, 3, 5, 100]) {
    const rows = [];
    const cs = new CSVStream((r) => rows.push(r));
    for (let i = 0; i < text.length; i += size) cs.push(text.slice(i, i + size));
    cs.end();
    assert.deepEqual(rows, expected, `chunk ${size}`);
  }
});

test('csv and xlsx round trip through export and import', async () => {
  const csv = path.join(tmp, 'a.csv');
  await writeCSV(csv, ['id', 'name', 'note'], [[1, 'Ana', 'has, comma'], [2, 'Tom "T"', 'line\nbreak'], [3, 'Zoë', null]]);
  const c = new FileTablesSource({ kind: 'csv', file: csv, tempDir });
  await c.open();
  const p = await c.page(null, 'a', {});
  assert.deepEqual(p.columns, ['id', 'name', 'note']);
  assert.deepEqual(p.rows, [[1, 'Ana', 'has, comma'], [2, 'Tom "T"', 'line\nbreak'], [3, 'Zoë', null]]);
  await c.close();

  const x = path.join(tmp, 'b.xlsx');
  async function* batches() { yield [[1, 'Ana']]; yield [[2, 'Tom']]; }
  await writeXLSX(x, [{ name: 'users', columns: ['id', 'name'], rows: batches() }, { name: 'users', columns: ['k'], rows: [['v']] }]);
  const xs = new FileTablesSource({ kind: 'xlsx', file: x, tempDir });
  await xs.open();
  assert.deepEqual((await xs.listTables()).map((t) => t.name).sort(), ['users', 'users (2)']);
  assert.deepEqual((await xs.page(null, 'users', {})).rows, [[1, 'Ana'], [2, 'Tom']]);
  await xs.close();
});
