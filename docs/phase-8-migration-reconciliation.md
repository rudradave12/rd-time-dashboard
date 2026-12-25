# Phase 8 — Historical Migration Replay Forensics & Reconciliation

**Date:** 2026-12-25
**Repository:** `rd-dashboard-web-app` (local working tree)
**Target Production Reference (NOT TOUCHED):** `rd-time-webapp` (`dlswlqfmxmcbqtdzsfjf`, `ap-south-1`, PostgreSQL `17.6.1.166`)
**Local Validation Engine:** PostgreSQL `17.12 (Debian 17.12-1.pgdg12+1)` (`server_version_num = 170012`)
**Harness:** `scripts/test-postgres17-full-replay.mjs` (raw chronological) and `scripts/test-postgres17-validation.mjs` (production-schema-matched)

> **Safety compliance:** No production database was accessed or modified. No already-applied historical migration (`<= 20261225102703`) was edited, deleted, or re-timestamped. Staged `20261226*` migrations remain unapplied to production and byte-identical to Phase 5.

## 1. Executive Summary: Raw Replay vs Production-Schema-Matched Baseline

| Track | Engine | Scope | Executed | Passed | Failed | Verdict |
|---|---|---|---:|---:|---:|---|
| Raw chronological local replay | PostgreSQL 17.12 (Debian 17.12-1.pgdg12+1) | All pre-`20261226` local migrations (no business tables fabricated) | 80 | 64 | 16 | **PARTIAL / FAIL** |
| Staged `20261226*` atop raw broken baseline | PostgreSQL 17.12 (Debian 17.12-1.pgdg12+1) | `20261226010000`, `20261226020000`, `20261226030000` | 3 | 2 | 1 | **FAIL (baseline collision)** |
| Read-only inspection SQL dry-run | PostgreSQL 17.12 (Debian 17.12-1.pgdg12+1) | `scripts/inspect-production-schema-readonly.sql` (`BEGIN READ ONLY` ... `ROLLBACK`) | 1 | 1 | 0 | **PASS** |
| Production-schema-matched validation | PostgreSQL 17.12 (Debian 17.12-1.pgdg12+1) | Staged `20261226*` atop production-matched baseline (`wallet_members.id uuid`) | 16 | 16 | 0 | **PASS** |

**Duplicate migration version prefixes:** `0` (across `83` total local SQL files).

**Key conclusion:** None of the 16 raw replay failures indicates a defect in the three staged `20261226*` migrations when applied to the authoritative production schema (`wallet_members.id uuid`). They arise from four distinct historical repository conditions: (1) one parameter-default conflict (`20260920110000`), (2) one missing Supabase-managed helper (`public.rls_auto_enable()` in `20261212100000`), (3) one timestamp ordering inversion on `session_food_orders` (`20261212131528`/`20261212131625` before `20261212150000`, causing 9 downstream cascades), and (4) superseded local prototype migrations (`20261223100000`/`20261223120000`) creating `wallet_members.id text`, which silently blocks `20261225050128`'s `CREATE TABLE IF NOT EXISTS public.wallet_members (id uuid ...)` and cascades into `20261225052453`, `20261225053651`, and staged `20261226020000`.

## 2. Forensic Analysis of All 16 Pre-Phase-7 Replay Failures

### 2.1 `20260920110000_rd_audit_fixes.sql`
- **Timestamp / Version:** `20260920110000` (known remotely applied in prod: `unconfirmed until live read-only inspection`)
- **SHA-256:** `54c412f1c4186d586b8ef4a9d40bd26a65e52bf8d3525ea8880ae018828a3bda`
- **Exact PostgreSQL error:** `psql:/app/applet/supabase/migrations/20260920110000_rd_audit_fixes.sql:292: ERROR:  cannot remove parameter defaults from existing function`
- **SQLSTATE note:** 42P13 (cannot remove parameter defaults from existing function; psql stderr omitted code without VERBOSITY=verbose)
- **Failing statement:** CREATE OR REPLACE FUNCTION public.rd_edit_session_start_time(..., p_payload jsonb) (line 292; signature at line 196)
- **Required dependency:** Existing signature from 20260918220000_rd_hard_close_1130_boundary.sql:20 defines p_payload jsonb DEFAULT '{}'::jsonb
- **Root-cause category:** **Historical parameter-default conflict**
- **Corrective action:** DO NOT edit historical migration. Retain as historical drift; reconcile final signature via scripts/inspect-production-schema-readonly.sql.

