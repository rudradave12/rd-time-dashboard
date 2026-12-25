# RD TIME DASHBOARD — Production Rollout Runbook (`20261226*`)

**Status:** Change Review Draft — **Migrations NOT applied to production. Deployment NOT executed.**  
**Target Supabase:** `rd-time-webapp` (`dlswlqfmxmcbqtdzsfjf`, `ap-south-1`, PostgreSQL `17.6.1.166`)  
**Target Firebase:** `rd-time-management-web`  
**Feature Flags at Rollout Start:** `RD_POS_WALLET_SPLIT_MIGRATION_APPLIED=false`, `ALLOW_IN_MEMORY_DEVICE_SESSIONS=false`

> **CRITICAL:** Never reapply any migration from `20261225050128` through `20261225102703`. Never run destructive `DROP`, `TRUNCATE`, `DELETE`, or down-migrations that remove historical POS bills, payments, wallet ledger entries, audit records, or receivables.

---

## A. Preconditions & Sign-Off Checkpoints

1. **Exact Migration Artifact Integrity (SHA-256)**
   Verify checksums before executing any file:
   ```text
   525e4bf5f984c8e8e4b0783c2cd174afe66d054b2dfa0ca548ce6deadae03b15  supabase/migrations/20261226010000_rd_persistent_device_sessions.sql
   7f2f63ffd2f9b0fb2cca9f34fb68b9668c9273a784347feae9fef3e761c003a3  supabase/migrations/20261226020000_rd_pos_wallet_split_receivables.sql
   aeb5c4e47c4fc2f47cbbe097e4d022c1e85ae3e2600a4a4020d4080ce6c7ee39  supabase/migrations/20261226030000_rd_security_definer_search_path_hardening.sql
   ```
2. **PostgreSQL Version Check**
   - Production reported: `17.6.1.166`
   - Isolated validation tested: `17.12` (Debian 12 PGDG; exact `17.6` package unavailable in current `bookworm-pgdg` index)
   - No PG `17.7–17.12`-only features exist in the three staged files.
3. **Read-Only Live Schema Reconciliation (REQUIRED BEFORE APPROVAL)**
   - Run `scripts/inspect-production-schema-readonly.sql` against production with a read-only connection:
     ```bash
     psql "$READONLY_PROD_DB_URL" -v ON_ERROR_STOP=1 -f scripts/inspect-production-schema-readonly.sql
     ```
   - Confirm:
     - All 10 recent migrations (`20261225050128`–`20261225102703`) are present in `supabase_migrations.schema_migrations`.
     - `rd_internal.firebase_staff_allowlist`, `rd_internal.current_verified_firebase_uid()`, and `rd_internal.require_rd_admin()` exist.
     - `public.wallet_transactions.source_id` has type `text`.
     - `public.pos_bills`, `public.pos_bill_payments`, `public.wallet_members`, `public.member_wallets`, `public.wallet_transactions`, and `public.wallet_member_audit` columns/constraints/triggers match `docs/production-staging-schema-diff-20261226.json`.
     - `public.rd_pos_get_bill(text)` preserves `authenticated=true, service_role=true, anon=false`.
     - No unexpected `public.rd_pos_update_pricing_rule*` / `upsert_pricing_tier` / `delete_pricing_tier` signature introduces conflicting behavior.
