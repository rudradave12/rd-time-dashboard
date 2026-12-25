# Phase 8 — External Operator Verification & Rollout Runbook

**Date:** 2026-12-25
**Purpose:** Exact operator-only procedures for the remaining external requirements that cannot run inside this isolated local container.
**Current Gate:** Do **NOT** apply migrations to production, deploy, or enable Wallet + Split until every applicable gate below is signed off.

> **Never** print or commit passwords, service-role keys, Firebase private keys, ID tokens, refresh tokens, or full database connection strings in logs, tickets, or chat transcripts.

---

## 1. Live Read-Only Production Schema Inspection (`rd-time-webapp`)

Target: Supabase project `rd-time-webapp` (`dlswlqfmxmcbqtdzsfjf`, `ap-south-1`, PostgreSQL `17.6.1.166`).
Script: `scripts/inspect-production-schema-readonly.sql` (332 lines; starts with `begin read only;`, ends with `rollback;`; 0 DDL/DML/admin statements; aggregates role counts only, zero PII).
Local dry-run status on PG `17.12`: **PASS**.

### Procedure
1. Connect with a **read-only** PostgreSQL role (or Supabase SQL Editor in read-only inspection) — never execute with write intent.
2. Run `scripts/inspect-production-schema-readonly.sql` verbatim:
   ```bash
   psql "$READONLY_PROD_DB_URL" -X -v ON_ERROR_STOP=1 -f scripts/inspect-production-schema-readonly.sql > /tmp/prod-schema-inspection-$(date +%Y%m%d).txt
   ```
3. Store output securely (do not commit raw output if it includes internal host/user identifiers) and verify:
   - `server_version` confirms PostgreSQL `17.x`.
   - `supabase_migrations.schema_migrations` includes `20261225050128`–`20261225102703` and does **not** yet include `20261226010000`–`20261226030000`.
   - `public.wallet_members.id` data type is **`uuid`** (NOT `text`).
   - `public.wallet_transactions.source_id` data type is **`text`**.
   - Exact signatures and ACLs (`anon`, `authenticated`, `service_role`) of all functions referenced by `20261226010000`–`20261226030000`, especially:
     - `public.rd_pos_get_bill(text)` (`service_role` grant discrepancy explained by `20261212100000:461-462` vs line `468`)
     - `public.rd_edit_session_start_time` parameter defaults (historical `20260920110000` conflict)
     - `public.rd_pos_create_bill`, `rd_pos_correct_bill`, `rd_pos_delete_bill`, `rd_pos_list_bills`, `rd_pos_get_financials`, `rd_pos_get_pricing_rules`, `rd_pos_update_pricing_rule`
   - `rd_internal.firebase_staff_allowlist` aggregate counts by `(account_role, active)` match expected active admins/staff.
   - Zero unexpected duplicate/legacy objects colliding with `20261226010000`–`20261226030000`.
4. Diff results against `docs/production-staging-schema-diff-20261226.json` and approve or amend before staging/prod execution.

---

## 2. Real Staging Firebase Auth & Admin Refresh-Token Revocation Verification

Target: **Dedicated staging Firebase project** (never test destructive revocations against production operator accounts).

### Preconditions
- Staging backend deployed with:
  - `FIREBASE_AUTH_ENABLED=true`
  - `FIREBASE_PROJECT_ID=<staging-firebase-project-id>` (must match staging ADC credential `project_id`)
  - `FIREBASE_ADMIN_REVOCATION_ENABLED=true`
  - ADC (`GOOGLE_APPLICATION_CREDENTIALS`) or Cloud workload identity bound to a least-privilege IAM role capable of Firebase Auth token revocation/verification.
  - `ALLOW_IN_MEMORY_DEVICE_SESSIONS=false`
  - `RD_POS_WALLET_SPLIT_MIGRATION_APPLIED=false`
- Staging Supabase database has `20261226010000` applied and two test staff/admin browser sessions (Browser A and Browser B).

