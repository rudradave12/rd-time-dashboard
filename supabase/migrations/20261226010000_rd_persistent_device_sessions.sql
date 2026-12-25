-- ==============================================================================
-- MIGRATION (PREPARED — NOT APPLIED TO PRODUCTION):
--   20261226010000_rd_persistent_device_sessions.sql
--
-- Purpose:
--   Add persistent, multi-instance-safe, single-active-device session tracking
--   inside the EXISTING `rd_internal` schema (no parallel `rd_private` schema).
--
-- Guarantees:
--   1. Exactly one active session row per verified Firebase UID (`primary key`).
--   2. Per-UID transaction advisory locks (`pg_advisory_xact_lock`) serialize
--      all concurrent first-claims, heartbeats, takeovers, and sign-outs across
--      multiple Node instances without zero-row `23505` insert races.
--   3. Durable takeover idempotency ledger (`rd_internal.staff_device_takeover_receipts`)
--      so delayed retries never double-bump `session_version`, reject mismatched
--      payload reuse (`23505`), and never clobber a newer device after multi-hop
--      takeovers.
--   4. Explicit session expiry (`expires_at`), supersession (`superseded_at`),
--      release (guarded by active allowlist membership), and append-only audit
--      log (`rd_internal.staff_device_session_audit`).
--   5. Forced RLS on all internal tables; revoked from public/anon/authenticated.
--   6. Strict fail-closed `rd_internal.current_device_session_version_valid()`
--      validator for custom-claim enforcement when `session_ver` minting is enabled.
-- ==============================================================================

begin;

create table if not exists rd_internal.staff_device_sessions (
  firebase_uid text primary key check (length(btrim(firebase_uid)) between 1 and 128),
  active_session_id text not null check (length(btrim(active_session_id)) between 16 and 128),
  device_id text not null check (length(btrim(device_id)) between 8 and 128),
  device_label text not null default 'Dashboard Device' check (length(device_label) <= 120),
  session_version bigint not null default 1 check (session_version >= 1),
  last_takeover_idempotency_key text,
  created_at timestamptz not null default pg_catalog.now(),
  last_active_at timestamptz not null default pg_catalog.now(),
  expires_at timestamptz not null default (pg_catalog.now() + interval '12 hours'),
  superseded_at timestamptz,
  superseded_by_session_id text
);

alter table rd_internal.staff_device_sessions enable row level security;
alter table rd_internal.staff_device_sessions force row level security;
revoke all on table rd_internal.staff_device_sessions from public, anon, authenticated;
grant select, insert, update, delete on table rd_internal.staff_device_sessions to service_role;

create table if not exists rd_internal.staff_device_takeover_receipts (
  firebase_uid text not null check (length(btrim(firebase_uid)) between 1 and 128),
  idempotency_key text not null check (length(btrim(idempotency_key)) between 1 and 160),
  request_fingerprint text not null,
  result jsonb not null,
  created_at timestamptz not null default pg_catalog.now(),
  primary key (firebase_uid, idempotency_key)
);

alter table rd_internal.staff_device_takeover_receipts enable row level security;
alter table rd_internal.staff_device_takeover_receipts force row level security;
revoke all on table rd_internal.staff_device_takeover_receipts from public, anon, authenticated;
grant select, insert on table rd_internal.staff_device_takeover_receipts to service_role;

create table if not exists rd_internal.staff_device_session_audit (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  firebase_uid text not null,
  event_type text not null check (event_type in ('CLAIM', 'TAKEOVER', 'EXPIRE_RECLAIM', 'SIGNOUT', 'SUPERSEDED_DENY')),
  previous_session_id text,
  new_session_id text,
  previous_version bigint,
  new_version bigint,
  device_id text,
  device_label text,
  idempotency_key text,
  created_at timestamptz not null default pg_catalog.now()
);

create index if not exists staff_device_session_audit_uid_idx
  on rd_internal.staff_device_session_audit (firebase_uid, created_at desc);

alter table rd_internal.staff_device_session_audit enable row level security;
alter table rd_internal.staff_device_session_audit force row level security;
revoke all on table rd_internal.staff_device_session_audit from public, anon, authenticated;
grant select, insert on table rd_internal.staff_device_session_audit to service_role;

