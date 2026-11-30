'use strict';
/**
 * QR Drop (browser edition)
 *  - Upload site (LAN / public via tunnel): what the phone opens after scanning the QR.
 *  - Receiver (http://localhost:PORT, loopback only): live inbox + editor + print on your PC.
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const QRCode = require('qrcode');
const { createServer } = require('./server');
const { startTunnel } = require('./tunnel');
const { startRelay, loadConfig } = require('./relay');

const RENDERER = path.join(__dirname, 'renderer');
const PDFJS = path.join(__dirname, '..', 'node_modules', 'pdfjs-dist', 'build');
const STATIC = {
  '/': [path.join(RENDERER, 'index.html'), 'text/html; charset=utf-8'],
  '/style.css': [path.join(RENDERER, 'style.css'), 'text/css; charset=utf-8'],
  '/app.js': [path.join(RENDERER, 'app.js'), 'text/javascript; charset=utf-8'],
  '/web-shim.js': [path.join(RENDERER, 'web-shim.js'), 'text/javascript; charset=utf-8'],
  '/node_modules/pdfjs-dist/build/pdf.min.js': [path.join(PDFJS, 'pdf.min.js'), 'text/javascript; charset=utf-8'],
  '/node_modules/pdfjs-dist/build/pdf.worker.min.js': [path.join(PDFJS, 'pdf.worker.min.js'), 'text/javascript; charset=utf-8'],
};

async function startWeb({ relay = loadConfig(process.env, path.join(__dirname, '..', 'relay.json')), dataDir = process.env.QRDROP_DATA || path.join(os.homedir(), 'QR-Drop-Received'), adminPort = +(process.env.ADMIN_PORT || 3000), cloudflared } = {}) {
  fs.mkdirSync(dataDir, { recursive: true });
  const indexFile = path.join(dataDir, 'index.json');
  const readIndex = () => { try { return JSON.parse(fs.readFileSync(indexFile, 'utf8')); } catch (_) { return []; } };
  const writeIndex = (l) => fs.writeFileSync(indexFile, JSON.stringify(l));
  const pub = (r) => ({ id: r.id, name: r.name, mime: r.mime, size: r.size, receivedAt: r.receivedAt });

  const clients = new Set();
  const emit = (ev, data) => { const m = `event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`; for (const c of clients) c.write(m); };

  const upload = createServer({
    dir: dataDir,
    onFile: (rec) => onNewFile(rec),
  });
  const up = await upload.start(+(process.env.UPLOAD_PORT || 0));
  let lanUrl = up.url; let tunnel = null; let info;

  const setInfo = async (url, online, extra = {}) => {
    info = { url, qr: await QRCode.toDataURL(url, { margin: 1, width: 360, errorCorrectionLevel: 'M' }), dir: dataDir, online, ...extra };
    emit('info', info); return info;
  };
  const rotateLan = () => { upload.rotate(); const u = new URL(lanUrl); lanUrl = `${u.protocol}//${u.host}/u/${upload.token}`; };
  const goOffline = async (extra) => { if (relay) return info; if (tunnel) { const t = tunnel; tunnel = null; t.stop(); } rotateLan(); return setInfo(lanUrl, false, extra); };
  const goOnline = async () => {
    if (relay || tunnel) return info;
    rotateLan();
    try {
      const t = await startTunnel(up.port, { bin: cloudflared, onExit: () => { if (tunnel === t) goOffline({ error: 'The tunnel closed unexpectedly. Online mode is off.' }).catch(() => {}); } });
      tunnel = t; return await setInfo(`${t.url}/u/${upload.token}`, true, { lan: lanUrl });
    } catch (e) { await setInfo(lanUrl, false); return { ...info, error: e.code === 'ENOTFOUND' ? 'not-installed' : e.message }; }
  };
  let relayClient = null; let relayUrl = null; let relayStatus = 'connecting';
  const onNewFile = (rec) => { const l = readIndex(); l.unshift({ ...rec, path: path.basename(rec.path) }); writeIndex(l); emit('file', pub(rec)); };
  if (relay) {
    relayUrl = `${relay.url}/u/${relay.key}`;
    await setInfo(relayUrl, false, { relay: true, relayStatus });
    relayClient = startRelay({ ...relay, dir: dataDir, onFile: onNewFile, onStatus: (st) => { relayStatus = st; setInfo(relayUrl, false, { relay: true, relayStatus: st }).catch(() => {}); } });
  } else await setInfo(lanUrl, false);

  const prints = new Map();
  const findRec = (id) => readIndex().find((r) => r.id === String(id));

  const admin = http.createServer(async (req, res) => {
    const send = (code, body, type = 'application/json; charset=utf-8', extra = {}) => {
      res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra });
      res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
    };
    const port = admin.address().port;
    // DNS-rebinding guard: only accept our own loopback host names.
    if (![`localhost:${port}`, `127.0.0.1:${port}`].includes(req.headers.host)) return send(403, 'Forbidden', 'text/plain');
    const url = new URL(req.url, 'http://x'); const p = url.pathname;
    const write = req.method !== 'GET' && req.method !== 'HEAD';
    if (write) { // CSRF guard: custom header (forces CORS preflight) + same-origin
      const o = req.headers.origin;
      if (req.headers['x-qrdrop'] !== '1' || (o && o !== `http://${req.headers.host}`)) return send(403, 'Forbidden', 'text/plain');
    }
    try {
      if (STATIC[p] && !write) return send(200, fs.readFileSync(STATIC[p][0]), STATIC[p][1], { 'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; worker-src 'self' blob:; frame-src 'self'; connect-src 'self' blob: data:" });
      if (p === '/api/info') return send(200, info);
      if (p === '/api/files' && !write) return send(200, readIndex().map(pub));
      if (p === '/api/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
        res.write(': hi\n\n'); clients.add(res);
        const ka = setInterval(() => res.write(': ka\n\n'), 20000);
        req.on('close', () => { clearInterval(ka); clients.delete(res); }); return;
      }
      let m = p.match(/^\/api\/files\/([\w-]+)$/);
      if (m) {
        const r = findRec(m[1]); if (!r) return send(404, { error: 'not found' });
        const file = path.join(dataDir, r.path);
        if (req.method === 'DELETE') { fs.rmSync(file, { force: true }); writeIndex(readIndex().filter((x) => x.id !== r.id)); return send(200, { ok: true }); }
        return send(200, fs.readFileSync(file), r.mime, { 'X-Mime': r.mime, 'X-Name': encodeURIComponent(r.name), 'Content-Disposition': 'attachment' });
      }
      if (p === '/api/online' && req.method === 'POST') { const b = await body(req, 4096); return send(200, b.on ? await goOnline() : await goOffline()); }
      if (p === '/api/open-folder' && req.method === 'POST') {
        const [cmd, args] = process.platform === 'win32' ? ['explorer', [dataDir]] : process.platform === 'darwin' ? ['open', [dataDir]] : ['xdg-open', [dataDir]];
        execFile(cmd, args, () => {}); return send(200, { ok: true });
      }
      if (p === '/api/print' && req.method === 'POST') {
        const b = await body(req, 150 * 1024 * 1024);
        if (!Array.isArray(b.pages) || !b.pages.length || b.pages.length > 100 || !b.pages.every((x) => /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(x))) return send(400, { error: 'bad pages' });
        const css = /^[0-9.]+(mm|in) [0-9.]+(mm|in)$/.test(b.pageCss || '') ? `size:${b.pageCss};margin:0` : 'margin:8mm';
        const html = `<!doctype html><meta charset="utf-8"><style>@page{${css}}html,body{margin:0}section{page-break-after:always;display:flex;align-items:center;justify-content:center;width:100%;height:100vh;overflow:hidden}section:last-child{page-break-after:auto}img{max-width:100%;max-height:100%;object-fit:contain}</style>${b.pages.map((x) => `<section><img src="${x}"></section>`).join('')}`;
        const id = crypto.randomBytes(8).toString('hex'); prints.set(id, html); setTimeout(() => prints.delete(id), 300000).unref();
        return send(200, { id });
      }
      m = p.match(/^\/print\/([0-9a-f]{16})$/);
      if (m && !write && prints.has(m[1])) return send(200, prints.get(m[1]), 'text/html; charset=utf-8', { 'Content-Security-Policy': "default-src 'none'; img-src data:; style-src 'unsafe-inline'" });
      send(404, { error: 'not found' });
    } catch (e) { send(500, { error: 'server error' }); }
  });

  await new Promise((ok, bad) => { admin.once('error', bad); admin.listen(adminPort, '127.0.0.1', ok); }).catch(async () => {
    await new Promise((ok) => admin.listen(0, '127.0.0.1', ok)); // preferred port busy: use any free one
  });
  const receiverUrl = `http://localhost:${admin.address().port}`;

  return {
    receiverUrl, get info() { return info; }, goOnline, goOffline, dataDir,
    stop: async () => { if (tunnel) tunnel.stop(); if (relayClient) relayClient.stop(); for (const c of clients) c.end(); admin.close(); if (admin.closeAllConnections) admin.closeAllConnections(); await upload.stop(); },
  };
}

function body(req, max) {
  return new Promise((ok, bad) => {
    let n = 0; const chunks = [];
    req.on('data', (c) => { n += c.length; if (n > max) { req.destroy(); bad(new Error('too large')); } else chunks.push(c); });
    req.on('end', () => { try { ok(JSON.parse(Buffer.concat(chunks).toString() || '{}')); } catch (e) { bad(e); } });
    req.on('error', bad);
  });
}

module.exports = { startWeb };

if (require.main === module) {
  startWeb().then((s) => {
    console.log('\n  QR Drop is running\n');
    console.log('  Receiver (open on this PC):  ' + s.receiverUrl);
    console.log('  Phone upload link (in QR):   ' + s.info.url + (s.info.relay ? '   [cloud relay, works even when this PC is off]' : ''));
    console.log('  Files are saved in:          ' + s.dataDir + '\n');
    console.log('  Press Ctrl+C to stop.\n');
    if (!process.env.NO_OPEN) {
      const [cmd, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', s.receiverUrl]] : process.platform === 'darwin' ? ['open', [s.receiverUrl]] : ['xdg-open', [s.receiverUrl]];
      execFile(cmd, args, () => {});
    }
    const quit = () => s.stop().finally(() => process.exit(0)); process.on('SIGINT', quit); process.on('SIGTERM', quit);
  }).catch((e) => { console.error(e); process.exit(1); });
}
