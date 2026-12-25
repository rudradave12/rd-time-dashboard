-- ==============================================================================
-- Migration: 20261221160000_rd_phase2_player_count_hardening.sql
-- RD TIME DASHBOARD — PHASE 2: Hardened Player Count Adjustment RPC
--
-- Scope (Additive Only; preserves all Phase 1 & prior migrations intact):
--   1. Adds `public.rd_change_session_player_count(jsonb, text, timestamptz)`:
--      - Blocks `anon` & Firebase `anonymous` JWTs and empty `sub` claims.
--      - Enforces canonical sorted `stations` -> `sessions` FOR UPDATE lock order
--        with bounded transfer retry (deadlock-safe).
--      - Enforces `expectedVersion` optimistic concurrency (`40001` on mismatch).
--      - Authorizes both `active` and `paused` sessions (rejects inactive `22023`).
--      - Resolves authoritative `setup_types` from live `station.setup_type_id`
--        (with session fallback) and enforces `allowed_player_counts`.
--      - Parses `newPlayerCount` / `delta` strictly without unhandled casts.
--      - Skips redundant `session_player_changes` & `version` increments on no-op,
--        while recording idempotency in `public.mutation_receipts`.
--      - Logs `PLAYER_COUNT_CHANGED` in `public.operational_events` & updates
--        `sessions.updated_at = v_now`.
--   2. Updates `public.rd_apply_mutation` to dispatch `change_player_count` /
--      `change_players` directly to `public.rd_change_session_player_count`
--      while preserving all sorted station locks, Phase 1 dispatches, booking
--      food pricing guards, and session bill closure handling.
-- ==============================================================================

begin;

