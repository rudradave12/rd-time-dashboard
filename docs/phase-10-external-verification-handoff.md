# Phase 10 — External Operator Verification Handoff Package

**Prepared At (UTC):** `2026-12-25T13:10:31Z`
**Status:** Ready for authorized external operator execution. **Do NOT run production migrations or deploy until all gates below return signed evidence.**

> **Security precautions (mandatory across Activities A–E):**
> - **Never** paste database URLs, service-role keys, Firebase private keys, ADC JSON files, ID tokens, refresh tokens, or raw PII into chat, tickets, or git commits.
> - Execute inspection and clone exports strictly with a **read-only** PostgreSQL role.
> - Use a **dedicated staging Firebase project** for revocation tests — never production accounts (`rd-time-management-web`).

### Verified Staged Migration Integrity Checksums (`sha256sum`)
```text
525e4bf5f984c8e8e4b0783c2cd174afe66d054b2dfa0ca548ce6deadae03b15  supabase/migrations/20261226010000_rd_persistent_device_sessions.sql
7f2f63ffd2f9b0fb2cca9f34fb68b9668c9273a784347feae9fef3e761c003a3  supabase/migrations/20261226020000_rd_pos_wallet_split_receivables.sql
aeb5c4e47c4fc2f47cbbe097e4d022c1e85ae3e2600a4a4020d4080ce6c7ee39  supabase/migrations/20261226030000_rd_security_definer_search_path_hardening.sql
```

---

## Activity A — Production Supabase Read-Only Schema Inspection

- **Target:** `rd-time-webapp` (`dlswlqfmxmcbqtdzsfjf`, `ap-south-1`, reported PG `17.6.1.166`)
- **Required role / account:** Dedicated read-only PostgreSQL inspection role (Database Owner / DBA)
- **Required permissions:** `CONNECT`, `USAGE` on `public`, `rd_internal`, `supabase_migrations`, `SELECT` on `supabase_migrations.schema_migrations` and catalog views (`pg_catalog`, `information_schema`); **zero write grants**.
- **Exact commands:**
  ```bash
  # 1. Confirm session is strictly read-only
  psql "$READONLY_PROD_DB_URL" -X -v ON_ERROR_STOP=1 \
    -c "SHOW default_transaction_read_only; SELECT current_user, current_database(), current_setting('server_version');"

  # 2. Run read-only metadata script (BEGIN READ ONLY ... ROLLBACK; zero PII)
  psql "$READONLY_PROD_DB_URL" -X -v ON_ERROR_STOP=1 \
    -f scripts/inspect-production-schema-readonly.sql \
    > /tmp/prod-schema-inspection-$(date -u +%Y%m%dT%H%M%SZ).txt
  ```
- **Expected evidence:** Redacted output file confirming PG `17.x`, migration versions, table columns/types/constraints/indexes, RLS + FORCE RLS, triggers (`pos_bills_guard`), function signatures/ACLs, `pg_depend`, and aggregate allowlist role counts.
- **Success criteria:**
  - `20261225050128`–`20261225102703` present; `20261226*` absent.
  - `public.wallet_members.id` is `uuid`; `public.wallet_transactions.source_id` is `text`.
  - `public.rd_pos_get_bill(text)` has `anon=false, authenticated=true, service_role=true`.
  - `rd_internal.firebase_staff_allowlist`, `rd_internal.current_verified_firebase_uid()`, and `rd_internal.require_rd_admin()` exist.
- **Failure handling:** Stop immediately on any schema discrepancy (e.g., `wallet_members.id != uuid`, missing `rd_internal.*` helpers, unexpected constraint names). Reconcile and re-test locally before Activity B.

---

## Activity B — Faithful Production Schema-Only Clone & Migration Validation

