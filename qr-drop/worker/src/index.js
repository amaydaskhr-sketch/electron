// QR Drop relay: fixed public upload link that works even while the PC is off.
// The Worker only authenticates and forwards; the Inbox Durable Object stores files until the PC picks them up.
import { uploadPage } from '../../src/upload-page.js';
export { Inbox } from './inbox.js';

const MAX_FILE_MB = 20;
const MAX_BODY = (MAX_FILE_MB + 1) * 1024 * 1024;
const enc = new TextEncoder();
const page = uploadPage('Send to PC', {
  maxFiles: 20, maxMb: MAX_FILE_MB,
  blurb: 'Choose PDFs or photos. They are delivered securely to the owner’s computer.',
  netError: 'Connection problem. Please check your internet and try again.',
});

function same(a, b) {
  const x = enc.encode(String(a)), y = enc.encode(String(b));
  return x.length === y.length && crypto.subtle.timingSafeEqual(x, y);
}
const baseHeaders = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
const text = (body, status = 200, type = 'text/plain; charset=utf-8', extra = {}) =>
  new Response(body, { status, headers: { ...baseHeaders, 'Content-Type': type, ...extra } });

export default {
  async fetch(request, env) {
    if (!env.UPLOAD_KEY || !env.RECEIVER_TOKEN) return text('Relay is not configured', 503);
    const url = new URL(request.url);
    const inbox = () => env.INBOX.get(env.INBOX.idFromName('main'));

    // ---- phone side ----
    let m = url.pathname.match(/^\/u\/([\w-]{8,64})(\/upload)?$/);
    if (m) {
      if (!same(m[1], env.UPLOAD_KEY)) return text('Not found', 404);
      if (!m[2] && request.method === 'GET') {
        return text(page, 200, 'text/html; charset=utf-8', {
          'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src data: blob:",
        });
      }
      if (m[2] && request.method === 'POST') {
        const len = Number(request.headers.get('content-length'));
        if (!len || len > MAX_BODY) return text(JSON.stringify({ error: `Each file must be under ${MAX_FILE_MB} MB` }), 413, 'application/json');
        return inbox().fetch(new Request('https://inbox/upload', request));
      }
      return text('Method not allowed', 405);
    }

    // ---- PC side (Bearer token) ----
    if (url.pathname.startsWith('/api/')) {
      const auth = request.headers.get('authorization') || '';
      if (!auth.startsWith('Bearer ') || !same(auth.slice(7), env.RECEIVER_TOKEN)) return text('Unauthorized', 401);
      if (url.pathname === '/api/ws') return inbox().fetch(new Request('https://inbox/ws', request));
      m = url.pathname.match(/^\/api\/file\/([\w-]+)$/);
      if (m && (request.method === 'GET' || request.method === 'DELETE')) return inbox().fetch(new Request('https://inbox/file/' + m[1], request));
      return text('Not found', 404);
    }
    return text('Not found', 404);
  },
};
