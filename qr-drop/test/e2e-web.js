const { chromium, devices } = require('playwright');
const fs = require('fs'); const os = require('os'); const path = require('path');
const { startWeb } = require('../src/web');
(async () => {
  const out = process.argv[2];
  const s = await startWeb({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'qrw-')), adminPort: 0 });
  const browser = await chromium.launch();
  const pc = await (await browser.newContext({ viewport: { width: 1360, height: 860 } })).newPage();
  const errs = []; pc.on('pageerror', (e) => errs.push(String(e))); pc.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  await pc.goto(s.receiverUrl); await pc.waitForFunction(() => document.getElementById('url').textContent.startsWith('http'));
  console.log('receiver shows upload link:', await pc.textContent('#url'));

  // phone: opens the QR link (mobile viewport), picks a photo via the file input
  const phoneCtx = await browser.newContext({ ...devices['Pixel 7'] }); const phone = await phoneCtx.newPage();
  await phone.goto(s.info.url.replace(/^http:\/\/[^/]+/, 'http://127.0.0.1:' + new URL(s.info.url).port));
  await phone.waitForSelector('#f', { state: 'attached' });
  const img = await pc.evaluate(async () => { const c = document.createElement('canvas'); c.width = 800; c.height = 1000; const x = c.getContext('2d'); x.fillStyle = '#7aa'; x.fillRect(0, 0, 800, 1000); x.fillStyle = '#e8b896'; x.beginPath(); x.ellipse(400, 430, 170, 220, 0, 0, 7); x.fill(); const b = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9)); return Array.from(new Uint8Array(await b.arrayBuffer())); });
  fs.writeFileSync(out + '/p.jpg', Buffer.from(img));
  await phone.setInputFiles('#f', out + '/p.jpg');
  await phone.screenshot({ path: out + '/phone.png' });
  const t0 = Date.now(); await phone.click('#s');
  await phone.waitForSelector('#msg.ok'); console.log('phone says:', await phone.textContent('#msg'));
  await pc.waitForSelector('#files li:has-text("p.jpg")'); console.log('arrived on PC in', Date.now() - t0, 'ms, no reload');
  await pc.waitForFunction(() => document.getElementById('title').textContent === 'p.jpg');
  await pc.click('#tabs button[data-tab=passport]'); await pc.waitForTimeout(500);
  console.log('passport:', await pc.textContent('#ppInfo'));
  await pc.screenshot({ path: out + '/receiver.png' });
  const [dl] = await Promise.all([pc.waitForEvent('download'), pc.click('#saveJpg')]); console.log('download:', dl.suggestedFilename());
  console.log('console errors:', JSON.stringify(errs));
  await browser.close(); await s.stop();
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
