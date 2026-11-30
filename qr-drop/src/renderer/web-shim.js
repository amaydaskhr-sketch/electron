'use strict';
/* Browser build: provides the same `window.api` the Electron preload exposes, backed by the local receiver server. */
(() => {
  if (window.api) return; // running inside Electron
  const H = { 'X-QRDrop': '1' };
  const j = async (url, opt = {}) => {
    const r = await fetch(url, { ...opt, headers: { ...H, ...(opt.headers || {}) } });
    if (!r.ok) throw new Error(url + ' ' + r.status);
    return r.json();
  };
  const post = (url, body) => j(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
  const rec = [], infoCbs = [];
  const es = new EventSource('/api/events');
  let flash;
  es.addEventListener('file', (e) => {
    const f = JSON.parse(e.data); rec.forEach((cb) => cb(f));
    try { const a = new (window.AudioContext || window.webkitAudioContext)(); const o = a.createOscillator(); const g = a.createGain(); o.connect(g); g.connect(a.destination); o.frequency.value = 880; g.gain.setValueAtTime(0.15, a.currentTime); g.gain.exponentialRampToValueAtTime(0.001, a.currentTime + 0.35); o.start(); o.stop(a.currentTime + 0.36); } catch (_) {}
    if (document.hidden) { const t = document.title; document.title = '● New file – QR Drop'; clearTimeout(flash); window.addEventListener('focus', () => (document.title = t), { once: true }); }
  });
  es.addEventListener('info', (e) => { const i = JSON.parse(e.data); infoCbs.forEach((cb) => cb(i)); });

  window.api = {
    info: () => j('/api/info'),
    list: () => j('/api/files'),
    read: async (id) => {
      const r = await fetch('/api/files/' + encodeURIComponent(id), { headers: H });
      if (!r.ok) throw new Error('read failed');
      return { mime: r.headers.get('X-Mime'), name: decodeURIComponent(r.headers.get('X-Name') || 'file'), data: await r.arrayBuffer() };
    },
    remove: (id) => j('/api/files/' + encodeURIComponent(id), { method: 'DELETE' }).then((r) => r.ok),
    reveal: () => post('/api/open-folder'),
    openFolder: () => post('/api/open-folder'),
    save: async ({ defaultName, data }) => {
      const type = /\.pdf$/i.test(defaultName) ? 'application/pdf' : 'image/jpeg';
      const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([data], { type })); a.download = defaultName;
      document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 10000); return defaultName;
    },
    print: async ({ pages, pageCss }) => {
      const { id } = await post('/api/print', { pages, pageCss });
      await new Promise((ok) => {
        const f = document.createElement('iframe'); f.style.cssText = 'position:fixed;width:0;height:0;border:0;left:-99px';
        f.onload = () => { setTimeout(() => { try { f.contentWindow.focus(); f.contentWindow.print(); } catch (_) {} setTimeout(() => { f.remove(); ok(); }, 1000); }, 300); };
        f.src = '/print/' + id; document.body.append(f);
      });
      return { ok: true };
    },
    setOnline: (on) => post('/api/online', { on: !!on }),
    onReceived: (cb) => rec.push(cb),
    onInfo: (cb) => infoCbs.push(cb),
  };
})();