- **Required role / account:** Database Engineer with read-only prod export access + admin access to a **disposable** PostgreSQL `17.x` instance.
- **Required permissions:** Read-only `pg_dump --schema-only` on `rd-time-webapp` (zero row/customer/financial data exported unless separately authorized); superuser/owner on disposable clone only.
- **Exact commands:**
  ```bash
  # 1. Verify staged migration checksums match above
  sha256sum supabase/migrations/20261226*.sql

  # 2. Export schema-only DDL + ACLs (NO data / NO PII)
  pg_dump "$READONLY_PROD_DB_URL" --schema-only \
    --schema=public --schema=rd_internal --schema=supabase_migrations \
    > /tmp/rd-prod-schema-only.sql

  # 3. Restore into fresh disposable PostgreSQL 17.x DB (with auth/storage/role stubs)
  psql "$DISPOSABLE_CLONE_DB_URL" -X -v ON_ERROR_STOP=1 -f /tmp/rd-prod-schema-only.sql

  # 4. Pre-migration snapshot
  psql "$DISPOSABLE_CLONE_DB_URL" -X -v ON_ERROR_STOP=1 \
    -f scripts/inspect-production-schema-readonly.sql > /tmp/clone-pre.txt

  # 5. Apply all 3 staged migrations in order (NO manual repairs)
  psql "$DISPOSABLE_CLONE_DB_URL" -X -v ON_ERROR_STOP=1 -f supabase/migrations/20261226010000_rd_persistent_device_sessions.sql
  psql "$DISPOSABLE_CLONE_DB_URL" -X -v ON_ERROR_STOP=1 -f supabase/migrations/20261226020000_rd_pos_wallet_split_receivables.sql
  psql "$DISPOSABLE_CLONE_DB_URL" -X -v ON_ERROR_STOP=1 -f supabase/migrations/20261226030000_rd_security_definer_search_path_hardening.sql

  # 6. Post-migration snapshot + diff
  psql "$DISPOSABLE_CLONE_DB_URL" -X -v ON_ERROR_STOP=1 \
    -f scripts/inspect-production-schema-readonly.sql > /tmp/clone-post.txt
  diff -u /tmp/clone-pre.txt /tmp/clone-post.txt > /tmp/clone-schema-diff.txt || true

  # 7. Destroy disposable clone & securely remove /tmp dumps after review
  ```
- **Expected evidence:** `/tmp/clone-schema-diff.txt` (redacted), PG version output, exit codes `0` for all 3 migrations, and pass logs for device-session, wallet/split, receivables, concurrency, idempotency, RLS, and historical preservation tests.
- **Success criteria:** All 3 migrations commit with exit `0`; `rd_internal.staff_device_sessions*` have RLS + FORCE RLS; all target `SECURITY DEFINER` RPCs have `search_path=""`; `rd_pos_get_bill(text)` preserves `service_role=true`; `anon` denied `EXECUTE` on all RD RPCs; `staff` denied `rd_pos_get_financial_reconciliation`.
- **Failure handling:** Do **not** manually patch the clone to hide failures. Capture the exact SQLSTATE and statement, fix forward in a new local revision, update checksums, and re-run Activity B.

---

## Activity C — Real Staging Firebase Auth & Admin Token Revocation

- **Target:** **Dedicated staging Firebase project** (`STAGING_FIREBASE_PROJECT_ID`, never `rd-time-management-web`).
- **Required role / account:** Security Engineer / Firebase Project Admin + dedicated staging test accounts (`admin`, `staff`, `inactive`).
- **Required permissions:** IAM `roles/firebaseauth.admin` on the staging project via ADC (`GOOGLE_APPLICATION_CREDENTIALS`) or Cloud workload identity; staging backend env with `FIREBASE_AUTH_ENABLED=true`, `FIREBASE_PROJECT_ID=<staging-id>`, `FIREBASE_ADMIN_REVOCATION_ENABLED=true`, `ALLOW_IN_MEMORY_DEVICE_SESSIONS=false`, `RD_POS_WALLET_SPLIT_MIGRATION_APPLIED=false`.
- **Exact checks / procedure:**
  1. Confirm backend starts cleanly and rejects mismatched `FIREBASE_PROJECT_ID` (`PROJECT_MISMATCH` → `503 TAKEOVER_UNAVAILABLE`).
  2. Confirm missing ADC fails closed (`CREDENTIALS_UNAVAILABLE` → `503 TAKEOVER_UNAVAILABLE`, Browser A stays active).
  3. Execute full 12-step staging lifecycle with Browser A and Browser B: admin sign-in, staff sign-in, inactive rejection, device claim + heartbeat, conflict modal (no silent takeover), authorized takeover (`reauthRequired: true`), live `revokeRefreshTokens`, old-device token rejection (`verifyIdToken(token, true)`), Browser B reauth prompt preserved across sign-out, Browser B re-claim with retained `rd_device_session_id`, repeated/multi-hop idempotent replay without clobbering Browser C, and sign-out + re-login.
  4. Cross-UID check: confirm copying Browser B's `rd_device_session_id` into a different staging UID never grants `ACTIVE_SAME_DEVICE`.
