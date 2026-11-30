'use strict';
/**
 * PC side of the cloud relay. Keeps a WebSocket open to the Worker, downloads every file the phone uploaded
 * (including ones that arrived while this PC was off), saves it locally, then tells the relay to delete its copy.
 */
const WebSocket = require('ws');
const { storeBuffer } = require('./server');

function loadConfig(env = process.env, file) {
  let cfg = {};
  try { if (file) cfg = JSON.parse(require('fs').readFileSync(file, 'utf8')); } catch (_) {}
  const url = (env.RELAY_URL || cfg.url || '').replace(/\/+$/, ''); const key = env.RELAY_KEY || cfg.key; const token = env.RELAY_TOKEN || cfg.token;
  return url && key && token ? { url, key, token } : null;
}

function startRelay({ url, key, token, dir, onFile, onStatus = () => {} }) {
  const wsUrl = url.replace(/^http/, 'ws') + '/api/ws';
  const auth = { Authorization: 'Bearer ' + token };
  const seen = new Set(); let ws = null; let stopped = false; let retry = 1000; let timer; let ping;

  const del = (id) => fetch(`${url}/api/file/${encodeURIComponent(id)}`, { method: 'DELETE', headers: auth }).catch(() => {});
  async function pull(meta) {
    if (!meta || seen.has(meta.id)) return; seen.add(meta.id);
    try {
      const r = await fetch(`${url}/api/file/${encodeURIComponent(meta.id)}`, { headers: auth });
      if (!r.ok) { seen.delete(meta.id); return; }
      const rec = storeBuffer(dir, Buffer.from(await r.arrayBuffer()), meta.name);
      if (rec) onFile(rec);
      if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'ack', id: meta.id })); else await del(meta.id);
    } catch (_) { seen.delete(meta.id); }
  }

  function connect() {
    if (stopped) return;
    onStatus('connecting');
    ws = new WebSocket(wsUrl, { headers: auth, handshakeTimeout: 15000 });
    ws.on('open', () => { retry = 1000; onStatus('connected'); ping = setInterval(() => { try { ws.send('ping'); } catch (_) {} }, 25000); });
    ws.on('message', (d) => {
      const s = d.toString(); if (s === 'pong') return;
      try { const m = JSON.parse(s); if (m.type === 'list') m.files.forEach(pull); else if (m.type === 'file') pull(m.file); } catch (_) {}
    });
    ws.on('unexpected-response', (_req, res) => { onStatus(res.statusCode === 401 ? 'bad-token' : 'error'); res.resume(); });
    ws.on('error', () => {});
    ws.on('close', () => {
      clearInterval(ping); if (stopped) return;
      onStatus('reconnecting'); timer = setTimeout(connect, retry); retry = Math.min(retry * 2, 30000);
    });
  }
  connect();
  return { stop() { stopped = true; clearTimeout(timer); clearInterval(ping); try { ws && ws.terminate(); } catch (_) {} } };
}

module.exports = { startRelay, loadConfig };
