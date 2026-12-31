-- ==============================================================================
-- MIGRATION:
--   20261225190000_rd_wallet_record_linking_and_unified_history.sql
--
-- Purpose (Phases 5 #9, Phase 6 & Phase 7 — Additive Forward-Only Companion):
--   1. Adds nullable `wallet_member_uuid` foreign keys + partial indexes to
--      `public.sessions`, `public.bookings`, and `public.pos_bills` (aligned
--      with 20261226020000 `pos_bills_wallet_member_idx`).
--   2. Adds `public.sessions_propagate_wallet_member` trigger so sessions
--      started manually, via locked-window start, via auto-start, or created
--      by transfer/split automatically inherit `wallet_member_uuid` from
--      their booking, parent session, or origin session.
--   3. Exposes `memberId` and `memberCode` cleanly in `rd_session_json`,
--      `rd_booking_json`, `rd_pos_bill_json`, and allows optional `memberId` /
--      `memberCode` attachment on `rd_pos_create_bill` (matching `posApi.ts`).
--   4. Implements RPC #9 `public.rd_link_record_wallet_member(p_record_type,
--      p_record_id, p_member_id)` with bidirectional booking<->session/split
--      propagation, `pos_bills` immutability-guard integration, and
--      `wallet_member_audit` logging.
--   5. Implements read-only unified member history RPC
--      `public.rd_get_wallet_member_history(p_member_id, p_limit, p_offset)`
--      spanning `pos_bills`, `sessions` (+ `session_bills`,
--      `session_food_orders`), and standalone `bookings`, and enriches
--      `public.rd_get_wallet_member_profile(p_member_id)` with `historyItems`
--      and session-bill food/gameplay metrics while keeping full compatibility
--      with 20261225180000.
--   6. Creates `public.wallet_expiry_job_runs` (RLS + FORCE RLS, service_role
--      only) and records bounded batch sweep runs inside
--      `public.rd_process_due_wallet_expiries(integer)`.
-- ==============================================================================

begin;

-- ==============================================================================
-- 0. Live-Schema Reconciliation for Generated Columns & NOT NULL Constraints
--    (Overrides 20261225180000 definitions forward-only so registration & profile
--     edits never write to GENERATED ALWAYS columns `normalized_*` and always
--     populate `membership_duration_months NOT NULL` on live `wallet_members`.)
-- ==============================================================================

create or replace function public.rd_register_wallet_member(
  p_payload jsonb,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor text := public.rd_pos_require_staff();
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
$$;

revoke all on function public.rd_register_wallet_member(jsonb, text) from public, anon;
grant execute on function public.rd_register_wallet_member(jsonb, text) to authenticated, service_role;

create or replace function public.rd_update_wallet_member_profile(
  p_member_id text,
  p_payload jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor text := public.rd_pos_require_staff();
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
$$;

revoke all on function public.rd_update_wallet_member_profile(text, jsonb) from public, anon;
grant execute on function public.rd_update_wallet_member_profile(text, jsonb) to authenticated, service_role;

-- ==============================================================================
-- 1. Member Record Linking Columns & Partial Indexes
-- ==============================================================================

alter table public.sessions
  add column if not exists wallet_member_uuid uuid null
    references public.wallet_members(id) on update restrict on delete restrict;

alter table public.bookings
  add column if not exists wallet_member_uuid uuid null
    references public.wallet_members(id) on update restrict on delete restrict;

alter table public.pos_bills
  add column if not exists wallet_member_uuid uuid null
    references public.wallet_members(id) on update restrict on delete restrict;

create index if not exists idx_sessions_wallet_member_uuid
  on public.sessions (wallet_member_uuid, start_time desc)
  where wallet_member_uuid is not null;

create index if not exists idx_bookings_wallet_member_uuid
  on public.bookings (wallet_member_uuid, scheduled_start_time desc)
  where wallet_member_uuid is not null;

create index if not exists pos_bills_wallet_member_idx
  on public.pos_bills (wallet_member_uuid, created_at desc)
  where wallet_member_uuid is not null;

-- ==============================================================================
-- 2. Trigger: Automatic Booking -> Session & Split-Session Propagation
-- ==============================================================================

create or replace function public.rd_sessions_propagate_wallet_member()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_member_uuid uuid := new.wallet_member_uuid;
begin
  if v_member_uuid is null and new.booking_id is not null then
    select b.wallet_member_uuid
    into v_member_uuid
    from public.bookings b
    where b.id = new.booking_id;
  end if;

  if v_member_uuid is null and new.parent_session_id is not null then
    select s.wallet_member_uuid
    into v_member_uuid
    from public.sessions s
    where s.id = new.parent_session_id;
  end if;

  if v_member_uuid is null and new.origin_session_id is not null then
    select s.wallet_member_uuid
    into v_member_uuid
    from public.sessions s
    where s.id = new.origin_session_id;
  end if;

  new.wallet_member_uuid := v_member_uuid;
  return new;
end;
$$;

revoke all on function public.rd_sessions_propagate_wallet_member() from public, anon, authenticated;
grant execute on function public.rd_sessions_propagate_wallet_member() to service_role;

drop trigger if exists sessions_propagate_wallet_member on public.sessions;
create trigger sessions_propagate_wallet_member
  before insert or update of wallet_member_uuid, booking_id, parent_session_id, origin_session_id
  on public.sessions
  for each row
  execute function public.rd_sessions_propagate_wallet_member();

-- ==============================================================================
-- 3. JSON Serializers: Expose memberId & memberCode (Read-Only Additive Fields)
-- ==============================================================================

create or replace function public.rd_booking_json(p_booking_id text)
returns jsonb
language sql
stable
security definer
set search_path = ''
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
    'memberId', b.wallet_member_uuid::text,
    'memberCode', wm.member_id,
    'createdAt', b.created_at,
    'updatedAt', b.updated_at
  )
  from public.bookings b
  join public.stations st on st.id = b.station_id
  left join public.wallet_members wm on wm.id = b.wallet_member_uuid
  where b.id = p_booking_id
    and (auth.role() = 'service_role' or public.is_rd_firebase_staff());
$$;

revoke all on function public.rd_booking_json(text) from public, anon;
grant execute on function public.rd_booking_json(text) to authenticated, service_role;

create or replace function public.rd_session_json(p_session_id text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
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
    'memberId', s.wallet_member_uuid::text,
    'memberCode', wm.member_id,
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
$$;

revoke all on function public.rd_session_json(text) from public, anon;
grant execute on function public.rd_session_json(text) to authenticated, service_role;

create or replace function public.rd_pos_bill_json(p_bill_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', b.id::text,
    'billNumber', b.bill_number,
    'businessDate', b.business_date::text,
    'customerName', b.customer_name,
    'customerPhone', b.customer_phone,
    'memberId', b.wallet_member_uuid::text,
    'memberCode', wm.member_id,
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
  left join public.wallet_members wm on wm.id = b.wallet_member_uuid
  where b.id = p_bill_id
    and (auth.role() = 'service_role' or public.is_rd_firebase_staff());
$$;

revoke all on function public.rd_pos_bill_json(uuid) from public, anon;
grant execute on function public.rd_pos_bill_json(uuid) to authenticated, service_role;

-- Update rd_pos_create_bill to resolve optional memberId / memberCode / walletMemberUuid
create or replace function public.rd_pos_create_bill(
  p_payload jsonb default '{}'::jsonb,
  p_mutation_id text default null::text,
  p_client_timestamp timestamptz default null::timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = ''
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
$$;

revoke all on function public.rd_pos_create_bill(jsonb, text, timestamptz) from public, anon;
grant execute on function public.rd_pos_create_bill(jsonb, text, timestamptz) to authenticated, service_role;

-- ==============================================================================
-- 4. RPC #9: rd_link_record_wallet_member(p_record_type, p_record_id, p_member_id)
-- ==============================================================================

create or replace function public.rd_link_record_wallet_member(
  p_record_type text,
  p_record_id text,
  p_member_id text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor text := public.rd_pos_require_staff();
  v_now timestamptz := now();
  v_type text := upper(btrim(coalesce(p_record_type, '')));
  v_record_id text := btrim(coalesce(p_record_id, ''));
  v_member_key text := btrim(coalesce(p_member_id, ''));
  v_member public.wallet_members%rowtype;
  v_session public.sessions%rowtype;
  v_booking public.bookings%rowtype;
  v_bill public.pos_bills%rowtype;
  v_bill_uuid uuid;
  v_already_linked boolean := false;
  v_linked_sessions_count integer := 0;
  v_linked_booking_id text := null;
  v_root_origin_id text;
begin
  if v_type not in ('SESSION', 'BOOKING', 'POS_BILL') then
    raise exception 'Record type must be SESSION, BOOKING, or POS_BILL.' using errcode = '22023';
  end if;

  if v_record_id = '' or v_member_key = '' then
    raise exception 'Record ID and Member ID are required.' using errcode = '22023';
  end if;

  select *
  into v_member
  from public.wallet_members wm
  where wm.id::text = v_member_key
     or lower(wm.member_id) = lower(v_member_key)
  limit 1;

  if not found then
    raise exception 'Member card not found.' using errcode = 'P0002';
  end if;

  if v_member.membership_status in ('BLOCKED', 'ARCHIVED') then
    raise exception 'Cannot link record to a blocked or archived member.' using errcode = '42501';
  end if;

  if v_member.membership_status = 'EXPIRED' or v_member.expires_at <= v_now then
    raise exception 'Cannot link record to an expired membership card. Renew membership first.' using errcode = '22023';
  end if;

  if v_type = 'SESSION' then
    select *
    into v_session
    from public.sessions s
    where s.id = v_record_id
    for update;

    if not found then
      raise exception 'Session record (%) not found.', v_record_id using errcode = 'P0002';
    end if;

    if v_session.wallet_member_uuid is not null then
      if v_session.wallet_member_uuid <> v_member.id then
        raise exception 'Session (%) is already linked to another Digital Wallet member.', v_session.id using errcode = '23505';
      end if;
      v_already_linked := true;
    else
      update public.sessions s
      set wallet_member_uuid = v_member.id
      where s.id = v_session.id;
      v_linked_sessions_count := 1;
    end if;

    v_root_origin_id := coalesce(v_session.origin_session_id, v_session.id);

    -- Propagate to related parent/origin/split sibling sessions if unlinked
    with updated_siblings as (
      update public.sessions s
      set wallet_member_uuid = v_member.id
      where s.id <> v_session.id
        and s.wallet_member_uuid is null
        and (
          s.parent_session_id = v_session.id
          or s.id = v_session.parent_session_id
          or s.id = v_root_origin_id
          or s.origin_session_id = v_root_origin_id
          or (v_session.booking_id is not null and s.booking_id = v_session.booking_id)
        )
      returning s.id
    )
    select v_linked_sessions_count + count(*)::integer
    into v_linked_sessions_count
    from updated_siblings;

    if v_session.booking_id is not null then
      update public.bookings b
      set wallet_member_uuid = v_member.id
      where b.id = v_session.booking_id
        and b.wallet_member_uuid is null;
      if found then
        v_linked_booking_id := v_session.booking_id;
      end if;
    end if;

    if not v_already_linked or v_linked_sessions_count > 0 or v_linked_booking_id is not null then
      insert into public.wallet_member_audit (
        member_uuid, event_type, actor_uid, before_state, after_state, reason
      ) values (
        v_member.id,
        'RECORD_LINKED',
        v_actor,
        jsonb_build_object('recordType', 'SESSION', 'recordId', v_session.id, 'previousMemberUuid', v_session.wallet_member_uuid),
        jsonb_build_object(
          'recordType', 'SESSION',
          'recordId', v_session.id,
          'memberId', v_member.id::text,
          'memberCode', v_member.member_id,
          'linkedSessionsCount', v_linked_sessions_count,
          'linkedBookingId', v_linked_booking_id
        ),
        'Linked session ' || v_session.id || ' to member card ' || v_member.member_id
      );
    end if;

    return jsonb_build_object(
      'ok', true,
      'recordType', 'SESSION',
      'recordId', v_session.id,
      'memberId', v_member.id::text,
      'memberCode', v_member.member_id,
      'alreadyLinked', v_already_linked,
      'linkedSessionsCount', v_linked_sessions_count,
      'linkedBookingId', v_linked_booking_id
    );

  elsif v_type = 'BOOKING' then
    select *
    into v_booking
    from public.bookings b
    where b.id = v_record_id
    for update;

    if not found then
      raise exception 'Booking record (%) not found.', v_record_id using errcode = 'P0002';
    end if;

    if v_booking.wallet_member_uuid is not null then
      if v_booking.wallet_member_uuid <> v_member.id then
        raise exception 'Booking (%) is already linked to another Digital Wallet member.', v_booking.id using errcode = '23505';
      end if;
      v_already_linked := true;
    else
      update public.bookings b
      set wallet_member_uuid = v_member.id
      where b.id = v_booking.id;
      v_linked_booking_id := v_booking.id;
    end if;

    -- Propagate to already-started linked sessions & any split descendants
    with direct_sessions as (
      update public.sessions s
      set wallet_member_uuid = v_member.id
      where s.wallet_member_uuid is null
        and (s.booking_id = v_booking.id or (v_booking.session_id is not null and s.id = v_booking.session_id))
      returning s.id, coalesce(s.origin_session_id, s.id) as root_id
    ),
    split_sessions as (
      update public.sessions s
      set wallet_member_uuid = v_member.id
      where s.wallet_member_uuid is null
        and s.id not in (select id from direct_sessions)
        and (
          s.parent_session_id in (select id from direct_sessions)
          or s.origin_session_id in (select root_id from direct_sessions)
          or (v_booking.session_id is not null and (s.parent_session_id = v_booking.session_id or s.origin_session_id = v_booking.session_id))
        )
      returning s.id
    )
    select (select count(*)::integer from direct_sessions) + (select count(*)::integer from split_sessions)
    into v_linked_sessions_count;

    if not v_already_linked or v_linked_sessions_count > 0 then
      insert into public.wallet_member_audit (
        member_uuid, event_type, actor_uid, before_state, after_state, reason
      ) values (
        v_member.id,
        'RECORD_LINKED',
        v_actor,
        jsonb_build_object('recordType', 'BOOKING', 'recordId', v_booking.id, 'previousMemberUuid', v_booking.wallet_member_uuid),
        jsonb_build_object(
          'recordType', 'BOOKING',
          'recordId', v_booking.id,
          'memberId', v_member.id::text,
          'memberCode', v_member.member_id,
          'linkedSessionsCount', v_linked_sessions_count
        ),
        'Linked booking ' || v_booking.id || ' to member card ' || v_member.member_id
      );
    end if;

    return jsonb_build_object(
      'ok', true,
      'recordType', 'BOOKING',
      'recordId', v_booking.id,
      'memberId', v_member.id::text,
      'memberCode', v_member.member_id,
      'alreadyLinked', v_already_linked,
      'linkedSessionsCount', v_linked_sessions_count,
      'linkedBookingId', v_booking.id
    );

  else
    -- POS_BILL: accept UUID or RD-XXXXX bill_number
    if upper(v_record_id) ~ '^RD-[0-9]{5,}$' then
      select *
      into v_bill
      from public.pos_bills pb
      where pb.bill_number = upper(v_record_id)
      for update;
    else
      begin
        v_bill_uuid := v_record_id::uuid;
      exception when invalid_text_representation then
        raise exception 'Invalid POS bill ID or bill number format: %', v_record_id using errcode = '22023';
      end;

      select *
      into v_bill
      from public.pos_bills pb
      where pb.id = v_bill_uuid
      for update;
    end if;

    if not found then
      raise exception 'POS bill (%) not found.', v_record_id using errcode = 'P0002';
    end if;

    if v_bill.wallet_member_uuid is not null then
      if v_bill.wallet_member_uuid <> v_member.id then
        raise exception 'POS bill (%) is already linked to another Digital Wallet member.', v_bill.bill_number using errcode = '23505';
      end if;
      v_already_linked := true;
    else
      perform pg_catalog.set_config('rd_pos.allow_correction_update', 'on', true);
      update public.pos_bills pb
      set wallet_member_uuid = v_member.id
      where pb.id = v_bill.id;

      insert into public.wallet_member_audit (
        member_uuid, event_type, actor_uid, before_state, after_state, reason
      ) values (
        v_member.id,
        'RECORD_LINKED',
        v_actor,
        jsonb_build_object('recordType', 'POS_BILL', 'recordId', v_bill.id::text, 'billNumber', v_bill.bill_number, 'previousMemberUuid', null),
        jsonb_build_object('recordType', 'POS_BILL', 'recordId', v_bill.id::text, 'billNumber', v_bill.bill_number, 'memberId', v_member.id::text, 'memberCode', v_member.member_id),
        'Linked POS bill ' || v_bill.bill_number || ' to member card ' || v_member.member_id
      );
    end if;

    return jsonb_build_object(
      'ok', true,
      'recordType', 'POS_BILL',
      'recordId', v_bill.id::text,
      'billNumber', v_bill.bill_number,
      'memberId', v_member.id::text,
      'memberCode', v_member.member_id,
      'alreadyLinked', v_already_linked
    );
  end if;
end;
$$;

revoke all on function public.rd_link_record_wallet_member(text, text, text) from public, anon;
grant execute on function public.rd_link_record_wallet_member(text, text, text) to authenticated, service_role;

-- ==============================================================================
-- 5. Read-Only Unified Member History RPC & Enriched Member Profile RPC
-- ==============================================================================

create or replace function public.rd_get_wallet_member_history(
  p_member_id text,
  p_limit integer default 50,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_key text := btrim(coalesce(p_member_id, ''));
  v_limit integer := greatest(1, least(200, coalesce(p_limit, 50)));
  v_offset integer := greatest(0, coalesce(p_offset, 0));
  v_member public.wallet_members%rowtype;
  v_total_count integer := 0;
  v_items jsonb := '[]'::jsonb;
begin
  perform public.rd_pos_require_staff();

  if v_key = '' then
    raise exception 'Member ID is required.' using errcode = '22023';
  end if;

  select *
  into v_member
  from public.wallet_members wm
  where wm.id::text = v_key
     or lower(wm.member_id) = lower(v_key)
  limit 1;

  if not found then
    raise exception 'Member card not found.' using errcode = 'P0002';
  end if;

  with all_events as (
    select
      'POS_BILL'::text as record_type,
      pb.id::text as record_id,
      pb.bill_number as reference_code,
      pb.bill_number as bill_number,
      null::text as booking_id,
      null::text as session_id,
      null::text as session_bill_id,
      pb.business_date::text as business_date,
      null::text as token_display,
      null::text as station_label,
      null::text as setup_title,
      pb.customer_name as customer_name,
      (pb.initial_subtotal_inr + pb.extension_subtotal_inr)::integer as gameplay_amount_inr,
      pb.food_subtotal_inr::integer as food_subtotal_inr,
      pb.total_amount_inr::integer as total_amount_inr,
      coalesce((select sum(f.quantity)::integer from public.pos_bill_food_items f where f.bill_id = pb.id), 0) as food_items_count,
      null::integer as planned_duration_minutes,
      null::integer as actual_played_seconds,
      pb.payment_mode as payment_mode,
      pb.payment_status as payment_status,
      pb.payment_status as status,
      pb.created_at as occurred_at
    from public.pos_bills pb
    where pb.wallet_member_uuid = v_member.id

    union all

    select
      'SESSION'::text as record_type,
      s.id as record_id,
      coalesce(sb.bill_number, s.token_display, s.id) as reference_code,
      sb.bill_number as bill_number,
      s.booking_id as booking_id,
      s.id as session_id,
      sb.id::text as session_bill_id,
      coalesce(sb.business_date, s.business_date)::text as business_date,
      coalesce(sb.token_display, s.token_display) as token_display,
      st.label as station_label,
      s.setup_title as setup_title,
      coalesce(sb.customer_name_snapshot, s.customer_name) as customer_name,
      coalesce(sb.gameplay_amount_inr, 0)::integer as gameplay_amount_inr,
      coalesce(sb.food_subtotal_inr, 0)::integer as food_subtotal_inr,
      coalesce(sb.final_total_inr, 0)::integer as total_amount_inr,
      coalesce((select sum(sfo.quantity)::integer from public.session_food_orders sfo where sfo.session_id = s.id), 0) as food_items_count,
      s.planned_duration_minutes as planned_duration_minutes,
      sb.actual_played_seconds as actual_played_seconds,
      null::text as payment_mode,
      case when sb.id is not null then 'BILLED' else null end as payment_status,
      upper(s.status) as status,
      coalesce(s.actual_start_time, s.start_time, s.created_at) as occurred_at
    from public.sessions s
    left join public.stations st on st.id = s.station_id
    left join public.session_bills sb on sb.session_id = s.id
    where s.wallet_member_uuid = v_member.id

    union all

    select
      'BOOKING'::text as record_type,
      b.id as record_id,
      coalesce(b.token_display, b.id) as reference_code,
      null::text as bill_number,
      b.id as booking_id,
      b.session_id as session_id,
      null::text as session_bill_id,
      b.business_date::text as business_date,
      b.token_display as token_display,
      st.label as station_label,
      b.setup_title as setup_title,
      b.customer_name as customer_name,
      0::integer as gameplay_amount_inr,
      0::integer as food_subtotal_inr,
      coalesce(b.paid_amount_inr, 0)::integer as total_amount_inr,
      coalesce((
        select sum(greatest(1, coalesce(nullif(fi->>'quantity', '')::integer, 1)))::integer
        from jsonb_array_elements(coalesce(b.food_items, '[]'::jsonb)) fi
      ), 0) as food_items_count,
      b.duration_minutes as planned_duration_minutes,
      null::integer as actual_played_seconds,
      null::text as payment_mode,
      b.payment_status as payment_status,
      upper(b.status) as status,
      coalesce(b.scheduled_start_time, b.created_at) as occurred_at
    from public.bookings b
    left join public.stations st on st.id = b.station_id
    where b.wallet_member_uuid = v_member.id
      and (
        b.session_id is null
        or not exists (
          select 1 from public.sessions sx
          where sx.id = b.session_id
            and sx.wallet_member_uuid = v_member.id
        )
      )
  ),
  counted as (
    select count(*)::integer as total_count
    from all_events
  ),
  paged as (
    select *
    from all_events
    order by occurred_at desc, record_type asc, record_id desc
    limit v_limit
    offset v_offset
  )
  select
    (select total_count from counted),
    coalesce(jsonb_agg(
      jsonb_build_object(
        'recordType', p.record_type,
        'recordId', p.record_id,
        'referenceCode', p.reference_code,
        'billNumber', p.bill_number,
        'bookingId', p.booking_id,
        'sessionId', p.session_id,
        'sessionBillId', p.session_bill_id,
        'businessDate', p.business_date,
        'tokenDisplay', p.token_display,
        'stationLabel', p.station_label,
        'setupTitle', p.setup_title,
        'customerName', p.customer_name,
        'gameplayAmountInr', p.gameplay_amount_inr,
        'foodSubtotalInr', p.food_subtotal_inr,
        'totalAmountInr', p.total_amount_inr,
        'foodItemsCount', p.food_items_count,
        'plannedDurationMinutes', p.planned_duration_minutes,
        'actualPlayedSeconds', p.actual_played_seconds,
        'paymentMode', p.payment_mode,
        'paymentStatus', p.payment_status,
        'status', p.status,
        'occurredAtIso', p.occurred_at
      )
      order by p.occurred_at desc, p.record_type asc, p.record_id desc
    ), '[]'::jsonb)
  into v_total_count, v_items
  from paged p;

  return jsonb_build_object(
    'ok', true,
    'memberId', v_member.id::text,
    'memberCode', v_member.member_id,
    'totalCount', coalesce(v_total_count, 0),
    'limit', v_limit,
    'offset', v_offset,
    'hasMore', (v_offset + jsonb_array_length(coalesce(v_items, '[]'::jsonb))) < coalesce(v_total_count, 0),
    'items', coalesce(v_items, '[]'::jsonb)
  );
end;
$$;

revoke all on function public.rd_get_wallet_member_history(text, integer, integer) from public, anon;
grant execute on function public.rd_get_wallet_member_history(text, integer, integer) to authenticated, service_role;

create or replace function public.rd_get_wallet_member_profile(
  p_member_id text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_key text := btrim(coalesce(p_member_id, ''));
  v_member public.wallet_members;
  v_wallet public.member_wallets;
  v_shared_count integer := 1;
  v_transactions jsonb := '[]'::jsonb;
  v_audits jsonb := '[]'::jsonb;
  v_bills jsonb := '[]'::jsonb;
  v_history jsonb := '{"items":[]}'::jsonb;
  v_pos_bills_count integer := 0;
  v_sessions_count integer := 0;
  v_bookings_count integer := 0;
  v_session_bills_count integer := 0;
  v_game_minutes_total integer := 0;
  v_today_game_minutes integer := 0;
  v_last_station_label text := null;
  v_pos_food_orders_count integer := 0;
  v_pos_food_spent_inr integer := 0;
  v_session_food_orders_count integer := 0;
  v_session_food_spent_inr integer := 0;
  v_session_gameplay_inr integer := 0;
begin
  perform public.rd_pos_require_staff();

  if v_key = '' then
    raise exception 'Member ID is required.' using errcode = '22023';
  end if;

  select * into v_member
  from public.wallet_members
  where id::text = v_key or lower(member_id) = lower(v_key)
  limit 1;

  if not found then
    raise exception 'Member card not found.' using errcode = 'P0002';
  end if;

  select * into v_wallet
  from public.member_wallets
  where member_uuid = v_member.id
  limit 1;

  select greatest(1, count(*)::integer)
  into v_shared_count
  from public.wallet_members sib
  where sib.normalized_mobile_number = v_member.normalized_mobile_number;

  select coalesce(jsonb_agg(tx_row order by tx_ts desc), '[]'::jsonb)
  into v_transactions
  from (
    select
      t.created_at as tx_ts,
      public.rd_wallet_tx_to_json(t, v_member) as tx_row
    from public.wallet_transactions t
    where t.member_uuid = v_member.id
    order by t.created_at desc
    limit 100
  ) sub;

  select coalesce(jsonb_agg(audit_row order by aud_ts desc), '[]'::jsonb)
  into v_audits
  from (
    select
      a.created_at as aud_ts,
      jsonb_build_object(
        'id', a.id::text,
        'eventType', a.event_type,
        'actionType', a.event_type,
        'beforeState', a.before_state,
        'afterState', a.after_state,
        'validityMonths', case
          when (a.after_state->>'validityMonths') ~ '^[0-9]+$' then (a.after_state->>'validityMonths')::integer
          else null
        end,
        'previousStatus', nullif(a.before_state->>'membershipStatus', ''),
        'newStatus', nullif(a.after_state->>'membershipStatus', ''),
        'previousExpiresAtIso', nullif(a.before_state->>'expiresAt', ''),
        'newExpiresAtIso', coalesce(nullif(a.after_state->>'newExpiresAt', ''), nullif(a.after_state->>'expiresAt', '')),
        'reason', coalesce(nullif(btrim(a.reason), ''), nullif(btrim(a.after_state->>'reason'), '')),
        'createdAtIso', a.created_at
      ) as audit_row
    from public.wallet_member_audit a
    where a.member_uuid = v_member.id
    order by a.created_at desc
    limit 30
  ) aud_sub;

  select
    count(*)::integer,
    coalesce(count(*) filter (where coalesce(b.food_subtotal_inr, 0) > 0), 0)::integer,
    coalesce(sum(coalesce(b.food_subtotal_inr, 0)), 0)::integer
  into v_pos_bills_count, v_pos_food_orders_count, v_pos_food_spent_inr
  from public.pos_bills b
  where b.wallet_member_uuid = v_member.id;

  select coalesce(jsonb_agg(public.rd_pos_bill_json(b.id) order by b.created_at desc), '[]'::jsonb)
  into v_bills
  from (
    select id, created_at
    from public.pos_bills
    where wallet_member_uuid = v_member.id
    order by created_at desc
    limit 50
  ) b;

  select
    count(*)::integer,
    coalesce(sum(greatest(0, coalesce(s.planned_duration_minutes, 0))), 0)::integer,
    coalesce(sum(
      case
        when (coalesce(s.actual_start_time, s.start_time) at time zone 'Asia/Kolkata')::date = (now() at time zone 'Asia/Kolkata')::date
          then greatest(0, coalesce(s.planned_duration_minutes, 0))
        else 0
      end
    ), 0)::integer
  into v_sessions_count, v_game_minutes_total, v_today_game_minutes
  from public.sessions s
  where s.wallet_member_uuid = v_member.id;

  select st.label
  into v_last_station_label
  from public.sessions s
  left join public.stations st on st.id = s.station_id
  where s.wallet_member_uuid = v_member.id
  order by s.start_time desc
  limit 1;

  select
    count(sb.id)::integer,
    coalesce(sum(coalesce(sb.gameplay_amount_inr, 0)), 0)::integer,
    coalesce(sum(coalesce(sb.food_subtotal_inr, 0)), 0)::integer
  into v_session_bills_count, v_session_gameplay_inr, v_session_food_spent_inr
  from public.session_bills sb
  join public.sessions s on s.id = sb.session_id
  where s.wallet_member_uuid = v_member.id;

  select coalesce(count(distinct sfo.session_id), 0)::integer
  into v_session_food_orders_count
  from public.session_food_orders sfo
  join public.sessions s on s.id = sfo.session_id
  where s.wallet_member_uuid = v_member.id;

  select count(*)::integer
  into v_bookings_count
  from public.bookings bk
  where bk.wallet_member_uuid = v_member.id;

  v_history := public.rd_get_wallet_member_history(v_member.id::text, 30, 0);

  return jsonb_build_object(
    'member', public.rd_wallet_member_to_json(v_member, v_wallet, 7) || jsonb_build_object('sharedPhoneCardCount', v_shared_count),
    'transactions', v_transactions,
    'audits', v_audits,
    'bills', v_bills,
    'historyItems', coalesce(v_history->'items', '[]'::jsonb),
    'linkedActivity', jsonb_build_object(
      'posBillsCount', coalesce(v_pos_bills_count, 0),
      'sessionsCount', coalesce(v_sessions_count, 0),
      'bookingsCount', coalesce(v_bookings_count, 0),
      'sessionBillsCount', coalesce(v_session_bills_count, 0),
      'gameMinutesTotal', coalesce(v_game_minutes_total, 0),
      'todayGameMinutes', coalesce(v_today_game_minutes, 0),
      'lastStationLabel', v_last_station_label,
      'sessionGameplayInr', coalesce(v_session_gameplay_inr, 0),
      'foodOrdersCount', coalesce(v_pos_food_orders_count, 0) + coalesce(v_session_food_orders_count, 0),
      'foodSpentInr', coalesce(v_pos_food_spent_inr, 0) + coalesce(v_session_food_spent_inr, 0)
    )
  );
end;
$$;

revoke all on function public.rd_get_wallet_member_profile(text) from public, anon;
grant execute on function public.rd_get_wallet_member_profile(text) to authenticated, service_role;

-- ==============================================================================
-- 6. Phase 7: Scheduler Audit Ledger (`wallet_expiry_job_runs`)
-- ==============================================================================

create table if not exists public.wallet_expiry_job_runs (
  id uuid primary key default gen_random_uuid(),
  run_key text not null unique,
  batch_limit integer not null check (batch_limit between 1 and 500),
  actor_identity text not null,
  status text not null check (status in ('SUCCEEDED', 'FAILED')),
  processed_count integer not null default 0,
  locked_count integer not null default 0,
  total_locked_amount_inr bigint not null default 0,
  error_message text null,
  details jsonb not null default '{}'::jsonb,
  started_at timestamptz not null default now(),
  completed_at timestamptz null
);

create index if not exists idx_wallet_expiry_job_runs_started
  on public.wallet_expiry_job_runs (started_at desc);

alter table public.wallet_expiry_job_runs enable row level security;
alter table public.wallet_expiry_job_runs force row level security;

revoke all on table public.wallet_expiry_job_runs from public, anon, authenticated;
grant all on table public.wallet_expiry_job_runs to service_role;

create or replace function public.rd_process_due_wallet_expiries(
  p_batch_limit integer default 100
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_claims jsonb := coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb;
  v_role text := coalesce(v_claims->>'role', '');
  v_limit integer := greatest(1, least(500, coalesce(p_batch_limit, 100)));
  v_now timestamptz := now();
  v_run_id uuid := gen_random_uuid();
  v_run_key text := 'expiry_' || replace(v_run_id::text, '-', '');
  v_actor_identity text := case
    when v_role = 'service_role' then 'service_role'
    else 'scheduler:' || session_user::text
  end;
  v_cand record;
  v_res jsonb;
  v_processed integer := 0;
  v_locked_count integer := 0;
  v_total_locked bigint := 0;
  v_locked_amt bigint := 0;
  v_member_codes text[] := array[]::text[];
begin
  if not (
    v_role = 'service_role'
    or (
      coalesce(v_role, '') = ''
      and session_user in ('postgres', 'supabase_admin', 'supabase_auth_admin')
    )
  ) then
    raise exception 'Forbidden: service_role or database scheduler required.' using errcode = '42501';
  end if;

  for v_cand in
    select m.id, m.member_id
    from public.wallet_members m
    join public.member_wallets w on w.member_uuid = m.id
    where (
      (m.membership_status = 'ACTIVE' and m.expires_at <= v_now)
      or (m.membership_status = 'EXPIRED' and (w.balance_inr > 0 or w.wallet_status = 'ACTIVE' or m.expired_at is null))
      or (m.membership_status = 'BLOCKED' and m.expires_at <= v_now and (w.balance_inr > 0 or m.expired_at is null or w.wallet_status <> 'FROZEN'))
      or (m.membership_status = 'ARCHIVED' and m.expires_at <= v_now and w.balance_inr > 0)
    )
    order by m.expires_at asc, m.id asc
    limit v_limit
    for update of m, w skip locked
  loop
    v_res := public.rd_wallet_apply_expiry_if_due(
      v_cand.id,
      'system:expiry_batch',
      'Automated batch expiry processing; expired funds permanently locked.',
      false
    );
    v_processed := v_processed + 1;
    v_member_codes := array_append(v_member_codes, v_cand.member_id);
    v_locked_amt := coalesce((v_res->>'lockedAmountInr')::bigint, 0);
    if v_locked_amt > 0 then
      v_locked_count := v_locked_count + 1;
      v_total_locked := v_total_locked + v_locked_amt;
    end if;
  end loop;

  insert into public.wallet_expiry_job_runs (
    id, run_key, batch_limit, actor_identity, status,
    processed_count, locked_count, total_locked_amount_inr,
    details, started_at, completed_at
  ) values (
    v_run_id, v_run_key, v_limit, v_actor_identity, 'SUCCEEDED',
    v_processed, v_locked_count, v_total_locked,
    jsonb_build_object('memberCodes', to_jsonb(v_member_codes)),
    v_now, clock_timestamp()
  );

  return jsonb_build_object(
    'ok', true,
    'runId', v_run_id::text,
    'runKey', v_run_key,
    'processedCount', v_processed,
    'lockedCount', v_locked_count,
    'totalLockedAmountInr', v_total_locked,
    'batchLimit', v_limit,
    'processedAt', v_now
  );
end;
$$;

revoke all on function public.rd_process_due_wallet_expiries(integer) from public, anon, authenticated;
grant execute on function public.rd_process_due_wallet_expiries(integer) to service_role;

notify pgrst, 'reload schema';

commit;
