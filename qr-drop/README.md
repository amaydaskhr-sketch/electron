# QR Drop

Desktop app (Electron). Shows a QR code; anyone on the same Wi‑Fi scans it, picks PDFs/photos (or takes a photo) and they land on your PC instantly, ready to edit and print.

## Browser edition (no Electron needed) — easiest
```bash
npm install
npm run web          # or double-click start-web.bat (Windows) / start-web.sh (Mac/Linux)
```
- Opens the **receiver** on your PC at `http://localhost:3000` (QR code, live inbox, editor, passport, print). New photos appear instantly with a beep; no refresh.
- The QR opens the **upload website** on the phone (phone camera / Google Lens both work). Same Wi‑Fi by default; tick **Online mode** for any network (needs `cloudflared`, see below).
- The receiver listens on `localhost` only and is never exposed, even in Online mode. Only the upload page is public.
- Files are saved in `~/QR-Drop-Received` (override with `QRDROP_DATA`). Env: `ADMIN_PORT`, `UPLOAD_PORT`, `NO_OPEN=1`.

## Run (desktop app)
```bash
npm install
npm start          # launch the app
npm test           # upload-server tests
npm run dist       # build installer (Windows .exe / macOS .dmg / Linux AppImage) on that OS
```

## Features
- **Receive**: QR → mobile upload page (multi-file, camera button, progress). Files saved in the app's `received` folder (button: *Open folder*).
- **Enhance**: auto-enhance, document/scan mode, brightness, contrast, saturation, sharpen, B&W, rotate, flip, undo/reset.
- **Crop**: free or fixed aspect, drag handles.
- **Passport**: sizes 35×45, 2×2 in, 33×48, 40×50, 25×35 mm; paper 4×6, 5×7, A4, Letter; auto-fills the sheet (or choose copies), background colour, cut lines, 300 dpi.
- **PDF**: pages are rendered for editing; save the result as PDF or image.
- **Print**: current page, all pages, or passport sheet (system print dialog).

## Security
- Random per-session token in the URL; wrong URL → 404.
- Only private-network clients are accepted (LAN / hotspot / Tailscale).
- Files validated by content (PDF/JPG/PNG/WebP magic bytes), 50 MB and 20-file limit; original names never used as paths.
- Upload page only; the editor is not reachable from the network. Renderer is sandboxed with a strict CSP.
- The token changes every launch, so old QR codes stop working.

## Cloud relay — permanent QR, works even when the PC is off (free)
A tiny Cloudflare Worker + Durable Object gives you a **fixed link** (`https://qr-drop-relay.<you>.workers.dev/u/<secret>`). Print the QR once and keep using it.
Phone uploads go to the relay; your PC receives them **instantly** over a WebSocket, saves them locally and the relay deletes its copy. Files uploaded while the PC is off wait (max 7 days) and arrive when you start the app.

One-time setup (free Cloudflare account, no card, no domain):
```bash
npm install
npm run relay:setup      # logs in via browser, deploys, sets random secrets, writes relay.json
npm run web              # the QR now points to the permanent link
```
- `relay.json` holds your receiver token. Keep it private (it is git-ignored). Delete it to go back to local/Online mode.
- Re-run `npm run relay:setup` to update the relay; your link stays the same (the secret is reused). To invalidate the link, delete `relay.json` and run setup again.
- Free-plan limits: 20 MB per file, 500 MB waiting at once, 30 uploads/min per visitor.
- **Trade-off:** in relay mode files pass through (and wait on) Cloudflare for a short time. Use plain local mode or Online mode if files must never leave your network.
- The receiver page itself still runs only on `localhost`.
- Tests: `npm run test:relay` runs the real Worker under Cloudflare's local runtime (`workerd`).

## Online mode (any network, free, no cloud storage)
Toggle **Online mode** in the sidebar. The app opens a free [Cloudflare Quick Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/do-more-with-tunnels/trycloudflare/) (no account) and the QR code switches to a public `https://….trycloudflare.com` link. Files still go straight to your PC, never to a cloud store.
- One-time install of `cloudflared`: Windows `winget install Cloudflare.cloudflared`, macOS `brew install cloudflared`, Linux see Cloudflare's download page. (The app deliberately does not download binaries for you.)
- Turning Online mode on or off **rotates the secret link**, so previously shared QR codes stop working.
- Public mode adds rate limits (120 requests/min, 30 uploads/min per visitor) and a 2 GB storage cap.
- The link changes every time; your PC must stay on and the app open. Quick Tunnels have no uptime guarantee, so it suits occasional use. For a permanent address you would need a free Cloudflare account and your own domain.
- Turn it off when you are not expecting files.

## Limits
- Without Online mode, phone and PC must share a Wi‑Fi network. Windows Firewall may ask to allow access on first run: allow *Private networks*.
- No automatic background removal for passport photos; use a plain wall and the background colour option.
