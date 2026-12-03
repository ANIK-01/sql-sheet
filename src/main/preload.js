'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const call = (ch) => (...args) => ipcRenderer.invoke(ch, ...args).then((r) => {
  if (r && r.__error) throw new Error(r.__error);
  return r;
});

contextBridge.exposeInMainWorld('api', {
  savedList: call('saved:list'),
  savedSave: call('saved:save'),
  savedRemove: call('saved:remove'),
  connTest: call('conn:test'),
  connOpen: call('conn:open'),
  fileOpenDialog: call('file:openDialog'),
  fileOpen: call('file:open'),
  close: call('source:close'),
  databases: call('source:databases'),
  tables: call('source:tables'),
  page: call('data:page'),
  query: call('data:query'),
  exportData: call('data:export'),
  exportAll: call('data:exportAll'),
  copyTSV: call('data:copy'),
  cancelImport: call('file:cancel'),
  getSettings: call('settings:get'),
  setTheme: call('settings:theme'),
  onProgress: (fn) => ipcRenderer.on('progress', (_e, p) => fn(p)),
  pathForFile: (f) => (webUtils && webUtils.getPathForFile ? webUtils.getPathForFile(f) : f.path),
  onMenu: (fn) => ipcRenderer.on('menu', (_e, cmd) => fn(cmd)),
});
