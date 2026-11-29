'use strict';
/**
 * Online mode: exposes the local upload server through a free Cloudflare Quick Tunnel
 * (https://*.trycloudflare.com, no account needed). Requires the `cloudflared` binary,
 * which the user installs themselves; we never download or run unverified binaries.
 */
const { spawn } = require('child_process');

const URL_RE = /https:\/\/(?!api\.)[a-z0-9][a-z0-9-]*\.trycloudflare\.com/i;

function startTunnel(port, { bin = process.env.QRDROP_CLOUDFLARED || 'cloudflared', timeoutMs = 30000, onExit } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(bin, ['tunnel', '--url', `http://127.0.0.1:${port}`, '--no-autoupdate'], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (e) { return reject(Object.assign(new Error('cloudflared could not start'), { code: 'EFAIL' })); }

    let done = false; let log = '';
    const stop = () => { try { child.kill(); } catch (_) {} };
    const fail = (err) => { if (done) return; done = true; clearTimeout(timer); stop(); reject(err); };
    const timer = setTimeout(() => fail(Object.assign(new Error('Timed out waiting for the tunnel'), { code: 'ETIMEOUT', log })), timeoutMs);

    const onData = (d) => {
      log = (log + d).slice(-4000);
      const m = log.match(URL_RE);
      if (m && !done) { done = true; clearTimeout(timer); resolve({ url: m[0], stop }); }
    };
    child.stdout.on('data', onData); child.stderr.on('data', onData);
    child.on('error', (e) => fail(Object.assign(new Error(e.code === 'ENOENT' ? 'cloudflared is not installed' : e.message), { code: e.code === 'ENOENT' ? 'ENOTFOUND' : 'EFAIL' })));
    child.on('exit', (code) => {
      if (!done) return fail(Object.assign(new Error('cloudflared exited (' + code + ')'), { code: 'EEXIT', log }));
      if (onExit) onExit(code);
    });
  });
}

module.exports = { startTunnel, URL_RE };
