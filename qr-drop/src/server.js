'use strict';
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const Busboy = require('busboy');

const MAX_FILE_BYTES = 50 * 1024 * 1024;
const MAX_FILES = 20;

function detectType(buf) {
  if (buf.length < 12) return null;
  if (buf.slice(0, 5).toString('latin1') === '%PDF-') return { ext: '.pdf', mime: 'application/pdf' };
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { ext: '.jpg', mime: 'image/jpeg' };
  if (buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { ext: '.png', mime: 'image/png' };
  if (buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP') return { ext: '.webp', mime: 'image/webp' };
  return null;
}

function lanAddress() {
  const candidates = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list || []) {
      if (i.family === 'IPv4' && !i.internal) candidates.push(i.address);
    }
  }
  const rank = (a) => (a.startsWith('192.168.') ? 0 : a.startsWith('10.') ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(a) ? 2 : 3);
  candidates.sort((a, b) => rank(a) - rank(b));
  return candidates[0] || '127.0.0.1';
}

function localAddresses() {
  const set = new Set();
  for (const list of Object.values(os.networkInterfaces())) for (const i of list || []) set.add(i.address);
  return set;
}

function isPrivate(addr) {
  const a = (addr || '').replace(/^::ffff:/, '');
  return localAddresses().has(a) || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(a) || a === '::1' || a === '127.0.0.1' || a.startsWith('10.') || a.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(a) || a.startsWith('169.254.') || /^f[cd]/i.test(a) || /^fe80:/i.test(a);
}