4. **Firebase & Backend Readiness Check**
   - Firebase Auth (`rd-time-management-web`) verified with real staging accounts (`admin`, `staff`, inactive/unlisted).
   - **Required for Multi-Device Takeover:** Install `firebase-admin` in `server/package.json`, set `FIREBASE_ADMIN_REVOCATION_ENABLED=true`, mount ADC at `GOOGLE_APPLICATION_CREDENTIALS` with `roles/firebaseauth.admin`, and test real `revokeRefreshTokens(uid)` + token rejection. *(If deferred, multi-device takeover intentionally fails closed with `503 TAKEOVER_UNAVAILABLE`.)*
   - Backend env configured with `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `SUPABASE_PUBLISHABLE_KEY`, `FIREBASE_AUTH_ENABLED=true`, `FIREBASE_PROJECT_ID=rd-time-management-web`, `ALLOW_IN_MEMORY_DEVICE_SESSIONS=false`, and `RD_POS_WALLET_SPLIT_MIGRATION_APPLIED=false`.
5. **Backup, Maintenance Window & Approvals**
   - [ ] Fresh Supabase PITR / manual logical backup verified immediately before window start.
   - [ ] Low-traffic shop maintenance window scheduled (no active billing shifts during DDL lock acquisition on `pos_bills`, `pos_bill_payments`, `wallet_transactions`).
   - [ ] Change approval signed off by DB Owner + Backend Owner.
   - [ ] Operator confirms rollback is **forward-repair only** (no destructive down-migration).

---

## B. Migration Order & Per-Migration Gate Checks

Execute migrations **one at a time**, strictly in order, using `psql -v ON_ERROR_STOP=1`. Stop immediately on any error or failed smoke check.

### Step 1: `20261226010000_rd_persistent_device_sessions.sql`

- **Pre-check:**
  - Confirm `rd_internal.firebase_staff_allowlist` and `rd_internal.current_verified_firebase_uid()` exist.
  - Confirm `rd_internal.staff_device_sessions` does not already exist unexpectedly.
- **Command:**
  ```bash
  psql "$PROD_MIGRATION_DB_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/20261226010000_rd_persistent_device_sessions.sql
  ```
- **Expected result:** Single transaction commits cleanly; creates 3 `rd_internal` tables with RLS + FORCE RLS and 9 session RPCs (4 client `authenticated`/`service_role`, 1 internal `service_role`, 4 backend `rd_backend_*` `service_role`-only).
- **Smoke & permission checks:**
  - `anon` cannot `EXECUTE` any `rd_*_staff_session*` RPC (`42501`).
  - `authenticated` cannot `EXECUTE` `rd_backend_*` RPCs or `rd_internal.current_device_session_version_valid()` (`42501`).
  - `authenticated` cannot `SELECT`/`INSERT`/`UPDATE`/`DELETE` `rd_internal.staff_device_sessions*` (`42501`).
  - Non-mutating backend probe (`POST /rest/v1/rpc/rd_backend_verify_staff_session` with synthetic `__rd_health_probe__`) returns `42501` (exists & allowlist-guarded), not `404`/`PGRST202`.
- **Stop conditions:** Any SQL error, missing `rd_internal` table/RLS/FORCE RLS, or `authenticated`/`anon` able to access `rd_backend_*` or `rd_internal.staff_device_sessions`.

### Step 2: `20261226020000_rd_pos_wallet_split_receivables.sql`

- **Pre-check:**
  - Step 1 passed all checks.
  - Snapshot read-only counts/sums of `pos_bills`, `pos_bill_payments`, and `wallet_transactions` (no PII logged) for before/after comparison.
  - Keep `RD_POS_WALLET_SPLIT_MIGRATION_APPLIED=false` on the backend.
- **Command:**
  ```bash
  psql "$PROD_MIGRATION_DB_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/20261226020000_rd_pos_wallet_split_receivables.sql
  ```
- **Expected result:** Commits cleanly; adds nullable/defaulted columns, check constraints, and indexes to `pos_bills`, `pos_bill_payments`, and `wallet_transactions`; creates `rd_pos_create_bill_with_wallet`, `rd_pos_resolve_payment_split`, and `rd_pos_get_financial_reconciliation`. Existing historical rows remain unchanged.
- **Smoke & permission checks:**
  - Before/after row counts and revenue totals of existing `pos_bills`, `pos_bill_payments`, and `wallet_transactions` match identically.
  - `anon` denied `EXECUTE` on all 3 new RPCs (`42501`).
  - `staff` denied `EXECUTE`/body access to admin-only `rd_pos_get_financial_reconciliation` (`42501`).
  - Legacy `FULL_CASH` / `FULL_UPI` / `PARTIAL_CASH_UPI` read paths (`rd_pos_get_bill`, `rd_pos_list_bills`) continue working unchanged.
- **Stop conditions:** Any SQL error (`42883`, lock timeout, check constraint violation against existing rows), any mismatch in pre/post row counts or sums, or unexpected privilege grant to `anon`/`public`.

### Step 3: `20261226030000_rd_security_definer_search_path_hardening.sql`

- **Pre-check:**
  - Steps 1 and 2 passed all checks.
  - Record current ACLs for `public.rd_pos_get_bill(text)` and any present pricing mutation RPCs.
- **Command:**
  ```bash
  psql "$PROD_MIGRATION_DB_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/20261226030000_rd_security_definer_search_path_hardening.sql
  ```
- **Expected result:** Commits cleanly; pins `search_path = ''` on all present targets from the 29-function list, creates/replaces `public.rd_pos_require_admin()` (`service_role`-only), hardens any present pricing mutation RPCs to `rd_internal.require_rd_admin()`, and issues `NOTIFY pgrst, 'reload schema'`.
- **Smoke & permission checks:**
  - `public.rd_pos_get_bill(text)` has `search_path=""` and preserves `anon=false, authenticated=true, service_role=true`.
  - `public.rd_pos_require_admin()` has `anon=false, authenticated=false, service_role=true`.
  - Any present pricing mutation RPC denies `anon` and `staff`, allows `admin`.
  - PostgREST schema cache reloaded successfully.
- **Stop conditions:** Any SQL error, ACL regression on `rd_pos_get_bill(text)`, or `staff`/`anon` able to execute admin-only pricing mutation RPCs.

---

## C. Recovery Plan (Forward-Repair Only)

Do **NOT** run destructive down-migrations. Once historical or live traffic writes to the new tables/columns, dropping tables or columns causes irreversible data loss.

| Component | Reversible via Config / Forward Patch? | Recovery Action |
| --- | --- | --- |
| `RD_POS_WALLET_SPLIT_MIGRATION_APPLIED` feature flag | **Yes (instant)** | Set `RD_POS_WALLET_SPLIT_MIGRATION_APPLIED=false` and restart backend/refresh capabilities cache. Wallet + Split UI immediately hides/blocks while legacy POS continues. |
| `20261226010000` device-session enforcement | **Yes (forward SQL)** | If a bug blocks staff login, apply a targeted forward migration fixing the RPC logic or temporarily grant/revoke specific session RPCs — never drop `staff_device_session_audit`. |
| `20261226020000` additive columns & RPCs | **Irreversible after live writes** | Leave additive columns/indexes/ledger rows intact. If an RPC bug appears, keep feature flag `false`, patch the RPC with `CREATE OR REPLACE FUNCTION` in a new timestamped forward migration, and verify reconciliation invariants. |
| `20261226030000` `search_path` / ACL hardening | **Yes (forward SQL)** | If a specific function fails due to an unqualified object reference under `search_path = ''`, apply a targeted `CREATE OR REPLACE FUNCTION` schema-qualifying that reference — never reset `search_path` globally to `public`. |
| Pre-migration disaster recovery | Last resort only | Restore from the verified pre-window PITR/backup only if zero unrecoverable live business transactions occurred after the window start; requires explicit incident lead approval. |

---

## D. Post-Migration Verification

1. **Database Verification (read-only):**
   - Re-run `scripts/inspect-production-schema-readonly.sql` and compare against baseline:
     - All 3 `rd_internal` session tables exist with `rls_enabled = true` and `force_rls_enabled = true`.
     - All target `SECURITY DEFINER` RPCs show `search_path=""`.
     - `anon` has zero `EXECUTE` on all RD RPCs; `authenticated` has zero `EXECUTE` on `rd_backend_*` and `rd_pos_require_admin()`.
     - `public.rd_pos_get_bill(text)` retains `service_role=true`.
   - Confirm accounting invariants on historical bills: zero negative balances, zero orphaned `pos_bill_payments`, `wallet_transactions` debit uniqueness index valid, zero unintended diffs vs pre-migration snapshot.
2. **Backend Verification:**
   - `GET /api/health` returns `200`, `capabilities.deviceSessionsPersistent: true`, `capabilities.deviceSessionsPersistentReady: true`, `capabilities.walletSplitOperatorEnabled: false`, `capabilities.walletSplitSupported: false`, and leaks zero secrets/tokens.
   - `GET /api/ready` returns `200` with `ready: true` (or reports explicit warning if `firebase-admin` revocation is not yet configured).
   - Missing/invalid `x-rd-device-session-id` on protected routes is rejected (`409 SESSION_SUPERSEDED` or `401`/`403` when unauthenticated).
   - Public TV endpoints (`/api/sessions/active`, `/api/bookings/upcoming`, `/api/display/profile`) return zero `customerPhone` / PII.
3. **Frontend / Counter Smoke Checks:**
   - Admin and staff Firebase sign-in succeed and resolve exact role from `public.rd_get_current_firebase_role()`.
   - Single-device claim, heartbeat, and sign-out work; food menu catalog loads; legacy `FULL_CASH` / `FULL_UPI` billing displays accurately; Wallet + Split controls remain disabled.

---

## E. Explicit Operator Feature Enablement (Separate Change)

**Do NOT flip `RD_POS_WALLET_SPLIT_MIGRATION_APPLIED=true` during the initial migration window.**

Enable Wallet + Split only after a separate operator change review confirming:
1. All three `20261226*` migrations have run cleanly and soaked with zero errors.
2. Reconciliation invariants pass on live data (`rd_pos_get_financial_reconciliation` verified by an admin account).
3. Staff training on partial-due receivables and wallet split settlement is complete.
4. Operator explicitly sets `RD_POS_WALLET_SPLIT_MIGRATION_APPLIED=true` on the backend and confirms `GET /api/health` reports `walletSplitOperatorEnabled: true` AND `walletSplitSupported: true` (dual-gated by live probe).
