const { chromium, devices } = require('playwright'); const { spawn } = require('child_process');
const fs = require('fs'); const os = require('os'); const path = require('path'); const { startWeb } = require('../src/web');
(async () => {
  const out = process.argv[2]; const PORT = 8798, KEY = 'k'.repeat(32), TOKEN = 't'.repeat(40), BASE = 'http://127.0.0.1:' + PORT;
  const wr = spawn(path.join(__dirname, '..', 'worker', 'node_modules', '.bin', 'wrangler'), ['dev', '--local', '--port', String(PORT), '--var', 'UPLOAD_KEY:' + KEY, '--var', 'RECEIVER_TOKEN:' + TOKEN], { cwd: path.join(__dirname, '..', 'worker'), env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' } });
  let log = ''; wr.stdout.on('data', (d) => (log += d)); wr.stderr.on('data', (d) => (log += d));
  while (!/Ready on/.test(log)) await new Promise((r) => setTimeout(r, 200));
  const s = await startWeb({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'qrr-')), adminPort: 0, relay: { url: BASE, key: KEY, token: TOKEN } });
  const b = await chromium.launch(); const pc = await (await b.newContext({ viewport: { width: 1360, height: 860 } })).newPage(); const errs = [];
  pc.on('pageerror', (e) => errs.push(String(e))); await pc.goto(s.receiverUrl);
  await pc.waitForFunction(() => document.getElementById('hintNet').textContent.includes('Relay connected'));
  const phone = await (await b.newContext({ ...devices['Pixel 7'] })).newPage(); await phone.goto(s.info.url);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  fs.writeFileSync(out + '/t.png', png); await phone.setInputFiles('#f', out + '/t.png'); await phone.click('#s'); await phone.waitForSelector('#msg.ok');
  await pc.waitForSelector('#files li:has-text("t.png")'); console.log('relay -> receiver UI ok; online toggle hidden:', await pc.isHidden('.online'));
  console.log('hint:', await pc.textContent('#hintNet')); console.log('page errors:', JSON.stringify(errs));
  await pc.screenshot({ path: out + '/relay-ui.png' }); await b.close(); await s.stop(); wr.kill('SIGKILL'); process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
