-- ==============================================================================
-- Migration: 20261225094642_rd_production_database_rbac_hardening_20261225.sql
-- STATUS: ALREADY APPLIED REMOTELY ON rd-time-webapp (dlswlqfmxmcbqtdzsfjf).
-- DO NOT REAPPLY TO PRODUCTION.
--
-- Purpose (reconciled local record of live production hardening):
--   1. Adds `rd_internal.require_rd_admin()` backed by `public.is_rd_firebase_admin()`
--      and `rd_internal.firebase_staff_allowlist`.
--   2. Updates `public.rd_require_food_menu_firebase_account()` to require an
--      active allowlisted Firebase account (`public.is_rd_firebase_staff()`).
--   3. Updates `public.rd_get_food_menu_access()` so `canManageMenu` is `true`
--      ONLY when verified `account_role = 'admin'`, returning `{ uid, role,
--      authProvider, authenticated, canManageMenu, canManageAdmins: false }`.
--   4. Adds BEFORE INSERT OR UPDATE OR DELETE write-guard trigger
--      `rd_food_menu_admin_write_guard` on `public.pos_food_categories` and
--      `public.pos_food_items` enforcing `rd_internal.require_rd_admin()`.
--   5. Upgrades `public.rd_pos_correct_bill(jsonb, text, timestamptz)`,
--      `public.rd_pos_delete_bill(jsonb, text, timestamptz)`, and
--      `public.rd_pos_get_financials(jsonb)` to enforce admin authorization via
--      `rd_internal.require_rd_admin()`.
--   6. Pins `public.get_public_display()` to `SET search_path TO ''` without
--      altering its PII-free public projection.
--   7. Reconciled with follow-up remote migration
--      `20261225102703_rd_food_menu_catalog_empty_search_path_20261225.sql`:
--      the live catalog RPC is `public.rd_food_menu_list_catalog(boolean)`
--      (not `rd_get_food_menu_catalog`), and its `search_path` is pinned empty.
--
-- NOTE: Because this workspace container lacks `psql`, Supabase CLI, and live
-- database credentials, verify exact live function bodies via `pg_get_functiondef()`
-- before replaying this mirror onto a brand-new clean development database.
-- ==============================================================================

begin;

-- 1. Strict admin guard helper in rd_internal
create or replace function rd_internal.require_rd_admin()
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid text;
begin
  if auth.role() = 'service_role' then
    return coalesce(nullif(btrim(auth.jwt() ->> 'sub'), ''), 'service_role');
  end if;

  v_uid := rd_internal.current_verified_firebase_uid();
  if v_uid is null or not public.is_rd_firebase_admin() then
    raise exception 'Admin permission is required for this action.'
      using errcode = '42501';
  end if;

  return v_uid;
end;
$$;

revoke all on function rd_internal.require_rd_admin() from public, anon, authenticated;
grant execute on function rd_internal.require_rd_admin() to service_role;

-- 2. Allowlist-verified food menu caller check
create or replace function public.rd_require_food_menu_firebase_account()
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid text;
begin
  if auth.role() = 'service_role' then
    return coalesce(nullif(btrim(auth.jwt() ->> 'sub'), ''), 'service_role');
  end if;

  v_uid := rd_internal.current_verified_firebase_uid();
  if v_uid is null or not public.is_rd_firebase_staff() then
    raise exception 'An approved signed-in RD Dashboard Firebase account is required.'
      using errcode = '42501';
  end if;

  return v_uid;
end;
$$;

revoke all on function public.rd_require_food_menu_firebase_account() from public, anon, authenticated;
grant execute on function public.rd_require_food_menu_firebase_account() to service_role;

-- 3. Food menu access RPC returning verified role & admin-only canManageMenu
create or replace function public.rd_get_food_menu_access()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid text;
  v_role text;
begin
  v_uid := public.rd_require_food_menu_firebase_account();
  if auth.role() = 'service_role' then
    v_role := 'admin';
  else
    v_role := public.rd_get_current_firebase_role();
  end if;

  return jsonb_build_object(
    'uid', v_uid,
    'role', v_role,
    'authProvider', 'FIREBASE',
    'authenticated', (v_role in ('admin', 'staff')),
    'canManageMenu', (v_role = 'admin'),
    'canManageAdmins', false
  );
end;
$$;

revoke all on function public.rd_get_food_menu_access() from public, anon;
grant execute on function public.rd_get_food_menu_access() to authenticated, service_role;

-- 4. Write-guard trigger function & triggers on food catalogue tables
create or replace function rd_internal.food_menu_admin_write_guard_fn()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform rd_internal.require_rd_admin();
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

revoke all on function rd_internal.food_menu_admin_write_guard_fn() from public, anon, authenticated;
grant execute on function rd_internal.food_menu_admin_write_guard_fn() to service_role;

drop trigger if exists rd_food_menu_admin_write_guard on public.pos_food_categories;
create trigger rd_food_menu_admin_write_guard
  before insert or update or delete on public.pos_food_categories
  for each row execute function rd_internal.food_menu_admin_write_guard_fn();

drop trigger if exists rd_food_menu_admin_write_guard on public.pos_food_items;
create trigger rd_food_menu_admin_write_guard
  before insert or update or delete on public.pos_food_items
  for each row execute function rd_internal.food_menu_admin_write_guard_fn();

-- 5. Restrict sensitive POS bill correction, permanent deletion, and financials RPCs to admins
do $$
declare
  v_oid oid;
  v_def text;
begin
  -- rd_pos_correct_bill(jsonb, text, timestamptz)
  v_oid := to_regprocedure('public.rd_pos_correct_bill(jsonb,text,timestamptz)');
  if v_oid is not null then
    v_def := pg_get_functiondef(v_oid);
    if position('rd_internal.require_rd_admin()' in v_def) = 0 then
      v_def := replace(v_def, 'public.rd_pos_require_staff()', 'rd_internal.require_rd_admin()');
      execute v_def;
    end if;
  end if;

  -- rd_pos_delete_bill(jsonb, text, timestamptz)
  v_oid := to_regprocedure('public.rd_pos_delete_bill(jsonb,text,timestamptz)');
  if v_oid is not null then
    v_def := pg_get_functiondef(v_oid);
    if position('rd_internal.require_rd_admin()' in v_def) = 0 then
      v_def := replace(v_def, 'public.rd_pos_require_admin()', 'rd_internal.require_rd_admin()');
      v_def := replace(v_def, 'public.rd_pos_require_staff()', 'rd_internal.require_rd_admin()');
      execute v_def;
    end if;
  end if;

  -- rd_pos_get_financials(jsonb)
  v_oid := to_regprocedure('public.rd_pos_get_financials(jsonb)');
  if v_oid is not null then
    v_def := pg_get_functiondef(v_oid);
    if position('rd_internal.require_rd_admin()' in v_def) = 0 then
      v_def := replace(v_def, 'public.rd_pos_require_staff()', 'rd_internal.require_rd_admin()');
      execute v_def;
    end if;
  end if;
end $$;

-- 6. Pin public.get_public_display() search_path to '' without modifying its PII-free projection
do $$
begin
  if to_regprocedure('public.get_public_display()') is not null then
    execute $stmt$alter function public.get_public_display() set search_path to ''$stmt$;
  end if;
end $$;

notify pgrst, 'reload schema';
commit;