- **Expected evidence:** Redacted pass/fail log table with UTC timestamps and HTTP status codes (`200`/`401`/`409`/`503`) — zero tokens, UIDs, or credentials.
- **Success criteria:** All 12 lifecycle steps + cross-UID + fail-closed negative tests PASS.
- **Failure handling:** Keep `FIREBASE_ADMIN_REVOCATION_ENABLED=false` in production until staging passes 100% (takeover stays safely fail-closed).

---

## Activity D — Backup / PITR, Restore Drill & Maintenance Window

- **Required role / account:** Release Manager / Ops Lead + Database Owner.
- **Required permissions:** Supabase project admin dashboard/read-only backup console access on `rd-time-webapp`.
- **Exact actions:**
  1. Confirm PITR active on `rd-time-webapp` (or capture fresh manual logical backup ID, UTC timestamp, and retention policy).
  2. Perform a non-destructive restore drill of a recent backup into an **isolated non-production** PG 17 instance and verify row counts/sums of `pos_bills`, `pos_bill_payments`, and `wallet_transactions` (never restore over production).
  3. Schedule a low-traffic maintenance window (no active billing shifts during DDL locks on `pos_bills`, `pos_bill_payments`, `wallet_transactions`).
  4. Record named sign-offs: **DB Owner**, **Security Owner**, **Release / Incident Lead**, and **rollback criteria** (`docs/production-rollout-20261226.md` Section C — forward-repair only).
  5. Keep `RD_POS_WALLET_SPLIT_MIGRATION_APPLIED=false` through initial rollout; authorize Wallet + Split activation only as a separate post-soak change.
- **Expected evidence:** Backup/PITR timestamp + snapshot ID, isolated restore-drill log, maintenance-window calendar approval, signed change ticket.
- **Failure handling:** Do not open a production migration window without verified backup/PITR and restore-drill evidence.

---

## Activity E — Final Disposition of Remaining Dependency Advisories

- **Required role / account:** Security Owner / Engineering Lead.
- **Exact verification commands:**
  ```bash
  npm audit --workspace=@rd-dashboard/server --omit=dev --audit-level=high
  npm audit --omit=dev
  bun audit
  ```
- **Expected baseline:** Server = **`0/0/0/0/0`**; dev-only = **`0`**; remaining runtime client/root = **3 underlying packages** (`@grpc/grpc-js@1.9.16` via `firebase@12.19.0`, `unzipper@0.10.14` and `uuid@8.3.2` via `exceljs@4.4.0`), none of whose vulnerable code paths are exposed in `client/dist` (`grpc-js: 0`, `getAuthContext: 0`, `unzipper: 0`).
- **Success criteria:** Written Security Owner acceptance for short-term rollout + tracked backlog tickets for (1) `firebase@13.x` major upgrade evaluation and (2) `exceljs` export library review (do **not** apply `npm audit fix --force` downgrade to `exceljs@1.7.0`).
- **Failure handling:** If policy forbids accepting any high lockfile advisory even when unreachable in the bundle, complete the `firebase@13` and `exceljs` replacement/upgrade work in a dedicated branch before rollout.
