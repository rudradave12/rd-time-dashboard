-- ==============================================================================
-- MIGRATION: 20270102130000_rd_staff_access_rbac_and_deployment_cutoffs.sql
--
-- Stage 15 — Forward-Only Security & Access Control Migration:
--   1. Add global deployment session cutoff & idempotent invalidation tracking
--      (rd_internal.deployment_session_cutoffs, deployment_invalidation_receipts),
--      and extend staff_device_session_audit event types ('DEPLOY_INVALIDATE').
--   2. Add Staff granular operational permissions (rd_internal.staff_access_permissions
--      & rd_internal.staff_access_audit) strictly bounded to the 5 approved
--      operational modes (fixedTimer, openTimer, advancedBooking, nextAvailable,
--      posBills) and 3 approved operational pages (operationsBoard, livePage,
--      printSettings). Backfill existing staff account(s) to preserve current
--      operations while defaulting new staff accounts to fixedTimer + livePage.
--   3. Harden rd_internal.is_caller_device_session_authorized,
--      rd_internal.current_firebase_account_role, and rd_backend_*_staff_session
--      to enforce global deployment auth_time cutoffs so refreshing old Firebase
--      ID tokens cannot bypass post-deployment mandatory re-authentication.
--   4. Add Staff Access Management RPCs (rd_get_current_staff_access,
--      rd_admin_list_staff_access, rd_admin_save_staff_permissions,
--      rd_backend_register_staff_account) and Admin conflict resolution RPC
--      (rd_resolve_sync_conflict).
--   5. Tighten History, Financial/All-Bills/Collection POS, Session Bill read,
--      and all 16 Wallet/Member RPCs to Admin-only, enforce operational mode
--      permissions on Staff mutations + counter POS billing, mask walletMember*
--      fields in session/booking JSON for non-Admin callers, and restrict
--      financial/history RLS policies.
-- ==============================================================================

begin;

-- ------------------------------------------------------------------------------
-- 1. Schema Extensions in rd_internal (Strictly Protected)
-- ------------------------------------------------------------------------------

alter table rd_internal.firebase_staff_allowlist
  add column if not exists display_name text,
  add column if not exists email text,
  add column if not exists updated_at timestamptz not null default pg_catalog.now(),
  add column if not exists updated_by text;

update rd_internal.firebase_staff_allowlist
set updated_at = coalesce(created_at, pg_catalog.now())
where updated_at is null;

create table if not exists rd_internal.staff_access_permissions (
  firebase_uid text primary key
    references rd_internal.firebase_staff_allowlist(firebase_uid) on delete cascade,
  allowed_modes text[] not null default array['fixedTimer']::text[]
    constraint staff_access_permissions_modes_allowlist_check check (
      allowed_modes is not null
      and allowed_modes <@ array['fixedTimer', 'openTimer', 'advancedBooking', 'nextAvailable', 'posBills']::text[]
    ),
  allowed_pages text[] not null default array['livePage']::text[]
    constraint staff_access_permissions_pages_allowlist_check check (
      allowed_pages is not null
      and allowed_pages <@ array['operationsBoard', 'livePage', 'printSettings']::text[]
    ),
  updated_at timestamptz not null default pg_catalog.now(),
  updated_by text
);

-- Preserve operational continuity for existing active staff accounts while new
-- registrations start with the minimal default allowlist (fixedTimer + livePage).
insert into rd_internal.staff_access_permissions (
  firebase_uid,
  allowed_modes,
  allowed_pages,
  updated_at,
  updated_by
)
select
  a.firebase_uid,
  array['fixedTimer', 'openTimer', 'advancedBooking', 'nextAvailable', 'posBills']::text[],
  array['operationsBoard', 'livePage', 'printSettings']::text[],
  pg_catalog.now(),
  'migration:20270102130000'
from rd_internal.firebase_staff_allowlist a
where a.account_role = 'staff'
on conflict (firebase_uid) do nothing;

create table if not exists rd_internal.staff_access_audit (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  target_firebase_uid text not null,
  actor_uid text not null,
  event_type text not null
    constraint staff_access_audit_event_type_check check (
      event_type = any(array['STAFF_CREATED', 'PERMISSIONS_UPDATED', 'STATUS_UPDATED']::text[])
    ),
  before_state jsonb,
  after_state jsonb not null,
  reason text,
  created_at timestamptz not null default pg_catalog.now()
);

create table if not exists rd_internal.deployment_session_cutoffs (
  id integer primary key default 1
    constraint deployment_session_cutoffs_singleton_check check (id = 1),
  generation bigint not null default 0
    constraint deployment_session_cutoffs_generation_check check (generation >= 0),
  min_auth_time_epoch bigint not null default 0
    constraint deployment_session_cutoffs_epoch_check check (min_auth_time_epoch >= 0),
  last_release_id text,
  last_commit_sha text,
  last_deployment_url text,
  invalidated_at timestamptz,
  invalidated_by text,
  updated_at timestamptz not null default pg_catalog.now()
);

insert into rd_internal.deployment_session_cutoffs (id, generation, min_auth_time_epoch)
values (1, 0, 0)
on conflict (id) do nothing;

create table if not exists rd_internal.deployment_invalidation_receipts (
  release_id text primary key
    constraint deployment_invalidation_receipts_release_id_check check (
      length(pg_catalog.btrim(release_id)) between 1 and 160
    ),
  generation bigint not null,
  min_auth_time_epoch bigint not null,
  commit_sha text,
  deployment_url text,
  invalidated_sessions_count integer not null default 0,
  actor text not null,
  created_at timestamptz not null default pg_catalog.now()
);

alter table rd_internal.staff_device_session_audit
  drop constraint if exists staff_device_session_audit_event_type_check;

alter table rd_internal.staff_device_session_audit
  add constraint staff_device_session_audit_event_type_check check (
    event_type = any(array['CLAIM', 'TAKEOVER', 'EXPIRE_RECLAIM', 'SIGNOUT', 'SUPERSEDED_DENY', 'DEPLOY_INVALIDATE']::text[])
  );

do $$
declare
  v_tbl text;
begin
  foreach v_tbl in array array[
    'staff_access_permissions',
    'staff_access_audit',
    'deployment_session_cutoffs',
    'deployment_invalidation_receipts'
  ] loop
    execute format('alter table rd_internal.%I enable row level security', v_tbl);
    execute format('alter table rd_internal.%I force row level security', v_tbl);
    execute format('drop policy if exists %I on rd_internal.%I', 'rd_' || v_tbl || '_deny_all', v_tbl);
    execute format(
      'create policy %I on rd_internal.%I for all to public using (false) with check (false)',
      'rd_' || v_tbl || '_deny_all',
      v_tbl
    );
    execute format('revoke all on table rd_internal.%I from public, anon, authenticated', v_tbl);
    execute format('grant all on table rd_internal.%I to service_role', v_tbl);
  end loop;
end;
$$;

-- ------------------------------------------------------------------------------
-- 2. Deployment Cutoff & Granular Staff Permission Helpers (rd_internal)
-- ------------------------------------------------------------------------------

create or replace function rd_internal.global_deployment_auth_cutoff_epoch()
returns bigint
language sql
stable
security definer
set search_path to ''
as $$
  select coalesce(
    (select c.min_auth_time_epoch from rd_internal.deployment_session_cutoffs c where c.id = 1),
    0::bigint
  );
$$;

create or replace function rd_internal.global_deployment_generation()
returns bigint
language sql
stable
security definer
set search_path to ''
as $$
  select coalesce(
    (select c.generation from rd_internal.deployment_session_cutoffs c where c.id = 1),
    0::bigint
  );
$$;

create or replace function rd_internal.is_caller_device_session_authorized(p_uid text)
returns boolean
language sql
stable
security definer
set search_path to ''
as $$
  with sess as (
    select
      s.session_version,
      s.expires_at,
      s.superseded_at,
      s.superseded_by_session_id
    from rd_internal.staff_device_sessions s
    where s.firebase_uid = p_uid
  ),
  wm as (
    select
      w.min_auth_time_epoch,
      w.require_session_ver
    from rd_internal.staff_device_auth_watermarks w
    where w.firebase_uid = p_uid
  ),
  dep as (
    select
      coalesce(c.min_auth_time_epoch, 0::bigint) as min_auth_time_epoch
    from rd_internal.deployment_session_cutoffs c
    where c.id = 1
  ),
  ctx as (
    select
      nullif(pg_catalog.btrim(coalesce(auth.jwt() ->> 'session_ver', '')), '') as claim_ver,
      nullif(pg_catalog.btrim(coalesce(auth.jwt() ->> 'auth_time', '')), '') as raw_auth_time,
      coalesce((select dep.min_auth_time_epoch from dep), 0::bigint) as global_cutoff
  )
  select case
    when p_uid is null or pg_catalog.btrim(p_uid) = '' then false
    -- When a production deployment invalidation cutoff is active, reject missing,
    -- non-numeric, or pre-cutoff auth_time claims unconditionally.
    when (select ctx.global_cutoff from ctx) > 0 and (
      (select ctx.raw_auth_time from ctx) is null
      or (select ctx.raw_auth_time from ctx) !~ '^[0-9]+$'
      or ((select ctx.raw_auth_time from ctx))::bigint < (select ctx.global_cutoff from ctx)
    ) then false
    -- Reject explicit auth_time predating per-user signout/watermark or active device takeover.
    when (select ctx.raw_auth_time from ctx) is not null and (
      (select ctx.raw_auth_time from ctx) !~ '^[0-9]+$'
      or (
        coalesce((select wm.min_auth_time_epoch from wm), 0) > 0
        and ((select ctx.raw_auth_time from ctx))::bigint < (select wm.min_auth_time_epoch from wm)
      )
      or (
        (select sess.superseded_at from sess) is not null
        and (
          (select sess.superseded_by_session_id from sess) like 'DEPLOY:%'
          or pg_catalog.to_timestamp(((select ctx.raw_auth_time from ctx))::double precision)
            < pg_catalog.date_trunc('second', (select sess.superseded_at from sess))
        )
      )
    ) then false
    -- Any JWT carrying session_ver must match an active unexpired session row.
    when (select ctx.claim_ver from ctx) is not null then (
      (select ctx.claim_ver from ctx) ~ '^[0-9]+$'
      and exists (
        select 1
        from sess
        where sess.session_version = ((select ctx.claim_ver from ctx))::bigint
          and sess.expires_at > pg_catalog.now()
      )
    )
    -- If custom-claim session_ver enforcement is enabled for this UID, disallow tokens omitting session_ver.
    when coalesce((select wm.require_session_ver from wm), false) is true then false
    else true
  end;
$$;

create or replace function rd_internal.current_firebase_account_role()
returns text
language sql
stable
security definer
set search_path to ''
as $$
  with dep as (
    select coalesce((select c.min_auth_time_epoch from rd_internal.deployment_session_cutoffs c where c.id = 1), 0::bigint) as global_cutoff
  ),
  ctx as (
    select nullif(pg_catalog.btrim(coalesce(auth.jwt() ->> 'auth_time', '')), '') as raw_auth_time
  )
  select account.account_role
  from rd_internal.firebase_staff_allowlist as account
  where account.firebase_uid = auth.jwt()->>'sub'
    and account.active is true
    and auth.jwt()->>'role' = 'authenticated'
    and auth.jwt()->>'iss' = 'https://securetoken.google.com/rd-time-management-web'
    and auth.jwt()->>'aud' = 'rd-time-management-web'
    and coalesce(auth.jwt()->'firebase'->>'sign_in_provider', '') <> 'anonymous'
    and (
      (select dep.global_cutoff from dep) = 0
      or (
        (select ctx.raw_auth_time from ctx) ~ '^[0-9]+$'
        and ((select ctx.raw_auth_time from ctx))::bigint >= (select dep.global_cutoff from dep)
      )
    )
  limit 1;
$$;

create or replace function rd_internal.validate_staff_permission_arrays(
  p_modes text[],
  p_pages text[]
)
returns jsonb
language plpgsql
immutable
set search_path to ''
as $$
declare
  v_allowed_modes constant text[] := array['fixedTimer', 'openTimer', 'advancedBooking', 'nextAvailable', 'posBills']::text[];
  v_allowed_pages constant text[] := array['operationsBoard', 'livePage', 'printSettings']::text[];
  v_item text;
  v_clean_modes text[] := array[]::text[];
  v_clean_pages text[] := array[]::text[];
begin
  if p_modes is null or p_pages is null then
    raise exception 'allowedModes and allowedPages must be non-null arrays.' using errcode = '22023';
  end if;

  foreach v_item in array p_modes loop
    v_item := pg_catalog.btrim(coalesce(v_item, ''));
    if v_item = '' or not (v_item = any(v_allowed_modes)) then
      raise exception 'Unsupported or restricted operational mode permission: "%".', v_item using errcode = '42501';
    end if;
    if not (v_item = any(v_clean_modes)) then
      v_clean_modes := array_append(v_clean_modes, v_item);
    end if;
  end loop;

  foreach v_item in array p_pages loop
    v_item := pg_catalog.btrim(coalesce(v_item, ''));
    if v_item = '' or not (v_item = any(v_allowed_pages)) then
      raise exception 'Unsupported or restricted page permission: "%".', v_item using errcode = '42501';
    end if;
    if not (v_item = any(v_clean_pages)) then
      v_clean_pages := array_append(v_clean_pages, v_item);
    end if;
  end loop;

  return jsonb_build_object(
    'allowedModes', to_jsonb(v_clean_modes),
    'allowedPages', to_jsonb(v_clean_pages)
  );
end;
$$;

create or replace function rd_internal.caller_staff_permissions()
returns jsonb
language plpgsql
stable
security definer
set search_path to ''
as $$
declare
  v_caller_role text := coalesce(
    nullif(auth.jwt() ->> 'role', ''),
    nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''),
    auth.role()
  );
  v_uid text;
  v_account rd_internal.firebase_staff_allowlist%rowtype;
  v_perms rd_internal.staff_access_permissions%rowtype;
  v_gen bigint := rd_internal.global_deployment_generation();
  v_cutoff bigint := rd_internal.global_deployment_auth_cutoff_epoch();
begin
  if v_caller_role = 'service_role' then
    return jsonb_build_object(
      'ok', true,
      'firebaseUid', 'service_role',
      'role', 'admin',
      'isAdmin', true,
      'allowedModes', to_jsonb(array['fixedTimer', 'openTimer', 'advancedBooking', 'nextAvailable', 'posBills']::text[]),
      'allowedPages', to_jsonb(array['operationsBoard', 'livePage', 'printSettings']::text[]),
      'globalDeploymentGeneration', v_gen,
      'globalMinAuthTimeEpoch', v_cutoff
    );
  end if;

  v_uid := rd_internal.current_verified_firebase_uid();
  if v_uid is null then
    raise exception 'Authenticated RD Dashboard staff access is required.' using errcode = '42501';
  end if;

  if v_cutoff > 0 and (
    nullif(pg_catalog.btrim(coalesce(auth.jwt() ->> 'auth_time', '')), '') is null
    or pg_catalog.btrim(coalesce(auth.jwt() ->> 'auth_time', '')) !~ '^[0-9]+$'
    or (pg_catalog.btrim(coalesce(auth.jwt() ->> 'auth_time', '')))::bigint < v_cutoff
  ) then
    raise exception 'A new application version has been deployed. Please sign in again to continue.' using errcode = '42501';
  end if;

  select * into v_account
  from rd_internal.firebase_staff_allowlist
  where firebase_uid = v_uid
    and active is true;

  if not found then
    raise exception 'Authenticated RD Dashboard staff access is required.' using errcode = '42501';
  end if;

  if v_account.account_role = 'admin' then
    return jsonb_build_object(
      'ok', true,
      'firebaseUid', v_uid,
      'role', 'admin',
      'isAdmin', true,
      'displayName', v_account.display_name,
      'email', v_account.email,
      'allowedModes', to_jsonb(array['fixedTimer', 'openTimer', 'advancedBooking', 'nextAvailable', 'posBills']::text[]),
      'allowedPages', to_jsonb(array['operationsBoard', 'livePage', 'printSettings']::text[]),
      'globalDeploymentGeneration', v_gen,
      'globalMinAuthTimeEpoch', v_cutoff
    );
  end if;

  select * into v_perms
  from rd_internal.staff_access_permissions
  where firebase_uid = v_uid;

  return jsonb_build_object(
    'ok', true,
    'firebaseUid', v_uid,
    'role', 'staff',
    'isAdmin', false,
    'displayName', v_account.display_name,
    'email', v_account.email,
    'allowedModes', to_jsonb(coalesce(v_perms.allowed_modes, array[]::text[])),
    'allowedPages', to_jsonb(coalesce(v_perms.allowed_pages, array[]::text[])),
    'updatedAtIso', v_perms.updated_at,
    'globalDeploymentGeneration', v_gen,
    'globalMinAuthTimeEpoch', v_cutoff
  );
end;
$$;

create or replace function rd_internal.has_staff_mode(p_mode text)
returns boolean
language plpgsql
stable
security definer
set search_path to ''
as $$
declare
  v_caller_role text := coalesce(
    nullif(auth.jwt() ->> 'role', ''),
    nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''),
    auth.role()
  );
  v_uid text;
  v_account rd_internal.firebase_staff_allowlist%rowtype;
  v_allowed boolean := false;
begin
  if v_caller_role = 'service_role' then
    return true;
  end if;

  v_uid := rd_internal.current_verified_firebase_uid();
  if v_uid is null then
    return false;
  end if;

  select * into v_account
  from rd_internal.firebase_staff_allowlist
  where firebase_uid = v_uid and active is true;
  if not found then
    return false;
  end if;

  if v_account.account_role = 'admin' then
    return true;
  end if;

  select (p_mode = any(coalesce(sp.allowed_modes, array[]::text[])))
  into v_allowed
  from rd_internal.staff_access_permissions sp
  where sp.firebase_uid = v_uid;

  return coalesce(v_allowed, false);
end;
$$;

create or replace function rd_internal.require_staff_mode(p_mode text)
returns text
language plpgsql
stable
security definer
set search_path to ''
as $$
declare
  v_caller_role text := coalesce(
    nullif(auth.jwt() ->> 'role', ''),
    nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''),
    auth.role()
  );
  v_uid text;
begin
  if v_caller_role = 'service_role' then
    return coalesce(nullif(pg_catalog.btrim(auth.jwt() ->> 'sub'), ''), 'service_role');
  end if;

  v_uid := rd_internal.current_verified_firebase_uid();
  if v_uid is null or not rd_internal.is_rd_firebase_staff() then
    raise exception 'Authenticated RD Dashboard staff access is required.' using errcode = '42501';
  end if;

  if rd_internal.is_rd_firebase_admin() then
    return v_uid;
  end if;

  if not rd_internal.has_staff_mode(p_mode) then
    raise exception 'You do not have permission to operate mode "%".', p_mode using errcode = '42501';
  end if;

  return v_uid;
end;
$$;

do $$
declare
  v_fn text;
begin
  foreach v_fn in array array[
    'rd_internal.global_deployment_auth_cutoff_epoch()',
    'rd_internal.global_deployment_generation()',
    'rd_internal.is_caller_device_session_authorized(text)',
    'rd_internal.validate_staff_permission_arrays(text[], text[])',
    'rd_internal.caller_staff_permissions()',
    'rd_internal.has_staff_mode(text)',
    'rd_internal.require_staff_mode(text)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', v_fn);
    execute format('grant execute on function %s to service_role', v_fn);
  end loop;
end;
$$;

revoke all on function rd_internal.current_firebase_account_role() from public, anon;
grant execute on function rd_internal.current_firebase_account_role() to authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 3. Deployment Invalidation & Hardened Device-Session RPCs (public)
-- ------------------------------------------------------------------------------

create or replace function public.rd_get_deployment_session_state()
returns jsonb
language sql
stable
security definer
set search_path to ''
as $$
  select case
    when coalesce(nullif(auth.jwt() ->> 'role', ''), nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') is distinct from 'service_role'
      then null::jsonb
    else (
      select jsonb_build_object(
        'generation', c.generation,
        'minAuthTimeEpoch', c.min_auth_time_epoch,
        'lastReleaseId', c.last_release_id,
        'lastCommitSha', c.last_commit_sha,
        'lastDeploymentUrl', c.last_deployment_url,
        'invalidatedAtIso', c.invalidated_at,
        'invalidatedBy', c.invalidated_by,
        'updatedAtIso', c.updated_at
      )
      from rd_internal.deployment_session_cutoffs c
      where c.id = 1
    )
  end;
$$;

revoke all on function public.rd_get_deployment_session_state() from public, anon, authenticated;
grant execute on function public.rd_get_deployment_session_state() to service_role;

create or replace function public.rd_backend_advance_deployment_cutoff(
  p_release_id text,
  p_commit_sha text default null,
  p_deployment_url text default null,
  p_environment text default 'production',
  p_actor text default 'deploy-script',
  p_min_auth_time_epoch bigint default null
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_release_id text := pg_catalog.left(pg_catalog.btrim(coalesce(p_release_id, '')), 160);
  v_commit_sha text := nullif(pg_catalog.left(pg_catalog.btrim(coalesce(p_commit_sha, '')), 80), '');
  v_deploy_url text := nullif(pg_catalog.left(pg_catalog.btrim(coalesce(p_deployment_url, '')), 240), '');
  v_env text := pg_catalog.lower(pg_catalog.btrim(coalesce(p_environment, '')));
  v_actor text := coalesce(nullif(pg_catalog.left(pg_catalog.btrim(coalesce(p_actor, '')), 120), ''), 'deploy-script');
  v_now timestamptz := pg_catalog.now();
  v_receipt rd_internal.deployment_invalidation_receipts%rowtype;
  v_current rd_internal.deployment_session_cutoffs%rowtype;
  v_next_gen bigint;
  v_next_epoch bigint;
  v_sess_row rd_internal.staff_device_sessions%rowtype;
  v_invalidated_count integer := 0;
begin
  if coalesce(nullif(auth.jwt() ->> 'role', ''), nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') is distinct from 'service_role' then
    raise exception 'Backend service_role required.' using errcode = '42501';
  end if;

  if v_env <> 'production' then
    raise exception 'Deployment session invalidation is permitted for production deployments only (got "%").', v_env using errcode = '42501';
  end if;

  if v_release_id = '' then
    raise exception 'p_release_id is required.' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('rd_deployment_cutoff_lock'));

  select * into v_receipt
  from rd_internal.deployment_invalidation_receipts r
  where r.release_id = v_release_id;

  if found then
    return jsonb_build_object(
      'ok', true,
      'idempotentReplay', true,
      'releaseId', v_receipt.release_id,
      'generation', v_receipt.generation,
      'minAuthTimeEpoch', v_receipt.min_auth_time_epoch,
      'invalidatedSessionsCount', v_receipt.invalidated_sessions_count,
      'createdAtIso', v_receipt.created_at
    );
  end if;

  select * into v_current
  from rd_internal.deployment_session_cutoffs c
  where c.id = 1
  for update;

  v_next_gen := coalesce(v_current.generation, 0) + 1;
  v_next_epoch := greatest(
    coalesce(v_current.min_auth_time_epoch, 0) + 1,
    coalesce(p_min_auth_time_epoch, pg_catalog.ceil(pg_catalog.date_part('epoch', v_now))::bigint)
  );

  insert into rd_internal.deployment_session_cutoffs (
    id, generation, min_auth_time_epoch, last_release_id, last_commit_sha, last_deployment_url,
    invalidated_at, invalidated_by, updated_at
  )
  values (
    1, v_next_gen, v_next_epoch, v_release_id, v_commit_sha, v_deploy_url,
    v_now, v_actor, v_now
  )
  on conflict (id) do update set
    generation = excluded.generation,
    min_auth_time_epoch = excluded.min_auth_time_epoch,
    last_release_id = excluded.last_release_id,
    last_commit_sha = excluded.last_commit_sha,
    last_deployment_url = excluded.last_deployment_url,
    invalidated_at = excluded.invalidated_at,
    invalidated_by = excluded.invalidated_by,
    updated_at = excluded.updated_at;

  for v_sess_row in
    select *
    from rd_internal.staff_device_sessions s
    order by s.firebase_uid asc
    for update
  loop
    insert into rd_internal.staff_device_session_audit (
      firebase_uid, event_type, previous_session_id, new_session_id,
      previous_version, new_version, device_id, device_label, idempotency_key
    ) values (
      v_sess_row.firebase_uid,
      'DEPLOY_INVALIDATE',
      v_sess_row.active_session_id,
      'DEPLOY:' || pg_catalog.left(v_release_id, 80),
      v_sess_row.session_version,
      v_sess_row.session_version + 1,
      v_sess_row.device_id,
      v_sess_row.device_label,
      'deploy:' || v_release_id
    );

    update rd_internal.staff_device_sessions
    set
      session_version = v_sess_row.session_version + 1,
      expires_at = least(v_sess_row.expires_at, v_now),
      superseded_at = v_now,
      superseded_by_session_id = 'DEPLOY:' || pg_catalog.left(v_release_id, 80)
    where firebase_uid = v_sess_row.firebase_uid;

    v_invalidated_count := v_invalidated_count + 1;
  end loop;

  insert into rd_internal.staff_device_auth_watermarks (
    firebase_uid, min_auth_time_epoch, updated_at
  )
  select
    a.firebase_uid,
    v_next_epoch,
    v_now
  from rd_internal.firebase_staff_allowlist a
  on conflict (firebase_uid) do update set
    min_auth_time_epoch = greatest(
      rd_internal.staff_device_auth_watermarks.min_auth_time_epoch,
      excluded.min_auth_time_epoch
    ),
    updated_at = excluded.updated_at;

  insert into rd_internal.deployment_invalidation_receipts (
    release_id, generation, min_auth_time_epoch, commit_sha, deployment_url,
    invalidated_sessions_count, actor, created_at
  ) values (
    v_release_id, v_next_gen, v_next_epoch, v_commit_sha, v_deploy_url,
    v_invalidated_count, v_actor, v_now
  );

  return jsonb_build_object(
    'ok', true,
    'idempotentReplay', false,
    'releaseId', v_release_id,
    'generation', v_next_gen,
    'minAuthTimeEpoch', v_next_epoch,
    'invalidatedSessionsCount', v_invalidated_count,
    'invalidatedAtIso', v_now
  );
end;
$$;

revoke all on function public.rd_backend_advance_deployment_cutoff(text, text, text, text, text, bigint) from public, anon, authenticated;
grant execute on function public.rd_backend_advance_deployment_cutoff(text, text, text, text, text, bigint) to service_role;

drop function if exists public.rd_backend_check_or_claim_staff_session(text, text, text, text, integer);
create or replace function public.rd_backend_check_or_claim_staff_session(
  p_firebase_uid text,
  p_session_id text,
  p_device_id text,
  p_device_label text default 'Dashboard Device'::text,
  p_ttl_hours integer default 12,
  p_auth_time_epoch bigint default null
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_uid text := nullif(pg_catalog.btrim(coalesce(p_firebase_uid, '')), '');
  v_sess text := pg_catalog.btrim(coalesce(p_session_id, ''));
  v_device_id text := pg_catalog.btrim(coalesce(p_device_id, ''));
  v_label text := pg_catalog.left(coalesce(nullif(pg_catalog.btrim(p_device_label), ''), 'Dashboard Device'), 120);
  v_ttl interval := pg_catalog.make_interval(hours => greatest(1, least(coalesce(p_ttl_hours, 12), 168)));
  v_now timestamptz := pg_catalog.now();
  v_global_cutoff bigint := rd_internal.global_deployment_auth_cutoff_epoch();
  v_global_gen bigint := rd_internal.global_deployment_generation();
  v_wm_epoch bigint := 0;
  v_row rd_internal.staff_device_sessions;
  v_prev_sess text;
  v_prev_ver bigint;
  v_from_deploy_invalidation boolean := false;
begin
  if coalesce(nullif(auth.jwt() ->> 'role', ''), nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') is distinct from 'service_role' then
    raise exception 'Backend service_role required.' using errcode = '42501';
  end if;
  if v_uid is null or not exists (
    select 1 from rd_internal.firebase_staff_allowlist a
    where a.firebase_uid = v_uid and a.active is true
  ) then
    raise exception 'Approved staff or admin account required.' using errcode = '42501';
  end if;
  if length(v_sess) < 16 or length(v_sess) > 128 then
    raise exception 'Invalid session identifier.' using errcode = '22023';
  end if;
  if length(v_device_id) < 8 or length(v_device_id) > 128 then
    raise exception 'Invalid device identifier.' using errcode = '22023';
  end if;

  if v_global_cutoff > 0 and (p_auth_time_epoch is null or p_auth_time_epoch < v_global_cutoff) then
    return jsonb_build_object(
      'status', 'DEPLOYMENT_INVALIDATED',
      'globalGeneration', v_global_gen,
      'minAuthTimeEpoch', v_global_cutoff,
      'message', 'A new application version has been deployed. Please sign in again to continue.'
    );
  end if;

  select coalesce(w.min_auth_time_epoch, 0) into v_wm_epoch
  from rd_internal.staff_device_auth_watermarks w
  where w.firebase_uid = v_uid;

  if coalesce(v_wm_epoch, 0) > 0 and p_auth_time_epoch is not null and p_auth_time_epoch < v_wm_epoch then
    return jsonb_build_object(
      'status', 'REVOKED',
      'globalGeneration', v_global_gen,
      'minAuthTimeEpoch', v_wm_epoch,
      'message', 'Your session has expired or was signed out. Please sign in again.'
    );
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('rd_staff_device_session:' || v_uid));

  select * into v_row
  from rd_internal.staff_device_sessions
  where firebase_uid = v_uid
  for update;

  if not found then
    insert into rd_internal.staff_device_sessions (
      firebase_uid, active_session_id, device_id, device_label,
      session_version, created_at, last_active_at, expires_at
    )
    values (v_uid, v_sess, v_device_id, v_label, 1, v_now, v_now, v_now + v_ttl)
    returning * into v_row;

    insert into rd_internal.staff_device_session_audit (
      firebase_uid, event_type, new_session_id, new_version, device_id, device_label
    )
    values (v_uid, 'CLAIM', v_sess, v_row.session_version, v_device_id, v_label);

    return jsonb_build_object(
      'status', 'CLAIMED',
      'sessionId', v_row.active_session_id,
      'sessionVersion', v_row.session_version,
      'activeDeviceLabel', v_row.device_label,
      'lastActiveAtIso', v_row.last_active_at,
      'expiresAtIso', v_row.expires_at,
      'globalGeneration', v_global_gen,
      'minAuthTimeEpoch', v_global_cutoff
    );
  end if;

  if v_row.active_session_id = v_sess
     and v_row.expires_at > v_now
     and coalesce(v_row.superseded_by_session_id, '') not like 'DEPLOY:%' then
    update rd_internal.staff_device_sessions
    set last_active_at = v_now,
        expires_at = v_now + v_ttl,
        device_label = v_label
    where firebase_uid = v_uid
    returning * into v_row;

    return jsonb_build_object(
      'status', 'ACTIVE_SAME_DEVICE',
      'sessionId', v_row.active_session_id,
      'sessionVersion', v_row.session_version,
      'activeDeviceLabel', v_row.device_label,
      'lastActiveAtIso', v_row.last_active_at,
      'expiresAtIso', v_row.expires_at,
      'globalGeneration', v_global_gen,
      'minAuthTimeEpoch', v_global_cutoff
    );
  end if;

  if v_row.expires_at <= v_now or coalesce(v_row.superseded_by_session_id, '') like 'DEPLOY:%' then
    v_prev_sess := v_row.active_session_id;
    v_prev_ver := v_row.session_version;
    v_from_deploy_invalidation := coalesce(v_row.superseded_by_session_id, '') like 'DEPLOY:%';

    update rd_internal.staff_device_sessions
    set active_session_id = v_sess,
        device_id = v_device_id,
        device_label = v_label,
        session_version = v_prev_ver + 1,
        last_active_at = v_now,
        expires_at = v_now + v_ttl,
        superseded_at = case when v_from_deploy_invalidation then null else v_now end,
        superseded_by_session_id = case when v_from_deploy_invalidation then null else v_sess end
    where firebase_uid = v_uid
    returning * into v_row;

    insert into rd_internal.staff_device_session_audit (
      firebase_uid, event_type, previous_session_id, new_session_id,
      previous_version, new_version, device_id, device_label
    )
    values (
      v_uid, 'EXPIRE_RECLAIM', v_prev_sess, v_sess,
      v_prev_ver, v_row.session_version, v_device_id, v_label
    );

    return jsonb_build_object(
      'status', 'CLAIMED',
      'sessionId', v_row.active_session_id,
      'sessionVersion', v_row.session_version,
      'activeDeviceLabel', v_row.device_label,
      'lastActiveAtIso', v_row.last_active_at,
      'expiresAtIso', v_row.expires_at,
      'globalGeneration', v_global_gen,
      'minAuthTimeEpoch', v_global_cutoff
    );
  end if;

  return jsonb_build_object(
    'status', 'CONFLICT',
    'activeDeviceLabel', v_row.device_label,
    'lastActiveAtIso', v_row.last_active_at,
    'sessionVersion', v_row.session_version,
    'globalGeneration', v_global_gen,
    'minAuthTimeEpoch', v_global_cutoff
  );
end;
$$;

revoke all on function public.rd_backend_check_or_claim_staff_session(text, text, text, text, integer, bigint) from public, anon, authenticated;
grant execute on function public.rd_backend_check_or_claim_staff_session(text, text, text, text, integer, bigint) to service_role;

drop function if exists public.rd_backend_verify_staff_session(text, text, bigint, integer);
create or replace function public.rd_backend_verify_staff_session(
  p_firebase_uid text,
  p_session_id text,
  p_session_version bigint default null,
  p_ttl_hours integer default 12,
  p_auth_time_epoch bigint default null
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_uid text := nullif(pg_catalog.btrim(coalesce(p_firebase_uid, '')), '');
  v_sess text := pg_catalog.btrim(coalesce(p_session_id, ''));
  v_ttl interval := pg_catalog.make_interval(hours => greatest(1, least(coalesce(p_ttl_hours, 12), 168)));
  v_now timestamptz := pg_catalog.now();
  v_global_cutoff bigint := rd_internal.global_deployment_auth_cutoff_epoch();
  v_global_gen bigint := rd_internal.global_deployment_generation();
  v_row rd_internal.staff_device_sessions;
begin
  if coalesce(nullif(auth.jwt() ->> 'role', ''), nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') is distinct from 'service_role' then
    raise exception 'Backend service_role required.' using errcode = '42501';
  end if;
  if v_uid is null or not exists (
    select 1 from rd_internal.firebase_staff_allowlist a
    where a.firebase_uid = v_uid and a.active is true
  ) then
    raise exception 'Approved staff or admin account required.' using errcode = '42501';
  end if;

  if v_global_cutoff > 0 and (p_auth_time_epoch is null or p_auth_time_epoch < v_global_cutoff) then
    return jsonb_build_object(
      'status', 'DEPLOYMENT_INVALIDATED',
      'globalGeneration', v_global_gen,
      'minAuthTimeEpoch', v_global_cutoff,
      'message', 'A new application version has been deployed. Please sign in again to continue.'
    );
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('rd_staff_device_session:' || v_uid));

  select * into v_row
  from rd_internal.staff_device_sessions
  where firebase_uid = v_uid
  for update;

  if found and coalesce(v_row.superseded_by_session_id, '') like 'DEPLOY:%' then
    return jsonb_build_object(
      'status', 'DEPLOYMENT_INVALIDATED',
      'globalGeneration', v_global_gen,
      'minAuthTimeEpoch', v_global_cutoff,
      'message', 'A new application version has been deployed. Please sign in again to continue.'
    );
  end if;

  if not found or v_row.active_session_id <> v_sess
     or (p_session_version is not null and v_row.session_version <> p_session_version)
     or v_row.expires_at <= v_now then
    return jsonb_build_object(
      'status', 'REVOKED',
      'activeDeviceLabel', v_row.device_label,
      'lastActiveAtIso', v_row.last_active_at,
      'sessionVersion', v_row.session_version,
      'globalGeneration', v_global_gen,
      'minAuthTimeEpoch', v_global_cutoff,
      'message', 'Your account was signed in on another device. Please sign in again.'
    );
  end if;

  update rd_internal.staff_device_sessions
  set last_active_at = v_now,
      expires_at = v_now + v_ttl
  where firebase_uid = v_uid
  returning * into v_row;

  return jsonb_build_object(
    'status', 'ACTIVE_SAME_DEVICE',
    'sessionId', v_row.active_session_id,
    'sessionVersion', v_row.session_version,
    'activeDeviceLabel', v_row.device_label,
    'lastActiveAtIso', v_row.last_active_at,
    'expiresAtIso', v_row.expires_at,
    'globalGeneration', v_global_gen,
    'minAuthTimeEpoch', v_global_cutoff
  );
end;
$$;

revoke all on function public.rd_backend_verify_staff_session(text, text, bigint, integer, bigint) from public, anon, authenticated;
grant execute on function public.rd_backend_verify_staff_session(text, text, bigint, integer, bigint) to service_role;

drop function if exists public.rd_backend_takeover_staff_session(text, text, text, text, text, integer);
create or replace function public.rd_backend_takeover_staff_session(
  p_firebase_uid text,
  p_session_id text,
  p_device_id text,
  p_device_label text default 'Dashboard Device'::text,
  p_idempotency_key text default null,
  p_ttl_hours integer default 12,
  p_auth_time_epoch bigint default null
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_uid text := nullif(pg_catalog.btrim(coalesce(p_firebase_uid, '')), '');
  v_sess text := pg_catalog.btrim(coalesce(p_session_id, ''));
  v_device_id text := pg_catalog.btrim(coalesce(p_device_id, ''));
  v_label text := pg_catalog.left(coalesce(nullif(pg_catalog.btrim(p_device_label), ''), 'Dashboard Device'), 120);
  v_idem text := nullif(pg_catalog.left(pg_catalog.btrim(coalesce(p_idempotency_key, '')), 160), '');
  v_ttl interval := pg_catalog.make_interval(hours => greatest(1, least(coalesce(p_ttl_hours, 12), 168)));
  v_now timestamptz := pg_catalog.now();
  v_global_cutoff bigint := rd_internal.global_deployment_auth_cutoff_epoch();
  v_global_gen bigint := rd_internal.global_deployment_generation();
  v_fingerprint text := v_sess || '|' || v_device_id;
  v_receipt rd_internal.staff_device_takeover_receipts;
  v_row rd_internal.staff_device_sessions;
  v_prev_sess text;
  v_prev_ver bigint;
  v_res jsonb;
begin
  if coalesce(nullif(auth.jwt() ->> 'role', ''), nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') is distinct from 'service_role' then
    raise exception 'Backend service_role required.' using errcode = '42501';
  end if;
  if v_uid is null or not exists (
    select 1 from rd_internal.firebase_staff_allowlist a
    where a.firebase_uid = v_uid and a.active is true
  ) then
    raise exception 'Approved staff or admin account required.' using errcode = '42501';
  end if;
  if length(v_sess) < 16 or length(v_sess) > 128 then
    raise exception 'Invalid session identifier.' using errcode = '22023';
  end if;
  if length(v_device_id) < 8 or length(v_device_id) > 128 then
    raise exception 'Invalid device identifier.' using errcode = '22023';
  end if;

  if v_global_cutoff > 0 and (p_auth_time_epoch is null or p_auth_time_epoch < v_global_cutoff) then
    return jsonb_build_object(
      'status', 'DEPLOYMENT_INVALIDATED',
      'globalGeneration', v_global_gen,
      'minAuthTimeEpoch', v_global_cutoff,
      'message', 'A new application version has been deployed. Please sign in again to continue.'
    );
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('rd_staff_device_session:' || v_uid));

  if v_idem is not null then
    select * into v_receipt
    from rd_internal.staff_device_takeover_receipts
    where firebase_uid = v_uid
      and idempotency_key = v_idem;

    if found then
      if v_receipt.request_fingerprint <> v_fingerprint then
        raise exception 'Takeover idempotency key has already been used for a different device session.'
          using errcode = '23505';
      end if;
      return v_receipt.result || jsonb_build_object('replayed', true);
    end if;
  end if;

  select * into v_row
  from rd_internal.staff_device_sessions
  where firebase_uid = v_uid
  for update;

  if not found then
    insert into rd_internal.staff_device_sessions (
      firebase_uid, active_session_id, device_id, device_label,
      session_version, last_takeover_idempotency_key, created_at, last_active_at, expires_at
    )
    values (v_uid, v_sess, v_device_id, v_label, 1, v_idem, v_now, v_now, v_now + v_ttl)
    returning * into v_row;

    insert into rd_internal.staff_device_session_audit (
      firebase_uid, event_type, new_session_id, new_version, device_id, device_label, idempotency_key
    )
    values (v_uid, 'TAKEOVER', v_sess, v_row.session_version, v_device_id, v_label, v_idem);
  else
    v_prev_sess := v_row.active_session_id;
    v_prev_ver := v_row.session_version;

    update rd_internal.staff_device_sessions
    set active_session_id = v_sess,
        device_id = v_device_id,
        device_label = v_label,
        session_version = case when v_prev_sess <> v_sess then v_prev_ver + 1 else v_prev_ver end,
        last_takeover_idempotency_key = coalesce(v_idem, v_row.last_takeover_idempotency_key),
        last_active_at = v_now,
        expires_at = v_now + v_ttl,
        superseded_at = case
          when coalesce(v_row.superseded_by_session_id, '') like 'DEPLOY:%' then null
          when v_prev_sess <> v_sess then v_now
          else v_row.superseded_at
        end,
        superseded_by_session_id = case
          when coalesce(v_row.superseded_by_session_id, '') like 'DEPLOY:%' then null
          when v_prev_sess <> v_sess then v_sess
          else v_row.superseded_by_session_id
        end
    where firebase_uid = v_uid
    returning * into v_row;

    insert into rd_internal.staff_device_session_audit (
      firebase_uid, event_type, previous_session_id, new_session_id,
      previous_version, new_version, device_id, device_label, idempotency_key
    )
    values (
      v_uid, 'TAKEOVER', v_prev_sess, v_sess,
      v_prev_ver, v_row.session_version, v_device_id, v_label, v_idem
    );
  end if;

  v_res := jsonb_build_object(
    'status', 'ACTIVE',
    'replayed', false,
    'sessionId', v_row.active_session_id,
    'sessionVersion', v_row.session_version,
    'previousSessionId', case when v_prev_sess is distinct from v_sess then v_prev_sess else null end,
    'deviceLabel', v_row.device_label,
    'lastActiveAtIso', v_row.last_active_at,
    'expiresAtIso', v_row.expires_at,
    'globalGeneration', v_global_gen,
    'minAuthTimeEpoch', v_global_cutoff
  );

  if v_idem is not null then
    insert into rd_internal.staff_device_takeover_receipts (
      firebase_uid, idempotency_key, request_fingerprint, result, created_at
    )
    values (v_uid, v_idem, v_fingerprint, v_res, v_now)
    on conflict (firebase_uid, idempotency_key) do nothing;
  end if;

  return v_res;
end;
$$;

revoke all on function public.rd_backend_takeover_staff_session(text, text, text, text, text, integer, bigint) from public, anon, authenticated;
grant execute on function public.rd_backend_takeover_staff_session(text, text, text, text, text, integer, bigint) to service_role;

-- ------------------------------------------------------------------------------
-- 4. Staff Access Management & Admin Conflict Resolution RPCs (public)
-- ------------------------------------------------------------------------------

create or replace function public.rd_get_current_staff_access()
returns jsonb
language plpgsql
stable
security definer
set search_path to ''
as $$
begin
  return rd_internal.caller_staff_permissions();
end;
$$;

revoke all on function public.rd_get_current_staff_access() from public, anon;
grant execute on function public.rd_get_current_staff_access() to authenticated, service_role;

create or replace function public.rd_admin_list_staff_access()
returns jsonb
language plpgsql
stable
security definer
set search_path to ''
as $$
declare
  v_accounts jsonb;
  v_cutoff jsonb;
begin
  perform rd_internal.require_rd_admin();

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'firebaseUid', a.firebase_uid,
        'accountRole', a.account_role,
        'active', a.active,
        'displayName', a.display_name,
        'email', a.email,
        'notes', a.notes,
        'allowedModes', case
          when a.account_role = 'admin' then to_jsonb(array['fixedTimer', 'openTimer', 'advancedBooking', 'nextAvailable', 'posBills']::text[])
          else to_jsonb(coalesce(sp.allowed_modes, array[]::text[]))
        end,
        'allowedPages', case
          when a.account_role = 'admin' then to_jsonb(array['operationsBoard', 'livePage', 'printSettings']::text[])
          else to_jsonb(coalesce(sp.allowed_pages, array[]::text[]))
        end,
        'createdAtIso', a.created_at,
        'updatedAtIso', coalesce(sp.updated_at, a.updated_at, a.created_at),
        'updatedBy', coalesce(sp.updated_by, a.updated_by),
        'activeSessionDeviceLabel', sds.device_label,
        'activeSessionLastActiveAtIso', sds.last_active_at,
        'activeSessionExpiresAtIso', sds.expires_at
      )
      order by case when a.account_role = 'admin' then 0 else 1 end asc, a.created_at asc
    ),
    '[]'::jsonb
  )
  into v_accounts
  from rd_internal.firebase_staff_allowlist a
  left join rd_internal.staff_access_permissions sp on sp.firebase_uid = a.firebase_uid
  left join rd_internal.staff_device_sessions sds on sds.firebase_uid = a.firebase_uid and sds.expires_at > pg_catalog.now();

  select jsonb_build_object(
    'generation', c.generation,
    'minAuthTimeEpoch', c.min_auth_time_epoch,
    'lastReleaseId', c.last_release_id,
    'invalidatedAtIso', c.invalidated_at
  )
  into v_cutoff
  from rd_internal.deployment_session_cutoffs c
  where c.id = 1;

  return jsonb_build_object(
    'ok', true,
    'accounts', v_accounts,
    'deploymentSessionState', coalesce(v_cutoff, '{}'::jsonb)
  );
end;
$$;

revoke all on function public.rd_admin_list_staff_access() from public, anon;
grant execute on function public.rd_admin_list_staff_access() to authenticated, service_role;

create or replace function public.rd_admin_save_staff_permissions(
  p_firebase_uid text,
  p_allowed_modes text[],
  p_allowed_pages text[],
  p_display_name text default null,
  p_active boolean default null
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_actor text := rd_internal.require_rd_admin();
  v_target_uid text := nullif(pg_catalog.btrim(coalesce(p_firebase_uid, '')), '');
  v_now timestamptz := pg_catalog.now();
  v_account rd_internal.firebase_staff_allowlist%rowtype;
  v_prev_perms rd_internal.staff_access_permissions%rowtype;
  v_validated jsonb;
  v_clean_modes text[];
  v_clean_pages text[];
  v_next_name text;
  v_next_active boolean;
begin
  if v_target_uid is null then
    raise exception 'firebaseUid is required.' using errcode = '22023';
  end if;

  select * into v_account
  from rd_internal.firebase_staff_allowlist
  where firebase_uid = v_target_uid
  for update;

  if not found then
    raise exception 'Registered staff account "%" was not found.', v_target_uid using errcode = 'P0002';
  end if;

  if v_account.account_role <> 'staff' then
    raise exception 'Administrator privileges cannot be modified or downgraded through Staff Access Management.' using errcode = '42501';
  end if;

  v_validated := rd_internal.validate_staff_permission_arrays(p_allowed_modes, p_allowed_pages);
  select array(select jsonb_array_elements_text(v_validated->'allowedModes')) into v_clean_modes;
  select array(select jsonb_array_elements_text(v_validated->'allowedPages')) into v_clean_pages;

  select * into v_prev_perms
  from rd_internal.staff_access_permissions
  where firebase_uid = v_target_uid;

  v_next_name := case
    when p_display_name is not null then nullif(pg_catalog.left(pg_catalog.btrim(p_display_name), 120), '')
    else v_account.display_name
  end;
  v_next_active := coalesce(p_active, v_account.active);

  update rd_internal.firebase_staff_allowlist
  set
    display_name = coalesce(v_next_name, display_name),
    active = v_next_active,
    updated_at = v_now,
    updated_by = v_actor
  where firebase_uid = v_target_uid;

  insert into rd_internal.staff_access_permissions (
    firebase_uid, allowed_modes, allowed_pages, updated_at, updated_by
  ) values (
    v_target_uid, v_clean_modes, v_clean_pages, v_now, v_actor
  )
  on conflict (firebase_uid) do update set
    allowed_modes = excluded.allowed_modes,
    allowed_pages = excluded.allowed_pages,
    updated_at = excluded.updated_at,
    updated_by = excluded.updated_by;

  insert into rd_internal.staff_access_audit (
    target_firebase_uid, actor_uid, event_type, before_state, after_state, reason
  ) values (
    v_target_uid,
    v_actor,
    'PERMISSIONS_UPDATED',
    jsonb_build_object(
      'active', v_account.active,
      'displayName', v_account.display_name,
      'allowedModes', to_jsonb(coalesce(v_prev_perms.allowed_modes, array[]::text[])),
      'allowedPages', to_jsonb(coalesce(v_prev_perms.allowed_pages, array[]::text[]))
    ),
    jsonb_build_object(
      'active', v_next_active,
      'displayName', v_next_name,
      'allowedModes', to_jsonb(v_clean_modes),
      'allowedPages', to_jsonb(v_clean_pages)
    ),
    'Admin updated Staff Access permissions'
  );

  return jsonb_build_object(
    'ok', true,
    'firebaseUid', v_target_uid,
    'accountRole', 'staff',
    'active', v_next_active,
    'displayName', v_next_name,
    'email', v_account.email,
    'allowedModes', to_jsonb(v_clean_modes),
    'allowedPages', to_jsonb(v_clean_pages),
    'updatedAtIso', v_now,
    'updatedBy', v_actor
  );
end;
$$;

revoke all on function public.rd_admin_save_staff_permissions(text, text[], text[], text, boolean) from public, anon;
grant execute on function public.rd_admin_save_staff_permissions(text, text[], text[], text, boolean) to authenticated, service_role;

create or replace function public.rd_backend_register_staff_account(
  p_firebase_uid text,
  p_email text default null,
  p_display_name text default null,
  p_allowed_modes text[] default array['fixedTimer']::text[],
  p_allowed_pages text[] default array['livePage']::text[],
  p_actor_uid text default 'admin'
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_uid text := nullif(pg_catalog.btrim(coalesce(p_firebase_uid, '')), '');
  v_email text := nullif(pg_catalog.lower(pg_catalog.left(pg_catalog.btrim(coalesce(p_email, '')), 180)), '');
  v_name text := nullif(pg_catalog.left(pg_catalog.btrim(coalesce(p_display_name, '')), 120), '');
  v_actor text := coalesce(nullif(pg_catalog.left(pg_catalog.btrim(coalesce(p_actor_uid, '')), 128), ''), 'admin');
  v_now timestamptz := pg_catalog.now();
  v_existing rd_internal.firebase_staff_allowlist%rowtype;
  v_validated jsonb;
  v_clean_modes text[];
  v_clean_pages text[];
begin
  if coalesce(nullif(auth.jwt() ->> 'role', ''), nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') is distinct from 'service_role' then
    raise exception 'Backend service_role required.' using errcode = '42501';
  end if;

  if v_uid is null or length(v_uid) < 20 or length(v_uid) > 128 then
    raise exception 'Valid Firebase UID (20..128 chars) is required.' using errcode = '22023';
  end if;

  v_validated := rd_internal.validate_staff_permission_arrays(
    coalesce(p_allowed_modes, array['fixedTimer']::text[]),
    coalesce(p_allowed_pages, array['livePage']::text[])
  );
  select array(select jsonb_array_elements_text(v_validated->'allowedModes')) into v_clean_modes;
  select array(select jsonb_array_elements_text(v_validated->'allowedPages')) into v_clean_pages;

  select * into v_existing
  from rd_internal.firebase_staff_allowlist
  where firebase_uid = v_uid
  for update;

  if found and v_existing.account_role = 'admin' then
    raise exception 'Existing Administrator accounts cannot be re-registered or downgraded to Staff.' using errcode = '42501';
  end if;

  if not found then
    insert into rd_internal.firebase_staff_allowlist (
      firebase_uid, account_role, active, display_name, email, notes, created_at, updated_at, updated_by
    ) values (
      v_uid, 'staff', true, coalesce(v_name, v_email, 'Staff Counter'), v_email,
      coalesce(v_name, 'Registered Staff Account'), v_now, v_now, v_actor
    );
  else
    update rd_internal.firebase_staff_allowlist
    set
      account_role = 'staff',
      active = true,
      display_name = coalesce(v_name, display_name, v_email),
      email = coalesce(v_email, email),
      updated_at = v_now,
      updated_by = v_actor
    where firebase_uid = v_uid;
  end if;

  insert into rd_internal.staff_access_permissions (
    firebase_uid, allowed_modes, allowed_pages, updated_at, updated_by
  ) values (
    v_uid, v_clean_modes, v_clean_pages, v_now, v_actor
  )
  on conflict (firebase_uid) do update set
    allowed_modes = excluded.allowed_modes,
    allowed_pages = excluded.allowed_pages,
    updated_at = excluded.updated_at,
    updated_by = excluded.updated_by;

  insert into rd_internal.staff_access_audit (
    target_firebase_uid, actor_uid, event_type, before_state, after_state, reason
  ) values (
    v_uid,
    v_actor,
    'STAFF_CREATED',
    case when v_existing.firebase_uid is null then null else jsonb_build_object('active', v_existing.active, 'role', v_existing.account_role) end,
    jsonb_build_object(
      'accountRole', 'staff',
      'active', true,
      'email', v_email,
      'displayName', coalesce(v_name, v_email),
      'allowedModes', to_jsonb(v_clean_modes),
      'allowedPages', to_jsonb(v_clean_pages)
    ),
    'Admin created Staff account'
  );

  return jsonb_build_object(
    'ok', true,
    'firebaseUid', v_uid,
    'accountRole', 'staff',
    'active', true,
    'email', v_email,
    'displayName', coalesce(v_name, v_email),
    'allowedModes', to_jsonb(v_clean_modes),
    'allowedPages', to_jsonb(v_clean_pages),
    'updatedAtIso', v_now
  );
end;
$$;

revoke all on function public.rd_backend_register_staff_account(text, text, text, text[], text[], text) from public, anon, authenticated;
grant execute on function public.rd_backend_register_staff_account(text, text, text, text[], text[], text) to service_role;

create or replace function public.rd_resolve_sync_conflict(
  p_conflict_id text,
  p_status text,
  p_resolution text default null
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_actor text := rd_internal.require_rd_admin();
  v_id text := nullif(pg_catalog.btrim(coalesce(p_conflict_id, '')), '');
  v_status text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_status, '')));
  v_resolution text := nullif(pg_catalog.left(pg_catalog.btrim(coalesce(p_resolution, '')), 400), '');
  v_now timestamptz := pg_catalog.now();
  v_row public.sync_conflicts%rowtype;
begin
  if v_id is null then
    raise exception 'p_conflict_id is required.' using errcode = '22023';
  end if;
  if v_status not in ('RESOLVED', 'DISMISSED') then
    raise exception 'Conflict resolution status must be RESOLVED or DISMISSED.' using errcode = '22023';
  end if;

  update public.sync_conflicts
  set
    status = v_status,
    resolved_at = v_now,
    resolution = coalesce(v_resolution, case when v_status = 'DISMISSED' then 'Rejected / dismissed by Admin' else 'Marked resolved by Admin' end)
  where id = v_id
  returning * into v_row;

  if not found then
    raise exception 'Conflict record "%" was not found.', v_id using errcode = 'P0002';
  end if;

  insert into public.operational_events (
    id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid
  ) values (
    'evt_' || replace(pg_catalog.gen_random_uuid()::text, '-', ''),
    'conflict_res_' || v_id,
    'CONFLICT',
    v_id,
    'CONFLICT_' || v_status,
    jsonb_build_object(
      'conflictId', v_row.id,
      'conflictType', v_row.conflict_type,
      'status', v_row.status,
      'resolution', v_row.resolution,
      'resolvedAtIso', v_row.resolved_at
    ),
    v_actor
  )
  on conflict do nothing;

  return jsonb_build_object(
    'ok', true,
    'conflict', jsonb_build_object(
      'id', v_row.id,
      'entityType', v_row.entity_type,
      'entityId', v_row.entity_id,
      'conflictType', v_row.conflict_type,
      'status', v_row.status,
      'resolution', v_row.resolution,
      'createdAt', v_row.created_at,
      'resolvedAt', v_row.resolved_at
    )
  );
end;
$$;

revoke all on function public.rd_resolve_sync_conflict(text, text, text) from public, anon;
grant execute on function public.rd_resolve_sync_conflict(text, text, text) to authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 5. Tighten Admin-Only Financial, History, POS & Wallet RPCs + Data Masking
-- ------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rd_get_wallet_home_overview(p_member_limit integer DEFAULT 8, p_transaction_limit integer DEFAULT 8, p_expiring_days integer DEFAULT 7)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_member_limit integer := greatest(1, least(100, coalesce(p_member_limit, 8)));
  v_tx_limit integer := greatest(1, least(100, coalesce(p_transaction_limit, 8)));
  v_expiring_days integer := greatest(1, least(60, coalesce(p_expiring_days, 7)));
  v_summary jsonb;
  v_members jsonb;
  v_transactions jsonb;
begin
  perform public.rd_pos_require_admin();

  select jsonb_build_object(
    'walletPoolInr', coalesce(sum(w.balance_inr) filter (
      where w.wallet_status = 'ACTIVE'
        and m.membership_status = 'ACTIVE'
        and m.expires_at > now()
    ), 0),
    'registeredCount', count(*),
    'activeCount', count(*) filter (
      where m.membership_status = 'ACTIVE' and m.expires_at > now() + make_interval(days => v_expiring_days)
    ),
    'expiringSoonCount', count(*) filter (
      where m.membership_status = 'ACTIVE' and m.expires_at > now() and m.expires_at <= now() + make_interval(days => v_expiring_days)
    ),
    'expiredCount', count(*) filter (
      where m.membership_status = 'EXPIRED' or (m.membership_status = 'ACTIVE' and m.expires_at <= now())
    ),
    'archivedCount', count(*) filter (where m.membership_status = 'ARCHIVED'),
    'blockedCount', count(*) filter (where m.membership_status = 'BLOCKED')
  )
  into v_summary
  from public.wallet_members m
  join public.member_wallets w on w.member_uuid = m.id;

  select coalesce(jsonb_agg(card order by sort_ts desc), '[]'::jsonb)
  into v_members
  from (
    select
      public.rd_wallet_member_to_json(m, w, v_expiring_days) as card,
      m.created_at as sort_ts
    from public.wallet_members m
    join public.member_wallets w on w.member_uuid = m.id
    order by m.created_at desc
    limit v_member_limit
  ) sub;

  select coalesce(jsonb_agg(tx_row order by tx_ts desc), '[]'::jsonb)
  into v_transactions
  from (
    select
      public.rd_wallet_tx_to_json(t, m) as tx_row,
      t.created_at as tx_ts
    from public.wallet_transactions t
    join public.wallet_members m on m.id = t.member_uuid
    order by t.created_at desc
    limit v_tx_limit
  ) tx_sub;

  return jsonb_build_object(
    'ok', true,
    'summary', v_summary,
    'members', v_members,
    'transactions', v_transactions,
    'generatedAt', now()
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.rd_list_wallet_members(p_search text DEFAULT ''::text, p_status text DEFAULT 'ALL'::text, p_limit integer DEFAULT 24, p_offset integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_raw text := btrim(coalesce(p_search, ''));
  v_norm_text text := lower(regexp_replace(v_raw, '^@+', ''));
  v_norm_digits text := regexp_replace(v_raw, '[^0-9]', '', 'g');
  v_status text := upper(btrim(coalesce(p_status, 'ALL')));
  v_limit integer := greatest(1, least(200, coalesce(p_limit, 24)));
  v_offset integer := greatest(0, coalesce(p_offset, 0));
  v_all integer := 0;
  v_active integer := 0;
  v_expiring_soon integer := 0;
  v_expired integer := 0;
  v_blocked integer := 0;
  v_archived integer := 0;
  v_total_filtered integer := 0;
  v_members jsonb := '[]'::jsonb;
begin
  perform public.rd_pos_require_admin();

  if v_status not in ('ALL', 'ACTIVE', 'EXPIRING_SOON', 'EXPIRED', 'BLOCKED', 'ARCHIVED') then
    v_status := 'ALL';
  end if;

  with base as (
    select
      m,
      w,
      case
        when m.membership_status in ('BLOCKED', 'ARCHIVED') then m.membership_status
        when m.membership_status = 'EXPIRED' or m.expires_at <= now() then 'EXPIRED'
        when m.expires_at <= now() + interval '7 days' then 'EXPIRING_SOON'
        else 'ACTIVE'
      end as eff_status
    from public.wallet_members m
    join public.member_wallets w on w.member_uuid = m.id
  )
  select
    count(*)::integer,
    count(*) filter (where eff_status in ('ACTIVE', 'EXPIRING_SOON'))::integer,
    count(*) filter (where eff_status = 'EXPIRING_SOON')::integer,
    count(*) filter (where eff_status = 'EXPIRED')::integer,
    count(*) filter (where eff_status = 'BLOCKED')::integer,
    count(*) filter (where eff_status = 'ARCHIVED')::integer
  into v_all, v_active, v_expiring_soon, v_expired, v_blocked, v_archived
  from base;

  with base as (
    select
      m,
      w,
      case
        when m.membership_status in ('BLOCKED', 'ARCHIVED') then m.membership_status
        when m.membership_status = 'EXPIRED' or m.expires_at <= now() then 'EXPIRED'
        when m.expires_at <= now() + interval '7 days' then 'EXPIRING_SOON'
        else 'ACTIVE'
      end as eff_status
    from public.wallet_members m
    join public.member_wallets w on w.member_uuid = m.id
    where (
      v_norm_text = ''
      or m.normalized_full_name like '%' || v_norm_text || '%'
      or coalesce(m.normalized_gamer_tag, '') like '%' || v_norm_text || '%'
      or lower(m.member_id) like '%' || v_norm_text || '%'
      or lower(coalesce(m.email, '')) like '%' || v_norm_text || '%'
      or (v_norm_digits <> '' and m.normalized_mobile_number like '%' || v_norm_digits || '%')
    )
  ),
  filtered as (
    select *
    from base
    where v_status = 'ALL'
       or (v_status = 'ACTIVE' and eff_status in ('ACTIVE', 'EXPIRING_SOON'))
       or eff_status = v_status
  )
  select count(*)::integer into v_total_filtered from filtered;

  select coalesce(
    jsonb_agg(row_json order by sort_status asc, updated_ts desc, code_text asc),
    '[]'::jsonb
  )
  into v_members
  from (
    select
      case eff_status
        when 'ACTIVE' then 1
        when 'EXPIRING_SOON' then 2
        when 'EXPIRED' then 3
        when 'BLOCKED' then 4
        else 5
      end as sort_status,
      (m).updated_at as updated_ts,
      (m).member_id as code_text,
      public.rd_wallet_member_to_json(m, w, 7) as row_json
    from (
      select
        m,
        w,
        case
          when m.membership_status in ('BLOCKED', 'ARCHIVED') then m.membership_status
          when m.membership_status = 'EXPIRED' or m.expires_at <= now() then 'EXPIRED'
          when m.expires_at <= now() + interval '7 days' then 'EXPIRING_SOON'
          else 'ACTIVE'
        end as eff_status
      from public.wallet_members m
      join public.member_wallets w on w.member_uuid = m.id
      where (
        v_norm_text = ''
        or m.normalized_full_name like '%' || v_norm_text || '%'
        or coalesce(m.normalized_gamer_tag, '') like '%' || v_norm_text || '%'
        or lower(m.member_id) like '%' || v_norm_text || '%'
        or lower(coalesce(m.email, '')) like '%' || v_norm_text || '%'
        or (v_norm_digits <> '' and m.normalized_mobile_number like '%' || v_norm_digits || '%')
      )
    ) sub
    where v_status = 'ALL'
       or (v_status = 'ACTIVE' and eff_status in ('ACTIVE', 'EXPIRING_SOON'))
       or eff_status = v_status
    order by sort_status asc, (m).updated_at desc, (m).member_id asc
    limit v_limit
    offset v_offset
  ) paged;

  return jsonb_build_object(
    'members', v_members,
    'totalCount', coalesce(v_total_filtered, 0),
    'counts', jsonb_build_object(
      'all', coalesce(v_all, 0),
      'active', coalesce(v_active, 0),
      'expiringSoon', coalesce(v_expiring_soon, 0),
      'expired', coalesce(v_expired, 0),
      'blocked', coalesce(v_blocked, 0),
      'archived', coalesce(v_archived, 0)
    )
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.rd_search_wallet_members(p_query text, p_limit integer DEFAULT 20, p_offset integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor text := public.rd_pos_require_admin();
  v_query text := lower(btrim(coalesce(p_query,'')));
  v_digits text := regexp_replace(coalesce(p_query,''), '[^0-9]', '', 'g');
  v_limit integer := least(greatest(coalesce(p_limit,20),1),50);
  v_offset integer := greatest(coalesce(p_offset,0),0);
  v_results jsonb;
  v_total bigint;
begin
  if v_query = '' then
    return jsonb_build_object('ok',true,'query','', 'total',0,'results','[]'::jsonb);
  end if;

  select count(*) into v_total
  from public.wallet_members m
  where
    position(v_query in m.normalized_full_name) > 0
    or position(v_query in m.normalized_gamer_tag) > 0
    or position(v_query in lower(m.member_id)) > 0
    or (v_digits <> '' and position(v_digits in m.normalized_mobile_number) > 0);

  select coalesce(jsonb_agg(public.rd_wallet_member_json(x.id) order by x.sort_rank, x.created_at desc),'[]'::jsonb)
  into v_results
  from (
    select m.id, m.created_at,
      case
        when lower(m.member_id) = v_query then 0
        when m.normalized_full_name = v_query then 1
        when m.normalized_gamer_tag = v_query then 2
        when m.normalized_full_name like v_query || '%' then 3
        else 4
      end as sort_rank
    from public.wallet_members m
    where
      position(v_query in m.normalized_full_name) > 0
      or position(v_query in m.normalized_gamer_tag) > 0
      or position(v_query in lower(m.member_id)) > 0
      or (v_digits <> '' and position(v_digits in m.normalized_mobile_number) > 0)
    order by sort_rank, m.created_at desc
    limit v_limit offset v_offset
  ) x;

  return jsonb_build_object(
    'ok',true,
    'query',p_query,
    'total',v_total,
    'limit',v_limit,
    'offset',v_offset,
    'results',v_results
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.rd_lookup_wallet_phone_matches(p_phone text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_digits text := regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g');
  v_cards jsonb := '[]'::jsonb;
  v_customers jsonb := '[]'::jsonb;
  v_count integer := 0;
begin
  perform public.rd_pos_require_admin();

  if length(v_digits) < 6 then
    return jsonb_build_object(
      'phone', v_digits,
      'matchingCardsCount', 0,
      'customers', '[]'::jsonb,
      'cards', '[]'::jsonb
    );
  end if;

  with matches as (
    select m, w
    from public.wallet_members m
    join public.member_wallets w on w.member_uuid = m.id
    where m.normalized_mobile_number = v_digits
       or (length(v_digits) >= 10 and right(m.normalized_mobile_number, 10) = right(v_digits, 10))
  ),
  counted as (
    select m, w, count(*) over ()::integer as total_cnt
    from matches
  )
  select
    coalesce(max(total_cnt), 0)::integer,
    coalesce(
      jsonb_agg(
        (public.rd_wallet_member_to_json(m, w, 7) || jsonb_build_object('sharedPhoneCardCount', total_cnt))
        order by (m).created_at desc, (m).member_id asc
      ),
      '[]'::jsonb
    )
  into v_count, v_cards
  from counted;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'customerId', rep_id,
        'fullName', rep_name,
        'phone', v_digits,
        'email', rep_email,
        'cardCount', grp_count
      )
      order by grp_count desc, rep_name asc
    ),
    '[]'::jsonb
  )
  into v_customers
  from (
    select
      min(m.id::text) as rep_id,
      min(m.full_name) as rep_name,
      max(m.email) as rep_email,
      count(*)::integer as grp_count
    from public.wallet_members m
    where m.normalized_mobile_number = v_digits
       or (length(v_digits) >= 10 and right(m.normalized_mobile_number, 10) = right(v_digits, 10))
    group by m.normalized_full_name
  ) cust_q;

  return jsonb_build_object(
    'phone', v_digits,
    'matchingCardsCount', coalesce(v_count, 0),
    'customers', v_customers,
    'cards', v_cards
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.rd_get_wallet_member_profile(p_member_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor text := public.rd_pos_require_admin();
  v_now timestamptz := pg_catalog.now();
  v_today date := (v_now at time zone 'Asia/Kolkata')::date;
  v_key text := btrim(coalesce(p_member_id, ''));
  v_member public.wallet_members%rowtype;
  v_wallet public.member_wallets%rowtype;
  v_member_json jsonb;
  v_transactions jsonb := '[]'::jsonb;
  v_pos_bills jsonb := '[]'::jsonb;
  v_session_bills jsonb := '[]'::jsonb;
  v_voided_bills jsonb := '[]'::jsonb;
  v_audits jsonb := '[]'::jsonb;
  v_history_res jsonb;
  v_food_items jsonb := '[]'::jsonb;
  v_food_events jsonb := '[]'::jsonb;
  v_topups_inr bigint := 0;
  v_debits_inr bigint := 0;
  v_reversals_inr bigint := 0;
  v_pos_cash_inr bigint := 0;
  v_pos_upi_inr bigint := 0;
  v_pos_wallet_inr bigint := 0;
  v_pos_due_inr bigint := 0;
  v_pos_total_inr bigint := 0;
  v_pos_setup_inr bigint := 0;
  v_pos_food_inr bigint := 0;
  v_pos_bills_cnt integer := 0;
  v_pos_food_bills_cnt integer := 0;
  v_pos_food_units integer := 0;
  v_sb_total_inr bigint := 0;
  v_sb_gameplay_inr bigint := 0;
  v_sb_food_inr bigint := 0;
  v_sb_cnt integer := 0;
  v_sb_food_bills_cnt integer := 0;
  v_sb_food_units integer := 0;
  v_pending_food_inr bigint := 0;
  v_pending_food_units integer := 0;
  v_pending_food_orders_cnt integer := 0;
  v_pending_price_cnt integer := 0;
  v_voided_pos_cnt integer := 0;
  v_voided_pos_inr bigint := 0;
  v_voided_sb_cnt integer := 0;
  v_voided_sb_inr bigint := 0;
  v_sessions_cnt integer := 0;
  v_completed_cnt integer := 0;
  v_active_cnt integer := 0;
  v_bookings_cnt integer := 0;
  v_actual_secs integer := 0;
  v_today_actual_secs integer := 0;
  v_planned_mins integer := 0;
  v_last_station_label text := null;
  v_summary_json jsonb;
  v_sess public.sessions%rowtype;
  v_fs jsonb;
  v_elem jsonb;
  v_prev_orders jsonb;
  v_ev record;
  v_action_kind text;
begin
  if v_key = '' then
    raise exception 'memberId is required.' using errcode = '22023';
  end if;

  select * into v_member
  from public.wallet_members
  where id::text = v_key or lower(member_id) = lower(v_key)
  limit 1;

  if not found then
    raise exception 'Digital member not found.' using errcode = 'P0002';
  end if;

  select * into v_wallet from public.member_wallets where member_uuid = v_member.id;
  v_member_json := public.rd_wallet_member_to_json(v_member, v_wallet, 7);

  -- Wallet ledger aggregates
  select
    coalesce(sum(amount_inr) filter (where direction = 'CREDIT' and transaction_type in ('OPENING_CREDIT', 'TOP_UP')), 0),
    coalesce(sum(amount_inr) filter (where direction = 'DEBIT' and transaction_type in ('BILL_DEBIT', 'MANUAL_ADJUSTMENT')), 0),
    coalesce(sum(amount_inr) filter (where direction = 'CREDIT' and transaction_type in ('REVERSAL', 'REFUND')), 0)
  into v_topups_inr, v_debits_inr, v_reversals_inr
  from public.wallet_transactions
  where member_uuid = v_member.id;

  select coalesce(jsonb_agg(public.rd_wallet_tx_to_json(t, v_member) order by t.created_at desc, t.id desc), '[]'::jsonb)
  into v_transactions
  from (
    select *
    from public.wallet_transactions
    where member_uuid = v_member.id
    order by created_at desc, id desc
    limit 100
  ) t;

  -- Active (non-voided) POS bills + Voided POS bills
  select
    count(*)::integer,
    count(*) filter (where b.food_subtotal_inr > 0)::integer,
    coalesce(sum(b.total_amount_inr), 0),
    coalesce(sum(b.initial_subtotal_inr + b.extension_subtotal_inr), 0),
    coalesce(sum(b.food_subtotal_inr), 0),
    coalesce(sum(b.cash_paid_total_inr), 0),
    coalesce(sum(b.upi_paid_total_inr), 0),
    coalesce(sum(b.wallet_paid_total_inr), 0),
    coalesce(sum(b.amount_due_inr), 0)
  into
    v_pos_bills_cnt, v_pos_food_bills_cnt, v_pos_total_inr,
    v_pos_setup_inr, v_pos_food_inr, v_pos_cash_inr, v_pos_upi_inr, v_pos_wallet_inr, v_pos_due_inr
  from public.pos_bills b
  where b.wallet_member_uuid = v_member.id
    and b.is_voided = false;

  select coalesce(sum(f.quantity), 0)::integer
  into v_pos_food_units
  from public.pos_bill_food_items f
  join public.pos_bills b on b.id = f.bill_id
  where b.wallet_member_uuid = v_member.id
    and b.is_voided = false;

  select count(*)::integer, coalesce(sum(b.total_amount_inr), 0)
  into v_voided_pos_cnt, v_voided_pos_inr
  from public.pos_bills b
  where b.wallet_member_uuid = v_member.id
    and b.is_voided = true;

  select coalesce(jsonb_agg(public.rd_pos_bill_json(b.id) order by b.created_at desc, b.bill_number desc), '[]'::jsonb)
  into v_pos_bills
  from (
    select id, created_at, bill_number
    from public.pos_bills
    where wallet_member_uuid = v_member.id
      and is_voided = false
    order by created_at desc, bill_number desc
    limit 50
  ) b;

  -- Active (non-voided) Session bills linked via sessions.wallet_member_uuid
  select
    count(*)::integer,
    count(*) filter (where sb.food_subtotal_inr > 0)::integer,
    coalesce(sum(sb.final_total_inr), 0),
    coalesce(sum(sb.gameplay_amount_inr), 0),
    coalesce(sum(sb.food_subtotal_inr), 0)
  into v_sb_cnt, v_sb_food_bills_cnt, v_sb_total_inr, v_sb_gameplay_inr, v_sb_food_inr
  from public.session_bills sb
  join public.sessions s on s.id = sb.session_id
  where sb.is_voided = false
    and s.wallet_member_uuid = v_member.id;

  select coalesce(sum(sbi.quantity), 0)::integer
  into v_sb_food_units
  from public.session_bill_items sbi
  join public.session_bills sb on sb.id = sbi.bill_id
  join public.sessions s on s.id = sb.session_id
  where sb.is_voided = false
    and s.wallet_member_uuid = v_member.id;

  select count(*)::integer, coalesce(sum(sb.final_total_inr), 0)
  into v_voided_sb_cnt, v_voided_sb_inr
  from public.session_bills sb
  join public.sessions s on s.id = sb.session_id
  where sb.is_voided = true
    and s.wallet_member_uuid = v_member.id;

  select coalesce(jsonb_agg(public.rd_session_bill_json(sb.id) order by sb.created_at desc, sb.bill_number desc), '[]'::jsonb)
  into v_session_bills
  from (
    select sb.id, sb.created_at, sb.bill_number
    from public.session_bills sb
    join public.sessions s on s.id = sb.session_id
    where sb.is_voided = false
      and s.wallet_member_uuid = v_member.id
    order by sb.created_at desc, sb.bill_number desc
    limit 50
  ) sb;

  -- Combined Voided Bills Audit (POS + Session Bills)
  select coalesce(jsonb_agg(vb.payload order by vb.sort_ts desc), '[]'::jsonb)
  into v_voided_bills
  from (
    select
      coalesce(pb.voided_at, pb.updated_at) as sort_ts,
      jsonb_build_object('billKind', 'POS_BILL') || public.rd_pos_bill_json(pb.id) as payload
    from public.pos_bills pb
    where pb.wallet_member_uuid = v_member.id and pb.is_voided = true
    union all
    select
      coalesce(sb.voided_at, sb.created_at) as sort_ts,
      jsonb_build_object('billKind', 'SESSION_BILL') || public.rd_session_bill_json(sb.id) as payload
    from public.session_bills sb
    join public.sessions s on s.id = sb.session_id
    where sb.is_voided = true
      and s.wallet_member_uuid = v_member.id
    order by sort_ts desc
    limit 50
  ) vb;

  -- Gaming Session counts + actual interval-merged playing seconds
  select
    count(*)::integer,
    count(*) filter (where status = 'completed')::integer,
    count(*) filter (where status in ('active', 'paused'))::integer,
    coalesce(sum(case when status <> 'cancelled' then coalesce(planned_duration_minutes, 0) else 0 end), 0)::integer
  into v_sessions_cnt, v_completed_cnt, v_active_cnt, v_planned_mins
  from public.sessions
  where wallet_member_uuid = v_member.id;

  select count(*)::integer
  into v_bookings_cnt
  from public.bookings
  where wallet_member_uuid = v_member.id;

  v_actual_secs := public.rd_internal_member_merged_play_seconds(v_member.id, null, v_now);
  v_today_actual_secs := public.rd_internal_member_merged_play_seconds(v_member.id, v_today, v_now);

  -- Canonical Itemized Food Ledger (POS bills + Billed session items + Unbilled sessions + Standalone non-cancelled bookings)
  select coalesce(jsonb_agg(item_obj order by ts desc), '[]'::jsonb)
  into v_food_items
  from (
    -- A. Active POS bill food items
    select
      b.created_at as ts,
      jsonb_build_object(
        'sourceKind', 'POS_BILL',
        'sourceId', b.id::text,
        'sourceLabel', b.bill_number,
        'businessDate', b.business_date::text,
        'stationName', null,
        'foodItemId', f.food_item_id,
        'foodName', f.food_name_snapshot,
        'categoryName', f.category_label_snapshot,
        'itemType', f.item_type_snapshot,
        'sourceType', 'POS_COUNTER',
        'bookingQuantity', 0,
        'sessionQuantity', f.quantity,
        'quantity', f.quantity,
        'unitPriceInr', f.unit_price_snapshot_inr,
        'lineTotalInr', f.line_total_inr,
        'isBilled', true,
        'isPendingPrice', false,
        'timestampIso', b.created_at
      ) as item_obj
    from public.pos_bill_food_items f
    join public.pos_bills b on b.id = f.bill_id
    where b.wallet_member_uuid = v_member.id
      and b.is_voided = false

    union all

    -- B. Billed Session food items (non-voided session_bills)
    select
      sb.created_at as ts,
      jsonb_build_object(
        'sourceKind', 'SESSION_BILL',
        'sourceId', sb.id::text,
        'sourceLabel', sb.bill_number,
        'sessionId', sb.session_id,
        'bookingId', sb.booking_id,
        'businessDate', sb.business_date::text,
        'stationName', sb.setup_name_snapshot,
        'foodItemId', sbi.food_item_id,
        'foodName', sbi.food_name_snapshot,
        'categoryName', sbi.category_label_snapshot,
        'itemType', sbi.item_type_snapshot,
        'sourceType', sbi.source_type_snapshot,
        'bookingQuantity', sbi.booking_quantity,
        'sessionQuantity', sbi.session_quantity,
        'quantity', sbi.quantity,
        'unitPriceInr', sbi.unit_price_snapshot_inr,
        'lineTotalInr', sbi.line_total_inr,
        'isBilled', true,
        'isPendingPrice', false,
        'timestampIso', sb.created_at
      ) as item_obj
    from public.session_bill_items sbi
    join public.session_bills sb on sb.id = sbi.bill_id
    join public.sessions s on s.id = sb.session_id
    where sb.is_voided = false
      and s.wallet_member_uuid = v_member.id
  ) billed_rows;

  -- Append unbilled session food (sessions without active session_bill and not cancelled)
  for v_sess in
    select s.*
    from public.sessions s
    where s.wallet_member_uuid = v_member.id
      and s.status <> 'cancelled'
      and not exists (
        select 1 from public.session_bills sb
        where sb.session_id = s.id and sb.is_voided = false
      )
    order by s.created_at desc
  loop
    v_fs := public.rd_internal_session_food_snapshot(v_sess);
    if coalesce((v_fs->>'foodUnitsCount')::integer, 0) > 0 then
      v_pending_food_orders_cnt := v_pending_food_orders_cnt + 1;
      v_pending_food_units := v_pending_food_units + coalesce((v_fs->>'foodUnitsCount')::integer, 0);
      v_pending_food_inr := v_pending_food_inr + coalesce((v_fs->>'foodAmountInr')::integer, 0);
      if coalesce((v_fs->>'isPendingPrice')::boolean, false) then
        v_pending_price_cnt := v_pending_price_cnt + 1;
      end if;

      for v_elem in select value from jsonb_array_elements(coalesce(v_fs->'foodItems', '[]'::jsonb))
      loop
        v_food_items := v_food_items || jsonb_build_array(
          v_elem || jsonb_build_object(
            'businessDate', v_sess.business_date::text,
            'stationName', (select coalesce(st.name, v_sess.station_id) from public.stations st where st.id = v_sess.station_id)
          )
        );
      end loop;
    end if;

    -- Build session food modification timeline across ALL member sessions (billed or unbilled)
  end loop;

  -- Standalone non-cancelled bookings food (never double-counted with sessions or group-claimed bills)
  for v_elem in
    select
      jsonb_build_object(
        'obj', jsonb_build_object(
          'sourceKind', 'BOOKING_PENDING',
          'sourceId', b.id,
          'sourceLabel', coalesce(b.token_display, 'Booking'),
          'bookingId', b.id,
          'businessDate', coalesce(b.business_date, b.scheduled_date)::text,
          'stationName', coalesce(st.name, b.station_id),
          'foodItemId', coalesce(nullif(e->>'itemId', ''), e->>'item_id'),
          'foodName', coalesce(nullif(e->>'name', ''), fi.display_name, coalesce(e->>'itemId', '')),
          'categoryName', coalesce(c.name, 'Food'),
          'itemType', coalesce(fi.item_type, 'FOOD'),
          'sourceType', 'ADVANCE_BOOKING',
          'bookingQuantity', (e->>'quantity')::integer,
          'sessionQuantity', 0,
          'quantity', (e->>'quantity')::integer,
          'unitPriceInr', fi.price_inr,
          'lineTotalInr', case when fi.price_inr is not null then fi.price_inr * (e->>'quantity')::integer else null end,
          'isBilled', false,
          'isPendingPrice', (fi.price_inr is null),
          'timestampIso', b.created_at
        ),
        'qty', (e->>'quantity')::integer,
        'est_inr', coalesce(fi.price_inr * (e->>'quantity')::integer, 0),
        'missing_price', (fi.price_inr is null)
      )
    from public.bookings b
    left join public.stations st on st.id = b.station_id
    cross join lateral jsonb_array_elements(
      case when jsonb_typeof(coalesce(b.food_items, '[]'::jsonb)) = 'array' then b.food_items else '[]'::jsonb end
    ) as e
    left join public.pos_food_items fi
      on lower(fi.id) = lower(btrim(coalesce(e->>'itemId', e->>'item_id', '')))
      or lower(fi.code) = lower(btrim(coalesce(e->>'itemId', e->>'item_id', '')))
    left join public.pos_food_categories c on c.id = fi.category_id
    where b.wallet_member_uuid = v_member.id
      and b.session_id is null
      and b.status <> 'CANCELLED'
      and btrim(coalesce(e->>'quantity', '')) ~ '^[0-9]+$'
      and (e->>'quantity')::integer > 0
      and not (
        b.group_id is not null
        and exists (
          select 1 from public.session_bills sb2
          where sb2.booking_group_id = b.group_id
            and sb2.booking_food_claimed = true
            and sb2.is_voided = false
        )
      )
    order by b.created_at desc
  loop
    v_food_items := v_food_items || jsonb_build_array(v_elem->'obj');
    v_pending_food_units := v_pending_food_units + coalesce((v_elem->>'qty')::integer, 0);
    v_pending_food_inr := v_pending_food_inr + coalesce((v_elem->>'est_inr')::integer, 0);
    if coalesce((v_elem->>'missing_price')::boolean, false) then
      v_pending_price_cnt := v_pending_price_cnt + 1;
    end if;
  end loop;

  select v_pending_food_orders_cnt + count(distinct b.id)::integer
  into v_pending_food_orders_cnt
  from public.bookings b
  where b.wallet_member_uuid = v_member.id
    and b.session_id is null
    and b.status <> 'CANCELLED'
    and jsonb_typeof(coalesce(b.food_items, '[]'::jsonb)) = 'array'
    and jsonb_array_length(b.food_items) > 0
    and not (
      b.group_id is not null
      and exists (
        select 1 from public.session_bills sb2
        where sb2.booking_group_id = b.group_id
          and sb2.booking_food_claimed = true
          and sb2.is_voided = false
      )
    );

  -- Food Order Modification Log across ALL member sessions
  for v_sess in
    select s.*
    from public.sessions s
    where s.wallet_member_uuid = v_member.id
    order by s.created_at asc
  loop
    v_prev_orders := '[]'::jsonb;
    for v_ev in
      select e.*, st.name as station_name
      from public.session_food_order_events e
      left join public.stations st on st.id = v_sess.station_id
      where e.session_id = v_sess.id
      order by e.created_at asc, e.id asc
    loop
      if v_ev.save_mode = 'ADD' then
        v_action_kind := 'ADDED';
      elsif jsonb_array_length(coalesce(v_ev.resulting_orders, '[]'::jsonb)) = 0
            and jsonb_array_length(coalesce(v_prev_orders, '[]'::jsonb)) > 0 then
        v_action_kind := 'REMOVED';
      elsif jsonb_array_length(coalesce(v_prev_orders, '[]'::jsonb)) = 0 then
        v_action_kind := 'CREATED';
      else
        v_action_kind := 'REPLACED';
      end if;

      v_food_events := v_food_events || jsonb_build_array(
        jsonb_build_object(
          'id', v_ev.id::text,
          'sessionId', v_ev.session_id,
          'stationName', coalesce(v_ev.station_name, v_sess.station_id),
          'tokenDisplay', v_sess.token_display,
          'saveMode', v_ev.save_mode,
          'actionKind', v_action_kind,
          'submittedItems', coalesce(v_ev.submitted_items, '[]'::jsonb),
          'resultingOrders', coalesce(v_ev.resulting_orders, '[]'::jsonb),
          'actorUid', v_ev.actor_uid,
          'createdAtIso', v_ev.created_at
        )
      );
      v_prev_orders := coalesce(v_ev.resulting_orders, '[]'::jsonb);
    end loop;
  end loop;

  -- Sort foodItems & foodOrderEvents newest first
  select coalesce(jsonb_agg(e order by (e->>'timestampIso')::timestamptz desc), '[]'::jsonb)
  into v_food_items
  from jsonb_array_elements(v_food_items) e;

  -- Sort foodOrderEvents newest first
  select coalesce(jsonb_agg(e order by (e->>'createdAtIso')::timestamptz desc), '[]'::jsonb)
  into v_food_events
  from jsonb_array_elements(v_food_events) e;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', a.id,
      'actionType', a.event_type,
      'actorUid', a.actor_uid,
      'reason', a.reason,
      'beforeState', a.before_state,
      'afterState', a.after_state,
      'createdAt', a.created_at
    )
    order by a.created_at desc, a.id desc
  ), '[]'::jsonb)
  into v_audits
  from (
    select *
    from public.wallet_member_audit
    where member_uuid = v_member.id
    order by created_at desc, id desc
    limit 50
  ) a;

  select coalesce(st.name, s.station_id)
  into v_last_station_label
  from public.sessions s
  left join public.stations st on st.id = s.station_id
  where s.wallet_member_uuid = v_member.id
  order by coalesce(s.actual_start_time, s.start_time, s.created_at) desc
  limit 1;

  v_history_res := public.rd_get_wallet_member_history(v_member.id::text, 50, 0, 'ALL', 'all');

  v_summary_json := jsonb_build_object(
    'walletBalanceInr', coalesce((v_member_json->>'walletBalanceInr')::bigint, 0),
    'totalTopupsInr', v_topups_inr,
    'totalWalletDebitsInr', v_debits_inr,
    'totalWalletReversalsInr', v_reversals_inr,
    'netWalletDebitsInr', greatest(0, v_debits_inr - v_reversals_inr),
    'totalCashPaidInr', v_pos_cash_inr,
    'totalUpiPaidInr', v_pos_upi_inr,
    'totalWalletPaidOnBillsInr', v_pos_wallet_inr,
    'totalDueOnBillsInr', v_pos_due_inr,
    'posBilledRevenueInr', v_pos_total_inr,
    'posSetupBilledInr', v_pos_setup_inr,
    'posFoodBilledInr', v_pos_food_inr,
    'sessionBilledRevenueInr', v_sb_total_inr,
    'sessionGameplayBilledInr', v_sb_gameplay_inr,
    'sessionGameplayInr', v_sb_gameplay_inr,
    'sessionFoodBilledInr', v_sb_food_inr,
    'totalBilledRevenueInr', (v_pos_total_inr + v_sb_total_inr),
    'billedFoodAmountInr', (v_pos_food_inr + v_sb_food_inr),
    'pendingFoodAmountInr', v_pending_food_inr,
    'foodSpentInr', (v_pos_food_inr + v_sb_food_inr),
    'billedFoodUnitsTotal', (v_pos_food_units + v_sb_food_units),
    'pendingFoodUnitsTotal', v_pending_food_units,
    'pendingFoodOrdersCount', v_pending_food_orders_cnt,
    'pendingFoodPriceCount', v_pending_price_cnt,
    'foodOrdersCount', (v_pos_food_bills_cnt + v_sb_food_bills_cnt + v_pending_food_orders_cnt),
    'posBillsCount', v_pos_bills_cnt,
    'sessionBillsCount', v_sb_cnt,
    'voidedPosBillsCount', v_voided_pos_cnt,
    'voidedPosAmountInr', v_voided_pos_inr,
    'voidedSessionBillsCount', v_voided_sb_cnt,
    'voidedSessionAmountInr', v_voided_sb_inr,
    'sessionsCount', v_sessions_cnt,
    'completedSessionsCount', v_completed_cnt,
    'activeSessionsCount', v_active_cnt,
    'bookingsCount', v_bookings_cnt,
    'lastStationLabel', v_last_station_label,
    'actualPlaySecondsTotal', v_actual_secs,
    'todayActualPlaySeconds', v_today_actual_secs,
    'plannedGameMinutesTotal', v_planned_mins,
    'gameMinutesTotal', round(v_actual_secs::numeric / 60.0)::integer,
    'todayGameMinutes', round(v_today_actual_secs::numeric / 60.0)::integer
  );

  return jsonb_build_object(
    'ok', true,
    'member', v_member_json,
    'summary', v_summary_json,
    'linkedActivity', v_summary_json,
    'bills', v_pos_bills,
    'sessionBills', v_session_bills,
    'voidedBills', v_voided_bills,
    'foodItems', v_food_items,
    'foodOrderEvents', v_food_events,
    'transactions', v_transactions,
    'historyItems', coalesce(v_history_res->'items', '[]'::jsonb),
    'history', coalesce(v_history_res->'items', '[]'::jsonb),
    'audits', v_audits
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.rd_get_wallet_member_history(p_member_id text, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0, p_type text DEFAULT NULL::text, p_date_range text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor text := public.rd_pos_require_admin();
  v_now timestamptz := pg_catalog.now();
  v_today date := (v_now at time zone 'Asia/Kolkata')::date;
  v_key text := btrim(coalesce(p_member_id, ''));
  v_type text := upper(coalesce(nullif(btrim(coalesce(p_type, '')), ''), 'ALL'));
  v_date_range text := lower(coalesce(nullif(btrim(coalesce(p_date_range, '')), ''), 'all'));
  v_start_date date := null;
  v_limit integer := least(200, greatest(1, coalesce(p_limit, 50)));
  v_offset integer := greatest(0, coalesce(p_offset, 0));
  v_member public.wallet_members%rowtype;
  v_total_count integer := 0;
  v_items jsonb := '[]'::jsonb;
begin
  if v_key = '' then
    raise exception 'memberId is required.' using errcode = '22023';
  end if;

  select * into v_member
  from public.wallet_members
  where id::text = v_key or lower(member_id) = lower(v_key)
  limit 1;

  if not found then
    raise exception 'Digital member not found.' using errcode = 'P0002';
  end if;

  if v_date_range = 'today' then
    v_start_date := v_today;
  elsif v_date_range = 'last7days' then
    v_start_date := v_today - 6;
  elsif v_date_range = 'thismonth' then
    v_start_date := pg_catalog.date_trunc('month', v_today)::date;
  end if;

  with all_items as (
    -- 1. Active or voided POS Bills linked to member
    select
      case when pb.is_voided then 'VOIDED_POS_BILL' else 'POS_BILL' end as record_type,
      pb.id::text as record_id,
      pb.bill_number as bill_number,
      null::text as session_id,
      null::text as booking_id,
      pb.wallet_member_uuid::text as member_uuid,
      pb.business_date::text as business_date,
      coalesce(nullif(pb.customer_name, ''), v_member.full_name) as customer_name,
      coalesce(pb.customer_phone, v_member.mobile_number) as customer_phone,
      case when pb.is_voided then 'VOIDED' else pb.payment_status end as status,
      case when pb.is_voided then 'VOIDED_POS_BILL' else 'POS_BILL' end as activity_kind,
      pb.payment_mode as payment_mode,
      pb.total_amount_inr as total_amount_inr,
      pb.cash_paid_total_inr as cash_amount_inr,
      pb.upi_paid_total_inr as upi_amount_inr,
      coalesce(pb.wallet_paid_total_inr, 0) as wallet_amount_inr,
      coalesce(pb.amount_due_inr, 0) as amount_due_inr,
      pb.food_subtotal_inr as food_amount_inr,
      (pb.initial_subtotal_inr + pb.extension_subtotal_inr) as gameplay_amount_inr,
      (select coalesce(sum(f.quantity), 0)::integer from public.pos_bill_food_items f where f.bill_id = pb.id) as food_items_count,
      (select coalesce(string_agg(i.setup_name_snapshot || ' x' || coalesce(i.quantity, 1)::text, ', ' order by i.sort_order), 'Food Counter') from public.pos_bill_items i where i.bill_id = pb.id) as setup_summary,
      null::text as station_name,
      null::text as token_display,
      null::integer as player_count,
      null::integer as planned_duration_minutes,
      null::integer as actual_played_seconds,
      null::integer as segment_played_seconds,
      null::integer as total_pause_seconds,
      null::integer as extension_minutes,
      null::integer as transfer_count,
      null::text as origin_session_id,
      null::text as parent_session_id,
      null::timestamptz as actual_start_time_iso,
      null::timestamptz as scheduled_start_time_iso,
      null::timestamptz as segment_start_time_iso,
      null::timestamptz as actual_end_time_iso,
      null::timestamptz as planned_end_time_iso,
      pb.is_voided as is_voided,
      pb.void_reason as void_reason,
      pb.voided_at as voided_at_iso,
      pb.refund_method as refund_method,
      pb.refund_cash_inr as refund_cash_inr,
      pb.refund_upi_inr as refund_upi_inr,
      pb.refund_wallet_inr as refund_wallet_inr,
      null::text as advance_refund_status,
      null::integer as advance_paid_inr,
      (select public.rd_pos_bill_json(pb.id)->'foodItems') as food_items_json,
      '[]'::jsonb as food_order_events_json,
      public.rd_pos_bill_json(pb.id) as pos_bill_json,
      null::jsonb as session_bill_json,
      null::jsonb as pending_food_bill_json,
      pb.created_at as occurred_at
    from public.pos_bills pb
    where pb.wallet_member_uuid = v_member.id
      and (
        (v_type = 'VOIDED' and pb.is_voided = true)
        or (v_type = 'ALL_INCLUDING_VOIDED')
        or (v_type not in ('VOIDED', 'ALL_INCLUDING_VOIDED') and pb.is_voided = false)
      )

    union all

    -- 2. Sessions linked to member (including finalized/pending/active/paused/cancelled)
    select
      'SESSION'::text as record_type,
      s.id as record_id,
      sb.bill_number as bill_number,
      s.id as session_id,
      s.booking_id as booking_id,
      s.wallet_member_uuid::text as member_uuid,
      s.business_date::text as business_date,
      coalesce(nullif(s.customer_name, ''), v_member.full_name) as customer_name,
      coalesce(s.customer_phone, v_member.mobile_number) as customer_phone,
      case
        when s.status = 'cancelled' then 'CANCELLED'
        when sb.id is not null and sb.is_voided = true then 'BILL_VOIDED'
        when sb.id is not null then 'BILLED'
        when sp.id is not null and sp.status = 'PENDING_PRICE_APPROVAL' then 'PENDING_FOOD_PRICE'
        else upper(s.status)
      end as status,
      tm->>'activityKind' as activity_kind,
      null::text as payment_mode,
      case when sb.id is not null and sb.is_voided = false then sb.final_total_inr else null end as total_amount_inr,
      null::integer as cash_amount_inr,
      null::integer as upi_amount_inr,
      null::integer as wallet_amount_inr,
      null::integer as amount_due_inr,
      (fs->>'foodAmountInr')::integer as food_amount_inr,
      case when sb.id is not null and sb.is_voided = false then sb.gameplay_amount_inr else sp.gameplay_amount_inr end as gameplay_amount_inr,
      (fs->>'foodUnitsCount')::integer as food_items_count,
      coalesce(st.name, s.station_id) || ' · ' || coalesce(s.setup_title, s.platform) as setup_summary,
      coalesce(st.name, s.station_id) as station_name,
      s.token_display as token_display,
      s.player_count::integer as player_count,
      (tm->>'plannedDurationMinutes')::integer as planned_duration_minutes,
      (tm->>'actualPlayedSeconds')::integer as actual_played_seconds,
      (tm->>'segmentPlayedSeconds')::integer as segment_played_seconds,
      (tm->>'totalPauseSeconds')::integer as total_pause_seconds,
      (tm->>'extensionMinutes')::integer as extension_minutes,
      (tm->>'transferCount')::integer as transfer_count,
      s.origin_session_id as origin_session_id,
      s.parent_session_id as parent_session_id,
      (tm->>'actualStartTimeIso')::timestamptz as actual_start_time_iso,
      (tm->>'scheduledStartTimeIso')::timestamptz as scheduled_start_time_iso,
      (tm->>'segmentStartTimeIso')::timestamptz as segment_start_time_iso,
      (tm->>'actualEndTimeIso')::timestamptz as actual_end_time_iso,
      (tm->>'plannedEndTimeIso')::timestamptz as planned_end_time_iso,
      coalesce(sb.is_voided, false) as is_voided,
      sb.void_reason as void_reason,
      sb.voided_at as voided_at_iso,
      sb.refund_method as refund_method,
      sb.refund_cash_inr as refund_cash_inr,
      sb.refund_upi_inr as refund_upi_inr,
      sb.refund_wallet_inr as refund_wallet_inr,
      null::text as advance_refund_status,
      null::integer as advance_paid_inr,
      fs->'foodItems' as food_items_json,
      fs->'foodOrderEvents' as food_order_events_json,
      null::jsonb as pos_bill_json,
      case when sb.id is not null then public.rd_session_bill_json(sb.id) else null end as session_bill_json,
      case when sp.id is not null then public.rd_session_pending_food_bill_json(sp.id) else null end as pending_food_bill_json,
      coalesce(s.actual_start_time, s.start_time, s.created_at) as occurred_at
    from public.sessions s
    left join public.stations st on st.id = s.station_id
    left join public.session_bills sb on sb.session_id = s.id
    left join public.session_pending_food_bills sp on sp.session_id = s.id
    cross join lateral public.rd_internal_session_time_metrics(s, v_now) as tm
    cross join lateral public.rd_internal_session_food_snapshot(s) as fs
    where s.wallet_member_uuid = v_member.id
      and (
        (v_type = 'VOIDED' and coalesce(sb.is_voided, false) = true)
        or (v_type <> 'VOIDED')
      )

    union all

    -- 3. Standalone bookings (not converted into a live session row)
    select
      'BOOKING'::text as record_type,
      b.id as record_id,
      null::text as bill_number,
      b.session_id as session_id,
      b.id as booking_id,
      b.wallet_member_uuid::text as member_uuid,
      coalesce(b.business_date, b.scheduled_date)::text as business_date,
      coalesce(nullif(b.customer_name, ''), v_member.full_name) as customer_name,
      coalesce(b.customer_phone, v_member.mobile_number) as customer_phone,
      b.status as status,
      case when b.status = 'CANCELLED' then 'CANCELLED_BOOKING' else 'SCHEDULED_BOOKING' end as activity_kind,
      null::text as payment_mode,
      b.paid_amount_inr as total_amount_inr,
      null::integer as cash_amount_inr,
      null::integer as upi_amount_inr,
      null::integer as wallet_amount_inr,
      null::integer as amount_due_inr,
      coalesce((
        select sum(coalesce(fi.price_inr, 0) * case when btrim(coalesce(e->>'quantity', '')) ~ '^[0-9]+$' then (e->>'quantity')::integer else 0 end)::integer
        from jsonb_array_elements(case when jsonb_typeof(coalesce(b.food_items, '[]'::jsonb)) = 'array' then b.food_items else '[]'::jsonb end) e
        left join public.pos_food_items fi
          on lower(fi.id) = lower(btrim(coalesce(e->>'itemId', e->>'item_id', '')))
          or lower(fi.code) = lower(btrim(coalesce(e->>'itemId', e->>'item_id', '')))
      ), 0)::integer as food_amount_inr,
      null::integer as gameplay_amount_inr,
      coalesce((
        select sum(case when btrim(coalesce(e->>'quantity', '')) ~ '^[0-9]+$' then (e->>'quantity')::integer else 0 end)::integer
        from jsonb_array_elements(case when jsonb_typeof(coalesce(b.food_items, '[]'::jsonb)) = 'array' then b.food_items else '[]'::jsonb end) e
      ), 0)::integer as food_items_count,
      coalesce(st.name, b.station_id) || ' · ' || coalesce(b.setup_title, b.platform) as setup_summary,
      coalesce(st.name, b.station_id) as station_name,
      b.token_display as token_display,
      b.player_count::integer as player_count,
      b.duration_minutes as planned_duration_minutes,
      0 as actual_played_seconds,
      0 as segment_played_seconds,
      0 as total_pause_seconds,
      0 as extension_minutes,
      0 as transfer_count,
      null::text as origin_session_id,
      null::text as parent_session_id,
      b.actual_start_time as actual_start_time_iso,
      b.scheduled_start_time as scheduled_start_time_iso,
      null::timestamptz as segment_start_time_iso,
      null::timestamptz as actual_end_time_iso,
      b.scheduled_end_time as planned_end_time_iso,
      false as is_voided,
      b.cancellation_reason as void_reason,
      b.cancelled_at as voided_at_iso,
      null::text as refund_method,
      coalesce(b.refunded_cash_inr, 0) as refund_cash_inr,
      coalesce(b.refunded_upi_inr, 0) as refund_upi_inr,
      0 as refund_wallet_inr,
      b.advance_refund_status as advance_refund_status,
      b.paid_amount_inr as advance_paid_inr,
      coalesce((
        select jsonb_agg(
          jsonb_build_object(
            'sourceKind', case when b.status = 'CANCELLED' then 'BOOKING_CANCELLED' else 'BOOKING_PENDING' end,
            'sourceId', b.id,
            'sourceLabel', coalesce(b.token_display, 'Booking'),
            'bookingId', b.id,
            'foodItemId', coalesce(nullif(e->>'itemId', ''), e->>'item_id'),
            'foodName', coalesce(nullif(e->>'name', ''), fi.display_name, coalesce(e->>'itemId', '')),
            'categoryName', coalesce(c.name, 'Food'),
            'itemType', coalesce(fi.item_type, 'FOOD'),
            'sourceType', 'ADVANCE_BOOKING',
            'bookingQuantity', (e->>'quantity')::integer,
            'sessionQuantity', 0,
            'quantity', (e->>'quantity')::integer,
            'unitPriceInr', fi.price_inr,
            'lineTotalInr', case when fi.price_inr is not null then fi.price_inr * (e->>'quantity')::integer else null end,
            'isBilled', false,
            'isPendingPrice', (fi.price_inr is null),
            'timestampIso', b.created_at
          )
        )
        from jsonb_array_elements(case when jsonb_typeof(coalesce(b.food_items, '[]'::jsonb)) = 'array' then b.food_items else '[]'::jsonb end) e
        left join public.pos_food_items fi
          on lower(fi.id) = lower(btrim(coalesce(e->>'itemId', e->>'item_id', '')))
          or lower(fi.code) = lower(btrim(coalesce(e->>'itemId', e->>'item_id', '')))
        left join public.pos_food_categories c on c.id = fi.category_id
        where btrim(coalesce(e->>'quantity', '')) ~ '^[0-9]+$' and (e->>'quantity')::integer > 0
      ), '[]'::jsonb) as food_items_json,
      '[]'::jsonb as food_order_events_json,
      null::jsonb as pos_bill_json,
      null::jsonb as session_bill_json,
      null::jsonb as pending_food_bill_json,
      coalesce(b.scheduled_start_time, b.created_at) as occurred_at
    from public.bookings b
    left join public.stations st on st.id = b.station_id
    where b.wallet_member_uuid = v_member.id
      and b.session_id is null
      and v_type <> 'VOIDED'
  ),
  filtered_items as (
    select *
    from all_items a
    where (v_start_date is null or (a.business_date is not null and a.business_date::date >= v_start_date))
      and (
        v_type in ('ALL', 'ALL_INCLUDING_VOIDED', 'VOIDED')
        or (v_type = 'POS_BILL' and a.record_type = 'POS_BILL')
        or (v_type = 'SESSION' and a.record_type = 'SESSION')
        or (v_type = 'BOOKING' and a.record_type = 'BOOKING')
        or (v_type = 'SESSION_BILL' and a.session_bill_json is not null)
      )
  ),
  paged as (
    select *
    from filtered_items
    order by occurred_at desc, record_id desc
    limit v_limit offset v_offset
  )
  select
    (select count(*)::integer from filtered_items),
    coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'recordType', p.record_type,
          'recordId', p.record_id,
          'referenceCode', coalesce(nullif(p.bill_number, ''), nullif(p.token_display, ''), p.record_id),
          'billNumber', p.bill_number,
          'sessionId', p.session_id,
          'bookingId', p.booking_id,
          'sessionBillId', case when p.session_bill_json is not null then p.session_bill_json->>'id' else null end,
          'memberId', v_member.id::text,
          'memberCode', v_member.member_id,
          'businessDate', p.business_date,
          'customerName', p.customer_name,
          'customerPhone', p.customer_phone,
          'status', p.status,
          'activityKind', p.activity_kind,
          'paymentMode', p.payment_mode,
          'paymentStatus', case when p.is_voided then 'VOIDED' else coalesce(p.payment_mode, p.status) end,
          'totalAmountInr', p.total_amount_inr,
          'cashAmountInr', p.cash_amount_inr,
          'upiAmountInr', p.upi_amount_inr,
          'walletAmountInr', p.wallet_amount_inr,
          'amountDueInr', p.amount_due_inr,
          'foodAmountInr', p.food_amount_inr,
          'foodSubtotalInr', p.food_amount_inr,
          'gameplayAmountInr', p.gameplay_amount_inr,
          'foodItemsCount', p.food_items_count,
          'setupSummary', p.setup_summary,
          'setupTitle', p.setup_summary
        ) || jsonb_build_object(
          'stationName', p.station_name,
          'stationLabel', coalesce(p.station_name, p.setup_summary),
          'tokenDisplay', p.token_display,
          'playerCount', p.player_count,
          'plannedDurationMinutes', p.planned_duration_minutes,
          'actualPlayedSeconds', p.actual_played_seconds,
          'segmentPlayedSeconds', p.segment_played_seconds,
          'totalPauseSeconds', p.total_pause_seconds,
          'extensionMinutes', p.extension_minutes,
          'transferCount', p.transfer_count,
          'originSessionId', p.origin_session_id,
          'parentSessionId', p.parent_session_id,
          'actualStartTimeIso', p.actual_start_time_iso,
          'scheduledStartTimeIso', p.scheduled_start_time_iso,
          'segmentStartTimeIso', p.segment_start_time_iso,
          'actualEndTimeIso', p.actual_end_time_iso,
          'plannedEndTimeIso', p.planned_end_time_iso,
          'isVoided', p.is_voided,
          'voidReason', p.void_reason,
          'voidedAtIso', p.voided_at_iso,
          'refundMethod', p.refund_method,
          'refundCashInr', p.refund_cash_inr,
          'refundUpiInr', p.refund_upi_inr,
          'refundWalletInr', p.refund_wallet_inr,
          'advanceRefundStatus', p.advance_refund_status,
          'advancePaidInr', p.advance_paid_inr,
          'foodItems', coalesce(p.food_items_json, '[]'::jsonb),
          'foodOrderEvents', coalesce(p.food_order_events_json, '[]'::jsonb),
          'posBill', p.pos_bill_json,
          'sessionBill', p.session_bill_json,
          'pendingFoodBill', p.pending_food_bill_json,
          'occurredAt', p.occurred_at,
          'occurredAtIso', p.occurred_at
        )
        order by p.occurred_at desc, p.record_id desc
      )
      from paged p
    ), '[]'::jsonb)
  into v_total_count, v_items;

  return jsonb_build_object(
    'ok', true,
    'memberId', v_member.id::text,
    'memberCode', v_member.member_id,
    'member', public.rd_wallet_member_to_json(v_member, null, 7),
    'totalCount', v_total_count,
    'limit', v_limit,
    'offset', v_offset,
    'hasMore', (v_offset + jsonb_array_length(v_items) < v_total_count),
    'items', v_items
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.rd_get_wallet_expiry_queue(p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_limit integer := greatest(1, least(200, coalesce(p_limit, 50)));
  v_offset integer := greatest(0, coalesce(p_offset, 0));
  v_today_ist date := (now() at time zone 'Asia/Kolkata')::date;
  v_expiring_soon integer := 0;
  v_expired integer := 0;
  v_today integer := 0;
  v_blocked integer := 0;
  v_archived integer := 0;
  v_renewed integer := 0;
  v_items jsonb := '[]'::jsonb;
  v_archived_items jsonb := '[]'::jsonb;
  v_renewed_items jsonb := '[]'::jsonb;
begin
  perform public.rd_pos_require_admin();

  with base as (
    select
      m,
      w,
      case
        when m.membership_status in ('BLOCKED', 'ARCHIVED') then m.membership_status
        when m.membership_status = 'EXPIRED' or m.expires_at <= now() then 'EXPIRED'
        when m.expires_at <= now() + interval '7 days' then 'EXPIRING_SOON'
        else 'ACTIVE'
      end as eff_status
    from public.wallet_members m
    join public.member_wallets w on w.member_uuid = m.id
  )
  select
    count(*) filter (where eff_status = 'EXPIRING_SOON')::integer,
    count(*) filter (where eff_status = 'EXPIRED')::integer,
    count(*) filter (
      where eff_status in ('ACTIVE', 'EXPIRING_SOON', 'EXPIRED')
        and ((m).expires_at at time zone 'Asia/Kolkata')::date = v_today_ist
    )::integer,
    count(*) filter (where eff_status = 'BLOCKED')::integer,
    count(*) filter (where eff_status = 'ARCHIVED')::integer
  into v_expiring_soon, v_expired, v_today, v_blocked, v_archived
  from base;

  select coalesce(
    jsonb_agg(row_json order by urgency asc, exp_ts asc, code_text asc),
    '[]'::jsonb
  )
  into v_items
  from (
    select
      case eff_status when 'EXPIRED' then 1 else 2 end as urgency,
      (m).expires_at as exp_ts,
      (m).member_id as code_text,
      public.rd_wallet_member_to_json(m, w, 7) as row_json
    from (
      select
        m,
        w,
        case
          when m.membership_status in ('BLOCKED', 'ARCHIVED') then m.membership_status
          when m.membership_status = 'EXPIRED' or m.expires_at <= now() then 'EXPIRED'
          when m.expires_at <= now() + interval '7 days' then 'EXPIRING_SOON'
          else 'ACTIVE'
        end as eff_status
      from public.wallet_members m
      join public.member_wallets w on w.member_uuid = m.id
    ) sub
    where eff_status in ('EXPIRING_SOON', 'EXPIRED')
    order by urgency asc, (m).expires_at asc, (m).member_id asc
    limit v_limit
    offset v_offset
  ) ordered_q;

  select coalesce(
    jsonb_agg(row_json order by exp_ts desc, code_text asc),
    '[]'::jsonb
  )
  into v_archived_items
  from (
    select
      m.expires_at as exp_ts,
      m.member_id as code_text,
      public.rd_wallet_member_to_json(m, w, 7) as row_json
    from public.wallet_members m
    join public.member_wallets w on w.member_uuid = m.id
    where m.membership_status = 'ARCHIVED'
    order by m.expires_at desc, m.member_id asc
    limit 50
  ) arch_q;

  select
    count(*)::integer,
    coalesce(jsonb_agg(row_json order by ren_ts desc, code_text asc), '[]'::jsonb)
  into v_renewed, v_renewed_items
  from (
    select
      r.last_ren_at as ren_ts,
      m.member_id as code_text,
      public.rd_wallet_member_to_json(m, w, 7) as row_json
    from public.wallet_members m
    join public.member_wallets w on w.member_uuid = m.id
    join (
      select member_uuid, max(created_at) as last_ren_at
      from public.wallet_member_audit
      where event_type = 'MEMBER_REACTIVATED'
        and created_at >= now() - interval '30 days'
      group by member_uuid
    ) r on r.member_uuid = m.id
    where m.membership_status = 'ACTIVE'
      and m.expires_at > now() + interval '7 days'
    order by r.last_ren_at desc, m.member_id asc
    limit 20
  ) ren_q;

  return jsonb_build_object(
    'items', v_items,
    'renewedItems', v_renewed_items,
    'archivedItems', v_archived_items,
    'totalCount', coalesce(v_expiring_soon, 0) + coalesce(v_expired, 0),
    'expiringSoonCount', coalesce(v_expiring_soon, 0),
    'expiredCount', coalesce(v_expired, 0),
    'todayCount', coalesce(v_today, 0),
    'next7dCount', coalesce(v_expiring_soon, 0),
    'blockedCount', coalesce(v_blocked, 0),
    'archivedCount', coalesce(v_archived, 0),
    'renewedCount', coalesce(v_renewed, 0)
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.rd_register_wallet_member(p_payload jsonb, p_idempotency_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor text := public.rd_pos_require_admin();
  v_idem text := btrim(coalesce(p_idempotency_key, ''));
  v_full_name text;
  v_mobile text;
  v_gamer_tag text;
  v_email text;
  v_duration_text text;
  v_duration integer;
  v_opening_text text;
  v_opening_inr bigint := 0;
  v_opening_method text;
  v_opening_method_norm text;
  v_avatar_source text;
  v_avatar_path text;
  v_avatar_lib_key text;
  v_fingerprint_payload jsonb;
  v_fingerprint text;
  v_themes text[] := array['lavender','sage','soft_rose','powder_blue','warm_pearl','muted_apricot','deep_plum','soft_mint'];
  v_theme text;
  v_member_code text;
  v_member public.wallet_members;
  v_wallet public.member_wallets;
  v_existing_opening bigint := 0;
  v_existing_opening_method text := 'NONE';
begin
  if v_idem = '' then
    raise exception 'Idempotency key is required.' using errcode = '22023';
  end if;
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Registration payload must be a JSON object.' using errcode = '22023';
  end if;

  v_full_name := btrim(regexp_replace(coalesce(p_payload->>'fullName', ''), '\s+', ' ', 'g'));
  v_mobile := regexp_replace(coalesce(p_payload->>'mobileNumber', ''), '[^0-9]', '', 'g');
  v_gamer_tag := nullif(btrim(regexp_replace(coalesce(p_payload->>'gamerTag', ''), '^@+', '')), '');
  v_email := nullif(btrim(coalesce(p_payload->>'email', '')), '');
  v_duration_text := nullif(btrim(coalesce(p_payload->>'membershipDurationMonths', '')), '');
  v_opening_text := nullif(btrim(coalesce(p_payload->>'openingBalanceInr', '0')), '');
  v_opening_method := upper(coalesce(nullif(btrim(p_payload->>'openingPaymentMethod'), ''), 'CASH'));
  v_opening_method_norm := upper(coalesce(
    nullif(btrim(p_payload->>'openingPaymentMethod'), ''),
    case when coalesce(v_opening_text, '0') ~ '^[0-9]+$' and coalesce(v_opening_text, '0')::bigint > 0 then 'CASH' else 'NONE' end
  ));

  if (p_payload ? 'avatarUrl') and not (p_payload ? 'avatarSource') then
    select r.avatar_source, r.avatar_storage_path, r.avatar_library_key
    into v_avatar_source, v_avatar_path, v_avatar_lib_key
    from public.rd_wallet_resolve_avatar_ref(p_payload->>'avatarUrl') r;
  else
    v_avatar_source := upper(coalesce(nullif(btrim(p_payload->>'avatarSource'), ''), 'INITIALS'));
    v_avatar_path := case
      when v_avatar_source = 'UPLOAD' then nullif(btrim(coalesce(p_payload->>'avatarPath', '')), '')
      else null
    end;
    v_avatar_lib_key := case
      when v_avatar_source = 'LIBRARY' then nullif(btrim(coalesce(p_payload->>'avatarLibraryKey', '')), '')
      else null
    end;
  end if;

  if v_opening_text is not null then
    if v_opening_text !~ '^[0-9]+$' then
      raise exception 'Opening balance must be a whole rupee amount between 0 and 50000.' using errcode = '22023';
    end if;
    v_opening_inr := v_opening_text::bigint;
  end if;

  if v_duration_text is not null and v_duration_text ~ '^[0-9]+$' then
    v_duration := v_duration_text::integer;
  else
    v_duration := null;
  end if;

  v_fingerprint_payload := jsonb_build_object(
    'fullName', lower(v_full_name),
    'mobileNumber', v_mobile,
    'gamerTag', coalesce(lower(v_gamer_tag), ''),
    'email', coalesce(lower(v_email), ''),
    'membershipDurationMonths', coalesce(v_duration, -1),
    'avatarSource', v_avatar_source,
    'avatarPath', coalesce(v_avatar_path, ''),
    'avatarLibraryKey', coalesce(v_avatar_lib_key, ''),
    'openingBalanceInr', v_opening_inr,
    'openingPaymentMethod', v_opening_method_norm
  );
  v_fingerprint := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_fingerprint_payload::text, 'UTF8')),
    'hex'
  );

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('rd_wallet_reg:' || v_idem, 0));

  select * into v_member
  from public.wallet_members
  where registration_idempotency_key = v_idem;

  if found then
    if v_member.registration_fingerprint is not null then
      if v_member.registration_fingerprint <> v_fingerprint then
        raise exception 'Idempotency key has already been used with different registration details.' using errcode = '23505';
      end if;
    else
      select
        coalesce(t.amount_inr, 0),
        coalesce(upper(nullif(btrim(t.payment_method), '')), 'NONE')
      into v_existing_opening, v_existing_opening_method
      from public.wallet_transactions t
      where t.member_uuid = v_member.id
        and t.transaction_type = 'OPENING_CREDIT'
      order by t.created_at asc
      limit 1;

      if not found then
        v_existing_opening := 0;
        v_existing_opening_method := 'NONE';
      end if;

      if v_member.normalized_full_name <> lower(v_full_name)
         or v_member.normalized_mobile_number <> v_mobile
         or coalesce(v_member.normalized_gamer_tag, '') <> coalesce(lower(v_gamer_tag), '')
         or coalesce(lower(btrim(v_member.email)), '') <> coalesce(lower(v_email), '')
         or v_member.avatar_source <> v_avatar_source
         or coalesce(v_member.avatar_storage_path, '') <> coalesce(v_avatar_path, '')
         or coalesce(v_member.avatar_library_key, '') <> coalesce(v_avatar_lib_key, '')
         or v_existing_opening <> v_opening_inr
         or (v_opening_inr > 0 and v_existing_opening_method <> v_opening_method) then
        raise exception 'Idempotency key has already been used with different registration details.' using errcode = '23505';
      end if;
    end if;

    select * into v_wallet from public.member_wallets where member_uuid = v_member.id;
    return jsonb_build_object(
      'ok', true,
      'replayed', true,
      'member', public.rd_wallet_member_to_json(v_member, v_wallet, 7),
      'walletId', v_wallet.id
    );
  end if;

  if length(v_full_name) < 2 or length(v_full_name) > 100 then
    raise exception 'Full name must be between 2 and 100 characters.' using errcode = '22023';
  end if;
  if length(v_mobile) < 10 or length(v_mobile) > 15 then
    raise exception 'A valid mobile number (10-15 digits) is required.' using errcode = '22023';
  end if;
  if v_duration is null or v_duration not in (1, 3, 6, 12) then
    raise exception 'Membership duration must be 1, 3, 6, or 12 months.' using errcode = '22023';
  end if;

  if v_opening_inr < 0 or v_opening_inr > 50000 then
    raise exception 'Opening balance must be between 0 and 50000.' using errcode = '22023';
  end if;
  if v_opening_inr > 0 and v_opening_method not in ('CASH', 'UPI') then
    raise exception 'Opening payment method must be CASH or UPI.' using errcode = '22023';
  end if;

  if v_avatar_source not in ('UPLOAD', 'LIBRARY', 'INITIALS') then
    raise exception 'Invalid avatar source.' using errcode = '22023';
  end if;
  if v_avatar_path is not null and (v_avatar_path ~ '\.\.' or v_avatar_path ~ '^(blob|data|javascript|vbscript):') then
    raise exception 'Invalid avatar storage path.' using errcode = '22023';
  end if;

  v_member_code := 'RD-' || lpad(nextval('public.rd_wallet_member_id_seq')::text, 6, '0');
  v_theme := v_themes[(nextval('public.rd_wallet_card_theme_seq') % array_length(v_themes, 1)) + 1];

  insert into public.wallet_members (
    member_id, full_name, gamer_tag, mobile_number, email,
    avatar_source, avatar_storage_path, avatar_library_key,
    card_theme, membership_status, membership_start_at, membership_duration_months, expires_at,
    registration_idempotency_key, registration_payload_hash, registration_fingerprint,
    created_by, updated_by
  )
  values (
    v_member_code, v_full_name, v_gamer_tag, v_mobile, v_email,
    v_avatar_source,
    case when v_avatar_source = 'UPLOAD' then v_avatar_path else null end,
    case when v_avatar_source = 'LIBRARY' then v_avatar_lib_key else null end,
    v_theme, 'ACTIVE', now(), v_duration, now() + make_interval(months => v_duration),
    v_idem, v_fingerprint, v_fingerprint,
    v_actor, v_actor
  )
  returning * into v_member;

  insert into public.member_wallets (member_uuid, balance_inr, wallet_status, created_by, updated_by)
  values (v_member.id, v_opening_inr, 'ACTIVE', v_actor, v_actor)
  returning * into v_wallet;

  if v_opening_inr > 0 then
    insert into public.wallet_transactions (
      wallet_id, member_uuid, transaction_type, direction,
      amount_inr, previous_balance_inr, resulting_balance_inr,
      source_type, source_id,
      payment_method, payment_reference, idempotency_key,
      actor_uid, notes
    )
    values (
      v_wallet.id, v_member.id, 'OPENING_CREDIT', 'CREDIT',
      v_opening_inr, 0, v_opening_inr,
      'REGISTRATION', v_member.id::text,
      v_opening_method, null, 'reg_opening:' || v_idem,
      v_actor, 'Opening wallet balance at registration'
    );
  end if;

  insert into public.wallet_member_audit (
    member_uuid, event_type, actor_uid, before_state, after_state, reason
  )
  values (
    v_member.id,
    'MEMBER_CREATED',
    v_actor,
    '{}'::jsonb,
    jsonb_build_object(
      'membershipStatus', 'ACTIVE',
      'validityMonths', v_duration,
      'expiresAt', v_member.expires_at,
      'openingBalanceInr', v_opening_inr,
      'openingPaymentMethod', case when v_opening_inr > 0 then v_opening_method else null end,
      'registrationFingerprint', v_fingerprint
    ),
    case
      when v_opening_inr > 0 then 'Staff registration with ₹' || v_opening_inr::text || ' opening balance (' || v_opening_method || ')'
      else 'Staff registration (₹0 initial balance)'
    end
  );

  return jsonb_build_object(
    'ok', true,
    'replayed', false,
    'member', public.rd_wallet_member_to_json(v_member, v_wallet, 7),
    'walletId', v_wallet.id
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.rd_update_wallet_member_profile(p_member_id text, p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor text := public.rd_pos_require_admin();
  v_key text := btrim(coalesce(p_member_id, ''));
  v_full_name text;
  v_phone text;
  v_email text;
  v_gamer_tag text;
  v_has_avatar boolean;
  v_avatar_src text;
  v_avatar_path text;
  v_avatar_lib text;
  v_member public.wallet_members;
  v_wallet public.member_wallets;
  v_prev_name text;
  v_prev_phone text;
  v_shared_count integer := 1;
begin
  if v_key = '' then
    raise exception 'Member ID is required.' using errcode = '22023';
  end if;
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Profile update payload object is required.' using errcode = '22023';
  end if;

  v_full_name := btrim(regexp_replace(coalesce(p_payload->>'fullName', ''), '\s+', ' ', 'g'));
  if length(v_full_name) < 2 or length(v_full_name) > 100 then
    raise exception 'Full name must be between 2 and 100 characters.' using errcode = '22023';
  end if;

  v_phone := regexp_replace(coalesce(p_payload->>'phone', p_payload->>'mobileNumber', ''), '[^0-9]', '', 'g');
  if length(v_phone) < 10 or length(v_phone) > 15 then
    raise exception 'A valid mobile number (10 to 15 digits) is required.' using errcode = '22023';
  end if;

  v_email := nullif(btrim(coalesce(p_payload->>'email', '')), '');
  if v_email is not null and (length(v_email) > 160 or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$') then
    raise exception 'Please enter a valid email address or leave it blank.' using errcode = '22023';
  end if;

  v_gamer_tag := nullif(btrim(regexp_replace(coalesce(p_payload->>'gamerUsername', p_payload->>'gamerTag', ''), '^@+', '')), '');
  if v_gamer_tag is not null and (length(v_gamer_tag) < 2 or length(v_gamer_tag) > 64) then
    raise exception 'Gamer username must be between 2 and 64 characters.' using errcode = '22023';
  end if;

  v_has_avatar := (p_payload ? 'avatarUrl');
  if v_has_avatar then
    select r.avatar_source, r.avatar_storage_path, r.avatar_library_key
    into v_avatar_src, v_avatar_path, v_avatar_lib
    from public.rd_wallet_resolve_avatar_ref(p_payload->>'avatarUrl') r;
  end if;

  select * into v_member
  from public.wallet_members
  where id::text = v_key or lower(member_id) = lower(v_key)
  limit 1
  for update;

  if not found then
    raise exception 'Member card not found.' using errcode = 'P0002';
  end if;

  v_prev_name := v_member.full_name;
  v_prev_phone := v_member.mobile_number;

  update public.wallet_members
  set
    full_name = v_full_name,
    mobile_number = v_phone,
    email = v_email,
    gamer_tag = v_gamer_tag,
    avatar_source = case when v_has_avatar then v_avatar_src else avatar_source end,
    avatar_storage_path = case when v_has_avatar then v_avatar_path else avatar_storage_path end,
    avatar_library_key = case when v_has_avatar then v_avatar_lib else avatar_library_key end,
    updated_by = v_actor,
    updated_at = now()
  where id = v_member.id
  returning * into v_member;

  select * into v_wallet
  from public.member_wallets
  where member_uuid = v_member.id;

  select greatest(1, count(*)::integer)
  into v_shared_count
  from public.wallet_members sib
  where sib.normalized_mobile_number = v_member.normalized_mobile_number;

  insert into public.wallet_member_audit (
    member_uuid, event_type, actor_uid, before_state, after_state, reason
  )
  values (
    v_member.id,
    'MEMBER_PROFILE_UPDATED',
    v_actor,
    jsonb_build_object(
      'membershipStatus', v_member.membership_status,
      'fullName', v_prev_name,
      'mobileNumber', v_prev_phone
    ),
    jsonb_build_object(
      'membershipStatus', v_member.membership_status,
      'fullName', v_member.full_name,
      'mobileNumber', v_member.mobile_number
    ),
    'Staff edited member details'
  );

  return jsonb_build_object(
    'ok', true,
    'replayed', false,
    'member', public.rd_wallet_member_to_json(v_member, v_wallet, 7) || jsonb_build_object('sharedPhoneCardCount', v_shared_count)
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.rd_update_wallet_member_avatar(p_member_id text, p_avatar_url text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor text := public.rd_pos_require_admin();
  v_key text := btrim(coalesce(p_member_id, ''));
  v_avatar_src text;
  v_avatar_path text;
  v_avatar_lib text;
  v_member public.wallet_members;
  v_wallet public.member_wallets;
  v_prev_source text;
begin
  if v_key = '' then
    raise exception 'Member ID is required.' using errcode = '22023';
  end if;

  select r.avatar_source, r.avatar_storage_path, r.avatar_library_key
  into v_avatar_src, v_avatar_path, v_avatar_lib
  from public.rd_wallet_resolve_avatar_ref(p_avatar_url) r;

  select * into v_member
  from public.wallet_members
  where id::text = v_key or lower(member_id) = lower(v_key)
  limit 1
  for update;

  if not found then
    raise exception 'Member card not found.' using errcode = 'P0002';
  end if;

  v_prev_source := v_member.avatar_source;

  update public.wallet_members
  set
    avatar_source = v_avatar_src,
    avatar_storage_path = v_avatar_path,
    avatar_library_key = v_avatar_lib,
    updated_by = v_actor,
    updated_at = now()
  where id = v_member.id
  returning * into v_member;

  select * into v_wallet
  from public.member_wallets
  where member_uuid = v_member.id;

  insert into public.wallet_member_audit (
    member_uuid, event_type, actor_uid, before_state, after_state, reason
  )
  values (
    v_member.id,
    'MEMBER_AVATAR_UPDATED',
    v_actor,
    jsonb_build_object('membershipStatus', v_member.membership_status, 'avatarSource', v_prev_source),
    jsonb_build_object('membershipStatus', v_member.membership_status, 'avatarSource', v_avatar_src),
    'Profile avatar updated by staff'
  );

  return jsonb_build_object(
    'ok', true,
    'replayed', false,
    'member', public.rd_wallet_member_to_json(v_member, v_wallet, 7)
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.rd_update_wallet_member_status(p_member_id text, p_action text, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor text := public.rd_pos_require_admin();
  v_key text := btrim(coalesce(p_member_id, ''));
  v_action text := upper(btrim(coalesce(p_action, '')));
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_now timestamptz := now();
  v_member public.wallet_members;
  v_wallet public.member_wallets;
  v_prev_status text;
  v_prev_balance bigint;
  v_themes text[] := array['lavender','sage','soft_rose','powder_blue','warm_pearl','muted_apricot','deep_plum','soft_mint'];
  v_next_theme text;
  v_expiry_result jsonb;
begin
  if v_key = '' then
    raise exception 'Member identifier is required.' using errcode = '22023';
  end if;
  if v_action not in ('BLOCK', 'RESTORE', 'DEACTIVATE', 'EXPIRE', 'ARCHIVE', 'REPLACE_CARD') then
    raise exception 'Invalid membership status action.' using errcode = '22023';
  end if;

  -- Strict canonical lock order: wallet_members -> member_wallets
  select * into v_member
  from public.wallet_members
  where id::text = v_key or lower(member_id) = lower(v_key)
  limit 1
  for update;

  if not found then
    raise exception 'Member card not found.' using errcode = 'P0002';
  end if;

  select * into v_wallet
  from public.member_wallets
  where member_uuid = v_member.id
  for update;

  if not found then
    raise exception 'Member wallet account not found.' using errcode = 'P0002';
  end if;

  v_prev_status := v_member.membership_status;
  v_prev_balance := v_wallet.balance_inr;

  if v_action = 'BLOCK' then
    if v_member.expires_at <= v_now then
      -- If already past expiry, lock remaining balance permanently before/while applying BLOCKED hold.
      perform public.rd_wallet_apply_expiry_if_due(
        v_member.id,
        v_actor,
        coalesce(v_reason, 'Expired balance permanently locked when blocked past expiry.'),
        false
      );
      select * into v_member from public.wallet_members where id = v_member.id for update;
      select * into v_wallet from public.member_wallets where member_uuid = v_member.id for update;
    end if;

    update public.wallet_members
    set membership_status = 'BLOCKED', updated_by = v_actor, updated_at = v_now
    where id = v_member.id
    returning * into v_member;

    update public.member_wallets
    set wallet_status = 'FROZEN', updated_at = v_now
    where id = v_wallet.id
    returning * into v_wallet;

    insert into public.wallet_member_audit (
      member_uuid, event_type, actor_uid, before_state, after_state, reason
    )
    values (
      v_member.id,
      'MEMBER_STATUS_CHANGED',
      v_actor,
      jsonb_build_object('membershipStatus', v_prev_status, 'balanceInr', v_prev_balance),
      jsonb_build_object('membershipStatus', 'BLOCKED', 'preservedBalanceInr', v_wallet.balance_inr),
      coalesce(v_reason, 'Member card blocked by staff')
    );

  elsif v_action = 'RESTORE' then
    if v_member.expires_at <= v_now then
      v_expiry_result := public.rd_wallet_apply_expiry_if_due(
        v_member.id,
        v_actor,
        coalesce(v_reason, 'Membership expired while blocked or archived; remaining balance permanently locked.'),
        true
      );
      return jsonb_build_object(
        'ok', true,
        'replayed', false,
        'member', v_expiry_result->'member',
        'expiredLocked', true
      );
    end if;

    update public.wallet_members
    set membership_status = 'ACTIVE', updated_by = v_actor, updated_at = v_now
    where id = v_member.id
    returning * into v_member;

    update public.member_wallets
    set wallet_status = 'ACTIVE', updated_at = v_now
    where id = v_wallet.id
    returning * into v_wallet;

    insert into public.wallet_member_audit (
      member_uuid, event_type, actor_uid, before_state, after_state, reason
    )
    values (
      v_member.id,
      'MEMBER_STATUS_CHANGED',
      v_actor,
      jsonb_build_object('membershipStatus', v_prev_status, 'balanceInr', v_prev_balance),
      jsonb_build_object('membershipStatus', 'ACTIVE', 'balanceInr', v_wallet.balance_inr),
      coalesce(v_reason, 'Member card restored to active by staff')
    );

  elsif v_action in ('DEACTIVATE', 'EXPIRE') then
    v_expiry_result := public.rd_wallet_apply_expiry_if_due(
      v_member.id,
      v_actor,
      coalesce(v_reason, 'Membership expired by staff; remaining wallet balance permanently locked.'),
      true
    );
    return jsonb_build_object(
      'ok', true,
      'replayed', false,
      'member', v_expiry_result->'member',
      'lockedAmountInr', v_expiry_result->'lockedAmountInr'
    );

  elsif v_action = 'ARCHIVE' then
    if v_member.expires_at <= v_now and v_wallet.balance_inr > 0 then
      perform public.rd_wallet_apply_expiry_if_due(
        v_member.id,
        v_actor,
        'Expired balance permanently locked prior to archival.',
        false
      );
      select * into v_member from public.wallet_members where id = v_member.id for update;
      select * into v_wallet from public.member_wallets where member_uuid = v_member.id for update;
    end if;

    update public.wallet_members
    set membership_status = 'ARCHIVED', updated_by = v_actor, updated_at = v_now
    where id = v_member.id
    returning * into v_member;

    update public.member_wallets
    set wallet_status = 'CLOSED', updated_at = v_now
    where id = v_wallet.id
    returning * into v_wallet;

    insert into public.wallet_member_audit (
      member_uuid, event_type, actor_uid, before_state, after_state, reason
    )
    values (
      v_member.id,
      'MEMBER_STATUS_CHANGED',
      v_actor,
      jsonb_build_object('membershipStatus', v_prev_status, 'balanceInr', v_prev_balance),
      jsonb_build_object('membershipStatus', 'ARCHIVED', 'balanceInr', v_wallet.balance_inr),
      coalesce(v_reason, 'Member card archived by staff')
    );

  elsif v_action = 'REPLACE_CARD' then
    v_next_theme := v_themes[(nextval('public.rd_wallet_card_theme_seq') % array_length(v_themes, 1)) + 1];
    if v_next_theme = v_member.card_theme then
      v_next_theme := v_themes[(nextval('public.rd_wallet_card_theme_seq') % array_length(v_themes, 1)) + 1];
    end if;

    update public.wallet_members
    set card_theme = v_next_theme, updated_by = v_actor, updated_at = v_now
    where id = v_member.id
    returning * into v_member;

    insert into public.wallet_member_audit (
      member_uuid, event_type, actor_uid, before_state, after_state, reason
    )
    values (
      v_member.id,
      'CARD_REPLACED',
      v_actor,
      jsonb_build_object('membershipStatus', v_prev_status),
      jsonb_build_object('membershipStatus', v_member.membership_status, 'newCardTheme', v_next_theme),
      coalesce(v_reason, 'Card theme replaced by staff')
    );
  end if;

  return jsonb_build_object(
    'ok', true,
    'replayed', false,
    'member', public.rd_wallet_member_to_json(v_member, v_wallet, 7)
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.rd_reactivate_wallet_member(p_member_id text, p_validity_months integer, p_idempotency_key text DEFAULT NULL::text, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor text := public.rd_pos_require_admin();
  v_key text := btrim(coalesce(p_member_id, ''));
  v_months integer := coalesce(p_validity_months, 0);
  v_idem text := btrim(coalesce(p_idempotency_key, ''));
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_now timestamptz := now();
  v_existing_audit public.wallet_member_audit;
  v_member public.wallet_members;
  v_wallet public.member_wallets;
  v_prev_status text;
  v_prev_expires_at timestamptz;
  v_prev_balance bigint;
  v_new_expiry timestamptz;
begin
  if v_key = '' then
    raise exception 'Member identifier is required.' using errcode = '22023';
  end if;
  if v_months not in (1, 3, 6, 12) then
    raise exception 'Validity months must be 1, 3, 6, or 12.' using errcode = '22023';
  end if;
  if v_idem = '' then
    raise exception 'Idempotency key is required.' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('rd_wallet_renew:' || v_idem, 0));

  select * into v_member
  from public.wallet_members
  where id::text = v_key or lower(member_id) = lower(v_key)
  limit 1
  for update;

  if not found then
    raise exception 'Member card not found.' using errcode = 'P0002';
  end if;

  select * into v_existing_audit
  from public.wallet_member_audit
  where idempotency_key = v_idem;

  if found then
    if v_existing_audit.event_type <> 'MEMBER_REACTIVATED'
       or v_existing_audit.member_uuid <> v_member.id
       or coalesce(nullif(v_existing_audit.after_state->>'validityMonths', ''), '-1')::integer <> v_months then
      raise exception 'Renewal idempotency key has already been used with different renewal details.' using errcode = '23505';
    end if;
    select * into v_wallet from public.member_wallets where member_uuid = v_member.id for update;
    return jsonb_build_object(
      'ok', true,
      'replayed', true,
      'member', public.rd_wallet_member_to_json(v_member, v_wallet, 7)
    );
  end if;

  if v_member.membership_status = 'BLOCKED' then
    raise exception 'Cannot renew a blocked membership pass. Restore it first.' using errcode = '42501';
  end if;

  v_prev_status := v_member.membership_status;
  v_prev_expires_at := v_member.expires_at;

  -- Lock any remaining expired balance permanently BEFORE extending validity.
  perform public.rd_wallet_apply_expiry_if_due(
    v_member.id,
    v_actor,
    'Expired balance permanently locked before renewal.',
    false
  );

  select * into v_member from public.wallet_members where id = v_member.id for update;
  select * into v_wallet from public.member_wallets where member_uuid = v_member.id for update;

  v_prev_balance := v_wallet.balance_inr;
  v_new_expiry := greatest(v_now, v_member.expires_at) + make_interval(months => v_months);

  update public.wallet_members
  set
    membership_status = 'ACTIVE',
    expires_at = v_new_expiry,
    updated_by = v_actor,
    updated_at = v_now
  where id = v_member.id
  returning * into v_member;

  -- Renewed wallet is activated at its current spendable balance (0 if it had expired).
  -- expired_locked_amount_inr is intentionally NEVER restored.
  update public.member_wallets
  set wallet_status = 'ACTIVE', updated_at = v_now
  where id = v_wallet.id
  returning * into v_wallet;

  insert into public.wallet_member_audit (
    member_uuid, event_type, actor_uid, before_state, after_state, idempotency_key, reason
  )
  values (
    v_member.id,
    'MEMBER_REACTIVATED',
    v_actor,
    jsonb_build_object(
      'membershipStatus', v_prev_status,
      'expiresAt', v_prev_expires_at,
      'balanceInr', v_prev_balance,
      'expiredLockedAmountInr', v_wallet.expired_locked_amount_inr
    ),
    jsonb_build_object(
      'membershipStatus', 'ACTIVE',
      'validityMonths', v_months,
      'previousExpiresAt', v_prev_expires_at,
      'newExpiresAt', v_new_expiry,
      'spendableBalanceInr', v_wallet.balance_inr,
      'expiredLockedAmountInr', v_wallet.expired_locked_amount_inr
    ),
    v_idem,
    coalesce(v_reason, 'Staff membership renewal (expired balance not restored)')
  );

  return jsonb_build_object(
    'ok', true,
    'replayed', false,
    'member', public.rd_wallet_member_to_json(v_member, v_wallet, 7)
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.rd_deduct_wallet_member(p_member_id text, p_amount_inr bigint, p_reason text, p_bill_total_inr bigint DEFAULT NULL::bigint, p_idempotency_key text DEFAULT NULL::text, p_notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor text := public.rd_pos_require_admin();
  v_key text := btrim(coalesce(p_member_id, ''));
  v_reason text := upper(btrim(coalesce(p_reason, '')));
  v_idem text := btrim(coalesce(p_idempotency_key, ''));
  v_notes text := nullif(btrim(coalesce(p_notes, '')), '');
  v_now timestamptz := now();
  v_existing public.wallet_transactions;
  v_member public.wallet_members;
  v_wallet public.member_wallets;
  v_prev_balance bigint;
  v_new_balance bigint;
  v_tx public.wallet_transactions;
begin
  if v_key = '' then
    raise exception 'Member identifier is required.' using errcode = '22023';
  end if;
  if p_amount_inr is null or p_amount_inr < 1 or p_amount_inr > 50000 then
    raise exception 'Deduction amount must be a whole rupee amount between 1 and 50000.' using errcode = '22023';
  end if;
  if v_reason not in ('SESSION', 'POS_BILL', 'FOOD_ORDER') then
    raise exception 'Deduction reason must be SESSION, POS_BILL, or FOOD_ORDER.' using errcode = '22023';
  end if;
  if v_idem = '' then
    raise exception 'Idempotency key is required.' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('rd_wallet_idem:' || v_idem, 0));

  -- Lock order: wallet_members FOR UPDATE first, then inspect idempotency, then member_wallets FOR UPDATE.
  select * into v_member
  from public.wallet_members
  where id::text = v_key or lower(member_id) = lower(v_key)
  limit 1
  for update;

  if not found then
    raise exception 'Member card not found.' using errcode = 'P0002';
  end if;

  select * into v_existing
  from public.wallet_transactions
  where idempotency_key = v_idem;

  if found then
    if v_existing.member_uuid <> v_member.id
       or v_existing.transaction_type <> 'BILL_DEBIT'
       or v_existing.amount_inr <> p_amount_inr
       or coalesce(v_existing.source_type, '') <> v_reason then
      raise exception 'Idempotency key has already been used with different deduction details.' using errcode = '23505';
    end if;
    select * into v_wallet from public.member_wallets where member_uuid = v_member.id;
    return jsonb_build_object(
      'ok', true,
      'replayed', true,
      'member', public.rd_wallet_member_to_json(v_member, v_wallet, 7),
      'transaction', public.rd_wallet_tx_to_json(v_existing, v_member)
    );
  end if;

  if v_member.membership_status = 'EXPIRED' or (v_member.membership_status = 'ACTIVE' and v_member.expires_at <= v_now) then
    raise exception 'Cannot deduct from an expired membership pass. Expired wallet balance is permanently locked.' using errcode = '42501';
  end if;
  if v_member.membership_status in ('BLOCKED', 'ARCHIVED') then
    raise exception 'Cannot deduct from a blocked or archived member pass.' using errcode = '42501';
  end if;

  select * into v_wallet
  from public.member_wallets
  where member_uuid = v_member.id
  for update;

  if not found or v_wallet.wallet_status <> 'ACTIVE' then
    raise exception 'Member wallet is not active.' using errcode = '42501';
  end if;

  v_prev_balance := v_wallet.balance_inr;
  if p_amount_inr > v_prev_balance then
    raise exception 'Insufficient wallet balance for this deduction.' using errcode = '22023';
  end if;

  v_new_balance := v_prev_balance - p_amount_inr;

  update public.member_wallets
  set balance_inr = v_new_balance, updated_at = v_now
  where id = v_wallet.id
  returning * into v_wallet;

  insert into public.wallet_transactions (
    wallet_id, member_uuid, transaction_type, direction,
    amount_inr, previous_balance_inr, resulting_balance_inr,
    source_type, source_id,
    payment_method, payment_reference, idempotency_key,
    actor_uid, notes
  )
  values (
    v_wallet.id, v_member.id, 'BILL_DEBIT', 'DEBIT',
    p_amount_inr, v_prev_balance, v_new_balance,
    v_reason, null,
    'WALLET', null, v_idem,
    v_actor, coalesce(v_notes, v_reason || ' deduction by staff')
  )
  returning * into v_tx;

  insert into public.wallet_member_audit (
    member_uuid, event_type, actor_uid, before_state, after_state, reason
  )
  values (
    v_member.id,
    'WALLET_DEDUCTION',
    v_actor,
    jsonb_build_object('balanceInr', v_prev_balance),
    jsonb_build_object(
      'transactionId', v_tx.id,
      'transactionType', 'BILL_DEBIT',
      'sourceType', v_reason,
      'amountInr', p_amount_inr,
      'billTotalInr', p_bill_total_inr,
      'previousBalanceInr', v_prev_balance,
      'balanceInr', v_new_balance,
      'resultingBalanceInr', v_new_balance
    ),
    coalesce(v_notes, 'Staff wallet deduction (' || v_reason || ')')
  );

  return jsonb_build_object(
    'ok', true,
    'replayed', false,
    'member', public.rd_wallet_member_to_json(v_member, v_wallet, 7),
    'transaction', public.rd_wallet_tx_to_json(v_tx, v_member)
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.rd_wallet_manual_debit(p_member_id text, p_amount_inr bigint, p_reason text, p_idempotency_key text, p_notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor text := public.rd_pos_require_admin();
  v_key text := btrim(coalesce(p_member_id, ''));
  v_reason text := btrim(regexp_replace(coalesce(p_reason, ''), '\s+', ' ', 'g'));
  v_idem text := btrim(coalesce(p_idempotency_key, ''));
  v_notes text := nullif(btrim(coalesce(p_notes, '')), '');
  v_stored_note text;
  v_now timestamptz := now();
  v_existing public.wallet_transactions;
  v_member public.wallet_members;
  v_wallet public.member_wallets;
  v_prev_balance bigint;
  v_new_balance bigint;
  v_tx public.wallet_transactions;
begin
  if v_key = '' then
    raise exception 'Member identifier is required.' using errcode = '22023';
  end if;
  if p_amount_inr is null or p_amount_inr < 1 or p_amount_inr > 50000 then
    raise exception 'Manual debit amount must be a whole rupee amount between 1 and 50000.' using errcode = '22023';
  end if;
  if char_length(v_reason) < 3 or char_length(v_reason) > 120 then
    raise exception 'Adjustment reason must be between 3 and 120 characters.' using errcode = '22023';
  end if;
  if v_idem = '' then
    raise exception 'Idempotency key is required.' using errcode = '22023';
  end if;

  if v_notes is not null and char_length(v_notes) > 200 then
    raise exception 'Adjustment notes must be 200 characters or fewer.' using errcode = '22023';
  end if;

  v_stored_note := case
    when v_notes is not null then v_reason || ' — ' || v_notes
    else v_reason
  end;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('rd_wallet_idem:' || v_idem, 0));

  -- Strict lock order: wallet_members -> member_wallets
  select * into v_member
  from public.wallet_members
  where id::text = v_key or lower(member_id) = lower(v_key)
  limit 1
  for update;

  if not found then
    raise exception 'Member card not found.' using errcode = 'P0002';
  end if;

  select * into v_existing
  from public.wallet_transactions
  where idempotency_key = v_idem;

  if found then
    if v_existing.member_uuid <> v_member.id
       or v_existing.transaction_type <> 'MANUAL_ADJUSTMENT'
       or v_existing.direction <> 'DEBIT'
       or coalesce(v_existing.payment_method, '') <> 'ADJUSTMENT'
       or v_existing.amount_inr <> p_amount_inr
       or coalesce(v_existing.notes, '') <> v_stored_note then
      raise exception 'Idempotency key has already been used with different manual adjustment details.' using errcode = '23505';
    end if;

    select * into v_wallet from public.member_wallets where member_uuid = v_member.id;

    return jsonb_build_object(
      'ok', true,
      'replayed', true,
      'member', public.rd_wallet_member_to_json(v_member, v_wallet, 7),
      'transaction', public.rd_wallet_tx_to_json(v_existing, v_member)
    );
  end if;

  if v_member.membership_status = 'EXPIRED'
     or (v_member.membership_status = 'ACTIVE' and v_member.expires_at <= v_now) then
    raise exception 'Cannot deduct from an expired membership pass. Expired wallet balance is permanently locked.' using errcode = '42501';
  end if;
  if v_member.membership_status in ('BLOCKED', 'ARCHIVED') then
    raise exception 'Cannot deduct from a blocked or archived member pass.' using errcode = '42501';
  end if;

  select * into v_wallet
  from public.member_wallets
  where member_uuid = v_member.id
  for update;

  if not found then
    raise exception 'Member wallet account not found.' using errcode = 'P0002';
  end if;
  if v_wallet.wallet_status <> 'ACTIVE' then
    raise exception 'Member wallet is frozen or closed and cannot be debited.' using errcode = '42501';
  end if;

  v_prev_balance := v_wallet.balance_inr;
  if p_amount_inr > v_prev_balance then
    raise exception 'Insufficient wallet balance for this manual adjustment.' using errcode = '22023';
  end if;

  v_new_balance := v_prev_balance - p_amount_inr;

  update public.member_wallets
  set balance_inr = v_new_balance, updated_at = v_now
  where id = v_wallet.id
  returning * into v_wallet;

  insert into public.wallet_transactions (
    wallet_id, member_uuid, transaction_type, direction,
    amount_inr, previous_balance_inr, resulting_balance_inr,
    source_type, source_id,
    payment_method, payment_reference, idempotency_key,
    actor_uid, notes
  )
  values (
    v_wallet.id, v_member.id, 'MANUAL_ADJUSTMENT', 'DEBIT',
    p_amount_inr, v_prev_balance, v_new_balance,
    'MANUAL_ADJUSTMENT', null,
    'ADJUSTMENT', null, v_idem,
    v_actor, v_stored_note
  )
  returning * into v_tx;

  insert into public.wallet_member_audit (
    member_uuid, event_type, actor_uid, before_state, after_state, idempotency_key, reason
  )
  values (
    v_member.id,
    'WALLET_DEDUCTION',
    v_actor,
    jsonb_build_object('balanceInr', v_prev_balance),
    jsonb_build_object(
      'transactionId', v_tx.id,
      'transactionType', 'MANUAL_ADJUSTMENT',
      'direction', 'DEBIT',
      'paymentMethod', 'ADJUSTMENT',
      'sourceType', 'MANUAL_ADJUSTMENT',
      'amountInr', p_amount_inr,
      'previousBalanceInr', v_prev_balance,
      'balanceInr', v_new_balance,
      'resultingBalanceInr', v_new_balance,
      'reason', v_reason
    ),
    'manual_debit:' || v_idem,
    v_stored_note
  );

  return jsonb_build_object(
    'ok', true,
    'replayed', false,
    'member', public.rd_wallet_member_to_json(v_member, v_wallet, 7),
    'transaction', public.rd_wallet_tx_to_json(v_tx, v_member)
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.rd_wallet_record_topup(p_member_uuid uuid, p_amount_inr bigint, p_payment_method text, p_payment_reference text DEFAULT NULL::text, p_idempotency_key text DEFAULT NULL::text, p_notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor text := public.rd_pos_require_admin();
  v_method text := upper(btrim(coalesce(p_payment_method, '')));
  v_ref text := nullif(btrim(coalesce(p_payment_reference, '')), '');
  v_idem text := btrim(coalesce(p_idempotency_key, ''));
  v_notes text := nullif(btrim(coalesce(p_notes, '')), '');
  v_now timestamptz := now();
  v_existing public.wallet_transactions;
  v_member public.wallet_members;
  v_wallet public.member_wallets;
  v_prev_balance bigint;
  v_new_balance bigint;
  v_tx public.wallet_transactions;
  v_constraint text;
begin
  if p_member_uuid is null then
    raise exception 'Member UUID is required.' using errcode = '22023';
  end if;
  if p_amount_inr is null or p_amount_inr < 1 or p_amount_inr > 50000 then
    raise exception 'Top-up amount must be a whole rupee amount between 1 and 50000.' using errcode = '22023';
  end if;
  if v_method not in ('CASH', 'UPI') then
    raise exception 'Top-up payment method must be CASH or UPI.' using errcode = '22023';
  end if;
  if v_ref is not null and (length(v_ref) < 4 or length(v_ref) > 100) then
    raise exception 'When provided, UPI reference must be between 4 and 100 characters.' using errcode = '22023';
  end if;
  if v_idem = '' then
    raise exception 'Idempotency key is required.' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('rd_wallet_idem:' || v_idem, 0));

  select * into v_existing
  from public.wallet_transactions
  where idempotency_key = v_idem;

  if found then
    if v_existing.member_uuid <> p_member_uuid
       or v_existing.transaction_type <> 'TOP_UP'
       or coalesce(v_existing.source_type, '') <> 'MANUAL_TOP_UP'
       or v_existing.amount_inr <> p_amount_inr
       or coalesce(v_existing.payment_method, '') <> v_method
       or lower(btrim(coalesce(v_existing.payment_reference, ''))) <> coalesce(lower(v_ref), '') then
      raise exception 'Idempotency key has already been used with different payment details.' using errcode = '23505';
    end if;
    return jsonb_build_object(
      'ok', true,
      'replayed', true,
      'transactionId', v_existing.id,
      'memberUuid', v_existing.member_uuid,
      'transactionType', v_existing.transaction_type,
      'sourceType', v_existing.source_type,
      'amountInr', v_existing.amount_inr,
      'previousBalanceInr', v_existing.previous_balance_inr,
      'resultingBalanceInr', v_existing.resulting_balance_inr,
      'balanceInr', v_existing.resulting_balance_inr,
      'paymentMethod', v_existing.payment_method,
      'paymentReference', v_existing.payment_reference,
      'createdAt', v_existing.created_at
    );
  end if;

  -- Strict lock order: lock wallet_members FOR UPDATE first, then member_wallets FOR UPDATE.
  select * into v_member
  from public.wallet_members
  where id = p_member_uuid
  for update;

  if not found then
    raise exception 'Member card not found.' using errcode = 'P0002';
  end if;
  if v_member.membership_status in ('BLOCKED', 'ARCHIVED') then
    raise exception 'Cannot top up a blocked or archived member pass.' using errcode = '42501';
  end if;
  if v_member.membership_status = 'EXPIRED' or v_member.expires_at <= v_now then
    raise exception 'Cannot top up an expired membership pass. Renew it first.' using errcode = '42501';
  end if;

  select * into v_wallet
  from public.member_wallets
  where member_uuid = p_member_uuid
  for update;

  if not found then
    raise exception 'Member wallet account not found.' using errcode = 'P0002';
  end if;
  if v_wallet.wallet_status <> 'ACTIVE' then
    raise exception 'Member wallet is not active.' using errcode = '42501';
  end if;

  v_prev_balance := v_wallet.balance_inr;
  v_new_balance := v_prev_balance + p_amount_inr;

  begin
    update public.member_wallets
    set balance_inr = v_new_balance, updated_at = v_now
    where id = v_wallet.id;

    insert into public.wallet_transactions (
      wallet_id, member_uuid, transaction_type, direction,
      amount_inr, previous_balance_inr, resulting_balance_inr,
      source_type, source_id,
      payment_method, payment_reference, idempotency_key,
      actor_uid, notes
    )
    values (
      v_wallet.id, p_member_uuid, 'TOP_UP', 'CREDIT',
      p_amount_inr, v_prev_balance, v_new_balance,
      'MANUAL_TOP_UP', null,
      v_method, v_ref, v_idem,
      v_actor, v_notes
    )
    returning * into v_tx;
  exception when unique_violation then
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint = 'uq_wallet_manual_upi_reference' or v_constraint like '%upi%ref%' then
      raise exception 'This UPI transaction reference has already been used for another top-up.' using errcode = '23505';
    end if;
    raise exception 'Idempotency key has already been used for another wallet transaction.' using errcode = '23505';
  end;

  insert into public.wallet_member_audit (
    member_uuid, event_type, actor_uid, before_state, after_state, reason
  )
  values (
    p_member_uuid,
    'WALLET_TOPUP',
    v_actor,
    jsonb_build_object('balanceInr', v_prev_balance),
    jsonb_build_object(
      'transactionId', v_tx.id,
      'transactionType', 'TOP_UP',
      'sourceType', 'MANUAL_TOP_UP',
      'amountInr', p_amount_inr,
      'paymentMethod', v_method,
      'paymentReference', v_ref,
      'previousBalanceInr', v_prev_balance,
      'balanceInr', v_new_balance,
      'resultingBalanceInr', v_new_balance
    ),
    coalesce(v_notes, 'Staff-confirmed ' || v_method || ' top-up')
  );

  return jsonb_build_object(
    'ok', true,
    'replayed', false,
    'transactionId', v_tx.id,
    'memberUuid', v_tx.member_uuid,
    'transactionType', v_tx.transaction_type,
    'sourceType', v_tx.source_type,
    'amountInr', v_tx.amount_inr,
    'previousBalanceInr', v_tx.previous_balance_inr,
    'resultingBalanceInr', v_tx.resulting_balance_inr,
    'balanceInr', v_tx.resulting_balance_inr,
    'paymentMethod', v_tx.payment_method,
    'paymentReference', v_tx.payment_reference,
    'createdAt', v_tx.created_at
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.rd_link_record_wallet_member(p_record_type text, p_record_id text, p_member_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor text := public.rd_pos_require_admin();
  v_now timestamptz := pg_catalog.now();
  v_rec_type text := upper(btrim(coalesce(p_record_type, '')));
  v_rec_id text := btrim(coalesce(p_record_id, ''));
  v_member_key text := btrim(coalesce(p_member_id, ''));
  v_member public.wallet_members%rowtype;
  v_wallet public.member_wallets%rowtype;
  v_session public.sessions%rowtype;
  v_booking public.bookings%rowtype;
  v_bill public.pos_bills%rowtype;
  v_cluster_session_ids text[] := array[]::text[];
  v_cluster_booking_ids text[] := array[]::text[];
  v_conflict_member_uuid uuid;
  v_conflict_member_code text;
  v_linked_sessions integer := 0;
  v_linked_bookings integer := 0;
  v_linked_session_bills integer := 0;
  v_newly_linked_count integer := 0;
  v_row_count integer := 0;
begin
  if v_rec_type not in ('SESSION', 'BOOKING', 'POS_BILL') then
    raise exception 'Unsupported recordType "%". Expected SESSION, BOOKING, or POS_BILL.', v_rec_type
      using errcode = '22023';
  end if;
  if v_rec_id = '' then
    raise exception 'recordId is required.' using errcode = '22023';
  end if;
  if v_member_key = '' then
    raise exception 'memberId is required.' using errcode = '22023';
  end if;

  select * into v_member
  from public.wallet_members
  where id::text = v_member_key or lower(member_id) = lower(v_member_key)
  limit 1;

  if not found then
    raise exception 'Digital member not found.' using errcode = 'P0002';
  end if;

  if v_member.membership_status in ('BLOCKED', 'ARCHIVED') then
    raise exception 'Cannot link records to a % membership pass.', lower(v_member.membership_status)
      using errcode = '42501';
  end if;
  if v_member.membership_status = 'EXPIRED' or v_member.expires_at <= v_now then
    raise exception 'Cannot link records to an expired membership pass.'
      using errcode = '42501';
  end if;

  select * into v_wallet
  from public.member_wallets
  where member_uuid = v_member.id;

  if v_rec_type = 'POS_BILL' then
    select * into v_bill
    from public.pos_bills
    where id::text = v_rec_id or upper(bill_number) = upper(v_rec_id)
    limit 1
    for update;

    if not found then
      raise exception 'POS bill "%" not found.', v_rec_id using errcode = 'P0002';
    end if;

    if v_bill.wallet_member_uuid is not null and v_bill.wallet_member_uuid <> v_member.id then
      select member_id into v_conflict_member_code from public.wallet_members where id = v_bill.wallet_member_uuid;
      raise exception 'POS bill "%" is already linked to member %.', v_bill.bill_number, coalesce(v_conflict_member_code, v_bill.wallet_member_uuid::text)
        using errcode = '23505';
    end if;

    -- Also reject if bill already has wallet_transactions pointing to another member
    select wt.member_uuid into v_conflict_member_uuid
    from public.wallet_transactions wt
    where wt.pos_bill_id = v_bill.id
      and wt.member_uuid <> v_member.id
    limit 1;
    if found then
      select member_id into v_conflict_member_code from public.wallet_members where id = v_conflict_member_uuid;
      raise exception 'POS bill "%" has wallet ledger entries for another member (%).', v_bill.bill_number, coalesce(v_conflict_member_code, v_conflict_member_uuid::text)
        using errcode = '23505';
    end if;

    if v_bill.wallet_member_uuid is null then
      perform pg_catalog.set_config('rd_pos.allow_correction_update', 'on', true);
      update public.pos_bills
      set wallet_member_uuid = v_member.id, updated_at = v_now
      where id = v_bill.id;
      perform pg_catalog.set_config('rd_pos.allow_correction_update', 'off', true);

      insert into public.wallet_member_audit (
        member_uuid, event_type, actor_uid, before_state, after_state, reason
      )
      values (
        v_member.id,
        'RECORD_LINKED',
        v_actor,
        jsonb_build_object('recordType', 'POS_BILL', 'recordId', v_bill.id::text, 'billNumber', v_bill.bill_number, 'previousMemberUuid', null),
        jsonb_build_object('recordType', 'POS_BILL', 'recordId', v_bill.id::text, 'billNumber', v_bill.bill_number, 'memberId', v_member.id::text, 'memberCode', v_member.member_id),
        'Linked POS bill ' || v_bill.bill_number || ' to ' || v_member.member_id
      );
    end if;

    return jsonb_build_object(
      'ok', true,
      'recordType', 'POS_BILL',
      'recordId', v_bill.id::text,
      'billNumber', v_bill.bill_number,
      'member', public.rd_wallet_member_to_json(v_member, v_wallet, 7),
      'linkedSessionsCount', 0,
      'linkedBookingsCount', 0
    );
  end if;

  -- Build full transitive cluster of related bookings & sessions (root + splits + group siblings)
  if v_rec_type = 'SESSION' then
    select * into v_session from public.sessions where id = v_rec_id;
    if not found then
      raise exception 'Session "%" not found.', v_rec_id using errcode = 'P0002';
    end if;
    v_cluster_session_ids := array[v_session.id];
    if v_session.booking_id is not null then
      v_cluster_booking_ids := array[v_session.booking_id];
    end if;
  else
    select * into v_booking from public.bookings where id = v_rec_id;
    if not found then
      raise exception 'Booking "%" not found.', v_rec_id using errcode = 'P0002';
    end if;
    v_cluster_booking_ids := array[v_booking.id];
    if v_booking.session_id is not null then
      v_cluster_session_ids := array[v_booking.session_id];
    end if;
  end if;

  -- Expand cluster across origin/parent split lineage, shared booking_id, and shared group_id
  with recursive ses_cluster as (
    select s.id, s.origin_session_id, s.parent_session_id, s.booking_id, s.group_id
    from public.sessions s
    where s.id = any(v_cluster_session_ids)
       or s.booking_id = any(v_cluster_booking_ids)
       or (v_session.origin_session_id is not null and (s.id = v_session.origin_session_id or s.origin_session_id = v_session.origin_session_id))
       or (v_session.group_id is not null and s.group_id = v_session.group_id)
       or (v_booking.group_id is not null and s.group_id = v_booking.group_id)
    union
    select s2.id, s2.origin_session_id, s2.parent_session_id, s2.booking_id, s2.group_id
    from public.sessions s2
    join ses_cluster sc
      on s2.origin_session_id = sc.id
      or s2.id = sc.origin_session_id
      or s2.parent_session_id = sc.id
      or s2.id = sc.parent_session_id
      or (sc.group_id is not null and s2.group_id = sc.group_id)
      or (sc.booking_id is not null and s2.booking_id = sc.booking_id)
  )
  select array_agg(distinct id order by id asc)
  into v_cluster_session_ids
  from ses_cluster;

  with all_bk as (
    select b.id
    from public.bookings b
    where b.id = any(coalesce(v_cluster_booking_ids, array[]::text[]))
       or b.session_id = any(coalesce(v_cluster_session_ids, array[]::text[]))
       or (v_booking.group_id is not null and b.group_id = v_booking.group_id)
       or (v_session.group_id is not null and b.group_id = v_session.group_id)
  )
  select array_agg(distinct id order by id asc)
  into v_cluster_booking_ids
  from all_bk;

  -- Re-collect any sessions referenced by bookings in group
  with all_ses as (
    select id from unnest(coalesce(v_cluster_session_ids, array[]::text[])) as id
    union
    select b.session_id from public.bookings b where b.id = any(coalesce(v_cluster_booking_ids, array[]::text[])) and b.session_id is not null
    union
    select s.id from public.sessions s where s.booking_id = any(coalesce(v_cluster_booking_ids, array[]::text[]))
  )
  select array_agg(distinct id order by id asc)
  into v_cluster_session_ids
  from all_ses;

  -- Lock all bookings & sessions in deterministic order before conflict check
  if array_length(v_cluster_booking_ids, 1) is not null then
    perform 1 from public.bookings where id = any(v_cluster_booking_ids) order by id asc for update;
  end if;
  if array_length(v_cluster_session_ids, 1) is not null then
    perform 1 from public.sessions where id = any(v_cluster_session_ids) order by id asc for update;
  end if;

  -- Conflict check across the ENTIRE cluster (sessions, bookings, session_bills)
  select s.wallet_member_uuid into v_conflict_member_uuid
  from public.sessions s
  where s.id = any(coalesce(v_cluster_session_ids, array[]::text[]))
    and s.wallet_member_uuid is not null
    and s.wallet_member_uuid <> v_member.id
  limit 1;
  if found then
    select member_id into v_conflict_member_code from public.wallet_members where id = v_conflict_member_uuid;
    raise exception 'Conflict: a session in this group/transfer chain is already linked to member %.',
      coalesce(v_conflict_member_code, v_conflict_member_uuid::text)
      using errcode = '23505';
  end if;

  select b.wallet_member_uuid into v_conflict_member_uuid
  from public.bookings b
  where b.id = any(coalesce(v_cluster_booking_ids, array[]::text[]))
    and b.wallet_member_uuid is not null
    and b.wallet_member_uuid <> v_member.id
  limit 1;
  if found then
    select member_id into v_conflict_member_code from public.wallet_members where id = v_conflict_member_uuid;
    raise exception 'Conflict: a booking in this group is already linked to member %.',
      coalesce(v_conflict_member_code, v_conflict_member_uuid::text)
      using errcode = '23505';
  end if;

  -- Propagate member link only to NULL rows in cluster (preserve existing timestamps/ids cleanly)
  if array_length(v_cluster_booking_ids, 1) is not null then
    update public.bookings
    set wallet_member_uuid = v_member.id, updated_at = v_now
    where id = any(v_cluster_booking_ids)
      and wallet_member_uuid is null;
    get diagnostics v_row_count = row_count;
    v_newly_linked_count := v_newly_linked_count + v_row_count;

    select count(*)::integer into v_linked_bookings
    from public.bookings
    where id = any(v_cluster_booking_ids)
      and wallet_member_uuid = v_member.id;
  end if;

  if array_length(v_cluster_session_ids, 1) is not null then
    update public.sessions
    set wallet_member_uuid = v_member.id, updated_at = v_now
    where id = any(v_cluster_session_ids)
      and wallet_member_uuid is null;
    get diagnostics v_row_count = row_count;
    v_newly_linked_count := v_newly_linked_count + v_row_count;

    select count(*)::integer into v_linked_sessions
    from public.sessions
    where id = any(v_cluster_session_ids)
      and wallet_member_uuid = v_member.id;

    select count(*)::integer into v_linked_session_bills
    from public.session_bills sb
    join public.sessions s on s.id = sb.session_id
    where sb.session_id = any(v_cluster_session_ids)
      and sb.is_voided = false
      and s.wallet_member_uuid = v_member.id;
  end if;

  -- Log RECORD_LINKED once only when at least one row was newly linked (prevents duplicate audit noise on idempotent re-calls)
  if v_newly_linked_count > 0 then
    insert into public.wallet_member_audit (
      member_uuid, event_type, actor_uid, before_state, after_state, reason
    )
    values (
      v_member.id,
      'RECORD_LINKED',
      v_actor,
      jsonb_build_object('recordType', v_rec_type, 'recordId', v_rec_id, 'previousMemberUuid', null),
      jsonb_build_object(
        'recordType', v_rec_type,
        'recordId', v_rec_id,
        'memberId', v_member.id::text,
        'memberCode', v_member.member_id,
        'linkedSessionsCount', v_linked_sessions,
        'linkedBookingsCount', v_linked_bookings,
        'newlyLinkedCount', v_newly_linked_count
      ),
      'Linked ' || lower(v_rec_type) || ' ' || v_rec_id || ' to ' || v_member.member_id
    );
  end if;

  return jsonb_build_object(
    'ok', true,
    'recordType', v_rec_type,
    'recordId', v_rec_id,
    'member', public.rd_wallet_member_to_json(v_member, v_wallet, 7),
    'linkedSessionsCount', v_linked_sessions,
    'linkedBookingsCount', v_linked_bookings,
    'linkedSessionBillsCount', v_linked_session_bills
  );
exception
  when others then
    perform pg_catalog.set_config('rd_pos.allow_correction_update', 'off', true);
    perform pg_catalog.set_config('rd_session_bill.allow_print_status_update', 'off', true);
    raise;
end;
$function$;

CREATE OR REPLACE FUNCTION public.rd_pos_list_bills(p_filter jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_today date := (pg_catalog.now() at time zone 'Asia/Kolkata')::date;
  v_date_range text := lower(coalesce(nullif(trim(p_filter->>'dateRange'), ''), 'today'));
  v_explicit_biz_date text := nullif(trim(p_filter->>'businessDate'), '');
  v_start_date date;
  v_end_date date;
  v_payment_mode text := upper(coalesce(nullif(trim(p_filter->>'paymentMode'), ''), 'ALL'));
  v_payment_method text := upper(coalesce(nullif(trim(p_filter->>'paymentMethod'), ''), 'ALL'));
  v_setup_id text := nullif(trim(p_filter->>'setupId'), '');
  v_setup_query text := lower(coalesce(nullif(trim(p_filter->>'setupQuery'), ''), ''));
  v_bill_number text := upper(coalesce(nullif(trim(p_filter->>'billNumber'), ''), ''));
  v_customer_query text := lower(coalesce(nullif(trim(p_filter->>'customerQuery'), ''), ''));
  v_include_voided boolean := coalesce((p_filter->>'includeVoided')::boolean, false);
  v_only_voided boolean := coalesce((p_filter->>'onlyVoided')::boolean, false);
  v_page integer := greatest(1, coalesce((p_filter->>'page')::integer, 1));
  v_limit integer := least(200, greatest(1, coalesce((p_filter->>'limit')::integer, 50)));
  v_offset integer := (v_page - 1) * v_limit;
  v_items jsonb;
  v_total_count integer;
  v_summary jsonb;
begin
  perform public.rd_pos_require_admin();

  if v_explicit_biz_date is not null then
    v_start_date := v_explicit_biz_date::date;
    v_end_date := v_start_date;
  elsif v_date_range = 'today' then
    v_start_date := v_today;
    v_end_date := v_today;
  elsif v_date_range = 'yesterday' then
    v_start_date := v_today - 1;
    v_end_date := v_today - 1;
  elsif v_date_range = 'last7days' then
    v_start_date := v_today - 6;
    v_end_date := v_today;
  elsif v_date_range = 'thismonth' then
    v_start_date := pg_catalog.date_trunc('month', v_today)::date;
    v_end_date := v_today;
  elsif v_date_range = 'thisyear' then
    v_start_date := pg_catalog.date_trunc('year', v_today)::date;
    v_end_date := v_today;
  elsif v_date_range = 'custom' then
    v_start_date := nullif(trim(p_filter->>'startDate'), '')::date;
    v_end_date := nullif(trim(p_filter->>'endDate'), '')::date;
    if v_start_date is not null and v_end_date is not null and v_start_date > v_end_date then
      raise exception 'Custom startDate (%) cannot be after endDate (%).', v_start_date, v_end_date;
    end if;
  elsif v_date_range = 'all' then
    v_start_date := null;
    v_end_date := null;
  else
    v_start_date := v_today;
    v_end_date := v_today;
  end if;

  with filtered as (
    select b.*
    from public.pos_bills b
    left join public.wallet_members wm on wm.id = b.wallet_member_uuid
    where (
      case
        when v_only_voided then b.is_voided = true
        when v_include_voided then true
        else b.is_voided = false
      end
    )
      and (v_start_date is null or b.business_date >= v_start_date)
      and (v_end_date is null or b.business_date <= v_end_date)
      and (v_payment_mode = 'ALL' or b.payment_mode = v_payment_mode)
      and (
        v_payment_method = 'ALL'
        or (v_payment_method = 'CASH' and b.cash_paid_total_inr > 0)
        or (v_payment_method = 'UPI' and b.upi_paid_total_inr > 0)
        or (v_payment_method = 'WALLET' and coalesce(b.wallet_paid_total_inr, 0) > 0)
        or (v_payment_method = 'DUE' and coalesce(b.amount_due_inr, 0) > 0)
      )
      and (
        v_setup_id is null
        or upper(v_setup_id) = 'ALL'
        or exists (
          select 1 from public.pos_bill_items i
          where i.bill_id = b.id
            and (i.setup_id = v_setup_id or i.category_snapshot = v_setup_id)
        )
      )
      and (
        v_setup_query = ''
        or exists (
          select 1 from public.pos_bill_items i
          where i.bill_id = b.id
            and (
              lower(i.setup_name_snapshot) like '%' || v_setup_query || '%'
              or lower(i.setup_code_snapshot) like '%' || v_setup_query || '%'
              or lower(i.category_label_snapshot) like '%' || v_setup_query || '%'
            )
        )
      )
      and (v_bill_number = '' or upper(b.bill_number) like '%' || v_bill_number || '%')
      and (
        v_customer_query = ''
        or lower(b.customer_name) like '%' || v_customer_query || '%'
        or lower(coalesce(b.customer_phone, '')) like '%' || v_customer_query || '%'
        or lower(coalesce(wm.member_id, '')) like '%' || v_customer_query || '%'
        or lower(coalesce(wm.full_name, '')) like '%' || v_customer_query || '%'
      )
  ),
  paged as (
    select id
    from filtered
    order by created_at desc, bill_number desc
    limit v_limit offset v_offset
  )
  select
    (select count(*)::integer from filtered),
    coalesce((
      select jsonb_agg(public.rd_pos_bill_json(p.id) order by b.created_at desc, b.bill_number desc)
      from paged p
      join public.pos_bills b on b.id = p.id
    ), '[]'::jsonb),
    (
      select jsonb_build_object(
        'totalBills', count(*)::integer,
        'totalBilledInr', coalesce(sum(total_amount_inr), 0)::integer,
        'totalSetupBilledInr', coalesce(sum(initial_subtotal_inr + extension_subtotal_inr), 0)::integer,
        'totalFoodBilledInr', coalesce(sum(food_subtotal_inr), 0)::integer,
        'totalCashInr', coalesce(sum(cash_paid_total_inr), 0)::integer,
        'totalUpiInr', coalesce(sum(upi_paid_total_inr), 0)::integer,
        'totalWalletInr', coalesce(sum(wallet_paid_total_inr), 0)::integer,
        'totalDueInr', coalesce(sum(amount_due_inr), 0)::integer,
        'totalReceivedInr', coalesce(sum(total_received_inr), 0)::integer,
        'fullCashCount', count(*) filter (where payment_mode = 'FULL_CASH')::integer,
        'fullUpiCount', count(*) filter (where payment_mode = 'FULL_UPI')::integer,
        'partialSplitCount', count(*) filter (where payment_mode like 'PARTIAL%')::integer
      )
      from filtered
    )
  into v_total_count, v_items, v_summary;

  return jsonb_build_object(
    'items', v_items,
    'totalCount', v_total_count,
    'page', v_page,
    'limit', v_limit,
    'totalPages', greatest(1, ceil(v_total_count::numeric / v_limit)::integer),
    'summary', v_summary
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.rd_pos_get_bill(p_bill_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_input text;
  v_bill_uuid uuid;
  v_result jsonb;
begin
  perform public.rd_pos_require_admin();

  v_input := nullif(trim(p_bill_id), '');
  if v_input is null then
    raise exception 'billId is required.';
  end if;

  if upper(v_input) ~ '^RD-[0-9]{5,}$' then
    select b.id
    into v_bill_uuid
    from public.pos_bills b
    where b.bill_number = upper(v_input);

    if v_bill_uuid is null then
      raise exception 'POS bill % not found.', upper(v_input);
    end if;
  else
    begin
      v_bill_uuid := v_input::uuid;
    exception when invalid_text_representation then
      raise exception 'Invalid billId or RD Bill ID format: %', v_input;
    end;
  end if;

  v_result := public.rd_pos_bill_json(v_bill_uuid);
  if v_result is null then
    raise exception 'POS bill % not found.', v_input;
  end if;

  return v_result;
end;
$function$;

CREATE OR REPLACE FUNCTION public.rd_pos_resolve_payment_split(p_bill_id uuid, p_cash_amount_inr integer, p_upi_amount_inr integer, p_wallet_amount_inr bigint, p_mutation_id text, p_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor_uid text;
  v_now timestamptz := pg_catalog.now();
  v_mut_id text := btrim(coalesce(p_mutation_id, ''));
  v_clean_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_cash bigint := coalesce(p_cash_amount_inr, 0)::bigint;
  v_upi bigint := coalesce(p_upi_amount_inr, 0)::bigint;
  v_wallet_amt bigint := coalesce(p_wallet_amount_inr, 0);
  v_bill public.pos_bills%rowtype;
  v_member public.wallet_members%rowtype;
  v_wallet public.member_wallets%rowtype;
  v_pay_group_id uuid := pg_catalog.gen_random_uuid();
  v_collect_inr bigint;
  v_new_cash bigint;
  v_new_upi bigint;
  v_new_wallet bigint;
  v_new_mode text;
  v_new_received bigint;
  v_new_due bigint;
  v_new_status text;
  v_prev_balance bigint;
  v_new_balance bigint;
  v_wallet_tx_id uuid;
  v_existing_count integer := 0;
  v_existing_bill_id uuid;
  v_existing_cash bigint := 0;
  v_existing_upi bigint := 0;
  v_existing_wallet bigint := 0;
begin
  v_actor_uid := public.rd_pos_require_admin();

  if p_bill_id is null then
    raise exception 'bill_id is required.' using errcode = '22023';
  end if;

  if length(v_mut_id) < 8 then
    raise exception 'A valid mutation_id is required.' using errcode = '22023';
  end if;

  if v_cash < 0 or v_upi < 0 or v_wallet_amt < 0 then
    raise exception 'Collection amounts cannot be negative.' using errcode = '22023';
  end if;

  v_collect_inr := v_cash + v_upi + v_wallet_amt;
  if v_collect_inr <= 0 then
    raise exception 'At least one positive payment amount is required.' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('rd_pos_resolve_payment_split:' || v_mut_id));

  -- Check existing mutation rows for idempotent replay vs conflicting reuse
  select
    count(*)::integer,
    case when count(distinct bill_id) = 1 then min(bill_id::text)::uuid else null end,
    coalesce(sum(amount_inr) filter (where method = 'CASH'), 0)::bigint,
    coalesce(sum(amount_inr) filter (where method = 'UPI'), 0)::bigint,
    coalesce(sum(amount_inr) filter (where method = 'WALLET'), 0)::bigint
  into
    v_existing_count,
    v_existing_bill_id,
    v_existing_cash,
    v_existing_upi,
    v_existing_wallet
  from public.pos_bill_payments
  where mutation_id = v_mut_id;

  select * into v_bill
  from public.pos_bills
  where id = p_bill_id
  for update;

  if not found then
    raise exception 'POS bill not found.' using errcode = 'P0002';
  end if;

  if v_existing_count > 0 then
    if v_existing_bill_id is distinct from p_bill_id
       or v_existing_cash <> v_cash
       or v_existing_upi <> v_upi
       or v_existing_wallet <> v_wallet_amt then
      raise exception 'Idempotency key (mutation_id) has already been used with different collection details.'
        using errcode = '23505';
    end if;

    return jsonb_build_object(
      'idempotentReplay', true,
      'billId', v_bill.id,
      'billNumber', v_bill.bill_number,
      'paymentStatus', v_bill.payment_status,
      'totalReceivedInr', v_bill.total_received_inr,
      'amountDueInr', v_bill.amount_due_inr
    );
  end if;

  if v_bill.amount_due_inr <= 0 then
    raise exception 'Bill % is already fully paid.', v_bill.bill_number using errcode = '22023';
  end if;

  if v_collect_inr > v_bill.amount_due_inr then
    raise exception 'Collection (₹%) exceeds remaining amount due (₹%).', v_collect_inr, v_bill.amount_due_inr
      using errcode = '22023';
  end if;

  if v_wallet_amt > 0 then
    if v_bill.wallet_member_uuid is null then
      raise exception 'Bill % has no attached wallet member.', v_bill.bill_number using errcode = '22023';
    end if;

    select * into v_member
    from public.wallet_members
    where id = v_bill.wallet_member_uuid
    for update;

    if not found or v_member.membership_status <> 'ACTIVE' or v_member.expires_at <= v_now then
      raise exception 'Attached wallet member membership is unavailable or expired for debit.' using errcode = '22023';
    end if;

    select * into v_wallet
    from public.member_wallets
    where member_uuid = v_bill.wallet_member_uuid
    for update;

    if not found or v_wallet.wallet_status <> 'ACTIVE' then
      raise exception 'Attached member wallet is unavailable.' using errcode = '22023';
    end if;

    if v_wallet.balance_inr < v_wallet_amt then
      raise exception 'Wallet balance is insufficient. ₹% available; ₹% remaining. Collect the balance using Cash or UPI.',
        v_wallet.balance_inr,
        greatest(0::bigint, v_bill.amount_due_inr::bigint - v_wallet.balance_inr - v_cash - v_upi)
        using errcode = '22023';
    end if;

    v_prev_balance := v_wallet.balance_inr;
    v_new_balance := v_prev_balance - v_wallet_amt;

    update public.member_wallets
    set balance_inr = v_new_balance, updated_at = v_now
    where id = v_wallet.id;

    insert into public.wallet_transactions (
      wallet_id,
      member_uuid,
      transaction_type,
      direction,
      amount_inr,
      previous_balance_inr,
      resulting_balance_inr,
      source_type,
      source_id,
      pos_bill_id,
      payment_method,
      payment_reference,
      idempotency_key,
      actor_uid,
      notes
    ) values (
      v_wallet.id,
      v_bill.wallet_member_uuid,
      'BILL_DEBIT',
      'DEBIT',
      v_wallet_amt,
      v_prev_balance,
      v_new_balance,
      'POS_DUE_SETTLEMENT',
      v_bill.id::text,
      v_bill.id,
      'WALLET',
      v_bill.bill_number,
      'pos_resolve:' || v_mut_id,
      v_actor_uid,
      v_clean_note
    )
    returning id into v_wallet_tx_id;

    insert into public.pos_bill_payments (
      bill_id,
      payment_group_id,
      entry_type,
      method,
      amount_inr,
      wallet_transaction_id,
      reference_note,
      actor_uid,
      mutation_id
    ) values (
      v_bill.id,
      v_pay_group_id,
      'SETTLEMENT_COLLECTION',
      'WALLET',
      v_wallet_amt::integer,
      v_wallet_tx_id,
      v_clean_note,
      v_actor_uid,
      v_mut_id
    );

    insert into public.wallet_member_audit (
      member_uuid,
      event_type,
      actor_uid,
      before_state,
      after_state,
      reason
    ) values (
      v_bill.wallet_member_uuid,
      'BILL_DEBIT',
      v_actor_uid,
      jsonb_build_object('balanceInr', v_prev_balance),
      jsonb_build_object(
        'balanceInr', v_new_balance,
        'sourceType', 'POS_DUE_SETTLEMENT',
        'billId', v_bill.id,
        'billNumber', v_bill.bill_number,
        'walletAmountInr', v_wallet_amt,
        'walletTxId', v_wallet_tx_id
      ),
      'POS receivable settlement ' || v_bill.bill_number
    );
  end if;

  if v_cash > 0 then
    insert into public.pos_bill_payments (
      bill_id,
      payment_group_id,
      entry_type,
      method,
      amount_inr,
      reference_note,
      actor_uid,
      mutation_id
    ) values (
      v_bill.id,
      v_pay_group_id,
      'SETTLEMENT_COLLECTION',
      'CASH',
      v_cash::integer,
      v_clean_note,
      v_actor_uid,
      v_mut_id
    );
  end if;

  if v_upi > 0 then
    insert into public.pos_bill_payments (
      bill_id,
      payment_group_id,
      entry_type,
      method,
      amount_inr,
      reference_note,
      actor_uid,
      mutation_id
    ) values (
      v_bill.id,
      v_pay_group_id,
      'SETTLEMENT_COLLECTION',
      'UPI',
      v_upi::integer,
      v_clean_note,
      v_actor_uid,
      v_mut_id
    );
  end if;

  v_new_cash := v_bill.cash_paid_total_inr::bigint + v_cash;
  v_new_upi := v_bill.upi_paid_total_inr::bigint + v_upi;
  v_new_wallet := coalesce(v_bill.wallet_paid_total_inr, 0)::bigint + v_wallet_amt;
  v_new_received := v_bill.total_received_inr::bigint + v_collect_inr;
  v_new_due := v_bill.total_amount_inr::bigint - v_new_received;
  v_new_status := case when v_new_due = 0 then 'PAID' else 'PARTIALLY_PAID' end;
  v_new_mode := case
    when v_new_wallet > 0 and v_new_cash = 0 and v_new_upi = 0 then 'FULL_WALLET'
    when v_new_wallet > 0 then 'PARTIAL_WALLET'
    when v_new_cash > 0 and v_new_upi > 0 then 'PARTIAL_CASH_UPI'
    when v_new_upi > 0 then 'FULL_UPI'
    when v_new_cash > 0 then 'FULL_CASH'
    else v_bill.payment_mode
  end;

  -- Authorize controlled bill balance update through `pos_bills_guard`
  perform pg_catalog.set_config('rd_pos.allow_correction_update', 'on', true);

  update public.pos_bills
  set
    cash_paid_total_inr = v_new_cash::integer,
    upi_paid_total_inr = v_new_upi::integer,
    wallet_paid_total_inr = v_new_wallet,
    total_received_inr = v_new_received::integer,
    amount_due_inr = v_new_due,
    payment_mode = v_new_mode,
    payment_status = v_new_status,
    version = version + 1,
    updated_by = v_actor_uid,
    updated_at = v_now
  where id = v_bill.id;

  perform pg_catalog.set_config('rd_pos.allow_correction_update', 'off', true);

  return jsonb_build_object(
    'idempotentReplay', false,
    'billId', v_bill.id,
    'billNumber', v_bill.bill_number,
    'paymentMode', v_new_mode,
    'paymentStatus', v_new_status,
    'totalReceivedInr', v_new_received,
    'amountDueInr', v_new_due,
    'walletTransactionId', v_wallet_tx_id,
    'walletBalanceAfterInr', v_new_balance
  );
exception when others then
  perform pg_catalog.set_config('rd_pos.allow_correction_update', 'off', true);
  raise;
end;
$function$;

CREATE OR REPLACE FUNCTION public.rd_get_history_data(p_params jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_params jsonb := coalesce(p_params, '{}'::jsonb);
  v_date_range text := lower(coalesce(nullif(btrim(v_params->>'dateRange'), ''), 'today'));
  v_start_date_text text := nullif(btrim(v_params->>'startDate'), '');
  v_end_date_text text := nullif(btrim(v_params->>'endDate'), '');
  v_station_id text := nullif(btrim(v_params->>'stationId'), '');
  v_mode text := upper(coalesce(nullif(btrim(v_params->>'mode'), ''), 'ALL'));
  v_status text := upper(coalesce(nullif(btrim(v_params->>'status'), ''), 'ALL'));
  v_raw_search text := btrim(coalesce(v_params->>'customer', ''));
  v_escaped_search text;
  v_search_pattern text := null;
  v_page integer := greatest(1, coalesce(nullif(v_params->>'page', '')::integer, 1));
  v_limit integer := greatest(1, least(200, coalesce(nullif(v_params->>'limit', '')::integer, 10)));
  v_today_ist date := (now() at time zone 'Asia/Kolkata')::date;
  v_win_start_date date := null;
  v_win_end_date date := null;
  v_win_start timestamptz := null;
  v_win_end_excl timestamptz := null;
  v_offset integer;
  v_result jsonb;
begin
  perform rd_internal.require_rd_admin();

  if v_station_id is not null and upper(v_station_id) = 'ALL' then
    v_station_id := null;
  end if;

  if v_start_date_text is not null and v_start_date_text !~ '^\d{4}-\d{2}-\d{2}$' then
    raise exception 'Invalid startDate format. Expected YYYY-MM-DD.' using errcode = '22023';
  end if;
  if v_end_date_text is not null and v_end_date_text !~ '^\d{4}-\d{2}-\d{2}$' then
    raise exception 'Invalid endDate format. Expected YYYY-MM-DD.' using errcode = '22023';
  end if;

  if v_start_date_text is not null or v_end_date_text is not null then
    v_win_start_date := case when v_start_date_text is not null then v_start_date_text::date else null end;
    v_win_end_date := case when v_end_date_text is not null then v_end_date_text::date else null end;
  elsif v_date_range = 'today' then
    v_win_start_date := v_today_ist;
    v_win_end_date := v_today_ist;
  elsif v_date_range = 'yesterday' then
    v_win_start_date := v_today_ist - 1;
    v_win_end_date := v_today_ist - 1;
  elsif v_date_range = 'last7days' then
    v_win_start_date := v_today_ist - 6;
    v_win_end_date := v_today_ist;
  elsif v_date_range = 'thismonth' then
    v_win_start_date := date_trunc('month', v_today_ist)::date;
    v_win_end_date := (date_trunc('month', v_today_ist) + interval '1 month - 1 day')::date;
  elsif v_date_range = 'custom' then
    v_win_start_date := null;
    v_win_end_date := null;
  else
    v_win_start_date := v_today_ist;
    v_win_end_date := v_today_ist;
  end if;

  if v_win_start_date is not null then
    v_win_start := (v_win_start_date::timestamp at time zone 'Asia/Kolkata');
  end if;
  if v_win_end_date is not null then
    v_win_end_excl := ((v_win_end_date + 1)::timestamp at time zone 'Asia/Kolkata');
  end if;

  if v_raw_search <> '' then
    v_escaped_search := replace(replace(replace(v_raw_search, '\', '\\'), '%', '\%'), '_', '\_');
    v_search_pattern := '%' || v_escaped_search || '%';
  end if;

  v_offset := (v_page - 1) * v_limit;

  with raw_records as (
    select
      s.id as rec_id,
      s.id as session_id,
      s.booking_id,
      s.group_id,
      coalesce(nullif(btrim(bg.name), ''), s.customer_name) as group_name_candidate,
      coalesce(nullif(btrim(s.group_id), ''), s.id) as group_key,
      s.station_id,
      coalesce(st.name, s.station_id) as station_name,
      st.label as station_label,
      s.setup_type_id,
      s.setup_title,
      s.platform,
      coalesce(st.category, '') as category,
      coalesce(s.tier, st.tier) as tier,
      coalesce(nullif(btrim(s.customer_name), ''), 'Customer') as customer_name,
      s.customer_phone,
      greatest(1, coalesce(s.player_count, 1)) as player_count,
      greatest(1, coalesce(s.initial_player_count, s.player_count, 1)) as initial_player_count,
      coalesce(s.actual_start_time, s.start_time, s.created_at) as actual_start_time,
      coalesce(s.start_time, s.actual_start_time, s.created_at) as start_time,
      coalesce(s.final_end_time, s.current_end_time, s.completed_at, s.updated_at, s.actual_start_time, s.created_at) as end_time,
      coalesce(s.planned_duration_minutes, 0) as planned_duration_minutes,
      coalesce(s.planned_duration_minutes, 0) as duration_minutes,
      coalesce(s.mode, 'FIXED') as mode,
      null::timestamptz as scheduled_start_time,
      null::timestamptz as scheduled_end_time,
      coalesce(s.final_end_time, s.current_end_time, s.completed_at, s.updated_at, s.actual_start_time, s.created_at) as final_end_time,
      coalesce(s.start_method, 'MANUAL') as start_method,
      greatest(
        0,
        round(
          extract(
            epoch from (
              coalesce(s.final_end_time, s.current_end_time, s.completed_at, s.updated_at, s.actual_start_time, s.created_at)
              - coalesce(s.actual_start_time, s.start_time, s.created_at)
            )
          )
        )::integer - coalesce(s.total_pause_seconds, 0)
      ) as total_played_seconds,
      coalesce(s.total_pause_seconds, 0) as total_pause_seconds,
      case when lower(s.status) = 'cancelled' then 'CANCELLED' else 'COMPLETED' end as status,
      s.token_number,
      s.token_display,
      s.business_date::text as business_date,
      coalesce(s.final_end_time, s.completed_at, s.updated_at, s.actual_start_time, s.created_at) as eff_ts,
      true as is_session
    from public.sessions s
    left join public.stations st on st.id = s.station_id
    left join public.booking_groups bg on bg.id = s.group_id
    where s.status in ('completed', 'cancelled')
      and (
        v_win_start is null
        or coalesce(s.final_end_time, s.completed_at, s.updated_at, s.actual_start_time, s.created_at) >= v_win_start
      )
      and (
        v_win_end_excl is null
        or coalesce(s.final_end_time, s.completed_at, s.updated_at, s.actual_start_time, s.created_at) < v_win_end_excl
      )

    union all

    select
      ('booking-' || b.id) as rec_id,
      ''::text as session_id,
      b.id as booking_id,
      b.group_id,
      coalesce(nullif(btrim(b.group_name), ''), nullif(btrim(bg.name), ''), b.customer_name) as group_name_candidate,
      coalesce(nullif(btrim(b.group_id), ''), 'booking-' || b.id) as group_key,
      b.station_id,
      coalesce(st.name, b.station_id) as station_name,
      st.label as station_label,
      b.setup_type_id,
      b.setup_title,
      b.platform,
      coalesce(st.category, '') as category,
      coalesce(b.tier, st.tier) as tier,
      coalesce(nullif(btrim(b.customer_name), ''), 'Customer') as customer_name,
      b.customer_phone,
      greatest(1, coalesce(b.player_count, 1)) as player_count,
      greatest(1, coalesce(b.player_count, 1)) as initial_player_count,
      coalesce(b.actual_start_time, b.scheduled_start_time, b.created_at) as actual_start_time,
      coalesce(b.scheduled_start_time, b.created_at) as start_time,
      coalesce(b.scheduled_end_time, b.cancelled_at, b.updated_at, b.created_at) as end_time,
      coalesce(b.duration_minutes, 0) as planned_duration_minutes,
      coalesce(b.duration_minutes, 0) as duration_minutes,
      coalesce(b.mode, 'FIXED') as mode,
      b.scheduled_start_time,
      b.scheduled_end_time,
      coalesce(b.cancelled_at, b.updated_at, b.created_at) as final_end_time,
      coalesce(b.start_method, 'MANUAL') as start_method,
      0 as total_played_seconds,
      0 as total_pause_seconds,
      'CANCELLED'::text as status,
      b.token_number,
      b.token_display,
      b.business_date::text as business_date,
      coalesce(b.cancelled_at, b.updated_at, b.created_at, b.scheduled_start_time) as eff_ts,
      false as is_session
    from public.bookings b
    left join public.stations st on st.id = b.station_id
    left join public.booking_groups bg on bg.id = b.group_id
    where b.status = 'CANCELLED'
      and not exists (
        select 1
        from public.sessions sx
        where sx.id = b.session_id
          and sx.status in ('completed', 'cancelled')
      )
      and (
        v_win_start is null
        or coalesce(b.cancelled_at, b.updated_at, b.created_at, b.scheduled_start_time) >= v_win_start
      )
      and (
        v_win_end_excl is null
        or coalesce(b.cancelled_at, b.updated_at, b.created_at, b.scheduled_start_time) < v_win_end_excl
      )
  ),
  filtered_records as (
    select r.*
    from raw_records r
    where (v_station_id is null or r.station_id = v_station_id)
      and (v_mode = 'ALL' or upper(r.mode) = v_mode)
      and (v_status = 'ALL' or r.status = v_status)
      and (
        v_search_pattern is null
        or r.customer_name ilike v_search_pattern escape '\'
        or coalesce(r.customer_phone, '') ilike v_search_pattern escape '\'
        or coalesce(r.token_display, '') ilike v_search_pattern escape '\'
        or (
          r.token_number is not null
          and (
            r.token_number::text ilike v_search_pattern escape '\'
            or ('#' || lpad(r.token_number::text, 3, '0')) ilike v_search_pattern escape '\'
          )
        )
        or coalesce(r.group_id, '') ilike v_search_pattern escape '\'
        or coalesce(r.group_name_candidate, '') ilike v_search_pattern escape '\'
      )
  ),
  summary_totals as (
    select
      count(*)::integer as total_sessions,
      count(*) filter (where status = 'COMPLETED')::integer as completed_count,
      count(*) filter (where status = 'CANCELLED')::integer as cancelled_count
    from filtered_records
  ),
  grouped_meta as (
    select
      f.group_key,
      max(f.eff_ts) as group_sort_ts,
      count(*)::integer as total_setups,
      sum(f.player_count)::integer as total_players,
      case when bool_or(f.status = 'COMPLETED') then 'COMPLETED' else 'CANCELLED' end as group_status,
      (array_agg(f.group_id order by f.eff_ts desc, f.rec_id desc))[1] as group_id,
      (array_agg(f.customer_name order by f.eff_ts desc, f.rec_id desc))[1] as group_name,
      (array_agg(f.customer_phone order by f.eff_ts desc, f.rec_id desc))[1] as customer_phone,
      (array_agg(f.token_number order by f.eff_ts desc, f.rec_id desc))[1] as token_number,
      (array_agg(f.token_display order by f.eff_ts desc, f.rec_id desc))[1] as token_display,
      (array_agg(f.business_date order by f.eff_ts desc, f.rec_id desc))[1] as business_date,
      to_char(((max(f.eff_ts)) at time zone 'Asia/Kolkata')::date, 'YYYY-MM-DD') as group_date_str
    from filtered_records f
    group by f.group_key
  ),
  total_groups_count as (
    select count(*)::integer as total_groups from grouped_meta
  ),
  paged_groups_meta as (
    select gm.*
    from grouped_meta gm
    order by gm.group_sort_ts desc, gm.group_key desc
    limit v_limit
    offset v_offset
  ),
  paged_hydrated_records as (
    select
      f.group_key,
      f.rec_id,
      f.eff_ts,
      jsonb_strip_nulls(
        jsonb_build_object(
          'id', f.rec_id,
          'sessionId', f.session_id,
          'bookingId', f.booking_id,
          'groupId', f.group_id,
          'stationId', f.station_id,
          'stationName', f.station_name,
          'stationLabel', f.station_label,
          'setupTypeId', f.setup_type_id,
          'setupTitle', f.setup_title,
          'platform', f.platform,
          'category', f.category,
          'tier', f.tier,
          'customerName', f.customer_name,
          'customerPhone', f.customer_phone,
          'playerCount', f.player_count,
          'initialPlayerCount', f.initial_player_count,
          'actualStartTime', f.actual_start_time,
          'startTime', f.start_time,
          'endTime', f.end_time,
          'plannedDurationMinutes', f.planned_duration_minutes,
          'durationMinutes', f.duration_minutes,
          'mode', f.mode,
          'scheduledStartTime', f.scheduled_start_time,
          'scheduledEndTime', f.scheduled_end_time,
          'finalEndTime', f.final_end_time,
          'startMethod', f.start_method,
          'totalPlayedSeconds', f.total_played_seconds,
          'totalPauseSeconds', f.total_pause_seconds,
          'status', f.status,
          'tokenNumber', f.token_number,
          'tokenDisplay', f.token_display,
          'businessDate', f.business_date,
          'completedAt', f.eff_ts,
          'extensions', case when f.is_session then coalesce((
            select jsonb_agg(jsonb_build_object(
              'id', e.id,
              'sessionId', e.session_id,
              'addedMinutes', e.added_minutes,
              'createdAt', e.created_at
            ) order by e.created_at asc, e.id asc)
            from public.session_extensions e
            where e.session_id = f.session_id
          ), '[]'::jsonb) else '[]'::jsonb end,
          'playerChanges', case when f.is_session then coalesce((
            select jsonb_agg(jsonb_build_object(
              'id', c.id,
              'sessionId', c.session_id,
              'delta', c.delta,
              'newPlayerCount', c.new_player_count,
              'timestamp', c.changed_at,
              'createdAt', c.created_at
            ) order by c.changed_at asc, c.id asc)
            from public.session_player_changes c
            where c.session_id = f.session_id
          ), '[]'::jsonb) else '[]'::jsonb end,
          'pauseIntervals', case when f.is_session then coalesce((
            select jsonb_agg(jsonb_build_object(
              'id', p.id,
              'sessionId', p.session_id,
              'pausedAt', p.paused_at,
              'resumedAt', p.resumed_at,
              'durationSeconds', p.duration_seconds,
              'createdAt', p.created_at
            ) order by p.paused_at asc, p.id asc)
            from public.session_pause_intervals p
            where p.session_id = f.session_id
          ), '[]'::jsonb) else '[]'::jsonb end,
          'transfers', case when f.is_session then coalesce((
            select jsonb_agg(jsonb_build_object(
              'id', t.id,
              'sessionId', t.session_id,
              'fromStationId', t.from_station_id,
              'fromStationName', t.from_station_name,
              'toStationId', t.to_station_id,
              'toStationName', t.to_station_name,
              'reason', t.reason,
              'markSourceOutOfService', t.mark_source_out_of_service,
              'transferredAt', t.transferred_at,
              'createdAt', t.created_at
            ) order by t.transferred_at asc, t.id asc)
            from public.session_transfers t
            where t.session_id = f.session_id
          ), '[]'::jsonb) else '[]'::jsonb end,
          'sessionBill', case when f.is_session then (
            select public.rd_session_bill_json(sb.id)
            from public.session_bills sb
            where sb.session_id = f.session_id
            limit 1
          ) else null end,
          'pendingFoodBill', case when f.is_session then (
            select public.rd_session_pending_food_bill_json(sp.id)
            from public.session_pending_food_bills sp
            where sp.session_id = f.session_id
            limit 1
          ) else null end,
          'hasUnbilledFood', case when f.is_session and f.status = 'COMPLETED' then (
            not exists (select 1 from public.session_bills sb where sb.session_id = f.session_id)
            and public.rd_session_has_unbilled_food(f.session_id)
          ) else false end
        )
      ) as record_json
    from paged_groups_meta pgm
    join filtered_records f on f.group_key = pgm.group_key
  ),
  assembled_groups as (
    select
      pgm.group_key,
      pgm.group_sort_ts,
      jsonb_strip_nulls(
        jsonb_build_object(
          'id', pgm.group_key,
          'groupId', pgm.group_id,
          'groupName', pgm.group_name,
          'customerPhone', pgm.customer_phone,
          'date', pgm.group_date_str,
          'totalSetups', pgm.total_setups,
          'totalPlayers', pgm.total_players,
          'status', pgm.group_status,
          'tokenNumber', pgm.token_number,
          'tokenDisplay', pgm.token_display,
          'businessDate', pgm.business_date,
          'completedAt', pgm.group_sort_ts,
          'records', coalesce((
            select jsonb_agg(phr.record_json order by phr.eff_ts desc, phr.rec_id desc)
            from paged_hydrated_records phr
            where phr.group_key = pgm.group_key
          ), '[]'::jsonb)
        )
      ) as group_json
    from paged_groups_meta pgm
  )
  select jsonb_build_object(
    'groups', coalesce((
      select jsonb_agg(ag.group_json order by ag.group_sort_ts desc, ag.group_key desc)
      from assembled_groups ag
    ), '[]'::jsonb),
    'records', coalesce((
      select jsonb_agg(phr.record_json order by pgm.group_sort_ts desc, pgm.group_key desc, phr.eff_ts desc, phr.rec_id desc)
      from paged_groups_meta pgm
      join paged_hydrated_records phr on phr.group_key = pgm.group_key
    ), '[]'::jsonb),
    'total', tg.total_groups,
    'page', v_page,
    'limit', v_limit,
    'totalPages', greatest(1, ceil(tg.total_groups::numeric / v_limit::numeric)::integer),
    'summary', jsonb_build_object(
      'totalSessions', st.total_sessions,
      'completedCount', st.completed_count,
      'cancelledCount', st.cancelled_count
    ),
    'dateWindow', jsonb_build_object(
      'dateRange', v_date_range,
      'startDate', case when v_win_start_date is not null then to_char(v_win_start_date, 'YYYY-MM-DD') else null end,
      'endDate', case when v_win_end_date is not null then to_char(v_win_end_date, 'YYYY-MM-DD') else null end
    ),
    'serverTime', now()
  )
  into v_result
  from summary_totals st
  cross join total_groups_count tg;

  return v_result;
end;
$function$;

CREATE OR REPLACE FUNCTION public.rd_get_history_detail(p_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_id text := nullif(btrim(coalesce(p_id, '')), '');
  v_session_id text := null;
  v_booking_id text := null;
  v_result jsonb := null;
begin
  perform rd_internal.require_rd_admin();

  if v_id is null then
    return null;
  end if;

  select s.id into v_session_id
  from public.sessions s
  where s.status in ('completed', 'cancelled')
    and (s.id = v_id or s.booking_id = v_id)
  limit 1;

  if v_session_id is not null then
    select jsonb_strip_nulls(
      jsonb_build_object(
        'id', s.id,
        'sessionId', s.id,
        'bookingId', s.booking_id,
        'groupId', s.group_id,
        'stationId', s.station_id,
        'stationName', coalesce(st.name, s.station_id),
        'stationLabel', st.label,
        'setupTypeId', s.setup_type_id,
        'setupTitle', s.setup_title,
        'platform', s.platform,
        'category', coalesce(st.category, ''),
        'tier', coalesce(s.tier, st.tier),
        'customerName', coalesce(nullif(btrim(s.customer_name), ''), 'Customer'),
        'customerPhone', s.customer_phone,
        'playerCount', greatest(1, coalesce(s.player_count, 1)),
        'initialPlayerCount', greatest(1, coalesce(s.initial_player_count, s.player_count, 1)),
        'actualStartTime', coalesce(s.actual_start_time, s.start_time, s.created_at),
        'startTime', coalesce(s.start_time, s.actual_start_time, s.created_at),
        'endTime', coalesce(s.final_end_time, s.current_end_time, s.completed_at, s.updated_at, s.actual_start_time, s.created_at),
        'plannedDurationMinutes', coalesce(s.planned_duration_minutes, 0),
        'durationMinutes', coalesce(s.planned_duration_minutes, 0),
        'mode', coalesce(s.mode, 'FIXED'),
        'finalEndTime', coalesce(s.final_end_time, s.current_end_time, s.completed_at, s.updated_at, s.actual_start_time, s.created_at),
        'startMethod', coalesce(s.start_method, 'MANUAL'),
        'totalPlayedSeconds', greatest(
          0,
          round(
            extract(
              epoch from (
                coalesce(s.final_end_time, s.current_end_time, s.completed_at, s.updated_at, s.actual_start_time, s.created_at)
                - coalesce(s.actual_start_time, s.start_time, s.created_at)
              )
            )
          )::integer - coalesce(s.total_pause_seconds, 0)
        ),
        'totalPauseSeconds', coalesce(s.total_pause_seconds, 0),
        'status', case when lower(s.status) = 'cancelled' then 'CANCELLED' else 'COMPLETED' end,
        'tokenNumber', s.token_number,
        'tokenDisplay', s.token_display,
        'businessDate', s.business_date::text,
        'completedAt', coalesce(s.final_end_time, s.completed_at, s.updated_at, s.actual_start_time, s.created_at),
        'extensions', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', e.id, 'sessionId', e.session_id, 'addedMinutes', e.added_minutes, 'createdAt', e.created_at
          ) order by e.created_at asc, e.id asc)
          from public.session_extensions e where e.session_id = s.id
        ), '[]'::jsonb),
        'playerChanges', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', c.id, 'sessionId', c.session_id, 'delta', c.delta, 'newPlayerCount', c.new_player_count, 'timestamp', c.changed_at, 'createdAt', c.created_at
          ) order by c.changed_at asc, c.id asc)
          from public.session_player_changes c where c.session_id = s.id
        ), '[]'::jsonb),
        'pauseIntervals', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', p.id, 'sessionId', p.session_id, 'pausedAt', p.paused_at, 'resumedAt', p.resumed_at, 'durationSeconds', p.duration_seconds, 'createdAt', p.created_at
          ) order by p.paused_at asc, p.id asc)
          from public.session_pause_intervals p where p.session_id = s.id
        ), '[]'::jsonb),
        'transfers', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', t.id, 'sessionId', t.session_id, 'fromStationId', t.from_station_id, 'fromStationName', t.from_station_name,
            'toStationId', t.to_station_id, 'toStationName', t.to_station_name, 'reason', t.reason,
            'markSourceOutOfService', t.mark_source_out_of_service, 'transferredAt', t.transferred_at, 'createdAt', t.created_at
          ) order by t.transferred_at asc, t.id asc)
          from public.session_transfers t where t.session_id = s.id
        ), '[]'::jsonb),
        'sessionBill', (
          select public.rd_session_bill_json(sb.id)
          from public.session_bills sb
          where sb.session_id = s.id
          limit 1
        ),
        'pendingFoodBill', (
          select public.rd_session_pending_food_bill_json(sp.id)
          from public.session_pending_food_bills sp
          where sp.session_id = s.id
          limit 1
        ),
        'hasUnbilledFood', (
          s.status = 'completed'
          and not exists (select 1 from public.session_bills sb where sb.session_id = s.id)
          and public.rd_session_has_unbilled_food(s.id)
        )
      )
    )
    into v_result
    from public.sessions s
    left join public.stations st on st.id = s.station_id
    where s.id = v_session_id;

    return v_result;
  end if;

  v_booking_id := case when v_id like 'booking-%' then substr(v_id, 9) else v_id end;
  select jsonb_strip_nulls(
    jsonb_build_object(
      'id', 'booking-' || b.id,
      'sessionId', ''::text,
      'bookingId', b.id,
      'groupId', b.group_id,
      'stationId', b.station_id,
      'stationName', coalesce(st.name, b.station_id),
      'stationLabel', st.label,
      'setupTypeId', b.setup_type_id,
      'setupTitle', b.setup_title,
      'platform', b.platform,
      'category', coalesce(st.category, ''),
      'tier', coalesce(b.tier, st.tier),
      'customerName', coalesce(nullif(btrim(b.customer_name), ''), 'Customer'),
      'customerPhone', b.customer_phone,
      'playerCount', greatest(1, coalesce(b.player_count, 1)),
      'initialPlayerCount', greatest(1, coalesce(b.player_count, 1)),
      'actualStartTime', coalesce(b.actual_start_time, b.scheduled_start_time, b.created_at),
      'startTime', coalesce(b.scheduled_start_time, b.created_at),
      'endTime', coalesce(b.scheduled_end_time, b.cancelled_at, b.updated_at, b.created_at),
      'plannedDurationMinutes', coalesce(b.duration_minutes, 0),
      'durationMinutes', coalesce(b.duration_minutes, 0),
      'mode', coalesce(b.mode, 'FIXED'),
      'scheduledStartTime', b.scheduled_start_time,
      'scheduledEndTime', b.scheduled_end_time,
      'finalEndTime', coalesce(b.cancelled_at, b.updated_at, b.created_at),
      'startMethod', coalesce(b.start_method, 'MANUAL'),
      'totalPlayedSeconds', 0,
      'totalPauseSeconds', 0,
      'status', 'CANCELLED',
      'tokenNumber', b.token_number,
      'tokenDisplay', b.token_display,
      'businessDate', b.business_date::text,
      'completedAt', coalesce(b.cancelled_at, b.updated_at, b.created_at, b.scheduled_start_time),
      'extensions', '[]'::jsonb,
      'playerChanges', '[]'::jsonb,
      'pauseIntervals', '[]'::jsonb,
      'transfers', '[]'::jsonb
    )
  )
  into v_result
  from public.bookings b
  left join public.stations st on st.id = b.station_id
  where b.id = v_booking_id
    and b.status = 'CANCELLED';

  return v_result;
end;
$function$;

CREATE OR REPLACE FUNCTION public.rd_get_session_bill(p_session_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_bill_id uuid;
begin
  perform rd_internal.require_rd_admin();
  select sb.id into v_bill_id
  from public.session_bills sb
  where sb.session_id = p_session_id;
  if not found then
    return null;
  end if;
  return public.rd_session_bill_json(v_bill_id);
end;
$function$;

CREATE OR REPLACE FUNCTION public.rd_list_session_bills(p_session_ids text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  perform rd_internal.require_rd_admin();
  if p_session_ids is null or cardinality(p_session_ids) = 0 then
    return '[]'::jsonb;
  end if;
  return coalesce((
    select jsonb_agg(public.rd_session_bill_json(sb.id) order by sb.created_at desc)
    from public.session_bills sb
    where sb.session_id = any(p_session_ids)
  ), '[]'::jsonb);
end;
$function$;

CREATE OR REPLACE FUNCTION public.rd_list_pending_food_bills(p_session_ids text[] DEFAULT ARRAY[]::text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  perform rd_internal.require_rd_admin();

  if p_session_ids is null or coalesce(array_length(p_session_ids, 1), 0) = 0 then
    return '[]'::jsonb;
  end if;

  return coalesce((
    select jsonb_agg(public.rd_session_pending_food_bill_json(sp.id) order by sp.updated_at desc)
    from public.session_pending_food_bills sp
    where sp.session_id = any(p_session_ids)
  ), '[]'::jsonb);
end;
$function$;

CREATE OR REPLACE FUNCTION public.rd_list_unbilled_food_session_ids(p_session_ids text[] DEFAULT ARRAY[]::text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  perform rd_internal.require_rd_admin();

  if p_session_ids is null or coalesce(array_length(p_session_ids, 1), 0) = 0 then
    return '[]'::jsonb;
  end if;

  return coalesce((
    select jsonb_agg(s.id)
    from public.sessions s
    where s.id = any(p_session_ids)
      and s.status = 'completed'
      and public.rd_session_has_unbilled_food(s.id)
  ), '[]'::jsonb);
end;
$function$;

CREATE OR REPLACE FUNCTION public.rd_booking_json(p_booking_id text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select jsonb_build_object(
    'id', b.id,
    'groupId', b.group_id,
    'groupName', b.group_name,
    'stationId', b.station_id,
    'stationName', st.name,
    'stationLabel', st.label,
    'setupTypeId', b.setup_type_id,
    'setupTitle', b.setup_title,
    'platform', b.platform,
    'playerCount', b.player_count,
    'customerName', b.customer_name,
    'customerPhone', b.customer_phone,
    'memberId', case when auth.role() = 'service_role' or public.is_rd_firebase_admin() then b.wallet_member_uuid::text else null end,
    'memberCode', case when auth.role() = 'service_role' or public.is_rd_firebase_admin() then wm.member_id else null end,
    'memberName', case when auth.role() = 'service_role' or public.is_rd_firebase_admin() then wm.full_name else null end,
    'walletMemberId', case when auth.role() = 'service_role' or public.is_rd_firebase_admin() then b.wallet_member_uuid::text else null end,
    'walletMemberCode', case when auth.role() = 'service_role' or public.is_rd_firebase_admin() then wm.member_id else null end,
    'walletMemberName', case when auth.role() = 'service_role' or public.is_rd_firebase_admin() then wm.full_name else null end,
    'scheduledDate', b.scheduled_date::text,
    'scheduledStartTime', b.scheduled_start_time,
    'scheduledEndTime', b.scheduled_end_time,
    'durationMinutes', b.duration_minutes,
    'status', b.status,
    'mode', b.mode,
    'actualStartTime', b.actual_start_time,
    'startMethod', b.start_method,
    'sessionId', b.session_id,
    'cancelledAt', b.cancelled_at,
    'cancellationReason', b.cancellation_reason,
    'advanceRefundStatus', b.advance_refund_status,
    'refundedCashInr', coalesce(b.refunded_cash_inr, 0),
    'refundedUpiInr', coalesce(b.refunded_upi_inr, 0),
    'refundedAtIso', b.refunded_at,
    'refundedBy', b.refunded_by,
    'refundReferenceNote', b.refund_reference_note,
    'tier', b.tier,
    'tokenNumber', b.token_number,
    'tokenDisplay', b.token_display,
    'businessDate', b.business_date::text,
    'foodItems', coalesce(b.food_items, '[]'::jsonb),
    'paymentStatus', b.payment_status,
    'paidAmountInr', b.paid_amount_inr,
    'version', b.version,
    'createdAt', b.created_at,
    'updatedAt', b.updated_at
  )
  from public.bookings b
  join public.stations st on st.id = b.station_id
  left join public.wallet_members wm on wm.id = b.wallet_member_uuid
  where b.id = p_booking_id
    and (auth.role() = 'service_role' or public.is_rd_firebase_staff());
$function$;

CREATE OR REPLACE FUNCTION public.rd_session_json(p_session_id text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select jsonb_build_object(
    'id', s.id,
    'stationId', s.station_id,
    'stationName', st.name,
    'stationLabel', st.label,
    'setupTypeId', s.setup_type_id,
    'setupTitle', s.setup_title,
    'platform', s.platform,
    'playerCount', s.player_count,
    'initialPlayerCount', s.initial_player_count,
    'assignedPlayerSlots', s.assigned_player_slots,
    'originSessionId', s.origin_session_id,
    'parentSessionId', s.parent_session_id,
    'segmentStartTime', s.segment_start_time,
    'segmentPauseSeconds', s.segment_pause_seconds,
    'actualStartTime', s.actual_start_time,
    'startTime', s.start_time,
    'endTime', coalesce(s.end_time::text, ''),
    'plannedDurationMinutes', s.planned_duration_minutes,
    'durationMinutes', s.planned_duration_minutes,
    'mode', s.mode,
    'currentEndTime', coalesce(s.current_end_time::text, ''),
    'finalEndTime', s.final_end_time,
    'isPaused', s.is_paused,
    'currentPauseStart', s.current_pause_start,
    'totalPauseSeconds', s.total_pause_seconds,
    'status', s.status,
    'customerName', s.customer_name,
    'customerPhone', s.customer_phone,
    'startMethod', s.start_method,
    'bookingId', s.booking_id,
    'groupId', s.group_id,
    'tokenNumber', s.token_number,
    'tokenDisplay', s.token_display,
    'businessDate', s.business_date::text,
    'memberId', case when auth.role() = 'service_role' or public.is_rd_firebase_admin() then s.wallet_member_uuid::text else null end,
    'memberCode', case when auth.role() = 'service_role' or public.is_rd_firebase_admin() then wm.member_id else null end,
    'version', s.version,
    'extensions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', e.id, 'sessionId', e.session_id, 'addedMinutes', e.added_minutes, 'createdAt', e.created_at
      ) order by e.created_at asc)
      from public.session_extensions e where e.session_id = s.id
    ), '[]'::jsonb),
    'playerChanges', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', c.id, 'sessionId', c.session_id, 'delta', c.delta, 'newPlayerCount', c.new_player_count,
        'timestamp', c.changed_at, 'createdAt', c.created_at
      ) order by c.changed_at asc)
      from public.session_player_changes c where c.session_id = s.id
    ), '[]'::jsonb),
    'pauseIntervals', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id, 'sessionId', p.session_id, 'pausedAt', p.paused_at, 'resumedAt', p.resumed_at,
        'durationSeconds', p.duration_seconds, 'createdAt', p.created_at
      ) order by p.paused_at asc)
      from public.session_pause_intervals p where p.session_id = s.id
    ), '[]'::jsonb),
    'transfers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', t.id,
        'sessionId', t.session_id,
        'sourceSessionId', t.source_session_id,
        'targetSessionId', t.target_session_id,
        'fromStationId', t.from_station_id,
        'fromStationName', t.from_station_name,
        'toStationId', t.to_station_id,
        'toStationName', t.to_station_name,
        'transferredPlayerCount', t.transferred_player_count,
        'transferredPlayerSlots', t.transferred_player_slots,
        'segmentElapsedSeconds', t.segment_elapsed_seconds,
        'previousVersion', t.previous_version,
        'newVersion', t.new_version,
        'actorUid', t.actor_uid,
        'reason', t.reason,
        'markSourceOutOfService', t.mark_source_out_of_service,
        'transferredAt', t.transferred_at,
        'createdAt', t.created_at
      ) order by t.transferred_at asc, t.created_at asc)
      from public.session_transfers t
      where t.session_id = s.id
         or t.source_session_id = s.id
         or t.target_session_id = s.id
    ), '[]'::jsonb),
    'foodOrders', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', sfo.id,
        'sessionId', sfo.session_id,
        'foodItemId', sfo.food_item_id,
        'foodName', sfo.food_name_snapshot,
        'category', coalesce(nullif(sfo.category_id_snapshot, ''), sfo.category_snapshot),
        'categoryLabel', sfo.category_label_snapshot,
        'categoryId', coalesce(nullif(sfo.category_id_snapshot, ''), sfo.category_snapshot),
        'categoryName', sfo.category_label_snapshot,
        'itemType', sfo.item_type_snapshot,
        'quantity', sfo.quantity,
        'source', sfo.source,
        'createdAt', sfo.created_at,
        'updatedAt', sfo.updated_at
      ) order by sfo.created_at asc, sfo.food_item_id asc)
      from public.session_food_orders sfo where sfo.session_id = s.id
    ), '[]'::jsonb),
    'billingDraft', public.rd_session_billing_draft_json(s.id),
    'sessionBill', (
      select public.rd_session_bill_json(sb.id)
      from public.session_bills sb
      where sb.session_id = s.id
      limit 1
    ),
    'pendingFoodBill', (
      select public.rd_session_pending_food_bill_json(sp.id)
      from public.session_pending_food_bills sp
      where sp.session_id = s.id
      limit 1
    ),
    'hasUnbilledFood', public.rd_session_has_unbilled_food(s.id),
    'createdAt', s.created_at,
    'updatedAt', s.updated_at
  )
  from public.sessions s
  join public.stations st on st.id = s.station_id
  left join public.wallet_members wm on wm.id = s.wallet_member_uuid
  where s.id = p_session_id
    and (auth.role() = 'service_role' or public.is_rd_firebase_staff());
$function$;

CREATE OR REPLACE FUNCTION public.rd_session_bill_json(p_bill_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select case
    when p_bill_id is null then null::jsonb
    when not (auth.role() = 'service_role' or public.is_rd_firebase_staff()) then null::jsonb
    else (
      select jsonb_build_object(
        'id', sb.id::text,
        'billNumber', sb.bill_number,
        'sessionId', sb.session_id,
        'bookingId', sb.booking_id,
        'bookingGroupId', sb.booking_group_id,
        'bookingFoodClaimed', (sb.booking_food_claimed or coalesce(sb.was_booking_food_claimed, false)),
        'businessDate', sb.business_date::text,
        'tokenNumber', sb.token_number,
        'tokenDisplay', sb.token_display,
        'stationId', sb.station_id,
        'setupNameSnapshot', sb.setup_name_snapshot,
        'setupTitleSnapshot', sb.setup_title_snapshot,
        'platformSnapshot', sb.platform_snapshot,
        'playerCountSnapshot', sb.player_count_snapshot,
        'customerNameSnapshot', sb.customer_name_snapshot,
        'customerPhoneSnapshot', sb.customer_phone_snapshot,
        'walletMemberId', case when auth.role() = 'service_role' or public.is_rd_firebase_admin() then s.wallet_member_uuid::text else null end,
        'walletMemberCode', case when auth.role() = 'service_role' or public.is_rd_firebase_admin() then wm.member_id else null end,
        'walletMemberName', case when auth.role() = 'service_role' or public.is_rd_firebase_admin() then wm.full_name else null end,
        'actualPlayedSeconds', sb.actual_played_seconds,
        'actualDurationDisplay', sb.actual_duration_display,
        'totalPauseSecondsSnapshot', sb.total_pause_seconds_snapshot,
        'foodSubtotalInr', sb.food_subtotal_inr,
        'gameplayAmountInr', sb.gameplay_amount_inr,
        'gameChargeInr', sb.gameplay_amount_inr,
        'finalTotalInr', sb.final_total_inr,
        'currency', 'INR',
        'printStatus', sb.print_status,
        'lastPrintJobId', sb.last_print_job_id::text,
        'printAttempts', sb.print_attempts,
        'printedAtIso', sb.printed_at,
        'lastPrintError', sb.last_print_error,
        'isVoided', sb.is_voided,
        'voidedAtIso', sb.voided_at,
        'voidedBy', sb.voided_by,
        'voidReason', sb.void_reason,
        'refundMethod', sb.refund_method,
        'refundCashInr', coalesce(sb.refund_cash_inr, 0),
        'refundUpiInr', coalesce(sb.refund_upi_inr, 0),
        'refundWalletInr', coalesce(sb.refund_wallet_inr, 0),
        'createdBy', sb.created_by,
        'createdAtIso', sb.created_at,
        'items', coalesce((
          select jsonb_agg(
            jsonb_build_object(
              'id', sbi.id::text,
              'billId', sbi.bill_id::text,
              'foodItemId', sbi.food_item_id,
              'foodNameSnapshot', sbi.food_name_snapshot,
              'categorySnapshot', coalesce(nullif(sbi.category_id_snapshot, ''), sbi.category_snapshot),
              'categoryLabelSnapshot', sbi.category_label_snapshot,
              'categoryIdSnapshot', coalesce(nullif(sbi.category_id_snapshot, ''), sbi.category_snapshot),
              'categoryNameSnapshot', sbi.category_label_snapshot,
              'itemTypeSnapshot', sbi.item_type_snapshot,
              'sourceTypeSnapshot', sbi.source_type_snapshot,
              'bookingQuantity', sbi.booking_quantity,
              'sessionQuantity', sbi.session_quantity,
              'quantity', sbi.quantity,
              'unitPriceSnapshotInr', sbi.unit_price_snapshot_inr,
              'lineTotalInr', sbi.line_total_inr,
              'sortOrder', sbi.sort_order,
              'createdAtIso', sbi.created_at
            )
            order by sbi.sort_order asc, sbi.created_at asc
          )
          from public.session_bill_items sbi
          where sbi.bill_id = sb.id
        ), '[]'::jsonb),
        'printJobs', coalesce((
          select jsonb_agg(
            jsonb_build_object(
              'id', spj.id::text,
              'billId', spj.bill_id::text,
              'jobType', spj.job_type,
              'idempotencyKey', spj.idempotency_key,
              'status', spj.status,
              'printerConnectionType', spj.printer_connection_type,
              'printerDeviceName', spj.printer_device_name,
              'errorMessage', spj.error_message,
              'printedAtIst', spj.printed_at_ist,
              'actorUid', spj.actor_uid,
              'createdAtIso', spj.created_at,
              'updatedAtIso', spj.updated_at
            )
            order by spj.created_at desc
          )
          from public.session_bill_print_jobs spj
          where spj.bill_id = sb.id
        ), '[]'::jsonb)
      )
      from public.session_bills sb
      join public.sessions s on s.id = sb.session_id
      left join public.wallet_members wm on wm.id = s.wallet_member_uuid
      where sb.id = p_bill_id
    )
  end;
$function$;

-- ------------------------------------------------------------------------------
-- 6. Mode-Gated Counter POS & Session / Booking Operational RPCs
-- ------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rd_pos_create_bill(p_payload jsonb DEFAULT '{}'::jsonb, p_mutation_id text DEFAULT NULL::text, p_client_timestamp timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor text := rd_internal.require_staff_mode('posBills');
  v_mutation_id text := coalesce(
    nullif(trim(p_mutation_id), ''),
    nullif(trim(p_payload->>'mutationId'), ''),
    'posmut_' || replace(gen_random_uuid()::text, '-', '')
  );
  v_payload_hash text;
  v_existing jsonb;
  v_existing_actor text;
  v_existing_hash text;
  v_now timestamptz := now();
  v_business_date date := (v_now at time zone 'Asia/Kolkata')::date;
  v_lines_raw jsonb;
  v_food_lines_raw jsonb;
  v_has_setup_lines boolean := false;
  v_has_food_lines boolean := false;
  v_pricing jsonb;
  v_food_pricing jsonb;
  v_payment_input jsonb;
  v_resolved_pay jsonb;
  v_init_subtotal integer := 0;
  v_ext_subtotal integer := 0;
  v_food_subtotal integer := 0;
  v_bill_total integer := 0;
  v_cash_amt integer;
  v_upi_amt integer;
  v_pay_mode text;
  v_ref_note text;
  v_bill_id uuid := gen_random_uuid();
  v_bill_number text;
  v_pay_group_id uuid := gen_random_uuid();
  v_customer_name text;
  v_customer_phone text;
  v_member_key text;
  v_member public.wallet_members%rowtype;
  v_wallet_member_uuid uuid := null;
  v_line jsonb;
  v_result jsonb;
begin
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Payload must be a JSON object.' using errcode = '22023';
  end if;

  v_payload_hash := public.rd_pos_payload_hash(p_payload);
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('pos_mut:' || v_mutation_id));

  select r.result, r.actor_uid, r.payload_hash
  into v_existing, v_existing_actor, v_existing_hash
  from public.pos_mutation_receipts r
  where r.mutation_id = v_mutation_id;

  if found then
    if v_existing_actor <> v_actor then
      raise exception 'Mutation ID belongs to another user.' using errcode = '42501';
    end if;
    if v_existing_hash <> v_payload_hash then
      raise exception 'Duplicate mutation ID (%) cannot be reused with a different payload.',
        v_mutation_id using errcode = '23505';
    end if;
    return v_existing;
  end if;

  v_member_key := coalesce(
    nullif(trim(p_payload->>'walletMemberUuid'), ''),
    nullif(trim(p_payload->>'memberId'), ''),
    nullif(trim(p_payload->>'memberCode'), '')
  );

  if v_member_key is not null and not (
    coalesce(nullif(auth.jwt() ->> 'role', ''), nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''), auth.role()) = 'service_role'
    or rd_internal.is_rd_firebase_admin()
  ) then
    raise exception 'Staff accounts cannot link Digital Wallet members to POS bills.' using errcode = '42501';
  end if;

  if v_member_key is not null then
    select *
    into v_member
    from public.wallet_members wm
    where wm.id::text = v_member_key
       or lower(wm.member_id) = lower(v_member_key)
    limit 1;

    if not found then
      raise exception 'Digital Wallet member card (%) not found.', v_member_key using errcode = 'P0002';
    end if;

    if v_member.membership_status in ('BLOCKED', 'ARCHIVED') then
      raise exception 'Cannot link bill to a blocked or archived member card.' using errcode = '42501';
    end if;
    if v_member.membership_status = 'EXPIRED' or v_member.expires_at <= v_now then
      raise exception 'Cannot link bill to an expired membership card. Renew membership first.' using errcode = '22023';
    end if;

    v_wallet_member_uuid := v_member.id;
  end if;

  v_lines_raw := p_payload->'lines';
  v_food_lines_raw := p_payload->'foodLines';

  if v_lines_raw is not null and jsonb_typeof(v_lines_raw) <> 'null' then
    if jsonb_typeof(v_lines_raw) <> 'array' then
      raise exception 'lines must be a JSON array.' using errcode = '22023';
    end if;
    v_has_setup_lines := jsonb_array_length(v_lines_raw) > 0;
  end if;

  if v_food_lines_raw is not null and jsonb_typeof(v_food_lines_raw) <> 'null' then
    if jsonb_typeof(v_food_lines_raw) <> 'array' then
      raise exception 'foodLines must be a JSON array.' using errcode = '22023';
    end if;
    v_has_food_lines := jsonb_array_length(v_food_lines_raw) > 0;
  end if;

  if not v_has_setup_lines and not v_has_food_lines then
    raise exception 'At least one POS setup or food item is required.' using errcode = '22023';
  end if;

  if v_has_setup_lines then
    v_pricing := public.rd_pos_calculate_validated_lines(v_lines_raw);
    v_init_subtotal := (v_pricing->>'initialSubtotalInr')::integer;
    v_ext_subtotal := (v_pricing->>'extensionSubtotalInr')::integer;
  else
    v_pricing := jsonb_build_object('initialSubtotalInr', 0, 'extensionSubtotalInr', 0, 'totalAmountInr', 0, 'lines', '[]'::jsonb);
  end if;

  v_food_pricing := public.rd_pos_calculate_validated_food_lines(v_food_lines_raw);
  v_food_subtotal := (v_food_pricing->>'foodSubtotalInr')::integer;
  v_bill_total := v_init_subtotal + v_ext_subtotal + v_food_subtotal;

  v_payment_input := case
    when p_payload ? 'payment' and jsonb_typeof(p_payload->'payment') = 'object'
      then p_payload->'payment'
    else jsonb_build_object(
      'mode', p_payload->>'paymentMode',
      'manualCashAmountInr', p_payload->>'manualCashAmountInr',
      'cashAmountInr', p_payload->>'cashAmountInr',
      'upiAmountInr', p_payload->>'upiAmountInr',
      'referenceNote', p_payload->>'referenceNote'
    )
  end;

  if not (
    coalesce(nullif(auth.jwt() ->> 'role', ''), nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''), auth.role()) = 'service_role'
    or rd_internal.is_rd_firebase_admin()
  ) then
    if coalesce((p_payload->>'allowPartialDue')::boolean, false)
       or upper(coalesce(v_payment_input->>'mode', '')) in ('FULL_WALLET', 'PARTIAL_WALLET', 'DUE', 'UNPAID')
       or coalesce(nullif(trim(v_payment_input->>'walletAmountInr'), '')::bigint, 0) > 0 then
      raise exception 'Staff accounts can only collect Cash or UPI counter POS bills.' using errcode = '42501';
    end if;
  end if;

  v_resolved_pay := public.rd_pos_resolve_payment_split(v_payment_input, v_bill_total);
  v_pay_mode := v_resolved_pay->>'paymentMode';
  v_cash_amt := (v_resolved_pay->>'cashAmountInr')::integer;
  v_upi_amt := (v_resolved_pay->>'upiAmountInr')::integer;
  v_ref_note := nullif(trim(v_resolved_pay->>'referenceNote'), '');

  v_bill_number := public.rd_pos_next_rd_bill_id();
  v_customer_name := coalesce(nullif(trim(p_payload->>'customerName'), ''), 'Walk-in Customer');
  v_customer_phone := nullif(trim(p_payload->>'customerPhone'), '');

  insert into public.pos_bills (
    id, bill_number, business_date, customer_name, customer_phone, wallet_member_uuid,
    initial_subtotal_inr, extension_subtotal_inr, food_subtotal_inr, total_amount_inr,
    cash_paid_total_inr, upi_paid_total_inr, total_received_inr,
    payment_mode, payment_status, correction_count,
    pricing_snapshot_at, pricing_version, mutation_id, version,
    created_by, created_at, updated_by, updated_at
  ) values (
    v_bill_id, v_bill_number, v_business_date, v_customer_name, v_customer_phone, v_wallet_member_uuid,
    v_init_subtotal, v_ext_subtotal, v_food_subtotal, v_bill_total,
    v_cash_amt, v_upi_amt, v_cash_amt + v_upi_amt,
    v_pay_mode, 'PAID', 0,
    v_now, '2026-pos-food-catalog-v3:' || public.rd_food_catalog_version(), v_mutation_id, 1,
    v_actor, v_now, v_actor, v_now
  );

  if v_wallet_member_uuid is not null then
    insert into public.wallet_member_audit (
      member_uuid, event_type, actor_uid, before_state, after_state, reason
    ) values (
      v_wallet_member_uuid,
      'RECORD_LINKED',
      v_actor,
      jsonb_build_object('recordType', 'POS_BILL', 'recordId', v_bill_id::text, 'previousMemberUuid', null),
      jsonb_build_object(
        'recordType', 'POS_BILL',
        'recordId', v_bill_id::text,
        'billNumber', v_bill_number,
        'memberId', v_member.id::text,
        'memberCode', v_member.member_id
      ),
      'Linked POS bill ' || v_bill_number || ' during checkout'
    );
  end if;

  for v_line in select value from jsonb_array_elements(v_pricing->'lines')
  loop
    insert into public.pos_bill_items (
      bill_id, setup_id, setup_code_snapshot, setup_name_snapshot,
      category_snapshot, category_label_snapshot, platform_snapshot, player_count,
      initial_hours, initial_duration_minutes, extension_count, extended_minutes,
      total_duration_minutes, hourly_rate_snapshot_inr, extension_rate_snapshot_inr,
      base_amount_inr, extension_amount_inr, line_total_inr,
      product_sku, duration_minutes, quantity, unit_price_snapshot_inr,
      sort_order, created_at
    ) values (
      v_bill_id, v_line->>'setupId', v_line->>'setupCodeSnapshot', v_line->>'setupNameSnapshot',
      v_line->>'categorySnapshot', v_line->>'categoryLabelSnapshot', v_line->>'platformSnapshot',
      (v_line->>'playerCount')::smallint, (v_line->>'initialHours')::integer,
      (v_line->>'initialDurationMinutes')::integer, (v_line->>'extensionCount')::integer,
      (v_line->>'extendedMinutes')::integer, (v_line->>'totalDurationMinutes')::integer,
      (v_line->>'hourlyRateSnapshotInr')::integer, (v_line->>'extensionRateSnapshotInr')::integer,
      (v_line->>'baseAmountInr')::integer, (v_line->>'extensionAmountInr')::integer,
      (v_line->>'lineTotalInr')::integer,
      nullif(trim(v_line->>'productSku'), ''),
      nullif(trim(v_line->>'durationMinutes'), '')::integer,
      coalesce(nullif(trim(v_line->>'quantity'), '')::integer, 1),
      nullif(trim(v_line->>'unitPriceSnapshotInr'), '')::integer,
      (v_line->>'sortOrder')::integer, v_now
    );
  end loop;

  for v_line in select value from jsonb_array_elements(v_food_pricing->'foodLines')
  loop
    insert into public.pos_bill_food_items (
      bill_id, food_item_id, food_name_snapshot,
      category_snapshot, category_label_snapshot, category_id_snapshot, item_type_snapshot,
      unit_price_snapshot_inr, quantity, line_total_inr,
      sort_order, created_at
    ) values (
      v_bill_id,
      v_line->>'foodItemId',
      v_line->>'foodNameSnapshot',
      v_line->>'categorySnapshot',
      v_line->>'categoryLabelSnapshot',
      v_line->>'categoryIdSnapshot',
      coalesce(nullif(v_line->>'itemTypeSnapshot', ''), 'FOOD'),
      (v_line->>'unitPriceSnapshotInr')::integer,
      (v_line->>'quantity')::integer,
      (v_line->>'lineTotalInr')::integer,
      (v_line->>'sortOrder')::integer,
      v_now
    );
  end loop;

  if v_cash_amt > 0 then
    insert into public.pos_bill_payments (
      bill_id, payment_group_id, entry_type, method, amount_inr,
      reference_note, recorded_at, actor_uid, mutation_id
    ) values (
      v_bill_id, v_pay_group_id, 'INITIAL', 'CASH', v_cash_amt,
      v_ref_note, v_now, v_actor, v_mutation_id
    );
  end if;

  if v_upi_amt > 0 then
    insert into public.pos_bill_payments (
      bill_id, payment_group_id, entry_type, method, amount_inr,
      reference_note, recorded_at, actor_uid, mutation_id
    ) values (
      v_bill_id, v_pay_group_id, 'INITIAL', 'UPI', v_upi_amt,
      v_ref_note, v_now, v_actor, v_mutation_id
    );
  end if;

  v_result := jsonb_build_object(
    'ok', true,
    'paymentGroupId', v_pay_group_id::text,
    'bill', public.rd_pos_bill_json(v_bill_id)
  );

  perform public.rd_pos_record_mutation_result(
    v_mutation_id, 'pos_create_bill', v_bill_id, v_payload_hash, v_result, v_actor, p_client_timestamp
  );

  return v_result;
end;
$function$;

CREATE OR REPLACE FUNCTION public.rd_pos_create_bill_with_wallet(p_business_date date, p_customer_name text, p_customer_phone text, p_initial_subtotal_inr integer, p_extension_subtotal_inr integer, p_cash_amount_inr integer, p_upi_amount_inr integer, p_wallet_amount_inr bigint, p_wallet_member_uuid uuid, p_payment_mode text, p_mutation_id text, p_allow_partial_due boolean DEFAULT false, p_note text DEFAULT NULL::text, p_food_subtotal_inr integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor_uid text;
  v_now timestamptz := pg_catalog.now();
  v_total_inr bigint;
  v_received_inr bigint;
  v_due_inr bigint;
  v_status text;
  v_existing public.pos_bills%rowtype;
  v_member public.wallet_members%rowtype;
  v_wallet public.member_wallets%rowtype;
  v_wallet_tx_id uuid;
  v_bill_id uuid;
  v_bill_number text;
  v_pay_group_id uuid := pg_catalog.gen_random_uuid();
  v_prev_balance bigint;
  v_new_balance bigint;
  v_cash bigint := coalesce(p_cash_amount_inr, 0)::bigint;
  v_upi bigint := coalesce(p_upi_amount_inr, 0)::bigint;
  v_wallet_amt bigint := coalesce(p_wallet_amount_inr, 0);
  v_food bigint := coalesce(p_food_subtotal_inr, 0)::bigint;
  v_mut_id text := btrim(coalesce(p_mutation_id, ''));
  v_clean_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  v_actor_uid := rd_internal.require_staff_mode('posBills');

  if length(v_mut_id) < 8 then
    raise exception 'A valid mutation_id is required.' using errcode = '22023';
  end if;

  if p_initial_subtotal_inr is null or p_initial_subtotal_inr < 0 then
    raise exception 'initial_subtotal_inr cannot be negative.' using errcode = '22023';
  end if;

  if coalesce(p_extension_subtotal_inr, 0) < 0
     or v_food < 0
     or v_cash < 0
     or v_upi < 0
     or v_wallet_amt < 0 then
    raise exception 'Payment and subtotal amounts cannot be negative.' using errcode = '22023';
  end if;

  v_total_inr := p_initial_subtotal_inr::bigint + coalesce(p_extension_subtotal_inr, 0)::bigint + v_food;
  if v_total_inr <= 0 then
    raise exception 'Bill total must be positive.' using errcode = '22023';
  end if;

  if not (
    coalesce(nullif(auth.jwt() ->> 'role', ''), nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''), auth.role()) = 'service_role'
    or rd_internal.is_rd_firebase_admin()
  ) then
    if p_wallet_member_uuid is not null
       or v_wallet_amt > 0
       or coalesce(p_allow_partial_due, false)
       or p_payment_mode in ('FULL_WALLET', 'PARTIAL_WALLET') then
      raise exception 'Staff accounts can only collect Cash or UPI walk-in POS bills without wallet or due balances.' using errcode = '42501';
    end if;
  end if;

  if p_payment_mode not in ('FULL_CASH', 'FULL_UPI', 'PARTIAL_CASH_UPI', 'FULL_WALLET', 'PARTIAL_WALLET') then
    raise exception 'Unsupported payment_mode %.', coalesce(p_payment_mode, '<null>') using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('rd_pos_create_bill_with_wallet:' || v_mut_id));

  -- Idempotent replay & conflicting payload guard
  select * into v_existing
  from public.pos_bills
  where mutation_id = v_mut_id;

  if found then
    if v_existing.total_amount_inr::bigint <> v_total_inr
       or v_existing.cash_paid_total_inr::bigint <> v_cash
       or v_existing.upi_paid_total_inr::bigint <> v_upi
       or coalesce(v_existing.wallet_paid_total_inr, 0)::bigint <> v_wallet_amt
       or v_existing.wallet_member_uuid is distinct from p_wallet_member_uuid
       or v_existing.payment_mode <> p_payment_mode then
      raise exception 'Idempotency key (mutation_id) has already been used with different bill details.'
        using errcode = '23505';
    end if;

    return jsonb_build_object(
      'idempotentReplay', true,
      'billId', v_existing.id,
      'billNumber', v_existing.bill_number,
      'paymentStatus', v_existing.payment_status,
      'totalAmountInr', v_existing.total_amount_inr,
      'foodSubtotalInr', v_existing.food_subtotal_inr,
      'cashPaidInr', v_existing.cash_paid_total_inr,
      'upiPaidInr', v_existing.upi_paid_total_inr,
      'walletPaidInr', v_existing.wallet_paid_total_inr,
      'totalReceivedInr', v_existing.total_received_inr,
      'amountDueInr', v_existing.amount_due_inr
    );
  end if;

  v_received_inr := v_cash + v_upi + v_wallet_amt;

  if v_received_inr > v_total_inr then
    raise exception 'Total payment (₹%) exceeds bill total (₹%).', v_received_inr, v_total_inr
      using errcode = '22023';
  end if;

  v_due_inr := v_total_inr - v_received_inr;
  if v_due_inr > 0 and not coalesce(p_allow_partial_due, false) then
    raise exception 'Payment incomplete. ₹% remaining. Collect the balance using Cash or UPI.', v_due_inr
      using errcode = '22023';
  end if;

  v_status := case
    when v_due_inr = 0 then 'PAID'
    when v_received_inr > 0 then 'PARTIALLY_PAID'
    else 'UNPAID'
  end;

  -- Enforce strict mode consistency matching table CHECK constraints.
  if (p_payment_mode = 'FULL_CASH' and (v_wallet_amt <> 0 or v_upi <> 0 or (v_status = 'PAID' and v_cash <> v_total_inr)))
     or (p_payment_mode = 'FULL_UPI' and (v_wallet_amt <> 0 or v_cash <> 0 or (v_status = 'PAID' and v_upi <> v_total_inr)))
     or (p_payment_mode = 'PARTIAL_CASH_UPI' and (v_wallet_amt <> 0 or v_cash <= 0 or v_upi <= 0))
     or (p_payment_mode = 'FULL_WALLET' and (p_wallet_member_uuid is null or v_cash <> 0 or v_upi <> 0 or (v_wallet_amt <= 0 and v_status <> 'UNPAID')))
     or (p_payment_mode = 'PARTIAL_WALLET' and (p_wallet_member_uuid is null or (v_wallet_amt <= 0 and v_cash <= 0 and v_upi <= 0 and v_status <> 'UNPAID'))) then
    raise exception 'Payment amounts do not match payment_mode %.', p_payment_mode using errcode = '22023';
  end if;

  -- Lock member & wallet strictly before debiting or inserting bill rows.
  if v_wallet_amt > 0 then
    if p_wallet_member_uuid is null then
      raise exception 'A wallet member must be selected for wallet payments.' using errcode = '22023';
    end if;

    select * into v_member
    from public.wallet_members
    where id = p_wallet_member_uuid
    for update;

    if not found then
      raise exception 'Wallet member not found.' using errcode = 'P0002';
    end if;

    if v_member.membership_status <> 'ACTIVE' then
      raise exception 'Wallet member membership is % and cannot be debited.', v_member.membership_status
        using errcode = '22023';
    end if;

    if v_member.expires_at <= v_now then
      raise exception 'Wallet member membership has expired and cannot be debited.'
        using errcode = '22023';
    end if;

    select * into v_wallet
    from public.member_wallets
    where member_uuid = p_wallet_member_uuid
    for update;

    if not found then
      raise exception 'Member wallet account not found.' using errcode = 'P0002';
    end if;

    if v_wallet.wallet_status <> 'ACTIVE' then
      raise exception 'Member wallet is % and cannot be debited.', v_wallet.wallet_status
        using errcode = '22023';
    end if;

    if v_wallet.balance_inr < v_wallet_amt then
      raise exception 'Wallet balance is insufficient. ₹% available; ₹% remaining. Collect the balance using Cash or UPI.',
        v_wallet.balance_inr,
        greatest(0::bigint, v_total_inr - v_wallet.balance_inr - v_cash - v_upi)
        using errcode = '22023';
    end if;

    v_prev_balance := v_wallet.balance_inr;
    v_new_balance := v_prev_balance - v_wallet_amt;
  end if;

  v_bill_number := public.rd_pos_next_rd_bill_id();

  insert into public.pos_bills (
    bill_number,
    business_date,
    customer_name,
    customer_phone,
    initial_subtotal_inr,
    extension_subtotal_inr,
    food_subtotal_inr,
    total_amount_inr,
    cash_paid_total_inr,
    upi_paid_total_inr,
    wallet_paid_total_inr,
    wallet_member_uuid,
    total_received_inr,
    amount_due_inr,
    payment_mode,
    payment_status,
    mutation_id,
    created_by,
    updated_by
  ) values (
    v_bill_number,
    coalesce(p_business_date, (v_now at time zone 'Asia/Kolkata')::date),
    coalesce(nullif(btrim(p_customer_name), ''), 'Walk-in Customer'),
    nullif(btrim(coalesce(p_customer_phone, '')), ''),
    p_initial_subtotal_inr,
    coalesce(p_extension_subtotal_inr, 0),
    v_food::integer,
    v_total_inr::integer,
    v_cash::integer,
    v_upi::integer,
    v_wallet_amt,
    p_wallet_member_uuid,
    v_received_inr::integer,
    v_due_inr,
    p_payment_mode,
    v_status,
    v_mut_id,
    v_actor_uid,
    v_actor_uid
  )
  returning id into v_bill_id;

  if v_wallet_amt > 0 then
    update public.member_wallets
    set balance_inr = v_new_balance, updated_at = v_now
    where id = v_wallet.id;

    insert into public.wallet_transactions (
      wallet_id,
      member_uuid,
      transaction_type,
      direction,
      amount_inr,
      previous_balance_inr,
      resulting_balance_inr,
      source_type,
      source_id,
      pos_bill_id,
      payment_method,
      payment_reference,
      idempotency_key,
      actor_uid,
      notes
    ) values (
      v_wallet.id,
      p_wallet_member_uuid,
      'BILL_DEBIT',
      'DEBIT',
      v_wallet_amt,
      v_prev_balance,
      v_new_balance,
      'POS_BILL',
      v_bill_id::text,
      v_bill_id,
      'WALLET',
      v_bill_number,
      'pos_bill:' || v_mut_id,
      v_actor_uid,
      v_clean_note
    )
    returning id into v_wallet_tx_id;

    insert into public.pos_bill_payments (
      bill_id,
      payment_group_id,
      entry_type,
      method,
      amount_inr,
      wallet_transaction_id,
      reference_note,
      actor_uid,
      mutation_id
    ) values (
      v_bill_id,
      v_pay_group_id,
      'INITIAL',
      'WALLET',
      v_wallet_amt::integer,
      v_wallet_tx_id,
      v_clean_note,
      v_actor_uid,
      v_mut_id
    );

    insert into public.wallet_member_audit (
      member_uuid,
      event_type,
      actor_uid,
      before_state,
      after_state,
      reason
    ) values (
      p_wallet_member_uuid,
      'BILL_DEBIT',
      v_actor_uid,
      jsonb_build_object('balanceInr', v_prev_balance),
      jsonb_build_object(
        'balanceInr', v_new_balance,
        'sourceType', 'POS_BILL',
        'billId', v_bill_id,
        'billNumber', v_bill_number,
        'walletAmountInr', v_wallet_amt,
        'walletTxId', v_wallet_tx_id
      ),
      'POS bill settlement ' || v_bill_number
    );
  end if;

  if v_cash > 0 then
    insert into public.pos_bill_payments (
      bill_id,
      payment_group_id,
      entry_type,
      method,
      amount_inr,
      reference_note,
      actor_uid,
      mutation_id
    ) values (
      v_bill_id,
      v_pay_group_id,
      'INITIAL',
      'CASH',
      v_cash::integer,
      v_clean_note,
      v_actor_uid,
      v_mut_id
    );
  end if;

  if v_upi > 0 then
    insert into public.pos_bill_payments (
      bill_id,
      payment_group_id,
      entry_type,
      method,
      amount_inr,
      reference_note,
      actor_uid,
      mutation_id
    ) values (
      v_bill_id,
      v_pay_group_id,
      'INITIAL',
      'UPI',
      v_upi::integer,
      v_clean_note,
      v_actor_uid,
      v_mut_id
    );
  end if;

  return jsonb_build_object(
    'idempotentReplay', false,
    'billId', v_bill_id,
    'billNumber', v_bill_number,
    'paymentStatus', v_status,
    'totalAmountInr', v_total_inr,
    'foodSubtotalInr', v_food,
    'cashPaidInr', v_cash,
    'upiPaidInr', v_upi,
    'walletPaidInr', v_wallet_amt,
    'totalReceivedInr', v_received_inr,
    'amountDueInr', v_due_inr,
    'walletTransactionId', v_wallet_tx_id,
    'walletBalanceAfterInr', v_new_balance
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.rd_finalize_session_bill(p_payload jsonb DEFAULT '{}'::jsonb, p_mutation_id text DEFAULT NULL::text, p_client_timestamp timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor text;
  v_mutation_id text := coalesce(nullif(btrim(p_mutation_id), ''), 'sb_mut_' || replace(gen_random_uuid()::text, '-', ''));
  v_existing_rec record;
  v_session_id text;
  v_exp_ver_text text;
  v_expected_ver bigint := null;
  v_has_game_key boolean := false;
  v_gameplay_raw jsonb;
  v_gameplay_text text;
  v_gameplay_inr integer := null;
  v_has_session_items boolean := false;
  v_has_overrides boolean := false;
  v_session public.sessions%rowtype;
  v_station public.stations%rowtype;
  v_saved_draft public.session_billing_drafts%rowtype;
  v_now timestamptz := now();
  v_close_boundary timestamptz;
  v_effective_now timestamptz;
  v_effective_end timestamptz;
  v_pause_end timestamptz;
  v_pause_seconds integer := 0;
  v_total_pause_seconds integer := 0;
  v_actual_played_seconds integer := 0;
  v_duration_display text;
  v_consolidated jsonb;
  v_line jsonb;
  v_food_subtotal integer := 0;
  v_final_total integer := 0;
  v_booking_food_claimed boolean := false;
  v_bill_id uuid;
  v_bill_number text;
  v_business_date date;
  v_sort_idx integer := 0;
  v_is_post_close boolean := false;
  v_result jsonb;
begin
  v_actor := public.rd_session_billing_require_staff();

  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Payload must be a JSON object.' using errcode = '22023';
  end if;

  v_session_id := nullif(btrim(coalesce(p_payload->>'sessionId', '')), '');
  if v_session_id is null then
    raise exception 'sessionId is required.' using errcode = '22023';
  end if;

  v_exp_ver_text := btrim(coalesce(p_payload->>'expectedVersion', ''));
  if v_exp_ver_text <> '' then
    if v_exp_ver_text !~ '^[0-9]+$' or length(v_exp_ver_text) > 18 then
      raise exception 'expectedVersion must be a valid non-negative integer.' using errcode = '22023';
    end if;
    v_expected_ver := v_exp_ver_text::bigint;
  end if;

  v_has_game_key := (p_payload ? 'gameChargeInr') or (p_payload ? 'gameplayAmountInr');
  if v_has_game_key then
    v_gameplay_raw := coalesce(p_payload->'gameChargeInr', p_payload->'gameplayAmountInr');
    if v_gameplay_raw is null or jsonb_typeof(v_gameplay_raw) not in ('number', 'string') then
      raise exception 'Game Charge is required and cannot be blank.' using errcode = '22023';
    end if;

    v_gameplay_text := btrim(coalesce(p_payload->>'gameChargeInr', p_payload->>'gameplayAmountInr', ''));
    if v_gameplay_text !~ '^[0-9]+$' or length(v_gameplay_text) > 8 then
      raise exception 'Game Charge must be a whole non-negative INR integer.' using errcode = '22023';
    end if;
    v_gameplay_inr := v_gameplay_text::integer;
    if v_gameplay_inr < 0 or v_gameplay_inr > 10000000 then
      raise exception 'Game Charge out of valid bounds (0..10000000).' using errcode = '22023';
    end if;
  end if;

  v_has_session_items := (p_payload ? 'sessionFoodItems');
  v_has_overrides := (p_payload ? 'bookingFoodOverrides');

  select operation, payload, result into v_existing_rec
  from public.mutation_receipts
  where mutation_id = v_mutation_id and actor_uid = v_actor;
  if found then
    if v_existing_rec.operation <> 'finalize_session_bill'
       or coalesce(v_existing_rec.payload, '{}'::jsonb) is distinct from p_payload then
      raise exception 'Idempotency conflict: mutation ID "%" was already used with a different payload.', v_mutation_id
        using errcode = '22023';
    end if;
    return v_existing_rec.result;
  end if;

  if exists (select 1 from public.mutation_receipts where mutation_id = v_mutation_id) then
    raise exception 'Mutation ID belongs to another user.' using errcode = '42501';
  end if;

  perform pg_advisory_xact_lock(hashtext('session_finalize:' || v_session_id));

  select * into v_session from public.sessions where id = v_session_id for update;
  if not found then
    raise exception 'Session % not found.', v_session_id;
  end if;

  if v_session.status in ('active', 'paused') then
    perform rd_internal.require_staff_mode(case when v_session.mode = 'OPEN_TIMER' then 'openTimer' else 'fixedTimer' end);
  else
    perform rd_internal.require_rd_admin();
  end if;

  if v_expected_ver is not null and v_session.version <> v_expected_ver then
    raise exception 'Session state changed concurrently (expected v%, actual v%). Refresh and review before ending.',
      v_expected_ver, v_session.version;
  end if;

  if v_session.status not in ('active', 'paused', 'completed') then
    raise exception 'Session % is in status "%" and cannot be billed.', v_session.id, v_session.status;
  end if;

  if exists (select 1 from public.session_bills sb where sb.session_id = v_session.id) then
    raise exception 'A final bill already exists for session %.', v_session.id;
  end if;

  v_is_post_close := (v_session.status = 'completed');

  select * into v_saved_draft
  from public.session_billing_drafts d
  where d.session_id = v_session.id;

  if v_gameplay_inr is null and found then
    v_gameplay_inr := v_saved_draft.game_charge_inr;
  end if;

  if v_gameplay_inr is null then
    raise exception 'Game Charge is required. Enter a whole non-negative INR amount (or 0 explicitly).'
      using errcode = '22023';
  end if;

  -- Sync any uncommitted UI draft inside the SAME atomic transaction.
  -- If downstream food validation or session completion raises, PostgreSQL rolls
  -- back the entire transaction so the previously saved draft remains untouched.
  if not v_is_post_close and (v_has_game_key or v_has_session_items or v_has_overrides) then
    perform public.rd_session_sync_draft_internal(
      v_session.id,
      v_actor,
      v_mutation_id,
      v_has_game_key,
      v_gameplay_inr,
      v_has_session_items,
      p_payload->'sessionFoodItems',
      v_has_overrides,
      p_payload->'bookingFoodOverrides'
    );
  end if;

  select * into v_station from public.stations where id = v_session.station_id;

  v_consolidated := public.rd_session_consolidate_food_internal(v_session.id, true);

  if not coalesce((v_consolidated->>'canFinalize')::boolean, false) then
    raise exception '%', coalesce(
      (v_consolidated->'blockingIssues'->>0),
      'One or more food items lack an active approved price.'
    );
  end if;

  v_food_subtotal := coalesce((v_consolidated->>'foodSubtotalInr')::integer, 0);
  v_final_total := v_gameplay_inr + v_food_subtotal;

  v_close_boundary := (((((coalesce(v_session.actual_start_time, v_session.start_time)) at time zone 'Asia/Kolkata')::date)::timestamp + time '23:30') at time zone 'Asia/Kolkata');
  v_effective_now := least(v_now, v_close_boundary);
  v_total_pause_seconds := greatest(0, coalesce(v_session.total_pause_seconds, 0));

  if not v_is_post_close then
    if v_session.is_paused and v_session.current_pause_start is not null then
      v_pause_end := greatest(v_session.current_pause_start, v_effective_now);
      v_pause_seconds := greatest(0, round(extract(epoch from (v_pause_end - v_session.current_pause_start)))::integer);
      update public.session_pause_intervals
      set resumed_at = v_pause_end,
          duration_seconds = v_pause_seconds
      where session_id = v_session.id
        and resumed_at is null;
      v_total_pause_seconds := v_total_pause_seconds + v_pause_seconds;
    end if;
    v_effective_end := v_effective_now;
  else
    v_effective_end := least(coalesce(v_session.final_end_time, v_session.completed_at, v_effective_now), v_close_boundary);
  end if;

  v_actual_played_seconds := greatest(
    0,
    floor(extract(epoch from (v_effective_end - coalesce(v_session.actual_start_time, v_session.start_time))))::integer - v_total_pause_seconds
  );
  v_duration_display := public.rd_session_format_duration_display(v_actual_played_seconds);

  for v_line in select value from jsonb_array_elements(coalesce(v_consolidated->'lines', '[]'::jsonb))
  loop
    if coalesce((v_line->>'bookingQuantity')::integer, 0) > 0 then
      v_booking_food_claimed := true;
    end if;
  end loop;

  v_bill_number := public.rd_session_next_bill_number();
  v_business_date := coalesce(v_session.business_date, (v_now at time zone 'Asia/Kolkata')::date);

  insert into public.session_bills (
    bill_number, session_id, booking_id, booking_group_id, booking_food_claimed,
    business_date, token_number, token_display, station_id, setup_name_snapshot,
    setup_title_snapshot, platform_snapshot, player_count_snapshot,
    customer_name_snapshot, customer_phone_snapshot,
    actual_played_seconds, actual_duration_display, total_pause_seconds_snapshot,
    food_subtotal_inr, gameplay_amount_inr, final_total_inr,
    print_status, mutation_id, created_by, created_at
  ) values (
    v_bill_number, v_session.id, v_session.booking_id, v_session.group_id, v_booking_food_claimed,
    v_business_date, v_session.token_number, v_session.token_display, v_session.station_id,
    coalesce(v_station.name, v_session.setup_title), v_session.setup_title, v_session.platform,
    v_session.player_count, coalesce(nullif(btrim(v_session.customer_name), ''), 'Customer'),
    v_session.customer_phone, v_actual_played_seconds, v_duration_display, v_total_pause_seconds,
    v_food_subtotal, v_gameplay_inr, v_final_total, 'NOT_PRINTED', v_mutation_id, v_actor, v_now
  )
  returning id into v_bill_id;

  for v_line in select value from jsonb_array_elements(coalesce(v_consolidated->'lines', '[]'::jsonb))
  loop
    v_sort_idx := v_sort_idx + 1;
    insert into public.session_bill_items (
      bill_id, food_item_id, food_name_snapshot, category_snapshot, category_label_snapshot,
      category_id_snapshot, item_type_snapshot,
      unit_price_snapshot_inr, booking_quantity, session_quantity, quantity,
      line_total_inr, source_booking_id, source_session_order_ids, source_type_snapshot, sort_order
    ) values (
      v_bill_id,
      v_line->>'foodItemId',
      v_line->>'foodName',
      coalesce(nullif(v_line->>'categoryId', ''), v_line->>'category'),
      coalesce(nullif(v_line->>'categoryName', ''), v_line->>'categoryLabel'),
      coalesce(nullif(v_line->>'categoryId', ''), v_line->>'category'),
      coalesce(nullif(v_line->>'itemType', ''), 'FOOD'),
      (v_line->>'unitPriceInr')::integer,
      (v_line->>'bookingQuantity')::integer,
      (v_line->>'sessionQuantity')::integer,
      (v_line->>'quantity')::integer,
      (v_line->>'lineTotalInr')::integer,
      nullif(v_line->>'sourceBookingId', ''),
      coalesce(v_line->'sourceSessionOrderIds', '[]'::jsonb),
      coalesce(nullif(v_line->>'sourceType', ''), 'CONSOLIDATED'),
      v_sort_idx
    );
  end loop;

  update public.session_pending_food_bills
  set status = 'FINALIZED',
      finalized_bill_id = v_bill_id,
      updated_at = v_now
  where session_id = v_session.id
    and status <> 'FINALIZED';

  if not v_is_post_close then
    perform set_config('rd_session_bill.closure_mode', 'FINALIZE_BILL', true);
    update public.sessions
    set total_pause_seconds = v_total_pause_seconds,
        status = 'completed',
        is_paused = false,
        current_pause_start = null,
        final_end_time = v_effective_end,
        completed_at = v_now,
        version = version + 1
    where id = v_session.id;
    perform set_config('rd_session_bill.closure_mode', '', true);

    if v_session.booking_id is not null then
      update public.bookings
      set status = 'COMPLETED',
          version = version + 1
      where id = v_session.booking_id;
    end if;

    perform public.refresh_station_status(v_session.station_id);
  end if;

  v_result := jsonb_build_object(
    'ok', true,
    'sessionId', v_session.id,
    'session', public.rd_session_json(v_session.id),
    'bill', public.rd_session_bill_json(v_bill_id)
  );

  perform public.rd_record_mutation_result(
    v_mutation_id, 'SESSION', v_session.id, 'finalize_session_bill',
    p_payload, v_result, v_actor, p_client_timestamp
  );

  insert into public.operational_events (
    id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid
  ) values (
    'evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'SESSION', v_session.id,
    case when v_is_post_close then 'SESSION_BILL_FINALIZED_POST_CLOSE' else 'SESSION_ENDED' end,
    v_result, v_actor
  );

  return v_result;
end;
$function$;

CREATE OR REPLACE FUNCTION public.rd_save_session_billing_draft(p_payload jsonb DEFAULT '{}'::jsonb, p_mutation_id text DEFAULT NULL::text, p_client_timestamp timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor text;
  v_mutation_id text := coalesce(nullif(btrim(p_mutation_id), ''), 'sbd_mut_' || replace(gen_random_uuid()::text, '-', ''));
  v_existing_rec record;
  v_session_id text;
  v_exp_ver_text text;
  v_expected_ver bigint := null;
  v_set_game_charge boolean := false;
  v_raw_game jsonb;
  v_game_text text;
  v_game_charge_inr integer := null;
  v_has_session_items boolean := false;
  v_has_overrides boolean := false;
  v_session public.sessions%rowtype;
  v_draft public.session_billing_drafts%rowtype;
  v_orders jsonb;
  v_consolidated jsonb;
  v_result jsonb;
begin
  v_actor := public.rd_session_billing_require_staff();

  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Payload must be a JSON object.' using errcode = '22023';
  end if;

  v_session_id := nullif(btrim(coalesce(p_payload->>'sessionId', '')), '');
  if v_session_id is null then
    raise exception 'sessionId is required.' using errcode = '22023';
  end if;

  v_exp_ver_text := btrim(coalesce(p_payload->>'expectedVersion', ''));
  if v_exp_ver_text <> '' then
    if v_exp_ver_text !~ '^[0-9]+$' or length(v_exp_ver_text) > 18 then
      raise exception 'expectedVersion must be a valid non-negative integer.' using errcode = '22023';
    end if;
    v_expected_ver := v_exp_ver_text::bigint;
  end if;

  if (p_payload ? 'gameChargeInr') or (p_payload ? 'gameplayAmountInr') then
    v_set_game_charge := true;
    v_raw_game := coalesce(p_payload->'gameChargeInr', p_payload->'gameplayAmountInr');
    if v_raw_game is null or jsonb_typeof(v_raw_game) = 'null' then
      v_game_charge_inr := null;
    elsif jsonb_typeof(v_raw_game) in ('number', 'string') then
      v_game_text := btrim(coalesce(p_payload->>'gameChargeInr', p_payload->>'gameplayAmountInr', ''));
      if v_game_text = '' then
        v_game_charge_inr := null;
      elsif v_game_text !~ '^[0-9]+$' or length(v_game_text) > 8 then
        raise exception 'Game Charge must be a whole non-negative INR integer.' using errcode = '22023';
      else
        v_game_charge_inr := v_game_text::integer;
        if v_game_charge_inr < 0 or v_game_charge_inr > 10000000 then
          raise exception 'Game Charge out of valid bounds (0..10000000).' using errcode = '22023';
        end if;
      end if;
    else
      raise exception 'Game Charge must be a whole non-negative INR integer or null.' using errcode = '22023';
    end if;
  end if;

  v_has_session_items := (p_payload ? 'sessionFoodItems');
  v_has_overrides := (p_payload ? 'bookingFoodOverrides');

  select operation, payload, result into v_existing_rec
  from public.mutation_receipts
  where mutation_id = v_mutation_id and actor_uid = v_actor;
  if found then
    if v_existing_rec.operation <> 'save_session_billing_draft'
       or coalesce(v_existing_rec.payload, '{}'::jsonb) is distinct from p_payload then
      raise exception 'Idempotency conflict: mutation ID "%" was already used with a different payload.', v_mutation_id
        using errcode = '22023';
    end if;
    return v_existing_rec.result;
  end if;

  if exists (select 1 from public.mutation_receipts where mutation_id = v_mutation_id) then
    raise exception 'Mutation ID belongs to another user.' using errcode = '42501';
  end if;

  perform pg_advisory_xact_lock(hashtext('session_draft:' || v_session_id));

  select * into v_session from public.sessions where id = v_session_id for update;
  if not found then
    raise exception 'Session % not found.', v_session_id;
  end if;

  perform rd_internal.require_staff_mode(case when v_session.mode = 'OPEN_TIMER' then 'openTimer' else 'fixedTimer' end);

  if v_expected_ver is not null and v_session.version <> v_expected_ver then
    raise exception 'Session state changed concurrently (expected v%, actual v%). Refresh before saving draft.',
      v_expected_ver, v_session.version;
  end if;

  if v_session.status not in ('active', 'paused') then
    raise exception 'Cannot save billing draft on a session in status "%".', v_session.status;
  end if;

  if exists (select 1 from public.session_bills sb where sb.session_id = v_session.id) then
    raise exception 'Session % already has a finalized bill and its billing draft cannot be modified.', v_session.id;
  end if;

  v_draft := public.rd_session_sync_draft_internal(
    v_session.id,
    v_actor,
    v_mutation_id,
    v_set_game_charge,
    v_game_charge_inr,
    v_has_session_items,
    p_payload->'sessionFoodItems',
    v_has_overrides,
    p_payload->'bookingFoodOverrides'
  );

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', sfo.id,
      'sessionId', sfo.session_id,
      'foodItemId', sfo.food_item_id,
      'foodName', sfo.food_name_snapshot,
      'category', coalesce(nullif(sfo.category_id_snapshot, ''), sfo.category_snapshot),
      'categoryLabel', sfo.category_label_snapshot,
      'categoryId', coalesce(nullif(sfo.category_id_snapshot, ''), sfo.category_snapshot),
      'categoryName', sfo.category_label_snapshot,
      'itemType', sfo.item_type_snapshot,
      'quantity', sfo.quantity,
      'source', sfo.source,
      'createdAt', sfo.created_at,
      'updatedAt', sfo.updated_at
    )
    order by sfo.created_at asc, sfo.food_item_id asc
  ), '[]'::jsonb)
  into v_orders
  from public.session_food_orders sfo
  where sfo.session_id = v_session.id;

  v_consolidated := public.rd_session_consolidate_food_internal(v_session.id, false);

  v_result := jsonb_build_object(
    'ok', true,
    'sessionId', v_session.id,
    'draft', public.rd_session_billing_draft_json(v_session.id),
    'foodOrders', v_orders,
    'consolidatedFood', v_consolidated,
    'session', public.rd_session_json(v_session.id)
  );

  perform public.rd_record_mutation_result(
    v_mutation_id,
    'SESSION',
    v_session.id,
    'save_session_billing_draft',
    p_payload,
    v_result,
    v_actor,
    p_client_timestamp
  );

  return v_result;
end;
$function$;

CREATE OR REPLACE FUNCTION public.rd_close_session_pending_food_pricing(p_payload jsonb DEFAULT '{}'::jsonb, p_mutation_id text DEFAULT NULL::text, p_client_timestamp timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor text;
  v_mutation_id text := coalesce(nullif(btrim(p_mutation_id), ''), 'sbpend_' || replace(gen_random_uuid()::text, '-', ''));
  v_existing_rec record;
  v_session_id text;
  v_exp_ver_text text;
  v_expected_ver bigint := null;
  v_gameplay_raw jsonb;
  v_gameplay_text text;
  v_gameplay_inr integer;
  v_session public.sessions%rowtype;
  v_now timestamptz := now();
  v_close_boundary timestamptz;
  v_effective_now timestamptz;
  v_pause_end timestamptz;
  v_pause_seconds integer := 0;
  v_total_pause_seconds integer := 0;
  v_actual_played_seconds integer := 0;
  v_duration_display text;
  v_consolidated jsonb;
  v_pending_id uuid;
  v_result jsonb;
begin
  v_actor := public.rd_session_billing_require_staff();

  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Payload must be a JSON object.' using errcode = '22023';
  end if;

  v_session_id := nullif(btrim(coalesce(p_payload->>'sessionId', '')), '');
  if v_session_id is null then
    raise exception 'sessionId is required.' using errcode = '22023';
  end if;

  v_exp_ver_text := btrim(coalesce(p_payload->>'expectedVersion', ''));
  if v_exp_ver_text <> '' then
    if v_exp_ver_text !~ '^[0-9]+$' or length(v_exp_ver_text) > 18 then
      raise exception 'expectedVersion must be a valid non-negative integer.' using errcode = '22023';
    end if;
    v_expected_ver := v_exp_ver_text::bigint;
  end if;

  v_gameplay_raw := p_payload->'gameplayAmountInr';
  if v_gameplay_raw is null or jsonb_typeof(v_gameplay_raw) not in ('number', 'string') then
    raise exception 'Gameplay amount is required and cannot be blank.' using errcode = '22023';
  end if;

  v_gameplay_text := btrim(coalesce(p_payload->>'gameplayAmountInr', ''));
  if v_gameplay_text !~ '^[0-9]+$' or length(v_gameplay_text) > 8 then
    raise exception 'Gameplay amount must be a whole non-negative INR integer.' using errcode = '22023';
  end if;
  v_gameplay_inr := v_gameplay_text::integer;
  if v_gameplay_inr < 0 or v_gameplay_inr > 10000000 then
    raise exception 'Gameplay amount out of valid bounds (0..10000000).' using errcode = '22023';
  end if;

  select operation, payload, result into v_existing_rec
  from public.mutation_receipts
  where mutation_id = v_mutation_id and actor_uid = v_actor;
  if found then
    if v_existing_rec.operation <> 'close_session_pending_food_pricing'
       or coalesce(v_existing_rec.payload, '{}'::jsonb) is distinct from p_payload then
      raise exception 'Idempotency conflict: mutation ID "%" was already used with a different payload.', v_mutation_id
        using errcode = '22023';
    end if;
    return v_existing_rec.result;
  end if;

  if exists (select 1 from public.mutation_receipts where mutation_id = v_mutation_id) then
    raise exception 'Mutation ID belongs to another user.' using errcode = '42501';
  end if;

  perform pg_advisory_xact_lock(hashtext('session_finalize:' || v_session_id));

  select * into v_session from public.sessions where id = v_session_id for update;
  if not found then
    raise exception 'Session % not found.', v_session_id;
  end if;

  perform rd_internal.require_staff_mode(case when v_session.mode = 'OPEN_TIMER' then 'openTimer' else 'fixedTimer' end);

  if v_expected_ver is not null and v_session.version <> v_expected_ver then
    raise exception 'Session state changed concurrently (expected v%, actual v%). Refresh and review before ending.',
      v_expected_ver, v_session.version;
  end if;

  if v_session.status not in ('active', 'paused') then
    raise exception 'Session % is in status "%" and cannot be closed pending food approval.', v_session.id, v_session.status;
  end if;

  if exists (select 1 from public.session_bills sb where sb.session_id = v_session.id) then
    raise exception 'A final bill already exists for session %.', v_session.id;
  end if;

  v_consolidated := public.rd_session_consolidate_food_internal(v_session.id, true);

  if not coalesce((v_consolidated->>'hasFood')::boolean, false) then
    raise exception 'No consolidated food items exist on this session; use standard End Session.';
  end if;

  if coalesce((v_consolidated->>'canFinalize')::boolean, false) then
    raise exception 'All consolidated food items have active prices; use Final Session Billing instead.'
      using errcode = '22023';
  end if;

  v_close_boundary := (((((coalesce(v_session.actual_start_time, v_session.start_time)) at time zone 'Asia/Kolkata')::date)::timestamp + time '23:30') at time zone 'Asia/Kolkata');
  v_effective_now := least(v_now, v_close_boundary);
  v_total_pause_seconds := greatest(0, coalesce(v_session.total_pause_seconds, 0));

  if v_session.is_paused and v_session.current_pause_start is not null then
    v_pause_end := greatest(v_session.current_pause_start, v_effective_now);
    v_pause_seconds := greatest(0, round(extract(epoch from (v_pause_end - v_session.current_pause_start)))::integer);
    update public.session_pause_intervals
    set resumed_at = v_pause_end,
        duration_seconds = v_pause_seconds
    where session_id = v_session.id
      and resumed_at is null;
    v_total_pause_seconds := v_total_pause_seconds + v_pause_seconds;
  end if;

  v_actual_played_seconds := greatest(
    0,
    floor(extract(epoch from (v_effective_now - coalesce(v_session.actual_start_time, v_session.start_time))))::integer - v_total_pause_seconds
  );
  v_duration_display := public.rd_session_format_duration_display(v_actual_played_seconds);

  insert into public.session_pending_food_bills (
    session_id, booking_id, booking_group_id, status,
    gameplay_amount_inr, actual_played_seconds, actual_duration_display,
    total_pause_seconds_snapshot, blocking_issues, preserved_food_lines,
    finalized_bill_id, mutation_id, created_by, created_at, updated_at
  ) values (
    v_session.id,
    v_session.booking_id,
    v_session.group_id,
    'PENDING_PRICE_APPROVAL',
    v_gameplay_inr,
    v_actual_played_seconds,
    v_duration_display,
    v_total_pause_seconds,
    coalesce(v_consolidated->'blockingIssues', '[]'::jsonb),
    coalesce(v_consolidated->'lines', '[]'::jsonb),
    null,
    v_mutation_id,
    v_actor,
    v_now,
    v_now
  )
  on conflict (session_id) do update
  set booking_id = excluded.booking_id,
      booking_group_id = excluded.booking_group_id,
      status = 'PENDING_PRICE_APPROVAL',
      gameplay_amount_inr = excluded.gameplay_amount_inr,
      actual_played_seconds = excluded.actual_played_seconds,
      actual_duration_display = excluded.actual_duration_display,
      total_pause_seconds_snapshot = excluded.total_pause_seconds_snapshot,
      blocking_issues = excluded.blocking_issues,
      preserved_food_lines = excluded.preserved_food_lines,
      finalized_bill_id = null,
      mutation_id = excluded.mutation_id,
      updated_at = v_now
  returning id into v_pending_id;

  perform set_config('rd_session_bill.closure_mode', 'PENDING_PRICE_CLOSE', true);
  update public.sessions
  set total_pause_seconds = v_total_pause_seconds,
      status = 'completed',
      is_paused = false,
      current_pause_start = null,
      final_end_time = v_effective_now,
      completed_at = v_now,
      version = version + 1
  where id = v_session.id;
  perform set_config('rd_session_bill.closure_mode', '', true);

  if v_session.booking_id is not null then
    update public.bookings
    set status = 'COMPLETED',
        version = version + 1
    where id = v_session.booking_id;
  end if;

  perform public.refresh_station_status(v_session.station_id);

  v_result := jsonb_build_object(
    'ok', true,
    'sessionId', v_session.id,
    'session', public.rd_session_json(v_session.id),
    'pendingFoodBill', public.rd_session_pending_food_bill_json(v_pending_id)
  );

  perform public.rd_record_mutation_result(
    v_mutation_id,
    'SESSION',
    v_session.id,
    'close_session_pending_food_pricing',
    p_payload,
    v_result,
    v_actor,
    p_client_timestamp
  );

  insert into public.operational_events (
    id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid
  ) values (
    'evt_' || replace(gen_random_uuid()::text, '-', ''),
    v_mutation_id,
    'SESSION',
    v_session.id,
    'SESSION_CLOSED_PENDING_FOOD_PRICING',
    v_result,
    v_actor
  );

  return v_result;
exception
  when others then
    perform set_config('rd_session_bill.closure_mode', '', true);
    raise;
end;
$function$;

CREATE OR REPLACE FUNCTION public.rd_save_session_food_orders(p_payload jsonb DEFAULT '{}'::jsonb, p_mutation_id text DEFAULT NULL::text, p_client_timestamp timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor text;
  v_mutation_id text := coalesce(nullif(btrim(p_mutation_id), ''), 'sfo_mut_' || replace(gen_random_uuid()::text, '-', ''));
  v_existing_rec record;
  v_session_id text;
  v_mode text;
  v_items jsonb;
  v_session public.sessions%rowtype;
  v_elem jsonb;
  v_food_id text;
  v_qty integer;
  v_qty_text text;
  v_existing_qty integer := 0;
  v_food public.pos_food_items%rowtype;
  v_cat public.pos_food_categories%rowtype;
  v_seen text[] := array[]::text[];
  v_orders jsonb;
  v_result jsonb;
begin
  v_actor := public.rd_session_billing_require_staff();

  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Payload must be a JSON object.' using errcode = '22023';
  end if;

  v_session_id := nullif(btrim(coalesce(p_payload->>'sessionId', '')), '');
  v_mode := upper(coalesce(nullif(btrim(p_payload->>'mode'), ''), 'SET'));
  v_items := coalesce(p_payload->'items', '[]'::jsonb);

  if v_session_id is null then
    raise exception 'sessionId is required.' using errcode = '22023';
  end if;
  if v_mode not in ('SET', 'ADD') then
    raise exception 'Food order save mode must be SET or ADD.' using errcode = '22023';
  end if;
  if jsonb_typeof(v_items) <> 'array' then
    raise exception 'items must be a JSON array.' using errcode = '22023';
  end if;

  select operation, payload, result into v_existing_rec
  from public.mutation_receipts
  where mutation_id = v_mutation_id and actor_uid = v_actor;
  if found then
    if v_existing_rec.operation <> 'save_session_food_orders'
       or coalesce(v_existing_rec.payload, '{}'::jsonb) is distinct from p_payload then
      raise exception 'Idempotency conflict: mutation ID "%" was already used with a different payload.', v_mutation_id
        using errcode = '22023';
    end if;
    return v_existing_rec.result;
  end if;

  if exists (select 1 from public.mutation_receipts where mutation_id = v_mutation_id) then
    raise exception 'Mutation ID belongs to another user.' using errcode = '42501';
  end if;

  select * into v_session from public.sessions where id = v_session_id for update;
  if not found then
    raise exception 'Session % not found.', v_session_id;
  end if;
  perform rd_internal.require_staff_mode(case when v_session.mode = 'OPEN_TIMER' then 'openTimer' else 'fixedTimer' end);

  if v_session.status not in ('active', 'paused') then
    raise exception 'Cannot modify food items on a session in status "%".', v_session.status;
  end if;
  if exists (select 1 from public.session_bills sb where sb.session_id = v_session.id) then
    raise exception 'Session already has a finalized bill and food orders cannot be modified.';
  end if;

  for v_elem in select value from jsonb_array_elements(v_items)
  loop
    if jsonb_typeof(v_elem) <> 'object' then
      raise exception 'Each food line must be an object.' using errcode = '22023';
    end if;

    v_food_id := lower(btrim(coalesce(v_elem->>'foodItemId', v_elem->>'itemId', '')));
    if v_food_id = '' then
      raise exception 'foodItemId is required for each food item.' using errcode = '22023';
    end if;

    if v_food_id = any(v_seen) then
      raise exception 'Duplicate foodItemId % in food order submission.', v_food_id using errcode = '22023';
    end if;
    v_seen := array_append(v_seen, v_food_id);

    select * into v_food from public.pos_food_items where id = v_food_id;
    if not found then
      raise exception 'Food item "%" is invalid.', v_food_id using errcode = '22023';
    end if;

    select * into v_cat from public.pos_food_categories where id = v_food.category_id;

    v_qty_text := btrim(coalesce(v_elem->>'quantity', ''));
    if v_qty_text !~ '^[0-9]+$' or length(v_qty_text) > 4 then
      raise exception 'Quantity for % must be a whole positive integer.', v_food.display_name using errcode = '22023';
    end if;
    v_qty := v_qty_text::integer;
    if v_qty < 1 or v_qty > 999 then
      raise exception 'Quantity for % must be between 1 and 999.', v_food.display_name using errcode = '22023';
    end if;

    select coalesce(sfo.quantity, 0) into v_existing_qty
    from public.session_food_orders sfo
    where sfo.session_id = v_session.id
      and sfo.food_item_id = v_food.id;
    v_existing_qty := coalesce(v_existing_qty, 0);

    if (not v_food.is_active or not coalesce(v_cat.is_active, false))
       and (v_mode = 'ADD' or v_qty > v_existing_qty) then
      raise exception 'Food item "%" is archived and cannot be ordered.', v_food.display_name using errcode = '22023';
    end if;

    if (v_food.price_inr is null or v_food.price_inr <= 0)
       and (v_mode = 'ADD' or v_qty > v_existing_qty) then
      raise exception 'Ordering is disabled for "%" until its price is configured.', v_food.display_name
        using errcode = '22023';
    end if;

    if v_mode = 'ADD' then
      insert into public.session_food_orders (
        session_id, food_item_id, food_name_snapshot, category_snapshot,
        category_label_snapshot, category_id_snapshot, item_type_snapshot,
        quantity, source, created_by, updated_by
      ) values (
        v_session.id, v_food.id, v_food.display_name, v_cat.id,
        v_cat.name, v_cat.id, v_food.item_type,
        v_qty, 'SESSION', v_actor, v_actor
      )
      on conflict (session_id, food_item_id) do update
      set quantity = least(999, public.session_food_orders.quantity + excluded.quantity),
          food_name_snapshot = excluded.food_name_snapshot,
          category_snapshot = excluded.category_snapshot,
          category_label_snapshot = excluded.category_label_snapshot,
          category_id_snapshot = excluded.category_id_snapshot,
          item_type_snapshot = excluded.item_type_snapshot,
          updated_by = v_actor,
          updated_at = now();
    else
      insert into public.session_food_orders (
        session_id, food_item_id, food_name_snapshot, category_snapshot,
        category_label_snapshot, category_id_snapshot, item_type_snapshot,
        quantity, source, created_by, updated_by
      ) values (
        v_session.id, v_food.id, v_food.display_name, v_cat.id,
        v_cat.name, v_cat.id, v_food.item_type,
        v_qty, 'SESSION', v_actor, v_actor
      )
      on conflict (session_id, food_item_id) do update
      set quantity = excluded.quantity,
          food_name_snapshot = excluded.food_name_snapshot,
          category_snapshot = excluded.category_snapshot,
          category_label_snapshot = excluded.category_label_snapshot,
          category_id_snapshot = excluded.category_id_snapshot,
          item_type_snapshot = excluded.item_type_snapshot,
          updated_by = v_actor,
          updated_at = now();
    end if;
  end loop;

  if v_mode = 'SET' then
    delete from public.session_food_orders
    where session_id = v_session.id
      and not (food_item_id = any(v_seen));
  end if;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', sfo.id,
      'sessionId', sfo.session_id,
      'foodItemId', sfo.food_item_id,
      'foodName', sfo.food_name_snapshot,
      'category', coalesce(nullif(sfo.category_id_snapshot, ''), sfo.category_snapshot),
      'categoryLabel', sfo.category_label_snapshot,
      'categoryId', coalesce(nullif(sfo.category_id_snapshot, ''), sfo.category_snapshot),
      'categoryName', sfo.category_label_snapshot,
      'itemType', sfo.item_type_snapshot,
      'quantity', sfo.quantity,
      'source', sfo.source,
      'createdAt', sfo.created_at,
      'updatedAt', sfo.updated_at
    )
    order by sfo.created_at asc, sfo.food_item_id asc
  ), '[]'::jsonb)
  into v_orders
  from public.session_food_orders sfo
  where sfo.session_id = v_session.id;

  insert into public.session_food_order_events (
    session_id, mutation_id, save_mode, submitted_items, resulting_orders, actor_uid
  ) values (
    v_session.id, v_mutation_id, v_mode, v_items, v_orders, v_actor
  )
  on conflict (mutation_id) do nothing;

  v_result := jsonb_build_object(
    'ok', true,
    'sessionId', v_session.id,
    'foodOrders', v_orders,
    'session', public.rd_session_json(v_session.id)
  );

  perform public.rd_record_mutation_result(
    v_mutation_id,
    'SESSION',
    v_session.id,
    'save_session_food_orders',
    p_payload,
    v_result,
    v_actor,
    p_client_timestamp
  );

  return v_result;
end;
$function$;

CREATE OR REPLACE FUNCTION public.rd_apply_mutation_core(p_operation text, p_payload jsonb DEFAULT '{}'::jsonb, p_mutation_id text DEFAULT NULL::text, p_client_timestamp timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor text := coalesce(nullif(auth.jwt()->>'sub', ''), case when auth.role() = 'service_role' then 'service_role' else '' end);
  v_mutation_id text := coalesce(nullif(trim(p_mutation_id), ''), 'mut_' || replace(gen_random_uuid()::text, '-', ''));
  v_existing jsonb;
  v_result jsonb;
  v_station public.stations%rowtype;
  v_setup public.setup_types%rowtype;
  v_booking public.bookings%rowtype;
  v_session public.sessions%rowtype;
  v_now timestamptz := now();
  v_start timestamptz;
  v_end timestamptz;
  v_close timestamptz;
  v_duration integer;
  v_player_count integer;
  v_allowed smallint[];
  v_session_id text;
  v_booking_id text;
  v_group_id text;
  v_target_station_id text;
  v_other_booking public.bookings%rowtype;
  v_pause_seconds integer;
  v_added_minutes integer;
  v_new_count integer;
  v_mode text;
  v_customer_name text;
  v_customer_phone text;
  v_conflict jsonb;
  v_item jsonb;
  v_created_bookings jsonb := '[]'::jsonb;
  v_event_type text;
  v_token_number integer;
  v_token_display text;
  v_business_date date;
  v_is_short_gap boolean := false;
  v_group_station_ids text[];
  v_food_items jsonb := '[]'::jsonb;
  v_payment_status text := 'UNPAID';
  v_paid_amount_inr integer := null;
  v_schedule_or_station_changed boolean := false;
  v_profile_id text;
  v_layout_mode text;
  v_entity_type text;
  v_entity_id text;
begin
  if coalesce(nullif(auth.jwt()->>'role', ''), nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''), auth.role()) <> 'service_role' and (
    not public.is_rd_firebase_staff()
    or v_actor = ''
    or coalesce(auth.jwt()->'firebase'->>'sign_in_provider', '') = 'anonymous'
  ) then
    raise exception 'Authenticated RD Dashboard staff access is required.' using errcode = '42501';
  end if;

  if p_payload is not null and pg_catalog.jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Mutation payload must be a JSON object.' using errcode = '22023';
  end if;

  perform rd_internal.assert_can_override_conflict(p_payload);

  select result into v_existing
  from public.mutation_receipts
  where mutation_id = v_mutation_id and actor_uid = v_actor;
  if found then
    return v_existing;
  end if;

  if exists (select 1 from public.mutation_receipts where mutation_id = v_mutation_id) then
    raise exception 'Mutation ID belongs to another user.' using errcode = '42501';
  end if;

  -- Authoritatively auto-end any sessions that finished their 10-minute grace or reached 11:30 PM
  perform public.rd_auto_end_midnight_sessions();

  if not (
    coalesce(nullif(auth.jwt() ->> 'role', ''), nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''), auth.role()) = 'service_role'
    or rd_internal.is_rd_firebase_admin()
  ) and (
    nullif(btrim(coalesce(p_payload->>'walletMemberUuid', p_payload->>'memberId', p_payload->>'memberCode', '')), '') is not null
  ) then
    raise exception 'Staff accounts cannot attach Digital Wallet members.' using errcode = '42501';
  end if;

  if p_operation = 'create_session' then
    if nullif(btrim(coalesce(p_payload->>'bookingId', '')), '') is not null then
      perform rd_internal.require_staff_mode('advancedBooking');
    elsif upper(coalesce(p_payload->>'mode', 'FIXED')) = 'OPEN_TIMER' then
      perform rd_internal.require_staff_mode('openTimer');
    else
      perform rd_internal.require_staff_mode('fixedTimer');
    end if;
    v_target_station_id := nullif(p_payload->>'stationId', '');
    if v_target_station_id is null then
      raise exception 'stationId is required.';
    end if;
    select * into v_station from public.stations where id = v_target_station_id for update;
    if not found then raise exception 'Station % not found.', v_target_station_id; end if;
    if v_station.status = 'maintenance' then raise exception 'Station % is under maintenance.', v_station.name; end if;
    if exists (select 1 from public.sessions where station_id = v_station.id and status in ('active', 'paused')) then
      raise exception 'Station % is already in an active session.', v_station.name;
    end if;
    select * into v_setup from public.setup_types where id = coalesce(nullif(p_payload->>'setupTypeId', ''), v_station.setup_type_id);
    if not found then raise exception 'Setup type not found.'; end if;
    v_player_count := greatest(1, coalesce((p_payload->>'playerCount')::integer, 1));
    if not (v_player_count = any(v_setup.allowed_player_counts)) then
      raise exception 'Player count % is not supported for %.', v_player_count, v_station.name;
    end if;
    v_mode := case when upper(coalesce(p_payload->>'mode', 'FIXED')) = 'OPEN_TIMER' then 'OPEN_TIMER' else 'FIXED' end;
    v_duration := case when v_mode = 'OPEN_TIMER' then 0 else coalesce((p_payload->>'plannedDurationMinutes')::integer, 60) end;

    v_start := v_now;
    v_is_short_gap := coalesce((p_payload->>'isShortGap')::boolean, false);

    if v_mode = 'FIXED' then
      if (v_duration < 60 or mod(v_duration, 30) <> 0) then
        if v_duration < 10 or v_duration > 300 then
          raise exception 'Session duration must be at least 10 minutes and cannot exceed 5 hours.';
        end if;

        select * into v_other_booking from public.bookings
        where station_id = v_station.id
          and status in ('SCHEDULED', 'READY')
          and id is distinct from nullif(p_payload->>'bookingId', '')
          and scheduled_start_time >= v_start
        order by scheduled_start_time asc limit 1;

        if not found then
          raise exception 'Session duration (% minutes) below 60m is only permitted when justified by an upcoming confirmed booking.', v_duration;
        end if;

        if (v_start + make_interval(mins => v_duration) + interval '5 minutes') > v_other_booking.scheduled_start_time then
          raise exception 'Short-gap session exceeds available time. Must finish at least 5 minutes before booking at %.', to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM');
        end if;

        v_is_short_gap := true;
      elsif v_duration > 300 then
        raise exception 'Initial session duration cannot exceed 5 hours.';
      end if;
    end if;

    v_start := v_now;
    v_close := (((v_start at time zone 'Asia/Kolkata')::date)::timestamp + time '23:30') at time zone 'Asia/Kolkata';
    if v_start < (((v_start at time zone 'Asia/Kolkata')::date)::timestamp + time '10:00') at time zone 'Asia/Kolkata' then
      raise exception 'Session cannot start before operating hours (10:00 AM).';
    end if;
    if v_start >= v_close then raise exception 'Session cannot start at or after closing time (11:30 PM).'; end if;

    if v_mode = 'OPEN_TIMER' and (v_start + interval '10 minutes') > v_close then
      raise exception 'Open Timer cannot be started within 10 minutes of 11:30 PM closing time.';
    end if;

    v_end := case when v_mode = 'FIXED' then v_start + make_interval(mins => v_duration) else null end;
    if v_end is not null and v_end > v_close then raise exception 'Session cannot extend beyond closing time (11:30 PM).'; end if;

    if v_end is not null and not coalesce((p_payload->>'overrideConflict')::boolean, false) then
      select * into v_other_booking from public.bookings
      where station_id = v_station.id
        and status in ('SCHEDULED', 'READY')
        and id is distinct from nullif(p_payload->>'bookingId', '')
        and scheduled_start_time < (v_end + case when v_is_short_gap then interval '5 minutes' else interval '1 minute' end)
        and scheduled_end_time > v_start
      order by scheduled_start_time asc limit 1;
      if found then
        v_conflict := public.rd_conflict_json(v_station.id, 'SESSION_VS_BOOKING',
          jsonb_build_object('id', 'pending', 'type', 'SESSION', 'name', coalesce(nullif(p_payload->>'customerName', ''), 'Customer'), 'stationId', v_station.id, 'stationName', v_station.name, 'startTime', v_start, 'endTime', v_end, 'playerCount', v_player_count, 'status', 'active'),
          jsonb_build_object('id', v_other_booking.id, 'type', 'BOOKING', 'name', v_other_booking.customer_name, 'stationId', v_station.id, 'stationName', v_station.name, 'startTime', v_other_booking.scheduled_start_time, 'endTime', v_other_booking.scheduled_end_time, 'playerCount', v_other_booking.player_count, 'status', v_other_booking.status),
          greatest(0, floor(extract(epoch from (v_end - v_other_booking.scheduled_start_time)) / 60)::integer),
          format('Station %s has a reservation at %s.', v_station.name, to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM'))
        );
        insert into public.sync_conflicts (entity_type, entity_id, conflict_type, local_payload, authoritative_payload)
        values ('SESSION', null, 'SESSION_VS_BOOKING', p_payload, public.rd_booking_json(v_other_booking.id));
        v_result := jsonb_build_object('ok', false, 'conflict', true, 'message', 'Session overlaps an upcoming booking.', 'conflictData', v_conflict);
        perform public.rd_record_mutation_result(v_mutation_id, 'SESSION', null, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
        insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
        values ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'SESSION', coalesce(nullif(p_payload->>'stationId', ''), 'pending'), 'CONFLICT_CREATED', v_result, v_actor);
        return v_result;
      end if;
    end if;

    if v_mode = 'OPEN_TIMER' and not coalesce((p_payload->>'overrideConflict')::boolean, false) then
      select * into v_other_booking from public.bookings
      where station_id = v_station.id
        and status in ('SCHEDULED', 'READY', 'ACTIVE')
        and scheduled_start_time >= v_start
        and scheduled_start_time <= v_close
      order by scheduled_start_time asc limit 1;

      if found then
        v_conflict := public.rd_conflict_json(v_station.id, 'SESSION_VS_BOOKING',
          jsonb_build_object('id', 'pending', 'type', 'SESSION', 'name', coalesce(nullif(p_payload->>'customerName', ''), 'Customer'), 'stationId', v_station.id, 'stationName', v_station.name, 'startTime', v_start, 'mode', 'OPEN_TIMER', 'playerCount', v_player_count, 'status', 'active'),
          jsonb_build_object('id', v_other_booking.id, 'type', 'BOOKING', 'name', v_other_booking.customer_name, 'stationId', v_station.id, 'stationName', v_station.name, 'startTime', v_other_booking.scheduled_start_time, 'endTime', v_other_booking.scheduled_end_time, 'playerCount', v_other_booking.player_count, 'status', v_other_booking.status),
          greatest(0, floor(extract(epoch from (v_other_booking.scheduled_start_time - v_start)) / 60)::integer),
          format('Station %s has an upcoming booking at %s (%s). Open Timer is not permitted on this setup.', v_station.name, to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM'), v_other_booking.customer_name)
        );
        insert into public.sync_conflicts (entity_type, entity_id, conflict_type, local_payload, authoritative_payload)
        values ('SESSION', null, 'SESSION_VS_BOOKING', p_payload, public.rd_booking_json(v_other_booking.id));
        v_result := jsonb_build_object('ok', false, 'conflict', true, 'message', format('Station %s has an upcoming booking at %s (%s). Open Timer cannot be started.', v_station.name, to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM'), v_other_booking.customer_name), 'conflictData', v_conflict);
        perform public.rd_record_mutation_result(v_mutation_id, 'SESSION', null, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
        insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
        values ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'SESSION', coalesce(nullif(p_payload->>'stationId', ''), 'pending'), 'CONFLICT_CREATED', v_result, v_actor);
        return v_result;
      end if;
    end if;

    v_session_id := 'ses_' || replace(gen_random_uuid()::text, '-', '');
    v_customer_name := coalesce(nullif(btrim(p_payload->>'customerName'), ''), 'Customer');
    v_customer_phone := nullif(btrim(p_payload->>'customerPhone'), '');
    v_group_id := nullif(p_payload->>'groupId', '');
    v_business_date := (v_start at time zone 'Asia/Kolkata')::date;

    if nullif(p_payload->>'bookingId', '') is not null then
      select * into v_other_booking from public.bookings where id = p_payload->>'bookingId';
      if found then
        v_token_number := v_other_booking.token_number;
        v_token_display := v_other_booking.token_display;
        v_business_date := coalesce(v_other_booking.business_date, v_business_date);
      end if;
      if v_token_number is null then
        select token_num, token_disp into v_token_number, v_token_display
        from public.rd_get_or_create_group_token(coalesce(v_group_id, v_other_booking.group_id), v_business_date);
        if v_other_booking.id is not null then
          update public.bookings set token_number = v_token_number, token_display = v_token_display, business_date = v_business_date where id = v_other_booking.id;
        end if;
      end if;
    else
      select token_num, token_disp into v_token_number, v_token_display
      from public.rd_get_or_create_group_token(v_group_id, v_business_date);
    end if;

    if v_group_id is not null then
      insert into public.booking_groups (id, name, customer_name, customer_phone, token_number, token_display, business_date)
      values (
        v_group_id,
        coalesce(nullif(btrim(p_payload->>'groupName'), ''), v_customer_name),
        v_customer_name,
        v_customer_phone,
        v_token_number,
        v_token_display,
        v_business_date
      )
      on conflict (id) do update set
        token_number = coalesce(public.booking_groups.token_number, excluded.token_number),
        token_display = coalesce(public.booking_groups.token_display, excluded.token_display),
        business_date = coalesce(public.booking_groups.business_date, excluded.business_date);
    end if;

    insert into public.sessions (
      id, station_id, setup_type_id, setup_title, platform, tier, player_count, initial_player_count,
      mode, planned_duration_minutes, start_time, end_time, actual_start_time, current_end_time,
      customer_name, customer_phone, booking_id, group_id, start_method,
      token_number, token_display, business_date
    ) values (
      v_session_id, v_station.id, v_setup.id, v_setup.title, v_setup.platform, v_station.tier, v_player_count, v_player_count,
      v_mode, v_duration, v_start, v_end, v_start, v_end,
      v_customer_name, v_customer_phone, nullif(p_payload->>'bookingId', ''), v_group_id, 'MANUAL',
      v_token_number, v_token_display, v_business_date
    );
    if nullif(p_payload->>'bookingId', '') is not null then
      update public.bookings set status = 'ACTIVE', session_id = v_session_id, actual_start_time = v_start, start_method = 'MANUAL', version = version + 1 where id = p_payload->>'bookingId';
    end if;
    v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session_id));
    v_event_type := 'SESSION_STARTED';

  elsif p_operation = 'pause_session' then
    select * into v_session from public.sessions where id = p_payload->>'sessionId' for update;
    if not found then raise exception 'Session not found.'; end if;
    perform rd_internal.require_staff_mode(case when v_session.mode = 'OPEN_TIMER' then 'openTimer' else 'fixedTimer' end);
    if v_session.status = 'paused' then
      v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));
    else
      if v_session.status <> 'active' then raise exception 'Cannot pause session with status %.', v_session.status; end if;
      insert into public.session_pause_intervals (id, session_id, paused_at)
      values ('psi_' || replace(gen_random_uuid()::text, '-', ''), v_session.id, v_now);
      update public.sessions set is_paused = true, current_pause_start = v_now, status = 'paused', version = version + 1 where id = v_session.id;
      v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));
      v_event_type := 'SESSION_PAUSED';
    end if;

  elsif p_operation = 'resume_session' then
    select * into v_session from public.sessions where id = p_payload->>'sessionId' for update;
    if not found then raise exception 'Session not found.'; end if;
    perform rd_internal.require_staff_mode(case when v_session.mode = 'OPEN_TIMER' then 'openTimer' else 'fixedTimer' end);
    if not v_session.is_paused or v_session.current_pause_start is null then raise exception 'Session is not currently paused.'; end if;
    v_pause_seconds := greatest(1, round(extract(epoch from (v_now - v_session.current_pause_start)))::integer);
    v_end := case when v_session.mode = 'FIXED' then v_session.current_end_time + make_interval(secs => v_pause_seconds) else null end;
    update public.session_pause_intervals set resumed_at = v_now, duration_seconds = v_pause_seconds where session_id = v_session.id and resumed_at is null;
    update public.sessions
      set is_paused = false, current_pause_start = null, total_pause_seconds = total_pause_seconds + v_pause_seconds,
          current_end_time = v_end, end_time = v_end, status = 'active', version = version + 1
      where id = v_session.id;
    v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));
    v_event_type := 'SESSION_RESUMED';

  elsif p_operation = 'extend_session' then
    select * into v_session from public.sessions where id = p_payload->>'sessionId' for update;
    if not found then raise exception 'Session not found.'; end if;
    perform rd_internal.require_staff_mode(case when v_session.mode = 'OPEN_TIMER' then 'openTimer' else 'fixedTimer' end);
    if v_session.mode = 'OPEN_TIMER' then raise exception 'Cannot extend an Open Timer session.'; end if;
    if v_session.status not in ('active', 'paused') then raise exception 'Cannot extend session with status %.', v_session.status; end if;
    v_added_minutes := (p_payload->>'addedMinutes')::integer;
    if v_added_minutes not in (30, 60, 90) then raise exception 'Extensions must be 30, 60, or 90 minutes.'; end if;
    if (v_session.planned_duration_minutes + v_added_minutes) > 300 then
      raise exception 'Total session duration cannot exceed 300 minutes (5 hours).';
    end if;

    v_end := v_session.current_end_time + make_interval(mins => v_added_minutes);
    v_close := (((v_session.actual_start_time at time zone 'Asia/Kolkata')::date)::timestamp + time '23:30') at time zone 'Asia/Kolkata';
    if v_end > v_close then raise exception 'Extension cannot extend session beyond closing time (11:30 PM).'; end if;

    if not coalesce((p_payload->>'overrideConflict')::boolean, false) then
      select * into v_other_booking from public.bookings
      where station_id = v_session.station_id
        and status in ('SCHEDULED', 'READY')
        and id is distinct from v_session.booking_id
        and scheduled_start_time < (v_end + interval '1 minute')
        and scheduled_end_time > v_session.current_end_time
      order by scheduled_start_time asc limit 1;
      if found then
        v_conflict := public.rd_conflict_json(v_session.station_id, 'EXTENSION_VS_BOOKING',
          jsonb_build_object('id', v_session.id, 'type', 'SESSION', 'name', v_session.customer_name, 'stationId', v_session.station_id, 'startTime', v_session.actual_start_time, 'endTime', v_end),
          jsonb_build_object('id', v_other_booking.id, 'type', 'BOOKING', 'name', v_other_booking.customer_name, 'stationId', v_other_booking.station_id, 'startTime', v_other_booking.scheduled_start_time, 'endTime', v_other_booking.scheduled_end_time),
          greatest(0, floor(extract(epoch from (v_end - v_other_booking.scheduled_start_time)) / 60)::integer),
          format('Extension overlaps upcoming booking at %s.', to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM'))
        );
        v_result := jsonb_build_object('ok', false, 'conflict', true, 'message', 'Extension overlaps an upcoming booking.', 'conflictData', v_conflict);
        perform public.rd_record_mutation_result(v_mutation_id, 'SESSION', v_session.id, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
        return v_result;
      end if;
    end if;

    insert into public.session_extensions (id, session_id, added_minutes)
    values ('ext_' || replace(gen_random_uuid()::text, '-', ''), v_session.id, v_added_minutes);

    update public.sessions
    set planned_duration_minutes = planned_duration_minutes + v_added_minutes,
        current_end_time = v_end,
        end_time = v_end,
        version = version + 1
    where id = v_session.id;

    v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));
    v_event_type := 'SESSION_EXTENDED';

  elsif p_operation in ('change_player_count', 'change_players') then
    select * into v_session from public.sessions where id = p_payload->>'sessionId' for update;
    if not found then raise exception 'Session not found.'; end if;
    perform rd_internal.require_staff_mode(case when v_session.mode = 'OPEN_TIMER' then 'openTimer' else 'fixedTimer' end);
    if v_session.status not in ('active', 'paused') then raise exception 'Cannot change player count of inactive session.'; end if;
    select * into v_setup from public.setup_types where id = v_session.setup_type_id;
    v_new_count := coalesce(
      nullif(p_payload->>'newPlayerCount', '')::integer,
      v_session.player_count + coalesce(nullif(p_payload->>'delta', '')::integer, 0)
    );
    if v_new_count is null or not (v_new_count = any(v_setup.allowed_player_counts)) then
      raise exception 'Player count % not supported for this setup.', coalesce(v_new_count::text, '<null>');
    end if;
    if v_new_count = v_session.player_count then
      v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));
    else
      insert into public.session_player_changes (id, session_id, delta, new_player_count, changed_at)
      values ('spc_' || replace(gen_random_uuid()::text, '-', ''), v_session.id, v_new_count - v_session.player_count, v_new_count, v_now);
      update public.sessions set player_count = v_new_count, version = version + 1 where id = v_session.id;
      v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));
      v_event_type := 'PLAYER_COUNT_CHANGED';
    end if;

  elsif p_operation = 'transfer_session' then
    select * into v_session from public.sessions where id = p_payload->>'sessionId' for update;
    if not found then raise exception 'Session not found.'; end if;
    perform rd_internal.require_staff_mode(case when v_session.mode = 'OPEN_TIMER' then 'openTimer' else 'fixedTimer' end);
    if v_session.status not in ('active', 'paused') then raise exception 'Cannot transfer session with status %.', v_session.status; end if;

    v_target_station_id := nullif(p_payload->>'targetStationId', '');
    if v_target_station_id is null then raise exception 'targetStationId is required.'; end if;
    if v_target_station_id = v_session.station_id then raise exception 'Cannot transfer to the same station.'; end if;

    select * into v_station from public.stations where id = v_target_station_id for update;
    if not found then raise exception 'Target station % not found.', v_target_station_id; end if;
    if v_station.status = 'maintenance' then raise exception 'Target station % is under maintenance.', v_station.name; end if;

    select * into v_setup from public.setup_types where id = v_station.setup_type_id;
    if not (v_session.player_count = any(v_setup.allowed_player_counts)) then
      raise exception 'Session player count (% players) exceeds target setup capacity.', v_session.player_count;
    end if;

    if exists (select 1 from public.sessions where station_id = v_station.id and status in ('active', 'paused') and id <> v_session.id) then
      raise exception 'Target station % already has an active session.', v_station.name;
    end if;

    if v_session.mode = 'FIXED' and v_session.current_end_time is not null and not coalesce((p_payload->>'overrideConflict')::boolean, false) then
      select * into v_other_booking from public.bookings
      where station_id = v_station.id
        and status in ('SCHEDULED', 'READY')
        and id is distinct from v_session.booking_id
        and scheduled_start_time < (v_session.current_end_time + interval '1 minute')
        and scheduled_end_time > v_now
      order by scheduled_start_time asc limit 1;
      if found then
        v_conflict := public.rd_conflict_json(v_station.id, 'TRANSFER_VS_BOOKING',
          jsonb_build_object('id', v_session.id, 'type', 'SESSION', 'name', v_session.customer_name, 'stationId', v_station.id, 'stationName', v_station.name, 'startTime', v_session.actual_start_time, 'endTime', v_session.current_end_time, 'playerCount', v_session.player_count, 'status', 'active'),
          jsonb_build_object('id', v_other_booking.id, 'type', 'BOOKING', 'name', v_other_booking.customer_name, 'stationId', v_other_booking.station_id, 'stationName', v_station.name, 'startTime', v_other_booking.scheduled_start_time, 'endTime', v_other_booking.scheduled_end_time, 'playerCount', v_other_booking.player_count, 'status', v_other_booking.status),
          greatest(0, floor(extract(epoch from (v_session.current_end_time - v_other_booking.scheduled_start_time)) / 60)::integer),
          format('Target station %s has a reservation at %s.', v_station.name, to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM'))
        );
        insert into public.sync_conflicts (entity_type, entity_id, conflict_type, local_payload, authoritative_payload)
        values ('SESSION', v_session.id, 'TRANSFER_VS_BOOKING', p_payload, public.rd_booking_json(v_other_booking.id));
        v_result := jsonb_build_object('ok', false, 'conflict', true, 'message', 'Transfer collides with an upcoming reservation on target station.', 'conflictData', v_conflict);
        perform public.rd_record_mutation_result(v_mutation_id, 'SESSION', v_session.id, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
        return v_result;
      end if;
    end if;

    insert into public.session_transfers (
      id, session_id, from_station_id, from_station_name, to_station_id, to_station_name, reason, mark_source_out_of_service, transferred_at, created_at
    ) values (
      'st_' || replace(gen_random_uuid()::text, '-', ''),
      v_session.id,
      v_session.station_id,
      coalesce((select name from public.stations where id = v_session.station_id), v_session.station_id),
      v_station.id,
      v_station.name,
      coalesce(nullif(btrim(p_payload->>'reason'), ''), 'Staff Adjustment'),
      coalesce((p_payload->>'markSourceOutOfService')::boolean, false),
      v_now,
      v_now
    );

    update public.sessions
    set station_id = v_station.id,
        setup_type_id = v_setup.id,
        setup_title = v_setup.title,
        platform = v_setup.platform,
        tier = v_station.tier,
        version = version + 1
    where id = v_session.id;

    if v_session.booking_id is not null then
      update public.bookings
      set station_id = v_station.id,
          setup_type_id = v_setup.id,
          setup_title = v_setup.title,
          platform = v_setup.platform,
          version = version + 1
      where id = v_session.booking_id;
    end if;

    if coalesce((p_payload->>'markSourceOutOfService')::boolean, false) then
      update public.stations
      set status = 'maintenance'
      where id = v_session.station_id;
    end if;

    v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));
    v_event_type := 'SESSION_TRANSFERRED';

  elsif p_operation = 'end_session' then
    v_session_id := nullif(btrim(coalesce(p_payload->>'sessionId', '')), '');
    if v_session_id is null then raise exception 'sessionId is required.'; end if;

    select * into v_session from public.sessions where id = v_session_id for update;
    if not found then raise exception 'Session not found.'; end if;
    perform rd_internal.require_staff_mode(case when v_session.mode = 'OPEN_TIMER' then 'openTimer' else 'fixedTimer' end);

    if nullif(p_payload->>'expectedVersion', '') is not null then
      if (p_payload->>'expectedVersion') !~ '^[0-9]+$' then
        raise exception 'Invalid expectedVersion.' using errcode = '22023';
      end if;
      if v_session.status in ('active', 'paused')
         and v_session.version <> (p_payload->>'expectedVersion')::integer then
        raise exception 'Session was updated by another operation. Refresh and retry.' using errcode = '40001';
      end if;
    end if;

    if v_session.status in ('completed', 'cancelled') then
      return jsonb_build_object(
        'ok', true,
        'alreadyCompleted', true,
        'session', public.rd_session_json(v_session.id)
      );
    end if;

    if v_session.is_paused and v_session.current_pause_start is not null then
      v_pause_seconds := greatest(0, round(extract(epoch from (v_now - v_session.current_pause_start)))::integer);
      update public.session_pause_intervals set resumed_at = v_now, duration_seconds = v_pause_seconds where session_id = v_session.id and resumed_at is null;
      update public.sessions set total_pause_seconds = total_pause_seconds + v_pause_seconds where id = v_session.id;
    end if;
    update public.sessions set status = 'completed', is_paused = false, current_pause_start = null, final_end_time = v_now, completed_at = v_now, version = version + 1 where id = v_session.id;
    if v_session.booking_id is not null then update public.bookings set status = 'COMPLETED', version = version + 1 where id = v_session.booking_id; end if;
    v_event_type := 'SESSION_ENDED';
    v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));

  elsif p_operation = 'create_booking' then
    perform rd_internal.require_staff_mode('advancedBooking');
    v_target_station_id := nullif(p_payload->>'stationId', '');
    if v_target_station_id is null then raise exception 'stationId is required.'; end if;
    select * into v_station from public.stations where id = v_target_station_id for update;
    if not found then raise exception 'Station not found.'; end if;
    select * into v_setup from public.setup_types where id = v_station.setup_type_id;
    v_player_count := greatest(1, coalesce((p_payload->>'playerCount')::integer, 1));
    if not (v_player_count = any(v_setup.allowed_player_counts)) then raise exception 'Player count exceeds setup capacity.'; end if;

    v_start := (p_payload->>'scheduledStartTime')::timestamptz;
    v_duration := (p_payload->>'durationMinutes')::integer;
    if v_duration is null or v_duration < 10 or v_duration > 300 then
      raise exception 'Booking duration must be between 10 minutes and 5 hours.';
    end if;

    v_end := v_start + make_interval(mins => v_duration);
    v_close := (((v_start at time zone 'Asia/Kolkata')::date)::timestamp + time '23:30') at time zone 'Asia/Kolkata';
    if v_start < (((v_start at time zone 'Asia/Kolkata')::date)::timestamp + time '10:00') at time zone 'Asia/Kolkata' or v_end > v_close then
      raise exception 'Booking must fit within 10:00 AM to 11:30 PM operating hours.';
    end if;

    -- Collect group stations if this is part of a multi-setup batch; always include v_station.id
    if jsonb_typeof(p_payload->'groupStationIds') = 'array' then
      select coalesce(array_agg(distinct val), '{}'::text[])
      into v_group_station_ids
      from jsonb_array_elements_text(p_payload->'groupStationIds') as val
      where nullif(btrim(val), '') is not null;
    else
      v_group_station_ids := '{}'::text[];
    end if;
    if not (v_station.id = any(v_group_station_ids)) then
      v_group_station_ids := array_append(v_group_station_ids, v_station.id);
    end if;

    -- Short-gap exception (< 60m or non-30m step): requires an upcoming confirmed booking
    -- on at least one selected setup and must finish >= 5 minutes before the earliest
    -- upcoming confirmed booking across all selected setups.
    if v_duration < 60 or mod(v_duration, 30) <> 0 then
      select * into v_other_booking from public.bookings
      where station_id = any(v_group_station_ids)
        and status in ('SCHEDULED', 'READY')
        and scheduled_start_time > v_start
      order by scheduled_start_time asc limit 1;

      if not found then
        raise exception 'Booking duration (% minutes) outside 60–300m 30-minute increments is only permitted when justified by an upcoming confirmed booking.', v_duration;
      end if;

      if (v_end + interval '5 minutes') > v_other_booking.scheduled_start_time then
        raise exception 'Short-gap booking exceeds available time. Must finish at least 5 minutes before booking at %.', to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM');
      end if;

      v_is_short_gap := true;
    end if;

    if p_payload ? 'foodItems' then
      v_food_items := public.rd_validate_booking_food_items(p_payload->'foodItems');
    else
      v_food_items := '[]'::jsonb;
    end if;

    if p_payload ? 'paymentStatus' then
      v_payment_status := upper(btrim(coalesce(p_payload->>'paymentStatus', '')));
      if v_payment_status not in ('PAID', 'UNPAID') then
        raise exception 'Booking payment status must be PAID or UNPAID.' using errcode = '22023';
      end if;
    else
      v_payment_status := 'UNPAID';
    end if;
    v_paid_amount_inr := public.rd_parse_booking_paid_amount(p_payload);

    if exists (
      select 1 from public.sessions
      where station_id = v_station.id
        and status in ('active', 'paused')
        and (current_end_time is null or current_end_time > (v_start - interval '1 minute'))
        and actual_start_time < (v_end + interval '1 minute')
    ) and not coalesce((p_payload->>'allowConflict')::boolean, false) then
      v_result := jsonb_build_object('ok', false, 'conflict', true, 'message', 'Booking overlaps an active playing session.', 'conflictData', jsonb_build_object('type', 'BOOKING_VS_SESSION', 'stationId', v_station.id));
      perform public.rd_record_mutation_result(v_mutation_id, 'BOOKING', null, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
      insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid) values ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'BOOKING', v_station.id, 'CONFLICT_CREATED', v_result, v_actor);
      return v_result;
    end if;

    -- Conflict protection: 5-minute preparation gap before any upcoming confirmed booking
    -- plus standard 1-minute internal safety buffer for general overlaps.
    select * into v_other_booking from public.bookings
    where station_id = v_station.id
      and status in ('SCHEDULED', 'READY', 'ACTIVE')
      and (
        (
          scheduled_start_time > v_start
          and status in ('SCHEDULED', 'READY')
          and scheduled_start_time < (v_end + interval '5 minutes')
          and scheduled_end_time > v_start
        )
        or (
          scheduled_start_time < (v_end + interval '1 minute')
          and scheduled_end_time > (v_start - interval '1 minute')
        )
      )
    order by scheduled_start_time asc limit 1;

    if found and not coalesce((p_payload->>'allowConflict')::boolean, false) then
      v_conflict := public.rd_conflict_json(v_station.id, 'BOOKING_VS_BOOKING',
        jsonb_build_object('id', 'pending', 'type', 'BOOKING', 'name', coalesce(nullif(p_payload->>'customerName', ''), 'Customer'), 'stationId', v_station.id, 'stationName', v_station.name, 'startTime', v_start, 'endTime', v_end, 'playerCount', v_player_count, 'status', 'SCHEDULED'),
        jsonb_build_object('id', v_other_booking.id, 'type', 'BOOKING', 'name', v_other_booking.customer_name, 'stationId', v_station.id, 'stationName', v_station.name, 'startTime', v_other_booking.scheduled_start_time, 'endTime', v_other_booking.scheduled_end_time, 'playerCount', v_other_booking.player_count, 'status', v_other_booking.status),
        greatest(0, floor(extract(epoch from least(v_end, v_other_booking.scheduled_end_time) - greatest(v_start, v_other_booking.scheduled_start_time)) / 60)::integer),
        case
          when v_other_booking.scheduled_start_time >= v_end
               and v_other_booking.scheduled_start_time < (v_end + interval '5 minutes')
          then format('Booking must end at least 5 minutes before upcoming reservation at %s.', to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM'))
          else 'Booking overlaps an existing reservation.'
        end
      );
      insert into public.sync_conflicts (entity_type, entity_id, conflict_type, local_payload, authoritative_payload) values ('BOOKING', null, 'BOOKING_VS_BOOKING', p_payload, public.rd_booking_json(v_other_booking.id));
      v_result := jsonb_build_object(
        'ok', false,
        'conflict', true,
        'message', case
          when v_other_booking.scheduled_start_time >= v_end
               and v_other_booking.scheduled_start_time < (v_end + interval '5 minutes')
          then format('Booking must end at least 5 minutes before upcoming reservation at %s.', to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM'))
          else 'Booking overlaps an existing reservation.'
        end,
        'conflictData', v_conflict
      );
      perform public.rd_record_mutation_result(v_mutation_id, 'BOOKING', null, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
      insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid) values ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'BOOKING', coalesce(nullif(p_payload->>'stationId', ''), 'pending'), 'CONFLICT_CREATED', v_result, v_actor);
      return v_result;
    end if;

    v_group_id := nullif(p_payload->>'groupId', '');
    v_business_date := (v_start at time zone 'Asia/Kolkata')::date;

    if v_group_id is not null then
      select token_num, token_disp into v_token_number, v_token_display
      from public.rd_get_or_create_group_token(v_group_id, v_business_date);

      insert into public.booking_groups (id, name, customer_name, customer_phone, token_number, token_display, business_date)
      values (
        v_group_id,
        coalesce(nullif(btrim(p_payload->>'groupName'), ''), coalesce(nullif(btrim(p_payload->>'customerName'), ''), 'Group')),
        coalesce(nullif(btrim(p_payload->>'customerName'), ''), 'Customer'),
        nullif(btrim(p_payload->>'customerPhone'), ''),
        v_token_number,
        v_token_display,
        v_business_date
      )
      on conflict (id) do update set
        token_number = coalesce(public.booking_groups.token_number, excluded.token_number),
        token_display = coalesce(public.booking_groups.token_display, excluded.token_display),
        business_date = coalesce(public.booking_groups.business_date, excluded.business_date);
    else
      select token_num, token_disp into v_token_number, v_token_display
      from public.rd_generate_daily_token(v_business_date);
    end if;

    v_booking_id := 'bok_' || replace(gen_random_uuid()::text, '-', '');
    insert into public.bookings (
      id, station_id, setup_type_id, setup_title, platform, tier, player_count,
      scheduled_date, scheduled_start_time, scheduled_end_time, duration_minutes,
      customer_name, customer_phone, group_id, group_name, start_method,
      token_number, token_display, business_date,
      food_items, payment_status, paid_amount_inr
    ) values (
      v_booking_id, v_station.id, v_setup.id, v_setup.title, v_setup.platform, v_station.tier, v_player_count,
      v_business_date, v_start, v_end, v_duration,
      coalesce(nullif(btrim(p_payload->>'customerName'), ''), 'Customer'), nullif(btrim(p_payload->>'customerPhone'), ''),
      v_group_id, nullif(p_payload->>'groupName', ''), 'MANUAL',
      v_token_number, v_token_display, v_business_date,
      v_food_items, v_payment_status, v_paid_amount_inr
    );
    v_result := jsonb_build_object('ok', true, 'booking', public.rd_booking_json(v_booking_id));
    v_event_type := 'BOOKING_CREATED';

  elsif p_operation in ('update_booking', 'reschedule_booking', 'transfer_booking') then
    perform rd_internal.require_staff_mode('advancedBooking');
    select * into v_booking from public.bookings where id = p_payload->>'bookingId' for update;
    if not found then raise exception 'Booking not found.'; end if;
    if v_booking.status not in ('SCHEDULED', 'READY') then raise exception 'Cannot modify booking with status %.', v_booking.status; end if;

    select * into v_station
    from public.stations s
    where s.id = coalesce(nullif(p_payload->>'stationId', ''), nullif(p_payload->>'targetStationId', ''), v_booking.station_id);
    if not found then raise exception 'Station not found.'; end if;

    select * into v_setup from public.setup_types where id = v_station.setup_type_id;
    v_player_count := greatest(1, coalesce((p_payload->>'playerCount')::integer, v_booking.player_count));
    if not (v_player_count = any(v_setup.allowed_player_counts)) then raise exception 'Player count exceeds setup capacity.'; end if;

    v_start := coalesce((p_payload->>'scheduledStartTime')::timestamptz, v_booking.scheduled_start_time);
    v_duration := coalesce((p_payload->>'durationMinutes')::integer, v_booking.duration_minutes);
    if v_duration is null or v_duration < 10 or v_duration > 300 then
      raise exception 'Booking duration must be between 10 minutes and 5 hours.';
    end if;

    if p_operation = 'update_booking' and (p_payload ? 'foodItems') then
      v_food_items := public.rd_validate_booking_food_items(p_payload->'foodItems');
    else
      v_food_items := coalesce(v_booking.food_items, '[]'::jsonb);
    end if;

    if p_operation = 'update_booking' and (p_payload ? 'paymentStatus') then
      v_payment_status := upper(btrim(coalesce(p_payload->>'paymentStatus', '')));
      if v_payment_status not in ('PAID', 'UNPAID') then
        raise exception 'Booking payment status must be PAID or UNPAID.' using errcode = '22023';
      end if;
    else
      v_payment_status := coalesce(v_booking.payment_status, 'UNPAID');
    end if;

    if p_operation = 'update_booking' and (p_payload ? 'paidAmountInr') then
      v_paid_amount_inr := public.rd_parse_booking_paid_amount(p_payload);
    else
      v_paid_amount_inr := v_booking.paid_amount_inr;
    end if;

    v_end := v_start + make_interval(mins => v_duration);
    v_schedule_or_station_changed :=
      p_operation in ('reschedule_booking', 'transfer_booking')
      or v_station.id is distinct from v_booking.station_id
      or v_start is distinct from v_booking.scheduled_start_time
      or v_duration is distinct from v_booking.duration_minutes
      or v_player_count is distinct from v_booking.player_count;

    if v_schedule_or_station_changed then
      v_close := (((v_start at time zone 'Asia/Kolkata')::date)::timestamp + time '23:30') at time zone 'Asia/Kolkata';
      if v_start < (((v_start at time zone 'Asia/Kolkata')::date)::timestamp + time '10:00') at time zone 'Asia/Kolkata' or v_end > v_close then
        raise exception 'Booking must fit within 10:00 AM to 11:30 PM operating hours.';
      end if;

      if v_duration < 60 or mod(v_duration, 30) <> 0 then
        select * into v_other_booking from public.bookings
        where station_id = v_station.id
          and id <> v_booking.id
          and status in ('SCHEDULED', 'READY')
          and scheduled_start_time > v_start
        order by scheduled_start_time asc limit 1;

        if not found then
          raise exception 'Booking duration (% minutes) outside 60–300m 30-minute increments is only permitted when justified by an upcoming confirmed booking.', v_duration;
        end if;

        if (v_end + interval '5 minutes') > v_other_booking.scheduled_start_time then
          raise exception 'Short-gap booking exceeds available time. Must finish at least 5 minutes before booking at %.', to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM');
        end if;

        v_is_short_gap := true;
      end if;

      if exists (
        select 1 from public.sessions
        where station_id = v_station.id
          and status in ('active', 'paused')
          and id is distinct from v_booking.session_id
          and (current_end_time is null or current_end_time > (v_start - interval '1 minute'))
          and actual_start_time < (v_end + interval '1 minute')
      ) and not coalesce((p_payload->>'allowConflict')::boolean, false) then
        v_result := jsonb_build_object('ok', false, 'conflict', true, 'message', 'Reschedule slot overlaps an active playing session.', 'conflictData', jsonb_build_object('type', 'RESCHEDULE_VS_SESSION', 'stationId', v_station.id));
        perform public.rd_record_mutation_result(v_mutation_id, 'BOOKING', v_booking.id, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
        insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid) values ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'BOOKING', v_booking.id, 'CONFLICT_CREATED', v_result, v_actor);
        return v_result;
      end if;

      select * into v_other_booking from public.bookings
      where station_id = v_station.id
        and id <> v_booking.id
        and status in ('SCHEDULED', 'READY', 'ACTIVE')
        and (
          (
            scheduled_start_time > v_start
            and status in ('SCHEDULED', 'READY')
            and scheduled_start_time < (v_end + interval '5 minutes')
            and scheduled_end_time > v_start
          )
          or (
            scheduled_start_time < (v_end + interval '1 minute')
            and scheduled_end_time > (v_start - interval '1 minute')
          )
        )
      order by scheduled_start_time asc limit 1;

      if found and not coalesce((p_payload->>'allowConflict')::boolean, false) then
        v_conflict := public.rd_conflict_json(v_station.id, 'BOOKING_VS_BOOKING',
          jsonb_build_object('id', v_booking.id, 'type', 'BOOKING', 'name', coalesce(nullif(p_payload->>'customerName', ''), v_booking.customer_name), 'stationId', v_station.id, 'stationName', v_station.name, 'startTime', v_start, 'endTime', v_end, 'playerCount', v_player_count, 'status', v_booking.status),
          jsonb_build_object('id', v_other_booking.id, 'type', 'BOOKING', 'name', v_other_booking.customer_name, 'stationId', v_other_booking.station_id, 'stationName', v_station.name, 'startTime', v_other_booking.scheduled_start_time, 'endTime', v_other_booking.scheduled_end_time, 'playerCount', v_other_booking.player_count, 'status', v_other_booking.status),
          greatest(0, floor(extract(epoch from least(v_end, v_other_booking.scheduled_end_time) - greatest(v_start, v_other_booking.scheduled_start_time)) / 60)::integer),
          case
            when v_other_booking.scheduled_start_time >= v_end
                 and v_other_booking.scheduled_start_time < (v_end + interval '5 minutes')
            then format('Booking must end at least 5 minutes before upcoming reservation at %s.', to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM'))
            else 'Booking overlaps an existing reservation.'
          end
        );
        insert into public.sync_conflicts (entity_type, entity_id, conflict_type, local_payload, authoritative_payload) values ('BOOKING', v_booking.id, 'BOOKING_VS_BOOKING', p_payload, public.rd_booking_json(v_other_booking.id));
        v_result := jsonb_build_object(
          'ok', false,
          'conflict', true,
          'message', case
            when v_other_booking.scheduled_start_time >= v_end
                 and v_other_booking.scheduled_start_time < (v_end + interval '5 minutes')
            then format('Booking must end at least 5 minutes before upcoming reservation at %s.', to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM'))
            else 'Booking overlaps an existing reservation.'
          end,
          'conflictData', v_conflict
        );
        perform public.rd_record_mutation_result(v_mutation_id, 'BOOKING', v_booking.id, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
        insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid) values ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'BOOKING', v_booking.id, 'CONFLICT_CREATED', v_result, v_actor);
        return v_result;
      end if;
    end if;

    update public.bookings set
      station_id = v_station.id,
      setup_type_id = v_setup.id,
      setup_title = v_setup.title,
      platform = v_setup.platform,
      tier = v_station.tier,
      player_count = v_player_count,
      scheduled_date = ((v_start at time zone 'Asia/Kolkata')::date),
      scheduled_start_time = v_start,
      scheduled_end_time = v_end,
      duration_minutes = v_duration,
      customer_name = coalesce(nullif(btrim(p_payload->>'customerName'), ''), customer_name),
      customer_phone = case when p_payload ? 'customerPhone' then nullif(btrim(p_payload->>'customerPhone'), '') else customer_phone end,
      food_items = v_food_items,
      payment_status = v_payment_status,
      paid_amount_inr = v_paid_amount_inr,
      version = version + 1
    where id = v_booking.id;
    v_result := jsonb_build_object('ok', true, 'booking', public.rd_booking_json(v_booking.id));
    v_event_type := case
      when p_operation = 'transfer_booking' then 'BOOKING_TRANSFERRED'
      when p_operation = 'reschedule_booking' then 'BOOKING_RESCHEDULED'
      else 'BOOKING_UPDATED'
    end;

  elsif p_operation = 'cancel_booking' then
    perform rd_internal.require_staff_mode('advancedBooking');
    select * into v_booking from public.bookings where id = p_payload->>'bookingId' for update;
    if not found then raise exception 'Booking not found.'; end if;
    if v_booking.status in ('ACTIVE', 'COMPLETED') then raise exception 'Cannot cancel booking in status %.', v_booking.status; end if;
    update public.bookings set status = 'CANCELLED', cancelled_at = v_now, version = version + 1 where id = v_booking.id;
    v_result := jsonb_build_object('ok', true, 'booking', public.rd_booking_json(v_booking.id));
    v_event_type := 'BOOKING_CANCELLED';

  elsif p_operation = 'save_display_profile' then
    if coalesce(
      nullif(auth.jwt() ->> 'role', ''),
      nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''),
      auth.role()
    ) <> 'service_role' then
      perform rd_internal.require_rd_admin();
    end if;

    v_profile_id := coalesce(nullif(btrim(p_payload->>'id'), ''), 'default');
    v_layout_mode := lower(coalesce(nullif(btrim(p_payload->>'layoutMode'), ''), 'board'));
    if v_layout_mode = 'spotlight' then
      v_layout_mode := 'compact';
    end if;
    if v_layout_mode not in ('board', 'compact', 'focus', 'smart') then
      v_layout_mode := 'board';
    end if;

    insert into public.display_profiles (id, name, selected_station_ids, show_upcoming, layout_mode)
    values (
      v_profile_id,
      coalesce(nullif(btrim(p_payload->>'name'), ''), 'Main Reception Display'),
      coalesce(array(select jsonb_array_elements_text(coalesce(p_payload->'selectedStationIds', '[]'::jsonb))), '{}'::text[]),
      coalesce((p_payload->>'showUpcoming')::boolean, false),
      v_layout_mode
    )
    on conflict (id) do update set
      name = excluded.name,
      selected_station_ids = excluded.selected_station_ids,
      show_upcoming = excluded.show_upcoming,
      layout_mode = excluded.layout_mode,
      updated_at = now();

    select jsonb_build_object(
      'id', id,
      'name', name,
      'selectedStationIds', selected_station_ids,
      'showUpcoming', show_upcoming,
      'layoutMode', layout_mode,
      'updatedAt', updated_at
    )
    into v_result
    from public.display_profiles
    where id = v_profile_id;

    v_result := jsonb_build_object('ok', true, 'displayProfile', v_result);
    v_event_type := 'DISPLAY_PROFILE_UPDATED';

  else
    raise exception 'Unsupported operation %.', p_operation;
  end if;

  v_entity_type := case
    when p_operation like '%session%' or p_operation in ('change_player_count', 'change_players') then 'SESSION'
    when p_operation = 'save_display_profile' then 'DISPLAY'
    else 'BOOKING'
  end;
  v_entity_id := coalesce(
    v_session_id,
    v_booking_id,
    nullif(p_payload->>'sessionId', ''),
    nullif(p_payload->>'bookingId', ''),
    v_profile_id,
    'default'
  );

  perform public.rd_record_mutation_result(
    v_mutation_id,
    v_entity_type,
    v_entity_id,
    p_operation,
    p_payload,
    v_result,
    v_actor,
    p_client_timestamp
  );

  if v_event_type is not null then
    insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
    values (
      'evt_' || replace(gen_random_uuid()::text, '-', ''),
      v_mutation_id,
      v_entity_type,
      v_entity_id,
      v_event_type,
      v_result,
      v_actor
    )
    on conflict do nothing;
  end if;

  return v_result;
end;
$function$;

CREATE OR REPLACE FUNCTION public.rd_start_booking_locked_window(p_payload jsonb DEFAULT '{}'::jsonb, p_mutation_id text DEFAULT NULL::text, p_client_timestamp timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_actor text := coalesce(nullif(auth.jwt()->>'sub', ''), case when coalesce(nullif(auth.jwt()->>'role', ''), nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''), auth.role()) = 'service_role' then 'service_role' else '' end);
  v_mutation_id text := coalesce(nullif(trim(p_mutation_id), ''), 'mut_' || replace(gen_random_uuid()::text, '-', ''));
  v_existing jsonb;
  v_booking public.bookings%rowtype;
  v_station public.stations%rowtype;
  v_session_id text;
  v_now timestamptz := now();
  v_local_day date := (v_now at time zone 'Asia/Kolkata')::date;
  v_open timestamptz := (v_local_day::timestamp + time '10:00') at time zone 'Asia/Kolkata';
  v_close timestamptz := (v_local_day::timestamp + time '23:30') at time zone 'Asia/Kolkata';
  v_duration integer;
  v_end timestamptz;
  v_result jsonb;
  v_token_number integer;
  v_token_display text;
  v_business_date date;
BEGIN
  IF coalesce(nullif(auth.jwt()->>'role', ''), nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''), auth.role()) <> 'service_role' AND (
    NOT public.is_rd_firebase_staff()
    OR v_actor = ''
    OR coalesce(auth.jwt()->'firebase'->>'sign_in_provider', '') = 'anonymous'
  ) THEN
    RAISE EXCEPTION 'Authenticated RD Dashboard staff access is required.' USING errcode = '42501';
  END IF;

  IF p_payload IS NOT NULL AND pg_catalog.jsonb_typeof(p_payload) <> 'object' THEN
    RAISE EXCEPTION 'Mutation payload must be a JSON object.' USING errcode = '22023';
  END IF;

  PERFORM rd_internal.require_staff_mode('advancedBooking');
  PERFORM rd_internal.assert_can_override_conflict(p_payload);

  SELECT result INTO v_existing
  FROM public.mutation_receipts
  WHERE mutation_id = v_mutation_id and actor_uid = v_actor;
  IF found THEN
    RETURN v_existing;
  END IF;

  SELECT * INTO v_booking FROM public.bookings WHERE id = p_payload->>'bookingId' FOR UPDATE;
  IF not found THEN RAISE EXCEPTION 'Booking not found.'; END IF;
  IF v_booking.status not in ('SCHEDULED', 'READY') THEN RAISE EXCEPTION 'Cannot start booking with status %.', v_booking.status; END IF;

  IF v_now < v_open or v_now >= v_close THEN
    RAISE EXCEPTION 'Bookings can only start between 10:00 AM and 11:30 PM.';
  END IF;

  SELECT * INTO v_station FROM public.stations WHERE id = v_booking.station_id FOR UPDATE;
  IF exists (SELECT 1 FROM public.sessions WHERE station_id = v_station.id and status in ('active', 'paused')) THEN
    RAISE EXCEPTION 'Station % is currently occupied.', v_station.name;
  END IF;

  v_duration := coalesce(nullif(p_payload->>'adjustedDurationMinutes', '')::integer, v_booking.duration_minutes);
  IF v_duration < 60 or v_duration > 300 or mod(v_duration, 30) <> 0 THEN
    RAISE EXCEPTION 'Booking duration must be between 60 minutes and 5 hours in 30-minute increments.';
  END IF;

  -- Early vs Late start authoritative rules (Sections 8 & 28)
  IF v_now < v_booking.scheduled_start_time THEN
    -- Early start: actual start + full duration (preserves booked playtime)
    v_end := v_now + make_interval(mins => v_duration);
  ELSE
    -- On-time or Late start: scheduled end remains strictly authoritative
    v_end := v_booking.scheduled_end_time;
  END IF;

  IF v_end > v_close THEN
    RAISE EXCEPTION 'Booking end time extends past 11:30 PM closing boundary.';
  END IF;

  -- Inherit token from booking; if not set, generate via group token resolver
  v_token_number := v_booking.token_number;
  v_token_display := v_booking.token_display;
  v_business_date := coalesce(v_booking.business_date, v_local_day);
  IF v_token_number is null THEN
    SELECT token_num, token_disp INTO v_token_number, v_token_display
    FROM public.rd_get_or_create_group_token(v_booking.group_id, v_business_date);
    UPDATE public.bookings SET token_number = v_token_number, token_display = v_token_display, business_date = v_business_date WHERE id = v_booking.id;
  END IF;

  v_session_id := 'ses_' || replace(gen_random_uuid()::text, '-', '');
  INSERT INTO public.sessions (
    id, station_id, setup_type_id, setup_title, platform, tier, player_count, initial_player_count,
    mode, planned_duration_minutes, start_time, end_time, actual_start_time, current_end_time,
    customer_name, customer_phone, booking_id, group_id, start_method,
    token_number, token_display, business_date
  ) VALUES (
    v_session_id, v_booking.station_id, v_booking.setup_type_id, v_booking.setup_title, v_booking.platform, v_station.tier, v_booking.player_count, v_booking.player_count,
    'FIXED', v_duration, v_booking.scheduled_start_time, v_end, v_now, v_end,
    v_booking.customer_name, v_booking.customer_phone, v_booking.id, v_booking.group_id, 'MANUAL',
    v_token_number, v_token_display, v_business_date
  );

  UPDATE public.bookings
  SET status = 'ACTIVE', session_id = v_session_id, actual_start_time = v_now, start_method = 'MANUAL', version = version + 1
  WHERE id = v_booking.id;

  v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session_id), 'booking', public.rd_booking_json(v_booking.id));
  PERFORM public.rd_record_mutation_result(v_mutation_id, 'BOOKING', v_booking.id, 'start_booking', p_payload, v_result, v_actor, p_client_timestamp);
  INSERT INTO public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
  VALUES ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'BOOKING', v_booking.id, 'SESSION_STARTED', v_result, v_actor);

  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.rd_reschedule_booking_group(p_payload jsonb DEFAULT '{}'::jsonb, p_mutation_id text DEFAULT NULL::text, p_client_timestamp timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor text := coalesce(
    nullif(auth.jwt()->>'sub', ''),
    case when coalesce(nullif(auth.jwt()->>'role', ''), nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''), auth.role()) = 'service_role' then 'service_role' else '' end
  );
  v_mutation_id text := coalesce(
    nullif(trim(p_mutation_id), ''),
    'mut_' || replace(gen_random_uuid()::text, '-', '')
  );
  v_existing jsonb;
  v_assignments jsonb := '[]'::jsonb;
  v_item jsonb;
  v_group_id text;
  v_start timestamptz;
  v_req_duration integer;
  v_eff_duration integer;
  v_new_date date;
  v_open timestamptz;
  v_close timestamptz;
  v_booking public.bookings%rowtype;
  v_station public.stations%rowtype;
  v_setup public.setup_types%rowtype;
  v_other public.bookings%rowtype;
  v_booking_id text;
  v_station_id text;
  v_booking_ids text[] := '{}'::text[];
  v_station_ids text[] := '{}'::text[];
  v_first_booking_id text;
  v_first_entity_id text;
  v_end timestamptz;
  v_result jsonb;
  v_updated jsonb := '[]'::jsonb;
  v_conflict jsonb;
  i integer;
begin
  if coalesce(nullif(auth.jwt()->>'role', ''), nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''), auth.role()) <> 'service_role' and (
    not public.is_rd_firebase_staff()
    or v_actor = ''
    or coalesce(auth.jwt()->'firebase'->>'sign_in_provider', '') = 'anonymous'
  ) then
    raise exception 'Authenticated RD Dashboard staff access is required.' using errcode = '42501';
  end if;

  if p_payload is not null and pg_catalog.jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Mutation payload must be a JSON object.' using errcode = '22023';
  end if;

  perform rd_internal.require_staff_mode('advancedBooking');
  perform rd_internal.assert_can_override_conflict(p_payload);

  select result into v_existing
  from public.mutation_receipts
  where mutation_id = v_mutation_id and actor_uid = v_actor;
  if found then
    return v_existing;
  end if;

  if exists (select 1 from public.mutation_receipts where mutation_id = v_mutation_id) then
    raise exception 'Mutation ID belongs to another user.' using errcode = '42501';
  end if;

  v_start := coalesce(
    nullif(p_payload->>'scheduledStartTime', ''),
    nullif(p_payload->>'newStartTime', '')
  )::timestamptz;
  if v_start is null then
    raise exception 'scheduledStartTime or newStartTime is required.';
  end if;

  v_req_duration := nullif(p_payload->>'durationMinutes', '')::integer;
  if v_req_duration is not null and (v_req_duration < 10 or v_req_duration > 300) then
    raise exception 'Booking duration must be between 10 minutes and 5 hours.';
  end if;

  v_new_date := (v_start at time zone 'Asia/Kolkata')::date;
  v_open := (v_new_date::timestamp + time '10:00') at time zone 'Asia/Kolkata';
  v_close := (v_new_date::timestamp + time '23:30') at time zone 'Asia/Kolkata';
  if v_start < v_open or v_start >= v_close then
    raise exception 'Group rescheduled start time must fit within 10:00 AM to 11:30 PM operating hours.';
  end if;

  if jsonb_typeof(p_payload->'assignments') = 'array'
     and jsonb_array_length(p_payload->'assignments') > 0 then
    v_assignments := p_payload->'assignments';
  else
    v_group_id := nullif(trim(coalesce(p_payload->>'groupId', '')), '');
    if v_group_id is null then
      raise exception 'assignments or groupId is required.';
    end if;
    select coalesce(
      jsonb_agg(
        jsonb_build_object('bookingId', b.id, 'stationId', b.station_id)
        order by b.created_at asc
      ),
      '[]'::jsonb
    )
    into v_assignments
    from public.bookings b
    where b.group_id = v_group_id
      and b.status in ('SCHEDULED', 'READY');

    if jsonb_array_length(v_assignments) = 0 then
      raise exception 'No movable bookings found for group %.', v_group_id;
    end if;
  end if;

  for v_item in select value from jsonb_array_elements(v_assignments)
  loop
    v_booking_id := nullif(trim(coalesce(v_item->>'bookingId', '')), '');
    if v_booking_id is null then
      raise exception 'Each reschedule assignment requires bookingId.';
    end if;

    select * into v_booking from public.bookings where id = v_booking_id for update;
    if not found then
      raise exception 'Booking % not found.', v_booking_id;
    end if;
    if v_booking.status not in ('SCHEDULED', 'READY') then
      raise exception 'Only SCHEDULED or READY bookings can be rescheduled (got %).', v_booking.status;
    end if;

    v_station_id := coalesce(nullif(trim(coalesce(v_item->>'stationId', '')), ''), v_booking.station_id);
    if v_booking_id = any(v_booking_ids) or v_station_id = any(v_station_ids) then
      raise exception 'Duplicate booking or setup assignment in group reschedule.';
    end if;

    select * into v_station from public.stations where id = v_station_id for update;
    if not found then
      raise exception 'Target station % not found.', v_station_id;
    end if;
    if v_station.status = 'maintenance' then
      raise exception 'Station % is under maintenance.', v_station.name;
    end if;

    select * into v_setup from public.setup_types where id = v_station.setup_type_id;
    if not (v_booking.player_count = any(v_setup.allowed_player_counts)) then
      raise exception 'Player count for booking % is not supported by %.', v_booking_id, v_station.name;
    end if;

    v_eff_duration := coalesce(v_req_duration, v_booking.duration_minutes);
    if v_eff_duration < 10 or v_eff_duration > 300 then
      raise exception 'Booking duration must be between 10 minutes and 5 hours.';
    end if;
    v_end := v_start + make_interval(mins => v_eff_duration);
    if v_end > v_close then
      raise exception 'Group item on station % extends past 11:30 PM closing boundary.', v_station.name;
    end if;

    v_booking_ids := array_append(v_booking_ids, v_booking_id);
    v_station_ids := array_append(v_station_ids, v_station_id);
    if v_first_booking_id is null then
      v_first_booking_id := v_booking_id;
    end if;
    if v_group_id is null and v_booking.group_id is not null then
      v_group_id := v_booking.group_id;
    end if;
  end loop;

  v_first_entity_id := coalesce(nullif(v_group_id, ''), v_first_booking_id);

  for i in 1 .. coalesce(array_length(v_booking_ids, 1), 0)
  loop
    v_booking_id := v_booking_ids[i];
    v_station_id := v_station_ids[i];
    select * into v_booking from public.bookings where id = v_booking_id;
    v_eff_duration := coalesce(v_req_duration, v_booking.duration_minutes);
    v_end := v_start + make_interval(mins => v_eff_duration);

    if v_eff_duration < 60 or mod(v_eff_duration, 30) <> 0 then
      select * into v_other
      from public.bookings b
      where b.station_id = any(v_station_ids)
        and b.id <> all(v_booking_ids)
        and b.status in ('SCHEDULED', 'READY')
        and b.scheduled_start_time > v_start
      order by b.scheduled_start_time asc
      limit 1;

      if not found then
        raise exception 'Booking duration (% minutes) outside 60–300m 30-minute increments is only permitted when justified by an upcoming confirmed booking.', v_eff_duration;
      end if;

      if (v_end + interval '5 minutes') > v_other.scheduled_start_time then
        raise exception 'Short-gap group booking must finish at least 5 minutes before the next booking at %.', to_char(v_other.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM');
      end if;
    end if;

    if not coalesce((p_payload->>'overrideConflict')::boolean, false) then
      if exists (
        select 1 from public.sessions s
        where s.station_id = v_station_id
          and s.status in ('active', 'paused')
          and s.id is distinct from v_booking.session_id
          and (s.current_end_time is null or s.current_end_time > (v_start - interval '1 minute'))
          and s.actual_start_time < (v_end + interval '1 minute')
      ) then
        v_result := jsonb_build_object(
          'ok', false,
          'conflict', true,
          'message', 'Reschedule slot overlaps an active playing session.',
          'conflictData', jsonb_build_object('type', 'RESCHEDULE_VS_SESSION', 'stationId', v_station_id)
        );
        perform public.rd_record_mutation_result(v_mutation_id, 'BOOKING', v_first_entity_id, 'reschedule_booking_group', p_payload, v_result, v_actor, p_client_timestamp);
        return v_result;
      end if;

      select * into v_other
      from public.bookings b
      where b.station_id = v_station_id
        and b.id <> all(v_booking_ids)
        and b.status in ('SCHEDULED', 'READY', 'ACTIVE')
        and (
          (
            b.scheduled_start_time > v_start
            and b.status in ('SCHEDULED', 'READY')
            and b.scheduled_start_time < (v_end + interval '5 minutes')
            and b.scheduled_end_time > v_start
          )
          or (
            b.scheduled_start_time < (v_end + interval '1 minute')
            and b.scheduled_end_time > (v_start - interval '1 minute')
          )
        )
      order by b.scheduled_start_time asc
      limit 1;

      if found then
        v_conflict := public.rd_conflict_json(
          v_station_id,
          'BOOKING_VS_BOOKING',
          public.rd_booking_json(v_booking_id),
          public.rd_booking_json(v_other.id),
          0,
          case
            when v_other.scheduled_start_time >= v_end
                 and v_other.scheduled_start_time < (v_end + interval '5 minutes')
            then format('Booking must end at least 5 minutes before upcoming reservation at %s.', to_char(v_other.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM'))
            else 'Rescheduled group booking overlaps an existing reservation.'
          end
        );
        v_result := jsonb_build_object(
          'ok', false,
          'conflict', true,
          'message', case
            when v_other.scheduled_start_time >= v_end
                 and v_other.scheduled_start_time < (v_end + interval '5 minutes')
            then format('Booking must end at least 5 minutes before upcoming reservation at %s.', to_char(v_other.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM'))
            else 'A selected setup already has an overlapping reservation.'
          end,
          'conflictData', v_conflict
        );
        perform public.rd_record_mutation_result(v_mutation_id, 'BOOKING', v_first_entity_id, 'reschedule_booking_group', p_payload, v_result, v_actor, p_client_timestamp);
        return v_result;
      end if;
    end if;
  end loop;

  for i in 1 .. coalesce(array_length(v_booking_ids, 1), 0)
  loop
    v_booking_id := v_booking_ids[i];
    v_station_id := v_station_ids[i];
    select * into v_booking from public.bookings where id = v_booking_id;
    select * into v_station from public.stations where id = v_station_id;
    select * into v_setup from public.setup_types where id = v_station.setup_type_id;
    v_eff_duration := coalesce(v_req_duration, v_booking.duration_minutes);
    v_end := v_start + make_interval(mins => v_eff_duration);

    update public.bookings
    set station_id = v_station.id,
        setup_type_id = v_setup.id,
        setup_title = v_setup.title,
        platform = v_setup.platform,
        tier = v_station.tier,
        scheduled_date = v_new_date,
        scheduled_start_time = v_start,
        scheduled_end_time = v_end,
        duration_minutes = v_eff_duration,
        version = version + 1
    where id = v_booking_id;

    v_updated := v_updated || public.rd_booking_json(v_booking_id);
  end loop;

  v_result := jsonb_build_object(
    'ok', true,
    'booking', v_updated->0,
    'updatedBookings', v_updated
  );
  perform public.rd_record_mutation_result(
    v_mutation_id, 'BOOKING', v_first_entity_id, 'reschedule_booking_group',
    p_payload, v_result, v_actor, p_client_timestamp
  );
  insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
  values (
    'evt_' || replace(gen_random_uuid()::text, '-', ''),
    v_mutation_id,
    'BOOKING',
    v_first_entity_id,
    'BOOKING_GROUP_RESCHEDULED',
    v_result,
    v_actor
  );

  return v_result;
end;
$function$;

CREATE OR REPLACE FUNCTION public.rd_cancel_booking_v2(p_payload jsonb DEFAULT '{}'::jsonb, p_mutation_id text DEFAULT NULL::text, p_client_timestamp timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor text := rd_internal.require_staff_mode('advancedBooking');
  v_now timestamptz := pg_catalog.now();
  v_payload jsonb := coalesce(p_payload, '{}'::jsonb);
  v_mutation_id text := coalesce(nullif(btrim(coalesce(p_mutation_id, '')), ''), pg_catalog.gen_random_uuid()::text);
  v_booking_id text := nullif(btrim(coalesce(v_payload->>'bookingId', v_payload->>'id', '')), '');
  v_existing jsonb;
  v_booking public.bookings%rowtype;
  v_reason text := nullif(btrim(coalesce(v_payload->>'cancellationReason', v_payload->>'reason', '')), '');
  v_refund_status text := upper(nullif(btrim(coalesce(v_payload->>'advanceRefundStatus', '')), ''));
  v_refund_cash integer := coalesce((v_payload->>'refundedCashInr')::integer, 0);
  v_refund_upi integer := coalesce((v_payload->>'refundedUpiInr')::integer, 0);
  v_refund_note text := nullif(btrim(coalesce(v_payload->>'refundReferenceNote', '')), '');
  v_paid_amt integer := 0;
  v_response jsonb;
begin
  if v_booking_id is null then
    raise exception 'bookingId is required.' using errcode = '22023';
  end if;

  select mr.result into v_existing
  from public.mutation_receipts mr
  where mr.mutation_id = v_mutation_id
    and mr.operation = 'cancel_booking';
  if found and v_existing is not null then
    return v_existing;
  end if;

  select * into v_booking
  from public.bookings
  where id = v_booking_id
  for update;

  if not found then
    raise exception 'Booking not found.' using errcode = 'P0002';
  end if;

  if v_booking.status = 'COMPLETED' or v_booking.status = 'ACTIVE' then
    raise exception 'Cannot cancel a booking that is already %.', v_booking.status using errcode = '42501';
  end if;

  v_paid_amt := coalesce(v_booking.paid_amount_inr, 0);
  if v_refund_status is null then
    if v_booking.payment_status = 'PAID' and v_paid_amt > 0 then
      v_refund_status := case
        when v_refund_cash > 0 and v_refund_upi > 0 then 'REFUNDED_SPLIT'
        when v_refund_cash > 0 then 'REFUNDED_CASH'
        when v_refund_upi > 0 then 'REFUNDED_UPI'
        else 'PENDING_REFUND'
      end;
    else
      v_refund_status := 'NOT_APPLICABLE';
    end if;
  end if;

  if v_refund_cash < 0 or v_refund_upi < 0 then
    raise exception 'Refunded Cash/UPI amounts cannot be negative.' using errcode = '22023';
  end if;
  if v_paid_amt > 0 and (v_refund_cash + v_refund_upi) > v_paid_amt then
    raise exception 'Refunded amount (%) exceeds advance paid amount (%).', (v_refund_cash + v_refund_upi), v_paid_amt
      using errcode = '22023';
  end if;

  update public.bookings
  set
    status = 'CANCELLED',
    cancelled_at = coalesce(cancelled_at, v_now),
    cancellation_reason = coalesce(v_reason, cancellation_reason),
    advance_refund_status = v_refund_status,
    refunded_cash_inr = v_refund_cash,
    refunded_upi_inr = v_refund_upi,
    refunded_at = case when (v_refund_cash + v_refund_upi) > 0 then coalesce(refunded_at, v_now) else refunded_at end,
    refunded_by = case when (v_refund_cash + v_refund_upi) > 0 then coalesce(refunded_by, v_actor) else refunded_by end,
    refund_reference_note = coalesce(v_refund_note, refund_reference_note),
    version = version + 1,
    updated_at = v_now
  where id = v_booking.id;

  if v_booking.wallet_member_uuid is not null then
    insert into public.wallet_member_audit (
      member_uuid, event_type, actor_uid, before_state, after_state, idempotency_key, reason
    )
    values (
      v_booking.wallet_member_uuid,
      'BOOKING_CANCELLED',
      v_actor,
      jsonb_build_object(
        'bookingId', v_booking.id,
        'previousStatus', v_booking.status,
        'paidAmountInr', v_paid_amt
      ),
      jsonb_build_object(
        'bookingId', v_booking.id,
        'status', 'CANCELLED',
        'advanceRefundStatus', v_refund_status,
        'refundedCashInr', v_refund_cash,
        'refundedUpiInr', v_refund_upi
      ),
      'bk_cancel:' || v_booking.id || ':' || v_mutation_id,
      coalesce(v_reason, 'Booking cancelled')
    )
    on conflict do nothing;
  end if;

  v_response := jsonb_build_object(
    'ok', true,
    'booking', public.rd_booking_json(v_booking.id)
  );

  perform public.rd_record_mutation_result(
    v_mutation_id, 'BOOKING', v_booking.id, 'cancel_booking',
    v_payload, v_response, v_actor, p_client_timestamp
  );

  insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
  values (
    'evt_' || replace(pg_catalog.gen_random_uuid()::text, '-', ''),
    v_mutation_id, 'BOOKING', v_booking.id, 'BOOKING_CANCELLED', v_response, v_actor
  )
  on conflict do nothing;

  return v_response;
end;
$function$;

CREATE OR REPLACE FUNCTION public.rd_edit_session_start_time(p_payload jsonb DEFAULT '{}'::jsonb, p_mutation_id text DEFAULT NULL::text, p_client_timestamp timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_now timestamptz := now();
  v_actor text := coalesce(
    nullif(trim(auth.jwt()->>'sub'), ''),
    CASE WHEN auth.role() = 'service_role' THEN 'service_role' ELSE '' END
  );
  v_sign_in_provider text := coalesce(auth.jwt()->'firebase'->>'sign_in_provider', '');
  v_mutation_id text := coalesce(
    nullif(trim(p_mutation_id), ''),
    'mut_' || replace(gen_random_uuid()::text, '-', '')
  );
  v_existing jsonb;
  v_station_id text;
  v_sorted_station_ids text[];
  v_lock_attempt integer := 0;
  v_session public.sessions%rowtype;
  v_other_booking public.bookings%rowtype;
  v_session_id text;
  v_expected_version bigint;
  v_override_conflict boolean := false;
  v_can_override_conflict boolean := false;
  v_override_raw text;
  v_raw_start text;
  v_corrected_start timestamptz;
  v_corrected_end timestamptz;
  v_existing_start timestamptz;
  v_session_day date;
  v_corrected_day date;
  v_open timestamptz;
  v_close timestamptz;
  v_pause_seconds integer := 0;
  v_previous_actual_start timestamptz;
  v_conflict jsonb;
  v_result jsonb;
BEGIN
  IF auth.role() <> 'service_role' AND (
    NOT public.is_rd_firebase_staff()
    OR v_actor = ''
    OR v_sign_in_provider = 'anonymous'
  ) THEN
    RAISE EXCEPTION 'Authenticated RD Dashboard staff access is required.' USING ERRCODE = '42501';
  END IF;

  IF p_payload IS NOT NULL AND jsonb_typeof(p_payload) <> 'object' THEN
    RAISE EXCEPTION 'Mutation payload must be a JSON object.' USING ERRCODE = '22023';
  END IF;

  SELECT result INTO v_existing
  FROM public.mutation_receipts
  WHERE mutation_id = v_mutation_id AND actor_uid = v_actor;
  IF FOUND THEN
    RETURN v_existing;
  END IF;

  IF EXISTS (SELECT 1 FROM public.mutation_receipts WHERE mutation_id = v_mutation_id) THEN
    RAISE EXCEPTION 'Mutation ID belongs to another user.' USING ERRCODE = '42501';
  END IF;

  v_session_id := nullif(btrim(coalesce(p_payload->>'sessionId', '')), '');
  IF v_session_id IS NULL THEN
    RAISE EXCEPTION 'sessionId is required.' USING ERRCODE = '22023';
  END IF;

  <<lock_loop>>
  LOOP
    v_lock_attempt := v_lock_attempt + 1;

    SELECT station_id INTO v_station_id
    FROM public.sessions
    WHERE id = v_session_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Session not found.' USING ERRCODE = 'P0002';
    END IF;

    PERFORM 1 FROM public.stations WHERE id = v_station_id FOR UPDATE;

    SELECT * INTO v_session
    FROM public.sessions
    WHERE id = v_session_id
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Session not found.' USING ERRCODE = 'P0002';
    END IF;

    EXIT lock_loop WHEN v_session.station_id = v_station_id;

    SELECT array_agg(DISTINCT s_id ORDER BY s_id ASC)
    INTO v_sorted_station_ids
    FROM unnest(ARRAY[v_station_id, v_session.station_id]) AS s_id
    WHERE nullif(btrim(s_id), '') IS NOT NULL;

    IF array_length(v_sorted_station_ids, 1) IS NOT NULL THEN
      PERFORM 1
      FROM public.stations st
      WHERE st.id = ANY(v_sorted_station_ids)
      ORDER BY st.id ASC
      FOR UPDATE;
    END IF;

    IF v_lock_attempt >= 2 THEN
      SELECT * INTO v_session
      FROM public.sessions
      WHERE id = v_session_id
      FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Session not found.' USING ERRCODE = 'P0002';
      END IF;
      EXIT lock_loop;
    END IF;
  END LOOP lock_loop;

  PERFORM rd_internal.require_staff_mode(CASE WHEN v_session.mode = 'OPEN_TIMER' THEN 'openTimer' ELSE 'fixedTimer' END);

  IF v_session.status NOT IN ('active', 'paused') THEN
    RAISE EXCEPTION 'Cannot edit start time of an inactive session.' USING ERRCODE = '22023';
  END IF;

  IF v_session.is_paused OR v_session.status = 'paused' THEN
    RAISE EXCEPTION 'Resume this session before correcting its start time.' USING ERRCODE = '22023';
  END IF;

  IF nullif(p_payload->>'expectedVersion', '') IS NOT NULL THEN
    IF (p_payload->>'expectedVersion') !~ '^[0-9]+$' THEN
      RAISE EXCEPTION 'Invalid expectedVersion.' USING ERRCODE = '22023';
    END IF;
    v_expected_version := (p_payload->>'expectedVersion')::bigint;
    IF v_session.version <> v_expected_version THEN
      RAISE EXCEPTION 'Session was updated by another operation. Refresh and retry.' USING ERRCODE = '40001';
    END IF;
  END IF;

  IF p_payload ? 'overrideConflict' AND jsonb_typeof(p_payload->'overrideConflict') <> 'null' THEN
    IF jsonb_typeof(p_payload->'overrideConflict') = 'boolean' THEN
      v_override_conflict := (p_payload->>'overrideConflict')::boolean;
    ELSIF jsonb_typeof(p_payload->'overrideConflict') = 'string' THEN
      v_override_raw := lower(btrim(p_payload->>'overrideConflict'));
      IF v_override_raw = 'true' THEN
        v_override_conflict := true;
      ELSIF v_override_raw = 'false' THEN
        v_override_conflict := false;
      ELSE
        RAISE EXCEPTION 'Invalid overrideConflict flag.' USING ERRCODE = '22023';
      END IF;
    ELSE
      RAISE EXCEPTION 'Invalid overrideConflict flag.' USING ERRCODE = '22023';
    END IF;
  END IF;

  v_can_override_conflict := (auth.role() = 'service_role')
    OR rd_internal.is_rd_firebase_admin();

  IF v_override_conflict AND NOT v_can_override_conflict THEN
    RAISE EXCEPTION 'Only authorized Owners or Admins can override a reservation conflict when editing start time.'
      USING ERRCODE = '42501';
  END IF;

  v_raw_start := coalesce(
    nullif(btrim(p_payload->>'actualStartTime'), ''),
    nullif(btrim(p_payload->>'newStartTime'), '')
  );
  IF v_raw_start IS NULL THEN
    RAISE EXCEPTION 'actualStartTime or newStartTime is required.' USING ERRCODE = '22023';
  END IF;

  BEGIN
    v_corrected_start := v_raw_start::timestamptz;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'Invalid start time format.' USING ERRCODE = '22023';
  END;

  IF v_corrected_start IS NULL THEN
    RAISE EXCEPTION 'Invalid start time format.' USING ERRCODE = '22023';
  END IF;

  IF v_corrected_start > v_now THEN
    RAISE EXCEPTION 'Start time cannot be set in the future.' USING ERRCODE = '22023';
  END IF;

  v_existing_start := coalesce(v_session.actual_start_time, v_session.start_time);
  v_session_day := (v_existing_start AT TIME ZONE 'Asia/Kolkata')::date;
  v_corrected_day := (v_corrected_start AT TIME ZONE 'Asia/Kolkata')::date;
  IF v_corrected_day <> v_session_day THEN
    RAISE EXCEPTION 'Corrected start time must belong to the same IST operating day (%).', v_session_day USING ERRCODE = '22023';
  END IF;

  v_open := (v_session_day::timestamp + time '10:00') AT TIME ZONE 'Asia/Kolkata';
  v_close := (v_session_day::timestamp + time '23:30') AT TIME ZONE 'Asia/Kolkata';
  IF v_corrected_start < v_open OR v_corrected_start >= v_close THEN
    RAISE EXCEPTION 'Start time must be within operating hours (10:00 AM to 11:30 PM IST).' USING ERRCODE = '22023';
  END IF;

  v_previous_actual_start := v_session.actual_start_time;

  IF v_session.booking_id IS NOT NULL THEN
    PERFORM 1 FROM public.bookings WHERE id = v_session.booking_id FOR UPDATE;

    UPDATE public.sessions
    SET actual_start_time = v_corrected_start,
        version = version + 1,
        updated_at = v_now
    WHERE id = v_session.id;

    UPDATE public.bookings
    SET actual_start_time = v_corrected_start,
        version = version + 1,
        updated_at = v_now
    WHERE id = v_session.booking_id;
  ELSIF v_session.mode = 'FIXED' THEN
    IF v_session.planned_duration_minutes IS NULL OR v_session.planned_duration_minutes <= 0 THEN
      RAISE EXCEPTION 'Fixed session has invalid planned duration.' USING ERRCODE = '22023';
    END IF;

    v_pause_seconds := greatest(0, coalesce(v_session.total_pause_seconds, 0));
    v_corrected_end := v_corrected_start + make_interval(mins => v_session.planned_duration_minutes, secs => v_pause_seconds);
    IF v_corrected_end > v_close THEN
      RAISE EXCEPTION 'Adjusted end time exceeds 11:30 PM closing boundary.' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_other_booking
    FROM public.bookings
    WHERE station_id = v_session.station_id
      AND status IN ('SCHEDULED', 'READY')
      AND id IS DISTINCT FROM v_session.booking_id
      AND scheduled_start_time < v_corrected_end
      AND scheduled_end_time > v_corrected_start
    ORDER BY scheduled_start_time ASC
    LIMIT 1;

    IF FOUND AND NOT v_override_conflict THEN
      v_conflict := public.rd_conflict_json(
        v_session.station_id,
        'SESSION_VS_BOOKING',
        jsonb_build_object(
          'id', v_session.id,
          'type', 'SESSION',
          'name', v_session.customer_name,
          'stationId', v_session.station_id,
          'startTime', v_corrected_start,
          'endTime', v_corrected_end
        ),
        jsonb_build_object(
          'id', v_other_booking.id,
          'type', 'BOOKING',
          'name', v_other_booking.customer_name,
          'stationId', v_other_booking.station_id,
          'startTime', v_other_booking.scheduled_start_time,
          'endTime', v_other_booking.scheduled_end_time
        ),
        greatest(0, floor(extract(epoch FROM (v_corrected_end - v_other_booking.scheduled_start_time)) / 60)::integer),
        format(
          'Corrected start time overlaps upcoming reservation at %s.',
          to_char(v_other_booking.scheduled_start_time AT TIME ZONE 'Asia/Kolkata', 'HH12:MI AM')
        )
      ) || jsonb_build_object('allowOverride', v_can_override_conflict);

      v_result := jsonb_build_object(
        'ok', false,
        'conflict', true,
        'message', 'Corrected start time overlaps an upcoming reservation.',
        'conflictData', v_conflict
      );
      PERFORM public.rd_record_mutation_result(
        v_mutation_id, 'SESSION', v_session.id, 'edit_session_start_time',
        p_payload, v_result, v_actor, p_client_timestamp
      );
      RETURN v_result;
    END IF;

    UPDATE public.sessions
    SET actual_start_time = v_corrected_start,
        start_time = v_corrected_start,
        current_end_time = v_corrected_end,
        end_time = v_corrected_end,
        version = version + 1,
        updated_at = v_now
    WHERE id = v_session.id;
  ELSE
    v_corrected_end := NULL;

    UPDATE public.sessions
    SET actual_start_time = v_corrected_start,
        start_time = v_corrected_start,
        current_end_time = NULL,
        end_time = NULL,
        version = version + 1,
        updated_at = v_now
    WHERE id = v_session.id;
  END IF;

  v_result := jsonb_build_object(
    'ok', true,
    'stationId', v_session.station_id,
    'overrideConflict', v_override_conflict,
    'previousActualStartTime', v_previous_actual_start,
    'correctedActualStartTime', v_corrected_start,
    'session', public.rd_session_json(v_session.id)
  );

  IF v_session.booking_id IS NOT NULL THEN
    v_result := v_result || jsonb_build_object('booking', public.rd_booking_json(v_session.booking_id));
  END IF;

  PERFORM public.rd_record_mutation_result(
    v_mutation_id, 'SESSION', v_session.id, 'edit_session_start_time',
    p_payload, v_result, v_actor, p_client_timestamp
  );

  INSERT INTO public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
  VALUES (
    'evt_' || replace(gen_random_uuid()::text, '-', ''),
    v_mutation_id,
    'SESSION',
    v_session.id,
    'SESSION_START_TIME_EDITED',
    v_result,
    v_actor
  );

  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.rd_change_session_player_count(p_payload jsonb DEFAULT '{}'::jsonb, p_mutation_id text DEFAULT NULL::text, p_client_timestamp timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_now timestamptz := now();
  v_actor text := coalesce(
    nullif(trim(auth.jwt()->>'sub'), ''),
    case when auth.role() = 'service_role' then 'service_role' else '' end
  );
  v_sign_in_provider text := coalesce(auth.jwt()->'firebase'->>'sign_in_provider', '');
  v_mutation_id text := coalesce(
    nullif(trim(p_mutation_id), ''),
    'mut_' || replace(gen_random_uuid()::text, '-', '')
  );
  v_existing jsonb;
  v_session_id text;
  v_station_id text;
  v_sorted_station_ids text[];
  v_lock_attempt integer := 0;
  v_session public.sessions%rowtype;
  v_station public.stations%rowtype;
  v_setup public.setup_types%rowtype;
  v_expected_version bigint;
  v_raw_new_count text;
  v_raw_delta text;
  v_new_count integer;
  v_previous_count integer;
  v_result jsonb;
begin
  if auth.role() <> 'service_role' and (
    not public.is_rd_firebase_staff()
    or v_actor = ''
    or v_sign_in_provider = 'anonymous'
  ) then
    raise exception 'Authenticated RD Dashboard staff access is required.' using errcode = '42501';
  end if;

  if p_payload is not null and jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Mutation payload must be a JSON object.' using errcode = '22023';
  end if;

  select result into v_existing
  from public.mutation_receipts
  where mutation_id = v_mutation_id and actor_uid = v_actor;
  if found then
    return v_existing;
  end if;

  if exists (select 1 from public.mutation_receipts where mutation_id = v_mutation_id) then
    raise exception 'Mutation ID belongs to another user.' using errcode = '42501';
  end if;

  v_session_id := nullif(btrim(coalesce(p_payload->>'sessionId', '')), '');
  if v_session_id is null then
    raise exception 'sessionId is required.' using errcode = '22023';
  end if;

  -- Canonical sorted station -> session lock acquisition with bounded retry
  <<lock_loop>>
  loop
    v_lock_attempt := v_lock_attempt + 1;

    select station_id into v_station_id
    from public.sessions
    where id = v_session_id;
    if not found then
      raise exception 'Session not found.' using errcode = 'P0002';
    end if;

    perform 1 from public.stations where id = v_station_id for update;

    select * into v_session
    from public.sessions
    where id = v_session_id
    for update;
    if not found then
      raise exception 'Session not found.' using errcode = 'P0002';
    end if;

    exit lock_loop when v_session.station_id = v_station_id;

    select array_agg(distinct s_id order by s_id asc)
    into v_sorted_station_ids
    from unnest(array[v_station_id, v_session.station_id]) as s_id
    where nullif(btrim(s_id), '') is not null;

    if array_length(v_sorted_station_ids, 1) is not null then
      perform 1
      from public.stations st
      where st.id = any(v_sorted_station_ids)
      order by st.id asc
      for update;
    end if;

    if v_lock_attempt >= 2 then
      select * into v_session
      from public.sessions
      where id = v_session_id
      for update;
      if not found then
        raise exception 'Session not found.' using errcode = 'P0002';
      end if;
      exit lock_loop;
    end if;
  end loop lock_loop;

  perform rd_internal.require_staff_mode(case when v_session.mode = 'OPEN_TIMER' then 'openTimer' else 'fixedTimer' end);

  if v_session.status not in ('active', 'paused') then
    raise exception 'Cannot change player count of inactive session.' using errcode = '22023';
  end if;

  if nullif(p_payload->>'expectedVersion', '') is not null then
    if (p_payload->>'expectedVersion') !~ '^[0-9]+$' then
      raise exception 'Invalid expectedVersion.' using errcode = '22023';
    end if;
    v_expected_version := (p_payload->>'expectedVersion')::bigint;
    if v_session.version <> v_expected_version then
      raise exception 'Session was updated by another operation. Refresh and retry.' using errcode = '40001';
    end if;
  end if;

  select * into v_station
  from public.stations
  where id = v_session.station_id;

  select * into v_setup
  from public.setup_types
  where id = coalesce(v_station.setup_type_id, v_session.setup_type_id);
  if not found then
    raise exception 'Setup capacity definition not found for station %.', v_session.station_id using errcode = 'P0002';
  end if;

  v_raw_new_count := nullif(btrim(coalesce(p_payload->>'newPlayerCount', '')), '');
  v_raw_delta := nullif(btrim(coalesce(p_payload->>'delta', '')), '');

  if v_raw_new_count is not null then
    if v_raw_new_count !~ '^[0-9]+$' then
      raise exception 'Player count must be a positive whole integer.' using errcode = '22023';
    end if;
    v_new_count := v_raw_new_count::integer;
  elsif v_raw_delta is not null then
    if v_raw_delta !~ '^-?[0-9]+$' then
      raise exception 'Player delta must be a whole integer.' using errcode = '22023';
    end if;
    v_new_count := v_session.player_count + v_raw_delta::integer;
  else
    raise exception 'newPlayerCount or delta is required.' using errcode = '22023';
  end if;

  if v_new_count is null or v_new_count < 1 or not (v_new_count = any(v_setup.allowed_player_counts)) then
    raise exception 'Player count % not supported for this setup.', coalesce(v_new_count::text, '<null>')
      using errcode = '22023';
  end if;

  v_previous_count := v_session.player_count;

  if v_new_count = v_previous_count then
    v_result := jsonb_build_object(
      'ok', true,
      'stationId', v_session.station_id,
      'previousPlayerCount', v_previous_count,
      'newPlayerCount', v_new_count,
      'session', public.rd_session_json(v_session.id)
    );
    perform public.rd_record_mutation_result(
      v_mutation_id, 'SESSION', v_session.id, 'change_player_count',
      p_payload, v_result, v_actor, p_client_timestamp
    );
    return v_result;
  end if;

  insert into public.session_player_changes (id, session_id, delta, new_player_count, changed_at)
  values (
    'spc_' || replace(gen_random_uuid()::text, '-', ''),
    v_session.id,
    v_new_count - v_previous_count,
    v_new_count,
    v_now
  );

  update public.sessions
  set player_count = v_new_count,
      version = version + 1,
      updated_at = v_now
  where id = v_session.id;

  v_result := jsonb_build_object(
    'ok', true,
    'stationId', v_session.station_id,
    'previousPlayerCount', v_previous_count,
    'newPlayerCount', v_new_count,
    'session', public.rd_session_json(v_session.id)
  );

  perform public.rd_record_mutation_result(
    v_mutation_id, 'SESSION', v_session.id, 'change_player_count',
    p_payload, v_result, v_actor, p_client_timestamp
  );

  insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
  values (
    'evt_' || replace(gen_random_uuid()::text, '-', ''),
    v_mutation_id,
    'SESSION',
    v_session.id,
    'PLAYER_COUNT_CHANGED',
    v_result,
    v_actor
  );

  return v_result;
end;
$function$;

CREATE OR REPLACE FUNCTION public.rd_transfer_session_group(p_payload jsonb DEFAULT '{}'::jsonb, p_mutation_id text DEFAULT NULL::text, p_client_timestamp timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_now timestamptz := now();
  v_actor text := coalesce(
    nullif(trim(auth.jwt()->>'sub'), ''),
    case when coalesce(nullif(auth.jwt()->>'role', ''), nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''), auth.role()) = 'service_role' then 'service_role' else '' end
  );
  v_sign_in_provider text := coalesce(auth.jwt()->'firebase'->>'sign_in_provider', '');
  v_mutation_id text := coalesce(
    nullif(trim(p_mutation_id), ''),
    'mut_' || replace(gen_random_uuid()::text, '-', '')
  );
  v_existing jsonb;
  v_payload jsonb := coalesce(p_payload, '{}'::jsonb);
  v_session_id text;
  v_session public.sessions%rowtype;
  v_source_station public.stations%rowtype;
  v_dest_station public.stations%rowtype;
  v_dest_setup public.setup_types%rowtype;
  v_other_booking public.bookings%rowtype;
  v_conflict jsonb;
  v_expected_version bigint;
  v_destinations jsonb;
  v_dest_count integer;
  v_reason text;
  v_mark_oos boolean;
  v_override_conflict boolean;
  v_lock_station_ids text[];
  v_source_station_id text;
  v_lock_attempt integer := 0;

  v_source_player_count integer;
  v_source_slots text[] := array[]::text[];
  v_used_slots text[] := array[]::text[];
  v_remaining_slots text[] := array[]::text[];
  v_total_moving integer := 0;
  v_remaining_players integer := 0;

  -- Normalized validated destination entries (stored in jsonb array)
  v_resolved_dests jsonb := '[]'::jsonb;
  v_seen_station_ids text[] := array[]::text[];
  v_elem jsonb;
  v_dest_station_id text;
  v_dest_player_count integer;
  v_dest_slots text[];
  v_explicit_slots jsonb;
  v_slot_elem text;
  v_slot_idx integer;
  v_pool text[];
  v_pool_idx integer;

  v_session_close timestamptz;
  v_prev_segment_start timestamptz;
  v_prev_segment_pause integer;
  v_seg_effective_now timestamptz;
  v_segment_elapsed_sec integer;
  v_origin_id text;
  v_group_id text;
  v_scenario text;
  v_is_partial boolean;

  v_primary_dest jsonb;
  v_primary_dest_station public.stations%rowtype;
  v_primary_dest_setup public.setup_types%rowtype;
  v_primary_transfer_id text;
  v_child_id text;
  v_child_transfer_id text;
  v_created_ids text[] := array[]::text[];
  v_updated_ids text[] := array[]::text[];
  v_transfer_ids text[] := array[]::text[];
  v_ext record;
  v_pi record;
  v_updated_json jsonb := '[]'::jsonb;
  v_created_json jsonb := '[]'::jsonb;
  v_result jsonb;
begin
  -- Auth check: block anon, anonymous Firebase auth, empty sub, and non-staff
  if coalesce(nullif(auth.jwt()->>'role', ''), nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''), auth.role()) <> 'service_role' and (
    not public.is_rd_firebase_staff()
    or v_actor = ''
    or v_sign_in_provider = 'anonymous'
  ) then
    raise exception 'Authenticated RD Dashboard staff access is required.' using errcode = '42501';
  end if;

  if p_payload is not null and pg_catalog.jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Mutation payload must be a JSON object.' using errcode = '22023';
  end if;

  perform rd_internal.assert_can_override_conflict(v_payload);

  -- Idempotency check
  select result into v_existing
  from public.mutation_receipts
  where mutation_id = v_mutation_id and actor_uid = v_actor;
  if found then
    return v_existing;
  end if;

  if exists (select 1 from public.mutation_receipts where mutation_id = v_mutation_id) then
    raise exception 'Mutation ID belongs to another user.' using errcode = '42501';
  end if;

  v_session_id := nullif(btrim(coalesce(v_payload->>'sessionId', '')), '');
  if v_session_id is null then
    raise exception 'sessionId is required.' using errcode = '22023';
  end if;

  v_destinations := v_payload->'destinations';
  if v_destinations is null or jsonb_typeof(v_destinations) <> 'array' or jsonb_array_length(v_destinations) < 1 then
    raise exception 'At least 1 destination setup is required.' using errcode = '22023';
  end if;
  v_dest_count := jsonb_array_length(v_destinations);

  v_reason := coalesce(nullif(btrim(v_payload->>'reason'), ''), 'Staff Adjustment');
  v_mark_oos := coalesce((v_payload->>'markSourceOutOfService')::boolean, false);
  v_override_conflict := coalesce((v_payload->>'overrideConflict')::boolean, false);

  -- Acquire sorted station locks + session lock cleanly (deadlock-free even if called directly)
  <<lock_loop>>
  loop
    v_lock_attempt := v_lock_attempt + 1;

    select station_id into v_source_station_id
    from public.sessions
    where id = v_session_id;
    if not found then
      raise exception 'Session not found.' using errcode = 'P0002';
    end if;

    with raw_ids as (
      select v_source_station_id as sid
      union all
      select nullif(btrim(coalesce(elem->>'stationId', '')), '') as sid
      from jsonb_array_elements(v_destinations) as elem
    )
    select array_agg(distinct sid order by sid asc)
    into v_lock_station_ids
    from raw_ids
    where sid is not null;

    if array_length(v_lock_station_ids, 1) is not null then
      perform 1
      from public.stations st
      where st.id = any(v_lock_station_ids)
      order by st.id asc
      for update;
    end if;

    select * into v_session
    from public.sessions
    where id = v_session_id
    for update;
    if not found then
      raise exception 'Session not found.' using errcode = 'P0002';
    end if;

    exit lock_loop when v_session.station_id = v_source_station_id or v_lock_attempt >= 2;
  end loop lock_loop;

  perform rd_internal.require_staff_mode(case when v_session.mode = 'OPEN_TIMER' then 'openTimer' else 'fixedTimer' end);

  if v_session.status not in ('active', 'paused') then
    raise exception 'Cannot transfer session with status %.', v_session.status using errcode = '22023';
  end if;

  v_session_close := (((coalesce(v_session.actual_start_time, v_session.start_time) at time zone 'Asia/Kolkata')::date)::timestamp + time '23:30') at time zone 'Asia/Kolkata';
  if v_now >= v_session_close then
    raise exception 'Cannot transfer a session past the 11:30 PM closing boundary.' using errcode = '22023';
  end if;

  -- Optimistic concurrency lock
  if nullif(v_payload->>'expectedVersion', '') is not null then
    if (v_payload->>'expectedVersion') !~ '^[0-9]+$' then
      raise exception 'Invalid expectedVersion.' using errcode = '22023';
    end if;
    v_expected_version := (v_payload->>'expectedVersion')::bigint;
    if v_session.version <> v_expected_version then
      raise exception 'Session was updated by another operation. Refresh and retry.' using errcode = '40001';
    end if;
  end if;

  select * into v_source_station
  from public.stations
  where id = v_session.station_id;
  if not found then
    raise exception 'Source station not found.' using errcode = 'P0002';
  end if;

  -- Build authoritative source player slots list
  v_source_player_count := greatest(1, v_session.player_count);
  if v_session.assigned_player_slots is not null
     and jsonb_typeof(v_session.assigned_player_slots) = 'array'
     and jsonb_array_length(v_session.assigned_player_slots) = v_source_player_count then
    select array_agg(val)
    into v_source_slots
    from jsonb_array_elements_text(v_session.assigned_player_slots) as val;
  end if;
  if array_length(v_source_slots, 1) is distinct from v_source_player_count then
    v_source_slots := array[]::text[];
    for v_slot_idx in 1..v_source_player_count loop
      v_source_slots := array_append(v_source_slots, 'P' || v_slot_idx::text);
    end loop;
  end if;

  -- First pass: validate destinations, stations, occupancy, capacity, conflicts, and explicit slots
  for v_slot_idx in 0..(v_dest_count - 1) loop
    v_elem := v_destinations->v_slot_idx;
    if jsonb_typeof(v_elem) <> 'object' then
      raise exception 'Each destination entry must be an object.' using errcode = '22023';
    end if;

    v_dest_station_id := nullif(btrim(coalesce(v_elem->>'stationId', '')), '');
    if v_dest_station_id is null then
      raise exception 'Destination stationId is required.' using errcode = '22023';
    end if;
    if v_dest_station_id = v_session.station_id then
      raise exception 'Target setup cannot be the same as current setup.' using errcode = '22023';
    end if;
    if v_dest_station_id = any(v_seen_station_ids) then
      raise exception 'Duplicate destination station % is not allowed.', v_dest_station_id using errcode = '22023';
    end if;
    v_seen_station_ids := array_append(v_seen_station_ids, v_dest_station_id);

    if nullif(btrim(coalesce(v_elem->>'playerCount', '')), '') is null
       or (v_elem->>'playerCount') !~ '^[0-9]+$' then
      raise exception 'Destination playerCount must be a positive integer.' using errcode = '22023';
    end if;
    v_dest_player_count := (v_elem->>'playerCount')::integer;
    if v_dest_player_count < 1 then
      raise exception 'Destination playerCount must be at least 1.' using errcode = '22023';
    end if;

    select * into v_dest_station from public.stations where id = v_dest_station_id;
    if not found then
      raise exception 'Target station % not found.', v_dest_station_id using errcode = 'P0002';
    end if;
    if v_dest_station.status = 'maintenance' then
      raise exception 'Target station % is under maintenance.', v_dest_station.name using errcode = '22023';
    end if;
    if exists (
      select 1 from public.sessions s
      where s.station_id = v_dest_station.id
        and s.status in ('active', 'paused')
    ) then
      raise exception 'Target station % is already in an active session.', v_dest_station.name using errcode = '22023';
    end if;

    select * into v_dest_setup from public.setup_types where id = v_dest_station.setup_type_id;
    if not found then
      raise exception 'Target setup type not found for %.', v_dest_station.name using errcode = 'P0002';
    end if;
    if not (v_dest_player_count = any(v_dest_setup.allowed_player_counts)) then
      raise exception 'Player count % exceeds target setup capacity for %.', v_dest_player_count, v_dest_station.name using errcode = '22023';
    end if;

    -- Upcoming booking conflict check
    if not v_override_conflict then
      if v_session.mode = 'FIXED' and v_session.current_end_time is not null and v_session.current_end_time > v_now then
        select * into v_other_booking
        from public.bookings
        where station_id = v_dest_station.id
          and status in ('SCHEDULED', 'READY')
          and id is distinct from v_session.booking_id
          and scheduled_start_time < v_session.current_end_time
          and scheduled_end_time > v_now
        order by scheduled_start_time asc
        limit 1;
      elsif v_session.mode = 'OPEN_TIMER' then
        select * into v_other_booking
        from public.bookings
        where station_id = v_dest_station.id
          and status in ('SCHEDULED', 'READY')
          and id is distinct from v_session.booking_id
          and scheduled_start_time <= (v_now + interval '15 minutes')
          and scheduled_end_time > v_now
        order by scheduled_start_time asc
        limit 1;
      end if;

      if found then
        v_conflict := public.rd_conflict_json(
          v_dest_station.id,
          'TRANSFER_VS_BOOKING',
          jsonb_build_object(
            'id', v_session.id,
            'type', 'SESSION',
            'name', v_session.customer_name,
            'stationId', v_dest_station.id,
            'stationName', v_dest_station.name,
            'startTime', v_now,
            'endTime', v_session.current_end_time,
            'playerCount', v_dest_player_count,
            'status', v_session.status
          ),
          jsonb_build_object(
            'id', v_other_booking.id,
            'type', 'BOOKING',
            'name', v_other_booking.customer_name,
            'stationId', v_other_booking.station_id,
            'stationName', v_dest_station.name,
            'startTime', v_other_booking.scheduled_start_time,
            'endTime', v_other_booking.scheduled_end_time,
            'playerCount', v_other_booking.player_count,
            'status', v_other_booking.status
          ),
          case
            when v_session.current_end_time is not null
              then greatest(0, floor(extract(epoch from (v_session.current_end_time - v_other_booking.scheduled_start_time)) / 60)::integer)
            else 0
          end,
          format(
            'Target station %s has a reservation at %s.',
            v_dest_station.name,
            to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM')
          )
        );
        insert into public.sync_conflicts (entity_type, entity_id, conflict_type, local_payload, authoritative_payload)
        values ('SESSION', v_session.id, 'TRANSFER_VS_BOOKING', v_payload, public.rd_booking_json(v_other_booking.id));

        v_result := jsonb_build_object(
          'ok', false,
          'conflict', true,
          'message', format('Transfer overlaps an upcoming booking on %s.', v_dest_station.name),
          'conflictData', v_conflict
        );
        perform public.rd_record_mutation_result(v_mutation_id, 'SESSION', v_session.id, 'transfer_session_group', v_payload, v_result, v_actor, p_client_timestamp);
        insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
        values ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'SESSION', v_session.id, 'CONFLICT_CREATED', v_result, v_actor);
        return v_result;
      end if;
    end if;

    v_total_moving := v_total_moving + v_dest_player_count;

    -- Validate explicit playerSlots if supplied
    v_explicit_slots := v_elem->'playerSlots';
    v_dest_slots := array[]::text[];
    if v_explicit_slots is not null and jsonb_typeof(v_explicit_slots) = 'array' and jsonb_array_length(v_explicit_slots) > 0 then
      if jsonb_array_length(v_explicit_slots) <> v_dest_player_count then
        raise exception 'Player slots count for % must match % player(s).', v_dest_station.name, v_dest_player_count using errcode = '22023';
      end if;
      for v_slot_elem in select jsonb_array_elements_text(v_explicit_slots) loop
        v_slot_elem := btrim(v_slot_elem);
        if not (v_slot_elem = any(v_source_slots)) then
          raise exception 'Player slot % does not belong to active source session.', v_slot_elem using errcode = '22023';
        end if;
        if v_slot_elem = any(v_used_slots) then
          raise exception 'Player slot % cannot be assigned to multiple setups.', v_slot_elem using errcode = '22023';
        end if;
        v_used_slots := array_append(v_used_slots, v_slot_elem);
        v_dest_slots := array_append(v_dest_slots, v_slot_elem);
      end loop;
    end if;

    v_resolved_dests := v_resolved_dests || jsonb_build_object(
      'stationId', v_dest_station.id,
      'playerCount', v_dest_player_count,
      'slots', to_jsonb(v_dest_slots)
    );
  end loop;

  if v_total_moving <= 0 or v_total_moving > v_source_player_count then
    raise exception 'Total transferred players (%) exceeds active source player count (%).', v_total_moving, v_source_player_count using errcode = '22023';
  end if;

  v_remaining_players := v_source_player_count - v_total_moving;
  v_is_partial := v_remaining_players > 0;

  if v_mark_oos and v_is_partial then
    raise exception 'Cannot mark % Out of Service while % player(s) remain active on it.', v_source_station.name, v_remaining_players using errcode = '22023';
  end if;

  -- Second pass: assign remaining unused slots deterministically to destinations without explicit slots
  select coalesce(array_agg(s), array[]::text[])
  into v_pool
  from unnest(v_source_slots) as s
  where not (s = any(v_used_slots));

  v_pool_idx := 1;
  declare
    v_final_dests jsonb := '[]'::jsonb;
  begin
    for v_slot_idx in 0..(v_dest_count - 1) loop
      v_elem := v_resolved_dests->v_slot_idx;
      if jsonb_array_length(v_elem->'slots') = 0 then
        v_dest_player_count := (v_elem->>'playerCount')::integer;
        v_dest_slots := array[]::text[];
        for i in 1..v_dest_player_count loop
          if v_pool_idx <= coalesce(array_length(v_pool, 1), 0) then
            v_dest_slots := array_append(v_dest_slots, v_pool[v_pool_idx]);
            v_used_slots := array_append(v_used_slots, v_pool[v_pool_idx]);
            v_pool_idx := v_pool_idx + 1;
          end if;
        end loop;
        v_elem := jsonb_set(v_elem, '{slots}', to_jsonb(v_dest_slots));
      end if;
      v_final_dests := v_final_dests || v_elem;
    end loop;
    v_resolved_dests := v_final_dests;
  end;

  select coalesce(array_agg(s), array[]::text[])
  into v_remaining_slots
  from unnest(v_source_slots) as s
  where not (s = any(v_used_slots));

  -- Segment elapsed timing on source setup before transfer
  v_prev_segment_start := coalesce(v_session.segment_start_time, v_session.actual_start_time, v_session.start_time);
  v_prev_segment_pause := greatest(0, coalesce(v_session.segment_pause_seconds, 0));
  v_seg_effective_now := case
    when v_session.is_paused and v_session.current_pause_start is not null
      then least(v_now, v_session.current_pause_start)
    else v_now
  end;
  v_segment_elapsed_sec := greatest(
    0,
    floor(extract(epoch from (greatest(v_prev_segment_start, v_seg_effective_now) - v_prev_segment_start)))::integer - v_prev_segment_pause
  );

  -- Lineage & group linking (create booking_groups record when splitting/partial transfer creates >1 setup)
  v_origin_id := coalesce(v_session.origin_session_id, v_session.id);
  v_group_id := v_session.group_id;
  if v_group_id is null and (v_dest_count > 1 or v_is_partial) then
    v_group_id := 'grp_' || replace(gen_random_uuid()::text, '-', '');
    insert into public.booking_groups (id, name, customer_name, customer_phone, token_number, token_display, business_date)
    values (
      v_group_id,
      coalesce(nullif(btrim(v_session.customer_name), ''), 'Customer'),
      coalesce(nullif(btrim(v_session.customer_name), ''), 'Customer'),
      v_session.customer_phone,
      v_session.token_number,
      v_session.token_display,
      v_session.business_date
    )
    on conflict (id) do nothing;
  end if;

  if v_is_partial then
    v_scenario := 'PARTIAL_GROUP_TRANSFER';
  elsif v_dest_count = 1 then
    v_scenario := case when v_source_player_count = 1 then 'SOLO_TRANSFER' else 'COMPLETE_GROUP_TRANSFER' end;
  else
    select case when bool_and((d->>'playerCount')::integer = 1) then 'ONE_TO_MANY_SPLIT' else 'SUBGROUP_SPLIT' end
    into v_scenario
    from jsonb_array_elements(v_resolved_dests) as d;
  end if;

  -- Close previous open pricing segment on source session (or backfill initial closed segment)
  update public.session_pricing_segments
  set ended_at = v_now,
      elapsed_seconds = v_segment_elapsed_sec
  where session_id = v_session.id
    and ended_at is null;

  if not found then
    insert into public.session_pricing_segments (
      id, session_id, origin_session_id, station_id, station_name,
      setup_type_id, setup_title, player_count, player_slots,
      started_at, ended_at, elapsed_seconds, created_at
    ) values (
      'seg_' || replace(gen_random_uuid()::text, '-', ''),
      v_session.id,
      v_origin_id,
      v_source_station.id,
      v_source_station.name,
      v_session.setup_type_id,
      v_session.setup_title,
      v_source_player_count,
      to_jsonb(v_source_slots),
      v_prev_segment_start,
      v_now,
      v_segment_elapsed_sec,
      v_now
    );
  end if;

  -- Execute Scenario Branch
  if v_is_partial then
    -- PARTIAL GROUP TRANSFER:
    --   - Source session stays on source station with reduced playerCount & remaining slots
    --   - Each destination spawns a child session inheriting continuous timer & pause state
    insert into public.session_player_changes (id, session_id, delta, new_player_count, changed_at)
    values (
      'spc_' || replace(gen_random_uuid()::text, '-', ''),
      v_session.id,
      v_remaining_players - v_source_player_count,
      v_remaining_players,
      v_now
    );

    update public.sessions
    set player_count = v_remaining_players,
        assigned_player_slots = to_jsonb(v_remaining_slots),
        group_id = coalesce(group_id, v_group_id),
        origin_session_id = v_origin_id,
        version = version + 1,
        updated_at = v_now
    where id = v_session.id;

    insert into public.session_pricing_segments (
      id, session_id, origin_session_id, station_id, station_name,
      setup_type_id, setup_title, player_count, player_slots,
      started_at, created_at
    ) values (
      'seg_' || replace(gen_random_uuid()::text, '-', ''),
      v_session.id,
      v_origin_id,
      v_source_station.id,
      v_source_station.name,
      v_session.setup_type_id,
      v_session.setup_title,
      v_remaining_players,
      to_jsonb(v_remaining_slots),
      v_now,
      v_now
    );

    v_updated_ids := array_append(v_updated_ids, v_session.id);

    for v_slot_idx in 0..(v_dest_count - 1) loop
      v_elem := v_resolved_dests->v_slot_idx;
      v_dest_station_id := v_elem->>'stationId';
      v_dest_player_count := (v_elem->>'playerCount')::integer;

      select * into v_dest_station from public.stations where id = v_dest_station_id;
      select * into v_dest_setup from public.setup_types where id = v_dest_station.setup_type_id;

      v_child_id := 'ses_' || replace(gen_random_uuid()::text, '-', '');
      v_child_transfer_id := 'sxf_' || replace(gen_random_uuid()::text, '-', '');

      insert into public.sessions (
        id, station_id, setup_type_id, setup_title, platform, tier,
        player_count, initial_player_count, assigned_player_slots,
        mode, planned_duration_minutes, start_time, end_time, actual_start_time, current_end_time,
        is_paused, current_pause_start, total_pause_seconds, status,
        customer_name, customer_phone, booking_id, group_id, start_method,
        token_number, token_display, business_date,
        origin_session_id, parent_session_id, segment_start_time, segment_pause_seconds,
        created_at, updated_at
      ) values (
        v_child_id, v_dest_station.id, v_dest_setup.id, v_dest_setup.title, v_dest_setup.platform, v_dest_station.tier,
        v_dest_player_count, v_dest_player_count, v_elem->'slots',
        v_session.mode, v_session.planned_duration_minutes, v_session.start_time, v_session.end_time, v_session.actual_start_time, v_session.current_end_time,
        v_session.is_paused, v_session.current_pause_start, v_session.total_pause_seconds, v_session.status,
        v_session.customer_name, v_session.customer_phone, null, v_group_id, v_session.start_method,
        v_session.token_number, v_session.token_display, v_session.business_date,
        v_origin_id, v_session.id, v_now, 0,
        v_now, v_now
      );

      -- Clone extensions & pause intervals so child timer stays 100% consistent
      for v_ext in select * from public.session_extensions where session_id = v_session.id loop
        insert into public.session_extensions (id, session_id, added_minutes, created_at)
        values ('ext_' || replace(gen_random_uuid()::text, '-', ''), v_child_id, v_ext.added_minutes, v_ext.created_at);
      end loop;
      for v_pi in select * from public.session_pause_intervals where session_id = v_session.id loop
        insert into public.session_pause_intervals (id, session_id, paused_at, resumed_at, duration_seconds, created_at)
        values ('psi_' || replace(gen_random_uuid()::text, '-', ''), v_child_id, v_pi.paused_at, v_pi.resumed_at, v_pi.duration_seconds, v_pi.created_at);
      end loop;

      insert into public.session_transfers (
        id, session_id, source_session_id, target_session_id,
        from_station_id, from_station_name, to_station_id, to_station_name,
        transferred_player_count, transferred_player_slots, segment_elapsed_seconds,
        previous_version, new_version, actor_uid,
        reason, mark_source_out_of_service, transferred_at, created_at
      ) values (
        v_child_transfer_id, v_child_id, v_session.id, v_child_id,
        v_source_station.id, v_source_station.name, v_dest_station.id, v_dest_station.name,
        v_dest_player_count, v_elem->'slots', v_segment_elapsed_sec,
        v_session.version, 1, v_actor,
        v_reason, false, v_now, v_now
      );

      insert into public.session_pricing_segments (
        id, session_id, origin_session_id, station_id, station_name,
        setup_type_id, setup_title, player_count, player_slots,
        started_at, transfer_id, created_at
      ) values (
        'seg_' || replace(gen_random_uuid()::text, '-', ''),
        v_child_id, v_origin_id, v_dest_station.id, v_dest_station.name,
        v_dest_setup.id, v_dest_setup.title, v_dest_player_count, v_elem->'slots',
        v_now, v_child_transfer_id, v_now
      );

      update public.stations
      set status = 'active',
          updated_at = v_now
      where id = v_dest_station.id;

      v_created_ids := array_append(v_created_ids, v_child_id);
      v_transfer_ids := array_append(v_transfer_ids, v_child_transfer_id);
    end loop;

  else
    -- COMPLETE GROUP / SOLO / FULL SPLIT:
    --   - Destination #1 updates the existing session row in place (preserving food, drafts, booking FK)
    --   - Destinations #2..N spawn linked sibling child sessions
    v_primary_dest := v_resolved_dests->0;
    select * into v_primary_dest_station from public.stations where id = (v_primary_dest->>'stationId');
    select * into v_primary_dest_setup from public.setup_types where id = v_primary_dest_station.setup_type_id;

    v_primary_transfer_id := 'sxf_' || replace(gen_random_uuid()::text, '-', '');

    insert into public.session_transfers (
      id, session_id, source_session_id, target_session_id,
      from_station_id, from_station_name, to_station_id, to_station_name,
      transferred_player_count, transferred_player_slots, segment_elapsed_seconds,
      previous_version, new_version, actor_uid,
      reason, mark_source_out_of_service, transferred_at, created_at
    ) values (
      v_primary_transfer_id, v_session.id, v_session.id, v_session.id,
      v_source_station.id, v_source_station.name, v_primary_dest_station.id, v_primary_dest_station.name,
      (v_primary_dest->>'playerCount')::integer, v_primary_dest->'slots', v_segment_elapsed_sec,
      v_session.version, v_session.version + 1, v_actor,
      v_reason, v_mark_oos, v_now, v_now
    );
    v_transfer_ids := array_append(v_transfer_ids, v_primary_transfer_id);

    update public.sessions
    set station_id = v_primary_dest_station.id,
        setup_type_id = v_primary_dest_setup.id,
        setup_title = v_primary_dest_setup.title,
        platform = v_primary_dest_setup.platform,
        tier = v_primary_dest_station.tier,
        player_count = (v_primary_dest->>'playerCount')::integer,
        assigned_player_slots = v_primary_dest->'slots',
        group_id = coalesce(group_id, v_group_id),
        origin_session_id = v_origin_id,
        segment_start_time = v_now,
        segment_pause_seconds = 0,
        version = version + 1,
        updated_at = v_now
    where id = v_session.id;

    insert into public.session_pricing_segments (
      id, session_id, origin_session_id, station_id, station_name,
      setup_type_id, setup_title, player_count, player_slots,
      started_at, transfer_id, created_at
    ) values (
      'seg_' || replace(gen_random_uuid()::text, '-', ''),
      v_session.id, v_origin_id, v_primary_dest_station.id, v_primary_dest_station.name,
      v_primary_dest_setup.id, v_primary_dest_setup.title, (v_primary_dest->>'playerCount')::integer, v_primary_dest->'slots',
      v_now, v_primary_transfer_id, v_now
    );

    if v_session.booking_id is not null then
      update public.bookings
      set station_id = v_primary_dest_station.id,
          setup_type_id = v_primary_dest_setup.id,
          setup_title = v_primary_dest_setup.title,
          platform = v_primary_dest_setup.platform,
          version = version + 1,
          updated_at = v_now
      where id = v_session.booking_id;
    end if;

    update public.stations
    set status = case when v_mark_oos then 'maintenance' else 'available' end,
        updated_at = v_now
    where id = v_source_station.id;

    update public.stations
    set status = 'active',
        updated_at = v_now
    where id = v_primary_dest_station.id;

    v_updated_ids := array_append(v_updated_ids, v_session.id);

    -- Spawn sibling child sessions for destinations 2..N
    if v_dest_count > 1 then
      for v_slot_idx in 1..(v_dest_count - 1) loop
        v_elem := v_resolved_dests->v_slot_idx;
        v_dest_station_id := v_elem->>'stationId';
        v_dest_player_count := (v_elem->>'playerCount')::integer;

        select * into v_dest_station from public.stations where id = v_dest_station_id;
        select * into v_dest_setup from public.setup_types where id = v_dest_station.setup_type_id;

        v_child_id := 'ses_' || replace(gen_random_uuid()::text, '-', '');
        v_child_transfer_id := 'sxf_' || replace(gen_random_uuid()::text, '-', '');

        insert into public.sessions (
          id, station_id, setup_type_id, setup_title, platform, tier,
          player_count, initial_player_count, assigned_player_slots,
          mode, planned_duration_minutes, start_time, end_time, actual_start_time, current_end_time,
          is_paused, current_pause_start, total_pause_seconds, status,
          customer_name, customer_phone, booking_id, group_id, start_method,
          token_number, token_display, business_date,
          origin_session_id, parent_session_id, segment_start_time, segment_pause_seconds,
          created_at, updated_at
        ) values (
          v_child_id, v_dest_station.id, v_dest_setup.id, v_dest_setup.title, v_dest_setup.platform, v_dest_station.tier,
          v_dest_player_count, v_dest_player_count, v_elem->'slots',
          v_session.mode, v_session.planned_duration_minutes, v_session.start_time, v_session.end_time, v_session.actual_start_time, v_session.current_end_time,
          v_session.is_paused, v_session.current_pause_start, v_session.total_pause_seconds, v_session.status,
          v_session.customer_name, v_session.customer_phone, null, v_group_id, v_session.start_method,
          v_session.token_number, v_session.token_display, v_session.business_date,
          v_origin_id, v_session.id, v_now, 0,
          v_now, v_now
        );

        for v_ext in select * from public.session_extensions where session_id = v_session.id loop
          insert into public.session_extensions (id, session_id, added_minutes, created_at)
          values ('ext_' || replace(gen_random_uuid()::text, '-', ''), v_child_id, v_ext.added_minutes, v_ext.created_at);
        end loop;
        for v_pi in select * from public.session_pause_intervals where session_id = v_session.id loop
          insert into public.session_pause_intervals (id, session_id, paused_at, resumed_at, duration_seconds, created_at)
          values ('psi_' || replace(gen_random_uuid()::text, '-', ''), v_child_id, v_pi.paused_at, v_pi.resumed_at, v_pi.duration_seconds, v_pi.created_at);
        end loop;

        insert into public.session_transfers (
          id, session_id, source_session_id, target_session_id,
          from_station_id, from_station_name, to_station_id, to_station_name,
          transferred_player_count, transferred_player_slots, segment_elapsed_seconds,
          previous_version, new_version, actor_uid,
          reason, mark_source_out_of_service, transferred_at, created_at
        ) values (
          v_child_transfer_id, v_child_id, v_session.id, v_child_id,
          v_source_station.id, v_source_station.name, v_dest_station.id, v_dest_station.name,
          v_dest_player_count, v_elem->'slots', v_segment_elapsed_sec,
          v_session.version, 1, v_actor,
          v_reason, false, v_now, v_now
        );

        insert into public.session_pricing_segments (
          id, session_id, origin_session_id, station_id, station_name,
          setup_type_id, setup_title, player_count, player_slots,
          started_at, transfer_id, created_at
        ) values (
          'seg_' || replace(gen_random_uuid()::text, '-', ''),
          v_child_id, v_origin_id, v_dest_station.id, v_dest_station.name,
          v_dest_setup.id, v_dest_setup.title, v_dest_player_count, v_elem->'slots',
          v_now, v_child_transfer_id, v_now
        );

        update public.stations
        set status = 'active',
            updated_at = v_now
        where id = v_dest_station.id;

        v_created_ids := array_append(v_created_ids, v_child_id);
        v_transfer_ids := array_append(v_transfer_ids, v_child_transfer_id);
      end loop;
    end if;
  end if;

  -- Build authoritative JSON payload
  select coalesce(jsonb_agg(public.rd_session_json(uid)), '[]'::jsonb)
  into v_updated_json
  from unnest(v_updated_ids) as uid;

  select coalesce(jsonb_agg(public.rd_session_json(cid)), '[]'::jsonb)
  into v_created_json
  from unnest(v_created_ids) as cid;

  v_result := jsonb_build_object(
    'ok', true,
    'scenario', v_scenario,
    'session', public.rd_session_json(v_session.id),
    'updatedSessions', v_updated_json,
    'createdSessions', v_created_json,
    'transferIds', to_jsonb(v_transfer_ids)
  );

  perform public.rd_record_mutation_result(
    v_mutation_id,
    'SESSION',
    v_session.id,
    'transfer_session_group',
    v_payload,
    v_result,
    v_actor,
    p_client_timestamp
  );

  insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
  values (
    'evt_' || replace(gen_random_uuid()::text, '-', ''),
    v_mutation_id,
    'SESSION',
    v_session.id,
    'SESSION_TRANSFERRED',
    v_result,
    v_actor
  );

  return v_result;
end;
$function$;

-- Reassert strict execute privileges across updated RPCs
revoke all on function public.rd_apply_mutation_core(text, jsonb, text, timestamptz) from public, anon, authenticated;
grant execute on function public.rd_apply_mutation_core(text, jsonb, text, timestamptz) to service_role;

revoke all on function public.rd_start_booking_locked_window(jsonb, text, timestamptz) from public, anon, authenticated;
grant execute on function public.rd_start_booking_locked_window(jsonb, text, timestamptz) to service_role;

revoke all on function public.rd_reschedule_booking_group(jsonb, text, timestamptz) from public, anon, authenticated;
grant execute on function public.rd_reschedule_booking_group(jsonb, text, timestamptz) to service_role;

revoke all on function public.rd_cancel_booking_v2(jsonb, text, timestamptz) from public, anon, authenticated;
grant execute on function public.rd_cancel_booking_v2(jsonb, text, timestamptz) to service_role;

revoke all on function public.rd_change_session_player_count(jsonb, text, timestamptz) from public, anon, authenticated;
grant execute on function public.rd_change_session_player_count(jsonb, text, timestamptz) to service_role;

revoke all on function public.rd_transfer_session_group(jsonb, text, timestamptz) from public, anon, authenticated;
grant execute on function public.rd_transfer_session_group(jsonb, text, timestamptz) to service_role;

revoke all on function public.rd_edit_session_start_time(jsonb, text, timestamptz) from public, anon;
grant execute on function public.rd_edit_session_start_time(jsonb, text, timestamptz) to authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 7. Tighten Public Table RLS Policies Against Staff Direct-Query Bypass
-- ------------------------------------------------------------------------------

drop policy if exists rd_pos_firebase_staff_read on public.pos_bills;
create policy rd_pos_admin_only_read on public.pos_bills
  for select to authenticated
  using ((select public.is_rd_firebase_admin()) is true);

drop policy if exists rd_pos_firebase_staff_read on public.pos_bill_items;
create policy rd_pos_admin_only_read on public.pos_bill_items
  for select to authenticated
  using ((select public.is_rd_firebase_admin()) is true);

drop policy if exists pos_bill_food_items_staff_select on public.pos_bill_food_items;
create policy pos_bill_food_items_admin_select on public.pos_bill_food_items
  for select to authenticated
  using ((select public.is_rd_firebase_admin()) is true);

drop policy if exists rd_pos_firebase_staff_read on public.pos_bill_payments;
create policy rd_pos_admin_only_read on public.pos_bill_payments
  for select to authenticated
  using ((select public.is_rd_firebase_admin()) is true);

drop policy if exists rd_pos_firebase_staff_read on public.pos_bill_correction_audit;
create policy rd_pos_admin_only_read on public.pos_bill_correction_audit
  for select to authenticated
  using ((select public.is_rd_firebase_admin()) is true);

drop policy if exists rd_pos_firebase_staff_read on public.pos_bill_deletion_audit;
create policy rd_pos_admin_only_read on public.pos_bill_deletion_audit
  for select to authenticated
  using ((select public.is_rd_firebase_admin()) is true);

drop policy if exists rd_session_billing_staff_select on public.session_bills;
create policy rd_session_bills_admin_only_select on public.session_bills
  for select to authenticated
  using ((select public.is_rd_firebase_admin()) is true);

drop policy if exists rd_session_billing_staff_select on public.session_bill_items;
create policy rd_session_bill_items_admin_only_select on public.session_bill_items
  for select to authenticated
  using ((select public.is_rd_firebase_admin()) is true);

drop policy if exists rd_session_billing_staff_select on public.session_bill_print_jobs;
create policy rd_session_bill_print_jobs_admin_only_select on public.session_bill_print_jobs
  for select to authenticated
  using ((select public.is_rd_firebase_admin()) is true);

drop policy if exists rd_session_billing_staff_select on public.session_pending_food_bills;
create policy rd_session_pending_food_bills_admin_only_select on public.session_pending_food_bills
  for select to authenticated
  using ((select public.is_rd_firebase_admin()) is true);

drop policy if exists rd_session_deletion_audit_staff_read on public.session_deletion_audit;
create policy rd_session_deletion_audit_admin_only_read on public.session_deletion_audit
  for select to authenticated
  using ((select public.is_rd_firebase_admin()) is true);

drop policy if exists rd_firebase_staff_read_only on public.sessions;
create policy rd_sessions_active_staff_or_admin_read on public.sessions
  for select to authenticated
  using (
    (select public.is_rd_firebase_admin()) is true
    or ((select public.is_rd_firebase_staff()) is true and status in ('active', 'paused'))
  );

drop policy if exists rd_firebase_staff_read_only on public.bookings;
create policy rd_bookings_active_staff_or_admin_read on public.bookings
  for select to authenticated
  using (
    (select public.is_rd_firebase_admin()) is true
    or ((select public.is_rd_firebase_staff()) is true and status in ('SCHEDULED', 'READY', 'ACTIVE'))
  );

drop policy if exists rd_firebase_staff_read_only on public.session_extensions;
create policy rd_session_extensions_active_staff_or_admin_read on public.session_extensions
  for select to authenticated
  using (
    (select public.is_rd_firebase_admin()) is true
    or (
      (select public.is_rd_firebase_staff()) is true
      and exists (select 1 from public.sessions s where s.id = session_id and s.status in ('active', 'paused'))
    )
  );

drop policy if exists rd_firebase_staff_read_only on public.session_player_changes;
create policy rd_session_player_changes_active_staff_or_admin_read on public.session_player_changes
  for select to authenticated
  using (
    (select public.is_rd_firebase_admin()) is true
    or (
      (select public.is_rd_firebase_staff()) is true
      and exists (select 1 from public.sessions s where s.id = session_id and s.status in ('active', 'paused'))
    )
  );

drop policy if exists rd_firebase_staff_read_only on public.session_pause_intervals;
create policy rd_session_pause_intervals_active_staff_or_admin_read on public.session_pause_intervals
  for select to authenticated
  using (
    (select public.is_rd_firebase_admin()) is true
    or (
      (select public.is_rd_firebase_staff()) is true
      and exists (select 1 from public.sessions s where s.id = session_id and s.status in ('active', 'paused'))
    )
  );

drop policy if exists "Staff can read session transfers" on public.session_transfers;
create policy rd_session_transfers_active_staff_or_admin_read on public.session_transfers
  for select to authenticated
  using (
    (select public.is_rd_firebase_admin()) is true
    or (
      (select public.is_rd_firebase_staff()) is true
      and exists (select 1 from public.sessions s where s.id = session_id and s.status in ('active', 'paused'))
    )
  );

drop policy if exists rd_session_billing_staff_select on public.session_food_orders;
create policy rd_session_food_orders_active_staff_or_admin_read on public.session_food_orders
  for select to authenticated
  using (
    (select public.is_rd_firebase_admin()) is true
    or (
      (select public.is_rd_firebase_staff()) is true
      and exists (select 1 from public.sessions s where s.id = session_id and s.status in ('active', 'paused'))
    )
  );

drop policy if exists rd_session_billing_staff_select on public.session_food_order_events;
create policy rd_session_food_order_events_active_staff_or_admin_read on public.session_food_order_events
  for select to authenticated
  using (
    (select public.is_rd_firebase_admin()) is true
    or (
      (select public.is_rd_firebase_staff()) is true
      and exists (select 1 from public.sessions s where s.id = session_id and s.status in ('active', 'paused'))
    )
  );

drop policy if exists "Staff can read session pricing segments" on public.session_pricing_segments;
create policy rd_session_pricing_segments_active_staff_or_admin_read on public.session_pricing_segments
  for select to authenticated
  using (
    (select public.is_rd_firebase_admin()) is true
    or (
      (select public.is_rd_firebase_staff()) is true
      and exists (select 1 from public.sessions s where s.id = session_id and s.status in ('active', 'paused'))
    )
  );

drop policy if exists rd_session_billing_staff_select on public.session_billing_drafts;
create policy rd_session_billing_drafts_active_staff_or_admin_read on public.session_billing_drafts
  for select to authenticated
  using (
    (select public.is_rd_firebase_admin()) is true
    or (
      (select public.is_rd_firebase_staff()) is true
      and exists (select 1 from public.sessions s where s.id = session_id and s.status in ('active', 'paused'))
    )
  );

notify pgrst, 'reload schema';

commit;
