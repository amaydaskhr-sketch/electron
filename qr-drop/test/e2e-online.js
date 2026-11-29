const { _electron: electron } = require('playwright');
const path = require('path');
(async () => {
  const out = process.argv[2];
  for (const [label, bin] of [['fake', path.join(__dirname, 'fake-cloudflared.js')], ['missing', '/nonexistent/cloudflared']]) {
    const app = await electron.launch({ args: [path.join(__dirname, '..'), '--no-sandbox', '--user-data-dir=' + out + '/ud-' + label], executablePath: require('electron'), env: { ...process.env, QRDROP_CLOUDFLARED: bin } });
    const win = await app.firstWindow();
    await win.waitForFunction(() => document.getElementById('url').textContent.startsWith('http://'));
    const lan = await win.textContent('#url');
    await win.click('#online');
    if (label === 'fake') {
      await win.waitForFunction(() => document.getElementById('url').textContent.startsWith('https://fake-quick-name-42'), null, { timeout: 15000 });
      const on = await win.textContent('#url'); console.log('ONLINE url:', on, '| token rotated:', !on.endsWith(lan.split('/u/')[1]));
      await win.screenshot({ path: out + '/online.png' });
      await win.click('#online'); await win.waitForFunction(() => document.getElementById('url').textContent.startsWith('http://'));
      console.log('back offline:', await win.textContent('#url'));
    } else {
      await win.waitForSelector('#onlineHelp:not([hidden])', { timeout: 15000 });
      console.log('missing binary -> help shown; toggle reset:', !(await win.isChecked('#online')));
      await win.screenshot({ path: out + '/missing.png' });
    }
    await app.close();
  }
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
