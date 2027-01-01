-- ==============================================================================
-- MIGRATION: 20270101140000_rd_production_security_remediation.sql
--
-- Purpose (Forward-Only Production Supabase Security Remediation):
--   Addresses the verified security findings on top of the pending stack
--   (20261227120000 -> 20261227150000 -> 20270101120000) without altering
--   production records, historical migrations, UI/UX workflows, or
--   authenticated app behavior:
--
--   1. Reject anonymous Firebase Auth (`sign_in_provider = 'anonymous'`) inside
--      `rd_internal.current_firebase_account_role()` so `/rest/v1/rpc/rd_get_current_firebase_role`
--      and `/rest/v1/rpc/rd_get_food_menu_access` consistently fail closed.
--   2. Close direct PostgREST client bypasses on device-session lifecycle RPCs
--      (`rd_check_or_claim_staff_session`, `rd_verify_staff_session`,
--      `rd_takeover_staff_session`, `rd_release_staff_session`), deprecated
--      menu role RPC (`rd_get_food_menu_role`), and unlocked sub-dispatcher
--      (`rd_reschedule_booking_group`), restricting them to `service_role`
--      (app runtime uses `/api/auth/session/*` -> `rd_backend_*` and
--      `rd_apply_mutation('reschedule_booking_group', ...)`).
--   3. Pin `SET search_path TO ''` on all remaining mutable `public`
--      `SECURITY DEFINER` and `INVOKER` functions whose bodies already qualify
--      `public.`/`rd_internal.`/`pg_catalog.`/`auth.` objects, and remove
--      `public` from `rd_trigger_scheduled_edge_jobs` (`pg_catalog, vault, net`).
--   4. Add explicit deny-all RLS policies (`USING (false) WITH CHECK (false)`)
--      across all 17 Category A service-role-only internal/wallet/audit/receipt
--      tables (`rls_enabled_no_policy`) while keeping zero `anon` or
--      `authenticated` table privileges.
--   5. Harden `ALTER DEFAULT PRIVILEGES FOR ROLE postgres` in schemas `public`
--      and `rd_internal` so newly added functions deny `PUBLIC`, `anon`, and
--      `authenticated` execution unless explicitly granted.
-- ==============================================================================

begin;

-- ------------------------------------------------------------------------------
-- 1. Reject Firebase Anonymous Provider in Role Lookup Helper
-- ------------------------------------------------------------------------------

create or replace function rd_internal.current_firebase_account_role()
returns text
language sql
stable
security definer
set search_path to ''
as $function$
  select account.account_role
  from rd_internal.firebase_staff_allowlist as account
  where account.firebase_uid = auth.jwt()->>'sub'
    and account.active is true
    and auth.jwt()->>'role' = 'authenticated'
    and auth.jwt()->>'iss' = 'https://securetoken.google.com/rd-time-management-web'
    and auth.jwt()->>'aud' = 'rd-time-management-web'
    and coalesce(auth.jwt()->'firebase'->>'sign_in_provider', '') <> 'anonymous'
  limit 1;
$function$;

revoke all on function rd_internal.current_firebase_account_role() from public, anon;
grant execute on function rd_internal.current_firebase_account_role() to authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 2. Revoke Direct `authenticated` Access to Bypass / Obsolete / Unlocked RPCs
-- ------------------------------------------------------------------------------
-- All active browser/edge device-session management goes through Cloudflare
-- Pages Functions (`/api/auth/session/*`) -> `rd_backend_*` (service_role +
-- Firebase Admin refresh-token revocation + watermark enforcement).
revoke all on function public.rd_check_or_claim_staff_session(text, text, text, integer) from public, anon, authenticated;
grant execute on function public.rd_check_or_claim_staff_session(text, text, text, integer) to service_role;

revoke all on function public.rd_verify_staff_session(text, bigint, integer) from public, anon, authenticated;
grant execute on function public.rd_verify_staff_session(text, bigint, integer) to service_role;

revoke all on function public.rd_takeover_staff_session(text, text, text, text, integer) from public, anon, authenticated;
grant execute on function public.rd_takeover_staff_session(text, text, text, text, integer) to service_role;

revoke all on function public.rd_release_staff_session(text) from public, anon, authenticated;
grant execute on function public.rd_release_staff_session(text) to service_role;

-- Deprecated menu role RPC (superseded by `public.rd_get_food_menu_access()`).
revoke all on function public.rd_get_food_menu_role() from public, anon, authenticated;
grant execute on function public.rd_get_food_menu_role() to service_role;

