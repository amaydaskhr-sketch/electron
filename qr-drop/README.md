# QR Drop

Desktop app (Electron). Shows a QR code; anyone on the same Wi‑Fi scans it, picks PDFs/photos (or takes a photo) and they land on your PC instantly, ready to edit and print.

## Run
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

## Limits
- Same Wi‑Fi required (not over the internet). Windows Firewall may ask to allow access on first run: allow *Private networks*.
- No automatic background removal for passport photos; use a plain wall and the background colour option.
