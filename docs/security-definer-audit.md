# SECURITY DEFINER, Extension & RLS Audit Report — RD Time Dashboard

**Audit Scope:** Complete static audit of all **83** SQL migration files under `/supabase/migrations/` (latest definition per function & table), reconciled against the production Supabase project (`rd-time-webapp`, ref `dlswlqfmxmcbqtdzsfjf`, region `ap-south-1`, PostgreSQL `17.6`) and Firebase project (`rd-time-management-web`).

> **Environment Boundary:** This workspace container lacks `psql`, the Supabase CLI, and live production credentials. Live `pg_proc` / `pg_proc.proconfig` metadata in production was NOT queried directly from this container. Re-run the SQL verification query in Section 7 in the production Supabase SQL Editor before applying any staged migrations.

---

## 1. Local Static Inventory Summary

| Metric | Count | Status & Scope |
| --- | ---: | --- |
| Remotely applied recent migrations | **10** | `20261225050128` through `20261225083228`, `20261225094642`, and `20261225102703` (`DO NOT REAPPLY`) |
| Prepared unapplied local migrations | **3** | `20261226010000_rd_persistent_device_sessions.sql`, `20261226020000_rd_pos_wallet_split_receivables.sql`, `20261226030000_rd_security_definer_search_path_hardening.sql` |
| Total latest `SECURITY DEFINER` definitions locally | **113** | Includes internal/service-only helpers (`service_role` only) and client-callable RPCs |
| Authenticated / Anon / Default-granted `SECURITY DEFINER` functions locally | **66** | 1 intentional public TV (`anon`: `get_public_display()`), 65 `authenticated`, 1 trigger function (`rd_sessions_track_segment_pause`) |
| RLS-enabled tables without permissive policies (default-deny) | **15** | Intentional deny-by-default lockdown behind `SECURITY DEFINER` RPCs / `service_role` |
| `pg_net` extension objects in `public` | **0** | `pg_net` v0.20.4 (`extrelocatable = false`) resides in schema `net` |

---

## 2. Authoritative Role Architecture (Single Source of Truth)

- **Authoritative Role Table:** `rd_internal.firebase_staff_allowlist` (`firebase_uid`, `active`, `created_at`, `notes`, `account_role`). Zero parallel allowlist tables exist anywhere in the codebase.
- **Approved Allowlist Mapping:**
  - `2fLjhPl6w4fFrma1g5pSIH3xepD3` → `admin` (Main Admin)
  - `6ZLSMy8YlkOLRXQUeXMKpS458Q13` → `admin` (Admin 2)
  - `WzebEkJzcSWHjTqi1nk48Q7uPN02` → `staff` (Staff)
- **Firebase Technical Claim:** Custom claim `role: 'authenticated'` stays untouched for PostgREST. Application roles are resolved exclusively through `public.rd_get_current_firebase_role()`, `public.is_rd_firebase_staff()`, `public.is_rd_firebase_admin()`, and `rd_internal.require_rd_admin()`.

---

## 3. Public TV Display Exception — `public.get_public_display()`

- **Grant:** Intentionally granted to `anon, authenticated, service_role` for `/display`.
- **Search Path:** Production migration `20261225094642` pinned `ALTER FUNCTION public.get_public_display() SET search_path TO ''`.
- **PII Check (`20260920110000`):** Excludes customer names, mobile numbers, emails, gamer tags, wallet balances, bill totals, and payment ledgers; exposes only station state, timers, schedule bounds, and layout profile metadata.

---

## 4. Categorized `SECURITY DEFINER` Matrix (Authenticated / Anon Callable)

### 4A. Hardened Core Auth & Food Menu RBAC Functions (Production + Local)

