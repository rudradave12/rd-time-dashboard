# RD TIME DASHBOARD — Supabase Live Configuration, Schema, Role & Free-Plan Security Audit

**Audit Timestamp (UTC / IST):** `2027-01-01T16:15Z` (`2027-01-01 21:45 IST`)  
**Repository:** `https://github.com/rudradave12/rd-time-dashboard`  
**Active Branch / HEAD:** `fix/tv-display-settings-and-login-release` (merged `origin/main` `dcf8bfd` via `66d51f6`, PR #3 OPEN, UNMERGED)  
**Base Branch (`main`):** `dcf8bfd` (`chore(ci): remove automated Cloudflare deployment workflow`)  
**Supabase Target:** `rd-time-webapp` (`dlswlqfmxmcbqtdzsfjf`, Org `oosfdwofoqkrtlmsbxic`, Region `ap-south-1`, PostgreSQL `17.6.1.166`, Plan: **Free**, Status: `ACTIVE_HEALTHY`)  
**Firebase Project:** `rd-time-management-web` (Project Number `158103083115`, Production Web App `rd-time-web` `1:158103083115:web:6c3d11245833952654392e`)  
**Cloudflare Pages Project:** `rd-dashboard-web` (`https://rd-dashboard-web.pages.dev`, Account `6b81d33620eddc81968efe98afe5b86f`)

---

## PART 0 — Live Environment and Connection Inventory

### A. Connected Services Verification Table

| Integration | Expected | Actual (Verified Empirically) | Status |
|---|---|---|---|
| **GitHub** | `rudradave12/rd-time-dashboard`, branch `fix/tv-display-settings-and-login-release`, PR #3 open, CI/CD disabled | Reconciled with `origin/main` (`dcf8bfd` via `66d51f6`, `0` conflicts); PR #3 OPEN & UNMERGED. Repo webhooks `0`, Actions secrets `0`, Actions vars `0`, `.github/workflows/` absent (`False`). `main` & PR #3 CodeQL fixes committed (`server/src/app.ts`, `server/src/routes/auth.ts`, `tests/pg17/*`); local `codeql` CLI absent and CI disabled so remote GitHub alert status awaits re-push/review. | **PASS** *(remote CodeQL refresh N/A with CI disabled)* |
| **Supabase** | Linked project `rd-time-webapp` (`dlswlqfmxmcbqtdzsfjf`), PG 17, reachable, Free plan | Re-verified `dlswlqfmxmcbqtdzsfjf`, PG `17.6.1.166`, `ap-south-1`, `ACTIVE_HEALTHY`, `81` migrations (`head: 20261226172557`), `auth.users = 0`, `storage.objects = 0`. Current Advisor counts (`2027-01-01T15:58Z`): `rls_enabled_no_policy = 16`, `extension_in_public = 1` (`pg_net`), `anon_security_definer_function_executable = 1` (`get_public_display`), `authenticated_security_definer_function_executable = 67`, `unindexed_foreign_keys = 19`, `unused_index = 30`. | **PASS** |
| **Firebase** | `rd-time-management-web` Web App `rd-time-web` (`web:6c3d11245833952654392e`) | Confirmed in `.env`, Cloudflare Pages `rd-dashboard-web` prod/preview env, build config, `firebaseConfigModel.ts`, `edgeSession.ts`. **Live Firebase Console API inspection remains BLOCKED**: `firebase-tools` logged in as `chintudave12345@gmail.com` fails with OAuth refresh `400` / API `401 Unauthenticated`. | **BLOCKED** *(requires interactive `firebase login --reauth` or Console check)* |
| **Cloudflare Pages** | `rd-dashboard-web` serving latest app, Git disconnected | `rd-dashboard-web` Git `source: null` (disconnected), manual Wrangler only. **`6` server `plain_text` vars (`SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `FIREBASE_PROJECT_ID`, `FIREBASE_ADMIN_REVOCATION_ENABLED`, `DEVICE_SESSION_TTL_HOURS`, `RD_POS_WALLET_SPLIT_MIGRATION_APPLIED`) + encrypted secret `SUPABASE_SECRET_KEY` now configured in `production`**. **`GOOGLE_SERVICE_ACCOUNT_JSON` (Firebase Admin SDK) remains missing (`BLOCKED`)**, and active deploy remains `a0c70052` (`2026-12-19`, `uses_functions: false`) pending cutover. | **FAIL / BLOCKED** *(stale deploy held until `GOOGLE_SERVICE_ACCOUNT_JSON` & Firebase Console check)* |
| **Cloudflare Functions** | `/functions/api/*` active in production (`uses_functions: true`) | Live deployment `a0c70052` still has `uses_functions: false` (`/api/*` serves SPA HTML until cutover deploy). Local Functions bundle builds cleanly (`wrangler pages functions build`) and passes `18/18` runtime tests. Production env now has `SUPABASE_*`/`FIREBASE_PROJECT_ID`/`FIREBASE_ADMIN_REVOCATION_ENABLED`/`DEVICE_SESSION_TTL_HOURS`/`RD_POS_WALLET_SPLIT_MIGRATION_APPLIED`, still awaiting `GOOGLE_SERVICE_ACCOUNT_JSON` so `/api/ready` can return `200` on deploy. | **FAIL / BLOCKED** *(Functions env awaiting `GOOGLE_SERVICE_ACCOUNT_JSON` + manual deploy)* |
| **Supabase Edge Functions** | Active `auto-start-bookings` & `google-sheets-backup` synced with repo | Both deployed & active (`verify_jwt: false`, `auto-start-bookings` v5, `google-sheets-backup` v7), invoked by `pg_cron` job `#1` (`* * * * *`) with `succeeded` runs. **Drift detected:** live v5 & v7 still compare `provided === expected`, whereas local repo uses `constantTimeEquals()`. | **FAIL** *(live versions lag repo constant-time fix)* |
| **Storage** | Private bucket `rd-member-avatars` (`5 MiB`, MIME restricted) + scoped RBAC | Live bucket `rd-member-avatars` exists (`public: false`, `5242880` bytes, `image/jpeg`, `image/png`, `image/webp`, `storage.objects` count = `0`). **Security gap live:** policy `rd_wallet_avatar_staff_delete` still permits all staff to `DELETE` any object in `rd-member-avatars` (`20270101180000` pending fix narrows staff to `drafts/` and restricts `members/` delete to admin). | **FAIL** *(live DELETE policy too broad until `20270101180000` applied)* |

---

### B. Repository vs. Production Comparison

1. **Database Migrations (`94` local files vs. `81` live rows in `supabase_migrations.schema_migrations`):**
   - `0` live-only migrations missing from repo (`liveOnlyMigrations: []`).
   - **Latest applied live migration:** `20261226172557_rd_wallet_manual_debit` (Live count: `81`).
   - **Two distinct categories among the `13` unrecorded local filenames:**
     - **7 pre-Dec-25 legacy draft files (`20261223100000`–`20261224140000`):** Already present on `origin/main` before PR #3; `20261223100000` and `20261223120000` explicitly carry `-- DO NOT APPLY BLINDLY — SUPERSEDED BY LIVE PRODUCTION MIGRATIONS`, defining superseded schema artifacts (`wallet_settings`, `wallet_customers`, `rd_wallet_require_staff`) that do not exist in live production or client code. They were superseded by live migrations `20261225050128`–`20261226172557`.
     - **6 target pending forward-only migrations (`20261227120000`–`20270101180000`):** `20261227120000` and `20261227150000` (from `origin/main`) plus `20270101120000`, `20270101140000`, `20270101160000`, and `20270101180000` (from feature branch). Audited in Part 6.
2. **Supabase Edge Functions vs. Repository (`supabase/functions/`):**
   - Line-by-line comparison confirms both live Edge Functions (`auto-start-bookings` v5, `google-sheets-backup` v7) are **identical** to `supabase/functions/auto-start-bookings/index.ts` and `supabase/functions/google-sheets-backup/index.ts` **except** the local repo replaces `provided === expected` with `constantTimeEquals(provided, expected)` in `isAuthorizedJob(request)`.
   - Configured live Edge Secrets (names verified, values hidden): `EDGE_JOB_SECRET`, `GOOGLE_SHEETS_INCLUDE_CUSTOMER_PHONE`, `GOOGLE_SHEETS_SERVICE_ACCOUNT_EMAIL`, `GOOGLE_SHEETS_SERVICE_ACCOUNT_PRIVATE_KEY`, `GOOGLE_SHEETS_SPREADSHEET_ID`, `SUPABASE_ANON_KEY`, `SUPABASE_DB_URL`, `SUPABASE_JWKS`, `SUPABASE_PUBLISHABLE_KEYS`, `SUPABASE_SECRET_KEYS`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_URL`. Local `.env` lacks `GOOGLE_SHEETS_SERVICE_ACCOUNT_EMAIL` and `GOOGLE_SHEETS_SERVICE_ACCOUNT_PRIVATE_KEY` (`len=0`, expected — kept server-only in Supabase Secrets).
3. **Cloudflare Pages & Functions (`functions/`):**
   - Repo contains 7 Pages Function routes (`/api/health`, `/api/ready`, `/api/auth/role`, `/api/auth/session/{check,heartbeat,takeover,signout}`) + `_lib/edgeSession.ts`.
   - Live Pages deployment `a0c70052` still has `uses_functions: false`, `compatibility_date: "2026-09-15"`, `compatibility_flags: []`, `preview_deployment_setting: null`. Production env now contains the `9` `VITE_*` public vars plus **`6` newly configured server `plain_text` vars (`SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `FIREBASE_PROJECT_ID`, `FIREBASE_ADMIN_REVOCATION_ENABLED`, `DEVICE_SESSION_TTL_HOURS`, `RD_POS_WALLET_SPLIT_MIGRATION_APPLIED`) and encrypted secret `SUPABASE_SECRET_KEY`**. Only **`GOOGLE_SERVICE_ACCOUNT_JSON`** (or `FIREBASE_SERVICE_ACCOUNT_CLIENT_EMAIL` + `FIREBASE_SERVICE_ACCOUNT_PRIVATE_KEY`) remains missing (`BLOCKED` — operator secret required). Preview remains at the `9` `VITE_*` vars (intentionally unused unless Preview deployments are introduced).
4. **Firebase Configuration Comparison:**
   - Production Pages (`VITE_FIREBASE_*`), local `.env`, live JS bundle (`index-Do9nJ_c9.js`), and `functions/_lib/edgeSession.ts` all resolve `projectId: rd-time-management-web`, `appId: 1:158103083115:web:6c3d11245833952654392e`, `measurementId: G-2Q25Y4WSQD`.
   - `firebase-applet-config.json` contains a secondary AI Studio Web App ID (`web:29976e590fc07c6e54392e` + named `firestoreDatabaseId`) used only as fallback if zero `VITE_FIREBASE_*` keys are supplied; `firebaseConfigModel.ts` isolates `rd-time-web` from AI Studio fallback mixing.
5. **Database RPC Signatures vs. Client/Functions Call Arguments:**
   - Out of `39` unique RPC names called across `client/src/` and `functions/`:
     - **36 RPCs exist in live DB** with matching named arguments and types (including all `rd_pos_*`, `rd_wallet_*`, `rd_food_menu_*`, `rd_backend_*`, session billing RPCs, `rd_apply_mutation`, `rd_get_current_firebase_role`, `get_public_display`).
     - **3 RPCs do not yet exist live (pending migrations):** `rd_delete_unbilled_session` (`client/src/services/api.ts`), `rd_resolve_member_link_conflict` (`client/src/services/walletApi.ts`), and `rd_void_session_bill` (`client/src/services/sessionBillingApi.ts`) — all defined in pending migration `20261227150000_rd_member_activity_ledger_and_void_integrity.sql`. *(Calling these against the current un-migrated live DB will fail with PostgREST `404/PGRST202` until `20261227150000` is applied.)*
   - Note on `VITE_SUPABASE_URL` formatting: local `.env` stores `https://dlswlqfmxmcbqtdzsfjf.supabase.co/rest/v1/` (with trailing `/rest/v1/`), whereas Cloudflare Pages stores `https://dlswlqfmxmcbqtdzsfjf.supabase.co`. Client and `_lib/edgeSession.ts` (`normalizeSupabaseUrl`) strip trailing `/rest/v1/` safely before appending paths.
6. **Cron Schedules & Targets (`cron.job`):**
   - Job `#1` (`rd-dashboard-edge-jobs`, `* * * * *`): executes `select public.rd_trigger_scheduled_edge_jobs()`, which runs native `public.rd_auto_start_due_bookings()` locally in SQL and invokes `net.http_post` with Vault secret `rd_dashboard_edge_job_secret` against `https://dlswlqfmxmcbqtdzsfjf.supabase.co/functions/v1/auto-start-bookings` and `google-sheets-backup`. Recent runs show `succeeded`.
   - Job `#2` (`rd_wallet_expiry_sweep`, `*/5 * * * *`): executes `SELECT public.rd_process_due_wallet_expiries(100)`. Recent runs show `succeeded`.

---

## PART 1 — Supabase Schema, Tables, Roles & Authentication Audit

### A. Non-System Schema Inventory (`dlswlqfmxmcbqtdzsfjf`)

Verified via PostgreSQL catalog (`pg_namespace`, `has_schema_privilege`) and live PostgREST `Accept-Profile` HTTP tests:

| Schema | Owner | `anon` USAGE / CREATE | `authenticated` USAGE / CREATE | `service_role` USAGE | Data API Exposed? (Live `Accept-Profile` Test) | Intended Purpose / Notes |
|---|---|---|---|---|---|---|
| `public` | `pg_database_owner` | `true` / `false` | `true` / `false` | `true` | **YES** (`404 PGRST205` on probe) | Primary app schema (`42` tables, public RPCs, `pg_net` extension installed here). |
| `rd_internal` | `postgres` | `false` / `false` | **`true`** / `false` | `true` | **NO** (`406 PGRST106: Invalid schema: rd_internal`) | **Protected private schema** (`6` private tables). `authenticated` USAGE exists from `20261225153010` so `PUBLIC` wrapper RPCs can evaluate SQL expressions, while all 6 tables revoke `anon` & `authenticated` privileges and `20270101140000` revokes schema USAGE back from `public, anon`. *(Wait: verify whether any wrapper needs `authenticated` USAGE on `rd_internal` when `rd_get_current_firebase_role` calls `rd_internal.current_firebase_account_role()` as `INVOKER`!)* |
| `auth` | `supabase_admin` | `true` / `false` | `true` / `false` | `true` | **NO** (`406 PGRST106`) | Supabase GoTrue managed schema (`auth.users = 0` rows; `auth.jwt()` / `auth.role()` helpers). |
| `storage` | `supabase_admin` | `true` / `false` | `true` / `false` | `true` | **NO** (`406 PGRST106`, Storage HTTP API handles `/storage/v1`) | Storage metadata (`storage.buckets = 1`, `storage.objects = 0`). `objects` has RLS enabled (`4` staff policies live). |
| `extensions` | `postgres` | `true` / `false` | `true` / `false` | `true` | **NO** | Hosts `pgcrypto` (`1.3`), `uuid-ossp` (`1.1`), `pg_stat_statements` (`1.11`). |
| `vault` | `supabase_admin` | `false` / `false` | `false` / `false` | `true` | **NO** | Hosts `supabase_vault` (`0.3.1`), `1` secret (`rd_dashboard_edge_job_secret`). |
| `cron` | `supabase_admin` | `false` / `false` | `false` / `false` | `false` | **NO** | Hosts `pg_cron` (`1.6.4`), `2` active scheduled jobs (`postgres`-owned). |
| `realtime` | `supabase_admin` | `true` / `false` | `true` / `false` | `true` | **NO** | Replication pub `supabase_realtime` (`21` public tables enabled; zero `rd_internal` tables published). |
| `graphql_public` | `supabase_admin` | `true` / `false` | `true` / `false` | `true` | **YES** *(default PostgREST)* | Managed GraphQL schema; `graphql` internal. |
| `net` | `supabase_admin` | `true` / `false` | `true` / `false` | `true` | **NO** | `pg_net` runtime worker schema (`extension` itself registered in `public`). |
| `supabase_migrations` | `postgres` | `false` / `false` | `false` / `false` | `false` | **NO** | Migration tracking (`81` rows). |

### B. Application Tables Summary (`48` Live Tables: `42 public` + `6 rd_internal`)

Live catalog inspection (`steps/15807`, `steps/15911`) confirms:
- **Every one of the `48` tables** has a Primary Key and `rowsecurity = true` (`rls_enabled = true`). Zero unprotected public tables exist.
- **Zero `anon` table privileges (`SELECT`/`INSERT`/`UPDATE`/`DELETE`) exist on any of the `48` tables.** Verified live with `anon` REST probes returning `HTTP 401 (42501)`.
- **Zero direct write (`INSERT`/`UPDATE`/`DELETE`) table privileges exist for `authenticated` on any table.** All application writes occur exclusively via `SECURITY DEFINER` RPCs or `service_role`.
- **`30` `public` operational/POS/billing/menu/booking/session tables** grant `SELECT`-only to `authenticated` guarded by `is_rd_firebase_staff()` RLS policies (used by Supabase Realtime subscriptions & read queries).
- **`12` `public` internal/wallet/audit/receipt tables** (`backup_events`, `backup_sync_state`, `member_wallets`, `mutation_receipts`, `operational_events`, `pos_mutation_receipts`, `pos_pricing_rule_audit`, `rd_food_menu_audit`, `wallet_expiry_job_runs`, `wallet_member_audit`, `wallet_members`, `wallet_transactions`) plus **`4` `rd_internal` tables** (`firebase_staff_allowlist`, `staff_device_session_audit`, `staff_device_sessions`, `staff_device_takeover_receipts`) have `FORCE RLS` (for wallet/device tables) and **ZERO `anon`/`authenticated` grants** and **ZERO policies** live (`16` Advisor `rls_enabled_no_policy` `INFO` notes — default-deny, remediated cleanly with explicit `USING (false)` deny-all policies in pending `20270101140000`). `rd_internal.manager_authorizations` and `rd_internal.manager_authorization_audit` already have explicit deny-all `USING (false)` policies live.
- **Schema vs. Pending Migration Reconciliation Delta:**
  - `session_deletion_audit` (`public`) and `staff_device_auth_watermarks` (`rd_internal`) exist only in pending migrations (`20261227150000` & `20261227120000`), not yet live.
  - Wallet ledger column alignment (verified live on `public.wallet_transactions` & `public.wallet_member_audit`): live DB uses `transaction_type`, `resulting_balance_inr`, `source_type`, `source_id`, `event_type`, `before_state`, `after_state`, matching `client/src/utils/digitalWalletModel.ts` and `shared/src/types/wallet.ts`. Legacy local draft files `20261223100000`–`20261224140000` referencing `wallet_settings` / `wallet_customers` are **superseded artifacts** not used in app code or live schema.
  - Operational row counts verified live: `sessions=1423`, `bookings=171`, `pos_bills=5`, `session_bills=13`, `daily_token_sequences=84`, `operational_events=2746`, `backup_events=2748`, `wallet_members=1`, `wallet_transactions=2`, `allowlist=3`, `staff_device_sessions=0`, `manager_authorizations=0`.

*(Full per-table column/constraint/index/trigger/policy/grant extract archived in local audit scratch `part1_full_inventory.md` for reference.)*

### C & D. Application Roles (`rd_internal.firebase_staff_allowlist`) & Admin/Staff RBAC Matrix

- **Role Source Integrity (`rd_internal.firebase_staff_allowlist`):**
  - `2` active `admin` accounts (`uid_len=28`, hashes `sha256_prefix:d92a656943f7`, `sha256_prefix:e54e8bb5dc2b`, notes `Approved RD Dashboard staff UID 1/2`).
  - `1` active `staff` account (`uid_len=28`, hash `sha256_prefix:60085b3382b5`, note `Approved RD Dashboard staff UID 3`).
  - `0` duplicate UID rows, `0` inactive/ambiguous rows, `0` raw Postgres `admin`/`staff` login roles created.
  - Role resolution (`rd_internal.current_firebase_account_role()`, `is_rd_firebase_staff()`, `is_rd_firebase_admin()`) inspects strict JWT claims (`role = 'authenticated'`, `iss = 'https://securetoken.google.com/rd-time-management-web'`, `aud = 'rd-time-management-web'`, non-null `sub`) joined against `rd_internal.firebase_staff_allowlist WHERE active IS TRUE` — never trusts user-editable email strings or browser storage.
- **Admin vs. Staff RBAC Parity (Live DB vs. Pending Branch vs. Frontend `ADMIN_ONLY_ROUTES`):**

| Capability | Intended Role | Frontend UI Guard (`navigationModel.ts`) | Live DB (`20261226172557`) | Pending Branch (`20261227*–20270101*`) | Status |
|---|---|---|---|---|---|
| Analytics / POS Financials & Exports | **Admin only** | Gated (`ADMIN_ONLY_ROUTES`: `analytics`, `pos-financials*`) | Enforced (`rd_pos_get_financials`, `rd_pos_get_financial_reconciliation` call `require_rd_admin`) | Enforced | **PASS** |
| Food Menu Management (Write) | **Admin only** | Gated (`food-menu`) | Trigger `guard_food_menu_admin_write()` blocks non-admin on write, though RPC locks/probes before trigger | `20270101120000` moves `require_rd_admin()` to top of all 4 menu write RPCs | **FAIL live / PASS in PR #3** |
| Gaming Pricing & Setup Management | **Admin only** | Gated (`settings-setups`) | Enforced (`rd_pos_update_pricing_rule`, `rd_pos_upsert_pricing_tier`, `rd_pos_delete_pricing_tier`) | Enforced | **PASS** |
| TV Display Settings (`save_display_profile`) | **Admin only** | Gated (`display`) | **NOT ENFORCED (`save_display_profile` inside `rd_apply_mutation_core` accepts any staff!)** | `20270101160000` enforces `require_rd_admin()` | **FAIL live / PASS in PR #3** |
| Conflict Overrides & Session Start-Time Edits | **Admin only** | Gated (`rd_can_override_session_conflict` + UI) | `rd_edit_session_start_time` enforces admin; conflict override flags not uniformly blocked on staff | `20270101180000` adds `rd_internal.assert_can_override_conflict()` across create/start/transfer/reschedule | **FAIL live / PASS in PR #3** |
| POS Bill Corrections / Deletions / Session Void / Unbilled Delete | **Admin only** | Gated in modals | `rd_pos_correct_bill`, `rd_pos_delete_bill` enforce admin (`42501`). Void & unbilled delete missing live | `20261227150000` enforces `require_rd_admin()` on `rd_void_session_bill` & `rd_delete_unbilled_session` | **FAIL live / PASS in PR #3** |
| Staff Operations (Dashboard, Sessions, Bookings, Food, POS Create/Pay, Wallet Topup/Deduct, History) | **Staff & Admin** | Permitted | Enforced (`rd_pos_require_staff` / `rd_session_billing_require_staff` / `is_rd_firebase_staff`) | Preserved + watermark/device-session enforcement (`20261227120000`) | **PASS** |
| Public TV Display (`get_public_display()`) | **Public (`anon`) Read-Only** | `/display` bypasses dashboard auth | Returns only anonymized `'Customer'`/`'Booking'` literals, zero phones/wallets/amounts/staff details | Preserved | **PASS** |

### E. Authentication Audit (Firebase Identity + Supabase Integration)

- **`auth.users` count = `0`:** Confirmed expected — the application uses Firebase Authentication as its sole identity provider and Supabase Third-Party Auth JWT validation (`iss`, `aud`, `sub` -> `rd_internal.firebase_staff_allowlist`). No duplicate Supabase Auth accounts should be created.
- **Anonymous Firebase Sign-In Risk (Live Gap Fixed in Pending `20270101140000`):** Live `rd_internal.current_firebase_account_role()` checks `iss`/`aud`/`sub`/`active` without rejecting `firebase.sign_in_provider = 'anonymous'` (`rd_internal.is_rd_firebase_staff()` relies on allowlist lookup anyway, which rejects unknown UIDs, while `20270101140000` adds explicit anonymous-provider rejection in `current_firebase_account_role` too).
- **Single-Device Session & Token Revocation Gap (Live vs. PR #3):**
  - Live Cloudflare Pages lacks `/functions` (`uses_functions: false`) and live DB lacks `20261227120000` watermarks; additionally, live DB still leaves legacy client-bypass RPCs (`rd_check_or_claim_staff_session`, `rd_takeover_staff_session`, `rd_verify_staff_session`, `rd_release_staff_session`) callable by `authenticated` (`20270101140000` revokes them from `authenticated` in favor of server-only `/api/auth/session/*` -> `rd_backend_*` + Firebase Admin token revocation).
- **Blocked Live Firebase Console Checks:** Because local `firebase-tools` OAuth credentials returned `401 Unauthenticated`, live Firebase Console authorized domains, sign-in provider toggles, password policy, and the 3 live staff accounts' email/disabled status cannot be directly read via CLI (`BLOCKED`).

---

## PART 2 — Supabase Free-Plan Security Settings Audit

Verified against official Supabase Free-plan capabilities, `npx supabase ssl-enforcement get`, `npx supabase network-restrictions get`, `npx supabase backups list`, `npx supabase config diff`, `pg_settings`, and live DB privileges:

| Setting | Classification | Current Live State & Evidence | Required Action / Notes |
|---|---|---|---|
| **API / HTTP Transport HTTPS/TLS** | **AVAILABLE AND ENABLED** | All Supabase API gateways (`rest`, `functions`, `storage`) enforce HTTPS by default on Free plan. | None; keep HTTPS URLs everywhere. |
| **Database SSL Enforcement** | **AVAILABLE AND ENABLED** | Verified via CLI `ssl-enforcement get`: `{"currentConfig":{"database":true},"appliedSuccessfully":true}` and `pg_settings`: `ssl = on`, `ssl_min_protocol_version = TLSv1.2`, `config diff`: `ssl_enforcement.enabled = true`. | Keep enabled; direct PG clients (`supabase-js` HTTPS, `npx supabase` TLS, `pg_dump` `sslmode=require`) are compatible. |
| **Database Network Restrictions** | **AVAILABLE BUT DISABLED / PERMISSIVE** | CLI `network-restrictions get` confirms `entitlement: "allowed"`, currently set to `dbAllowedCidrs: ["0.0.0.0/0"]`, `dbAllowedCidrsV6: ["::/0"]` (`network-bans`: empty). | **Do NOT set arbitrary IPs blindly.** Cloudflare Pages Functions egress IPs are dynamic, Edge Functions access PostgREST/pooler internally, and maintainers use dynamic home/office ISPs. Keeping `0.0.0.0/0` is acceptable only because `pg_hba`/SSL + SCRAM-SHA-256 + `rls` + JWT checks remain enforced — operator may optionally narrow to maintainer IPs for port 5432 if static IP exists (`ACCEPTED RISK` unless static IPs configured). |
| **API / PostgREST Exposed Schemas** | **AVAILABLE AND ENABLED** | Live `Accept-Profile` HTTP test confirms ONLY `public` and `graphql_public` are exposed (`rd_internal`, `auth`, `storage`, `vault`, `cron` return `406 PGRST106`). | Keep `rd_internal` unexposed. |
| **RLS Defaults & Status** | **AVAILABLE AND ENABLED** | `pg_settings` `row_security = on`; `48/48` live app tables have RLS enabled (`0` unrestricted tables). | Apply `20270101140000` deny-all policies on the 16 Category A internal tables + `storage.objects` DELETE fix (`20270101180000`). |
| **Storage Bucket & Policies** | **AVAILABLE AND ENABLED (Partial Gap Live)** | Bucket `rd-member-avatars` is private (`public: false`), `5 MiB`, image MIME whitelist. Live `DELETE` policy (`rd_wallet_avatar_staff_delete`) is overly broad. | Apply `20270101180000` (`drafts/` staff delete, `members/` admin delete). |
| **Function Execution Permissions** | **AVAILABLE AND ENABLED (Hardening Pending)** | `70` `SECURITY DEFINER` functions + `rd_get_current_firebase_role` callable by `authenticated`; `1` (`get_public_display()`) callable by `anon`; `25` live functions still have `search_path=public`. | Apply `20270101120000`, `20270101140000`, `20270101160000`, `20270101180000` + pin `rd_apply_mutation` (Part 3). |
| **Database Connection Pooler** | **AVAILABLE AND ENABLED** | Live pooler: `default_pool_size = 15`, `max_client_conn = 200`, `statement_timeout = 8s` (`authenticated`/`authenticator`), `3s` (`anon`), `idle_in_transaction_session_timeout = 60s` (`supabase_auth_admin`). | Adequate for current scale; keep pooler usage non-exhaustive. |
| **JWT & Service-Role Key Exposure** | **AVAILABLE AND ENABLED** | Live JS bundle (`index-Do9nJ_c9.js`) verified free of `sb_secret_`, `service_role`, and `EDGE_JOB_SECRET`. Only publishable key is shipped to client. | Keep secret keys server-only in Cloudflare Pages Secrets & Supabase Edge Secrets. |
| **Scheduled-Job Auth & Extensions** | **AVAILABLE AND ENABLED (Edge Sync Pending)** | Vault stores `rd_dashboard_edge_job_secret`; cron `#1` & `#2` active and succeeding. `pg_net` (`0.20.4`) sits in `public` (`extrelocatable = false`). Live Edge Functions lack `constantTimeEquals`. | Deploy updated Edge Functions with `constantTimeEquals`. |
| **Automatic Database Backups / PITR** | **PAID-PLAN ONLY** | Verified via `backups list`: `backups: []`, `pitr_enabled: false` on Free plan. | Use manual logical `pg_dump` / `psql` backup & isolated restore validation (Part 4). |
| **Leaked-Password Protection** | **PAID-PLAN ONLY** | Requires Pro plan or higher in Supabase Auth; additionally `auth.users = 0` (Firebase Auth handles user passwords). | Marked plan-gated & non-applicable to Firebase end users. |
| **Single Session per User (Supabase Auth)** | **PAID-PLAN ONLY** | Supabase Auth session single-device limit requires Pro+, and `auth.users = 0`. | Implemented via app layer (`rd_internal.staff_device_sessions` + `/api/auth/session/*` + Firebase Admin revocation). |
| **Auth Session Timeouts / Log Retention / Platform Audit Logs / Org MFA Enforcement** | **PAID-PLAN ONLY** | Free plan provides 1-day API log retention, no Org SAML/enforced Org MFA, no Pro platform audit logs, no custom GoTrue session timeouts. | Compensated by DB audit tables (`operational_events`, `wallet_member_audit`, `pos_bill_*_audit`, `staff_device_session_audit`, `rd_food_menu_audit`). |
| **Supabase Auth End-User Settings (Email/OTP/TOTP/Password Rules)** | **NOT APPLICABLE TO APP ARCHITECTURE** | `config diff` shows Supabase Auth `email.enable_confirmations = true`, `otp_length = 8`, `mfa.totp.* = true`, **but `auth.users = 0`**. Firebase Authentication (`rd-time-management-web`) issues all end-user ID tokens. | Do NOT enable Supabase Auth login flows or import users. |
| **Supabase Dashboard / Org Admin Account MFA** | **AVAILABLE — OPERATOR VERIFICATION REQUIRED** | Organization `rudradave12's Org` (`oosfdwofoqkrtlmsbxic`) admin MFA status cannot be queried from CLI (`BLOCKED`). | Operator should ensure TOTP MFA is enabled on every personal Supabase Dashboard login (`https://supabase.com/dashboard/account/security`). |

### Direct Database Client SSL Compatibility Matrix (Part 2D)

1. **Browser Client (`client/src/`):** Connects strictly via HTTPS to Supabase PostgREST/Storage (`TLS 1.2+`); no direct Postgres socket.
2. **Cloudflare Pages Functions (`functions/_lib/edgeSession.ts`):** Connects via HTTPS fetch to Supabase REST/RPC; no direct Postgres socket.
3. **Supabase Edge Functions (`supabase/functions/`):** Connects via HTTPS `createClient(SUPABASE_URL, ...)` to Supabase REST/RPC; no direct Postgres socket.
4. **Database Cron (`pg_cron`):** Runs natively inside Postgres (`localhost:5432`) via internal scheduler.
5. **CLI / Maintenance (`npx supabase`, `pg_dump.exe`):** `ssl-enforcement.database = true` is ALREADY active live (`appliedSuccessfully: true`) and compatible with `npx supabase` (`3.8.0`) & PostgreSQL `17.10` TLS (`sslmode=require`). Notice `db.dlswlqfmxmcbqtdzsfjf.supabase.co` direct host relies on IPv6 unless using the IPv4 Session Pooler on IPv4-only networks.

---

## PART 3 — Confirmed Supabase Security Gaps & Remediation Verification

### A. `SECURITY DEFINER` Function Inventory (`117` Live Functions: `67 public` + `3 rd_internal` Auth-Callable, `1` Anon-Callable)

Full inspection of all `153` custom non-extension functions (`117` `SECURITY DEFINER`, `36` `INVOKER`) in `public` and `rd_internal`:
- **`anon`-callable `SECURITY DEFINER` (`1`):** `public.get_public_display()` — `search_path = ''`, read-only SQL, returns `profile`, `sessions`, and `upcomingBookings` with hardcoded `'Customer'` / `'Booking'` string literals. Zero customer phone numbers, wallet balances, billing totals, emails, or staff/admin fields exposed.
- **`authenticated`-callable `SECURITY DEFINER` (`67 public` + `3 rd_internal`):**
  - All write RPCs delegate identity/authorization to server-side Firebase JWT + `rd_internal.firebase_staff_allowlist` helpers (`is_rd_firebase_staff()`, `rd_pos_require_staff()`, `rd_session_billing_require_staff()`, `rd_internal.require_rd_admin()`, `rd_pos_require_admin()`).
  - **Confirmed live gaps fixed in pending migrations (`20261227120000`–`20270101180000`):**
    1. **Mutable/non-empty `search_path` (`25` live `authenticated`-callable functions + `29` internal/trigger functions):** Live functions such as `rd_apply_mutation`, `rd_finalize_session_bill`, `rd_save_session_food_orders`, `rd_food_menu_save_*`, `rd_get_history_*`, `rd_transfer_session_group` still carry `SET search_path = 'public'`. Pending migrations `20261227150000`, `20270101120000`, and `20270101140000` pin **`SET search_path TO ''`** across all remaining `public` functions (leaving only `rd_trigger_scheduled_edge_jobs` pinned safely to `'pg_catalog', 'vault', 'net'` and Supabase-managed `rls_auto_enable` at `'pg_catalog'`).
    2. **Legacy bypass / obsolete RPCs callable directly (`6` functions live):** `rd_check_or_claim_staff_session`, `rd_verify_staff_session`, `rd_takeover_staff_session`, `rd_release_staff_session`, `rd_get_food_menu_role`, and unlocked sub-dispatcher `rd_reschedule_booking_group` remain `authenticated`-executable live (`20270101140000` revokes them to `service_role` only).
    3. **Upfront admin guard in food menu RPCs:** Live `rd_food_menu_save_category`, `rd_food_menu_save_item`, `rd_food_menu_archive_category`, `rd_food_menu_archive_item` perform locking/lookups before the table trigger fires (`20270101120000` adds upfront `rd_internal.require_rd_admin()`, and `20270101160000` restricts `rd_require_food_menu_firebase_account` to admin + `service_role`).
    4. **`save_display_profile` & conflict override RBAC:** Enforced for admin-only in `20270101160000` and `20270101180000`.
    5. **Default function privilege hardening:** `20270101140000` revokes default `EXECUTE` from `public`, `anon`, and `authenticated` for role `postgres` globally and in `public` & `rd_internal`.
- **Dynamic SQL audit (`EXECUTE` inside `SECURITY DEFINER`):** Zero unsanitized SQL concatenation exists across user-supplied parameters (`rd_transfer_session_group` live definition shows zero user-tainted `EXECUTE` strings; only fixed schema/DDL operations inside Supabase-managed `rls_auto_enable`).

### B. `get_public_display()` Read-Only / PII Audit
- **Status:** **PASS.** Tested live via PostgREST (`POST /rest/v1/rpc/get_public_display` -> `HTTP 200`). Source SQL (`steps/15872`) hardcodes `'Customer'` & `'Booking'` and omits phones, wallet fields, financial totals, and emails.

### C. `16` RLS-Enabled No-Policy Tables
- **Status:** **PASS (`defense-in-depth pending`).** Confirmed live via `pg_class`/`information_schema.table_privileges`: all `16` live internal/wallet/audit/receipt tables have zero `anon`/`authenticated` table grants (`[]`). Pending `20270101140000` preserves default-deny without adding permissive policies, creating explicit `USING (false) WITH CHECK (false)` deny-all policies across all `17` internal tables (including `rd_internal.staff_device_auth_watermarks`).

### D. Storage Deletion Policy (`storage.objects` / `rd-member-avatars`)
- **Status:** **FAIL live / Hardened in `20270101180000` (check owner privilege on hosted apply).** Live `rd_wallet_avatar_staff_delete` allows all staff to delete any file in `rd-member-avatars`. `20270101180000` replaces it with staff `drafts/%` deletion + admin-only `members/` deletion — note hosted `postgres` lacks table ownership of `storage.objects` (`supabase_storage_admin`), so `20270101180000` wraps policy replacement with an `insufficient_privilege` notice requiring Dashboard/storage-admin application if skipped during migration.

### E. `pg_net` Extension in `public`
- **Status:** **ACCEPTED RISK.** `pg_net` (`0.20.4`) has `extrelocatable = false` and backs `pg_cron` job `#1` (`rd_trigger_scheduled_edge_jobs` -> `net.http_post`). Do NOT drop blindly; `20270101140000` removes `public` from `rd_trigger_scheduled_edge_jobs` `search_path`.

### F & G. Supabase Edge Functions Auth & Secrets
- **Functions Audited:** `auto-start-bookings` (live v5, `verify_jwt: false`) and `google-sheets-backup` (live v7, `verify_jwt: false`).
- **Live HTTP Verification (`2027-01-01`):**
  - `GET .../auto-start-bookings` -> `HTTP 405 Method not allowed.`
  - `POST .../auto-start-bookings` (unauthenticated) -> `HTTP 401 Unauthorized scheduler request.`
  - `GET .../google-sheets-backup` -> `HTTP 405 Method not allowed.`
  - `POST .../google-sheets-backup` (unauthenticated) -> `HTTP 401 Unauthorized scheduler request.`
- **Repo vs. Live Gap:** Both repo files (`supabase/functions/auto-start-bookings/index.ts` and `supabase/functions/google-sheets-backup/index.ts`) use `constantTimeEquals(provided, expected)` against Vault-backed `EDGE_JOB_SECRET`, avoid logging secrets, check `POST`, and isolate `SUPABASE_SERVICE_ROLE_KEY` server-side. Replay safety is enforced idempotently in SQL (`rd_auto_start_due_bookings`, `rd_claim_backup_events`) + Sheet ID dedupe (`hasEventId`). Live v5/v7 still run `===` until Edge Function redeployment is approved.
- **Required Secret Names Verified Live:** `EDGE_JOB_SECRET`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` / `SUPABASE_SECRET_KEY`, `GOOGLE_SHEETS_SPREADSHEET_ID`, `GOOGLE_SHEETS_SERVICE_ACCOUNT_EMAIL`, `GOOGLE_SHEETS_SERVICE_ACCOUNT_PRIVATE_KEY`, `GOOGLE_SHEETS_INCLUDE_CUSTOMER_PHONE`.