-- 1. Check or claim session (NO silent takeover when another active unexpired session exists)
create or replace function public.rd_check_or_claim_staff_session(
  p_session_id text,
  p_device_id text,
  p_device_label text default 'Dashboard Device',
  p_ttl_hours integer default 12
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid text := rd_internal.current_verified_firebase_uid();
  v_sess text := btrim(coalesce(p_session_id, ''));
  v_device_id text := btrim(coalesce(p_device_id, ''));
  v_label text := left(coalesce(nullif(btrim(p_device_label), ''), 'Dashboard Device'), 120);
  v_ttl interval := make_interval(hours => greatest(1, least(coalesce(p_ttl_hours, 12), 168)));
  v_now timestamptz := pg_catalog.now();
  v_row rd_internal.staff_device_sessions;
  v_expired boolean;
  v_prev_sess text;
  v_prev_ver bigint;
begin
  if v_uid is null or not public.is_rd_firebase_staff() then
    raise exception 'Approved staff or admin account required.' using errcode = '42501';
  end if;
  if length(v_sess) < 16 or length(v_sess) > 128 then
    raise exception 'Invalid session identifier.' using errcode = '22023';
  end if;
  if length(v_device_id) < 8 or length(v_device_id) > 128 then
    raise exception 'Invalid device identifier.' using errcode = '22023';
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
      'deviceLabel', v_row.device_label,
      'lastActiveAtIso', v_row.last_active_at,
      'expiresAtIso', v_row.expires_at
    );
  end if;

  v_expired := v_row.expires_at <= v_now;

  if v_row.active_session_id = v_sess and not v_expired then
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
      'deviceLabel', v_row.device_label,
      'lastActiveAtIso', v_row.last_active_at,
      'expiresAtIso', v_row.expires_at
    );
  end if;

  if v_expired then
    v_prev_sess := v_row.active_session_id;
    v_prev_ver := v_row.session_version;

    update rd_internal.staff_device_sessions
    set active_session_id = v_sess,
        device_id = v_device_id,
        device_label = v_label,
        session_version = v_prev_ver + 1,
        last_active_at = v_now,
        expires_at = v_now + v_ttl,
        superseded_at = v_now,
        superseded_by_session_id = v_sess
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
      'deviceLabel', v_row.device_label,
      'lastActiveAtIso', v_row.last_active_at,
      'expiresAtIso', v_row.expires_at
    );
  end if;

  return jsonb_build_object(
    'status', 'CONFLICT',
    'activeDeviceLabel', v_row.device_label,
    'lastActiveAtIso', v_row.last_active_at,
    'sessionVersion', v_row.session_version
  );
end;
$$;

-- 2. Atomic, idempotent takeover RPC (called ONLY after explicit "Continue Here" confirmation)
create or replace function public.rd_takeover_staff_session(
  p_session_id text,
  p_device_id text,
  p_device_label text default 'Dashboard Device',
  p_idempotency_key text default null,
  p_ttl_hours integer default 12
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid text := rd_internal.current_verified_firebase_uid();
  v_sess text := btrim(coalesce(p_session_id, ''));
  v_device_id text := btrim(coalesce(p_device_id, ''));
  v_label text := left(coalesce(nullif(btrim(p_device_label), ''), 'Dashboard Device'), 120);
  v_idem text := nullif(left(btrim(coalesce(p_idempotency_key, '')), 160), '');
  v_ttl interval := make_interval(hours => greatest(1, least(coalesce(p_ttl_hours, 12), 168)));
  v_now timestamptz := pg_catalog.now();
  v_fingerprint text := v_sess || '|' || v_device_id;
  v_receipt rd_internal.staff_device_takeover_receipts;
  v_row rd_internal.staff_device_sessions;
  v_prev_sess text;
  v_prev_ver bigint;
  v_res jsonb;
begin
  if v_uid is null or not public.is_rd_firebase_staff() then
    raise exception 'Approved staff or admin account required.' using errcode = '42501';
  end if;
  if length(v_sess) < 16 or length(v_sess) > 128 then
    raise exception 'Invalid session identifier.' using errcode = '22023';
  end if;
  if length(v_device_id) < 8 or length(v_device_id) > 128 then
    raise exception 'Invalid device identifier.' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('rd_staff_device_session:' || v_uid));

  -- Durable idempotency receipt check prevents multi-hop overwrite or key reuse conflicts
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
        session_version = case when v_prev_sess <> v_sess then v_row.session_version + 1 else v_row.session_version end,
        last_takeover_idempotency_key = coalesce(v_idem, v_row.last_takeover_idempotency_key),
        last_active_at = v_now,
        expires_at = v_now + v_ttl,
        superseded_at = case when v_prev_sess <> v_sess then v_now else v_row.superseded_at end,
        superseded_by_session_id = case when v_prev_sess <> v_sess then v_sess else v_row.superseded_by_session_id end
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
    'expiresAtIso', v_row.expires_at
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

