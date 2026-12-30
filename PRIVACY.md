# Privacy Policy — BD Rail Matrix

**Last Updated:** 2026  
**Repository:** [https://github.com/hredhayxz/BD-Rail-Matrix-EXT](https://github.com/hredhayxz/BD-Rail-Matrix-EXT)  
**Maintainer:** Md Alhaz Mondal Hredhay (`hredhayxz`)

---

## 1. Single Purpose

**BD Rail Matrix** is an unofficial, read-only, open-source web application designed for **locally displaying Bangladesh Railway `Origin × Destination` seat availability matrices** using the user's active session headers from `https://eticket.railway.gov.bd/`.

It contains no auto-booking, ticket holding, payment handling, or checkout automation.

---

## 2. Zero External Tracking & Local Storage

- **Local Web App:** BD Rail Matrix operates client-side in your web browser. API requests to Bangladesh Railway endpoint are proxied locally via `/api/shohoz` (`shohoz.php` / Vite dev proxy) solely to bypass browser CORS constraints.
- **No Analytics or Telemetry:** No tracking pixels, cookies, error-reporting beacons, usage metrics, or behavioral analytics are collected or transmitted.
- **No Third-Party Sharing:** No personal or session data is sold, rented, or shared with any third party.
- **No Credential Collection:** The application never prompts for, reads, or stores passwords, phone numbers, email addresses, NID numbers, or payment information.

---

## 3. Local Session Handling (`token`, `x-device-key`, `x-device-id`)

When you connect your session via 1-click bookmarklet or quick-paste:

1. Session headers (`token`, `x-device-key`, `x-device-id`) are stored locally in your browser's `localStorage`.
2. Those headers are attached exclusively to direct read-only availability requests (`/v1.0/web/bookings/search-trips-v2`).
3. Session tokens are **never** transmitted to any third-party server or external service.
4. All seat availability results are kept temporarily in an in-memory cache (`60 seconds` TTL) and local storage cache (`15 minutes` TTL) to minimize API queries.

---

## 4. Contact & Security Reporting

If you have privacy questions, security concerns, or wish to report an issue:

- **GitHub Issues:** [https://github.com/hredhayxz/BD-Rail-Matrix-EXT/issues](https://github.com/hredhayxz/BD-Rail-Matrix-EXT/issues)
- **Security Policy:** See [SECURITY.md](./SECURITY.md)
- **Developer:** [Md Alhaz Mondal Hredhay (@hredhayxz)](https://github.com/hredhayxz)
