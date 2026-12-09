-- RD DASHBOARD — Production Final Audit & Hardening Migration
-- Migration: 20260920120000_rd_production_final_audit.sql
--
-- Enforces:
-- 1. Fixed durations: 60–300 minutes only (30-minute increments, no 30m session, no >5h)
-- 2. Early manual start: actual start + full duration (preserves booked duration)
-- 3. Late manual start: scheduled end remains strictly authoritative (no free extra playtime)
-- 4. 1-minute internal availability safety buffer on conflict checks (interval '1 minute')
-- 5. 11:30 PM absolute hard close across all session creations, extensions, bookings, and reschedules
-- 6. Session transfers table, RPC, and mutation handling intact

-- 1. Update rd_apply_mutation wrapper
create or replace function public.rd_apply_mutation(
  p_operation text,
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
  v_local_day date := (v_now at time zone 'Asia/Kolkata')::date;
  v_open timestamptz;
  v_close timestamptz;
  v_duration integer;
begin
  if p_operation = 'edit_session_start_time' then
    return public.rd_edit_session_start_time(coalesce(p_payload, '{}'::jsonb), p_mutation_id, p_client_timestamp);
  end if;
  if p_operation = 'start_booking' then
    return public.rd_start_booking_locked_window(coalesce(p_payload, '{}'::jsonb), p_mutation_id, p_client_timestamp);
  end if;
  if p_operation = 'reschedule_booking_group' then
    return public.rd_reschedule_booking_group(coalesce(p_payload, '{}'::jsonb), p_mutation_id, p_client_timestamp);
  end if;

  if p_operation in ('update_booking', 'reschedule_booking', 'transfer_booking')
    and nullif(p_payload->>'durationMinutes', '') is not null then
    v_duration := (p_payload->>'durationMinutes')::integer;
    if v_duration < 60 or v_duration > 300 or mod(v_duration, 30) <> 0 then
      raise exception 'Booking duration must be between 60 minutes and 5 hours in 30-minute increments.';
    end if;
  end if;

  return public.rd_apply_mutation_core(
    p_operation,
    coalesce(p_payload, '{}'::jsonb),
    p_mutation_id,
    p_client_timestamp
  );
end;
$$;

revoke all on function public.rd_apply_mutation(text, jsonb, text, timestamptz) from public;
grant execute on function public.rd_apply_mutation(text, jsonb, text, timestamptz) to authenticated;

-- 2. Update rd_start_booking_locked_window
create or replace function public.rd_start_booking_locked_window(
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
  v_actor text := coalesce(auth.jwt()->>'sub', '');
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
begin
  if not public.is_rd_firebase_staff() or v_actor = '' then
    raise exception 'Authenticated RD Dashboard staff access is required.' using errcode = '42501';
  end if;

  select result into v_existing
  from public.mutation_receipts
  where mutation_id = v_mutation_id and actor_uid = v_actor;
  if found then
    return v_existing;
  end if;

  select * into v_booking from public.bookings where id = p_payload->>'bookingId' for update;
  if not found then raise exception 'Booking not found.'; end if;
  if v_booking.status not in ('SCHEDULED', 'READY') then raise exception 'Cannot start booking with status %.', v_booking.status; end if;

  if v_now < v_open or v_now >= v_close then
    raise exception 'Bookings can only start between 10:00 AM and 11:30 PM.';
  end if;

  select * into v_station from public.stations where id = v_booking.station_id for update;
  if exists (select 1 from public.sessions where station_id = v_station.id and status in ('active', 'paused')) then
    raise exception 'Station % is currently occupied.', v_station.name;
  end if;

  v_duration := coalesce(nullif(p_payload->>'adjustedDurationMinutes', '')::integer, v_booking.duration_minutes);
  if v_duration < 60 or v_duration > 300 or mod(v_duration, 30) <> 0 then
    raise exception 'Booking duration must be between 60 minutes and 5 hours in 30-minute increments.';
  end if;

  -- Early vs Late start authoritative rules (Sections 8 & 28)
  if v_now < v_booking.scheduled_start_time then
    -- Early start: actual start + full duration (preserves booked playtime)
    v_end := v_now + make_interval(mins => v_duration);
  else
    -- On-time or Late start: scheduled end remains strictly authoritative
    v_end := v_booking.scheduled_end_time;
  end if;

  if v_end > v_close then
    raise exception 'Booking end time extends past 11:30 PM closing boundary.';
  end if;

  v_session_id := 'ses_' || replace(gen_random_uuid()::text, '-', '');
  insert into public.sessions (
    id, station_id, setup_type_id, setup_title, platform, tier, player_count, initial_player_count,
    mode, planned_duration_minutes, start_time, end_time, actual_start_time, current_end_time,
    customer_name, customer_phone, booking_id, group_id, start_method
  ) values (
    v_session_id, v_booking.station_id, v_booking.setup_type_id, v_booking.setup_title, v_booking.platform, v_station.tier, v_booking.player_count, v_booking.player_count,
    'FIXED', v_duration, v_booking.scheduled_start_time, v_end, v_now, v_end,
    v_booking.customer_name, v_booking.customer_phone, v_booking.id, v_booking.group_id, 'MANUAL'
  );

  update public.bookings
  set status = 'ACTIVE', session_id = v_session_id, actual_start_time = v_now, start_method = 'MANUAL', version = version + 1
  where id = v_booking.id;

  v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session_id), 'booking', public.rd_booking_json(v_booking.id));
  perform public.rd_record_mutation_result(v_mutation_id, 'BOOKING', v_booking.id, 'start_booking', p_payload, v_result, v_actor, p_client_timestamp);
  insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
  values ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'BOOKING', v_booking.id, 'SESSION_STARTED', v_result, v_actor);

  return v_result;
