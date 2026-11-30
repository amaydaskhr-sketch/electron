'use strict';
/* global pdfjsLib, api */
const $ = (id) => document.getElementById(id);
pdfjsLib.GlobalWorkerOptions.workerSrc = '../../node_modules/pdfjs-dist/build/pdf.worker.min.js';

const PREVIEW_MAX = 1800;
const PDF_SCALE = 2; // 144 dpi
const MAX_PDF_PAGES = 60;
const DEFAULT_ADJ = () => ({ brightness: 100, contrast: 100, saturation: 100, sharpen: 0, gray: false, levels: null });

const state = { files: [], docs: new Map(), doc: null, tab: 'enhance', crop: null, cropAspect: 0 };
const view = $('view');
const vctx = view.getContext('2d');

/* ---------- helpers ---------- */
const mk = (w, h) => { const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; };
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const fmtSize = (n) => (n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
let toastTimer;
function toast(msg) { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), 3200); }
const busy = (on, msg) => { $('busy').hidden = !on; if (msg) $('busy').textContent = msg; };
const page = () => state.doc && state.doc.pages[state.doc.cur];
const toBlob = (c, type = 'image/jpeg', q = 0.92) => new Promise((r) => c.toBlob(r, type, q));
const toBytes = async (c, type, q) => new Uint8Array(await (await toBlob(c, type, q)).arrayBuffer());

/* ---------- image pipeline ---------- */
function lumaPercentiles(canvas, ps) {
  const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
  const hist = new Uint32Array(256); let n = 0;
  for (let i = 0; i < data.length; i += 4) { hist[(data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8]++; n++; }
  return ps.map((p) => { let acc = 0; const target = n * p; for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= target) return v; } return 255; });
}

function applyLevels(c, lo, hi) {
  const ctx = c.getContext('2d'); const img = ctx.getImageData(0, 0, c.width, c.height); const d = img.data;
  const lut = new Uint8ClampedArray(256); const span = Math.max(1, hi - lo);
  for (let v = 0; v < 256; v++) lut[v] = ((v - lo) / span) * 255;
  for (let i = 0; i < d.length; i += 4) { d[i] = lut[d[i]]; d[i + 1] = lut[d[i + 1]]; d[i + 2] = lut[d[i + 2]]; }
  ctx.putImageData(img, 0, 0);
}

function sharpen(c, amount) {
  const w = c.width, h = c.height; const ctx = c.getContext('2d');
  const src = ctx.getImageData(0, 0, w, h); const out = ctx.createImageData(w, h);
  const s = src.data, o = out.data; const a = amount, center = 1 + 4 * a;
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - 1), y1 = Math.min(h - 1, y + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - 1), x1 = Math.min(w - 1, x + 1);
      const i = (y * w + x) * 4, u = (y0 * w + x) * 4, dn = (y1 * w + x) * 4, l = (y * w + x0) * 4, r = (y * w + x1) * 4;
      o[i] = center * s[i] - a * (s[u] + s[dn] + s[l] + s[r]);
      o[i + 1] = center * s[i + 1] - a * (s[u + 1] + s[dn + 1] + s[l + 1] + s[r + 1]);
      o[i + 2] = center * s[i + 2] - a * (s[u + 2] + s[dn + 2] + s[l + 2] + s[r + 2]);
      o[i + 3] = 255;
    }
  }
  ctx.putImageData(out, 0, 0);
}

/** Render base + adjustments. maxDim limits the longest side (preview); falsy = full resolution. */
function process(p, maxDim) {
  const b = p.base; const k = maxDim ? Math.min(1, maxDim / Math.max(b.width, b.height)) : 1;
  const w = Math.round(b.width * k), h = Math.round(b.height * k);
  const a = p.adj;
  let cur = mk(w, h); let ctx = cur.getContext('2d'); ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); ctx.drawImage(b, 0, 0, w, h);
  if (a.levels) applyLevels(cur, a.levels[0], a.levels[1]);
  const filters = [];
  if (a.brightness !== 100) filters.push(`brightness(${a.brightness}%)`);
  if (a.contrast !== 100) filters.push(`contrast(${a.contrast}%)`);
  if (a.saturation !== 100) filters.push(`saturate(${a.saturation}%)`);
  if (a.gray) filters.push('grayscale(1)');
  if (filters.length) {
    const out = mk(w, h); const o = out.getContext('2d'); o.filter = filters.join(' '); o.drawImage(cur, 0, 0); cur = out;
  }
  if (a.sharpen > 0) sharpen(cur, (a.sharpen / 100) * 1.2);
  return cur;
}

