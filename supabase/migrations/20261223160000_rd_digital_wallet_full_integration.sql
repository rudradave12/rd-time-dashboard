-- ==============================================================================
-- Migration: 20261223160000_rd_digital_wallet_full_integration.sql
-- RD TIME DASHBOARD — DIGITAL WALLET FULL INTEGRATION & APP ASSOCIATION
--
-- Forward-only, idempotent additive migration preserving 20261223100000,
-- 20261223120000, and 20261223140000 without modifying prior files.
--
-- Adds & Hardens:
--   1. Private Supabase Storage bucket `wallet-member-avatars` (5 MB limit,
--      JPEG/PNG/WebP only) with non-anonymous Firebase staff RLS + path-traversal
--      validation (`members/<id>/...` or `drafts/<uid>/...`).
--   2. Safe avatar URL validation supporting `/...`, `https?://...`, and
--      canonical `storage:wallet-member-avatars/...` references (rejecting raw
--      base64 `data:` and `javascript:` URIs).
--   3. Enhanced `rd_register_wallet_member(jsonb)` with optional atomic opening
--      wallet top-up (`openingBalanceInr` + `openingPaymentMethod` in `CASH`/`UPI`)
--      writing `member_wallets.balance_inr` + `wallet_transactions` in one TX.
--   4. Staff-gated `rd_get_wallet_member_profile(text)` and
--      `rd_update_wallet_member_avatar(text, text)` RPCs.
--   5. Enhanced `rd_get_wallet_expiry_queue(integer, integer)` returning IST
--      today / next-7d / expired / blocked / renewed counts and items.
--   6. Minimal nullable `member_id` (FK -> `wallet_members(id)` ON DELETE SET NULL)
--      and `member_code` snapshot columns on `pos_bills`, `sessions`, and
--      `bookings` for future associated records only (never historical backfill,
--      zero changes to pricing math or public `/display` `get_public_display`).
-- ==============================================================================

begin;

-- ==============================================================================
-- 1. Avatar Storage Bucket & Staff-Only RLS
-- ==============================================================================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'wallet-member-avatars',
  'wallet-member-avatars',
  false,
  5242880,
  array['image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do update
set public = false,
    file_size_limit = 5242880,
    allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp'];

drop policy if exists wallet_member_avatars_staff_select on storage.objects;
create policy wallet_member_avatars_staff_select
  on storage.objects
  for select
  to authenticated
  using (
    bucket_id = 'wallet-member-avatars'
    and public.is_rd_firebase_staff()
    and coalesce(auth.jwt()->'firebase'->>'sign_in_provider', '') <> 'anonymous'
    and nullif(btrim(coalesce(auth.jwt()->>'sub', '')), '') is not null
    and name !~ '\.\.'
    and name ~ '^(members|drafts)/[A-Za-z0-9_-]+/[A-Za-z0-9._-]+\.(jpg|jpeg|png|webp)$'
  );

drop policy if exists wallet_member_avatars_staff_insert on storage.objects;
create policy wallet_member_avatars_staff_insert
  on storage.objects
  for insert
  to authenticated
  with check (
    bucket_id = 'wallet-member-avatars'
    and public.is_rd_firebase_staff()
    and coalesce(auth.jwt()->'firebase'->>'sign_in_provider', '') <> 'anonymous'
    and nullif(btrim(coalesce(auth.jwt()->>'sub', '')), '') is not null
    and name !~ '\.\.'
    and name ~ '^(members|drafts)/[A-Za-z0-9_-]+/[A-Za-z0-9._-]+\.(jpg|jpeg|png|webp)$'
  );

drop policy if exists wallet_member_avatars_staff_update on storage.objects;
create policy wallet_member_avatars_staff_update
  on storage.objects
  for update
  to authenticated
  using (
    bucket_id = 'wallet-member-avatars'
    and public.is_rd_firebase_staff()
    and coalesce(auth.jwt()->'firebase'->>'sign_in_provider', '') <> 'anonymous'
    and nullif(btrim(coalesce(auth.jwt()->>'sub', '')), '') is not null
    and name !~ '\.\.'
    and name ~ '^(members|drafts)/[A-Za-z0-9_-]+/[A-Za-z0-9._-]+\.(jpg|jpeg|png|webp)$'
  )
  with check (
    bucket_id = 'wallet-member-avatars'
    and public.is_rd_firebase_staff()
    and coalesce(auth.jwt()->'firebase'->>'sign_in_provider', '') <> 'anonymous'
    and nullif(btrim(coalesce(auth.jwt()->>'sub', '')), '') is not null
    and name !~ '\.\.'
    and name ~ '^(members|drafts)/[A-Za-z0-9_-]+/[A-Za-z0-9._-]+\.(jpg|jpeg|png|webp)$'
  );

drop policy if exists wallet_member_avatars_staff_delete on storage.objects;
create policy wallet_member_avatars_staff_delete
  on storage.objects
  for delete
  to authenticated
  using (
    bucket_id = 'wallet-member-avatars'
    and public.is_rd_firebase_staff()
    and coalesce(auth.jwt()->'firebase'->>'sign_in_provider', '') <> 'anonymous'
    and nullif(btrim(coalesce(auth.jwt()->>'sub', '')), '') is not null
    and name !~ '\.\.'
    and name ~ '^(members|drafts)/[A-Za-z0-9_-]+/[A-Za-z0-9._-]+\.(jpg|jpeg|png|webp)$'
  );

-- ==============================================================================
-- 2. Avatar & Audit Constraint Refinement
-- ==============================================================================

create or replace function public.rd_wallet_is_valid_avatar_ref(p_value text)
returns boolean
language sql
immutable
set search_path = public
as $$
  select case
    when p_value is null or btrim(p_value) = '' then true
    when length(btrim(p_value)) > 1024 then false
    when btrim(p_value) ~* '^(data:|javascript:|vbscript:)' then false
    when btrim(p_value) ~ '\.\.' then false
    when btrim(p_value) like '/%' and btrim(p_value) not like '//%' then true
    when btrim(p_value) ~* '^https?://' then true
    when btrim(p_value) ~ '^storage:wallet-member-avatars/(members|drafts)/[A-Za-z0-9_-]+/[A-Za-z0-9._-]+\.(jpg|jpeg|png|webp)$' then true
    else false
  end;
$$;

revoke all on function public.rd_wallet_is_valid_avatar_ref(text) from public, anon, authenticated;
grant execute on function public.rd_wallet_is_valid_avatar_ref(text) to service_role;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.wallet_members'::regclass
      and conname = 'wallet_members_avatar_url_safe_check'
  ) then
    alter table public.wallet_members
      add constraint wallet_members_avatar_url_safe_check
      check (public.rd_wallet_is_valid_avatar_ref(avatar_url));
  end if;
