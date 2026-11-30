'use strict';
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const Busboy = require('busboy');
const { detectType, safeLabel } = require('./magic');
const { uploadPage } = require('./upload-page');

const MAX_FILE_BYTES = 50 * 1024 * 1024;
const MAX_FILES = 20;

function lanAddress() {
  const candidates = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list || []) {
      if (i.family === 'IPv4' && !i.internal) candidates.push(i.address);
    }
  }
  const rank = (a) => (a.startsWith('192.168.') ? 0 : a.startsWith('10.') ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(a) ? 2 : 3);
  candidates.sort((a, b) => rank(a) - rank(b));
  return candidates[0] || '127.0.0.1';
}

function localAddresses() {
  const set = new Set();
  for (const list of Object.values(os.networkInterfaces())) for (const i of list || []) set.add(i.address);
  return set;
}

function isPrivate(addr) {
  const a = (addr || '').replace(/^::ffff:/, '');
  return localAddresses().has(a) || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(a) || a === '::1' || a === '127.0.0.1' || a.startsWith('10.') || a.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(a) || a.startsWith('169.254.') || /^f[cd]/i.test(a) || /^fe80:/i.test(a);
}


/**
 * @param {{dir:string, onFile:(info:object)=>void, appName?:string}} opts
 */
function createServer({ dir, onFile, appName = 'QR Drop', maxStoreBytes = 2 * 1024 * 1024 * 1024 }) {
  let token = crypto.randomBytes(16).toString('hex');
  fs.mkdirSync(dir, { recursive: true });
  const page = uploadPage(appName, { maxFiles: MAX_FILES, maxMb: MAX_FILE_BYTES / 1048576, blurb: 'Choose PDFs or photos. They go straight to the computer you scanned — nowhere else.', netError: 'Cannot reach the PC. Same Wi-Fi?' });
  const hits = new Map(); // ip -> { n, reset }
  const limited = (key, max) => {
    const now = Date.now(); let h = hits.get(key);
    if (!h || h.reset < now) { h = { n: 0, reset: now + 60000 }; hits.set(key, h); }
    if (hits.size > 5000) for (const [k, v] of hits) if (v.reset < now) hits.delete(k);
    return ++h.n > max;
  };
  const storeSize = () => { let t = 0; for (const n of fs.readdirSync(dir)) { try { if (!n.startsWith('.') && n !== 'index.json') t += fs.statSync(path.join(dir, n)).size; } catch (_) {} } return t; };

  const server = http.createServer((req, res) => {
    const send = (code, body, type = 'text/plain; charset=utf-8') => {
      res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src data: blob:",
        'Referrer-Policy': 'no-referrer' });
      res.end(body);
    };
    const base = `/u/${token}`;
    const remote = req.socket.remoteAddress;
    if (!isPrivate(remote)) return send(403, 'Forbidden');
    // Requests relayed by a local tunnel (cloudflared) arrive from loopback: use the real client IP for rate limiting.
    const viaLocal = /^(::1|127\.0\.0\.1|::ffff:127\.0\.0\.1)$/.test(remote);
    const ip = String((viaLocal && req.headers['cf-connecting-ip']) || remote).slice(0, 64);
    if (limited('all:' + ip, 120)) return send(429, 'Too many requests');
    const url = (req.url || '').split('?')[0];

    if (req.method === 'GET' && (url === base || url === base + '/')) return send(200, page, 'text/html; charset=utf-8');
    if (req.method === 'POST' && url === base + '/upload') {
      if (limited('up:' + ip, 30)) return send(429, JSON.stringify({ error: 'Too many uploads, wait a minute' }), 'application/json');
      if (storeSize() > maxStoreBytes) return send(507, JSON.stringify({ error: 'The PC is out of space for new files' }), 'application/json');
      let bb;
      try {
        bb = Busboy({ headers: req.headers, limits: { fileSize: MAX_FILE_BYTES, files: MAX_FILES, fields: 0 } });
      } catch (_) { return send(400, JSON.stringify({ error: 'Bad request' }), 'application/json'); }
      const saved = []; const pending = []; let rejected = 0;
      bb.on('file', (_f, stream, info) => {
        const label = safeLabel(info.filename);
        const tmp = path.join(dir, `.tmp-${crypto.randomBytes(6).toString('hex')}`);
        const out = fs.createWriteStream(tmp);
        let head = Buffer.alloc(0);
        stream.on('data', (c) => { if (head.length < 16) head = Buffer.concat([head, c]).slice(0, 16); });
        pending.push(new Promise((resolve) => {
          const discard = () => { rejected++; fs.unlink(tmp, () => resolve()); };
          stream.on('limit', () => { stream.unpipe(out); out.destroy(); discard(); });
          out.on('error', discard);
          out.on('close', () => {
            if (stream.truncated || !fs.existsSync(tmp)) return;
            const t = detectType(head);
            if (!t) return discard();
            const id = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
            const final = path.join(dir, id + t.ext);
            fs.rename(tmp, final, (e) => {
              if (e) return discard();
              const rec = { id, path: final, name: label, mime: t.mime, size: fs.statSync(final).size, receivedAt: Date.now() };
              saved.push(rec); try { onFile(rec); } catch (_) {}
              resolve();
            });
          });
          stream.pipe(out);
        }));
      });
      bb.on('error', () => send(400, JSON.stringify({ error: 'Malformed upload' }), 'application/json'));
      bb.on('close', async () => {
        await Promise.all(pending);
        if (!saved.length) return send(415, JSON.stringify({ error: 'Only PDF, JPG, PNG or WebP up to 50 MB are accepted' }), 'application/json');
        send(200, JSON.stringify({ saved: saved.length, rejected }), 'application/json');
      });
      req.pipe(bb);
      return;
    }
    send(404, 'Not found');
  });

  return {
    get token() { return token; },
    /** Invalidate every previously shared link/QR code. */
    rotate() { token = crypto.randomBytes(16).toString('hex'); return token; },
    async start(port = 0) {
      await new Promise((ok, bad) => { server.once('error', bad); server.listen(port, '0.0.0.0', ok); });
      const p = server.address().port;
      const url = `http://${lanAddress()}:${p}/u/${token}`;
      return { port: p, url };
    },
    stop: () => new Promise((ok) => { server.close(ok); if (server.closeAllConnections) server.closeAllConnections(); }),
  };
}

/** Save an in-memory file (used by the relay client). Returns the record, or null if the content is not an allowed type. */
function storeBuffer(dir, buf, name) {
  const t = detectType(buf.subarray(0, 16)); if (!t) return null;
  fs.mkdirSync(dir, { recursive: true });
  const id = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const final = path.join(dir, id + t.ext);
  fs.writeFileSync(final, buf);
  return { id, path: final, name: safeLabel(name), mime: t.mime, size: buf.length, receivedAt: Date.now() };
}

module.exports = { createServer, detectType, lanAddress, isPrivate, storeBuffer };
