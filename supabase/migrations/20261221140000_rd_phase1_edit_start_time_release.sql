-- ==============================================================================
-- Migration: 20261221140000_rd_phase1_edit_start_time_release.sql
-- RD TIME DASHBOARD — PHASE 1: Edit Start Time Final Release Consolidation
--
-- Scope (Additive Only; preserves 20261221100000 & 20261221120000 intact):
--   1. Hardens `public.rd_edit_session_start_time(jsonb, text, timestamptz)`:
--      - Explicitly blocks anonymous Firebase tokens (`sign_in_provider = 'anonymous'`).
--      - Computes server-side conflict override authority (`v_can_override_conflict`
--        via `service_role` or active `OWNER`/`ADMIN` in `rd_get_food_menu_role()`).
--      - Rejects unauthorized `overrideConflict = true` calls with SQLSTATE `42501`.
--      - Annotates `conflictData` with `'allowOverride', v_can_override_conflict` so the
--        UI never renders an override action the server will reject.
--      - Uses a bounded 2-iteration lock loop with sorted station IDs when a session
--        transfers stations concurrently (`v_session.station_id <> v_station_id`),
--        eliminating station-to-station lock-order inversion deadlocks.
--      - Preserves `service_role`-only execution grant + PostgREST schema reload.
--   2. Hardens `public.rd_apply_mutation(text, jsonb, text, timestamptz)`:
--      - Explicitly rejects Firebase `anonymous` JWTs and empty `sub` claims.
--      - Acquires sorted `public.stations` `FOR UPDATE` row locks across all involved
--        station IDs (`stationId`, `targetStationId`, `sessions`, `bookings`,
--        `assignments[]`, `groupId`) BEFORE dispatching `rd_edit_session_start_time`,
--        `rd_start_booking_locked_window`, `rd_reschedule_booking_group`, or
--        `rd_apply_mutation_core`.
--      - Preserves all existing `20261212160000` booking duration, food pricing
--        guard, and `allowUnbilledFoodAutoClose` session billing closure checks.
-- ==============================================================================

begin;