### 2.2 `20261212100000_rd_security_and_performance_remediation.sql`
- **Timestamp / Version:** `20261212100000` (known remotely applied in prod: `unconfirmed until live read-only inspection`)
- **SHA-256:** `5912c70dfb8febc99568a82f8e6f6e3995e3e2914ea3f57e8abc9d22fd1689ff`
- **Exact PostgreSQL error:** `psql:/app/applet/supabase/migrations/20261212100000_rd_security_and_performance_remediation.sql:468: ERROR:  function public.rls_auto_enable() does not exist`
- **SQLSTATE note:** 42883 (undefined_function)
- **Failing statement:** Event trigger referencing public.rls_auto_enable() (line 468)
- **Required dependency:** Supabase-managed helper function public.rls_auto_enable() (present in hosted Supabase, absent in bare PG 17)
- **Root-cause category:** **Missing Supabase-managed platform helper**
- **Corrective action:** DO NOT edit historical migration. Account for rls_auto_enable() in staging harness only if reproducing historical grants; note lines 461-462 grant rd_pos_get_bill(text) to service_role (explains ACL drift when skipped).

### 2.3 `20261212131528_allow_dynamic_food_category_snapshots.sql`
- **Timestamp / Version:** `20261212131528` (known remotely applied in prod: `unconfirmed until live read-only inspection`)
- **SHA-256:** `66fd1833d65e1aba83006224844bbfa1741f7cc8ed4010edfbd40de142982305`
- **Exact PostgreSQL error:** `psql:/app/applet/supabase/migrations/20261212131528_allow_dynamic_food_category_snapshots.sql:5: ERROR:  relation "public.session_food_orders" does not exist`
- **SQLSTATE note:** 42P01 (undefined_table)
- **Failing statement:** ALTER TABLE public.session_food_orders ... (line 5)
- **Required dependency:** public.session_food_orders (created later in 20261212150000_rd_session_food_and_billing.sql:37)
- **Root-cause category:** **Timestamp ordering inversion**
- **Corrective action:** DO NOT rewrite timestamp of applied migration. Document ordering inversion; rely on production-schema-matched baseline and live read-only schema diff.

### 2.4 `20261212131625_food_menu_audit_snapshots_and_admin_roles.sql`
- **Timestamp / Version:** `20261212131625` (known remotely applied in prod: `unconfirmed until live read-only inspection`)
- **SHA-256:** `d959986035bc342b4569136c818d9764cd98bc1cdcb832c5e88ed0e26fa97999`
- **Exact PostgreSQL error:** `psql:/app/applet/supabase/migrations/20261212131625_food_menu_audit_snapshots_and_admin_roles.sql:4: ERROR:  relation "public.session_food_orders" does not exist`
- **SQLSTATE note:** 42P01 (undefined_table)
- **Failing statement:** ALTER TABLE public.session_food_orders ... (line 4)
- **Required dependency:** public.session_food_orders (created later in 20261212150000_rd_session_food_and_billing.sql:37)
- **Root-cause category:** **Timestamp ordering inversion**
- **Corrective action:** DO NOT rewrite timestamp. Also creates public.rd_food_menu_admins and category_id_snapshot; skipping cascades into 8 downstream migrations.