-- 3. Verify & heartbeat RPC
create or replace function public.rd_verify_staff_session(
  p_session_id text,
  p_session_version bigint default null,
  p_ttl_hours integer default 12
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid text := rd_internal.current_verified_firebase_uid();
  v_sess text := btrim(coalesce(p_session_id, ''));
  v_ttl interval := make_interval(hours => greatest(1, least(coalesce(p_ttl_hours, 12), 168)));
  v_now timestamptz := pg_catalog.now();
  v_row rd_internal.staff_device_sessions;
begin
  if v_uid is null or not public.is_rd_firebase_staff() then
    raise exception 'Approved staff or admin account required.' using errcode = '42501';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('rd_staff_device_session:' || v_uid));

  select * into v_row
  from rd_internal.staff_device_sessions
  where firebase_uid = v_uid
  for update;

  if not found or v_row.active_session_id <> v_sess
     or (p_session_version is not null and v_row.session_version <> p_session_version)
     or v_row.expires_at <= v_now then
    return jsonb_build_object(
      'status', 'REVOKED',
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
    'lastActiveAtIso', v_row.last_active_at,
    'expiresAtIso', v_row.expires_at
  );
end;
$$;

-- 4. Release active session on explicit sign-out (only if caller owns active session)
create or replace function public.rd_release_staff_session(
  p_session_id text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid text := rd_internal.current_verified_firebase_uid();
  v_sess text := btrim(coalesce(p_session_id, ''));
  v_deleted integer := 0;
begin
  if v_uid is null or not public.is_rd_firebase_staff() then
    raise exception 'Approved staff or admin account required.' using errcode = '42501';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('rd_staff_device_session:' || v_uid));

  if length(v_sess) < 16 or length(v_sess) > 128 then
    return jsonb_build_object('released', false);
  end if;

  delete from rd_internal.staff_device_sessions
  where firebase_uid = v_uid
    and active_session_id = v_sess;
  get diagnostics v_deleted = row_count;

  if v_deleted > 0 then
    insert into rd_internal.staff_device_session_audit (
      firebase_uid, event_type, previous_session_id
    )
    values (v_uid, 'SIGNOUT', v_sess);
  end if;

  return jsonb_build_object('released', v_deleted > 0);
end;
$$;

revoke all on function public.rd_check_or_claim_staff_session(text, text, text, integer) from public, anon;
grant execute on function public.rd_check_or_claim_staff_session(text, text, text, integer) to authenticated, service_role;
revoke all on function public.rd_takeover_staff_session(text, text, text, text, integer) from public, anon;
grant execute on function public.rd_takeover_staff_session(text, text, text, text, integer) to authenticated, service_role;
revoke all on function public.rd_verify_staff_session(text, bigint, integer) from public, anon;
grant execute on function public.rd_verify_staff_session(text, bigint, integer) to authenticated, service_role;
revoke all on function public.rd_release_staff_session(text) from public, anon;
grant execute on function public.rd_release_staff_session(text) to authenticated, service_role;