end $$;

do $$
declare
  v_con record;
begin
  for v_con in
    select c.conname
    from pg_constraint c
    join pg_class t on t.oid = c.conrelid
    join pg_namespace n on n.oid = t.relnamespace
    join pg_attribute a on a.attrelid = t.oid and a.attnum = any(c.conkey)
    where n.nspname = 'public'
      and t.relname = 'wallet_member_audit'
      and c.contype = 'c'
      and a.attname = 'action_type'
  loop
    execute format('alter table public.wallet_member_audit drop constraint if exists %I', v_con.conname);
  end loop;
end $$;

alter table public.wallet_member_audit
  add constraint wallet_member_audit_action_type_check
  check (
    action_type in (
      'MEMBER_CREATED',
      'MEMBER_REACTIVATED',
      'MEMBER_STATUS_CHANGED',
      'MEMBER_AVATAR_UPDATED',
      'IDEMPOTENT_REPLAY'
    )
  );

-- ==============================================================================
-- 3. Registration RPC (with Atomic Opening Balance + Storage Avatar Ref)
-- ==============================================================================

create or replace function public.rd_register_wallet_member(p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor_uid text;
  v_full_name text;
  v_phone text;
  v_phone_digits text;
  v_email text;
  v_gamer_username text;
  v_avatar_url text;
  v_validity_months integer;
  v_opening_balance_inr integer := 0;
  v_opening_method text := 'CASH';
  v_opening_tx_type text;
  v_idempotency_key text;
  v_reminder_days integer := 7;
  v_existing_member public.wallet_members%rowtype;
  v_existing_wallet public.member_wallets%rowtype;
  v_member_code text;
  v_card_last4 text;
  v_card_theme text;
  v_activated_at timestamptz;
  v_expires_at timestamptz;
  v_inserted_member public.wallet_members%rowtype;
  v_inserted_wallet public.member_wallets%rowtype;
begin
  v_actor_uid := public.rd_wallet_require_staff();

  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Registration payload object is required.' using errcode = '22023';
  end if;

  v_idempotency_key := nullif(btrim(coalesce(p_payload->>'idempotencyKey', '')), '');
  if v_idempotency_key is not null and length(v_idempotency_key) > 128 then
    raise exception 'Invalid idempotencyKey length.' using errcode = '22023';
  end if;

  select greatest(1, least(coalesce(ws.expiry_reminder_days, 7), 60))
  into v_reminder_days
  from public.wallet_settings ws
  where ws.id = 'default'
  limit 1;
  v_reminder_days := coalesce(v_reminder_days, 7);

  if v_idempotency_key is not null then
    select *
    into v_existing_member
    from public.wallet_members wm
    where wm.idempotency_key = v_idempotency_key
    limit 1;

    if found then
      select *
      into v_existing_wallet
      from public.member_wallets mw
      where mw.member_id = v_existing_member.id
      limit 1;

      insert into public.wallet_member_audit (
        member_id,
        action_type,
        actor_uid,
        idempotency_key,
        metadata
      )
      values (
        v_existing_member.id,
        'IDEMPOTENT_REPLAY',
        v_actor_uid,
        v_idempotency_key,
        jsonb_build_object('operation', 'REGISTER')
      );

      return jsonb_build_object(
        'member', public.rd_wallet_member_row_to_json(v_existing_member, v_existing_wallet, v_reminder_days),
        'idempotentReplay', true
      );
    end if;
  end if;

  v_full_name := btrim(coalesce(p_payload->>'fullName', ''));
  if length(v_full_name) < 2 or length(v_full_name) > 120 then
    raise exception 'Full name must be between 2 and 120 characters.' using errcode = '22023';
  end if;

  v_phone := btrim(coalesce(p_payload->>'phone', ''));
  v_phone_digits := regexp_replace(v_phone, '[^0-9]', '', 'g');
  if length(v_phone_digits) < 6 or length(v_phone_digits) > 15 then
    raise exception 'A valid mobile number (6 to 15 digits) is required.' using errcode = '22023';
  end if;

  v_email := nullif(btrim(coalesce(p_payload->>'email', '')), '');
  if v_email is not null and (length(v_email) > 160 or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$') then
    raise exception 'Please enter a valid email address or leave it blank.' using errcode = '22023';
  end if;

  v_gamer_username := nullif(btrim(coalesce(p_payload->>'gamerUsername', '')), '');
  if v_gamer_username is not null and (length(v_gamer_username) < 2 or length(v_gamer_username) > 64) then
    raise exception 'Gamer username must be between 2 and 64 characters.' using errcode = '22023';
  end if;

  v_avatar_url := nullif(btrim(coalesce(p_payload->>'avatarUrl', '')), '');
  if v_avatar_url is not null and not public.rd_wallet_is_valid_avatar_ref(v_avatar_url) then
    raise exception 'Invalid avatar image reference.' using errcode = '22023';
  end if;

  v_validity_months := coalesce((p_payload->>'validityMonths')::integer, 12);
  if v_validity_months not in (1, 3, 6, 12) then
    raise exception 'Membership duration must be 1, 3, 6, or 12 months.' using errcode = '22023';
  end if;

  if p_payload ? 'openingBalanceInr' and nullif(btrim(coalesce(p_payload->>'openingBalanceInr', '')), '') is not null then
    if btrim(p_payload->>'openingBalanceInr') !~ '^[0-9]+$' then
      raise exception 'Opening wallet top-up must be a whole INR amount.' using errcode = '22023';
    end if;
    v_opening_balance_inr := (p_payload->>'openingBalanceInr')::integer;
    if v_opening_balance_inr < 0 or v_opening_balance_inr > 50000 then
      raise exception 'Opening wallet top-up must be between ₹0 and ₹50,000.' using errcode = '22023';
    end if;
  end if;

  if v_opening_balance_inr > 0 then
    v_opening_method := upper(btrim(coalesce(nullif(p_payload->>'openingPaymentMethod', ''), 'CASH')));
    if v_opening_method not in ('CASH', 'UPI') then
      raise exception 'Opening wallet payment method must be CASH or UPI.' using errcode = '22023';
    end if;
    v_opening_tx_type := case v_opening_method when 'UPI' then 'TOPUP_UPI' else 'TOPUP_CASH' end;
  end if;

  -- Authoritative server-generated Member ID (never uses client input)
  v_member_code := public.rd_wallet_allocate_member_code();
  v_card_last4 := lpad(right(regexp_replace(v_member_code, '[^0-9]', '', 'g'), 4), 4, '0');
  v_card_theme := public.rd_wallet_pick_next_card_theme();
  v_activated_at := now();
  v_expires_at := public.rd_wallet_add_calendar_months_ist(v_activated_at, v_validity_months);

  insert into public.wallet_members (
    member_code,
    card_last4,
    full_name,
    phone,
    email,
    gamer_username,
    avatar_url,
    card_theme,
    status,
    activated_at,
    expires_at,
    idempotency_key,
    created_by,
    updated_by
  )
  values (
    v_member_code,
    v_card_last4,
    v_full_name,
    v_phone_digits,
    v_email,
    v_gamer_username,
    v_avatar_url,
    v_card_theme,
    'ACTIVE',
    v_activated_at,
    v_expires_at,
    v_idempotency_key,
    v_actor_uid,
    v_actor_uid
  )
  returning * into v_inserted_member;

  insert into public.member_wallets (
    member_id,
    balance_inr,
    currency,
    is_active
  )
  values (
    v_inserted_member.id,
    v_opening_balance_inr,
    'INR',
    true
  )
  returning * into v_inserted_wallet;

  if v_opening_balance_inr > 0 then
    insert into public.wallet_transactions (
      member_id,
      wallet_id,
      direction,
      tx_type,
      status,
      amount_inr,
      previous_balance_inr,
      balance_after_inr,
      payment_method,
      reference_type,
      reference_id,
      reference_label,
      staff_actor_uid,
      notes,
      idempotency_key,
      occurred_at
    )
    values (
      v_inserted_member.id,
      v_inserted_wallet.id,
      'CREDIT',
      v_opening_tx_type,
      'COMPLETED',
      v_opening_balance_inr,
      0,
      v_opening_balance_inr,
      v_opening_method,
      'MEMBER_REGISTRATION',
      v_inserted_member.id,
      'Opening Wallet Top-Up',
      v_actor_uid,
      'Initial top-up at member registration',
      case when v_idempotency_key is not null then v_idempotency_key || ':opening' else null end,
      v_activated_at
    );
  end if;

  insert into public.wallet_member_audit (
    member_id,
    action_type,
    actor_uid,
    idempotency_key,
    validity_months,
    previous_status,
    new_status,
    previous_expires_at,
    new_expires_at,
    metadata
  )
  values (
    v_inserted_member.id,
    'MEMBER_CREATED',
    v_actor_uid,
    v_idempotency_key,
    v_validity_months,
    null,
    'ACTIVE',
    null,
    v_expires_at,
    jsonb_build_object(
      'memberCode', v_member_code,
      'cardTheme', v_card_theme,
      'openingBalanceInr', v_opening_balance_inr,
      'timezone', 'Asia/Kolkata'
    )
  );

  return jsonb_build_object(
    'member', public.rd_wallet_member_row_to_json(v_inserted_member, v_inserted_wallet, v_reminder_days),
    'idempotentReplay', false
  );
end;
$$;

revoke all on function public.rd_register_wallet_member(jsonb) from public, anon;
grant execute on function public.rd_register_wallet_member(jsonb) to authenticated, service_role;

-- ==============================================================================
-- 4. Update Avatar RPC & Member Profile RPC
-- ==============================================================================

create or replace function public.rd_update_wallet_member_avatar(
  p_member_id text,
  p_avatar_url text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor_uid text;
  v_member_id text := nullif(btrim(coalesce(p_member_id, '')), '');
  v_avatar_url text := nullif(btrim(coalesce(p_avatar_url, '')), '');
  v_reminder_days integer := 7;
  v_member public.wallet_members%rowtype;
  v_wallet public.member_wallets%rowtype;
  v_updated public.wallet_members%rowtype;
begin
  v_actor_uid := public.rd_wallet_require_staff();

  if v_member_id is null then
    raise exception 'Member ID is required.' using errcode = '22023';
  end if;

  if v_avatar_url is not null and not public.rd_wallet_is_valid_avatar_ref(v_avatar_url) then
    raise exception 'Invalid avatar image reference.' using errcode = '22023';
  end if;

  select * into v_member
  from public.wallet_members
  where id = v_member_id
  for update;

  if not found then
    raise exception 'Digital Wallet member not found.' using errcode = 'P0002';
  end if;

  select * into v_wallet
  from public.member_wallets
  where member_id = v_member.id
  limit 1;

  select greatest(1, least(coalesce(ws.expiry_reminder_days, 7), 60))
  into v_reminder_days
  from public.wallet_settings ws
  where ws.id = 'default'
  limit 1;
  v_reminder_days := coalesce(v_reminder_days, 7);

  update public.wallet_members
  set avatar_url = v_avatar_url,
      updated_by = v_actor_uid,
      updated_at = now()
  where id = v_member.id
  returning * into v_updated;

  insert into public.wallet_member_audit (
    member_id,
    action_type,
    actor_uid,
    previous_status,
    new_status,
    metadata
  )
  values (
    v_updated.id,
    'MEMBER_AVATAR_UPDATED',
    v_actor_uid,
    v_member.status,
    v_updated.status,
    jsonb_build_object('hasAvatar', v_avatar_url is not null)
  );

  return jsonb_build_object(
    'member', public.rd_wallet_member_row_to_json(v_updated, v_wallet, v_reminder_days),
    'idempotentReplay', false
  );
end;
$$;

revoke all on function public.rd_update_wallet_member_avatar(text, text) from public, anon;
grant execute on function public.rd_update_wallet_member_avatar(text, text) to authenticated, service_role;

-- ==============================================================================
-- 5. Nullable App-Wide Member Foreign Keys on Sessions, Bookings & POS Bills
-- ==============================================================================

alter table public.pos_bills
  add column if not exists member_id text references public.wallet_members(id) on delete set null,
  add column if not exists member_code text;

alter table public.sessions
  add column if not exists member_id text references public.wallet_members(id) on delete set null,
  add column if not exists member_code text;

alter table public.bookings
  add column if not exists member_id text references public.wallet_members(id) on delete set null,
  add column if not exists member_code text;

create index if not exists idx_pos_bills_member_id
  on public.pos_bills (member_id)
  where member_id is not null;

create index if not exists idx_sessions_member_id
  on public.sessions (member_id)
  where member_id is not null;

create index if not exists idx_bookings_member_id
  on public.bookings (member_id)
  where member_id is not null;

-- ==============================================================================
-- 6. Member Profile & Enhanced Expiry Queue RPCs
-- ==============================================================================

create or replace function public.rd_get_wallet_member_profile(p_member_id text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_lookup text := nullif(btrim(coalesce(p_member_id, '')), '');
  v_reminder_days integer := 7;
  v_member public.wallet_members%rowtype;
  v_wallet public.member_wallets%rowtype;
  v_transactions jsonb := '[]'::jsonb;
  v_audits jsonb := '[]'::jsonb;
  v_pos_bills_count integer := 0;
  v_sessions_count integer := 0;
  v_bookings_count integer := 0;
begin
  perform public.rd_wallet_require_staff();

  if v_lookup is null then
    raise exception 'Member ID is required.' using errcode = '22023';
  end if;

  select *
  into v_member
  from public.wallet_members wm
  where wm.id = v_lookup
     or upper(wm.member_code) = upper(v_lookup)
  limit 1;

  if not found then
    raise exception 'Digital Wallet member not found.' using errcode = 'P0002';
  end if;

  select *
  into v_wallet
  from public.member_wallets mw
  where mw.member_id = v_member.id
  limit 1;

  select greatest(1, least(coalesce(ws.expiry_reminder_days, 7), 60))
  into v_reminder_days
  from public.wallet_settings ws
  where ws.id = 'default'
  limit 1;
  v_reminder_days := coalesce(v_reminder_days, 7);

  select coalesce(jsonb_agg(tx_json order by occurred_at desc, created_at desc), '[]'::jsonb)
  into v_transactions
  from (
    select
      wt.occurred_at,
      wt.created_at,
      jsonb_build_object(
        'id', wt.id,
        'memberId', v_member.id,
        'memberName', v_member.full_name,
        'memberCode', v_member.member_code,
        'memberAvatarUrl', v_member.avatar_url,
        'direction', wt.direction,
        'txType', wt.tx_type,
        'txLabel', coalesce(nullif(btrim(wt.reference_label), ''), public.rd_wallet_tx_default_label(wt.tx_type)),
        'status', wt.status,
        'amountInr', wt.amount_inr,
        'previousBalanceInr', wt.previous_balance_inr,
        'balanceAfterInr', wt.balance_after_inr,
        'paymentMethod', wt.payment_method,
        'referenceType', wt.reference_type,
        'referenceId', wt.reference_id,
        'referenceLabel', wt.reference_label,
        'occurredAtIso', wt.occurred_at
      ) as tx_json
    from public.wallet_transactions wt
    where wt.member_id = v_member.id
    order by wt.occurred_at desc, wt.created_at desc
    limit 50
  ) member_tx;

  select coalesce(jsonb_agg(audit_json order by created_at desc), '[]'::jsonb)
  into v_audits
  from (
    select
      wma.created_at,
      jsonb_build_object(
        'id', wma.id::text,
        'actionType', wma.action_type,
        'validityMonths', wma.validity_months,
        'previousStatus', wma.previous_status,
        'newStatus', wma.new_status,
        'previousExpiresAtIso', wma.previous_expires_at,
        'newExpiresAtIso', wma.new_expires_at,
        'reason', nullif(btrim(coalesce(wma.metadata->>'reason', '')), ''),
        'createdAtIso', wma.created_at
      ) as audit_json
    from public.wallet_member_audit wma
    where wma.member_id = v_member.id
    order by wma.created_at desc
    limit 25
  ) member_audits;

  select count(*)::integer into v_pos_bills_count
  from public.pos_bills b
  where b.member_id = v_member.id;

  select count(*)::integer into v_sessions_count
  from public.sessions s
  where s.member_id = v_member.id;

  select count(*)::integer into v_bookings_count
  from public.bookings bk
  where bk.member_id = v_member.id;

  return jsonb_build_object(
    'member', public.rd_wallet_member_row_to_json(v_member, v_wallet, v_reminder_days),
    'transactions', v_transactions,
    'audits', v_audits,
    'linkedActivity', jsonb_build_object(
      'posBillsCount', v_pos_bills_count,
      'sessionsCount', v_sessions_count,
      'bookingsCount', v_bookings_count
    )
  );
end;
$$;

revoke all on function public.rd_get_wallet_member_profile(text) from public, anon;
grant execute on function public.rd_get_wallet_member_profile(text) to authenticated, service_role;

create or replace function public.rd_get_wallet_expiry_queue(
  p_limit integer default 50,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_limit integer := greatest(1, least(coalesce(p_limit, 50), 200));
  v_offset integer := greatest(0, coalesce(p_offset, 0));
  v_reminder_days integer := 7;
  v_today_ist date := (now() at time zone 'Asia/Kolkata')::date;
  v_expiring_soon_count integer := 0;
  v_expired_count integer := 0;
  v_today_count integer := 0;
  v_next7d_count integer := 0;
  v_blocked_count integer := 0;
  v_renewed_count integer := 0;
  v_items jsonb := '[]'::jsonb;
  v_renewed_items jsonb := '[]'::jsonb;
begin
  perform public.rd_wallet_require_staff();

  select greatest(1, least(coalesce(ws.expiry_reminder_days, 7), 60))
  into v_reminder_days
  from public.wallet_settings ws
  where ws.id = 'default'
  limit 1;
  v_reminder_days := coalesce(v_reminder_days, 7);

  select
    count(*) filter (where eff_status = 'EXPIRING_SOON')::integer,
    count(*) filter (where eff_status = 'EXPIRED')::integer,
    count(*) filter (
      where eff_status in ('ACTIVE', 'EXPIRING_SOON', 'EXPIRED')
        and (expires_at at time zone 'Asia/Kolkata')::date = v_today_ist
    )::integer,
    count(*) filter (where eff_status = 'EXPIRING_SOON')::integer,
    count(*) filter (where eff_status = 'BLOCKED')::integer,
    count(*) filter (
      where eff_status = 'ACTIVE'
        and reactivated_at is not null
        and reactivated_at >= now() - interval '30 days'
    )::integer
  into
    v_expiring_soon_count,
    v_expired_count,
    v_today_count,
    v_next7d_count,
    v_blocked_count,
    v_renewed_count
  from (
    select
      wm.expires_at,
      wm.reactivated_at,
      public.rd_wallet_effective_status(wm.status, wm.expires_at, v_reminder_days) as eff_status
    from public.wallet_members wm
    join public.member_wallets mw on mw.member_id = wm.id
  ) counts_q;

  select coalesce(jsonb_agg(row_json order by urgency asc, expires_at asc nulls last, member_code asc), '[]'::jsonb)
  into v_items
  from (
    select
      case eff_status when 'EXPIRED' then 1 else 2 end as urgency,
      (wm).expires_at as expires_at,
      (wm).member_code as member_code,
      public.rd_wallet_member_row_to_json(wm, mw, v_reminder_days) as row_json
    from (
      select
        wm,
        mw,
        public.rd_wallet_effective_status(wm.status, wm.expires_at, v_reminder_days) as eff_status
      from public.wallet_members wm
      join public.member_wallets mw on mw.member_id = wm.id
    ) sub
    where eff_status in ('EXPIRING_SOON', 'EXPIRED')
    order by
      urgency asc,
      (wm).expires_at asc nulls last,
      (wm).member_code asc
    limit v_limit
    offset v_offset
  ) ordered_q;

  select coalesce(jsonb_agg(row_json order by reactivated_at desc nulls last, member_code asc), '[]'::jsonb)
  into v_renewed_items
  from (
    select
      (wm).reactivated_at as reactivated_at,
      (wm).member_code as member_code,
      public.rd_wallet_member_row_to_json(wm, mw, v_reminder_days) as row_json
    from public.wallet_members wm
    join public.member_wallets mw on mw.member_id = wm.id
    where public.rd_wallet_effective_status(wm.status, wm.expires_at, v_reminder_days) = 'ACTIVE'
      and wm.reactivated_at is not null
      and wm.reactivated_at >= now() - interval '30 days'
    order by wm.reactivated_at desc nulls last, wm.member_code asc
    limit 20
  ) renewed_q;

  return jsonb_build_object(
    'items', v_items,
    'renewedItems', v_renewed_items,
    'totalCount', v_expiring_soon_count + v_expired_count,
    'expiringSoonCount', v_expiring_soon_count,
    'expiredCount', v_expired_count,
    'todayCount', v_today_count,
    'next7dCount', v_next7d_count,
    'blockedCount', v_blocked_count,
    'renewedCount', v_renewed_count
  );
end;
$$;

revoke all on function public.rd_get_wallet_expiry_queue(integer, integer) from public, anon;
grant execute on function public.rd_get_wallet_expiry_queue(integer, integer) to authenticated, service_role;

-- ==============================================================================
-- 7. Link Newly Created Records to Registered Wallet Member (Sessions/Bookings/POS)
-- ==============================================================================

create or replace function public.rd_link_record_wallet_member(
  p_record_type text,
  p_record_id text,
  p_member_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_type text := upper(btrim(coalesce(p_record_type, '')));
  v_record_id text := nullif(btrim(coalesce(p_record_id, '')), '');
  v_member_id text := nullif(btrim(coalesce(p_member_id, '')), '');
  v_member public.wallet_members%rowtype;
begin
  perform public.rd_wallet_require_staff();

  if v_type not in ('SESSION', 'BOOKING', 'POS_BILL') then
    raise exception 'Unsupported record type for member association.' using errcode = '22023';
  end if;

  if v_record_id is null or v_member_id is null then
    raise exception 'Record ID and Member ID are required.' using errcode = '22023';
  end if;

  select *
  into v_member
  from public.wallet_members wm
  where wm.id = v_member_id
  limit 1;

  if not found then
    raise exception 'Selected Digital Wallet member not found.' using errcode = 'P0002';
  end if;

  if v_type = 'SESSION' then
    update public.sessions
    set member_id = v_member.id,
        member_code = v_member.member_code
    where id = v_record_id
      and (member_id is null or member_id = v_member.id);
    if not found then
      raise exception 'Session not found or already linked to another member.' using errcode = 'P0002';
    end if;
  elsif v_type = 'BOOKING' then
    update public.bookings
    set member_id = v_member.id,
        member_code = v_member.member_code
    where id = v_record_id
      and (member_id is null or member_id = v_member.id);
    if not found then
      raise exception 'Booking not found or already linked to another member.' using errcode = 'P0002';
    end if;
  else
    perform set_config('rd_pos.allow_correction_update', 'on', true);
    update public.pos_bills
    set member_id = v_member.id,
        member_code = v_member.member_code
    where id = v_record_id::uuid
      and (member_id is null or member_id = v_member.id);
    if not found then
      raise exception 'POS bill not found or already linked to another member.' using errcode = 'P0002';
    end if;
  end if;

  return jsonb_build_object(
    'ok', true,
    'recordType', v_type,
    'recordId', v_record_id,
    'memberId', v_member.id,
    'memberCode', v_member.member_code
  );
end;
$$;

revoke all on function public.rd_link_record_wallet_member(text, text, text) from public, anon;
grant execute on function public.rd_link_record_wallet_member(text, text, text) to authenticated, service_role;

-- Update rd_session_json to include optional nullable memberId / memberCode
-- (Propagates linked booking member when session was started from a linked booking).
create or replace function public.rd_session_json(p_session_id text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $billing$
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
    'memberId', coalesce(s.member_id, (select b.member_id from public.bookings b where b.id = s.booking_id limit 1)),
    'memberCode', coalesce(s.member_code, (select b.member_code from public.bookings b where b.id = s.booking_id limit 1)),
    'startMethod', s.start_method,
    'bookingId', s.booking_id,
    'groupId', s.group_id,
    'tokenNumber', s.token_number,
    'tokenDisplay', s.token_display,
    'businessDate', s.business_date::text,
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
  where s.id = p_session_id
    and (auth.role() = 'service_role' or public.is_rd_firebase_staff());
$billing$;

-- Update rd_booking_json to include optional nullable memberId / memberCode
create or replace function public.rd_booking_json(p_booking_id text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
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
    'memberId', b.member_id,
    'memberCode', b.member_code,
    'scheduledDate', b.scheduled_date::text,
    'scheduledStartTime', b.scheduled_start_time,
    'scheduledEndTime', b.scheduled_end_time,
    'durationMinutes', b.duration_minutes,
    'mode', b.mode,
    'actualStartTime', b.actual_start_time,
    'startMethod', b.start_method,
    'status', b.status,
    'sessionId', b.session_id,
    'tokenNumber', b.token_number,
    'tokenDisplay', b.token_display,
    'businessDate', b.business_date::text,
    'foodItems', coalesce(b.food_items, '[]'::jsonb),
    'paymentStatus', coalesce(b.payment_status, 'UNPAID'),
    'paidAmountInr', b.paid_amount_inr,
    'createdAt', b.created_at,
    'updatedAt', b.updated_at
  )
  from public.bookings b
  join public.stations st on st.id = b.station_id
  where b.id = p_booking_id
    and public.is_rd_firebase_staff();
$$;

-- Update rd_pos_bill_json and rd_pos_create_bill to persist optional nullable memberId / memberCode
create or replace function public.rd_pos_bill_json(p_bill_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'id', b.id::text,
    'billNumber', b.bill_number,
    'businessDate', b.business_date::text,
    'customerName', b.customer_name,
    'customerPhone', b.customer_phone,
    'memberId', b.member_id,
    'memberCode', b.member_code,
    'initialSubtotalInr', b.initial_subtotal_inr,
    'extensionSubtotalInr', b.extension_subtotal_inr,
    'setupSubtotalInr', (b.initial_subtotal_inr + b.extension_subtotal_inr),
    'foodSubtotalInr', b.food_subtotal_inr,
    'totalAmountInr', b.total_amount_inr,
    'paymentMode', b.payment_mode,
    'paymentStatus', b.payment_status,
    'cashAmountInr', b.cash_paid_total_inr,
    'upiAmountInr', b.upi_paid_total_inr,
    'totalReceivedInr', b.total_received_inr,
    'correctionCount', b.correction_count,
    'currency', 'INR',
    'pricingSnapshotAtIso', b.pricing_snapshot_at,
    'pricingVersion', b.pricing_version,
    'version', b.version,
    'createdBy', b.created_by,
    'createdAtIso', b.created_at,
    'updatedBy', b.updated_by,
    'updatedAtIso', b.updated_at,
    'items', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', i.id::text,
          'billId', i.bill_id::text,
          'setupId', i.setup_id,
          'setupCodeSnapshot', i.setup_code_snapshot,
          'setupNameSnapshot', i.setup_name_snapshot,
          'categorySnapshot', i.category_snapshot,
          'categoryLabelSnapshot', i.category_label_snapshot,
          'platformSnapshot', i.platform_snapshot,
          'playerCount', i.player_count,
          'initialHours', i.initial_hours,
          'initialDurationMinutes', i.initial_duration_minutes,
          'extensionCount', i.extension_count,
          'extensionDurationMinutes', i.extended_minutes,
          'totalDurationMinutes', i.total_duration_minutes,
          'hourlyRateSnapshotInr', i.hourly_rate_snapshot_inr,
          'extensionRate30mSnapshotInr', i.extension_rate_snapshot_inr,
          'initialAmountInr', i.base_amount_inr,
          'extensionAmountInr', i.extension_amount_inr,
          'lineTotalInr', i.line_total_inr,
          'productSku', i.product_sku,
          'durationMinutes', i.duration_minutes,
          'quantity', coalesce(i.quantity, 1),
          'unitPriceSnapshotInr', i.unit_price_snapshot_inr,
          'pricingVersionSnapshot', b.pricing_version,
          'createdAtIso', i.created_at
        )
        order by i.sort_order asc, i.created_at asc
      )
      from public.pos_bill_items i
      where i.bill_id = b.id
    ), '[]'::jsonb),
    'foodItems', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', f.id::text,
          'billId', f.bill_id::text,
          'foodItemId', f.food_item_id,
          'foodNameSnapshot', f.food_name_snapshot,
          'categorySnapshot', coalesce(nullif(f.category_id_snapshot, ''), f.category_snapshot),
          'categoryLabelSnapshot', f.category_label_snapshot,
          'categoryIdSnapshot', coalesce(nullif(f.category_id_snapshot, ''), f.category_snapshot),
          'categoryNameSnapshot', f.category_label_snapshot,
          'itemTypeSnapshot', f.item_type_snapshot,
          'unitPriceSnapshotInr', f.unit_price_snapshot_inr,
          'quantity', f.quantity,
          'lineTotalInr', f.line_total_inr,
          'sortOrder', f.sort_order,
          'createdAtIso', f.created_at
        )
        order by f.sort_order asc, f.created_at asc
      )
      from public.pos_bill_food_items f
      where f.bill_id = b.id
    ), '[]'::jsonb),
    'categorySubtotals', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'category', grp.category_snapshot,
          'categoryLabel', grp.category_label_snapshot,
          'setupCount', grp.setup_count,
          'totalPlayers', grp.total_players,
          'initialAmountInr', grp.initial_amount_inr,
          'extensionAmountInr', grp.extension_amount_inr,
          'subtotalInr', grp.subtotal_inr
        )
        order by grp.cat_rank asc
      )
      from (
        select
          i.category_snapshot,
          min(i.category_label_snapshot) as category_label_snapshot,
          sum(coalesce(i.quantity, 1))::integer as setup_count,
          sum(i.player_count * coalesce(i.quantity, 1))::integer as total_players,
          sum(i.base_amount_inr)::integer as initial_amount_inr,
          sum(i.extension_amount_inr)::integer as extension_amount_inr,
          sum(i.line_total_inr)::integer as subtotal_inr,
          case i.category_snapshot
            when '32_ps4' then 1
            when '50_ps5' then 2
            when '50_ps4' then 3
            when '65_ps5' then 4
            when 'pro_pc' then 5
            else 6
          end as cat_rank
        from public.pos_bill_items i
        where i.bill_id = b.id
        group by i.category_snapshot
      ) grp
    ), '[]'::jsonb),
    'foodCategorySubtotals', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'categoryId', grp.cat_key,
          'category', grp.cat_key,
          'categoryLabel', grp.cat_label,
          'categorySortOrder', grp.cat_rank,
          'itemCount', grp.item_count,
          'totalQuantity', grp.total_quantity,
          'subtotalInr', grp.subtotal_inr
        )
        order by grp.cat_rank asc, grp.cat_label asc
      )
      from (
        select
          coalesce(nullif(f.category_id_snapshot, ''), f.category_snapshot) as cat_key,
          min(f.category_label_snapshot) as cat_label,
          count(*)::integer as item_count,
          sum(f.quantity)::integer as total_quantity,
          sum(f.line_total_inr)::integer as subtotal_inr,
          coalesce(min(c.sort_order), 9999) as cat_rank
        from public.pos_bill_food_items f
        left join public.pos_food_categories c
          on c.id = coalesce(nullif(f.category_id_snapshot, ''), f.category_snapshot)
        where f.bill_id = b.id
        group by coalesce(nullif(f.category_id_snapshot, ''), f.category_snapshot)
      ) grp
    ), '[]'::jsonb),
    'payments', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', p.id::text,
          'billId', p.bill_id::text,
          'paymentGroupId', p.payment_group_id::text,
          'entryType', p.entry_type,
          'method', p.method,
          'amountInr', p.amount_inr,
          'received', true,
          'correctionId', p.correction_id::text,
          'referenceNote', p.reference_note,
          'actorUid', p.actor_uid,
          'mutationId', p.mutation_id,
          'createdAtIso', p.recorded_at
        )
        order by p.recorded_at asc, p.id asc
      )
      from public.pos_bill_payments p
      where p.bill_id = b.id
    ), '[]'::jsonb),
    'corrections', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', c.id::text,
          'billId', c.bill_id::text,
          'billNumber', c.bill_number,
          'correctionReason', c.correction_reason,
          'beforeSnapshot', c.before_snapshot,
          'afterSnapshot', c.after_snapshot,
          'correctedBy', c.corrected_by,
          'correctedAtIso', c.corrected_at
        )
        order by c.corrected_at desc, c.id desc
      )
      from public.pos_bill_correction_audit c
      where c.bill_id = b.id
    ), '[]'::jsonb)
  )
  from public.pos_bills b
  where b.id = p_bill_id
    and public.is_rd_firebase_staff();
