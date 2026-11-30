'use strict';
// Content-based type detection. Works on any Uint8Array (Node Buffer or Worker), no Node APIs.
const ascii = (b, s, e) => { let r = ''; for (let i = s; i < e; i++) r += String.fromCharCode(b[i]); return r; };
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function detectType(b) {
  if (!b || b.length < 12) return null;
  if (ascii(b, 0, 5) === '%PDF-') return { ext: '.pdf', mime: 'application/pdf' };
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { ext: '.jpg', mime: 'image/jpeg' };
  if (PNG.every((v, i) => b[i] === v)) return { ext: '.png', mime: 'image/png' };
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WEBP') return { ext: '.webp', mime: 'image/webp' };
  return null;
}
const safeLabel = (name) => String(name || 'file').replace(/[\u0000-\u001f<>:"/\\|?*]+/g, '_').slice(0, 80);

module.exports = { detectType, safeLabel };