/* ---------- loading documents ---------- */
async function loadDoc(rec) {
  if (state.docs.has(rec.id)) return state.docs.get(rec.id);
  busy(true, 'Loading…');
  try {
    const { data, mime } = await api.read(rec.id);
    const bytes = new Uint8Array(data);
    const pages = [];
    if (mime === 'application/pdf') {
      const pdf = await pdfjsLib.getDocument({ data: bytes, isEvalSupported: false }).promise;
      const n = Math.min(pdf.numPages, MAX_PDF_PAGES);
      for (let i = 1; i <= n; i++) {
        busy(true, `Rendering page ${i} / ${n}…`);
        const pg = await pdf.getPage(i); const vp = pg.getViewport({ scale: PDF_SCALE });
        const c = mk(vp.width, vp.height); const cx = c.getContext('2d');
        cx.fillStyle = '#fff'; cx.fillRect(0, 0, c.width, c.height);
        await pg.render({ canvasContext: cx, viewport: vp }).promise;
        pages.push({ base: c, orig: c, adj: DEFAULT_ADJ(), undo: [], dpi: 72 * PDF_SCALE });
      }
      if (pdf.numPages > n) toast(`Only the first ${n} pages were loaded`);
    } else {
      const bmp = await createImageBitmap(new Blob([bytes], { type: mime }), { imageOrientation: 'from-image' });
      const c = mk(bmp.width, bmp.height); c.getContext('2d').drawImage(bmp, 0, 0); bmp.close();
      pages.push({ base: c, orig: c, adj: DEFAULT_ADJ(), undo: [], dpi: 0 });
    }
    const doc = { rec, pages, cur: 0 };
    state.docs.set(rec.id, doc);
    return doc;
  } finally { busy(false); }
}

let openSeq = 0;
async function openFile(rec) {
  const seq = ++openSeq; let doc;
  try { doc = await loadDoc(rec); } catch (e) { console.error(e); toast('Could not open this file'); return; }
  if (seq !== openSeq) return; // a newer open request superseded this one
  state.doc = doc; rec.fresh = false; renderList(); buildStrip(); syncControls(); draw(); setTab(state.tab, true);
  $('title').textContent = rec.name; $('title').classList.remove('muted');
  for (const id of ['saveJpg', 'savePdf', 'printPage', 'printAll']) $(id).disabled = false;
  $('placeholder').hidden = true; $('frame').hidden = false;
}

/* ---------- drawing ---------- */
function draw() {
  const p = page(); if (!p) return;
  const out = process(p, PREVIEW_MAX);
  view.width = out.width; view.height = out.height; vctx.drawImage(out, 0, 0);
  $('undo').disabled = !p.undo.length;
  $('reset').disabled = !(p.undo.length || p.base !== p.orig || JSON.stringify(p.adj) !== JSON.stringify(DEFAULT_ADJ()));
  layoutCrop(); updateSheetSoon();
  const t = strip().children[state.doc.cur]; if (t) { const c = t.getContext('2d'); c.clearRect(0, 0, t.width, t.height); c.drawImage(out, 0, 0, t.width, t.height); }
}
const strip = () => $('strip');
function buildStrip() {
  const s = strip(); s.textContent = '';
  if (state.doc.pages.length < 2) return;
  state.doc.pages.forEach((p, i) => {
    const r = p.base.width / p.base.height; const t = mk(72 * r, 72); t.className = i === state.doc.cur ? 'on' : '';
    t.getContext('2d').drawImage(p.base, 0, 0, t.width, t.height);
    t.onclick = () => { state.doc.cur = i; [...s.children].forEach((c, j) => c.classList.toggle('on', j === i)); syncControls(); draw(); resetCrop(); };
    s.append(t);
  });
}

