# Security Policy

## Privacy & Security Guarantee

**BD Rail Matrix** is engineered with strict security and privacy boundaries:

1. **Local Execution**: Standalone client-side web application using a local proxy (`shohoz.php` / Vite proxy) for CORS request handling.
2. **Zero Credential Harvesting**: The application never reads, prompts for, or stores user passwords, phone numbers, NIDs, or payment details.
3. **Local Session Storage**: Your session headers (`token`, `x-device-key`, `x-device-id`) are stored locally in `localStorage` in your browser and used exclusively to authenticate read-only seat queries with Bangladesh Railway's API.
4. **Read-Only Informational Design**: The application only performs read-only availability queries (`GET`) and never initiates seat locking, booking, holding, or payment mutations.
5. **Defense-in-Depth Hardening**:
   - Pure DOM text rendering (`textContent`) preventing Cross-Site Scripting (XSS).
   - Formula neutralization in CSV exports preventing Spreadsheet Formula Injection.

## Supported Versions

| Version | Supported          |
| ------- | ------------------ |
| 0.0.x   | :white_check_mark: |

## Reporting a Vulnerability

If you discover a security or privacy issue in **BD Rail Matrix**:

1. **Do not** open a public GitHub issue containing sensitive exploit details.
2. Report it privately via [GitHub Security Advisories](https://github.com/hredhayxz/BD-Rail-Matrix-EXT/security/advisories/new) on this repository.
3. Include clear reproduction steps, affected files, and impact assessment.

Maintainer (`@hredhayxz`) reviews all security reports promptly.