-- 5. Strict fail-closed JWT session_ver claim validator for custom-claim enforcement.
--    Returns TRUE ONLY when `session_ver` custom claim matches the active,
--    unexpired `staff_device_sessions.session_version` row. NOT wired into
--    `current_verified_firebase_uid()` unless/until Firebase Admin SDK `session_ver`
--    custom-claim minting is deployed in production.
create or replace function rd_internal.current_device_session_version_valid()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  with ctx as (
    select
      rd_internal.current_verified_firebase_uid() as uid,
      nullif(btrim(coalesce(auth.jwt() ->> 'session_ver', '')), '') as claim_ver
  )
  select case
    when ctx.uid is null then false
    when ctx.claim_ver is null then false
    when ctx.claim_ver !~ '^[0-9]+$' then false
    else exists (
      select 1
      from rd_internal.staff_device_sessions s
      where s.firebase_uid = ctx.uid
        and s.session_version = ctx.claim_ver::bigint
        and s.expires_at > pg_catalog.now()
    )
  end
  from ctx;
$$;

revoke all on function rd_internal.current_device_session_version_valid() from public, anon, authenticated;
grant execute on function rd_internal.current_device_session_version_valid() to service_role;

-- 6. Backend service_role-only RPCs for Express Node runtime using SUPABASE_SECRET_KEY.
--    Strictly revoked from public/anon/authenticated and verify caller is service_role
--    plus active UID membership inside rd_internal.firebase_staff_allowlist.
create or replace function public.rd_backend_check_or_claim_staff_session(
  p_firebase_uid text,
  p_session_id text,
  p_device_id text,
  p_device_label text default 'Dashboard Device',
  p_ttl_hours integer default 12
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid text := nullif(btrim(coalesce(p_firebase_uid, '')), '');
  v_sess text := btrim(coalesce(p_session_id, ''));
  v_device_id text := btrim(coalesce(p_device_id, ''));
  v_label text := left(coalesce(nullif(btrim(p_device_label), ''), 'Dashboard Device'), 120);
  v_ttl interval := make_interval(hours => greatest(1, least(coalesce(p_ttl_hours, 12), 168)));
  v_now timestamptz := pg_catalog.now();
  v_row rd_internal.staff_device_sessions;
  v_prev_sess text;
  v_prev_ver bigint;
begin
  if coalesce(nullif(auth.jwt() ->> 'role', ''), nullif(current_setting('request.jwt.claim.role', true), ''), '') is distinct from 'service_role' then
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
      'expiresAtIso', v_row.expires_at
    );
  end if;

  if v_row.active_session_id = v_sess and v_row.expires_at > v_now then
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
      'expiresAtIso', v_row.expires_at
    );
  end if;

  if v_row.expires_at <= v_now then
    v_prev_sess := v_row.active_session_id;
    v_prev_ver := v_row.session_version;

    update rd_internal.staff_device_sessions
    set active_session_id = v_sess,
        device_id = v_device_id,
        device_label = v_label,
        session_version = v_prev_ver + 1,
        last_active_at = v_now,
        expires_at = v_now + v_ttl,
        superseded_at = v_now,
        superseded_by_session_id = v_sess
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
      'expiresAtIso', v_row.expires_at
    );
  end if;

  return jsonb_build_object(
    'status', 'CONFLICT',
    'activeDeviceLabel', v_row.device_label,
    'lastActiveAtIso', v_row.last_active_at,
    'sessionVersion', v_row.session_version
  );
end;
$$;

