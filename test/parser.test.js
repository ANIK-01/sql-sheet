const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { parseDump } = require('../src/main/parsers/sqldump');
const load = (f) => parseDump(fs.readFileSync(path.join(__dirname, f), 'utf8'));
const byName = (r, n) => r.tables.find((t) => t.name === n);

test('mysql dump', () => {
  const r = load('fixtures_mysql.sql');
  assert.equal(r.dialect, 'mysql');
  const u = byName(r, 'users');
  assert.deepEqual(u.columns, ['id', 'name', 'price', 'bio']);
  assert.equal(u.types[0], 'int(11)');
  assert.equal(u.rows.length, 3);
  assert.deepEqual(u.rows[0], [1, "O'Brien", 12.5, 'line1\nline2; with semicolon']);
  assert.deepEqual(u.rows[1], [2, 'Ana (Souza)', null, 'back\\slash']);
  assert.equal(u.rows[2][1], 'Li, Wei');
  const o = byName(r, 'orders');
  assert.deepEqual(o.columns, ['id', 'user_id', 'note']);
  assert.equal(o.rows[1][2], "it's ok");
});

test('postgres dump', () => {
  const r = load('fixtures_pg.sql');
  assert.equal(r.dialect, 'postgres');
  const it = byName(r, 'items');
  assert.deepEqual(it.columns, ['id', 'title', 'tags', 'created']);
  assert.equal(it.rows.length, 2);
  assert.equal(it.rows[1][1], 'Tab\there');
  assert.equal(it.rows[1][2], null);
  const n = byName(r, 'notes');
  assert.deepEqual(n.rows, [[1, 'x'], [2, "it's"]]);
});

test('sqlite dump', () => {
  const r = load('fixtures_sqlite.sql');
  assert.equal(r.dialect, 'sqlite');
  const p = byName(r, 'pets');
  assert.deepEqual(p.columns, ['id', 'name', 'path']);
  assert.deepEqual(p.rows, [[1, 'Rex', 'C:\\dir\\'], [2, "Mia's cat", null]]);
});
