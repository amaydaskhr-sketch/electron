'use strict';
const assert = require('assert'); const fs = require('fs'); const os = require('os'); const path = require('path');
const { startWeb } = require('../src/web');
(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qrw-'));
  const s = await startWeb({ dataDir: dir, adminPort: 0, cloudflared: path.join(__dirname, 'fake-cloudflared.js') });
  const R = s.receiverUrl; const H = { 'X-QRDrop': '1' };
  assert.strictEqual((await fetch(R + '/')).status, 200);
  assert.strictEqual((await fetch(R + '/node_modules/pdfjs-dist/build/pdf.min.js')).status, 200);
  assert.strictEqual((await fetch(R + '/etc/passwd')).status, 404);
  const rawStatus = (host) => new Promise((ok) => require('http').get({ host: '127.0.0.1', port: new URL(R).port, path: '/', headers: { Host: host } }, (r) => { r.resume(); ok(r.statusCode); }));
  assert.strictEqual(await rawStatus('evil.com'), 403, 'rebinding blocked');
  assert.strictEqual(await rawStatus('localhost:' + new URL(R).port), 200);
  assert.strictEqual((await fetch(R + '/api/online', { method: 'POST', body: '{}' })).status, 403, 'CSRF blocked (no header)');
  assert.strictEqual((await fetch(R + '/api/online', { method: 'POST', headers: { ...H, Origin: 'http://evil.com' }, body: '{}' })).status, 403, 'CSRF blocked (bad origin)');

  // live push: subscribe to SSE, then upload like a phone would
  const events = []; const ac = new AbortController();
  const sse = await fetch(R + '/api/events', { signal: ac.signal });
  (async () => { const rd = sse.body.getReader(); const td = new TextDecoder(); for (;;) { const { value, done } = await rd.read().catch(() => ({ done: true })); if (done) break; events.push(td.decode(value)); } })();
  const fd = new FormData(); fd.append('file', new Blob([Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64)])]), 'cam.jpg');
  assert.strictEqual((await fetch(s.info.url + '/upload', { method: 'POST', body: fd })).status, 200);
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(events.join('').includes('event: file') && events.join('').includes('cam.jpg'), 'SSE pushed the new file instantly');
  const list = await (await fetch(R + '/api/files')).json(); assert.strictEqual(list.length, 1);
  const f = await fetch(R + '/api/files/' + list[0].id, { headers: H }); assert.strictEqual(f.headers.get('x-mime'), 'image/jpeg'); assert.strictEqual((await f.arrayBuffer()).byteLength, 68);
  assert.strictEqual((await fetch(R + '/api/files/..%2f..%2fetc', { headers: H })).status, 404);

  // online mode via fake tunnel, link rotates
  const before = s.info.url; const on = await (await fetch(R + '/api/online', { method: 'POST', headers: { ...H, 'Content-Type': 'application/json' }, body: '{"on":true}' })).json();
  assert.ok(on.online && on.url.startsWith('https://fake-quick-name-42.trycloudflare.com/u/')); assert.notStrictEqual(on.url.split('/u/')[1], before.split('/u/')[1]);
  const pr = await (await fetch(R + '/api/print', { method: 'POST', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify({ pages: ['data:image/jpeg;base64,AAAA'], pageCss: '152.4mm 101.6mm' }) })).json();
  assert.ok((await (await fetch(R + '/print/' + pr.id)).text()).includes('size:152.4mm 101.6mm'));
  assert.strictEqual((await fetch(R + '/api/print', { method: 'POST', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify({ pages: ['javascript:alert(1)'] }) })).status, 400);
  assert.strictEqual((await (await fetch(R + '/api/files/' + list[0].id, { method: 'DELETE', headers: H })).json()).ok, true);
  assert.strictEqual((await (await fetch(R + '/api/files')).json()).length, 0);
  ac.abort(); await s.stop(); console.log('web receiver tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
