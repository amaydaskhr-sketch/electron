'use strict';
// Runs the REAL Worker + Durable Object under workerd (wrangler dev --local) and the real PC receiver against it.
const assert = require('assert'); const fs = require('fs'); const os = require('os'); const path = require('path');
const { spawn } = require('child_process');
const { startWeb } = require('../src/web');

const PORT = 8799, KEY = 'k'.repeat(32), TOKEN = 't'.repeat(40), BASE = `http://127.0.0.1:${PORT}`;
const jpg = (n = 64) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(n, 7)]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function upload(name, buf, key = KEY) {
  const fd = new FormData(); fd.append('file', new Blob([buf]), name);
  const r = await fetch(`${BASE}/u/${key}/upload`, { method: 'POST', body: fd }); return { status: r.status, body: await r.json().catch(() => ({})) };
}
async function until(fn, ms = 8000) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timeout waiting'); await sleep(100); } }

(async () => {
  const wr = spawn(path.join(__dirname, '..', 'worker', 'node_modules', '.bin', 'wrangler'),
    ['dev', '--local', '--port', String(PORT), '--var', `UPLOAD_KEY:${KEY}`, '--var', `RECEIVER_TOKEN:${TOKEN}`],
    { cwd: path.join(__dirname, '..', 'worker'), env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false', NO_COLOR: '1' } });
  let log = ''; wr.stdout.on('data', (d) => (log += d)); wr.stderr.on('data', (d) => (log += d));
  const kill = () => { try { wr.kill('SIGKILL'); } catch (_) {} };
  process.on('exit', kill);
  try {
    await until(async () => /Ready on/.test(log) || (/error/i.test(log) && /ERROR/.test(log) && log), 90000);
    assert.ok(/Ready on/.test(log), 'wrangler failed:\n' + log.slice(-1500));

    // --- phone side
    assert.strictEqual((await fetch(`${BASE}/u/${KEY}`)).status, 200, 'upload page served');
    assert.ok((await (await fetch(`${BASE}/u/${KEY}`)).text()).includes('Tap to choose files'));
    assert.strictEqual((await fetch(`${BASE}/u/${'x'.repeat(32)}`)).status, 404, 'wrong key');
    assert.strictEqual((await fetch(`${BASE}/api/file/abc`)).status, 401, 'receiver API needs token');
    assert.strictEqual((await fetch(`${BASE}/api/file/abc`, { headers: { Authorization: 'Bearer wrong' } })).status, 401);
    assert.strictEqual((await upload('evil.exe', Buffer.from('MZ' + 'a'.repeat(100)))).status, 415, 'content check');
    assert.strictEqual((await upload('big.jpg', jpg(21 * 1024 * 1024))).status, 413, 'size cap');
    assert.strictEqual((await upload('x.jpg', jpg(), 'z'.repeat(32))).status, 404, 'upload needs key');

    // --- PC is OFF: upload now (incl. a >1 MB file to exercise chunking)
    const big = jpg(2_500_000); big[5000] = 0x42;
    assert.strictEqual((await upload('while-off.jpg', jpg())).status, 200);
    assert.strictEqual((await upload('big-photo.jpg', big)).status, 200);

    // --- PC turns ON: pending files are delivered
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qrr-'));
    const s = await startWeb({ dataDir: dir, adminPort: 0, relay: { url: BASE, key: KEY, token: TOKEN } });
    try {
      assert.strictEqual(s.info.url, `${BASE}/u/${KEY}`, 'QR points to the relay link');
      assert.ok(s.info.relay);
      const R = s.receiverUrl; const H = { 'X-QRDrop': '1' };
      const files = await until(async () => { const l = await (await fetch(R + '/api/files')).json(); return l.length === 2 && l; });
      const names = files.map((f) => f.name).sort(); assert.deepStrictEqual(names, ['big-photo.jpg', 'while-off.jpg']);
      const bigRec = files.find((f) => f.name === 'big-photo.jpg');
      const got = Buffer.from(await (await fetch(R + '/api/files/' + bigRec.id, { headers: H })).arrayBuffer());
      assert.ok(got.equals(big), 'multi-chunk file arrives byte-for-byte identical');
      await until(() => s.info.relayStatus === 'connected');

      // acked => relay copy deleted (receiver API: 404 once gone). Find ids via a fresh socket list.
      const WebSocket = require('ws'); const ws = new WebSocket(`ws://127.0.0.1:${PORT}/api/ws`, { headers: { Authorization: 'Bearer ' + TOKEN } });
      const first = await new Promise((ok) => ws.once('message', (d) => ok(JSON.parse(d.toString())))); ws.close();
      assert.strictEqual(first.files.length, 0, 'relay inbox emptied after PC saved the files');

      // --- live delivery while connected
      const events = []; const ac = new AbortController(); const sse = await fetch(R + '/api/events', { signal: ac.signal });
      (async () => { const rd = sse.body.getReader(); const td = new TextDecoder(); for (;;) { const { value, done } = await rd.read().catch(() => ({ done: true })); if (done) break; events.push(td.decode(value)); } })();
      const t0 = Date.now(); assert.strictEqual((await upload('live.jpg', jpg())).status, 200);
      await until(() => events.join('').includes('live.jpg'), 5000); console.log('live delivery latency:', Date.now() - t0, 'ms');
      ac.abort();
    } finally { await s.stop(); }
    console.log('relay (Worker + Durable Object) tests passed');
  } finally { kill(); }
})().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