| Function | `search_path` | Grants | Caller Auth Helper | Required Role | Exposes Sensitive Data / Direct Table Access |
| --- | --- | --- | --- | --- | --- |
| `public.is_rd_firebase_staff()` | `''` | `authenticated, service_role` | `rd_internal.current_verified_firebase_uid()` | `admin` \| `staff` | Boolean only; no direct client table read |
| `public.is_rd_firebase_admin()` | `''` | `authenticated, service_role` | `rd_internal.current_verified_firebase_uid()` | `admin` | Boolean only; no direct client table read |
| `public.rd_get_current_firebase_role()` | `''` | `authenticated, service_role` | `rd_internal.current_verified_firebase_uid()` | `admin` \| `staff` | Caller role string only (`'admin'`/`'staff'`/`null`) |
| `public.rd_get_food_menu_access()` | `''` | `authenticated, service_role` | `rd_require_food_menu_firebase_account()` | `admin` \| `staff` | Caller UID + role + `canManageMenu` (`admin` only) |
| `public.rd_food_menu_list_catalog(boolean)` | `''` (live `20261225102703`) | `authenticated, service_role` | `rd_pos_require_staff()` + `rd_get_food_menu_access()` | `admin` \| `staff` | Catalog items & categories (no PII); trigger blocks direct non-admin writes |
| `public.rd_food_menu_save_category(jsonb)` | `public` | `authenticated, service_role` | `rd_require_food_menu_admin()` + DB trigger `rd_food_menu_admin_write_guard` | `admin` | Admin write only (`42501` for Staff) |
| `public.rd_food_menu_archive_category(jsonb)` | `public` | `authenticated, service_role` | `rd_require_food_menu_admin()` + DB trigger `rd_food_menu_admin_write_guard` | `admin` | Admin write only (`42501` for Staff) |
| `public.rd_food_menu_save_item(jsonb)` | `public` | `authenticated, service_role` | `rd_require_food_menu_admin()` + DB trigger `rd_food_menu_admin_write_guard` | `admin` | Admin write only (`42501` for Staff) |
| `public.rd_food_menu_archive_item(jsonb)` | `public` | `authenticated, service_role` | `rd_require_food_menu_admin()` + DB trigger `rd_food_menu_admin_write_guard` | `admin` | Admin write only (`42501` for Staff) |
| `public.rd_food_menu_upsert_admin(jsonb)` | `public` | `authenticated, service_role` | `rd_require_food_menu_owner()` | Owner (legacy table) | Deprecated legacy path (`canManageAdmins: false`) |

### 4B. Core Operations, Bookings, Session Food & Session Billing RPCs

