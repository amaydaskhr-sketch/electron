import { DurableObject } from 'cloudflare:workers';
import { detectType, safeLabel } from '../../src/magic.js';

const CHUNK = 1_000_000;                 // SQLite rows are limited to 2 MB
const MAX_FILE = 20 * 1024 * 1024;
const MAX_STORE = 500 * 1024 * 1024;     // total waiting files
const MAX_FILES_PER_REQUEST = 20;
const KEEP_MS = 7 * 24 * 3600 * 1000;    // unclaimed files are deleted after 7 days
const hex = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, '0')).join('');
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });

export class Inbox extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS files(id TEXT PRIMARY KEY, name TEXT, mime TEXT, size INTEGER, ts INTEGER)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS chunks(fid TEXT, n INTEGER, data BLOB, PRIMARY KEY(fid, n))');
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong')); // keepalive without waking the object
    this.hits = new Map();
  }

  list() { return this.sql.exec('SELECT id, name, mime, size, ts FROM files ORDER BY ts').toArray(); }
  remove(id) { this.sql.exec('DELETE FROM chunks WHERE fid = ?', id); this.sql.exec('DELETE FROM files WHERE id = ?', id); }
  broadcast(msg) { const s = JSON.stringify(msg); for (const ws of this.ctx.getWebSockets()) { try { ws.send(s); } catch (_) {} } }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/ws') {
      if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected WebSocket', { status: 426 });
      const [client, server] = Object.values(new WebSocketPair());
      this.ctx.acceptWebSocket(server);
      server.send(JSON.stringify({ type: 'list', files: this.list() })); // anything uploaded while the PC was off
      return new Response(null, { status: 101, webSocket: client });
    }
    if (url.pathname === '/upload' && request.method === 'POST') return this.upload(request);
    const m = url.pathname.match(/^\/file\/([\w-]+)$/);
    if (m) {
      const row = this.sql.exec('SELECT name, mime FROM files WHERE id = ?', m[1]).toArray()[0];
      if (!row) return json({ error: 'not found' }, 404);
      if (request.method === 'DELETE') { this.remove(m[1]); return json({ ok: true }); }
      const parts = this.sql.exec('SELECT data FROM chunks WHERE fid = ? ORDER BY n', m[1]).toArray();
      const total = parts.reduce((n, r) => n + r.data.byteLength, 0);
      const out = new Uint8Array(total); let o = 0;
      for (const r of parts) { out.set(new Uint8Array(r.data), o); o += r.data.byteLength; }
      return new Response(out, { headers: { 'Content-Type': 'application/octet-stream', 'X-Mime': row.mime, 'X-Name': encodeURIComponent(row.name), 'Cache-Control': 'no-store' } });
    }
    return json({ error: 'not found' }, 404);
  }

  async upload(request) {
    const ip = request.headers.get('cf-connecting-ip') || 'x'; const now = Date.now();
    let h = this.hits.get(ip); if (!h || h.reset < now) { h = { n: 0, reset: now + 60000 }; this.hits.set(ip, h); }
    if (this.hits.size > 2000) for (const [k, v] of this.hits) if (v.reset < now) this.hits.delete(k);
    if (++h.n > 30) return json({ error: 'Too many uploads, wait a minute' }, 429);
    const used = this.sql.exec('SELECT COALESCE(SUM(size), 0) AS t FROM files').one().t;
    if (used > MAX_STORE) return json({ error: 'The inbox is full. Try again later.' }, 507);

    let form; try { form = await request.formData(); } catch (_) { return json({ error: 'Malformed upload' }, 400); }
    let saved = 0, rejected = 0;
    for (const v of form.getAll('file').slice(0, MAX_FILES_PER_REQUEST)) {
      if (typeof v === 'string' || v.size > MAX_FILE) { rejected++; continue; }
      const bytes = new Uint8Array(await v.arrayBuffer());
      const t = detectType(bytes);
      if (!t) { rejected++; continue; }
      const id = `${now}-${hex(3)}`;
      for (let i = 0, n = 0; i < bytes.length; i += CHUNK, n++) this.sql.exec('INSERT INTO chunks VALUES (?, ?, ?)', id, n, bytes.slice(i, i + CHUNK).buffer);
      const meta = { id, name: safeLabel(v.name), mime: t.mime, size: bytes.length, ts: now };
      this.sql.exec('INSERT INTO files VALUES (?, ?, ?, ?, ?)', meta.id, meta.name, meta.mime, meta.size, meta.ts);
      saved++; this.broadcast({ type: 'file', file: meta });
    }
    if (!saved) return json({ error: `Only PDF, JPG, PNG or WebP up to 20 MB are accepted` }, 415);
    if (!(await this.ctx.storage.getAlarm())) await this.ctx.storage.setAlarm(Date.now() + 6 * 3600 * 1000);
    return json({ saved, rejected });
  }

  webSocketMessage(ws, message) {
    try {
      const m = JSON.parse(String(message));
      if (m.type === 'ack' && /^[\w-]+$/.test(m.id || '')) this.remove(m.id); // PC saved it: free the cloud copy
    } catch (_) {}
  }
  webSocketClose(ws) { try { ws.close(); } catch (_) {} }

  async alarm() {
    for (const f of this.list()) if (f.ts < Date.now() - KEEP_MS) this.remove(f.id);
    if (this.list().length) await this.ctx.storage.setAlarm(Date.now() + 6 * 3600 * 1000);
  }
}