/* ---------- adjustments UI ---------- */
const sliders = ['brightness', 'contrast', 'saturation', 'sharpen'];
function syncControls() {
  const p = page(); if (!p) return;
  for (const k of sliders) { $(k).value = p.adj[k]; document.querySelector(`output[data-for=${k}]`).textContent = p.adj[k]; }
  $('gray').checked = p.adj.gray;
}
let raf = 0; const soon = (fn) => { cancelAnimationFrame(raf); raf = requestAnimationFrame(fn); };
for (const k of sliders) {
  $(k).addEventListener('input', () => { const p = page(); if (!p) return; p.adj[k] = +$(k).value; document.querySelector(`output[data-for=${k}]`).textContent = $(k).value; soon(draw); });
}
$('gray').addEventListener('change', () => { const p = page(); if (p) { p.adj.gray = $('gray').checked; draw(); } });
$('resetAdj').onclick = () => { const p = page(); if (p) { p.adj = DEFAULT_ADJ(); syncControls(); draw(); } };

$('auto').onclick = () => {
  const p = page(); if (!p) return; busy(true, 'Enhancing…');
  setTimeout(() => {
    const tmp = mk(Math.min(p.base.width, 800), Math.min(p.base.width, 800) * p.base.height / p.base.width);
    tmp.getContext('2d').drawImage(p.base, 0, 0, tmp.width, tmp.height);
    const [lo, hi] = lumaPercentiles(tmp, [0.005, 0.995]);
    p.adj = { ...DEFAULT_ADJ(), levels: hi - lo > 20 ? [lo, hi] : null, contrast: 105, saturation: 108, sharpen: 25 };
    syncControls(); draw(); busy(false);
  }, 20);
};
$('docmode').onclick = () => {
  const p = page(); if (!p) return; busy(true, 'Cleaning document…');
  setTimeout(() => {
    const tmp = mk(Math.min(p.base.width, 800), Math.min(p.base.width, 800) * p.base.height / p.base.width);
    tmp.getContext('2d').drawImage(p.base, 0, 0, tmp.width, tmp.height);
    const [lo, paper] = lumaPercentiles(tmp, [0.02, 0.6]);
    p.adj = { ...DEFAULT_ADJ(), gray: true, levels: [Math.min(lo, 90), clamp(paper - 8, 120, 250)], contrast: 115, sharpen: 45 };
    syncControls(); draw(); busy(false);
  }, 20);
};

/* ---------- geometry (committed, undoable) ---------- */
function commit(newBase) { const p = page(); p.undo.push(p.base); if (p.undo.length > 15) p.undo.shift(); p.base = newBase; resetCrop(); draw(); refreshThumb(); }
function refreshThumb() { /* thumb is redrawn in draw() */ }
function rotate(deg) {
  const p = page(); if (!p) return; const b = p.base; const swap = deg % 180 !== 0;
  const c = mk(swap ? b.height : b.width, swap ? b.width : b.height); const x = c.getContext('2d');
  x.translate(c.width / 2, c.height / 2); x.rotate((deg * Math.PI) / 180); x.drawImage(b, -b.width / 2, -b.height / 2);
  commit(c);
}
$('rotL').onclick = () => rotate(270); $('rotR').onclick = () => rotate(90);
$('flipH').onclick = () => { const p = page(); if (!p) return; const b = p.base; const c = mk(b.width, b.height); const x = c.getContext('2d'); x.translate(b.width, 0); x.scale(-1, 1); x.drawImage(b, 0, 0); commit(c); };
$('undo').onclick = () => { const p = page(); if (p && p.undo.length) { p.base = p.undo.pop(); resetCrop(); draw(); } };
$('reset').onclick = () => { const p = page(); if (!p) return; p.base = p.orig; p.undo = []; p.adj = DEFAULT_ADJ(); syncControls(); resetCrop(); draw(); };

