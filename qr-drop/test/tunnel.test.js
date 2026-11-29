'use strict';
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const { startTunnel } = require('../src/tunnel');
const { createServer } = require('../src/server');

(async () => {
  // tunnel: parses the public URL, ignores the api.* noise, can be stopped
  const t = await startTunnel(1234, { bin: path.join(__dirname, 'fake-cloudflared.js') });
  assert.strictEqual(t.url, 'https://fake-quick-name-42.trycloudflare.com'); t.stop();
  // tunnel: missing binary is reported as not installed
  await assert.rejects(startTunnel(1234, { bin: '/nonexistent/cloudflared' }), (e) => e.code === 'ENOTFOUND');

  // server: rotate() kills the old link; rate limit; quota
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qrd-'));
  const s = createServer({ dir, onFile() {}, maxStoreBytes: 1e9 });
  const { port } = await s.start(0); const old = s.token;
  assert.strictEqual((await fetch(`http://127.0.0.1:${port}/u/${old}`)).status, 200);
  s.rotate(); assert.notStrictEqual(s.token, old);
  assert.strictEqual((await fetch(`http://127.0.0.1:${port}/u/${old}`)).status, 404, 'old link dead after rotate');
  assert.strictEqual((await fetch(`http://127.0.0.1:${port}/u/${s.token}`)).status, 200);
  // spoofed client IP header only counts via loopback; distinct IPs get distinct buckets
  let codes = [];
  for (let i = 0; i < 125; i++) codes.push((await fetch(`http://127.0.0.1:${port}/x`, { headers: { 'cf-connecting-ip': '9.9.9.9' } })).status);
  assert.strictEqual(codes[0], 404); assert.strictEqual(codes[124], 429, 'rate limited after 120/min');
  assert.strictEqual((await fetch(`http://127.0.0.1:${port}/x`, { headers: { 'cf-connecting-ip': '8.8.8.8' } })).status, 404, 'other IP unaffected');
  await s.stop();

  const q = createServer({ dir, onFile() {}, maxStoreBytes: 10 }); const qp = (await q.start(0)).port;
  fs.writeFileSync(path.join(dir, 'big.jpg'), Buffer.alloc(50));
  const fd = new FormData(); fd.append('file', new Blob([Buffer.from('%PDF-1.4 hello world')]), 'a.pdf');
  assert.strictEqual((await fetch(`http://127.0.0.1:${qp}/u/${q.token}/upload`, { method: 'POST', body: fd })).status, 507, 'quota enforced');
  await q.stop();
  console.log('tunnel + hardening tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