| Function | `search_path` | Grants | Caller Auth Helper | Required Role | Security / Remediation Note |
| --- | --- | --- | --- | --- | --- |
| `public.get_public_display()` | `''` (live `20261225094642`) | `anon, authenticated, service_role` | Public TV exception | Public | PII-free verified; keep `anon` blocked from all other RPCs |
| `public.rd_staff_dashboard_snapshot()` | `'public'` | `authenticated, service_role` | `is_rd_firebase_staff()` | `admin` \| `staff` | Operational snapshot; verify schema qualification before `''` |
| `public.rd_apply_mutation(text,jsonb,text,timestamptz)` | `public` (`20261222120000`) | `authenticated, service_role` | Delegates to `rd_apply_mutation_core` (`is_rd_firebase_staff()`) | `admin` \| `staff` | Keep `anon` revoked; verify latest signature `proconfig` in live DB |
| `public.rd_auto_end_midnight_sessions()` | `'public'` | `authenticated, service_role` | Internal cutoff worker | `admin` \| `staff` / cron | Deterministic 11:30 PM cutoff |
| `public.rd_mark_due_bookings_ready()` | `public` | `authenticated, service_role` | `is_rd_firebase_staff()` | `admin` \| `staff` | Booking readiness state transition |
| `public.rd_reschedule_booking_group(jsonb,text)` | `public` | `authenticated, service_role` | `is_rd_firebase_staff()` | `admin` \| `staff` | Group reschedule with conflict guard |
| `public.rd_booking_json(text)` | `public` | `authenticated, service_role` | `is_rd_firebase_staff()` | `admin` \| `staff` | Booking JSON builder |
| `public.rd_backup_status()` | `public` | `authenticated, service_role` | `is_rd_firebase_staff()` | `admin` \| `staff` | Backup sync summary |
| `public.rd_get_booking_food_catalog()` | `public` | `authenticated, service_role` | `rd_pos_require_staff()` | `admin` \| `staff` | Active menu items for bookings |
| `public.rd_get_configured_booking_food_ids()` | `public` | `authenticated, service_role` | `rd_pos_require_staff()` | `admin` \| `staff` | Booking food IDs |
| `public.rd_get_session_food_menu()` | `public` | `authenticated, service_role` | `rd_session_billing_require_staff()` | `admin` \| `staff` | Session food menu projection |
| `public.rd_save_session_food_orders(jsonb,text)` | `public` | `authenticated, service_role` | `rd_session_billing_require_staff()` | `admin` \| `staff` | Atomic food order save |
| `public.rd_get_session_consolidated_food(text)` | `public` | `authenticated, service_role` | `rd_session_billing_require_staff()` | `admin` \| `staff` | Session food summary |
| `public.rd_get_session_bill(text)` | `public` | `authenticated, service_role` | `rd_session_billing_require_staff()` | `admin` \| `staff` | Read single session bill |
| `public.rd_list_session_bills(text[])` | `public` | `authenticated, service_role` | `rd_session_billing_require_staff()` | `admin` \| `staff` | Batch session bills |
| `public.rd_list_pending_food_bills(text[])` | `public` | `authenticated, service_role` | `rd_session_billing_require_staff()` | `admin` \| `staff` | Pending food bills |
| `public.rd_list_unbilled_food_session_ids(text[])` | `public` | `authenticated, service_role` | `rd_session_billing_require_staff()` | `admin` \| `staff` | Unbilled session check |
| `public.rd_close_session_pending_food_pricing(jsonb,text)` | `public` | `authenticated, service_role` | `rd_session_billing_require_staff()` | `admin` \| `staff` | Resolve pending food totals |
| `public.rd_finalize_session_bill(jsonb,text)` | `public` | `authenticated, service_role` | `rd_session_billing_require_staff()` | `admin` \| `staff` | Finalize atomic session bill |
| `public.rd_record_session_bill_print_result(jsonb)` | `public` | `authenticated, service_role` | `rd_session_billing_require_staff()` | `admin` \| `staff` | Print job status update |
| `public.rd_sessions_track_segment_pause()` | `public` | Trigger (`default`) | Trigger context | Trigger only | Safe trigger function; verify `REVOKE EXECUTE FROM PUBLIC, anon` in live DB |

### 4C. POS Billing, Gaming Pricing & Financials RPCs

| Function | `search_path` | Grants | Caller Auth Helper | Required Role | Security / Remediation Note |
| --- | --- | --- | --- | --- | --- |
| `public.rd_pos_get_pricing_rules()` | `public` | `authenticated, service_role` | `rd_pos_require_staff()` | `admin` \| `staff` | Read-only pricing matrix |
| `public.rd_pos_update_pricing_rule(...)` | `public` (`''` in `20261226030000`) | Revoked only `from public` in `20261220180000` | `rd_pos_require_firebase_staff()` (`require_rd_admin()` in `20261226030000`) | **Gap flagged:** DB allows staff; UI restricts to `admin` | Staged `20261226030000` restricts to `rd_internal.require_rd_admin()` & revokes `anon` |
| `public.rd_pos_upsert_pricing_tier(...)` | `public` (`''` in `20261226030000`) | Revoked only `from public` in `20261220180000` | `rd_pos_require_firebase_staff()` (`require_rd_admin()` in `20261226030000`) | **Gap flagged:** DB allows staff; UI restricts to `admin` | Staged `20261226030000` restricts to `rd_internal.require_rd_admin()` & revokes `anon` |
| `public.rd_pos_delete_pricing_tier(...)` | `public` (`''` in `20261226030000`) | Revoked only `from public` in `20261220180000` | `rd_pos_require_firebase_staff()` (`require_rd_admin()` in `20261226030000`) | **Gap flagged:** DB allows staff; UI restricts to `admin` | Staged `20261226030000` restricts to `rd_internal.require_rd_admin()` & revokes `anon` |
| `public.rd_pos_create_bill(jsonb,text)` | `public` (`''` in `20261226030000`) | `authenticated, service_role` | `rd_pos_require_staff()` | `admin` \| `staff` | Atomic `FULL_CASH`/`FULL_UPI`/`PARTIAL_CASH_UPI` bill creation |
| `public.rd_pos_list_bills(jsonb)` | `public` (`''` in `20261226030000`) | `authenticated, service_role` | `rd_pos_require_staff()` | `admin` \| `staff` | Counter bill listing |
| `public.rd_pos_get_bill(text)` | `public` | `authenticated, service_role` | `rd_pos_require_staff()` | `admin` \| `staff` | Single bill detail + payment audit |
| `public.rd_pos_correct_bill(jsonb,text)` | `public` (`20261225094642` patched live) | `authenticated, service_role` | `rd_internal.require_rd_admin()` (live `20261225094642`) | `admin` | Staff blocked with `42501` |
| `public.rd_pos_delete_bill(jsonb,text)` | `public` (`20261225094642` patched live) | `authenticated, service_role` | `rd_internal.require_rd_admin()` (live `20261225094642`) | `admin` | Staff blocked with `42501` |
| `public.rd_pos_get_financials(jsonb)` | `public` (`20261225094642` patched live) | `authenticated, service_role` | `rd_internal.require_rd_admin()` (live `20261225094642`) | `admin` | Staff blocked with `42501` |

