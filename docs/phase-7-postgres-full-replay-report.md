# RD TIME DASHBOARD — Phase 7 Full PostgreSQL 17 Migration Replay Report

**Date:** 2026-12-25  
**Tested Engine:** PostgreSQL `17.12` (Debian 12 PGDG `17.12-1.pgdg12+1`, `server_version_num = 170012`)  
**Production Reported Engine:** PostgreSQL `17.6.1.166` (Supabase `rd-time-webapp`, `dlswlqfmxmcbqtdzsfjf`, `ap-south-1`)  
**Version Limitation:** Exact PostgreSQL `17.6` package is unavailable in Debian 12 `bookworm-pgdg` (`17.10`, `17.11`, `17.12` only). No `17.7–17.12`-only SQL features are used by `20261226*`.  
**Status Legend:** `PASS` · `FAIL` · `NOT RUN` · `BLOCKED`

---

## 1. Local Migration Inventory & Checksums

- **Total local SQL migrations:** `83` (`80` pre-`20261226` + `3` staged `20261226*`)
- **Unique version prefixes:** `83` (`0` duplicate versions, strictly timestamp-ordered)
- **Known remotely applied recent migrations (10 — never reapply):** `20261225050128`, `20261225050219`, `20261225052453`, `20261225053651`, `20261225060001`, `20261225060043`, `20261225060807`, `20261225083228`, `20261225094642`, `20261225102703`

Staged migration SHA-256 checksums (unchanged since Phase 5):
```text
525e4bf5f984c8e8e4b0783c2cd174afe66d054b2dfa0ca548ce6deadae03b15  supabase/migrations/20261226010000_rd_persistent_device_sessions.sql
7f2f63ffd2f9b0fb2cca9f34fb68b9668c9273a784347feae9fef3e761c003a3  supabase/migrations/20261226020000_rd_pos_wallet_split_receivables.sql
aeb5c4e47c4fc2f47cbbe097e4d022c1e85ae3e2600a4a4020d4080ce6c7ee39  supabase/migrations/20261226030000_rd_security_definer_search_path_hardening.sql
```

---

## 2. Raw Chronological Full Replay (`scripts/test-postgres17-full-replay.mjs`)

Compatibility layer installed (minimal Supabase-managed primitives only; **zero** RD business tables fabricated):
- Roles: `anon` (`NOLOGIN`), `authenticated` (`NOLOGIN`), `service_role` (`NOLOGIN BYPASSRLS`)
- Publication: `supabase_realtime`
- Schemas: `auth`, `storage`, `extensions`, `supabase_migrations`
- Functions/tables: `auth.jwt()`, `auth.role()`, `auth.uid()`, `storage.buckets`, `storage.objects` (RLS enabled), `supabase_migrations.schema_migrations`

**Result: INCOMPLETE (`FAIL` on clean chronological replay — `64/80` pre-`20261226` passed, `16/80` failed; `2/3` staged passed on broken replay base)**

| Check | Status | Result |
| --- | --- | --- |
| Raw pre-`20261226` migration replay (80 files) | `FAIL` | `64/80 PASS`, `16/80 FAIL` |
| Staged `20261226010000` on raw replay DB | `PASS` | Executed cleanly |
| Staged `20261226020000` on raw replay DB | `FAIL` | `pos_bills_wallet_member_uuid_fkey cannot be implemented` (cascaded from broken `wallet_members` created by raw replay failure chain) |
| Staged `20261226030000` on raw replay DB | `PASS` | Executed cleanly |
| `scripts/inspect-production-schema-readonly.sql` dry-run | `PASS` | Executed cleanly inside `BEGIN READ ONLY; ... ROLLBACK;` |

### Exact 16 Raw Replay Failures (Zero Hidden, Zero Patched)

