# Google Sheets automatic backup

Google Sheets is an automatic, one-way reporting/backup destination. It is not
the booking database and there is no dashboard approval switch to turn it on
or off. Operational writes complete in Supabase first; a backup failure never
blocks a session or booking.

## What is recorded

Each meaningful business event is placed in a durable Supabase `backup_events`
queue. The Edge Function writes date-wise rows into monthly tabs named like
`September 2026`. Every row has a stable `Record/Event ID` in column B. Before
appending, the function checks that ID, so retries cannot create duplicates.

The columns include event date/type, booking/session/setup context, customer
or group, optional phone, player count, mode/statuses, booked/actual times,
pause/extension totals, start method, cancellation/conflict information, and
timestamps. No pricing or revenue columns are written.

## One-time secure setup

1. Enable the Google Sheets API for the dedicated service account.
2. Share the target workbook with that service-account email as **Editor**.
3. Deploy `google-sheets-backup` as described in
   [Supabase cloud cutover](SUPABASE_CLOUD_CUTOVER.md).
4. Set these secrets in the Supabase Edge Function secret store:

   ```text
   GOOGLE_SHEETS_SPREADSHEET_ID
   GOOGLE_SHEETS_SERVICE_ACCOUNT_EMAIL
   GOOGLE_SHEETS_SERVICE_ACCOUNT_PRIVATE_KEY
   GOOGLE_SHEETS_INCLUDE_CUSTOMER_PHONE
   SUPABASE_URL
   SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_SECRET_KEY)
   EDGE_JOB_SECRET
   ```

5. Create a strong random `EDGE_JOB_SECRET` once and store the same value in
   Supabase Vault under `rd_dashboard_edge_job_secret`.
6. Enable the Supabase `pg_cron`, `pg_net`, and Supabase Vault extensions, then
   run [`supabase/scheduler.sql`](../supabase/scheduler.sql) in the Supabase
   SQL Editor.

The scheduler invokes both secure Edge Functions every minute. After this
one-time setup, auto-start and Google backup are automatic and need no PC,
browser tab, or staff approval.

## Failure behavior

The function atomically claims a small batch of pending events. Google or
network failures mark events failed with a retryable status; they stay in the
queue and are claimed again later. A completed event stores its sync timestamp.
The staff Settings page can show pending/last-sync status without exposing any
credential.

Customer phone numbers are excluded by default. Set
`GOOGLE_SHEETS_INCLUDE_CUSTOMER_PHONE=true` only when the spreadsheet's access
is deliberately restricted and the business needs that data.
