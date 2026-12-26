# RD TIME DASHBOARD — Final Database Verification Report (2026)

**Executed At (UTC):** `2026-12-25T13:40:14Z`
**Target Production Project:** `rd-time-webapp` (ref: `dlswlqfmxmcbqtdzsfjf`, region: `ap-south-1`, reported PG `17.6.1.166`)
**Local Validation Engine:** PostgreSQL `17.12 (Debian 17.12-1.pgdg12+1)` (`server_version_num = 170012`)
**Production DDL / DML Executed:** **NONE**

---

## 1. Access & Status Matrix

| Check | Command / Reference | Status | Responsible Party |
|---|---|---|---|
| Production read-only DB connection check | Env scan (values redacted): only `GOOGLE_RUNTIME` present; `.env` has only `VITE_SUPABASE_URL` / `VITE_SUPABASE_PUBLISHABLE_KEY`; `~/.pgpass` & `~/.supabase/access-token` absent | **BLOCKED** | DB Owner |
| Execute `scripts/inspect-production-schema-readonly.sql` on live `rd-time-webapp` | Requires dedicated read-only role (`BEGIN READ ONLY ... ROLLBACK`) | **NOT RUN** | DB Owner |
| Verify live migration history, POS/wallet tables, constraints, indexes, RLS/FORCE RLS, `pos_bills_guard`, signatures, `SECURITY DEFINER`, `search_path`, ACLs (`anon`/`authenticated`/`service_role`), `pg_depend` | Part of live inspection script | **NOT RUN** | DB Owner |
| Compare live inspection against Phase 6 & Phase 9 reports | `docs/production-staging-schema-diff-20261226.json`, `docs/phase-9-production-schema-verification.md` | **NOT RUN** | DB Owner |
| Production schema-only export (`pg_dump --schema-only`, zero PII/data) & faithful disposable clone | Requires read-only prod DB URL | **BLOCKED** | DB Owner |
| Apply `20261226010000`, `20261226020000`, `20261226030000` on faithful production clone | Requires clone above | **NOT RUN** | DB Owner |
| Read-only inspection SQL dry-run on isolated PG `17.12` | `node scripts/test-postgres17-full-replay.mjs` | **PASS** | Automated (local) |
| Raw chronological replay of all `80` pre-`20261226` local migrations on bare PG `17.12` | `node scripts/test-postgres17-full-replay.mjs` → **`64/80 PASS, 16 FAIL`** (`2/3` staged atop broken baseline) | **FAIL** (documented historical drift — NOT a production clone) | See `docs/phase-8-migration-reconciliation.md` |
| Synthetic production-schema-matched PG `17.12` validation (non-clone) | `npm run test:postgres17` → **`16/16 PASS, 0 FAIL`** | **PASS** (non-clone) | Automated (local) |
| Staged migration SHA-256 verification | `sha256sum supabase/migrations/20261226*.sql` (matches Phase 5–10 byte-for-byte) | **PASS** | Automated (local) |

---

## 2. Exact Fresh Synthetic PG `17.12` Results (Non-Clone Reference)

- `20261226010000_rd_persistent_device_sessions.sql`: **PASS** (87 ms) — RLS + FORCE RLS, 8 session RPCs `SECURITY DEFINER` + `search_path=""`, true parallel concurrency, monotonic `session_version`, multi-hop idempotency, `23505` key-reuse conflict, inactive/unknown UID rejection.
- `20261226020000_rd_pos_wallet_split_receivables.sql`: **PASS** (111 ms) — historical `PAID` bills preserved identically (`wallet=0, due=0`), `source_id TEXT`, `pos_bills_guard` GUC reset on error, all payment modes, receivables, parallel wallet debits (no negative balance), `admin`-only reconciliation (`staff` denied `42501`).
- `20261226030000_rd_security_definer_search_path_hardening.sql`: **PASS** (88 ms) — `search_path=""` pinned, pricing mutation RPC denies `anon`/`staff` (`42501`), allows `admin`.
- **Known synthetic-vs-production limitation:** `rd_pos_get_bill(text)` shows `service_role=false` in the synthetic baseline because `20261212100000` (which calls Supabase-managed `public.rls_auto_enable()`) is skipped; production is documented at `service_role=true` and `20261226030000` only runs `ALTER FUNCTION ... SET search_path = ''`, which preserves existing ACLs.

---

## 3. Raw Replay Failure Root Causes (Summary — Full 80-Row Table in `docs/phase-8-migration-reconciliation.md`)

1. `20260920110000`: parameter-default conflict on `rd_edit_session_start_time` (`p_payload` default set in `20260918220000`).
2. `20261212100000`: missing Supabase-managed helper `public.rls_auto_enable()`.
3. `20261212131528` & `20261212131625`: timestamp inversion before `20261212150000` creates `session_food_orders` (9 downstream cascades: `20261212143158`, `20261212193000`, `20261212213000`, `20261220100000`, `20261220180000`, `20261222100000`, `20261223160000`, `20261224100000`, `20261225102703`).
4. `20261225050128` (cascades to `20261225052453`, `20261225053651`, and raw-baseline `20261226020000`): superseded local prototypes `20261223100000`/`20261223120000` created `wallet_members.id text`, colliding with `uuid`.

---

## 4. Operator Procedure to Close Blocked Items

Execute **Activities A & B** verbatim from `docs/phase-10-external-verification-handoff.md`:
1. Confirm `SHOW default_transaction_read_only;` with a read-only role on `rd-time-webapp`.
2. Run `scripts/inspect-production-schema-readonly.sql` and compare output with `docs/production-staging-schema-diff-20261226.json`.
3. Export schema-only DDL (`pg_dump --schema-only --schema=public --schema=rd_internal --schema=supabase_migrations`), restore into a disposable PG `17.x` DB, apply `20261226010000`–`20261226030000` in order with zero manual repairs, diff pre/post snapshots, verify regression/security tests, and destroy the clone.

**Remaining risk:** Live production schema drift (constraints, triggers, `rd_internal.*` helpers, `wallet_members.id`, `rd_pos_get_bill(text)` ACL, pricing mutation RPC signatures) remains unverified until Activity A & B return evidence.
