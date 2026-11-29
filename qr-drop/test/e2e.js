// E2E: launches the real app, uploads files like a phone would, exercises the editor.
const { _electron: electron } = require('playwright');
const path = require('path');
const fs = require('fs');
(async () => {
  const out = process.argv[2];
  const app = await electron.launch({ args: [path.join(__dirname, '..'), '--no-sandbox', '--user-data-dir=' + out + '/ud'], executablePath: require('electron') });
  const win = await app.firstWindow();
  const errs = []; win.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); }); win.on('pageerror', (e) => errs.push(String(e)));
  await win.waitForFunction(() => document.getElementById('url').textContent.startsWith('http'));
  const url = await win.textContent('#url');
  console.log('QR url:', url, '| qr src ok:', (await win.getAttribute('#qr', 'src')).startsWith('data:image/png'));

  // build a test photo (png) + a 2-page pdf using the page's own canvas/pdf writer is overkill; use a PNG and a tiny hand-made PDF
  const png = await win.evaluate(async () => { const c = document.createElement('canvas'); c.width = 900; c.height = 1200; const x = c.getContext('2d');
    x.fillStyle = '#8899aa'; x.fillRect(0, 0, 900, 1200); x.fillStyle = '#e0b090'; x.beginPath(); x.ellipse(450, 520, 190, 250, 0, 0, 7); x.fill();
    const b = await new Promise((r) => c.toBlob(r, 'image/png')); return Array.from(new Uint8Array(await b.arrayBuffer())); });
  const pdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n4 0 obj<</Length 44>>stream\nBT /F1 24 Tf 40 100 Td (Hello QR Drop) Tj ET\nendstream\nendobj\n5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R/Size 6>>\n%%EOF');
  const fd = new FormData();
  fd.append('file', new Blob([Buffer.from(png)], { type: 'image/png' }), 'photo.png');
  fd.append('file', new Blob([pdf], { type: 'application/pdf' }), 'doc.pdf');
  const r = await fetch(url + '/upload', { method: 'POST', body: fd }); console.log('upload:', r.status, await r.text());
  await win.waitForFunction(() => document.querySelectorAll('#files li').length === 2);
  console.log('files listed: 2');

  await win.click('#files li:has-text("photo.png")'); await win.waitForSelector('#frame:not([hidden])');
  await win.waitForFunction(() => document.getElementById('view').width > 100);
  await win.waitForFunction(() => document.getElementById('title').textContent === 'photo.png'); await win.click('#auto'); await win.waitForSelector('#busy', { state: 'hidden' });
  await win.click('#rotR'); console.log('rotated, view', await win.evaluate(() => [view.width, view.height]));
  await win.click('#tabs button[data-tab=passport]'); await win.waitForTimeout(400);
  console.log('passport:', await win.textContent('#ppInfo'));
  await win.screenshot({ path: out + '/passport.png' });

  await win.click('#files li:has-text("doc.pdf")'); await win.waitForSelector('#busy', { state: 'hidden' });
  await win.click('#tabs button[data-tab=enhance]'); await win.click('#docmode'); await win.waitForSelector('#busy', { state: 'hidden' });
  console.log('pdf page size:', await win.evaluate(() => [view.width, view.height]));
  await win.screenshot({ path: out + '/pdf.png' });
  console.log('console errors:', JSON.stringify(errs));
  await app.close();
})().catch((e) => { console.error('E2E FAIL', e); process.exit(1); });
