# RD Dashboard Web App

RD Dashboard is a cloud-first operations dashboard for the 16 fixed RD Game
Zone stations. It manages live sessions, advance bookings, conflicts, history,
and a public customer TV board without requiring a shop PC or local server in
production.

## Production architecture

```text
Staff browser ── Firebase Email/Password ──> Supabase PostgreSQL + Realtime
       │                                             │
       │                                             ├─ Edge Functions → Google Sheets backup
       ├─ IndexedDB cache + mutation queue           │
       │                                             │
Public TV /display ── sanitized public RPC ──────────┘

Cloudflare Pages serves the React application.
```

- **Hosting:** Cloudflare Pages
- **Identity:** Firebase Email/Password
- **Authoritative data:** Supabase PostgreSQL with RLS
- **Live updates:** Supabase Realtime
- **Offline continuity:** IndexedDB cache and durable browser mutation queue
- **TV:** public, read-only `/display` with live sessions only
- **Reporting backup:** Supabase Edge Functions → Google Sheets monthly tabs

No production path uses Cloudflare Tunnel, SQLite, Express, Socket.IO, or a
shop-hosted computer. The old Node/SQLite implementation remains isolated only
for one-time data migration and legacy development reference.

## Local development

Install dependencies once:

```bash
npm install
npm run dev
```

`npm run dev` starts only the Vite client, which connects to the configured
Firebase/Supabase cloud project. Put the public browser configuration in a
local `.env` based on `.env.example`; never add secret keys to a `VITE_*`
variable.

Build the deployable application with:

```bash
npm run build
```

The static output is `client/dist`.

## Deployment

The complete deployment sequence is in
[Cloudflare Pages deployment](docs/CLOUDFLARE_DEPLOYMENT.md) and
[Supabase cloud cutover](docs/SUPABASE_CLOUD_CUTOVER.md).

**Production hosting:** Cloudflare Pages is connected to this GitHub repository
and uses the `main` branch for production deployments.

Important: applying database migrations, deploying Edge Functions, setting
server-side secrets, setting the Firebase staff custom claim, and sharing the
Google workbook are external provider actions. The repository contains the
required source and runbooks, but it intentionally does not attempt those
actions without the provider credentials.

## Latest Platform Capabilities & Recent Updates

- **Time Management Modes & Session Billing:** Fixed Duration, Open Timer, Advance Booking (group bookings, food pre-selection, and explicit advance refund tracking on cancellation), Next Available, running-session food persistence + order change audit log, atomic final session billing with historical price snapshots, admin unbilled session deletion, and admin session bill voiding.
- **POS Bills & Counter Register:** Standalone counter billing with setup rates and quantity gaming products, dynamic Admin Food Menu catalogue (categories, items, add-ons, media), Cash / UPI / Digital Wallet split settlements & receivables, 58mm thermal receipts, CSV/Excel/PDF financial exports, correction audits, and idempotent soft-void with wallet reversal.
- **Digital Members & Reconciled Activity Ledger:** Member card registration (custom numpad + optional opening credit), Cash/UPI top-ups, independent manual balance debits, expiry locking & renewal workflows, strict cluster-wide record link conflict resolution, overlap-free actual gaming duration (`tstzmultirange` + `23:30 IST` closing cap + split transfer segment attribution), anti-double-counted billed vs pending food provenance, live Supabase Realtime cross-page sync, and consolidated Member Profile & Activity Ledger views.
- **Security, Edge Enforcement & Verification:** Firebase Auth allowlist RBAC, single-active-device session enforcement across Cloudflare Pages Functions (`functions/api/*`) and PostgreSQL/PostgREST JWT `session_ver` validation (`20261227120000`), privacy-safe anonymized `/display`, zero npm dependency vulnerabilities, and full isolated PostgreSQL 17 + Chromium E2E test suites. See [Production Readiness Report](docs/antigravity-production-release-report.md).

## Documentation

- [Production readiness & latest release report](docs/antigravity-production-release-report.md)
- [Production architecture](docs/PRODUCTION_ARCHITECTURE.md)
- [Offline synchronization](docs/OFFLINE_SYNC.md)
- [Firebase/Supabase security](docs/SECURITY.md)
- [Google Sheets backup](docs/GOOGLE_SHEETS_BACKUP.md)
- [Cloudflare Pages deployment](docs/CLOUDFLARE_DEPLOYMENT.md)
- [Supabase cutover and SQLite migration](docs/SUPABASE_CLOUD_CUTOVER.md)

## Legacy utilities

`scripts/migrate-sqlite-to-supabase.mjs` is deliberately non-destructive by
default. It reads the old SQLite database, validates it, and only writes to
Supabase after the explicit `--apply --confirm` flags. It is not part of the
Cloudflare Pages runtime.
