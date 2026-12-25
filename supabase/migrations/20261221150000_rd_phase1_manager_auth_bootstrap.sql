-- ==============================================================================
-- Migration: 20261221150000_rd_phase1_manager_auth_bootstrap.sql
-- RD TIME DASHBOARD — PHASE 1: Self-Contained Manager Authorization Bootstrap
--
-- Why this additive migration exists:
--   Live production inspection confirmed that `public.rd_food_menu_admins` and
--   `public.rd_get_food_menu_role()` do not currently exist in production
--   (removed by `20261212143158_firebase_account_only_food_menu_access.sql`).
--   Because `20261221140000_rd_phase1_edit_start_time_release.sql` relies on
--   `public.rd_get_food_menu_role() in ('OWNER', 'ADMIN')` for conflict-override
--   authorization ("Save Anyway"), this corrective migration creates the missing
--   role infrastructure cleanly without exposing staff authorization records in
--   the public PostgREST schema.
--
-- Security guarantees:
--   1. Stores manager role assignments in private schema `rd_internal`
--      (`rd_internal.manager_authorizations` + `rd_internal.manager_authorization_audit`),
--      invisible to PostgREST (`public` schema remains unpolluted).
--   2. Enables & forces RLS with deny-all policies and revokes all table/schema
--      privileges from `public`, `anon`, and `authenticated`.
--   3. Defines `public.rd_get_food_menu_role()` and `public.rd_can_override_session_conflict()`
--      as `SECURITY DEFINER` with strict `search_path = rd_internal, public`:
--      - Rejects anonymous Firebase tokens (`sign_in_provider = 'anonymous'`),
--        foreign JWTs, and empty `sub` claims.
--      - Denies conflict override (`'STAFF'` / `false`) by default unless the
--        caller's Firebase UID is actively provisioned as `OWNER` or `ADMIN`.
--   4. Never auto-promotes ordinary staff (no first-user self-bootstrap).
--   5. Provides `public.rd_provision_manager_role(...)` restricted strictly to
--      `service_role` / privileged DB operators (`postgres` / `supabase_admin`
--      with no JWT claim context) and revoked from `public`, `anon`, and
--      `authenticated`.
--
-- IMPORTANT: Creating this migration does NOT automatically provision any live
-- Firebase UID as a manager. After applying migrations, an operator must run:
--   SELECT public.rd_provision_manager_role('<MANAGER_FIREBASE_UID>', 'OWNER', true, 'Initial owner');
-- from the Supabase SQL Editor (or via service_role) for each authorized manager.
-- ==============================================================================

begin;

-- 1. Private internal schema (not exposed by PostgREST)
create schema if not exists rd_internal;
revoke all on schema rd_internal from public, anon, authenticated;
grant usage on schema rd_internal to service_role;

