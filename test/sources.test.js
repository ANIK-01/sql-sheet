const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { SQLiteSource } = require('../src/main/sources/sqlite');
const { FileTablesSource } = require('../src/main/sources/filetables');
const { writeCSV, writeXLSX } = require('../src/main/export');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sqlsheet-'));

test('sqlite file: browse, filter, sort, query, save', async () => {
  const s = await SQLiteSource.fromTables([{ name: 'people', columns: ['id', 'name', 'city'], rows: [[1, 'Ana', 'Lisbon'], [2, 'Tom', 'Berlin'], [3, 'Li', 'Lisbon']] }]);
  const file = path.join(tmp, 'p.sqlite3');
  s.save(file);
  const s2 = new SQLiteSource({ file });
  await s2.open();
  assert.match(s2.version, /^SQLite 3/);
  const t = await s2.listTables();
  assert.deepEqual(t.map((x) => [x.name, x.rows]), [['people', 3]]);
  const p = await s2.page(null, 'people', { filter: 'lisbon', sort: 'name', dir: 'desc', limit: 10 });
  assert.equal(p.total, 2);
  assert.deepEqual(p.rows.map((r) => r[1]), ['Li', 'Ana']);
  const q = await s2.query(null, 'SELECT city, COUNT(*) n FROM people GROUP BY city ORDER BY n DESC');
  assert.deepEqual(q.rows[0], ['Lisbon', 2]);
});

test('sql dump file opens without a database and can be queried', async () => {
  const src = new FileTablesSource({ kind: 'sqlfile', file: path.join(__dirname, 'fixtures_mysql.sql') });
  await src.open();
  const t = await src.listTables();
  assert.deepEqual(t.map((x) => x.name).sort(), ['orders', 'users']);
  const p = await src.page(null, 'users', { limit: 2, sort: 'id', dir: 'desc' });
  assert.equal(p.total, 3);
  assert.equal(p.rows[0][0], 3);
  const q = await src.query(null, 'SELECT u.name, o.note FROM users u JOIN orders o ON o.user_id = u.id ORDER BY o.id');
  assert.deepEqual(q.rows, [["O'Brien", 'first'], ['Ana (Souza)', "it's ok"]]);
});

test('csv round trip and xlsx read/write', async () => {
  const csv = path.join(tmp, 'a.csv');
  await writeCSV(csv, ['id', 'name', 'note'], [[1, 'Ana', 'has, comma'], [2, 'Tom "T"', 'line\nbreak'], [3, 'Zoë', null]]);
  const c = new FileTablesSource({ kind: 'csv', file: csv });
  await c.open();
  const p = await c.page(null, 'a', {});
  assert.deepEqual(p.columns, ['id', 'name', 'note']);
  assert.deepEqual(p.rows, [[1, 'Ana', 'has, comma'], [2, 'Tom "T"', 'line\nbreak'], [3, 'Zoë', null]]);

  const x = path.join(tmp, 'b.xlsx');
  await writeXLSX(x, [{ name: 'users', columns: ['id', 'name'], rows: [[1, 'Ana'], [2, 'Tom']] }, { name: 'users', columns: ['k'], rows: [['v']] }]);
  const xs = new FileTablesSource({ kind: 'xlsx', file: x });
  await xs.open();
  const tables = await xs.listTables();
  assert.deepEqual(tables.map((t) => t.name), ['users', 'users (2)']);
  const xp = await xs.page(null, 'users', {});
  assert.deepEqual(xp.rows, [[1, 'Ana'], [2, 'Tom']]);
});
