# Supabase cloud cutover

The cloud schema, RLS policies, mutation RPCs, Firebase token integration,
offline client layer, Realtime client, and Edge Function source are present in
this repository. They were validated against a disposable local PostgreSQL
instance, but this document does **not** claim that the real Supabase project
has already been changed.

Applying schema migrations and deploying functions are privileged provider
actions. Run the following from an operator-controlled machine signed in to
the existing Supabase project `dlswlqfmxmcbqtdzsfjf`.

## 1. Firebase third-party authentication

In Supabase, retain the Firebase third-party authentication integration for
Firebase project `rd-time-management-web`.

Give the fixed staff Firebase account this custom claim through a secure
Firebase Admin environment or a secure Firebase function:

```text
role = authenticated
```

The claim must be refreshed by signing the staff user out and in again. It
cannot safely be set in browser code.

## 2. Apply the database migrations

Authenticate the Supabase CLI using your own Supabase account, link the
existing project, then apply migrations in order:

```powershell
npx supabase login
npx supabase link --project-ref dlswlqfmxmcbqtdzsfjf
npx supabase db push
```

The important migrations are:

- `20260914170000_rd_dashboard_cloud_schema.sql` — stations, bookings,
  sessions, RLS, public TV RPC, and fixed 16-station inventory.
- `20260914173000_rd_dashboard_operations.sql` — idempotent staff mutations,
  conflicts, audit events, backup queue, auto-start function, and public TV
  sanitization.
- `20260914174500_rd_dashboard_time_hardening.sql` — blocks out-of-hours
  booking starts and prevents automatic starts for stale prior-day bookings.
- `20260914180000_rd_dashboard_backup_status.sql` — records non-sensitive
  Google backup health for the Settings screen.
- `20260914181500_rd_dashboard_public_tv_privacy.sql` — removes customer
  names, phone numbers, booking/group identifiers, internal session IDs, and
  upcoming-booking data from the anonymous TV response.

No migration adds pricing, revenue, payment, or a 50-inch PS4 station.

## 3. Deploy secure Edge Functions

Deploy both functions after the database migration:

```powershell
npx supabase functions deploy auto-start-bookings --no-verify-jwt
npx supabase functions deploy google-sheets-backup --no-verify-jwt
```

They intentionally use a separate `EDGE_JOB_SECRET` header check because they
are invoked by the managed scheduler rather than a staff browser.

Set their secrets in Supabase's Edge Function secret store. Use names only;
do not put values in source, Cloudflare Pages, or a `VITE_*` variable:

```text
SUPABASE_URL
SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_SECRET_KEY)
EDGE_JOB_SECRET
GOOGLE_SHEETS_SPREADSHEET_ID
GOOGLE_SHEETS_SERVICE_ACCOUNT_EMAIL
GOOGLE_SHEETS_SERVICE_ACCOUNT_PRIVATE_KEY
GOOGLE_SHEETS_INCLUDE_CUSTOMER_PHONE
```

Then follow [Google Sheets backup](GOOGLE_SHEETS_BACKUP.md) to add the
managed recurring scheduler.

## 4. Activate the managed scheduler

After both functions and `EDGE_JOB_SECRET` are live, create the matching
Supabase Vault secret named `rd_dashboard_edge_job_secret`, then run
[`supabase/scheduler.sql`](../supabase/scheduler.sql) through the Supabase SQL
Editor or another operator-controlled database connection. It invokes the
auto-start and Google backup functions on a managed interval; no office PC,
tablet, TV, or Cloudflare Pages process performs this work.

## 5. Migrate old SQLite data once

The migration utility is intentionally read-only unless both confirmation
flags are supplied. It backs up the source SQLite file before a cloud write.

```powershell
node scripts/migrate-sqlite-to-supabase.mjs
node scripts/migrate-sqlite-to-supabase.mjs --apply --confirm
```

Run the first command, check its record counts and relationship validation,
then run the second only when the Supabase schema is live. Do not pass
`--allow-existing` unless an operator has checked the target intentionally.
Use a supported Node LTS installation with the native `better-sqlite3`
dependency installed for this one-time legacy import; it is not used by the
Cloudflare production application.

## 6. Validate before Cloudflare cutover

With a real staff account and a test TV browser, verify:

1. Firebase login receives the `authenticated` role claim.
2. A staff mutation succeeds and appears in Supabase.
3. A second signed-in browser gets the realtime update.
4. A disconnected browser queues a mutation and later replays it once.
5. `/display` opens without login and exposes no bookings or phone numbers.
6. The scheduler runs after six minutes and Google backup records appear.

Only after these checks should staff switch their daily URL to the Cloudflare
Pages domain.

## What this repository cannot do automatically

It has no Supabase account-management credential or Google service-account
credential. Therefore it cannot safely apply the real migration, deploy Edge
Functions, configure Firebase custom claims, create the Supabase Vault secret,
share the workbook, or turn on the external schedule on your behalf. Those are
one-time provider-console actions, not missing application source code.
