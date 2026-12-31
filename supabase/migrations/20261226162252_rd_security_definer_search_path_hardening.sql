-- ==============================================================================
-- MIGRATION (PREPARED — NOT APPLIED TO PRODUCTION):
--   20261226030000_rd_security_definer_search_path_hardening.sql
--
-- Purpose:
--   Optional additive security-advisor hardening pass (DO NOT APPLY WITHOUT REVIEW):
--     1. Pins `SET search_path = ''` on proven fully schema-qualified Wallet &
--        POS `SECURITY DEFINER` RPCs using exact live PostgreSQL signatures.
--     2. Closes the privilege gap on gaming-pricing management RPCs
--        (`rd_pos_update_pricing_rule` across all signatures,
--        `rd_pos_upsert_pricing_tier`, `rd_pos_delete_pricing_tier`) so DB
--        enforcement matches UI admin gating (`rd_internal.require_rd_admin()`),
--        and explicitly revokes `EXECUTE` from `public, anon`.
--     3. Hardens `public.rd_pos_require_admin()` to delegate to
--        `rd_internal.require_rd_admin()`.
-- ==============================================================================

begin;

-- 1. Pin search_path = '' on schema-qualified Wallet & POS RPCs (safe alter via DO block)
do $$
declare
  v_sig text;
  v_targets text[] := array[
    'public.rd_wallet_member_to_json(public.wallet_members, public.member_wallets, integer)',
    'public.rd_get_wallet_home_overview(integer, integer, integer)',
    'public.rd_get_wallet_home_overview(integer, integer)',
    'public.rd_search_wallet_members(text, integer, integer)',
    'public.rd_search_wallet_members(text, text, integer, integer)',
    'public.rd_register_wallet_member(jsonb, text)',
    'public.rd_register_wallet_member(jsonb)',
    'public.rd_wallet_record_topup(uuid, bigint, text, text, text, text)',
    'public.rd_lookup_wallet_phone_matches(text)',
    'public.rd_topup_wallet_member(text, integer, text, text, text)',
    'public.rd_topup_wallet_member_split(text, integer, text, integer, integer, text, text)',
    'public.rd_update_wallet_member_profile(text, jsonb)',
    'public.rd_update_wallet_member_status(text, text, text)',
    'public.rd_deduct_wallet_member(text, integer, text, integer, text, text)',
    'public.rd_get_wallet_member_profile(text)',
    'public.rd_get_wallet_expiry_queue(integer, integer)',
    'public.rd_list_wallet_members(text, text, integer, integer)',
    'public.rd_pos_create_bill(jsonb, text, timestamptz)',
    'public.rd_pos_correct_bill(jsonb, text, timestamptz)',
    'public.rd_pos_delete_bill(jsonb, text, timestamptz)',
    'public.rd_pos_list_bills(jsonb)',
    'public.rd_pos_get_bill(text)',
    'public.rd_pos_get_financials(jsonb)',
    'public.rd_pos_next_rd_bill_id()',
    'public.rd_pos_bill_json(uuid)',
    'public.rd_pos_payload_hash(jsonb)',
    'public.rd_pos_get_pricing_rules()',
    'public.rd_pos_normalize_duration_options(text, jsonb)',
    'public.rd_pos_require_staff()'
  ];
begin
  foreach v_sig in array v_targets
  loop
    if to_regprocedure(v_sig) is not null then
      execute format('alter function %s set search_path = %L', v_sig, '');
    end if;
  end loop;
end $$;

-- 2. Align legacy `public.rd_pos_require_admin()` with `rd_internal.require_rd_admin()`
create or replace function public.rd_pos_require_admin()
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  return rd_internal.require_rd_admin();
end;
$$;

revoke all on function public.rd_pos_require_admin() from public, anon, authenticated;
grant execute on function public.rd_pos_require_admin() to service_role;

-- 3. Restrict gaming setup pricing mutations to Admin-only at the DB layer and revoke anon execute
do $$
declare
  v_oid oid;
  v_def text;
  v_sigs text[] := array[
    'public.rd_pos_update_pricing_rule(text, integer, integer, integer)',
    'public.rd_pos_update_pricing_rule(text, integer, integer, integer, integer)',
    'public.rd_pos_update_pricing_rule(text, integer, integer, integer, integer, text, boolean)',
    'public.rd_pos_update_pricing_rule(text, integer, integer, integer, integer, text, boolean, jsonb)',
    'public.rd_pos_upsert_pricing_tier(text, text, integer, integer, jsonb, boolean)',
    'public.rd_pos_delete_pricing_tier(text, text, integer)'
  ];
  v_sig text;
begin
  foreach v_sig in array v_sigs
  loop
    v_oid := to_regprocedure(v_sig);
    if v_oid is not null then
      v_def := pg_get_functiondef(v_oid);
      if position('rd_internal.require_rd_admin()' in v_def) = 0 then
        v_def := replace(v_def, 'public.rd_pos_require_firebase_staff()', 'rd_internal.require_rd_admin()');
        v_def := replace(v_def, 'rd_pos_require_firebase_staff()', 'rd_internal.require_rd_admin()');
        v_def := replace(v_def, 'public.rd_pos_require_staff()', 'rd_internal.require_rd_admin()');
        v_def := replace(v_def, 'rd_pos_require_staff()', 'rd_internal.require_rd_admin()');
        execute v_def;
      end if;
      execute format('alter function %s set search_path = %L', v_sig, '');
      execute format('revoke all on function %s from public, anon', v_sig);
      execute format('grant execute on function %s to authenticated, service_role', v_sig);
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';

commit;
