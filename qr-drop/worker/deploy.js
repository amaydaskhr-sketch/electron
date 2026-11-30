'use strict';
// One-command setup:  npm run setup   (inside qr-drop/worker)
// Logs in to Cloudflare (browser), deploys the relay, sets two random secrets and writes ../relay.json for the PC.
const { spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs'); const os = require('os'); const path = require('path');

const win = process.platform === 'win32';
const wr = path.join(__dirname, 'node_modules', '.bin', win ? 'wrangler.cmd' : 'wrangler');
const relayFile = path.join(__dirname, '..', 'relay.json');
const run = (args, opt = {}) => spawnSync(wr, args, { cwd: __dirname, encoding: 'utf8', shell: win, ...opt });

if (!fs.existsSync(wr)) { console.error('Run `npm install` in the worker folder first.'); process.exit(1); }

console.log('\n1/4  Checking Cloudflare login…');
const who = run(['whoami']);
if (/not authenticated|not logged in/i.test((who.stdout || '') + (who.stderr || '')) || who.status !== 0) {
  console.log('     A browser window will open. Log in (or sign up, it is free) and click Allow.');
  if (run(['login'], { stdio: 'inherit' }).status !== 0) { console.error('Login failed.'); process.exit(1); }
}

let cfg = {}; try { cfg = JSON.parse(fs.readFileSync(relayFile, 'utf8')); } catch (_) {}
cfg.key = cfg.key || crypto.randomBytes(16).toString('hex');
cfg.token = cfg.token || crypto.randomBytes(24).toString('hex');

console.log('2/4  Deploying the relay…');
const dep = run(['deploy']);
process.stdout.write(dep.stdout || ''); process.stderr.write(dep.stderr || '');
if (dep.status !== 0) { console.error('\nDeploy failed. See the message above.'); process.exit(1); }
const m = ((dep.stdout || '') + (dep.stderr || '')).match(/https:\/\/[\w.-]+\.workers\.dev/);
if (!m) { console.error('\nCould not detect the Worker URL. Create relay.json manually (see README).'); process.exit(1); }
cfg.url = m[0];

console.log('3/4  Saving secrets to Cloudflare…');
const tmp = path.join(os.tmpdir(), `qrdrop-${crypto.randomBytes(4).toString('hex')}.json`);
fs.writeFileSync(tmp, JSON.stringify({ UPLOAD_KEY: cfg.key, RECEIVER_TOKEN: cfg.token }), { mode: 0o600 });
const sec = run(['secret', 'bulk', tmp]); fs.rmSync(tmp, { force: true });
if (sec.status !== 0) { console.error((sec.stdout || '') + (sec.stderr || '')); console.error('Could not save secrets.'); process.exit(1); }

console.log('4/4  Writing relay.json for the PC app…');
fs.writeFileSync(relayFile, JSON.stringify(cfg, null, 2), { mode: 0o600 });
console.log(`\nDone. Your permanent upload link (this is what the QR code points to):\n  ${cfg.url}/u/${cfg.key}\n\nNow start the PC app:  cd .. && npm run web\nKeep relay.json private: it contains your receiver token.\n`);
