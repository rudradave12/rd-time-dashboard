# Production architecture

RD Dashboard is deployed as a static Cloudflare Pages application. There is no
shop PC, Cloudflare Tunnel, Node server, SQLite database, or Socket.IO process
in the production request path.

```text
Staff device
  ├─ Firebase Email/Password sign-in
  ├─ Firebase ID token → Supabase RLS / authenticated RPCs
  ├─ Supabase Realtime → targeted record refreshes
  └─ IndexedDB → local cache and durable offline mutation queue

Customer TV
  └─ /display → public sanitized Supabase RPC → live sessions only

Supabase Edge Functions
  ├─ six-minute automatic booking start
  └─ queued Google Sheets backup
```

## Data authority

Supabase PostgreSQL is the only production source of truth. The browser caches
operational records in IndexedDB so it remains useful during a brief outage,
but that cache is never treated as the shared authority. Every mutation has a
stable mutation ID, is replayed idempotently, and receives the cloud result
when connectivity returns.

Google Sheets is a one-way reporting/backup destination. It cannot create,
change, or resolve bookings.

## Authentication and authorization

Firebase owns browser sign-in and persistent login. The browser passes the
current Firebase ID token to Supabase; Supabase validates the configured
Firebase issuer/audience and its `role: "authenticated"` custom claim before
RLS permits staff data or mutation RPCs.

The `/display` route deliberately bypasses staff sign-in. It can execute only
the public `get_public_display()` RPC, which returns live session presentation
fields and no bookings, customer phone numbers, staff records, audit data, or
prices.

## Realtime and timers

Supabase Realtime observes meaningful database changes for authenticated staff.
The client refreshes only the changed session, booking, display profile, or
conflict record. Timers derive from authoritative timestamps in the browser;
there are no per-second database writes or realtime timer events.

The TV refreshes its sanitized payload automatically and keeps calculating the
last known timer locally during a short network interruption. It never creates
data while offline.

## Scheduled work

The `auto-start-bookings` Edge Function safely applies the six-minute rule.
The `google-sheets-backup` Edge Function claims durable backup events,
creates monthly tabs as necessary, and retries failures without blocking the
operational mutation.

Install the managed Supabase scheduler described in
[Google Sheets backup](GOOGLE_SHEETS_BACKUP.md) so both functions run without
a browser tab, PC, or local service.

## Legacy code boundary

The repository retains the old Node/SQLite code and its migration utility only
to read existing data during a deliberate one-time migration. Production
scripts are `npm run build` and the Cloudflare Pages static output; legacy
scripts are explicitly named `*:legacy` and must not be used for cloud
production.