/* ---------- crop overlay (normalised 0..1 coordinates) ---------- */
const cropEl = $('crop');
function aspectPx() { // width/height ratio in pixels; 0 = free
  if (state.tab === 'passport') { const [w, h] = $('ppSize').value.split('x').map(Number); return w / h; }
  return +$('cropAspect').value;
}
function resetCrop() {
  const p = page(); if (!p) return; const ar = aspectPx(); const W = p.base.width, H = p.base.height;
  let nw = 0.9, nh = 0.9;
  if (ar) { nh = Math.min(0.9, (0.9 * W) / (H * ar)); nw = (nh * H * ar) / W; if (nw > 0.9) { nw = 0.9; nh = (nw * W) / (H * ar); } }
  state.crop = { x: (1 - nw) / 2, y: (1 - nh) / 2, w: nw, h: nh };
  layoutCrop(); updateSheetSoon();
}
function layoutCrop() {
  const on = state.tab === 'crop' || state.tab === 'passport';
  cropEl.hidden = !on || !page(); $('guide').hidden = state.tab !== 'passport';
  if (cropEl.hidden || !state.crop) return;
  const c = state.crop; const s = cropEl.style;
  s.left = c.x * 100 + '%'; s.top = c.y * 100 + '%'; s.width = c.w * 100 + '%'; s.height = c.h * 100 + '%';
}
let drag = null;
cropEl.addEventListener('pointerdown', (e) => {
  e.preventDefault(); cropEl.setPointerCapture(e.pointerId);
  const r = view.getBoundingClientRect(); const c = { ...state.crop };
  drag = { mode: e.target.dataset.h || 'move', sx: e.clientX, sy: e.clientY, r, c };
});
cropEl.addEventListener('pointermove', (e) => {
  if (!drag) return; const { r, c, mode } = drag; const p = page();
  const dx = (e.clientX - drag.sx) / r.width, dy = (e.clientY - drag.sy) / r.height;
  if (mode === 'move') {
    state.crop = { ...c, x: clamp(c.x + dx, 0, 1 - c.w), y: clamp(c.y + dy, 0, 1 - c.h) };
  } else {
    const ax = mode.includes('w') ? c.x + c.w : c.x, ay = mode.includes('n') ? c.y + c.h : c.y; // anchor corner
    const px = clamp((e.clientX - r.left) / r.width, 0, 1), py = clamp((e.clientY - r.top) / r.height, 0, 1);
    const sx = px >= ax ? 1 : -1, sy = py >= ay ? 1 : -1;
    let nw = Math.abs(px - ax), nh = Math.abs(py - ay); const ar = aspectPx();
    if (ar) {
      const k = (p.base.width) / (p.base.height * ar); // nh = nw * k
      const maxW = Math.min(sx > 0 ? 1 - ax : ax, (sy > 0 ? 1 - ay : ay) / k);
      nw = Math.min(Math.max(nw, nh / k), maxW); nh = nw * k;
    }
    if (nw < 0.04 || nh < 0.04) return;
    state.crop = { x: sx > 0 ? ax : ax - nw, y: sy > 0 ? ay : ay - nh, w: nw, h: nh };
  }
  layoutCrop(); updateSheetSoon();
});
const endDrag = () => { drag = null; };
cropEl.addEventListener('pointerup', endDrag); cropEl.addEventListener('pointercancel', endDrag);

$('cropAspect').onchange = resetCrop;
$('cropApply').onclick = () => {
  const p = page(); if (!p || !state.crop) return; const c = state.crop; const b = p.base;
  const out = mk(c.w * b.width, c.h * b.height);
  out.getContext('2d').drawImage(b, c.x * b.width, c.y * b.height, out.width, out.height, 0, 0, out.width, out.height);
  commit(out);
};

/* ---------- tabs ---------- */
function setTab(t, silent) {
  state.tab = t;
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === t));
  document.querySelectorAll('.tab').forEach((s) => (s.hidden = s.id !== 'tab-' + t));
  if (!silent || t !== 'enhance') resetCrop(); else layoutCrop();
}
document.querySelectorAll('#tabs button').forEach((b) => (b.onclick = () => setTab(b.dataset.tab)));

