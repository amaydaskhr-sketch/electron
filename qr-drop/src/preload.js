'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('api', {
  setOnline: (on) => ipcRenderer.invoke('online:set', !!on),
  onInfo: (cb) => ipcRenderer.on('info:update', (_e, i) => cb(i)),
  info: () => ipcRenderer.invoke('app:info'),
  list: () => ipcRenderer.invoke('files:list'),
  read: (id) => ipcRenderer.invoke('file:read', id),
  remove: (id) => ipcRenderer.invoke('file:delete', id),
  reveal: (id) => ipcRenderer.invoke('file:reveal', id),
  openFolder: () => ipcRenderer.invoke('folder:open'),
  save: (opts) => ipcRenderer.invoke('file:save', opts),
  print: (opts) => ipcRenderer.invoke('print', opts),
  onReceived: (cb) => ipcRenderer.on('file:received', (_e, rec) => cb(rec)),
});
