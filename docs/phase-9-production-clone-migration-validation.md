# Phase 9 — Production-Clone Migration Validation

**Executed At (UTC):** `2026-12-25T12:56:48Z`
**Faithful Production Schema-Only Clone Status:** **`NOT RUN` / `BLOCKED` — No authorized read-only production DB connection is available to export a schema-only baseline (`pg_dump --schema-only`).**
**Synthetic Production-Schema-Matched Local PG 17.12 Validation:** **`PASS` (16/16 checks) — explicitly NOT a substitute for a faithful production schema clone.**

---

## 1. Why a Faithful Production Clone Could Not Be Created

- No production DB URL (`READONLY_PROD_DB_URL` / `DATABASE_URL`) or Supabase CLI credentials exist in this container (`.env` holds only public `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`).
- Docker and Podman are absent; system `psql` / `pg_dump` are absent (extracted PostgreSQL `17.12` binaries exist locally at `/tmp/pg17/root/usr/lib/postgresql/17/bin/`, including `initdb`, `pg_ctl`, `pg_dump`, `pg_restore`, and `psql`).
- Production is documented at PostgreSQL **`17.6.1.166`**, whereas the locally extracted Debian `bookworm-pgdg` engine is **`17.12`** (`server_version_num = 170012`).
- Per Phase 9 rules, the failed raw chronological replay (`64/80 PASS, 16/80 FAIL` documented in `docs/phase-8-migration-reconciliation.md`) is **NOT** used as a substitute for the actual production baseline.

---

## 2. Executed Synthetic Local Validation (Non-Clone Reference Only)

**Command run:**
```bash
RD_PG17_HOST=/tmp/pg17/p9sock RD_PG17_PORT=55433 RD_PG17_USER=postgres npm run test:postgres17
```
**Engine:** `PostgreSQL 17.12 (Debian 17.12-1.pgdg12+1)` (`server_version_num = 170012`)
**Disposable DB:** `rd_pg17_val_1798203455811_27170` (dropped automatically after test; ephemeral cluster stopped and removed via `trap`).
**Exit code:** `0` — **`16 passed, 0 failed`**.

| Validation Area | Status | Notes |
|---|---|---|
| `20261226010000_rd_persistent_device_sessions.sql` execution | **PASS** (114 ms) | SHA-256 `525e4bf5f984...` |
| `20261226020000_rd_pos_wallet_split_receivables.sql` execution | **PASS** (119 ms) | SHA-256 `7f2f63ffd2f9...` |
| `20261226030000_rd_security_definer_search_path_hardening.sql` execution | **PASS** (105 ms) | SHA-256 `aeb5c4e47c4f...` |
| Historical PAID POS bills & payment preservation (3 synthetic bills) | **PASS** | `wallet=0`, `due=0`, `0` wallet tx mutated |
| Device-session RLS + FORCE RLS & revocation from `anon`/`authenticated` | **PASS** | All 8 session RPCs `SECURITY DEFINER`, `search_path=""`, strict grants |
| Device-session lifecycle, monotonic `session_version`, stale reject | **PASS** | Scenarios 1–5, 12–13 |
| Idempotent replay, multi-hop replay without clobber, `23505` conflict | **PASS** | Scenarios 7–9 |
| True parallel concurrency (simultaneous first-claims & takeovers) | **PASS** | Independent `psql` connections |
| Expired reclaim, sign-out + re-login, fail-closed `session_ver` validator | **PASS** | Scenarios 10–11, 14 |
| Inactive/unknown UID, unauthorized release, non-`service_role` backend RPC | **PASS** | Scenarios 15–18 |
| `source_id TEXT`, unique debit index, `pos_bills_guard` GUC reset on error | **PASS** | Matches documented live column names |
| Payment modes (`FULL_CASH`, `FULL_UPI`, `PARTIAL_CASH_UPI`, `FULL_WALLET`, splits) | **PASS** | Accounting invariants hold |
| Receivables (`PAID`/`PARTIALLY_PAID`/`UNPAID`), collections, `POS_DUE_SETTLEMENT` | **PASS** | GUC reset verified |
| Wallet protections (expired, blocked, frozen, closed, insufficient, negative, overpayment, duplicate/conflicting `mutation_id`) | **PASS** | Fail-closed |
| True parallel wallet concurrency (debits, duplicate replay, receivable collections) | **PASS** | Zero negative balance |
| Financial reconciliation (`admin` allowed, `staff` denied `42501`, `Asia/Kolkata` boundary) | **PASS** | Strict debit vs fresh-collection separation |
| `rd_pos_update_pricing_rule(text, integer, integer, integer)` & hardened legacy RPCs | **PASS** | `staff`/`anon` denied `42501`, `admin` allowed, `search_path=""` |

