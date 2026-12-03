'use strict';
const fs = require('fs');
const path = require('path');
const { app, safeStorage } = require('electron');

/** Saved connections, kept in the app's user-data folder. Passwords are encrypted by the OS when possible. */
const file = () => path.join(app.getPath('userData'), 'connections.json');

function encrypt(pw) {
  if (!pw) return { pw: '' };
  if (safeStorage.isEncryptionAvailable()) return { pwEnc: safeStorage.encryptString(pw).toString('base64') };
  return { pw };
}

function decrypt(c) {
  if (c.pwEnc) {
    try { return safeStorage.decryptString(Buffer.from(c.pwEnc, 'base64')); } catch { return ''; }
  }
  return c.pw || '';
}

function readAll() {
  try { return JSON.parse(fs.readFileSync(file(), 'utf8')); } catch { return { connections: [], recentFiles: [] }; }
}

function writeAll(data) {
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), JSON.stringify(data, null, 2));
}

function list() {
  const d = readAll();
  return {
    connections: (d.connections || []).map(({ pw, pwEnc, ...rest }) => ({ ...rest, hasPassword: !!(pw || pwEnc) })),
    recentFiles: (d.recentFiles || []).filter((f) => fs.existsSync(f.file)),
  };
}

function get(id) {
  const c = (readAll().connections || []).find((x) => x.id === id);
  if (!c) return null;
  const { pw, pwEnc, ...rest } = c;
  return { ...rest, password: decrypt(c) };
}

function save(conn) {
  const d = readAll();
  d.connections = d.connections || [];
  const id = conn.id || 'c' + Date.now().toString(36);
  const prev = d.connections.find((x) => x.id === id);
  const { password, keepPassword, hasPassword, ...rest } = conn;
  const pwPart = keepPassword && prev ? { pw: prev.pw, pwEnc: prev.pwEnc } : encrypt(password || '');
  const entry = { ...rest, id, ...pwPart };
  d.connections = prev ? d.connections.map((x) => (x.id === id ? entry : x)) : [...d.connections, entry];
  writeAll(d);
  return id;
}

function remove(id) {
  const d = readAll();
  d.connections = (d.connections || []).filter((x) => x.id !== id);
  writeAll(d);
}

function addRecent(fileInfo) {
  const d = readAll();
  d.recentFiles = [fileInfo, ...(d.recentFiles || []).filter((f) => f.file !== fileInfo.file)].slice(0, 10);
  writeAll(d);
}

function getSetting(key, fallback) {
  const s = readAll().settings || {};
  return key in s ? s[key] : fallback;
}

function setSetting(key, value) {
  const d = readAll();
  d.settings = { ...(d.settings || {}), [key]: value };
  writeAll(d);
}

module.exports = { list, get, save, remove, addRecent, getSetting, setSetting };