-- Internal dispatcher target: runtime executes via `public.rd_apply_mutation`,
-- which acquires canonical sorted `public.stations` row locks first.
revoke all on function public.rd_reschedule_booking_group(jsonb, text, timestamptz) from public, anon, authenticated;
grant execute on function public.rd_reschedule_booking_group(jsonb, text, timestamptz) to service_role;

-- Preserve intentional public /display endpoint (no PII, anonymized literals only)
revoke all on function public.get_public_display() from public;
grant execute on function public.get_public_display() to anon, authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 3. Pin `search_path TO ''` on All Remaining Mutable Public Functions
-- ------------------------------------------------------------------------------
-- Every one of these functions has been verified to qualify custom tables and
-- functions explicitly with `public.` / `rd_internal.` / `auth.` and built-ins
-- from `pg_catalog.`.

-- 3A. Remaining `authenticated`-callable SECURITY DEFINER RPCs (18 + 1 above)
alter function public.rd_auto_end_midnight_sessions()
  set search_path to '';
alter function public.rd_close_session_pending_food_pricing(jsonb, text, timestamptz)
  set search_path to '';
alter function public.rd_finalize_session_bill(jsonb, text, timestamptz)
  set search_path to '';
alter function public.rd_get_booking_food_catalog()
  set search_path to '';
alter function public.rd_get_configured_booking_food_ids()
  set search_path to '';
alter function public.rd_get_history_data(jsonb)
  set search_path to '';
alter function public.rd_get_history_detail(text)
  set search_path to '';
alter function public.rd_get_session_bill(text)
  set search_path to '';
alter function public.rd_get_session_consolidated_food(text)
  set search_path to '';
alter function public.rd_get_session_food_menu()
  set search_path to '';
alter function public.rd_list_pending_food_bills(text[])
  set search_path to '';
alter function public.rd_list_session_bills(text[])
  set search_path to '';
alter function public.rd_list_unbilled_food_session_ids(text[])
  set search_path to '';
alter function public.rd_mark_due_bookings_ready()
  set search_path to '';
alter function public.rd_record_session_bill_print_result(jsonb)
  set search_path to '';
alter function public.rd_reschedule_booking_group(jsonb, text, timestamptz)
  set search_path to '';
alter function public.rd_save_session_billing_draft(jsonb, text, timestamptz)
  set search_path to '';
alter function public.rd_save_session_food_orders(jsonb, text, timestamptz)
  set search_path to '';
alter function public.rd_staff_dashboard_snapshot()
  set search_path to '';

-- 3B. Internal SECURITY DEFINER helpers (service_role / postgres / triggers)
alter function public.rd_apply_mutation_core(text, jsonb, text, timestamptz)
  set search_path to '';
alter function public.rd_auto_start_due_bookings()
  set search_path to '';
alter function public.rd_auto_start_due_bookings_core()
  set search_path to '';
alter function public.rd_change_session_player_count(jsonb, text, timestamptz)
  set search_path to '';
alter function public.rd_claim_backup_events(integer)
  set search_path to '';
alter function public.rd_complete_backup_event(text, boolean, text)
  set search_path to '';
alter function public.rd_conflict_json(text, text, jsonb, jsonb, integer, text)
  set search_path to '';
alter function public.rd_current_firebase_uid()
  set search_path to '';
alter function public.rd_enforce_booking_food_pricing_guard(text, jsonb, text)
  set search_path to '';
alter function public.rd_generate_daily_token(date)
  set search_path to '';
alter function public.rd_get_or_create_group_token(text, date)
  set search_path to '';
alter function public.rd_provision_manager_role(text, text, boolean, text)
  set search_path to '';
alter function public.rd_queue_backup_event()
  set search_path to '';
alter function public.rd_record_mutation_result(text, text, text, text, jsonb, jsonb, text, timestamptz)
  set search_path to '';
alter function public.rd_session_billing_draft_json(text)
  set search_path to '';
alter function public.rd_session_consolidate_food_internal(text, boolean)
  set search_path to '';
alter function public.rd_session_next_bill_number()
  set search_path to '';
alter function public.rd_session_pending_food_bill_json(uuid)
  set search_path to '';
alter function public.rd_session_sync_draft_internal(text, text, text, boolean, integer, boolean, jsonb, boolean, jsonb)
  set search_path to '';