**Known synthetic-vs-production limitation observed in catalog output:**
- In this synthetic baseline, `public.rd_pos_get_bill(text)` reports `service_role=false` because historical `20261212100000` (which references Supabase-managed `public.rls_auto_enable()`) is not replayed by the harness. Production is documented to have `service_role=true`.

---

## 3. Production Schema-Only Clone Procedure (Operator-Only)

Run strictly against an authorized read-only production role and a protected, disposable PostgreSQL `17.x` database (never export customer/financial row data unless separately authorized):

```bash
# 1. Export schema-only DDL (no customer, wallet, or POS row data)
pg_dump "$READONLY_PROD_DB_URL" \
  --schema-only --no-owner --no-privileges \
  --schema=public --schema=rd_internal --schema=supabase_migrations \
  > /tmp/rd-prod-schema-only.sql

# Optional: export role grants/ACLs separately for exact ACL fidelity
pg_dump "$READONLY_PROD_DB_URL" \
  --schema-only --schema=public --schema=rd_internal \
  --section=post-data \
  > /tmp/rd-prod-post-data.sql

# 2. Restore into a fresh disposable PostgreSQL 17.6+ database (with Supabase auth/storage/role stubs)
psql "$DISPOSABLE_CLONE_DB_URL" -X -v ON_ERROR_STOP=1 -f /tmp/rd-prod-schema-only.sql

# 3. Record pre-migration snapshot via scripts/inspect-production-schema-readonly.sql
psql "$DISPOSABLE_CLONE_DB_URL" -X -v ON_ERROR_STOP=1 -f scripts/inspect-production-schema-readonly.sql > /tmp/clone-pre.txt

# 4. Apply staged migrations strictly in order (no manual schema repairs)
psql "$DISPOSABLE_CLONE_DB_URL" -X -v ON_ERROR_STOP=1 -f supabase/migrations/20261226010000_rd_persistent_device_sessions.sql
psql "$DISPOSABLE_CLONE_DB_URL" -X -v ON_ERROR_STOP=1 -f supabase/migrations/20261226020000_rd_pos_wallet_split_receivables.sql
psql "$DISPOSABLE_CLONE_DB_URL" -X -v ON_ERROR_STOP=1 -f supabase/migrations/20261226030000_rd_security_definer_search_path_hardening.sql

# 5. Record post-migration snapshot & diff pre vs post (verify ACLs incl. rd_pos_get_bill(text) service_role=true)
psql "$DISPOSABLE_CLONE_DB_URL" -X -v ON_ERROR_STOP=1 -f scripts/inspect-production-schema-readonly.sql > /tmp/clone-post.txt
diff -u /tmp/clone-pre.txt /tmp/clone-post.txt > /tmp/clone-schema-diff.txt || true

# 6. Run full behavioral, concurrency, idempotency, RLS & historical-preservation checks, then destroy clone
```

---

## 4. Verdict

| Track | Status |
|---|---|
| Faithful production schema-only clone validation | **`NOT RUN` / `BLOCKED`** (requires operator read-only DB export) |
| Synthetic production-schema-matched PG `17.12` harness (`test:postgres17`) | **`PASS` (`16/16`)** (non-equivalent to real production clone) |