/* ---------- passport sheet ---------- */
const MM = (mm, dpi = 300) => Math.round((mm / 25.4) * dpi);
function sheetLayout() {
  const [pw, ph] = $('ppSize').value.split('x').map(Number);
  let [W, H] = $('ppPaper').value.split('x').map(Number);
  const margin = 4, gap = 2;
  const fit = (w, h) => ({ cols: Math.max(0, Math.floor((w - 2 * margin + gap) / (pw + gap))), rows: Math.max(0, Math.floor((h - 2 * margin + gap) / (ph + gap))) });
  let best = { W, H, ...fit(W, H) };
  const alt = { W: H, H: W, ...fit(H, W) };
  if (alt.cols * alt.rows > best.cols * best.rows) best = alt;
  const max = best.cols * best.rows; const want = +$('ppCopies').value;
  const count = want > 0 ? Math.min(want, max) : max;
  return { pw, ph, margin, gap, count, ...best };
}
function buildSheet(photo, dpi) {
  const L = sheetLayout(); const cv = mk(MM(L.W, dpi), MM(L.H, dpi)); const x = cv.getContext('2d');
  x.fillStyle = '#fff'; x.fillRect(0, 0, cv.width, cv.height); x.imageSmoothingQuality = 'high';
  if (!L.count) return { cv, L };
  const usedCols = Math.min(L.cols, L.count), usedRows = Math.ceil(L.count / L.cols);
  const gw = usedCols * L.pw + (usedCols - 1) * L.gap, gh = usedRows * L.ph + (usedRows - 1) * L.gap;
  const ox = (L.W - gw) / 2, oy = (L.H - gh) / 2;
  for (let i = 0; i < L.count; i++) {
    const cx = ox + (i % L.cols) * (L.pw + L.gap), cy = oy + Math.floor(i / L.cols) * (L.ph + L.gap);
    x.drawImage(photo, MM(cx, dpi), MM(cy, dpi), MM(L.pw, dpi), MM(L.ph, dpi));
    if ($('ppCut').checked) { x.strokeStyle = '#999'; x.lineWidth = Math.max(1, dpi / 150); x.strokeRect(MM(cx, dpi), MM(cy, dpi), MM(L.pw, dpi), MM(L.ph, dpi)); }
  }
  return { cv, L };
}
function croppedPhoto(maxDim) { // processed + cropped to the passport box, background filled
  const p = page(); const out = process(p, maxDim); const c = state.crop;
  const ph = mk(c.w * out.width, c.h * out.height); const x = ph.getContext('2d');
  x.fillStyle = $('ppBg').value; x.fillRect(0, 0, ph.width, ph.height); x.imageSmoothingQuality = 'high';
  x.drawImage(out, c.x * out.width, c.y * out.height, ph.width, ph.height, 0, 0, ph.width, ph.height);
  return ph;
}
let sheetRaf = 0;
function updateSheetSoon() {
  if (state.tab !== 'passport' || !page() || !state.crop) return;
  cancelAnimationFrame(sheetRaf);
  sheetRaf = requestAnimationFrame(() => {
    const { cv, L } = buildSheet(croppedPhoto(900), 100); const s = $('sheet');
    s.width = cv.width; s.height = cv.height; s.getContext('2d').drawImage(cv, 0, 0);
    $('ppInfo').textContent = `${L.count} photo${L.count === 1 ? '' : 's'} · ${L.pw}×${L.ph} mm · sheet ${L.W}×${L.H} mm`;
  });
}
['ppSize', 'ppPaper', 'ppCopies', 'ppBg', 'ppCut'].forEach((id) => $(id).addEventListener('input', () => { if (id === 'ppSize') resetCrop(); updateSheetSoon(); }));
async function sheetCanvas() { const { cv, L } = buildSheet(croppedPhoto(0), 300); return { cv, L }; }
$('ppPrint').onclick = async () => {
  if (!page()) return; busy(true, 'Preparing sheet…');
  try {
    const { cv, L } = await sheetCanvas(); const url = cv.toDataURL('image/jpeg', 0.95);
    const res = await api.print({ pages: [url], pageCss: `${L.W}mm ${L.H}mm` });
    if (res && !res.ok && res.reason && res.reason !== 'cancelled') toast('Print failed: ' + res.reason);
  } catch (e) { toast('Print failed'); console.error(e); } finally { busy(false); }
};
$('ppSave').onclick = async () => {
  if (!page()) return; const { cv } = await sheetCanvas(); const data = await toBytes(cv, 'image/jpeg', 0.95);
  const r = await api.save({ defaultName: 'passport-sheet.jpg', data, ext: 'jpg' }); if (r) toast('Saved');
};