### 4D. Digital Wallet RPCs (`20261223*` – `2026122505*`)

| Function | `search_path` | Grants | Caller Auth Helper | Required Role | Security / Remediation Note |
| --- | --- | --- | --- | --- | --- |
| `public.rd_get_wallet_home_overview(int,int,int)` | `public` (`''` in `20261226030000`) | `authenticated, service_role` | `public.rd_pos_require_staff()` | `admin` \| `staff` | Schema-qualified; staged `search_path = ''` |
| `public.rd_search_wallet_members(text,int,int)` | `public` (`''` in `20261226030000`) | `authenticated, service_role` | `public.rd_pos_require_staff()` | `admin` \| `staff` | Parameterized search across member ID, name, phone, gamer tag |
| `public.rd_register_wallet_member(jsonb,text)` | `public` (`''` in `20261226030000`) | `authenticated, service_role` | `public.rd_pos_require_staff()` | `admin` \| `staff` | Server-allocated `RD-XXXXXX`, ₹0 opening balance, strict duration check |
| `public.rd_wallet_record_topup(uuid,bigint,text,text,text,text)` | `public` (`''` in `20261226030000`) | `authenticated, service_role` | `public.rd_pos_require_staff()` | `admin` \| `staff` | Atomic `FOR UPDATE` credit + optional NULL UPI reference |
| `public.rd_lookup_wallet_phone_matches(text)` | `public` (`''` in `20261226030000`) | `authenticated, service_role` | `public.rd_wallet_require_staff()` | `admin` \| `staff` | Phone match lookup |
| `public.rd_topup_wallet_member(...)` | `public` (`''` in `20261226030000`) | `authenticated, service_role` | `public.rd_wallet_require_staff()` | `admin` \| `staff` | Legacy single-tender top-up path |
| `public.rd_topup_wallet_member_split(...)` | `public` (`''` in `20261226030000`) | `authenticated, service_role` | `public.rd_wallet_require_staff()` | `admin` \| `staff` | Split top-up path |
| `public.rd_deduct_wallet_member(...)` | `public` (`''` in `20261226030000`) | `authenticated, service_role` | `public.rd_wallet_require_staff()` | `admin` \| `staff` | Atomic debit with non-negative guard |
| `public.rd_reactivate_wallet_member(text,int,text,text)` | `public` | `authenticated, service_role` | `public.rd_wallet_require_staff()` | `admin` \| `staff` | Renews expired wallet pass |
| `public.rd_update_wallet_member_profile(text,jsonb)` | `public` (`''` in `20261226030000`) | `authenticated, service_role` | `public.rd_wallet_require_staff()` | `admin` \| `staff` | Profile updates |
| `public.rd_update_wallet_member_status(text,text,text)` | `public` (`''` in `20261226030000`) | `authenticated, service_role` | `public.rd_wallet_require_staff()` | `admin` \| `staff` | Block/unblock/archive pass |
| `public.rd_update_wallet_member_avatar(text,text)` | `public` | `authenticated, service_role` | `public.rd_wallet_require_staff()` | `admin` \| `staff` | Avatar path validation |
| `public.rd_update_wallet_settings(jsonb)` | `public` | `authenticated, service_role` | `public.rd_wallet_require_staff()` | `admin` \| `staff` | Expiry alert window config |
| `public.rd_get_wallet_member_profile(text)` | `public` (`''` in `20261226030000`) | `authenticated, service_role` | `public.rd_wallet_require_staff()` | `admin` \| `staff` | Single member profile + transactions |
| `public.rd_get_wallet_expiry_queue(int,int)` | `public` (`''` in `20261226030000`) | `authenticated, service_role` | `public.rd_wallet_require_staff()` | `admin` \| `staff` | Expiring/expired queue |
| `public.rd_list_wallet_members(text,text,int,int)` | `public` (`''` in `20261226030000`) | `authenticated, service_role` | `public.rd_wallet_require_staff()` | `admin` \| `staff` | Member directory |
| `public.rd_link_record_wallet_member(text,text,text)` | `public` | `authenticated, service_role` | `public.rd_wallet_require_staff()` | `admin` \| `staff` | Links wallet member to historical record |