### 2.5 `20261212143158_firebase_account_only_food_menu_access.sql`
- **Timestamp / Version:** `20261212143158` (known remotely applied in prod: `unconfirmed until live read-only inspection`)
- **SHA-256:** `3c1cdb264e3055745499e31b0a8b4f9183b66a6319a6f1c77c1317490f426241`
- **Exact PostgreSQL error:** `psql:/app/applet/supabase/migrations/20261212143158_firebase_account_only_food_menu_access.sql:87: ERROR:  Expected rd_food_menu_list_catalog(boolean) function was not found.`
- **SQLSTATE note:** P0001 (raise_exception)
- **Failing statement:** Assertion checking rd_food_menu_list_catalog(boolean) (line 87)
- **Required dependency:** rd_food_menu_list_catalog(boolean) from failed 20261212131625
- **Root-cause category:** **Cascade (from #3/#4)**
- **Corrective action:** DO NOT edit. Resolves on production baseline where food-menu objects already exist.

### 2.6 `20261212193000_rd_dynamic_food_catalog_rpcs_and_admin_guard.sql`
- **Timestamp / Version:** `20261212193000` (known remotely applied in prod: `unconfirmed until live read-only inspection`)
- **SHA-256:** `7a0149da517ea3086d4cf050569610c797d937b598ab94f210758649af70ed64`
- **Exact PostgreSQL error:** `psql:/app/applet/supabase/migrations/20261212193000_rd_dynamic_food_catalog_rpcs_and_admin_guard.sql:57: ERROR:  relation "public.rd_food_menu_admins" does not exist`
- **SQLSTATE note:** 42P01 (undefined_table)
- **Failing statement:** Reference to public.rd_food_menu_admins (line 57)
- **Required dependency:** public.rd_food_menu_admins from failed 20261212131625
- **Root-cause category:** **Cascade (from #4)**
- **Corrective action:** DO NOT edit. Resolves on production baseline.

### 2.7 `20261212213000_rd_session_billing_drafts_and_atomic_finalization.sql`
- **Timestamp / Version:** `20261212213000` (known remotely applied in prod: `unconfirmed until live read-only inspection`)
- **SHA-256:** `63f54fd359776576aa1fbff007f809dd8c7b7fbd1d63ad17398cf076c3d81f95`
- **Exact PostgreSQL error:** `psql:/app/applet/supabase/migrations/20261212213000_rd_session_billing_drafts_and_atomic_finalization.sql:1003: ERROR:  column i.category_id_snapshot does not exist`
- **SQLSTATE note:** 42703 (undefined_column)
- **Failing statement:** Query referencing i.category_id_snapshot (line 1003)
- **Required dependency:** session_food_orders.category_id_snapshot from failed 20261212131528/20261212131625
- **Root-cause category:** **Cascade (from #3/#4)**
- **Corrective action:** DO NOT edit. Resolves on production baseline.

### 2.8 `20261220100000_rd_pos_quantity_gaming_products.sql`
- **Timestamp / Version:** `20261220100000` (known remotely applied in prod: `unconfirmed until live read-only inspection`)
- **SHA-256:** `3251155f7d6d5b2bccca57440461023d8c380c30cd5fa49252a801a38ae18314`
- **Exact PostgreSQL error:** `psql:/app/applet/supabase/migrations/20261220100000_rd_pos_quantity_gaming_products.sql:496: ERROR:  column f.category_id_snapshot does not exist`
- **SQLSTATE note:** 42703 (undefined_column)
- **Failing statement:** Query referencing f.category_id_snapshot (line 496)
- **Required dependency:** category_id_snapshot from failed 20261212131528/20261212131625
- **Root-cause category:** **Cascade (from #3/#4)**
- **Corrective action:** DO NOT edit. Resolves on production baseline.

### 2.9 `20261220180000_rd_dynamic_gaming_rate_management.sql`
- **Timestamp / Version:** `20261220180000` (known remotely applied in prod: `unconfirmed until live read-only inspection`)
- **SHA-256:** `f9b3387cc8b004934cf3d7338f9e52b64963f5cd629ab1f0a614843e36974fd2`
- **Exact PostgreSQL error:** `psql:/app/applet/supabase/migrations/20261220180000_rd_dynamic_gaming_rate_management.sql:244: ERROR:  column "product_sku" does not exist`
- **SQLSTATE note:** 42703 (undefined_column)
- **Failing statement:** Reference to column product_sku (line 244)
- **Required dependency:** product_sku added by failed 20261220100000
- **Root-cause category:** **Cascade (from #8)**
- **Corrective action:** DO NOT edit. Resolves on production baseline.

### 2.10 `20261222100000_rd_multi_setup_transfer_and_split.sql`
- **Timestamp / Version:** `20261222100000` (known remotely applied in prod: `unconfirmed until live read-only inspection`)
- **SHA-256:** `e0b2fcda1d734a417b1a4e1fc8537af79818d09ce3e85ef2554d61d53022df96`
- **Exact PostgreSQL error:** `psql:/app/applet/supabase/migrations/20261222100000_rd_multi_setup_transfer_and_split.sql:1080: ERROR:  column sfo.category_id_snapshot does not exist`
- **SQLSTATE note:** 42703 (undefined_column)
- **Failing statement:** Query referencing sfo.category_id_snapshot (line 1080)
- **Required dependency:** session_food_orders.category_id_snapshot from failed 20261212131528/20261212131625
- **Root-cause category:** **Cascade (from #3/#4)**
- **Corrective action:** DO NOT edit. Resolves on production baseline.

### 2.11 `20261223160000_rd_digital_wallet_full_integration.sql`
- **Timestamp / Version:** `20261223160000` (known remotely applied in prod: `unconfirmed until live read-only inspection`)
- **SHA-256:** `fb6282cf31737655ed1bcd27af3f29e80a27271a505b4944b972dcad2a15949e`
- **Exact PostgreSQL error:** `psql:/app/applet/supabase/migrations/20261223160000_rd_digital_wallet_full_integration.sql:1035: ERROR:  column s.assigned_player_slots does not exist`
- **SQLSTATE note:** 42703 (undefined_column)
- **Failing statement:** Query referencing s.assigned_player_slots (line 1035)
- **Required dependency:** assigned_player_slots added by failed 20261222100000
- **Root-cause category:** **Cascade (from #10)**
- **Corrective action:** DO NOT edit. Resolves on production baseline.

### 2.12 `20261224100000_rd_digital_wallet_customers_topup_pos.sql`
- **Timestamp / Version:** `20261224100000` (known remotely applied in prod: `unconfirmed until live read-only inspection`)
- **SHA-256:** `b7e3bc5c5f64edef1b34787858a44184f2deb9e7e15d4c14e33a0fcf18e91c30`
- **Exact PostgreSQL error:** `psql:/app/applet/supabase/migrations/20261224100000_rd_digital_wallet_customers_topup_pos.sql:1179: ERROR:  column b.member_id does not exist`
- **SQLSTATE note:** 42703 (undefined_column)
- **Failing statement:** Query referencing b.member_id (line 1179)
- **Required dependency:** member_id added by failed 20261223160000
- **Root-cause category:** **Cascade (from #11)**
- **Corrective action:** DO NOT edit. Resolves on production baseline.

### 2.13 `20261225050128_rd_digital_wallet_member_wallet_search_registration_core.sql`
- **Timestamp / Version:** `20261225050128` (known remotely applied in prod: `YES`)
- **SHA-256:** `b7885ae0259f07209d34f5747fb2d5a74bb2064bd49325964e87bbab3589aca0`
- **Exact PostgreSQL error:** `psql:/app/applet/supabase/migrations/20261225050128_rd_digital_wallet_member_wallet_search_registration_core.sql:61: ERROR:  column "normalized_full_name" does not exist`
- **SQLSTATE note:** 42703 (undefined_column)
- **Failing statement:** Index/query referencing normalized_full_name (line 61)
- **Required dependency:** CREATE TABLE IF NOT EXISTS public.wallet_members (id uuid ...) kept obsolete id text PK from local prototype migrations 20261223100000/20261223120000
- **Root-cause category:** **Superseded local prototype table collision**
- **Corrective action:** DO NOT edit (already applied remotely in production with id uuid). Confirm live wallet_members.id = uuid via inspect-production-schema-readonly.sql.

### 2.14 `20261225052453_rd_wallet_staff_topup_atomic_ledger.sql`
- **Timestamp / Version:** `20261225052453` (known remotely applied in prod: `YES`)
- **SHA-256:** `9b6f61ddd7eff5391865998ac7fcd07fa157e3b59936f6ef7d72856d4d6c54a4`
- **Exact PostgreSQL error:** `psql:/app/applet/supabase/migrations/20261225052453_rd_wallet_staff_topup_atomic_ledger.sql:32: ERROR:  column "payment_reference" does not exist`
- **SQLSTATE note:** 42703 (undefined_column)
- **Failing statement:** Reference to column payment_reference (line 32)
- **Required dependency:** payment_reference from failed 20261225050128
- **Root-cause category:** **Cascade (from #13)**
- **Corrective action:** DO NOT edit (already applied remotely in production). Confirm via read-only inspection.

### 2.15 `20261225053651_rd_wallet_topup_optional_upi_reference.sql`
- **Timestamp / Version:** `20261225053651` (known remotely applied in prod: `YES`)
- **SHA-256:** `53c663213eb22b32e5004dc6311fc3038365f4097a90422fb993ea1fa272a038`
- **Exact PostgreSQL error:** `psql:/app/applet/supabase/migrations/20261225053651_rd_wallet_topup_optional_upi_reference.sql:28: ERROR:  column "payment_reference" does not exist`
- **SQLSTATE note:** 42703 (undefined_column)
- **Failing statement:** Reference to column payment_reference (line 28)
- **Required dependency:** payment_reference from failed 20261225050128/20261225052453
- **Root-cause category:** **Cascade (from #13/#14)**
- **Corrective action:** DO NOT edit (already applied remotely in production). Confirm via read-only inspection.

### 2.16 `20261225102703_rd_food_menu_catalog_empty_search_path_20261225.sql`
- **Timestamp / Version:** `20261225102703` (known remotely applied in prod: `YES`)
- **SHA-256:** `759dc303b77fa3b50c3d3358c66630b299db848cdea57cc7843c9a0c70aee955`
- **Exact PostgreSQL error:** `psql:/app/applet/supabase/migrations/20261225102703_rd_food_menu_catalog_empty_search_path_20261225.sql:19: ERROR:  function public.rd_food_menu_list_catalog(boolean) does not exist`
- **SQLSTATE note:** 42883 (undefined_function)
- **Failing statement:** ALTER FUNCTION public.rd_food_menu_list_catalog(boolean) ... (line 19)
- **Required dependency:** public.rd_food_menu_list_catalog(boolean) from failed 20261212131625
- **Root-cause category:** **Cascade (from #4)**
- **Corrective action:** DO NOT edit (already applied remotely in production). Confirm via read-only inspection.

## 3. Why `20261226020000` Failed Only on Raw Replay

| Staged Migration | SHA-256 | Raw Broken Baseline | Production-Schema-Matched PG 17.12 |
|---|---|---|---|
| `20261226010000_rd_persistent_device_sessions.sql` | `525e4bf5f984c8e8e4b0783c2cd174afe66d054b2dfa0ca548ce6deadae03b15` | PASS | **PASS** |
| `20261226020000_rd_pos_wallet_split_receivables.sql` | `7f2f63ffd2f9b0fb2cca9f34fb68b9668c9273a784347feae9fef3e761c003a3` | FAIL — `psql:/app/applet/supabase/migrations/20261226020000_rd_pos_wallet_split_receivables.sql:42: ERROR:  foreign key constraint "pos_bills_wallet_member_uuid_fkey" cannot be implemented` | **PASS** |
| `20261226030000_rd_security_definer_search_path_hardening.sql` | `aeb5c4e47c4fc2f47cbbe097e4d022c1e85ae3e2600a4a4020d4080ce6c7ee39` | PASS | **PASS** |

On raw replay, local prototype migrations `20261223100000` and `20261223120000` already created `public.wallet_members` with `id text primary key`. When `20261225050128` ran `CREATE TABLE IF NOT EXISTS public.wallet_members (id uuid primary key ...)`, PostgreSQL kept the incompatible `text` table. Consequently, line 42 of `20261226020000_rd_pos_wallet_split_receivables.sql` (`FOREIGN KEY (wallet_member_uuid) REFERENCES public.wallet_members(id)`) failed with `foreign key constraint "pos_bills_wallet_member_uuid_fkey" cannot be implemented` (`text` vs `uuid`). On the production-schema-matched baseline (`wallet_members.id uuid`), all 3 staged migrations and all `16/16` validation scenarios pass.

Note also on `rd_pos_get_bill(text)` ACL drift: `20261212100000_rd_security_and_performance_remediation.sql` lines 461–462 grant `service_role` on `public.rd_pos_get_bill(text)`. Because line 468 failed on missing `public.rls_auto_enable()` in bare PG 17, rolling back that file also omitted the `service_role` grant — explaining the ACL difference observed during Phase 6 reconciliation.

## 4. Complete 80-Row Pre-`20261226` Migration Reconciliation Table

| # | Migration Filename | Version | SHA-256 (prefix) | Known Recent Prod Applied | Raw Replay | Root-Cause Category / Note |
|---:|---|---|---|---|---|---|
| 1 | `20260914170000_rd_dashboard_cloud_schema.sql` | `20260914170000` | `ad2abdf754ea` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 2 | `20260914173000_rd_dashboard_operations.sql` | `20260914173000` | `154de24fc089` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 3 | `20260914174500_rd_dashboard_time_hardening.sql` | `20260914174500` | `cd07af61e9aa` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 4 | `20260914180000_rd_dashboard_backup_status.sql` | `20260914180000` | `3ba77f43f425` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 5 | `20260914181500_rd_dashboard_public_tv_privacy.sql` | `20260914181500` | `1faa97514ee0` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 6 | `20260916100000_rd_dashboard_time_corrections_and_group_reschedule.sql` | `20260916100000` | `3f5c8339c6f0` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 7 | `20260918050145_rd_auto_end_midnight_sessions_remote.sql` | `20260918050145` | `1806f8b70e9b` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 8 | `20260918103000_rd_auto_end_midnight_sessions.sql` | `20260918103000` | `a1a3639ca969` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 9 | `20260918120000_rd_operating_window_1130.sql` | `20260918120000` | `ab3601d62c6d` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 10 | `20260918190000_fix_overtime_12min.sql` | `20260918190000` | `825fb887c06e` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 11 | `20260918220000_rd_hard_close_1130_boundary.sql` | `20260918220000` | `dafa4945f6b0` | Verify via RO SQL | PASS | Sets `p_payload` default consumed/conflicted by `20260920110000` |
| 12 | `20260920100000_rd_session_transfer.sql` | `20260920100000` | `09fb86b3dd8e` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 13 | `20260920110000_rd_audit_fixes.sql` | `20260920110000` | `54c412f1c418` | Verify via RO SQL | **FAIL** | Historical parameter-default conflict |
| 14 | `20260920120000_rd_production_final_audit.sql` | `20260920120000` | `22177dd2e59f` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 15 | `20260920123417_rd_fix_group_creation_in_rpc_remote.sql` | `20260920123417` | `01264f2b0184` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 16 | `20260920180000_rd_add_tier_to_bookings.sql` | `20260920180000` | `5cf4c1e311ed` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 17 | `20260920190000_rd_fix_group_creation_in_rpc.sql` | `20260920190000` | `f1b09f501505` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 18 | `20260921090155_rd_auto_end_before_creation_remote.sql` | `20260921090155` | `2b4d7d12bb7e` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 19 | `20260921150000_rd_auto_end_before_creation.sql` | `20260921150000` | `56af91b40015` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 20 | `20260921200000_rd_repair_autostart_engine.sql` | `20260921200000` | `ba8bfdb13622` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 21 | `20260922164915_test_migration.sql` | `20260922164915` | `55e9af9e3db4` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 22 | `20260922165553_rd_short_gap_booking_remote.sql` | `20260922165553` | `912149e5b76a` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 23 | `20260922170820_rd_short_gap_v4.sql` | `20260922170820` | `e5db3c9bd35e` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 24 | `20260922170929_rd_short_gap_v5.sql` | `20260922170929` | `47d870a3d427` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 25 | `20260922171059_rd_short_gap_v6.sql` | `20260922171059` | `07c0776ffdf9` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 26 | `20260922173819_rd_open_timer_safety_remote.sql` | `20260922173819` | `92a763b1992c` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 27 | `20260922180000_rd_daily_token_system.sql` | `20260922180000` | `ec13ad551beb` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 28 | `20260922190000_rd_short_gap_booking.sql` | `20260922190000` | `4f233986fccf` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 29 | `20260922200000_rd_open_timer_safety.sql` | `20260922200000` | `aaecacf947b4` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 30 | `20260923080000_rd_task8_conflict_management.sql` | `20260923080000` | `71423efd19c1` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 31 | `20261211161500_rd_pos_billing_schema.sql` | `20261211161500` | `808ec8993fbe` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 32 | `20261211162000_rd_pos_billing_rpcs.sql` | `20261211162000` | `57a9ed4890b8` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 33 | `20261211223000_rd_booking_food_and_payment.sql` | `20261211223000` | `2dbb90f633e3` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 34 | `20261211233000_rd_phase8_audit_remediation.sql` | `20261211233000` | `51b01bfa8635` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 35 | `20261211234500_rd_complete_backend_reconciliation.sql` | `20261211234500` | `e9a74968c7e5` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 36 | `20261212100000_rd_security_and_performance_remediation.sql` | `20261212100000` | `5912c70dfb8f` | Verify via RO SQL | **FAIL** | Missing Supabase-managed platform helper |
| 37 | `20261212113000_rd_setup_reconfigure_32d_to_50c.sql` | `20261212113000` | `e7f9488d5fbd` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 38 | `20261212120000_rd_pos_food_menu_and_billing.sql` | `20261212120000` | `9b7ebb831022` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 39 | `20261212131500_rd_flexible_food_menu_catalog_and_prices.sql` | `20261212131500` | `474b9c78042e` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 40 | `20261212131508_enforce_food_item_category_reference.sql` | `20261212131508` | `534b8311276c` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 41 | `20261212131528_allow_dynamic_food_category_snapshots.sql` | `20261212131528` | `66fd1833d65e` | Verify via RO SQL | **FAIL** | Timestamp ordering inversion |
| 42 | `20261212131625_food_menu_audit_snapshots_and_admin_roles.sql` | `20261212131625` | `d959986035bc` | Verify via RO SQL | **FAIL** | Timestamp ordering inversion |
| 43 | `20261212143158_firebase_account_only_food_menu_access.sql` | `20261212143158` | `3c1cdb264e30` | Verify via RO SQL | **FAIL** | Cascade (from #3/#4) |
| 44 | `20261212150000_rd_session_food_and_billing.sql` | `20261212150000` | `caf6843f0619` | Verify via RO SQL | PASS | Creates `session_food_orders` after `20261212131528`/`20261212131625` |
| 45 | `20261212160000_rd_audit_remediation_and_hardening.sql` | `20261212160000` | `abbec863f900` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 46 | `20261212193000_rd_dynamic_food_catalog_rpcs_and_admin_guard.sql` | `20261212193000` | `7a0149da517e` | Verify via RO SQL | **FAIL** | Cascade (from #4) |
| 47 | `20261212203000_rd_history_integrity_and_auto_end_events.sql` | `20261212203000` | `4bd5e4382e1e` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 48 | `20261212213000_rd_session_billing_drafts_and_atomic_finalization.sql` | `20261212213000` | `63f54fd35977` | Verify via RO SQL | **FAIL** | Cascade (from #3/#4) |
| 49 | `20261214120000_rd_setup_correct_50c_ps4.sql` | `20261214120000` | `2c1205b0babd` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 50 | `20261214150000_rd_gaming_rate_management_rpc.sql` | `20261214150000` | `e64b7d44d474` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 51 | `20261215190000_rd_pos_delete_bill_admin_and_ack.sql` | `20261215190000` | `72138304cfe9` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 52 | `20261219100000_rd_gaming_rate_rpc_hardening.sql` | `20261219100000` | `7528dd4865ee` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 53 | `20261220100000_rd_pos_quantity_gaming_products.sql` | `20261220100000` | `3251155f7d6d` | Verify via RO SQL | **FAIL** | Cascade (from #3/#4) |
| 54 | `20261220120000_rd_gaming_two_hour_rate_support.sql` | `20261220120000` | `2f45fb92a9fd` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 55 | `20261220150000_rd_gaming_model_variant_pricing.sql` | `20261220150000` | `b95eab650789` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 56 | `20261220180000_rd_dynamic_gaming_rate_management.sql` | `20261220180000` | `f9b3387cc8b0` | Verify via RO SQL | **FAIL** | Cascade (from #8) |
| 57 | `20261221100000_rd_phase1_edit_start_time.sql` | `20261221100000` | `5966bc5d74bf` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 58 | `20261221120000_rd_phase1_edit_start_time_hardening.sql` | `20261221120000` | `95b3a59f4449` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 59 | `20261221140000_rd_phase1_edit_start_time_release.sql` | `20261221140000` | `3ae8e0363d9c` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 60 | `20261221150000_rd_phase1_manager_auth_bootstrap.sql` | `20261221150000` | `618bae259100` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 61 | `20261221160000_rd_phase2_player_count_hardening.sql` | `20261221160000` | `96471f29a739` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 62 | `20261222100000_rd_multi_setup_transfer_and_split.sql` | `20261222100000` | `e0b2fcda1d73` | Verify via RO SQL | **FAIL** | Cascade (from #3/#4) |
| 63 | `20261222120000_rd_booking_short_gap_five_min_buffer.sql` | `20261222120000` | `d1a2b138ac76` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 64 | `20261223100000_rd_digital_wallet_home_overview.sql` | `20261223100000` | `4d4603422f47` | Verify via RO SQL | PASS | Local prototype (creates `wallet_members.id text`; collides with `20261225050128`) |
| 65 | `20261223120000_rd_digital_wallet_themes_and_repair.sql` | `20261223120000` | `e15cd99f915d` | Verify via RO SQL | PASS | Local prototype (creates `wallet_members.id text`; collides with `20261225050128`) |
| 66 | `20261223140000_rd_digital_wallet_membership_backend.sql` | `20261223140000` | `2fa05e6fdf07` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 67 | `20261223160000_rd_digital_wallet_full_integration.sql` | `20261223160000` | `fb6282cf3173` | Verify via RO SQL | **FAIL** | Cascade (from #10) |
| 68 | `20261224100000_rd_digital_wallet_customers_topup_pos.sql` | `20261224100000` | `b7e3bc5c5f64` | Verify via RO SQL | **FAIL** | Cascade (from #11) |
| 69 | `20261224120000_rd_digital_wallet_pending_flows.sql` | `20261224120000` | `6b88f3858d8f` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 70 | `20261224140000_rd_pos_wallet_search_and_payment_hardening.sql` | `20261224140000` | `ebad407f1d9a` | Verify via RO SQL | PASS | Applied cleanly on bare PG 17.12 |
| 71 | `20261225050128_rd_digital_wallet_member_wallet_search_registration_core.sql` | `20261225050128` | `b7885ae0259f` | YES | **FAIL** | Superseded local prototype table collision |
| 72 | `20261225050219_rd_wallet_registration_null_duration_validation.sql` | `20261225050219` | `66f0872c4641` | YES | PASS | Applied cleanly on bare PG 17.12 |
| 73 | `20261225052453_rd_wallet_staff_topup_atomic_ledger.sql` | `20261225052453` | `9b6f61ddd7ef` | YES | **FAIL** | Cascade (from #13) |
| 74 | `20261225053651_rd_wallet_topup_optional_upi_reference.sql` | `20261225053651` | `53c663213eb2` | YES | **FAIL** | Cascade (from #13/#14) |
| 75 | `20261225060001_rd_firebase_staff_uid_allowlist_hardening.sql` | `20261225060001` | `cf0dbba45aa0` | YES | PASS | Applied cleanly on bare PG 17.12 |
| 76 | `20261225060043_rd_firebase_staff_private_helper_hardening.sql` | `20261225060043` | `30286e160c78` | YES | PASS | Applied cleanly on bare PG 17.12 |
| 77 | `20261225060807_rd_firebase_staff_role_separation.sql` | `20261225060807` | `eb4df05cb1e4` | YES | PASS | Applied cleanly on bare PG 17.12 |
| 78 | `20261225083228_rd_firebase_current_account_role_rpc.sql` | `20261225083228` | `dc15eb4e6bdd` | YES | PASS | Applied cleanly on bare PG 17.12 |
| 79 | `20261225094642_rd_production_database_rbac_hardening_20261225.sql` | `20261225094642` | `9571cc50113c` | YES | PASS | Applied cleanly on bare PG 17.12 |
| 80 | `20261225102703_rd_food_menu_catalog_empty_search_path_20261225.sql` | `20261225102703` | `759dc303b77f` | YES | **FAIL** | Cascade (from #4) |

## 5. Safe Path Forward (Without Rewriting History)

1. **Do NOT alter** any migration file with timestamp `<= 20261225102703`.
2. **Run live read-only inspection** (`scripts/inspect-production-schema-readonly.sql`) against production `rd-time-webapp` to confirm `supabase_migrations.schema_migrations`, `wallet_members.id = uuid`, `rd_pos_get_bill(text)` grants, and all signatures referenced by `20261226010000`–`20261226030000`.
3. **For future clean-slate CI replays**, add a documented snapshot/baseline fixture exported from production schema-only DDL (zero PII/data) rather than rewriting historical migration timestamps.