/* ---------- export / print ---------- */
const baseName = () => (state.doc.rec.name || 'file').replace(/\.[^.]+$/, '');
$('saveJpg').onclick = async () => {
  const p = page(); busy(true, 'Saving…');
  try { const data = await toBytes(process(p, 0), 'image/jpeg', 0.95); const r = await api.save({ defaultName: `${baseName()}-edited.jpg`, data, ext: 'jpg' }); if (r) toast('Saved'); }
  finally { busy(false); }
};
$('printPage').onclick = () => doPrint([page()]);
$('printAll').onclick = () => doPrint(state.doc.pages);
async function doPrint(pages) {
  busy(true, 'Preparing print…');
  try {
    const urls = pages.map((p) => process(p, 0).toDataURL('image/jpeg', 0.92));
    const res = await api.print({ pages: urls });
    if (res && !res.ok && res.reason && res.reason !== 'cancelled') toast('Print failed: ' + res.reason);
  } catch (e) { toast('Print failed'); console.error(e); } finally { busy(false); }
}
$('savePdf').onclick = async () => {
  busy(true, 'Building PDF…');
  try {
    const out = [];
    for (const p of state.doc.pages) {
      const c = process(p, 0); const jpeg = await toBytes(c, 'image/jpeg', 0.9);
      let wp, hp;
      if (p.dpi) { wp = (c.width * 72) / p.dpi; hp = (c.height * 72) / p.dpi; }
      else { const land = c.width > c.height; const bw = land ? 842 : 595, bh = land ? 595 : 842; const k = Math.min(bw / c.width, bh / c.height); wp = c.width * k; hp = c.height * k; }
      out.push({ jpeg, w: c.width, h: c.height, wp, hp });
    }
    const r = await api.save({ defaultName: `${baseName()}-edited.pdf`, data: makePdf(out), ext: 'pdf' }); if (r) toast('Saved');
  } catch (e) { toast('Could not build PDF'); console.error(e); } finally { busy(false); }
};

