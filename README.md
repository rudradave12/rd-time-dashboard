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

## Documentation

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