function safeLabel(name) {
  return String(name || 'file').replace(/[\u0000-\u001f<>:"/\\|?*]+/g, '_').slice(0, 80);
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function uploadPage(title) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex"><title>${esc(title)}</title>
<style>
:root{--bg:#0f1226;--card:#1a1e3c;--ink:#f3f4ff;--mut:#9aa0cf;--acc:#6c8cff;--ok:#38d39f;--err:#ff6b81}
*{box-sizing:border-box}body{margin:0;min-height:100vh;background:radial-gradient(1200px 600px at 50% -10%,#2a3070,var(--bg));color:var(--ink);font:16px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;display:flex;justify-content:center;padding:max(20px,env(safe-area-inset-top)) 16px 32px}
main{width:100%;max-width:460px}h1{font-size:24px;margin:18px 0 4px}p{color:var(--mut);margin:0 0 18px}
.card{background:var(--card);border-radius:20px;padding:18px;box-shadow:0 10px 40px #0006}
.drop{display:flex;flex-direction:column;align-items:center;gap:6px;border:2px dashed #4a52a0;border-radius:16px;padding:28px 12px;text-align:center;cursor:pointer}
.drop b{font-size:18px}.drop span{color:var(--mut);font-size:14px}
input[type=file]{display:none}
.row{display:flex;gap:10px;margin-top:12px}
button,.btn{flex:1;border:0;border-radius:14px;padding:14px;font:600 16px inherit;font-family:inherit;color:#fff;background:var(--acc);text-align:center;cursor:pointer}
.btn.alt{background:#2b3170}button:disabled{opacity:.5}
ul{list-style:none;margin:14px 0 0;padding:0}li{background:#12163a;border-radius:12px;padding:8px 12px;margin-bottom:8px;font-size:14px;display:flex;align-items:center;gap:10px}li img{width:40px;height:40px;object-fit:cover;border-radius:8px}li span:nth-child(2){flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bar{height:6px;background:#12163a;border-radius:6px;overflow:hidden;margin-top:14px;display:none}.bar i{display:block;height:100%;width:0;background:var(--acc);transition:width .2s}
#msg{margin-top:14px;font-weight:600;text-align:center}.ok{color:var(--ok)}.err{color:var(--err)}
</style></head><body><main>
<h1>Send to PC</h1><p>Choose PDFs or photos. They go straight to the computer you scanned — nowhere else.</p>
<div class="card">
<label class="drop" for="f"><b>Tap to choose files</b><span>PDF, JPG, PNG, WebP · up to 50 MB each</span></label>
<input id="f" type="file" multiple accept="application/pdf,image/*">
<input id="c" type="file" accept="image/*" capture="environment">
<div class="row"><label class="btn alt" for="c">📷 Camera</label><button id="s" disabled>Send</button></div>
<ul id="l"></ul><div class="bar" id="b"><i></i></div><div id="msg"></div>
</div>
<script>
const files=[];const $=i=>document.getElementById(i);
function add(list){for(const f of list){if(files.length<${MAX_FILES})files.push(f)}render()}
function render(){const l=$('l');l.textContent='';files.forEach(f=>{const li=document.createElement('li');if(f.type.startsWith('image/')){const im=document.createElement('img');im.src=URL.createObjectURL(f);li.append(im)}const a=document.createElement('span');a.textContent=f.name;const b=document.createElement('span');b.textContent=f.size>=1048576?(f.size/1048576).toFixed(1)+' MB':Math.max(1,Math.round(f.size/1024))+' KB';li.append(a,b);l.append(li)});$('s').disabled=!files.length;$('s').textContent=files.length?'Send '+files.length+' file'+(files.length>1?'s':''):'Send'}
$('f').onchange=e=>{add(e.target.files);e.target.value=''};$('c').onchange=e=>{add(e.target.files);e.target.value=''};
$('s').onclick=()=>{const fd=new FormData();files.forEach(f=>fd.append('file',f,f.name));const x=new XMLHttpRequest();x.open('POST',location.pathname.replace(/\\/$/,'')+'/upload');
const bar=$('b'),m=$('msg');bar.style.display='block';m.textContent='';$('s').disabled=true;
x.upload.onprogress=e=>{if(e.lengthComputable)bar.firstChild.style.width=(e.loaded/e.total*100)+'%'};
x.onload=()=>{let r={};try{r=JSON.parse(x.responseText)}catch(_){}if(x.status===200){m.className='ok';m.textContent='✓ Sent '+r.saved+' file(s) to the PC';files.length=0;render()}else{m.className='err';m.textContent=r.error||'Upload failed';$('s').disabled=false}};
x.onerror=()=>{m.className='err';m.textContent='Cannot reach the PC. Same Wi-Fi?';$('s').disabled=false};x.send(fd)};
</script></main></body></html>`;
}

/**
 * @param {{dir:string, onFile:(info:object)=>void, appName?:string}} opts
 */
function createServer({ dir, onFile, appName = 'QR Drop', maxStoreBytes = 2 * 1024 * 1024 * 1024 }) {
  let token = crypto.randomBytes(16).toString('hex');
  fs.mkdirSync(dir, { recursive: true });
  const page = uploadPage(appName);
  const hits = new Map(); // ip -> { n, reset }
  const limited = (key, max) => {
    const now = Date.now(); let h = hits.get(key);
    if (!h || h.reset < now) { h = { n: 0, reset: now + 60000 }; hits.set(key, h); }
    if (hits.size > 5000) for (const [k, v] of hits) if (v.reset < now) hits.delete(k);
    return ++h.n > max;
  };
  const storeSize = () => { let t = 0; for (const n of fs.readdirSync(dir)) { try { if (!n.startsWith('.') && n !== 'index.json') t += fs.statSync(path.join(dir, n)).size; } catch (_) {} } return t; };

  const server = http.createServer((req, res) => {
    const send = (code, body, type = 'text/plain; charset=utf-8') => {
      res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src data: blob:",
        'Referrer-Policy': 'no-referrer' });
      res.end(body);
    };
    const base = `/u/${token}`;
    const remote = req.socket.remoteAddress;
    if (!isPrivate(remote)) return send(403, 'Forbidden');
    // Requests relayed by a local tunnel (cloudflared) arrive from loopback: use the real client IP for rate limiting.
    const viaLocal = /^(::1|127\.0\.0\.1|::ffff:127\.0\.0\.1)$/.test(remote);
    const ip = String((viaLocal && req.headers['cf-connecting-ip']) || remote).slice(0, 64);
    if (limited('all:' + ip, 120)) return send(429, 'Too many requests');
    const url = (req.url || '').split('?')[0];

    if (req.method === 'GET' && (url === base || url === base + '/')) return send(200, page, 'text/html; charset=utf-8');
    if (req.method === 'POST' && url === base + '/upload') {
      if (limited('up:' + ip, 30)) return send(429, JSON.stringify({ error: 'Too many uploads, wait a minute' }), 'application/json');
      if (storeSize() > maxStoreBytes) return send(507, JSON.stringify({ error: 'The PC is out of space for new files' }), 'application/json');
      let bb;
      try {
        bb = Busboy({ headers: req.headers, limits: { fileSize: MAX_FILE_BYTES, files: MAX_FILES, fields: 0 } });
      } catch (_) { return send(400, JSON.stringify({ error: 'Bad request' }), 'application/json'); }
      const saved = []; const pending = []; let rejected = 0;
      bb.on('file', (_f, stream, info) => {
        const label = safeLabel(info.filename);
        const tmp = path.join(dir, `.tmp-${crypto.randomBytes(6).toString('hex')}`);
        const out = fs.createWriteStream(tmp);
        let head = Buffer.alloc(0);
        stream.on('data', (c) => { if (head.length < 16) head = Buffer.concat([head, c]).slice(0, 16); });
        pending.push(new Promise((resolve) => {
          const discard = () => { rejected++; fs.unlink(tmp, () => resolve()); };
          stream.on('limit', () => { stream.unpipe(out); out.destroy(); discard(); });
          out.on('error', discard);
          out.on('close', () => {
            if (stream.truncated || !fs.existsSync(tmp)) return;
            const t = detectType(head);
            if (!t) return discard();
            const id = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
            const final = path.join(dir, id + t.ext);
            fs.rename(tmp, final, (e) => {
              if (e) return discard();
              const rec = { id, path: final, name: label, mime: t.mime, size: fs.statSync(final).size, receivedAt: Date.now() };
              saved.push(rec); try { onFile(rec); } catch (_) {}
              resolve();
            });
          });
          stream.pipe(out);
        }));
      });
      bb.on('error', () => send(400, JSON.stringify({ error: 'Malformed upload' }), 'application/json'));
      bb.on('close', async () => {
        await Promise.all(pending);
        if (!saved.length) return send(415, JSON.stringify({ error: 'Only PDF, JPG, PNG or WebP up to 50 MB are accepted' }), 'application/json');
        send(200, JSON.stringify({ saved: saved.length, rejected }), 'application/json');
      });
      req.pipe(bb);
      return;
    }
    send(404, 'Not found');
  });

  return {
    get token() { return token; },
    /** Invalidate every previously shared link/QR code. */
    rotate() { token = crypto.randomBytes(16).toString('hex'); return token; },
    async start(port = 0) {
      await new Promise((ok, bad) => { server.once('error', bad); server.listen(port, '0.0.0.0', ok); });
      const p = server.address().port;
      const url = `http://${lanAddress()}:${p}/u/${token}`;
      return { port: p, url };
    },
    stop: () => new Promise((ok) => { server.close(ok); if (server.closeAllConnections) server.closeAllConnections(); }),
  };
}

module.exports = { createServer, detectType, lanAddress, isPrivate };
