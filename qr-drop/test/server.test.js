'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createServer, detectType } = require('../src/server');

async function post(url, parts) {
  const fd = new FormData();
  for (const [name, buf, type] of parts) fd.append('file', new Blob([buf], { type }), name);
  const r = await fetch(url, { method: 'POST', body: fd });
  return { status: r.status, body: await r.json() };
}

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qrd-'));
  const got = [];
  const s = createServer({ dir, onFile: (f) => got.push(f) });
  const { port } = await s.start(0);
  const base = `http://127.0.0.1:${port}/u/${s.token}`;

  assert.strictEqual((await fetch(base)).status, 200, 'page served with valid token');
  assert.strictEqual((await fetch(`http://127.0.0.1:${port}/u/wrong`)).status, 404, 'bad token 404');
  assert.strictEqual((await fetch(`http://127.0.0.1:${port}/`)).status, 404);

  const pdf = Buffer.from('%PDF-1.4\n%fake content here\n');
  const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64)]);
  let r = await post(base + '/upload', [['../../evil.pdf', pdf, 'application/pdf'], ['photo.jpg', jpg, 'image/jpeg']]);
  assert.strictEqual(r.status, 200); assert.strictEqual(r.body.saved, 2);
  assert.strictEqual(got.length, 2);
  for (const f of got) assert.ok(path.dirname(f.path) === dir && fs.existsSync(f.path), 'stored inside dir');

  r = await post(base + '/upload', [['x.exe', Buffer.from('MZ' + 'a'.repeat(100)), 'application/pdf']]);
  assert.strictEqual(r.status, 415, 'spoofed type rejected by magic bytes');
  assert.strictEqual(got.length, 2);
  assert.strictEqual(fs.readdirSync(dir).filter((n) => n.startsWith('.tmp')).length, 0, 'no temp leftovers');
  assert.strictEqual(detectType(Buffer.from('hello world, not a file')), null);

  await s.stop();
  console.log('server tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