create or replace function public.rd_backend_takeover_staff_session(
  p_firebase_uid text,
  p_session_id text,
  p_device_id text,
  p_device_label text default 'Dashboard Device',
  p_idempotency_key text default null,
  p_ttl_hours integer default 12
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid text := nullif(btrim(coalesce(p_firebase_uid, '')), '');
  v_sess text := btrim(coalesce(p_session_id, ''));
  v_device_id text := btrim(coalesce(p_device_id, ''));
  v_label text := left(coalesce(nullif(btrim(p_device_label), ''), 'Dashboard Device'), 120);
  v_idem text := nullif(left(btrim(coalesce(p_idempotency_key, '')), 160), '');
  v_ttl interval := make_interval(hours => greatest(1, least(coalesce(p_ttl_hours, 12), 168)));
  v_now timestamptz := pg_catalog.now();
  v_fingerprint text := v_sess || '|' || v_device_id;
  v_receipt rd_internal.staff_device_takeover_receipts;
  v_row rd_internal.staff_device_sessions;
  v_prev_sess text;
  v_prev_ver bigint;
  v_res jsonb;
begin
  if coalesce(nullif(auth.jwt() ->> 'role', ''), nullif(current_setting('request.jwt.claim.role', true), ''), '') is distinct from 'service_role' then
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
        superseded_at = case when v_prev_sess <> v_sess then v_now else v_row.superseded_at end,
        superseded_by_session_id = case when v_prev_sess <> v_sess then v_sess else v_row.superseded_by_session_id end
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
    'expiresAtIso', v_row.expires_at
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

create or replace function public.rd_backend_verify_staff_session(
  p_firebase_uid text,
  p_session_id text,
  p_session_version bigint default null,
  p_ttl_hours integer default 12
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid text := nullif(btrim(coalesce(p_firebase_uid, '')), '');
  v_sess text := btrim(coalesce(p_session_id, ''));
  v_ttl interval := make_interval(hours => greatest(1, least(coalesce(p_ttl_hours, 12), 168)));
  v_now timestamptz := pg_catalog.now();
  v_row rd_internal.staff_device_sessions;
begin
  if coalesce(nullif(auth.jwt() ->> 'role', ''), nullif(current_setting('request.jwt.claim.role', true), ''), '') is distinct from 'service_role' then
    raise exception 'Backend service_role required.' using errcode = '42501';
  end if;
  if v_uid is null or not exists (
    select 1 from rd_internal.firebase_staff_allowlist a
    where a.firebase_uid = v_uid and a.active is true
  ) then
    raise exception 'Approved staff or admin account required.' using errcode = '42501';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('rd_staff_device_session:' || v_uid));

  select * into v_row
  from rd_internal.staff_device_sessions
  where firebase_uid = v_uid
  for update;

  if not found or v_row.active_session_id <> v_sess
     or (p_session_version is not null and v_row.session_version <> p_session_version)
     or v_row.expires_at <= v_now then
    return jsonb_build_object(
      'status', 'REVOKED',
      'activeDeviceLabel', v_row.device_label,
      'lastActiveAtIso', v_row.last_active_at,
      'sessionVersion', v_row.session_version,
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
    'expiresAtIso', v_row.expires_at
  );
end;
$$;

create or replace function public.rd_backend_release_staff_session(
  p_firebase_uid text,
  p_session_id text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid text := nullif(btrim(coalesce(p_firebase_uid, '')), '');
  v_sess text := btrim(coalesce(p_session_id, ''));
  v_deleted integer := 0;
begin
  if coalesce(nullif(auth.jwt() ->> 'role', ''), nullif(current_setting('request.jwt.claim.role', true), ''), '') is distinct from 'service_role' then
    raise exception 'Backend service_role required.' using errcode = '42501';
  end if;
  if v_uid is null or not exists (
    select 1 from rd_internal.firebase_staff_allowlist a
    where a.firebase_uid = v_uid and a.active is true
  ) then
    raise exception 'Approved staff or admin account required.' using errcode = '42501';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('rd_staff_device_session:' || v_uid));

  if length(v_sess) < 16 or length(v_sess) > 128 then
    return jsonb_build_object('released', false);
  end if;

  delete from rd_internal.staff_device_sessions
  where firebase_uid = v_uid
    and active_session_id = v_sess;
  get diagnostics v_deleted = row_count;

  if v_deleted > 0 then
    insert into rd_internal.staff_device_session_audit (
      firebase_uid, event_type, previous_session_id
    )
    values (v_uid, 'SIGNOUT', v_sess);
  end if;

  return jsonb_build_object('released', v_deleted > 0);
end;
$$;

revoke all on function public.rd_backend_check_or_claim_staff_session(text, text, text, text, integer) from public, anon, authenticated;
grant execute on function public.rd_backend_check_or_claim_staff_session(text, text, text, text, integer) to service_role;
revoke all on function public.rd_backend_takeover_staff_session(text, text, text, text, text, integer) from public, anon, authenticated;
grant execute on function public.rd_backend_takeover_staff_session(text, text, text, text, text, integer) to service_role;
revoke all on function public.rd_backend_verify_staff_session(text, text, bigint, integer) from public, anon, authenticated;
grant execute on function public.rd_backend_verify_staff_session(text, text, bigint, integer) to service_role;
revoke all on function public.rd_backend_release_staff_session(text, text) from public, anon, authenticated;
grant execute on function public.rd_backend_release_staff_session(text, text) to service_role;

commit;