alter function public.rd_set_backup_sync_state(boolean, boolean, text, boolean)
  set search_path to '';
alter function public.rd_start_booking_locked_window(jsonb, text, timestamptz)
  set search_path to '';
alter function public.rd_transfer_session(jsonb, text, timestamptz)
  set search_path to '';
alter function public.rd_transfer_session_group(jsonb, text, timestamptz)
  set search_path to '';
alter function public.rd_wallet_member_json(uuid)
  set search_path to '';
alter function public.rd_wallet_next_member_id()
  set search_path to '';
alter function public.rd_wallet_pick_next_card_theme()
  set search_path to '';

-- Remove mutable `public` from cron edge-job dispatcher while preserving `vault` and `net`
alter function public.rd_trigger_scheduled_edge_jobs()
  set search_path to 'pg_catalog', 'vault', 'net';

-- 3C. Remaining INVOKER / trigger helpers with non-empty search_path
alter function public.rd_food_compat_category(text, text)
  set search_path to '';
alter function public.rd_food_slugify(text)
  set search_path to '';
alter function public.rd_guard_session_bill_item_mutation()
  set search_path to '';
alter function public.rd_guard_unbilled_food_session_close()
  set search_path to '';
alter function public.rd_parse_booking_paid_amount(jsonb)
  set search_path to '';
alter function public.rd_session_format_duration_display(integer)
  set search_path to '';
alter function public.rd_validate_booking_food_items(jsonb)
  set search_path to '';
alter function public.rd_wallet_guard_member_id()
  set search_path to '';
alter function public.rd_wallet_reject_ledger_mutation()
  set search_path to '';

-- ------------------------------------------------------------------------------
-- 4. Explicit Deny-All RLS Policies on Category A Service-Role-Only Tables (17)
-- ------------------------------------------------------------------------------
-- All 17 tables below already revoke all privileges from PUBLIC/anon/authenticated.
-- Adding explicit deny-all RLS policies eliminates `rls_enabled_no_policy` info
-- alerts while enforcing defense-in-depth at row level.

-- Public schema (12 tables)
revoke all on table public.backup_events from public, anon, authenticated;
alter table public.backup_events enable row level security;
drop policy if exists rd_backup_events_deny_all on public.backup_events;
create policy rd_backup_events_deny_all on public.backup_events
  for all using (false) with check (false);

revoke all on table public.backup_sync_state from public, anon, authenticated;
alter table public.backup_sync_state enable row level security;
drop policy if exists rd_backup_sync_state_deny_all on public.backup_sync_state;
create policy rd_backup_sync_state_deny_all on public.backup_sync_state
  for all using (false) with check (false);

revoke all on table public.member_wallets from public, anon, authenticated;
alter table public.member_wallets enable row level security;
drop policy if exists rd_member_wallets_deny_all on public.member_wallets;
create policy rd_member_wallets_deny_all on public.member_wallets
  for all using (false) with check (false);

revoke all on table public.mutation_receipts from public, anon, authenticated;
alter table public.mutation_receipts enable row level security;
drop policy if exists rd_mutation_receipts_deny_all on public.mutation_receipts;
create policy rd_mutation_receipts_deny_all on public.mutation_receipts
  for all using (false) with check (false);

revoke all on table public.operational_events from public, anon, authenticated;
alter table public.operational_events enable row level security;
drop policy if exists rd_operational_events_deny_all on public.operational_events;
create policy rd_operational_events_deny_all on public.operational_events
  for all using (false) with check (false);

revoke all on table public.pos_mutation_receipts from public, anon, authenticated;
alter table public.pos_mutation_receipts enable row level security;
drop policy if exists rd_pos_mutation_receipts_deny_all on public.pos_mutation_receipts;
create policy rd_pos_mutation_receipts_deny_all on public.pos_mutation_receipts
  for all using (false) with check (false);

revoke all on table public.pos_pricing_rule_audit from public, anon, authenticated;
alter table public.pos_pricing_rule_audit enable row level security;
drop policy if exists rd_pos_pricing_rule_audit_deny_all on public.pos_pricing_rule_audit;
create policy rd_pos_pricing_rule_audit_deny_all on public.pos_pricing_rule_audit
  for all using (false) with check (false);

revoke all on table public.rd_food_menu_audit from public, anon, authenticated;
alter table public.rd_food_menu_audit enable row level security;
drop policy if exists rd_food_menu_audit_deny_all on public.rd_food_menu_audit;
create policy rd_food_menu_audit_deny_all on public.rd_food_menu_audit
  for all using (false) with check (false);