end;
$$;

revoke all on function public.rd_start_booking_locked_window(jsonb, text, timestamptz) from public;
grant execute on function public.rd_start_booking_locked_window(jsonb, text, timestamptz) to authenticated;

-- 3. Update rd_apply_mutation_core
create or replace function public.rd_apply_mutation_core(
  p_operation text,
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
  v_actor text := coalesce(auth.jwt()->>'sub', '');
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
begin
  if not public.is_rd_firebase_staff() or v_actor = '' then
    raise exception 'Authenticated RD Dashboard staff access is required.' using errcode = '42501';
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

  if p_operation = 'create_session' then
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

    -- Strict duration rule: 60-300 minutes, 30m increments (no 30m session, no >5h)
    if v_mode = 'FIXED' and (v_duration < 60 or v_duration > 300 or mod(v_duration, 30) <> 0) then
      raise exception 'Initial session duration must be between 60 minutes and 5 hours in 30-minute increments.';
    end if;

    v_start := v_now;
    v_close := (((v_start at time zone 'Asia/Kolkata')::date)::timestamp + time '23:30') at time zone 'Asia/Kolkata';
    if v_start < (((v_start at time zone 'Asia/Kolkata')::date)::timestamp + time '10:00') at time zone 'Asia/Kolkata' then
      raise exception 'Session cannot start before operating hours (10:00 AM).';
    end if;
    if v_start >= v_close then raise exception 'Session cannot start at or after closing time (11:30 PM).'; end if;
    v_end := case when v_mode = 'FIXED' then v_start + make_interval(mins => v_duration) else null end;
    if v_end is not null and v_end > v_close then raise exception 'Session cannot extend beyond closing time (11:30 PM).'; end if;

    -- Conflict check with 1-minute internal safety buffer
    if v_end is not null and not coalesce((p_payload->>'overrideConflict')::boolean, false) then
      select * into v_other_booking from public.bookings
      where station_id = v_station.id
        and status in ('SCHEDULED', 'READY')
        and id is distinct from nullif(p_payload->>'bookingId', '')
        and scheduled_start_time < (v_end + interval '1 minute')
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

    v_session_id := 'ses_' || replace(gen_random_uuid()::text, '-', '');
    v_customer_name := coalesce(nullif(btrim(p_payload->>'customerName'), ''), 'Customer');
    v_customer_phone := nullif(btrim(p_payload->>'customerPhone'), '');
    insert into public.sessions (
      id, station_id, setup_type_id, setup_title, platform, tier, player_count, initial_player_count,
      mode, planned_duration_minutes, start_time, end_time, actual_start_time, current_end_time,
      customer_name, customer_phone, booking_id, group_id, start_method
    ) values (
      v_session_id, v_station.id, v_setup.id, v_setup.title, v_setup.platform, v_station.tier, v_player_count, v_player_count,
      v_mode, v_duration, v_start, v_end, v_start, v_end,
      v_customer_name, v_customer_phone, nullif(p_payload->>'bookingId', ''), nullif(p_payload->>'groupId', ''), 'MANUAL'
    );
    if nullif(p_payload->>'bookingId', '') is not null then
      update public.bookings set status = 'ACTIVE', session_id = v_session_id, actual_start_time = v_start, start_method = 'MANUAL', version = version + 1 where id = p_payload->>'bookingId';
    end if;
    v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session_id));
    v_event_type := 'SESSION_STARTED';

  elsif p_operation = 'pause_session' then
    select * into v_session from public.sessions where id = p_payload->>'sessionId' for update;
    if not found then raise exception 'Session not found.'; end if;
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

    -- Conflict check with 1-minute internal safety buffer
    if not coalesce((p_payload->>'overrideConflict')::boolean, false) then
      select * into v_other_booking from public.bookings
      where station_id = v_session.station_id
        and status in ('SCHEDULED', 'READY')
        and id is distinct from v_session.booking_id
        and scheduled_start_time < (v_end + interval '1 minute')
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

  elsif p_operation = 'change_player_count' then
    select * into v_session from public.sessions where id = p_payload->>'sessionId' for update;
    if not found then raise exception 'Session not found.'; end if;
    if v_session.status not in ('active', 'paused') then raise exception 'Cannot change player count of inactive session.'; end if;
    select * into v_setup from public.setup_types where id = v_session.setup_type_id;
    v_new_count := (p_payload->>'newPlayerCount')::integer;
    if not (v_new_count = any(v_setup.allowed_player_counts)) then raise exception 'Player count % not supported for this setup.', v_new_count; end if;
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

    -- Conflict check with 1-minute internal safety buffer
    if v_session.mode = 'FIXED' and v_session.current_end_time is not null and not coalesce((p_payload->>'overrideConflict')::boolean, false) then
      select * into v_other_booking from public.bookings
      where station_id = v_station.id
        and status in ('SCHEDULED', 'READY')
        and id is distinct from v_session.booking_id
        and scheduled_start_time < (v_session.current_end_time + interval '1 minute')
      order by scheduled_start_time asc limit 1;
      if found then
        v_conflict := public.rd_conflict_json(v_station.id, 'TRANSFER_VS_BOOKING',
          jsonb_build_object('id', v_session.id, 'type', 'SESSION', 'name', v_session.customer_name, 'stationId', v_station.id, 'stationName', v_station.name, 'startTime', v_session.actual_start_time, 'endTime', v_session.current_end_time, 'playerCount', v_session.player_count, 'status', 'active'),
          jsonb_build_object('id', v_other_booking.id, 'type', 'BOOKING', 'name', v_other_booking.customer_name, 'stationId', v_station.id, 'stationName', v_station.name, 'startTime', v_other_booking.scheduled_start_time, 'endTime', v_other_booking.scheduled_end_time, 'playerCount', v_other_booking.player_count, 'status', v_other_booking.status),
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
    select * into v_session from public.sessions where id = p_payload->>'sessionId' for update;
    if not found then raise exception 'Session not found.'; end if;
    if v_session.status <> 'completed' then
      if v_session.is_paused and v_session.current_pause_start is not null then
        v_pause_seconds := greatest(0, round(extract(epoch from (v_now - v_session.current_pause_start)))::integer);
        update public.session_pause_intervals set resumed_at = v_now, duration_seconds = v_pause_seconds where session_id = v_session.id and resumed_at is null;
        update public.sessions set total_pause_seconds = total_pause_seconds + v_pause_seconds where id = v_session.id;
      end if;
      update public.sessions set status = 'completed', is_paused = false, current_pause_start = null, final_end_time = v_now, completed_at = v_now, version = version + 1 where id = v_session.id;
      if v_session.booking_id is not null then update public.bookings set status = 'COMPLETED', version = version + 1 where id = v_session.booking_id; end if;
      v_event_type := 'SESSION_ENDED';
    end if;
    v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));

  elsif p_operation = 'create_booking' then
    v_target_station_id := nullif(p_payload->>'stationId', '');
    if v_target_station_id is null then raise exception 'stationId is required.'; end if;
    select * into v_station from public.stations where id = v_target_station_id for update;
    if not found then raise exception 'Station not found.'; end if;
    select * into v_setup from public.setup_types where id = v_station.setup_type_id;
    v_player_count := greatest(1, coalesce((p_payload->>'playerCount')::integer, 1));
    if not (v_player_count = any(v_setup.allowed_player_counts)) then raise exception 'Player count exceeds setup capacity.'; end if;

    v_start := (p_payload->>'scheduledStartTime')::timestamptz;
    v_duration := (p_payload->>'durationMinutes')::integer;
    -- Strict duration rule: 60-300 minutes, 30m increments (no 30m session, no >5h)
    if v_duration < 60 or v_duration > 300 or mod(v_duration, 30) <> 0 then
      raise exception 'Booking duration must be between 60 minutes and 5 hours in 30-minute increments.';
    end if;

    v_end := v_start + make_interval(mins => v_duration);
    v_close := (((v_start at time zone 'Asia/Kolkata')::date)::timestamp + time '23:30') at time zone 'Asia/Kolkata';
    if v_start < (((v_start at time zone 'Asia/Kolkata')::date)::timestamp + time '10:00') at time zone 'Asia/Kolkata' or v_end > v_close then
      raise exception 'Booking must fit within 10:00 AM to 11:30 PM operating hours.';
    end if;

    -- Conflict check with 1-minute internal safety buffer
    select * into v_other_booking from public.bookings
    where station_id = v_station.id
      and status in ('SCHEDULED', 'READY', 'ACTIVE')
      and scheduled_start_time < (v_end + interval '1 minute')
      and scheduled_end_time > (v_start - interval '1 minute')
    order by scheduled_start_time asc limit 1;

    if found and not coalesce((p_payload->>'allowConflict')::boolean, false) then
      v_conflict := public.rd_conflict_json(v_station.id, 'BOOKING_VS_BOOKING',
        jsonb_build_object('id', 'pending', 'type', 'BOOKING', 'name', coalesce(nullif(p_payload->>'customerName', ''), 'Customer'), 'stationId', v_station.id, 'stationName', v_station.name, 'startTime', v_start, 'endTime', v_end, 'playerCount', v_player_count, 'status', 'SCHEDULED'),
        jsonb_build_object('id', v_other_booking.id, 'type', 'BOOKING', 'name', v_other_booking.customer_name, 'stationId', v_station.id, 'stationName', v_station.name, 'startTime', v_other_booking.scheduled_start_time, 'endTime', v_other_booking.scheduled_end_time, 'playerCount', v_other_booking.player_count, 'status', v_other_booking.status),
        greatest(0, floor(extract(epoch from least(v_end, v_other_booking.scheduled_end_time) - greatest(v_start, v_other_booking.scheduled_start_time)) / 60)::integer), 'Booking overlaps an existing reservation.');
      insert into public.sync_conflicts (entity_type, entity_id, conflict_type, local_payload, authoritative_payload) values ('BOOKING', null, 'BOOKING_VS_BOOKING', p_payload, public.rd_booking_json(v_other_booking.id));
      v_result := jsonb_build_object('ok', false, 'conflict', true, 'message', 'Booking overlaps an existing reservation.', 'conflictData', v_conflict);
      perform public.rd_record_mutation_result(v_mutation_id, 'BOOKING', null, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
      insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid) values ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'BOOKING', coalesce(nullif(p_payload->>'stationId', ''), 'pending'), 'CONFLICT_CREATED', v_result, v_actor);
      return v_result;
    end if;

    v_booking_id := 'bok_' || replace(gen_random_uuid()::text, '-', '');
    insert into public.bookings (
      id, station_id, setup_type_id, setup_title, platform, tier, player_count,
      scheduled_date, scheduled_start_time, scheduled_end_time, duration_minutes,
      customer_name, customer_phone, group_id, group_name, start_method
    ) values (
      v_booking_id, v_station.id, v_setup.id, v_setup.title, v_setup.platform, v_station.tier, v_player_count,
      ((v_start at time zone 'Asia/Kolkata')::date), v_start, v_end, v_duration,
      coalesce(nullif(btrim(p_payload->>'customerName'), ''), 'Customer'), nullif(btrim(p_payload->>'customerPhone'), ''),
      nullif(p_payload->>'groupId', ''), nullif(p_payload->>'groupName', ''), 'MANUAL'
    );
    v_result := jsonb_build_object('ok', true, 'booking', public.rd_booking_json(v_booking_id));
    v_event_type := 'BOOKING_CREATED';

  elsif p_operation = 'update_booking' then
    select * into v_booking from public.bookings where id = p_payload->>'bookingId' for update;
    if not found then raise exception 'Booking not found.'; end if;
    if v_booking.status not in ('SCHEDULED', 'READY') then raise exception 'Cannot modify booking with status %.', v_booking.status; end if;
    v_station := (select s from public.stations s where s.id = coalesce(nullif(p_payload->>'stationId', ''), v_booking.station_id));
    select * into v_setup from public.setup_types where id = v_station.setup_type_id;
    v_player_count := greatest(1, coalesce((p_payload->>'playerCount')::integer, v_booking.player_count));
    if not (v_player_count = any(v_setup.allowed_player_counts)) then raise exception 'Player count exceeds setup capacity.'; end if;

    v_start := coalesce((p_payload->>'scheduledStartTime')::timestamptz, v_booking.scheduled_start_time);
    v_duration := coalesce((p_payload->>'durationMinutes')::integer, v_booking.duration_minutes);
    -- Strict duration rule: 60-300 minutes, 30m increments
    if v_duration < 60 or v_duration > 300 or mod(v_duration, 30) <> 0 then
      raise exception 'Booking duration must be between 60 minutes and 5 hours in 30-minute increments.';
    end if;

    v_end := v_start + make_interval(mins => v_duration);
    v_close := (((v_start at time zone 'Asia/Kolkata')::date)::timestamp + time '23:30') at time zone 'Asia/Kolkata';
    if v_start < (((v_start at time zone 'Asia/Kolkata')::date)::timestamp + time '10:00') at time zone 'Asia/Kolkata' or v_end > v_close then
      raise exception 'Booking must fit within 10:00 AM to 11:30 PM operating hours.';
    end if;

    -- Conflict check with 1-minute internal safety buffer
    select * into v_other_booking from public.bookings
    where station_id = v_station.id
      and id <> v_booking.id
      and status in ('SCHEDULED', 'READY', 'ACTIVE')
      and scheduled_start_time < (v_end + interval '1 minute')
      and scheduled_end_time > (v_start - interval '1 minute')
    order by scheduled_start_time asc limit 1;

    if found and not coalesce((p_payload->>'allowConflict')::boolean, false) then
      v_conflict := public.rd_conflict_json(v_station.id, 'BOOKING_VS_BOOKING',
        jsonb_build_object('id', v_booking.id, 'type', 'BOOKING', 'name', coalesce(nullif(p_payload->>'customerName', ''), v_booking.customer_name), 'stationId', v_station.id, 'stationName', v_station.name, 'startTime', v_start, 'endTime', v_end, 'playerCount', v_player_count, 'status', v_booking.status),
        jsonb_build_object('id', v_other_booking.id, 'type', 'BOOKING', 'name', v_other_booking.customer_name, 'stationId', v_station.id, 'stationName', v_station.name, 'startTime', v_other_booking.scheduled_start_time, 'endTime', v_other_booking.scheduled_end_time, 'playerCount', v_other_booking.player_count, 'status', v_other_booking.status),
        greatest(0, floor(extract(epoch from least(v_end, v_other_booking.scheduled_end_time) - greatest(v_start, v_other_booking.scheduled_start_time)) / 60)::integer), 'Booking overlaps an existing reservation.');
      insert into public.sync_conflicts (entity_type, entity_id, conflict_type, local_payload, authoritative_payload) values ('BOOKING', v_booking.id, 'BOOKING_VS_BOOKING', p_payload, public.rd_booking_json(v_other_booking.id));
      v_result := jsonb_build_object('ok', false, 'conflict', true, 'message', 'Booking overlaps an existing reservation.', 'conflictData', v_conflict);
      perform public.rd_record_mutation_result(v_mutation_id, 'BOOKING', v_booking.id, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
      insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid) values ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'BOOKING', v_booking.id, 'CONFLICT_CREATED', v_result, v_actor);
      return v_result;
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
      customer_phone = coalesce(nullif(btrim(p_payload->>'customerPhone'), ''), customer_phone),
      version = version + 1
    where id = v_booking.id;
    v_result := jsonb_build_object('ok', true, 'booking', public.rd_booking_json(v_booking.id));
    v_event_type := 'BOOKING_UPDATED';

  elsif p_operation = 'cancel_booking' then
    select * into v_booking from public.bookings where id = p_payload->>'bookingId' for update;
    if not found then raise exception 'Booking not found.'; end if;
    if v_booking.status in ('ACTIVE', 'COMPLETED') then raise exception 'Cannot cancel booking in status %.', v_booking.status; end if;
    update public.bookings set status = 'CANCELLED', version = version + 1 where id = v_booking.id;
    v_result := jsonb_build_object('ok', true, 'booking', public.rd_booking_json(v_booking.id));
    v_event_type := 'BOOKING_CANCELLED';

  else
    raise exception 'Unsupported operation %.', p_operation;
  end if;

  perform public.rd_record_mutation_result(v_mutation_id,
    case when p_operation like '%session%' then 'SESSION' else 'BOOKING' end,
    coalesce(v_session_id, v_booking_id, p_payload->>'sessionId', p_payload->>'bookingId'),
    p_operation, p_payload, v_result, v_actor, p_client_timestamp);

  if v_event_type is not null then
    insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
    values ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id,
      case when p_operation like '%session%' then 'SESSION' else 'BOOKING' end,
      coalesce(v_session_id, v_booking_id, p_payload->>'sessionId', p_payload->>'bookingId'),
      v_event_type, v_result, v_actor);
  end if;

  return v_result;
end;
$$;

revoke all on function public.rd_apply_mutation_core(text, jsonb, text, timestamptz) from public;
grant execute on function public.rd_apply_mutation_core(text, jsonb, text, timestamptz) to authenticated;