$$;

create or replace function public.rd_pos_create_bill(
  p_payload jsonb default '{}'::jsonb,
  p_mutation_id text default null,
  p_client_timestamp timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor text := public.rd_pos_require_staff();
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
  v_req_member_id text;
  v_member_id text := null;
  v_member_code text := null;
  v_line jsonb;
  v_result jsonb;
begin
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Payload must be a JSON object.';
  end if;

  v_payload_hash := public.rd_pos_payload_hash(p_payload);
  perform pg_advisory_xact_lock(hashtext('pos_mut:' || v_mutation_id));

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

  v_lines_raw := p_payload->'lines';
  v_food_lines_raw := p_payload->'foodLines';

  if v_lines_raw is not null and jsonb_typeof(v_lines_raw) <> 'null' then
    if jsonb_typeof(v_lines_raw) <> 'array' then
      raise exception 'lines must be a JSON array.';
    end if;
    v_has_setup_lines := jsonb_array_length(v_lines_raw) > 0;
  end if;

  if v_food_lines_raw is not null and jsonb_typeof(v_food_lines_raw) <> 'null' then
    if jsonb_typeof(v_food_lines_raw) <> 'array' then
      raise exception 'foodLines must be a JSON array.';
    end if;
    v_has_food_lines := jsonb_array_length(v_food_lines_raw) > 0;
  end if;

  if not v_has_setup_lines and not v_has_food_lines then
    raise exception 'At least one POS setup or food item is required.';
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

  v_resolved_pay := public.rd_pos_resolve_payment_split(v_payment_input, v_bill_total);
  v_pay_mode := v_resolved_pay->>'paymentMode';
  v_cash_amt := (v_resolved_pay->>'cashAmountInr')::integer;
  v_upi_amt := (v_resolved_pay->>'upiAmountInr')::integer;
  v_ref_note := nullif(trim(v_resolved_pay->>'referenceNote'), '');

  v_req_member_id := nullif(btrim(coalesce(p_payload->>'memberId', '')), '');
  if v_req_member_id is not null then
    select wm.id, wm.member_code
    into v_member_id, v_member_code
    from public.wallet_members wm
    where wm.id = v_req_member_id
    limit 1;

    if not found then
      raise exception 'Selected Digital Wallet member does not exist.' using errcode = 'P0002';
    end if;
  end if;

  v_bill_number := public.rd_pos_next_rd_bill_id();
  v_customer_name := coalesce(nullif(trim(p_payload->>'customerName'), ''), 'Walk-in Customer');
  v_customer_phone := nullif(trim(p_payload->>'customerPhone'), '');

  insert into public.pos_bills (
    id, bill_number, business_date, customer_name, customer_phone,
    member_id, member_code,
    initial_subtotal_inr, extension_subtotal_inr, food_subtotal_inr, total_amount_inr,
    cash_paid_total_inr, upi_paid_total_inr, total_received_inr,
    payment_mode, payment_status, correction_count,
    pricing_snapshot_at, pricing_version, mutation_id, version,
    created_by, created_at, updated_by, updated_at
  ) values (
    v_bill_id, v_bill_number, v_business_date, v_customer_name, v_customer_phone,
    v_member_id, v_member_code,
    v_init_subtotal, v_ext_subtotal, v_food_subtotal, v_bill_total,
    v_cash_amt, v_upi_amt, v_cash_amt + v_upi_amt,
    v_pay_mode, 'PAID', 0,
    v_now, '2026-pos-food-catalog-v3:' || public.rd_food_catalog_version(), v_mutation_id, 1,
    v_actor, v_now, v_actor, v_now
  );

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
$$;

notify pgrst, 'reload schema';

commit;