### 4E. Prepared Unapplied RPCs (`20261226010000` & `20261226020000` — NOT APPLIED REMOTELY)

| Function | `search_path` | Grants | Caller Auth Helper | Required Role | Verification / Safety Note |
| --- | --- | --- | --- | --- | --- |
| `public.rd_check_or_claim_staff_session(...)` | `''` | `authenticated, service_role` | `rd_internal.current_verified_firebase_uid()` + `is_rd_firebase_staff()` | `admin` \| `staff` | `FOR UPDATE` row lock; never silently takes over active unexpired session |
| `public.rd_takeover_staff_session(...)` | `''` | `authenticated, service_role` | `rd_internal.current_verified_firebase_uid()` + `is_rd_firebase_staff()` | `admin` \| `staff` | Idempotent takeover; bumps `session_version` & writes audit |
| `public.rd_verify_staff_session(...)` | `''` | `authenticated, service_role` | `rd_internal.current_verified_firebase_uid()` + `is_rd_firebase_staff()` | `admin` \| `staff` | Returns `REVOKED` when session superseded/expired |
| `public.rd_release_staff_session(text)` | `''` | `authenticated, service_role` | `rd_internal.current_verified_firebase_uid()` + `is_rd_firebase_staff()` | `admin` \| `staff` | Releases active session only for matching owner |
| `public.rd_backend_*` (4 backend RPCs) | `''` | `service_role` only (`public, anon, authenticated` revoked) | JWT `role === 'service_role'` + active UID allowlist check | Backend Express | Updated off deprecated `auth.role()` onto `auth.jwt() ->> 'role'` + `request.jwt.claim.role` |
| `public.rd_pos_create_bill_with_wallet(...)` | `''` | `authenticated, service_role` | `rd_pos_require_staff()` + advisory lock | `admin` \| `staff` | Rejects expired memberships (`expires_at <= now()`), `FOR UPDATE` wallet lock, atomic split debit |
| `public.rd_pos_resolve_payment_split(...)` | `''` | `authenticated, service_role` | `rd_pos_require_staff()` + advisory lock | `admin` \| `staff` | Rejects expired memberships, collects balance cleanly into ledger |
| `public.rd_pos_get_financial_reconciliation(date,date)` | `''` | `authenticated, service_role` | `public.is_rd_firebase_admin()` | `admin` | Separates Sales, Cash/UPI collections, Wallet debits, Receivables |

---

## 5. `pg_net` Extension Decision & Default-Deny RLS Tables

### `pg_net` Assessment
- `pg_net` (v0.20.4) has `extrelocatable = false` in Supabase PostgreSQL 17 and is already installed in schema `net` (with **0** extension objects in `public`).
- Local migration `20260921200000_rd_repair_autostart_engine.sql` invokes `net.http_post(...)` inside `rd_trigger_scheduled_edge_jobs` (paired with `pg_cron` + Vault). Do **not** drop or attempt `ALTER EXTENSION pg_net SET SCHEMA ...` blindly; leave in schema `net` and confirm in live production via `SELECT extname, extnamespace::regnamespace FROM pg_extension WHERE extname = 'pg_net';`.