| # | Migration File | Exact PostgreSQL Error | Root Cause Category |
| --- | --- | --- | --- |
| 1 | `20260920110000_rd_audit_fixes.sql` | `cannot remove parameter defaults from existing function` | Historical function signature drift |
| 2 | `20261212100000_rd_security_and_performance_remediation.sql` | `function public.rls_auto_enable() does not exist` | Missing Supabase-managed helper function (also explains Phase 6 `rd_pos_get_bill(text)` `service_role` grant drift) |
| 3 | `20261212131528_allow_dynamic_food_category_snapshots.sql` | `relation "public.session_food_orders" does not exist` | Timestamp ordering inversion (`session_food_orders` created later in `20261212150000`) |
| 4 | `20261212131625_food_menu_audit_snapshots_and_admin_roles.sql` | `relation "public.session_food_orders" does not exist` | Same timestamp ordering inversion |
| 5 | `20261212143158_firebase_account_only_food_menu_access.sql` | `Expected rd_food_menu_list_catalog(boolean) function was not found.` | Cascade from #4 |
| 6 | `20261212193000_rd_dynamic_food_catalog_rpcs_and_admin_guard.sql` | `relation "public.rd_food_menu_admins" does not exist` | Cascade from #4 |
| 7 | `20261212213000_rd_session_billing_drafts_and_atomic_finalization.sql` | `column i.category_id_snapshot does not exist` | Cascade from #3 |
| 8 | `20261220100000_rd_pos_quantity_gaming_products.sql` | `column f.category_id_snapshot does not exist` | Cascade from #3 |
| 9 | `20261220180000_rd_dynamic_gaming_rate_management.sql` | `column "product_sku" does not exist` | Cascade from #8 |
| 10 | `20261222100000_rd_multi_setup_transfer_and_split.sql` | `column sfo.category_id_snapshot does not exist` | Cascade from #3 |
| 11 | `20261223160000_rd_digital_wallet_full_integration.sql` | `column s.assigned_player_slots does not exist` | Cascade from #10 |
| 12 | `20261224100000_rd_digital_wallet_customers_topup_pos.sql` | `column b.member_id does not exist` | Cascade from #11 |
| 13 | `20261225050128_rd_digital_wallet_member_wallet_search_registration_core.sql` | `column "normalized_full_name" does not exist` | Divergent local vs live wallet core schema (already applied remotely in production) |
| 14 | `20261225052453_rd_wallet_staff_topup_atomic_ledger.sql` | `column "payment_reference" does not exist` | Cascade from #13 |
| 15 | `20261225053651_rd_wallet_topup_optional_upi_reference.sql` | `column "payment_reference" does not exist` | Cascade from #13 |
| 16 | `20261225102703_rd_food_menu_catalog_empty_search_path_20261225.sql` | `function public.rd_food_menu_list_catalog(boolean) does not exist` | Cascade from #4 (already applied remotely in production) |

**Conclusion:** Because historical applied migrations must never be rewritten, the raw local folder is **not** a clean greenfield replay from empty PG 17. It is a historical archive containing one Supabase-managed dependency (`rls_auto_enable()`), one parameter-default conflict, and one timestamp ordering inversion (`20261212131528`/`20261212131625` before `20261212150000`) that cascades into the wallet migrations.

---

## 3. Production-Schema-Matched PG 17.12 Validation Suite (`npm run test:postgres17`)

Re-executed immediately after the raw replay against the same isolated PG `17.12` instance (using the production-equivalent baseline matching live `rd-time-webapp` `wallet_transactions.source_id TEXT` and `wallet_members.id UUID`):

- **Result:** **`PASS` (`16/16` checks passed, `0` failed)**
- Verified:
  - All 3 staged migrations apply cleanly (`20261226010000` 37ms, `20261226020000` 41ms, `20261226030000` 22ms).
  - Historical PAID POS bills & payment rows preserved identically (byte-for-byte snapshot match).
  - 19 device-session scenarios + **true parallel PostgreSQL concurrency** via independent `psql` connections and advisory lock barriers.
  - All Wallet + Split payment modes, accounting equations, `PAID`/`PARTIALLY_PAID`/`UNPAID`, Cash↔UPI transitions, receivable collections, `pos_bills_guard` GUC reset on error, wallet protections, **true parallel wallet debits/duplicate bill/receivable collection concurrency**, and admin-only `Asia/Kolkata` reconciliation.
  - Access control audit: `anon` denied (`42501`), `staff` denied admin RPCs (`42501`), `authenticated` denied `rd_backend_*` and `rd_internal.current_device_session_version_valid()`, `search_path=""` verified on all present targets.
  - Known intentional staging delta: `public.rd_pos_get_bill(text)` reports `service_role=false` in staging because `20261212100000` is skipped; production retains `service_role=true`.

---

## 4. Cleanup & Read-Only Safety Verification

- Disposable databases dropped via `DROP DATABASE IF EXISTS ... WITH (FORCE);`.
- Ephemeral `/tmp/pg17/data`, `/tmp/pg17/sock`, and `/tmp/pg17/pg.log` stopped and removed on exit.
- `scripts/inspect-production-schema-readonly.sql` line-by-line audit: starts with `begin read only;` (line 15), ends with `rollback;` (line 332), `0` DDL/DML/admin statements, `0` direct customer/wallet PII references.