revoke all on table public.wallet_expiry_job_runs from public, anon, authenticated;
alter table public.wallet_expiry_job_runs enable row level security;
drop policy if exists rd_wallet_expiry_job_runs_deny_all on public.wallet_expiry_job_runs;
create policy rd_wallet_expiry_job_runs_deny_all on public.wallet_expiry_job_runs
  for all using (false) with check (false);

revoke all on table public.wallet_member_audit from public, anon, authenticated;
alter table public.wallet_member_audit enable row level security;
drop policy if exists rd_wallet_member_audit_deny_all on public.wallet_member_audit;
create policy rd_wallet_member_audit_deny_all on public.wallet_member_audit
  for all using (false) with check (false);

revoke all on table public.wallet_members from public, anon, authenticated;
alter table public.wallet_members enable row level security;
drop policy if exists rd_wallet_members_deny_all on public.wallet_members;
create policy rd_wallet_members_deny_all on public.wallet_members
  for all using (false) with check (false);

revoke all on table public.wallet_transactions from public, anon, authenticated;
alter table public.wallet_transactions enable row level security;
drop policy if exists rd_wallet_transactions_deny_all on public.wallet_transactions;
create policy rd_wallet_transactions_deny_all on public.wallet_transactions
  for all using (false) with check (false);

-- Private schema `rd_internal` (5 tables)
revoke all on schema rd_internal from public, anon;

revoke all on table rd_internal.firebase_staff_allowlist from public, anon, authenticated;
alter table rd_internal.firebase_staff_allowlist enable row level security;
drop policy if exists rd_internal_firebase_allowlist_deny_all on rd_internal.firebase_staff_allowlist;
create policy rd_internal_firebase_allowlist_deny_all on rd_internal.firebase_staff_allowlist
  for all using (false) with check (false);

revoke all on table rd_internal.staff_device_session_audit from public, anon, authenticated;
alter table rd_internal.staff_device_session_audit enable row level security;
drop policy if exists rd_internal_device_session_audit_deny_all on rd_internal.staff_device_session_audit;
create policy rd_internal_device_session_audit_deny_all on rd_internal.staff_device_session_audit
  for all using (false) with check (false);

revoke all on table rd_internal.staff_device_sessions from public, anon, authenticated;
alter table rd_internal.staff_device_sessions enable row level security;
drop policy if exists rd_internal_device_sessions_deny_all on rd_internal.staff_device_sessions;
create policy rd_internal_device_sessions_deny_all on rd_internal.staff_device_sessions
  for all using (false) with check (false);

revoke all on table rd_internal.staff_device_takeover_receipts from public, anon, authenticated;
alter table rd_internal.staff_device_takeover_receipts enable row level security;
drop policy if exists rd_internal_device_takeover_receipts_deny_all on rd_internal.staff_device_takeover_receipts;
create policy rd_internal_device_takeover_receipts_deny_all on rd_internal.staff_device_takeover_receipts
  for all using (false) with check (false);

revoke all on table rd_internal.staff_device_auth_watermarks from public, anon, authenticated;
alter table rd_internal.staff_device_auth_watermarks enable row level security;
drop policy if exists rd_internal_device_auth_watermarks_deny_all on rd_internal.staff_device_auth_watermarks;
create policy rd_internal_device_auth_watermarks_deny_all on rd_internal.staff_device_auth_watermarks
  for all using (false) with check (false);

-- ------------------------------------------------------------------------------
-- 5. Future Function Privilege Hardening (Deny-by-Default in `public` & `rd_internal`)
-- ------------------------------------------------------------------------------
-- PostgreSQL merges per-schema `pg_default_acl` entries on top of the global
-- (`defaclnamespace = 0`) default ACL (`PUBLIC = EXECUTE` unless overridden at
-- global scope). Revoking `PUBLIC`, `anon`, and `authenticated` both globally
-- for `postgres` and per schema guarantees newly created functions stay
-- execute-denied to `anon`/`authenticated` unless explicitly granted.
alter default privileges for role postgres
  revoke execute on functions from public, anon, authenticated;

alter default privileges for role postgres in schema public
  revoke execute on functions from public, anon, authenticated;

alter default privileges for role postgres in schema rd_internal
  revoke execute on functions from public, anon, authenticated;

notify pgrst, 'reload schema';

commit;
