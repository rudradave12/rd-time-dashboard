# Security model

## Browser identity

Firebase Email/Password is the only staff sign-in method. Browser persistence
keeps the Firebase session across refreshes. The application has no public
registration, anonymous database access, staff password in source, or browser
Firebase Admin credential.

## Supabase access

The Supabase client uses the Firebase ID token for authenticated requests.
RLS requires all of the following:

- Supabase authenticated database role
- Firebase issuer for `rd-time-management-web`
- matching Firebase audience
- custom claim `role: "authenticated"`

Operational writes go through the security-definer `rd_apply_mutation` RPC,
which verifies staff access, uses idempotency receipts, and records audit/
backup events. Browsers have read-only table access to staff records and no
direct access to mutation receipts, audit events, or backup events.

## Public TV boundary

`/display` is deliberately unauthenticated. Its data comes from only
`get_public_display()` and contains live-session display fields. It omits
customer name/phone, advance bookings, booking/group IDs, staff identity,
audit records, prices, revenue, and secrets. It has no write controls.

## Server-side secrets

Google Sheets credentials, Supabase service credentials, and `EDGE_JOB_SECRET`
exist only in Supabase Edge Function secrets/Vault or in a trusted local
migration environment. They never belong in:

- Cloudflare Pages
- `VITE_*` variables
- browser code/bundles
- source control
- a TV or staff device

`.env` and `.env.*` are ignored while `.env.example` has empty placeholders.