create or replace function public.rd_edit_session_start_time(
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
  -- so concurrent station transfers never invert lock order or deadlock.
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
    raise exception 'Cannot edit start time of an inactive session.' using errcode = '22023';
  end if;

  if v_session.is_paused or v_session.status = 'paused' then
    raise exception 'Resume this session before correcting its start time.' using errcode = '22023';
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

  if p_payload ? 'overrideConflict' and jsonb_typeof(p_payload->'overrideConflict') <> 'null' then
    if jsonb_typeof(p_payload->'overrideConflict') = 'boolean' then
      v_override_conflict := (p_payload->>'overrideConflict')::boolean;
    elsif jsonb_typeof(p_payload->'overrideConflict') = 'string' then
      v_override_raw := lower(btrim(p_payload->>'overrideConflict'));
      if v_override_raw = 'true' then
        v_override_conflict := true;
      elsif v_override_raw = 'false' then
        v_override_conflict := false;
      else
        raise exception 'Invalid overrideConflict flag.' using errcode = '22023';
      end if;
    else
      raise exception 'Invalid overrideConflict flag.' using errcode = '22023';
    end if;
  end if;

  v_can_override_conflict := (auth.role() = 'service_role')
    or (public.rd_get_food_menu_role() in ('OWNER', 'ADMIN'));

  if v_override_conflict and not v_can_override_conflict then
    raise exception 'Only authorized Owners or Admins can override a reservation conflict when editing start time.'
      using errcode = '42501';
  end if;

  v_raw_start := coalesce(
    nullif(btrim(p_payload->>'actualStartTime'), ''),
    nullif(btrim(p_payload->>'newStartTime'), '')
  );
  if v_raw_start is null then
    raise exception 'actualStartTime or newStartTime is required.' using errcode = '22023';
  end if;

  begin
    v_corrected_start := v_raw_start::timestamptz;
  exception when others then
    raise exception 'Invalid start time format.' using errcode = '22023';
  end;

  if v_corrected_start is null then
    raise exception 'Invalid start time format.' using errcode = '22023';
  end if;

  if v_corrected_start > v_now then
    raise exception 'Start time cannot be set in the future.' using errcode = '22023';
  end if;

  v_existing_start := coalesce(v_session.actual_start_time, v_session.start_time);
  v_session_day := (v_existing_start at time zone 'Asia/Kolkata')::date;
  v_corrected_day := (v_corrected_start at time zone 'Asia/Kolkata')::date;
  if v_corrected_day <> v_session_day then
    raise exception 'Corrected start time must belong to the same IST operating day (%).', v_session_day using errcode = '22023';
  end if;

  v_open := (v_session_day::timestamp + time '10:00') at time zone 'Asia/Kolkata';
  v_close := (v_session_day::timestamp + time '23:30') at time zone 'Asia/Kolkata';
  if v_corrected_start < v_open or v_corrected_start >= v_close then
    raise exception 'Start time must be within operating hours (10:00 AM to 11:30 PM IST).' using errcode = '22023';
  end if;

  v_previous_actual_start := v_session.actual_start_time;

  if v_session.booking_id is not null then
    perform 1 from public.bookings where id = v_session.booking_id for update;

    update public.sessions
    set actual_start_time = v_corrected_start,
        version = version + 1,
        updated_at = v_now
    where id = v_session.id;

    update public.bookings
    set actual_start_time = v_corrected_start,
        version = version + 1,
        updated_at = v_now
    where id = v_session.booking_id;
  elsif v_session.mode = 'FIXED' then
    if v_session.planned_duration_minutes is null or v_session.planned_duration_minutes <= 0 then
      raise exception 'Fixed session has invalid planned duration.' using errcode = '22023';
    end if;

    v_pause_seconds := greatest(0, coalesce(v_session.total_pause_seconds, 0));
    v_corrected_end := v_corrected_start + make_interval(mins => v_session.planned_duration_minutes, secs => v_pause_seconds);
    if v_corrected_end > v_close then
      raise exception 'Adjusted end time exceeds 11:30 PM closing boundary.' using errcode = '22023';
    end if;

    select * into v_other_booking
    from public.bookings
    where station_id = v_session.station_id
      and status in ('SCHEDULED', 'READY')
      and id is distinct from v_session.booking_id
      and scheduled_start_time < v_corrected_end
      and scheduled_end_time > v_corrected_start
    order by scheduled_start_time asc
    limit 1;

    if found and not v_override_conflict then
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
        greatest(0, floor(extract(epoch from (v_corrected_end - v_other_booking.scheduled_start_time)) / 60)::integer),
        format(
          'Corrected start time overlaps upcoming reservation at %s.',
          to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM')
        )
      ) || jsonb_build_object('allowOverride', v_can_override_conflict);

      v_result := jsonb_build_object(
        'ok', false,
        'conflict', true,
        'message', 'Corrected start time overlaps an upcoming reservation.',
        'conflictData', v_conflict
      );
      perform public.rd_record_mutation_result(
        v_mutation_id, 'SESSION', v_session.id, 'edit_session_start_time',
        p_payload, v_result, v_actor, p_client_timestamp
      );
      return v_result;
    end if;

    update public.sessions
    set actual_start_time = v_corrected_start,
        start_time = v_corrected_start,
        current_end_time = v_corrected_end,
        end_time = v_corrected_end,
        version = version + 1,
        updated_at = v_now
    where id = v_session.id;
  else
    v_corrected_end := null;

    update public.sessions
    set actual_start_time = v_corrected_start,
        start_time = v_corrected_start,
        current_end_time = null,
        end_time = null,
        version = version + 1,
        updated_at = v_now
    where id = v_session.id;
  end if;

  v_result := jsonb_build_object(
    'ok', true,
    'stationId', v_session.station_id,
    'overrideConflict', v_override_conflict,
    'previousActualStartTime', v_previous_actual_start,
    'correctedActualStartTime', v_corrected_start,
    'session', public.rd_session_json(v_session.id)
  );

  if v_session.booking_id is not null then
    v_result := v_result || jsonb_build_object('booking', public.rd_booking_json(v_session.booking_id));
  end if;

  perform public.rd_record_mutation_result(
    v_mutation_id, 'SESSION', v_session.id, 'edit_session_start_time',
    p_payload, v_result, v_actor, p_client_timestamp
  );

  insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
  values (
    'evt_' || replace(gen_random_uuid()::text, '-', ''),
    v_mutation_id,
    'SESSION',
    v_session.id,
    'SESSION_START_TIME_EDITED',
    v_result,
    v_actor
  );

  return v_result;
end;
$$;

revoke all on function public.rd_edit_session_start_time(jsonb, text, timestamptz) from public, anon, authenticated, service_role;
grant execute on function public.rd_edit_session_start_time(jsonb, text, timestamptz) to service_role;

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