-- 2. Manager authorizations table
create table if not exists rd_internal.manager_authorizations (
  firebase_uid text primary key check (length(btrim(firebase_uid)) between 1 and 160),
  role text not null check (role in ('OWNER', 'ADMIN')),
  is_active boolean not null default true,
  granted_by text,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists rd_internal_manager_authorizations_set_updated_at on rd_internal.manager_authorizations;
create trigger rd_internal_manager_authorizations_set_updated_at
before update on rd_internal.manager_authorizations
for each row execute function public.set_updated_at();

alter table rd_internal.manager_authorizations enable row level security;
alter table rd_internal.manager_authorizations force row level security;
revoke all on table rd_internal.manager_authorizations from public, anon, authenticated;
grant all on table rd_internal.manager_authorizations to service_role;

drop policy if exists rd_internal_manager_auth_deny_all on rd_internal.manager_authorizations;
create policy rd_internal_manager_auth_deny_all
  on rd_internal.manager_authorizations
  for all
  to public
  using (false)
  with check (false);

-- 3. Immutable audit log for manager role provisioning / revocation
create table if not exists rd_internal.manager_authorization_audit (
  id uuid primary key default gen_random_uuid(),
  actor_uid text not null,
  action text not null check (action in ('PROVISIONED', 'UPDATED', 'DEACTIVATED')),
  target_firebase_uid text not null,
  before_state jsonb,
  after_state jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_rd_internal_manager_audit_created
  on rd_internal.manager_authorization_audit (created_at desc);

alter table rd_internal.manager_authorization_audit enable row level security;
alter table rd_internal.manager_authorization_audit force row level security;
revoke all on table rd_internal.manager_authorization_audit from public, anon, authenticated;
grant all on table rd_internal.manager_authorization_audit to service_role;

drop policy if exists rd_internal_manager_audit_deny_all on rd_internal.manager_authorization_audit;
create policy rd_internal_manager_audit_deny_all
  on rd_internal.manager_authorization_audit
  for all
  to public
  using (false)
  with check (false);

-- Backfill from legacy public.rd_food_menu_admins ONLY if that table exists in
-- the target environment (staging/older branches); no-op on drifted production.
do $$
begin
  if to_regclass('public.rd_food_menu_admins') is not null then
    execute $copy$
      insert into rd_internal.manager_authorizations (
        firebase_uid, role, is_active, granted_by, notes, created_at, updated_at
      )
      select
        a.firebase_uid,
        a.role,
        a.is_active,
        'migration_backfill',
        'Imported from legacy public.rd_food_menu_admins',
        a.created_at,
        a.updated_at
      from public.rd_food_menu_admins a
      where a.role in ('OWNER', 'ADMIN')
      on conflict (firebase_uid) do nothing
    $copy$;
  end if;
end $$;

-- 4. Authorization helper used by 20261221140000 (`rd_edit_session_start_time`)
create or replace function public.rd_get_food_menu_role()
returns text
language plpgsql
stable
security definer
set search_path = rd_internal, public
as $$
declare
  v_uid text;
  v_sign_in_provider text;
  v_role text;
begin
  if auth.role() = 'service_role' then
    return 'OWNER';
  end if;

  if not public.is_rd_firebase_staff() then
    return null;
  end if;

  v_sign_in_provider := coalesce(auth.jwt()->'firebase'->>'sign_in_provider', '');
  if v_sign_in_provider = 'anonymous' then
    return null;
  end if;

  v_uid := nullif(btrim(coalesce(auth.jwt()->>'sub', '')), '');
  if v_uid is null then
    return null;
  end if;

  select a.role
  into v_role
  from rd_internal.manager_authorizations a
  where a.firebase_uid = v_uid
    and a.is_active = true
    and a.role in ('OWNER', 'ADMIN')
  limit 1;

  if found then
    return v_role;
  end if;

  if to_regclass('public.rd_food_menu_admins') is not null then
    execute $legacy$
      select a.role
      from public.rd_food_menu_admins a
      where a.firebase_uid = $1
        and a.is_active = true
        and a.role in ('OWNER', 'ADMIN')
      limit 1
    $legacy$
    into v_role
    using v_uid;

    if v_role in ('OWNER', 'ADMIN') then
      return v_role;
    end if;
  end if;

  -- Deny-by-default for manager-only actions; never auto-promotes staff.
  return 'STAFF';
end;
$$;

revoke all on function public.rd_get_food_menu_role() from public, anon, authenticated, service_role;
grant execute on function public.rd_get_food_menu_role() to service_role;

-- 5. Explicit boolean helper for conflict override checks
create or replace function public.rd_can_override_session_conflict()
returns boolean
language plpgsql
stable
security definer
set search_path = rd_internal, public
as $$
begin
  if auth.role() = 'service_role' then
    return true;
  end if;
  return coalesce(public.rd_get_food_menu_role() in ('OWNER', 'ADMIN'), false);
end;
$$;

revoke all on function public.rd_can_override_session_conflict() from public, anon, authenticated, service_role;
grant execute on function public.rd_can_override_session_conflict() to service_role;

-- 6. Safe operator-only manager provisioning procedure (prevents staff self-grant)
create or replace function public.rd_provision_manager_role(
  p_target_firebase_uid text,
  p_role text default 'ADMIN',
  p_is_active boolean default true,
  p_notes text default null
)
returns jsonb
language plpgsql
security definer
set search_path = rd_internal, public
as $$
declare
  v_jwt_claims text := nullif(current_setting('request.jwt.claims', true), '');
  v_is_trusted_operator boolean := (
    auth.role() = 'service_role'
    or (v_jwt_claims is null and current_user in ('postgres', 'supabase_admin'))
  );
  v_actor text := case
    when auth.role() = 'service_role' then 'service_role'
    when v_jwt_claims is null and current_user in ('postgres', 'supabase_admin') then current_user
    else coalesce(nullif(btrim(auth.jwt()->>'sub'), ''), '')
  end;
  v_uid text := nullif(btrim(coalesce(p_target_firebase_uid, '')), '');
  v_role text := upper(btrim(coalesce(p_role, 'ADMIN')));
  v_is_active boolean := coalesce(p_is_active, true);
  v_notes text := nullif(btrim(coalesce(p_notes, '')), '');
  v_existing rd_internal.manager_authorizations%rowtype;
  v_before jsonb := null;
  v_after jsonb;
  v_remaining_owners integer := 0;
  v_action text;
begin
  if not v_is_trusted_operator then
    raise exception 'Only service_role or trusted database administrators can provision manager roles.'
      using errcode = '42501';
  end if;

  if v_uid is null or length(v_uid) > 160 then
    raise exception 'A valid target Firebase UID (1..160 chars) is required.' using errcode = '22023';
  end if;

  if v_role not in ('OWNER', 'ADMIN') then
    raise exception 'Role must be OWNER or ADMIN.' using errcode = '22023';
  end if;

  select *
  into v_existing
  from rd_internal.manager_authorizations
  where firebase_uid = v_uid
  for update;

  if found then
    v_before := row_to_json(v_existing)::jsonb;
    if v_existing.role = 'OWNER' and v_existing.is_active = true and (v_role <> 'OWNER' or not v_is_active) then
      select count(*)::integer
      into v_remaining_owners
      from rd_internal.manager_authorizations a
      where a.is_active = true
        and a.role = 'OWNER'
        and a.firebase_uid <> v_uid;
      if v_remaining_owners = 0 then
        raise exception 'Cannot revoke or demote the last active OWNER account.' using errcode = '22023';
      end if;
    end if;
    v_action := case when v_is_active then 'UPDATED' else 'DEACTIVATED' end;
  else
    v_action := case when v_is_active then 'PROVISIONED' else 'DEACTIVATED' end;
  end if;

  insert into rd_internal.manager_authorizations (
    firebase_uid, role, is_active, granted_by, notes
  )
  values (
    v_uid, v_role, v_is_active, v_actor, v_notes
  )
  on conflict (firebase_uid) do update
  set role = excluded.role,
      is_active = excluded.is_active,
      granted_by = excluded.granted_by,
      notes = coalesce(excluded.notes, rd_internal.manager_authorizations.notes),
      updated_at = now()
  returning * into v_existing;

  v_after := row_to_json(v_existing)::jsonb;

  insert into rd_internal.manager_authorization_audit (
    actor_uid, action, target_firebase_uid, before_state, after_state
  )
  values (
    v_actor, v_action, v_uid, v_before, v_after
  );

  return jsonb_build_object(
    'ok', true,
    'action', v_action,
    'firebaseUid', v_existing.firebase_uid,
    'role', v_existing.role,
    'isActive', v_existing.is_active
  );
end;
$$;

revoke all on function public.rd_provision_manager_role(text, text, boolean, text) from public, anon, authenticated, service_role;
grant execute on function public.rd_provision_manager_role(text, text, boolean, text) to service_role;

notify pgrst, 'reload schema';

commit;
