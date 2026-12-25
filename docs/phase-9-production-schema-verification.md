# Phase 9 — Production Read-Only Schema Verification

**Executed At (UTC):** `2026-12-25T12:56:48Z`
**Target Supabase Project:** `rd-time-webapp` (ref: `dlswlqfmxmcbqtdzsfjf`, region: `ap-south-1`, reported engine: PostgreSQL `17.6.1.166`)
**Inspection Artifact:** `scripts/inspect-production-schema-readonly.sql` (333 lines; `begin read only;` → `rollback;`; metadata only, zero row/PII reads)
**Status:** **`NOT RUN` / `BLOCKED` — No authorized read-only production database connection exists in this environment.**

---

## 1. Environment Access Check (Values Redacted)

| Check | Result |
|---|---|
| Environment variable names matching `SUPA/POSTGRES/PG/DATABASE/FIREBASE/GOOGLE/ADC/CRED/STAGING/PROD/BACKUP/PITR/RD_` | Only `GOOGLE_RUNTIME` present (no database URL, no `READONLY_PROD_DB_URL`, no Supabase service-role/secret key) |
| `.env` key names (values NOT read or printed) | `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_SUPABASE_URL` (public client config only; unusable for PostgreSQL catalog inspection) |
| `~/.pgpass` | Absent |
| `supabase` CLI | Missing |
| System `psql` | Missing (extracted PG `17.12` binaries exist only in `/tmp/pg17/root/usr/lib/postgresql/17/bin/`) |
| Git repository metadata | Workspace is **not** a `.git` repository (`fatal: not a git repository`) |

Per strict safety rules, no production writes, DDL, DML, or unauthenticated probing against `dlswlqfmxmcbqtdzsfjf` were attempted.

---

## 2. Verification Checklist Status Against Production

| Required Verification Item | Status | Evidence / Notes |
|---|---|---|
| PostgreSQL engine version (`17.x`) | **NOT RUN** | Reported `17.6.1.166` in prior docs; unconfirmed live in Phase 9 |
| Actual `supabase_migrations.schema_migrations` history | **NOT RUN** | Confirm `20261225050128`–`20261225102703` applied and `20261226*` absent |
| Wallet, POS & device-session tables, columns, types, indexes, constraints | **NOT RUN** | Covered by sections 4–7 of `scripts/inspect-production-schema-readonly.sql` |
| RLS and FORCE RLS states | **NOT RUN** | Covered by sections 4 & 8 of `scripts/inspect-production-schema-readonly.sql` |
| `pos_bills_guard` and relevant triggers | **NOT RUN** | Covered by section 9 of `scripts/inspect-production-schema-readonly.sql` |
| Function signatures, ownership, `SECURITY DEFINER`, `search_path` | **NOT RUN** | Covered by sections 10–11 of `scripts/inspect-production-schema-readonly.sql` |
| ACLs for `anon`, `authenticated`, `service_role` | **NOT RUN** | Covered by sections 4, 10 & 11 of `scripts/inspect-production-schema-readonly.sql` |
| Function dependencies (`pg_depend`) | **NOT RUN** | Covered by section 12 of `scripts/inspect-production-schema-readonly.sql` |
| `public.wallet_members.id` (`uuid`) & `public.wallet_transactions.source_id` (`text`) | **NOT RUN** | Local Phase 9 typo fixed in `docs/phase-8-external-verification-runbook.md:27` (`pos_wallet_transactions` → `wallet_transactions`) |
| `public.rd_pos_get_bill(text)` ACL preservation (`authenticated=true`, `service_role=true`, `anon=false`) | **NOT RUN** | Code review confirms `20261226030000` only runs `ALTER FUNCTION ... SET search_path = ''`, which preserves existing ACLs |
| Pricing mutation RPCs (`rd_pos_update_pricing_rule*`, `rd_pos_upsert_pricing_tier`, `rd_pos_delete_pricing_tier`) | **NOT RUN** | Guarded by `to_regprocedure()` in `20261226030000`; live presence unconfirmed |
| Non-PII allowlist aggregate summary (`account_role`, `active`) | **NOT RUN** | Covered by section 13 of `scripts/inspect-production-schema-readonly.sql` |

---

## 3. Staged Migration Integrity Check (Verified Locally)

| File | SHA-256 | Matches Phase 5/6/8? |
|---|---|---|
| `supabase/migrations/20261226010000_rd_persistent_device_sessions.sql` | `525e4bf5f984c8e8e4b0783c2cd174afe66d054b2dfa0ca548ce6deadae03b15` | **YES** |
| `supabase/migrations/20261226020000_rd_pos_wallet_split_receivables.sql` | `7f2f63ffd2f9b0fb2cca9f34fb68b9668c9273a784347feae9fef3e761c003a3` | **YES** |
| `supabase/migrations/20261226030000_rd_security_definer_search_path_hardening.sql` | `aeb5c4e47c4fc2f47cbbe097e4d022c1e85ae3e2600a4a4020d4080ce6c7ee39` | **YES** |

---

## 4. Exact Operator Procedure (Required to Clear This Gate)

1. Provision a **read-only** PostgreSQL role on `rd-time-webapp` (`dlswlqfmxmcbqtdzsfjf`, `ap-south-1`). Never use a write-capable credential for inspection.
2. Verify the session is read-only before running the script:
   ```bash
   psql "$READONLY_PROD_DB_URL" -X -v ON_ERROR_STOP=1 -c "SHOW default_transaction_read_only; SELECT current_user, current_database(), current_setting('server_version');"
   ```
3. Execute `scripts/inspect-production-schema-readonly.sql` verbatim:
   ```bash
   psql "$READONLY_PROD_DB_URL" -X -v ON_ERROR_STOP=1 \
     -f scripts/inspect-production-schema-readonly.sql \
     > /tmp/prod-schema-inspection-$(date -u +%Y%m%dT%H%M%SZ).txt
   ```
4. Store the redacted output securely outside the public repo and verify every row in Section 2 above against `docs/production-staging-schema-diff-20261226.json` and the `20261226010000`–`20261226030000` SQL assumptions.
5. Do **not** paste credentials, connection strings, or PII into tickets or chat.

---

## 5. Minor Documentation Discrepancies Caught in Phase 9

- **Fixed:** `docs/phase-8-external-verification-runbook.md:27` previously wrote `public.pos_wallet_transactions.source_id`; corrected to `public.wallet_transactions.source_id` to match `20261226020000_rd_pos_wallet_split_receivables.sql:11`, `docs/production-rollout-20261226.md:33`, and `docs/production-staging-schema-diff-20261226.json:213`.
- **Noted (unchanged historical Phase 6 doc):** `docs/production-rollout-20261226.md:39` still reads "Install `firebase-admin` in `server/package.json`" even though Phase 7 already installed `firebase-admin@^14.7.0`.

## 6. Unresolved Risks

- Until live read-only inspection completes, unexpected drift in live production constraints, triggers (`pos_bills_guard`), `rd_internal.*` helpers, `wallet_members.id`, `wallet_transactions.source_id`, or existing `rd_pos_update_pricing_rule*` signatures remains unverified.