### Required Test Cases (Record Redacted Evidence Only)
1. **Project mismatch fail-closed test:** Temporarily set wrong `FIREBASE_PROJECT_ID` (on isolated test instance) → confirm backend logs `PROJECT_MISMATCH` and refuses takeover with `503 TAKEOVER_UNAVAILABLE`. Restore matching ID.
2. **Missing ADC fail-closed test:** Unset ADC on isolated test instance → confirm `CREDENTIALS_UNAVAILABLE` and `503 TAKEOVER_UNAVAILABLE`; verify Browser A remains active.
3. **Live multi-device takeover + revocation:**
   - Sign in on Browser A → confirm active session claim (`session_version = N`).
   - Sign in on Browser B with same UID → confirm conflict modal (no silent takeover).
   - Confirm takeover on Browser B → verify backend returns `reauthRequired: true` and `session_version = N + 1`.
   - Confirm Browser B displays the reauthentication prompt (does **not** get cleared by `onIdTokenChanged(null)`).
   - Verify Browser A's existing refresh token is rejected by `verifyIdToken(token, true)` (revoked) and API requests return `401`/`409`.
   - Reauthenticate on Browser B with a fresh sign-in → verify Browser B re-claims using its retained `rd_device_session_id`.
4. **Cross-UID safety check:** Copy Browser B's `rd_device_session_id` into a browser signed in as a **different** staging UID → verify backend never grants `ACTIVE_SAME_DEVICE` for the wrong UID.
5. **Sign-out & heartbeat:** Verify heartbeat extends expiry for active device only, and sign-out clears the session cleanly.
6. **Multi-hop retry check:** Verify delayed replay of an older takeover idempotency key does not overwrite a newer Browser C session.

---

## 3. Operational Backup, PITR, Maintenance, Rollback & Approval Checklist

Complete every box before scheduling a production rollout window:

- [ ] **Backup & PITR:** Confirm Supabase Point-in-Time Recovery (PITR) is active on `rd-time-webapp` and record pre-migration timestamp + manual backup snapshot ID.
- [ ] **Restore Drill:** Verify a test restore from a recent backup succeeds into an isolated non-production instance (do not restore over production).
- [ ] **Migration Integrity Check:** Confirm SHA-256 hashes of the three staged migrations match Phase 5/7/8:
  - `20261226010000_rd_persistent_device_sessions.sql`: `525e4bf5f984c8e8e4b0783c2cd174afe66d054b2dfa0ca548ce6deadae03b15`
  - `20261226020000_rd_pos_wallet_split_receivables.sql`: `7f2f63ffd2f9b0fb2cca9f34fb68b9668c9273a784347feae9fef3e761c003a3`
  - `20261226030000_rd_security_definer_search_path_hardening.sql`: `aeb5c4e47c4fc2f47cbbe097e4d022c1e85ae3e2600a4a4020d4080ce6c7ee39`
- [ ] **Maintenance Window:** Schedule low-traffic window, announce brief staff re-login interruption, and confirm rollback owner is online.
- [ ] **Rollback Plan:** Document exact forward-fix vs PITR rollback trigger criteria (e.g., unexpected `42501`/`42883` errors, POS bill creation failure, persistent `503` on `/api/ready` or device-session endpoints). Keep `RD_POS_WALLET_SPLIT_MIGRATION_APPLIED=false` so Wallet + Split can be held back independently of DB migrations.
- [ ] **Sign-off Approvals:**
  - Database owner sign-off (post read-only schema inspection)
  - Security owner sign-off (Firebase Admin revocation + `0` server audit advisories)
  - Release / operations owner sign-off (backup, PITR, maintenance window, rollback readiness)

---

## 4. Wallet + Split Activation Gate (Separate Post-Rollout Decision)

Keep `RD_POS_WALLET_SPLIT_MIGRATION_APPLIED=false` during initial deployment. Only flip to `true` after ALL of the following:
1. `20261226020000` is applied cleanly in production and verified via read-only schema inspection.
2. Live POS bills (cash, UPI, partial, historical `PAID`) pass smoke verification without regressions.
3. `probeWalletSplitReadiness` returns `supported=true` in staging and production dry-run.
4. Separate business/finance sign-off authorizes enabling Wallet + Split and receivable collections.