### Intentional Default-Deny RLS Tables (`RLS enabled = true`, `0 permissive policies`)
All **15** tables below intentionally deny direct `anon`/`authenticated` PostgREST table reads & writes while serving operational flows exclusively through audited `SECURITY DEFINER` RPCs or `service_role`:

| Schema & Table | Origin Migration | Access Path | Assessment |
| --- | --- | --- | --- |
| `public.operational_events` | `20260914173000` | RPC write / admin inspection | Safe default-deny |
| `public.backup_sync_state` | `20260914180000` | `service_role` & `rd_backup_status()` | Safe default-deny |
| `public.session_transfers` | `20260920100000` | `rd_apply_mutation` / `rd_transfer_session_group` | Safe default-deny |
| `public.pos_mutation_receipts` | `20261211161500` | Internal POS idempotency receipts | Safe default-deny |
| `public.rd_food_menu_admins` | `20261212131625` | Superseded by `rd_internal.firebase_staff_allowlist` | Safe default-deny |
| `public.session_food_orders` | `20261212150000` | `rd_*_session_food*` RPCs | Safe default-deny |
| `public.session_food_order_events` | `20261212150000` | Append-only audit via RPC | Safe default-deny |
| `public.session_bills` | `20261212150000` | `rd_finalize_session_bill` / `rd_get_session_bill` | Safe default-deny |
| `public.session_bill_items` | `20261212150000` | `rd_finalize_session_bill` / `rd_get_session_bill` | Safe default-deny |
| `public.session_bill_print_jobs` | `20261212150000` | `rd_record_session_bill_print_result` | Safe default-deny |
| `public.rd_food_menu_audit` | `20261212193000` | `rd_food_menu_*` RPCs | Safe default-deny |
| `public.session_pricing_segments` | `20261222100000` | Split/transfer RPC internals | Safe default-deny |
| `rd_internal.firebase_staff_allowlist` | `20261225060001` | Role helpers & `service_role` only | Critical default-deny (never expose directly) |
| `rd_internal.staff_device_sessions` | `20261226010000` | Forced RLS; `rd_backend_*` / session RPCs | Safe default-deny |
| `rd_internal.staff_device_session_audit` | `20261226010000` | Forced RLS; append-only audit | Safe default-deny |

---

## 6. Direct Browser-to-Supabase Single-Device Architecture Note

- Express routes & Socket.IO verify `DeviceSessionRegistry` (backed by `SupabaseDeviceSessionStore` + `20261226010000`) on every request and return `409 SESSION_SUPERSEDED` on stale devices.
- Because the browser frontend also calls Supabase PostgREST directly using a Firebase ID token (up to 1h lifetime), client heartbeat polling checks every 45s + on `focus`/`visibilitychange`, while **strict pre-expiry database-level rejection** on direct Supabase calls requires EITHER:
  1. Firebase Admin SDK minting custom claim `session_ver` (preserving `role: 'authenticated'`) + `revokeRefreshTokens(uid)` + wiring `rd_internal.current_device_session_version_valid()` into `public.is_rd_firebase_staff()`, **OR**
  2. Routing authenticated mutations through the Express backend.

---

## 7. Production Verification Query (Run in Live Supabase SQL Editor)

```sql
select
  n.nspname as schema_name,
  p.proname as function_name,
  pg_get_function_identity_arguments(p.oid) as args,
  p.proconfig as config,
  has_function_privilege('public', p.oid, 'EXECUTE') as public_exec,
  has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
  has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
  (pg_get_functiondef(p.oid) ilike '%is_rd_firebase_admin%' or pg_get_functiondef(p.oid) ilike '%require_rd_admin%') as checks_admin,
  (
    pg_get_functiondef(p.oid) ilike '%rd_pos_require_staff%'
    or pg_get_functiondef(p.oid) ilike '%is_rd_firebase_staff%'
    or pg_get_functiondef(p.oid) ilike '%rd_wallet_require_staff%'
  ) as checks_staff
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where p.prosecdef = true
  and n.nspname in ('public', 'rd_internal')
order by
  (p.proconfig is null) desc,
  anon_exec desc,
  p.proname;
```