function makePdf(pages) {
  const enc = new TextEncoder(); const chunks = []; const offs = []; let len = 0;
  const push = (u) => { chunks.push(u); len += u.length; }; const str = (s) => push(enc.encode(s));
  const begin = (n) => { offs[n] = len; str(`${n} 0 obj\n`); };
  push(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));
  begin(1); str('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  begin(2); str(`<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${3 + 3 * i} 0 R`).join(' ')}] >>\nendobj\n`);
  pages.forEach((p, i) => {
    const pg = 3 + 3 * i, ct = pg + 1, im = pg + 2; const f = (n) => n.toFixed(2);
    begin(pg); str(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${f(p.wp)} ${f(p.hp)}] /Resources << /XObject << /Im0 ${im} 0 R >> >> /Contents ${ct} 0 R >>\nendobj\n`);
    const content = `q ${f(p.wp)} 0 0 ${f(p.hp)} 0 0 cm /Im0 Do Q`;
    begin(ct); str(`<< /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj\n`);
    begin(im); str(`<< /Type /XObject /Subtype /Image /Width ${p.w} /Height ${p.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpeg.length} >>\nstream\n`);
    push(p.jpeg); str('\nendstream\nendobj\n');
  });
  const n = 3 + 3 * pages.length; const xref = len;
  str(`xref\n0 ${n}\n0000000000 65535 f \n`);
  for (let i = 1; i < n; i++) str(String(offs[i]).padStart(10, '0') + ' 00000 n \n');
  str(`trailer\n<< /Size ${n} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  const outBytes = new Uint8Array(len); let o = 0; for (const c of chunks) { outBytes.set(c, o); o += c.length; }
  return outBytes;
}

/* ---------- sidebar ---------- */
function renderList() {
  const ul = $('files'); ul.textContent = ''; $('empty').hidden = state.files.length > 0;
  for (const rec of state.files) {
    const li = document.createElement('li');
    if (state.doc && state.doc.rec.id === rec.id) li.classList.add('on'); if (rec.fresh) li.classList.add('new');
    const ic = document.createElement('span'); ic.className = 'ic'; ic.textContent = rec.mime === 'application/pdf' ? '📄' : '🖼';
    const nm = document.createElement('span'); nm.className = 'nm';
    const b = document.createElement('b'); b.textContent = rec.name; const s = document.createElement('small');
    s.textContent = `${fmtSize(rec.size)} · ${new Date(rec.receivedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`; nm.append(b, s);
    const x = document.createElement('button'); x.className = 'x'; x.title = 'Delete'; x.textContent = '✕';
    x.onclick = async (e) => {
      e.stopPropagation(); if (!confirm(`Delete "${rec.name}"?`)) return;
      await api.remove(rec.id); state.files = state.files.filter((f) => f !== rec); state.docs.delete(rec.id);
      if (state.doc && state.doc.rec === rec) { state.doc = null; $('frame').hidden = true; $('placeholder').hidden = false; $('title').textContent = 'Select a file'; strip().textContent = ''; for (const id of ['saveJpg', 'savePdf', 'printPage', 'printAll', 'undo', 'reset']) $(id).disabled = true; cropEl.hidden = true; }
      renderList();
    };
    li.append(ic, nm, x); li.onclick = () => openFile(rec); ul.append(li);
  }
}

let curUrl = '';
function showInfo(info) {
  curUrl = info.url; $('qr').src = info.qr; $('url').textContent = info.url; $('url').title = info.url;
  $('online').checked = !!info.online; $('online').disabled = false;
  document.querySelector('.qrcard').classList.toggle('on', !!info.online); document.querySelector('.url').classList.toggle('on', !!info.online);
  $('onlineState').textContent = info.online ? 'On · anyone with this QR can send files, from any network. Turn off when done.' : 'Off · works on the same Wi‑Fi only.';
  document.querySelector('.online').hidden = !!info.relay;
  if (info.relay) {
    const st = { connected: '☁ Relay connected. Files arrive instantly.', connecting: '☁ Connecting to relay…', reconnecting: '☁ Relay offline, retrying…', 'bad-token': '☁ Relay rejected the token. Re-run setup.', error: '☁ Relay error' }[info.relayStatus] || '';
    $('hintNet').textContent = 'Works from any network, even when this PC is off. ' + st;
  } else
  $('hintNet').textContent = info.online ? 'Works from any network (Wi‑Fi or mobile data).' : 'Phone and PC must be on the same Wi‑Fi.';
  $('onlineHelp').hidden = true;
  if (info.error && info.error !== 'not-installed') toast(info.error);
}
$('online').onchange = async () => {
  const want = $('online').checked; $('online').disabled = true; $('onlineState').textContent = want ? 'Connecting…' : 'Turning off…';
  const i = await api.setOnline(want); showInfo(i);
  if (i.error === 'not-installed') { $('onlineHelp').hidden = false; $('onlineState').textContent = 'cloudflared is not installed.'; }
  else if (i.error) toast('Online mode failed: ' + i.error);
};
async function init() {
  const info = await api.info(); showInfo(info); api.onInfo(showInfo);
  $('copy').onclick = async () => { try { await navigator.clipboard.writeText(curUrl); toast('Link copied'); } catch (_) { toast(curUrl); } };
  $('folder').onclick = () => api.openFolder();
  state.files = await api.list(); renderList();
  api.onReceived((rec) => { rec.fresh = true; state.files.unshift(rec); renderList(); toast(`Received ${rec.name}`); if (!state.doc && !openSeq) openFile(rec); });
}
init();
