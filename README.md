# BD Rail Matrix (Web App — SiteGround / cPanel Ready)

Ultra-lightweight, zero-framework, open-source **web app** for inspecting live Bangladesh Railway `Origin × Destination` seat availability matrices using your own active browser session.

> **Disclaimer:** This is an **unofficial, open-source informational tool** not affiliated with, endorsed by, or connected to **Bangladesh Railway** or **Shohoz-Synesis-Vincen JV**. It is strictly read-only—always book tickets directly on [https://eticket.railway.gov.bd/](https://eticket.railway.gov.bd/).

---

## How It Works

- **On SiteGround / cPanel (Production)**: Upload the contents of `dist/` (including `.htaccess` and `api/shohoz.php`) to your domain's `public_html/` (or subdomain root). Apache rewrites `/api/shohoz/*` to [public/api/shohoz.php](./public/api/shohoz.php), which uses PHP cURL to forward only the two allowlisted Shohoz endpoints (`search-trips-v2` and `train-routes`) and bypass browser CORS errors.
- **Locally (Development)**: Vite's built-in proxy in [vite.config.ts](./vite.config.ts) forwards `/api/shohoz/*` identically when running `npm run dev`.
- **Privacy**: Your session headers (`token`, `x-device-key`, `x-device-id`) are stored only in your browser's `localStorage` (`bd_rail_matrix_session`). The PHP proxy never logs or stores them on the server and rejects cross-origin requests from other sites.

---

## Build & Upload to SiteGround

1. Install **Node.js 22+** (or 20+ LTS) on your computer.
2. Build the production `dist/` folder:

   ```bash
   npm install
   npm run build
   ```

3. Open **SiteGround Site Tools → Site → File Manager**.
4. Go to your domain or subdomain root (e.g. `public_html/`). *(Use a domain or subdomain root rather than a subfolder so `/api/shohoz/*` resolves cleanly.)*
5. Enable **Show Hidden Files** in File Manager and upload **everything inside `dist/`**, making sure these are present:
   - `index.html`
   - `.htaccess`
   - `api/shohoz.php`
   - `assets/`
   - `icons/`
6. Open your domain over **HTTPS** (`https://yourdomain.com/`), click **Disconnected - Set Session**, and connect your session via **1-Click Bookmarklet** (drag the `Sync BD Rail Session` button to your bookmarks bar and click it while logged in on `eticket.railway.gov.bd`) or using the DevTools helper snippet.

> **Notes for SiteGround**
> - Make sure PHP cURL is enabled (enabled by default on SiteGround) and PHP is **8.0+**.
> - If you see `403` or `429` responses from `railspaapi.shohoz.com`, check that your site uses HTTPS and note that outbound requests originate from your SiteGround server IP.

---

## Local Development & Verification

```bash
npm run dev            # Local server at http://127.0.0.1:5173 with Vite proxy
npm run typecheck      # Strict TypeScript compiler check (tsc --noEmit)
npm run lint           # ESLint flat-config static analysis
npm run format:check   # Prettier code style verification
npm run test:coverage  # Vitest + happy-dom unit/DOM suite with V8 coverage
npm run build          # Production Vite build + JS bundle report + PHP file check
npm run verify         # Run all checks and build together
```

---

## Key Features

- **164 Official Trains**: Offline fallback catalog in [src/data/trains.json](./src/data/trains.json) plus live stops, arrival/departure times, and running weekdays via `POST /api/shohoz/v1.0/web/train-routes`.
- **Dual-Sticky Matrix Grid**: Sticky origin column and destination header with `O(1)` incremental updates, color-coded availability tiers, and Light/Dark themes.
- **2-Leg Split-Ticket Suggestions**: Click any cell to inspect direct availability plus same-train split-ticket combinations with direct links to `eticket.railway.gov.bd`.
- **Paced Queue & Caching**: 60-second in-memory cache, `1100 ms` spacing between requests, retry/backoff for `429`/`5xx`, and cooldown/auth-expiry circuit breakers.
- **CSV / TSV Export**: One-click CSV download or clipboard copy with formula-injection neutralization.

---

## License

MIT © [Md Alhaz Mondal Hredhay (`hredhayxz`)](https://github.com/hredhayxz)