create or replace function public.rd_change_session_player_count(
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
$$;

revoke all on function public.rd_change_session_player_count(jsonb, text, timestamptz) from public, anon, authenticated, service_role;
grant execute on function public.rd_change_session_player_count(jsonb, text, timestamptz) to service_role;

create or replace function public.rd_apply_mutation(
  p_operation text,
  p_payload jsonb default '{}'::jsonb,
  p_mutation_id text default null::text,
  p_client_timestamp timestamp with time zone default null::timestamp with time zone
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_now timestamptz := now();
  v_payload jsonb := coalesce(p_payload, '{}'::jsonb);
  v_sign_in_provider text := coalesce(auth.jwt()->'firebase'->>'sign_in_provider', '');
  v_duration integer;
  v_session public.sessions%rowtype;
  v_session_close timestamptz;
  v_effective_end timestamptz;
  v_hard_end timestamptz;
  v_lock_station_ids text[];
  v_session_id text;
  v_booking_id text;
  v_group_id text;
  v_result jsonb;
begin
  if auth.role() <> 'service_role' and (
    not public.is_rd_firebase_staff()
    or coalesce(nullif(trim(auth.jwt()->>'sub'), ''), '') = ''
    or v_sign_in_provider = 'anonymous'
  ) then
    raise exception 'Authenticated RD Dashboard staff access is required.' using errcode = '42501';
  end if;

  if p_payload is not null and jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Mutation payload must be a JSON object.' using errcode = '22023';
  end if;

  v_session_id := nullif(btrim(coalesce(v_payload->>'sessionId', '')), '');
  v_booking_id := nullif(btrim(coalesce(v_payload->>'bookingId', '')), '');
  v_group_id := nullif(btrim(coalesce(v_payload->>'groupId', '')), '');

  -- Canonical sorted station lock acquisition across all involved stations
  -- before dispatching to mutation handlers, preventing lock-order deadlocks.
  with raw_station_ids as (
    select nullif(btrim(coalesce(v_payload->>'stationId', '')), '') as station_id
    union all
    select nullif(btrim(coalesce(v_payload->>'targetStationId', '')), '') as station_id
    union all
    select s.station_id
    from public.sessions s
    where v_session_id is not null and s.id = v_session_id
    union all
    select b.station_id
    from public.sessions s
    join public.bookings b on b.id = s.booking_id
    where v_session_id is not null and s.id = v_session_id
    union all
    select b.station_id
    from public.bookings b
    where v_booking_id is not null and b.id = v_booking_id
    union all
    select nullif(btrim(coalesce(elem->>'stationId', '')), '') as station_id
    from jsonb_array_elements(
      case
        when jsonb_typeof(v_payload->'assignments') = 'array' then v_payload->'assignments'
        else '[]'::jsonb
      end
    ) as elem
    union all
    select b.station_id
    from public.bookings b
    where p_operation = 'reschedule_booking_group'
      and v_group_id is not null
      and b.group_id = v_group_id
  )
  select array_agg(distinct station_id order by station_id asc)
  into v_lock_station_ids
  from raw_station_ids
  where station_id is not null;

  if array_length(v_lock_station_ids, 1) is not null then
    perform 1
    from public.stations st
    where st.id = any(v_lock_station_ids)
    order by st.id asc
    for update;
  end if;

  if p_operation = 'edit_session_start_time' then
    return public.rd_edit_session_start_time(v_payload, p_mutation_id, p_client_timestamp);
  end if;
  if p_operation in ('change_player_count', 'change_players') then
    return public.rd_change_session_player_count(v_payload, p_mutation_id, p_client_timestamp);
  end if;
  if p_operation = 'start_booking' then
    return public.rd_start_booking_locked_window(v_payload, p_mutation_id, p_client_timestamp);
  end if;
  if p_operation = 'reschedule_booking_group' then
    return public.rd_reschedule_booking_group(v_payload, p_mutation_id, p_client_timestamp);
  end if;

  if p_operation in ('update_booking', 'reschedule_booking', 'transfer_booking')
    and nullif(v_payload->>'durationMinutes', '') is not null then
    v_duration := (v_payload->>'durationMinutes')::integer;
    if v_duration < 60 or v_duration > 300 or mod(v_duration, 30) <> 0 then
      raise exception 'Booking duration must be between 60 minutes and 5 hours in 30-minute increments.';
    end if;
  end if;

  if p_operation in ('create_booking', 'update_booking') then
    perform public.rd_enforce_booking_food_pricing_guard(p_operation, v_payload, p_mutation_id);
  end if;

  if p_operation = 'end_session'
     and coalesce((v_payload->>'allowUnbilledFoodAutoClose')::boolean, false) then
    select * into v_session
    from public.sessions
    where id = v_session_id;

    if found and v_session.status in ('active', 'paused') then
      v_session_close := (((coalesce(v_session.actual_start_time, v_session.start_time) at time zone 'Asia/Kolkata')::date)::timestamp + time '23:30') at time zone 'Asia/Kolkata';
      if v_now >= v_session_close then
        perform set_config('rd_session_bill.closure_mode', 'AUTO_EXPIRED', true);
      elsif v_session.mode <> 'OPEN_TIMER' then
        if v_session.booking_id is not null and v_session.actual_start_time < v_session.start_time then
          v_effective_end := v_session.actual_start_time + make_interval(mins => v_session.planned_duration_minutes);
        else
          v_effective_end := coalesce(v_session.current_end_time, v_session.end_time);
        end if;
        if v_effective_end is not null then
          v_hard_end := least(v_effective_end + interval '10 minutes', v_session_close);
          if v_now >= v_hard_end then
            perform set_config('rd_session_bill.closure_mode', 'AUTO_EXPIRED', true);
          end if;
        end if;
      end if;
    end if;
  end if;

  v_result := public.rd_apply_mutation_core(
    p_operation,
    v_payload,
    p_mutation_id,
    p_client_timestamp
  );
  perform set_config('rd_session_bill.closure_mode', '', true);
  return v_result;
exception
  when others then
    perform set_config('rd_session_bill.closure_mode', '', true);
    raise;
end;
$function$;

revoke all on function public.rd_apply_mutation(text, jsonb, text, timestamptz) from public, anon;
grant execute on function public.rd_apply_mutation(text, jsonb, text, timestamptz) to authenticated, service_role;

notify pgrst, 'reload schema';

commit;
