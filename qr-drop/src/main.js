'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, Menu } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const QRCode = require('qrcode');
const { createServer } = require('./server');
const { startTunnel } = require('./tunnel');

let win; let srv; let info; let lanUrl; let tunnel = null;
const dir = () => path.join(app.getPath('userData'), 'received');
const indexFile = () => path.join(dir(), 'index.json');

function readIndex() {
  try { return JSON.parse(fs.readFileSync(indexFile(), 'utf8')); } catch (_) { return []; }
}
function writeIndex(list) {
  fs.mkdirSync(dir(), { recursive: true });
  fs.writeFileSync(indexFile(), JSON.stringify(list));
}
const publicRec = (r) => ({ id: r.id, name: r.name, mime: r.mime, size: r.size, receivedAt: r.receivedAt });
const find = (id) => readIndex().find((r) => r.id === String(id));

async function startServer() {
  srv = createServer({
    dir: dir(),
    onFile: (rec) => {
      const list = readIndex(); list.unshift({ ...rec, path: path.basename(rec.path) }); writeIndex(list);
      if (win && !win.isDestroyed()) {
        win.webContents.send('file:received', publicRec(rec));
        if (win.isMinimized()) win.restore();
        win.flashFrame(true);
      }
    },
  });
  const started = await srv.start(0);
  lanUrl = started.url; srv.port = started.port;
  await setInfo(lanUrl, false);
}

async function setInfo(url, online, extra = {}) {
  const qr = await QRCode.toDataURL(url, { margin: 1, width: 360, errorCorrectionLevel: 'M' });
  info = { url, qr, dir: dir(), online, ...extra };
  if (win && !win.isDestroyed()) win.webContents.send('info:update', info);
  return info;
}

async function goOffline(extra) {
  if (tunnel) { const t = tunnel; tunnel = null; t.stop(); }
  srv.rotate(); // old public links stop working immediately
  const u = new URL(lanUrl); lanUrl = `${u.protocol}//${u.host}/u/${srv.token}`;
  return setInfo(lanUrl, false, extra);
}

async function goOnline() {
  if (tunnel) return info;
  srv.rotate(); // a fresh secret link for the public URL; the old LAN QR dies
  const u = new URL(lanUrl); lanUrl = `${u.protocol}//${u.host}/u/${srv.token}`;
  try {
    const t = await startTunnel(srv.port, { onExit: () => { if (tunnel === t) goOffline({ error: 'The tunnel closed unexpectedly. Online mode is off.' }).catch(() => {}); } });
    tunnel = t;
    return await setInfo(`${t.url}/u/${srv.token}`, true, { lan: lanUrl });
  } catch (e) {
    await setInfo(lanUrl, false);
    return { ...info, error: e.code === 'ENOTFOUND' ? 'not-installed' : e.message };
  }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1360, height: 860, minWidth: 1000, minHeight: 640, backgroundColor: '#0f1226', title: 'QR Drop',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

function ipc() {
  ipcMain.handle('app:info', () => info);
  ipcMain.handle('online:set', (_e, on) => (on ? goOnline() : goOffline()));
  ipcMain.handle('files:list', () => readIndex().map(publicRec));
  ipcMain.handle('file:read', (_e, id) => {
    const r = find(id); if (!r) throw new Error('Not found');
    return { mime: r.mime, name: r.name, data: fs.readFileSync(path.join(dir(), r.path)) };
  });
  ipcMain.handle('file:delete', (_e, id) => {
    const list = readIndex(); const r = list.find((x) => x.id === String(id)); if (!r) return false;
    fs.rmSync(path.join(dir(), r.path), { force: true });
    writeIndex(list.filter((x) => x !== r)); return true;
  });
  ipcMain.handle('file:reveal', (_e, id) => { const r = find(id); if (r) shell.showItemInFolder(path.join(dir(), r.path)); });
  ipcMain.handle('folder:open', () => shell.openPath(dir()));
  ipcMain.handle('file:save', async (_e, { defaultName, data, ext }) => {
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      defaultPath: defaultName, filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
    });
    if (canceled || !filePath) return null;
    fs.writeFileSync(filePath, Buffer.from(data)); return filePath;
  });
  ipcMain.handle('print', async (_e, { pages, pageCss }) => {
    if (!Array.isArray(pages) || !pages.length || pages.length > 100) throw new Error('Nothing to print');
    const safeCss = /^[0-9.]+(mm|in) [0-9.]+(mm|in)$/.test(pageCss || '') ? `size:${pageCss};margin:0` : 'margin:8mm';
    const imgs = pages.map((p) => {
      if (!/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(p)) throw new Error('Bad image');
      return `<section><img src="${p}"></section>`;
    }).join('');
    const html = `<!doctype html><meta charset="utf-8"><style>@page{${safeCss}}html,body{margin:0}
section{page-break-after:always;display:flex;align-items:center;justify-content:center;width:100%;height:100vh;overflow:hidden}
section:last-child{page-break-after:auto}img{max-width:100%;max-height:100%;object-fit:contain}</style>${imgs}`;
    const tmp = path.join(os.tmpdir(), `qrdrop-print-${crypto.randomBytes(6).toString('hex')}.html`);
    fs.writeFileSync(tmp, html);
    const w = new BrowserWindow({ show: false, webPreferences: { sandbox: true, javascript: false } });
    try {
      await w.loadFile(tmp);
      return await new Promise((resolve) => {
        w.webContents.print({ silent: false, printBackground: true }, (ok, reason) => resolve({ ok, reason }));
      });
    } finally { w.destroy(); fs.rm(tmp, { force: true }, () => {}); }
  });
}

const lock = app.requestSingleInstanceLock();
if (!lock) app.quit();
else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    ipc();
    await startServer();
    createWindow();
    app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
  });
  app.on('window-all-closed', () => { if (tunnel) tunnel.stop(); if (srv) srv.stop(); app.quit(); });
app.on('before-quit', () => { if (tunnel) tunnel.stop(); });
}
