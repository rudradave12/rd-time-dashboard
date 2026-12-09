-- RD DASHBOARD — Hard Close 11:30 PM IST Boundary Migration
-- Migration: 20260918220000_rd_hard_close_1130_boundary.sql
--
-- Business Rules Enforced:
-- 1. Shop opens at 10:00 AM IST and hard-closes at 11:30 PM IST (23:30:00).
-- 2. No session or booking can start or extend past 11:30 PM IST.
-- 3. Closing boundary is strictly 23:30:00 Asia/Kolkata, NEVER 12:00 AM Midnight.
-- 4. Server-side authoritative validation in rd_apply_mutation_core, rd_apply_mutation,
--    rd_edit_session_start_time, rd_start_booking_locked_window, rd_reschedule_booking_group,
--    and rd_auto_start_due_bookings.

begin;

-- ===========================================================================
-- 1. Update rd_apply_mutation wrapper
-- ===========================================================================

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

  if p_operation = 'start_booking' then
    v_open := (v_local_day::timestamp + time '10:00') at time zone 'Asia/Kolkata';
    v_close := (v_local_day::timestamp + time '23:30') at time zone 'Asia/Kolkata';
    if v_now < v_open or v_now >= v_close then
      raise exception 'A booking can only start between 10:00 AM and 11:30 PM.';
    end if;
  end if;

  if p_operation in ('update_booking', 'reschedule_booking', 'transfer_booking')
    and nullif(p_payload->>'durationMinutes', '') is not null then
    v_duration := (p_payload->>'durationMinutes')::integer;
    if v_duration < 30 or v_duration > 600 or mod(v_duration, 30) <> 0 then
      raise exception 'Booking duration must be 30-minute increments up to 10 hours.';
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

-- ===========================================================================
-- 2. Update rd_apply_mutation_core to strictly enforce 11:30 PM
-- ===========================================================================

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
    if v_mode = 'FIXED' and (v_duration < 30 or v_duration > 600 or mod(v_duration, 30) <> 0) then
      raise exception 'Initial session duration must be between 30 minutes and 10 hours in 30-minute increments.';
    end if;
    v_start := v_now;
    v_close := (((v_start at time zone 'Asia/Kolkata')::date)::timestamp + time '23:30') at time zone 'Asia/Kolkata';
    if v_start < (((v_start at time zone 'Asia/Kolkata')::date)::timestamp + time '10:00') at time zone 'Asia/Kolkata' then
      raise exception 'Session cannot start before operating hours (10:00 AM).';
    end if;
    if v_start >= v_close then raise exception 'Session cannot start at or after closing time (11:30 PM).'; end if;
    v_end := case when v_mode = 'FIXED' then v_start + make_interval(mins => v_duration) else null end;
    if v_end is not null and v_end > v_close then raise exception 'Session cannot extend beyond closing time (11:30 PM).'; end if;
    if v_end is not null and not coalesce((p_payload->>'overrideConflict')::boolean, false) then
      select * into v_other_booking from public.bookings
      where station_id = v_station.id
        and status in ('SCHEDULED', 'READY')
        and id is distinct from nullif(p_payload->>'bookingId', '')
        and scheduled_start_time < v_end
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
    v_end := v_session.current_end_time + make_interval(mins => v_added_minutes);
    v_close := (((v_session.actual_start_time at time zone 'Asia/Kolkata')::date)::timestamp + time '23:30') at time zone 'Asia/Kolkata';
    if v_end > v_close then raise exception 'Extension cannot extend session beyond closing time (11:30 PM).'; end if;
    if not coalesce((p_payload->>'overrideConflict')::boolean, false) then
      select * into v_other_booking from public.bookings where station_id = v_session.station_id and status in ('SCHEDULED', 'READY') and id is distinct from v_session.booking_id and scheduled_start_time < v_end order by scheduled_start_time asc limit 1;
      if found then
        v_conflict := public.rd_conflict_json(v_session.station_id, 'EXTENSION_VS_BOOKING',
          jsonb_build_object('id', v_session.id, 'type', 'SESSION', 'name', v_session.customer_name, 'stationId', v_session.station_id, 'stationName', (select name from public.stations where id = v_session.station_id), 'startTime', v_session.actual_start_time, 'endTime', v_end, 'playerCount', v_session.player_count, 'status', v_session.status),
          jsonb_build_object('id', v_other_booking.id, 'type', 'BOOKING', 'name', v_other_booking.customer_name, 'stationId', v_other_booking.station_id, 'stationName', (select name from public.stations where id = v_other_booking.station_id), 'startTime', v_other_booking.scheduled_start_time, 'endTime', v_other_booking.scheduled_end_time, 'playerCount', v_other_booking.player_count, 'status', v_other_booking.status),
          greatest(0, floor(extract(epoch from (v_end - v_other_booking.scheduled_start_time)) / 60)::integer),
          'The extension overlaps an upcoming booking.'
        );
        insert into public.sync_conflicts (entity_type, entity_id, conflict_type, local_payload, authoritative_payload)
        values ('SESSION', v_session.id, 'EXTENSION_VS_BOOKING', p_payload, public.rd_booking_json(v_other_booking.id));
        v_result := jsonb_build_object('ok', false, 'conflict', true, 'message', 'Extension overlaps an upcoming booking.', 'conflictData', v_conflict);
        perform public.rd_record_mutation_result(v_mutation_id, 'SESSION', v_session.id, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
        insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
        values ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'SESSION', v_session.id, 'CONFLICT_CREATED', v_result, v_actor);
        return v_result;
      end if;
    end if;
    insert into public.session_extensions (id, session_id, added_minutes) values ('ext_' || replace(gen_random_uuid()::text, '-', ''), v_session.id, v_added_minutes);
    update public.sessions set current_end_time = v_end, end_time = v_end, planned_duration_minutes = planned_duration_minutes + v_added_minutes, version = version + 1 where id = v_session.id;
    v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));
    v_event_type := 'SESSION_EXTENDED';

  elsif p_operation = 'change_players' then
    select * into v_session from public.sessions where id = p_payload->>'sessionId' for update;
    if not found then raise exception 'Session not found.'; end if;
    select * into v_setup from public.setup_types where id = v_session.setup_type_id;
    v_new_count := v_session.player_count + (p_payload->>'delta')::integer;
    if v_new_count < 1 or not v_new_count = any(v_setup.allowed_player_counts) then
      raise exception 'Player count is outside the allowed capacity for this setup.';
    end if;
    insert into public.session_player_changes (id, session_id, delta, new_player_count, changed_at)
    values ('spc_' || replace(gen_random_uuid()::text, '-', ''), v_session.id, v_new_count - v_session.player_count, v_new_count, v_now);
    update public.sessions set player_count = v_new_count, version = version + 1 where id = v_session.id;
    v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));
    v_event_type := 'PLAYER_COUNT_CHANGED';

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
    if v_duration < 30 or v_duration > 600 or mod(v_duration, 30) <> 0 then raise exception 'Booking duration must be 30-minute increments up to 10 hours.'; end if;
    v_end := v_start + make_interval(mins => v_duration);
    v_close := (((v_start at time zone 'Asia/Kolkata')::date)::timestamp + time '23:30') at time zone 'Asia/Kolkata';
    if v_start < (((v_start at time zone 'Asia/Kolkata')::date)::timestamp + time '10:00') at time zone 'Asia/Kolkata' or v_end > v_close then
      raise exception 'Booking must fit within 10:00 AM to 11:30 PM operating hours.';
    end if;
    select * into v_other_booking from public.bookings where station_id = v_station.id and status in ('SCHEDULED', 'READY', 'ACTIVE') and scheduled_start_time < v_end and scheduled_end_time > v_start order by scheduled_start_time asc limit 1;
    if found and not coalesce((p_payload->>'allowConflict')::boolean, false) then
      v_conflict := public.rd_conflict_json(v_station.id, 'BOOKING_VS_BOOKING',
        jsonb_build_object('id', 'pending', 'type', 'BOOKING', 'name', coalesce(nullif(p_payload->>'customerName', ''), 'Customer'), 'stationId', v_station.id, 'stationName', v_station.name, 'startTime', v_start, 'endTime', v_end, 'playerCount', v_player_count, 'status', 'SCHEDULED'),
        jsonb_build_object('id', v_other_booking.id, 'type', 'BOOKING', 'name', v_other_booking.customer_name, 'stationId', v_station.id, 'stationName', v_station.name, 'startTime', v_other_booking.scheduled_start_time, 'endTime', v_other_booking.scheduled_end_time, 'playerCount', v_other_booking.player_count, 'status', v_other_booking.status),
        greatest(0, floor(extract(epoch from least(v_end, v_other_booking.scheduled_end_time) - greatest(v_start, v_other_booking.scheduled_start_time)) / 60)::integer), 'Booking overlaps an existing reservation.');
      insert into public.sync_conflicts (entity_type, entity_id, conflict_type, local_payload, authoritative_payload) values ('BOOKING', null, 'BOOKING_VS_BOOKING', p_payload, public.rd_booking_json(v_other_booking.id));
      v_result := jsonb_build_object('ok', false, 'conflict', true, 'message', 'Booking overlaps an existing reservation.', 'conflictData', v_conflict);
      perform public.rd_record_mutation_result(v_mutation_id, 'BOOKING', null, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
      insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
      values ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'BOOKING', coalesce(nullif(p_payload->>'stationId', ''), 'pending'), 'CONFLICT_CREATED', v_result, v_actor);
      return v_result;
    end if;
    v_group_id := nullif(p_payload->>'groupId', '');
    if v_group_id is not null then
      insert into public.booking_groups (id, name, customer_name, customer_phone)
      values (
        v_group_id,
        coalesce(nullif(btrim(p_payload->>'groupName'), ''), nullif(btrim(p_payload->>'customerName'), ''), 'Customer'),
        coalesce(nullif(btrim(p_payload->>'customerName'), ''), 'Customer'),
        nullif(btrim(p_payload->>'customerPhone'), '')
      ) on conflict (id) do nothing;
    end if;
    v_booking_id := 'bk_' || replace(gen_random_uuid()::text, '-', '');
    insert into public.bookings (
      id, group_id, group_name, station_id, setup_type_id, setup_title, platform, player_count,
      customer_name, customer_phone, mode, scheduled_date, scheduled_start_time, scheduled_end_time, duration_minutes, status
    ) values (
      v_booking_id, v_group_id, case when v_group_id is null then null else coalesce(nullif(btrim(p_payload->>'groupName'), ''), nullif(btrim(p_payload->>'customerName'), ''), 'Customer') end, v_station.id, v_setup.id, v_setup.title, v_setup.platform, v_player_count,
      coalesce(nullif(btrim(p_payload->>'customerName'), ''), 'Customer'), nullif(btrim(p_payload->>'customerPhone'), ''), 'FIXED',
      (v_start at time zone 'Asia/Kolkata')::date, v_start, v_end, v_duration, 'SCHEDULED'
    );
    v_result := jsonb_build_object('ok', true, 'booking', public.rd_booking_json(v_booking_id));
    v_event_type := 'BOOKING_CREATED';

  elsif p_operation in ('update_booking', 'reschedule_booking', 'transfer_booking') then
    v_booking_id := p_payload->>'bookingId';
    select * into v_booking from public.bookings where id = v_booking_id for update;
    if not found then raise exception 'Booking not found.'; end if;
    if v_booking.status in ('COMPLETED', 'CANCELLED') then raise exception 'Completed or cancelled bookings cannot be changed.'; end if;
    v_target_station_id := coalesce(nullif(p_payload->>'stationId', ''), nullif(p_payload->>'targetStationId', ''), v_booking.station_id);
    select * into v_station from public.stations where id = v_target_station_id for update;
    if not found then raise exception 'Target station not found.'; end if;
    select * into v_setup from public.setup_types where id = v_station.setup_type_id;
    v_start := coalesce(nullif(p_payload->>'scheduledStartTime', '')::timestamptz, v_booking.scheduled_start_time);
    v_duration := coalesce(nullif(p_payload->>'durationMinutes', '')::integer, v_booking.duration_minutes);
    v_end := v_start + make_interval(mins => v_duration);
    v_player_count := coalesce(nullif(p_payload->>'playerCount', '')::integer, v_booking.player_count);
    if not (v_player_count = any(v_setup.allowed_player_counts)) then raise exception 'Player count exceeds setup capacity.'; end if;
    v_close := (((v_start at time zone 'Asia/Kolkata')::date)::timestamp + time '23:30') at time zone 'Asia/Kolkata';
    if v_start < (((v_start at time zone 'Asia/Kolkata')::date)::timestamp + time '10:00') at time zone 'Asia/Kolkata' or v_end > v_close then
      raise exception 'Booking must fit within operating hours (10:00 AM to 11:30 PM).';
    end if;
    if not coalesce((p_payload->>'overrideConflict')::boolean, false) then
      select * into v_other_booking from public.bookings where station_id = v_station.id and id <> v_booking.id and status in ('SCHEDULED', 'READY', 'ACTIVE') and scheduled_start_time < v_end and scheduled_end_time > v_start order by scheduled_start_time asc limit 1;
      if found then
        insert into public.sync_conflicts (entity_type, entity_id, conflict_type, local_payload, authoritative_payload) values ('BOOKING', v_booking.id, 'BOOKING_VS_BOOKING', p_payload, public.rd_booking_json(v_other_booking.id));
        v_result := jsonb_build_object('ok', false, 'conflict', true, 'message', 'Booking overlaps an existing reservation.', 'conflictData', public.rd_conflict_json(v_station.id, 'BOOKING_VS_BOOKING', public.rd_booking_json(v_booking.id), public.rd_booking_json(v_other_booking.id), 0, 'Booking overlaps an existing reservation.'));
        perform public.rd_record_mutation_result(v_mutation_id, 'BOOKING', v_booking.id, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
        insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
        values ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'BOOKING', v_booking.id, 'CONFLICT_CREATED', v_result, v_actor);
        return v_result;
      end if;
    end if;
    update public.bookings set
      station_id = v_station.id, setup_type_id = v_setup.id, setup_title = v_setup.title, platform = v_setup.platform,
      player_count = v_player_count, customer_name = coalesce(nullif(btrim(p_payload->>'customerName'), ''), v_booking.customer_name),
      customer_phone = coalesce(nullif(btrim(p_payload->>'customerPhone'), ''), v_booking.customer_phone),
      scheduled_date = (v_start at time zone 'Asia/Kolkata')::date, scheduled_start_time = v_start, scheduled_end_time = v_end,
      duration_minutes = v_duration, version = version + 1
    where id = v_booking.id;
    v_result := jsonb_build_object('ok', true, 'booking', public.rd_booking_json(v_booking.id));
    v_event_type := case when p_operation = 'transfer_booking' then 'BOOKING_TRANSFERRED' when p_operation = 'reschedule_booking' then 'BOOKING_RESCHEDULED' else 'BOOKING_UPDATED' end;

  elsif p_operation = 'cancel_booking' then
    select * into v_booking from public.bookings where id = p_payload->>'bookingId' for update;
    if not found then raise exception 'Booking not found.'; end if;
    update public.bookings set status = 'CANCELLED', cancelled_at = v_now, version = version + 1 where id = v_booking.id;
    v_result := jsonb_build_object('ok', true, 'booking', public.rd_booking_json(v_booking.id));
    v_event_type := 'BOOKING_CANCELLED';

  elsif p_operation = 'start_booking' then
    select * into v_booking from public.bookings where id = p_payload->>'bookingId' for update;
    if not found then raise exception 'Booking not found.'; end if;
    if v_booking.status not in ('SCHEDULED', 'READY') then raise exception 'Cannot start booking with status %.', v_booking.status; end if;
    select * into v_station from public.stations where id = v_booking.station_id for update;
    if exists (select 1 from public.sessions where station_id = v_station.id and status in ('active', 'paused')) then raise exception 'Station % is currently occupied.', v_station.name; end if;
    v_duration := coalesce(nullif(p_payload->>'adjustedDurationMinutes', '')::integer, v_booking.duration_minutes);
    if v_duration < 30 or v_duration > 600 or mod(v_duration, 30) <> 0 then raise exception 'Adjusted duration must use 30-minute increments.'; end if;
    v_end := v_now + make_interval(mins => v_duration);
    v_close := (((v_now at time zone 'Asia/Kolkata')::date)::timestamp + time '23:30') at time zone 'Asia/Kolkata';
    if v_end > v_close then raise exception 'Starting this booking now would extend beyond closing time (11:30 PM).'; end if;
    if not coalesce((p_payload->>'overrideConflict')::boolean, false) then
      select * into v_other_booking from public.bookings where station_id = v_booking.station_id and id <> v_booking.id and status in ('SCHEDULED', 'READY') and scheduled_start_time < v_end order by scheduled_start_time asc limit 1;
      if found then
        v_conflict := public.rd_conflict_json(v_booking.station_id, 'LATE_START_VS_BOOKING', public.rd_booking_json(v_booking.id), public.rd_booking_json(v_other_booking.id), greatest(0, floor(extract(epoch from (v_end - v_other_booking.scheduled_start_time)) / 60)::integer), 'Starting now overlaps the next reservation.');
        insert into public.sync_conflicts (entity_type, entity_id, conflict_type, local_payload, authoritative_payload) values ('BOOKING', v_booking.id, 'LATE_START_VS_BOOKING', p_payload, public.rd_booking_json(v_other_booking.id));
        v_result := jsonb_build_object('ok', false, 'conflict', true, 'message', 'Starting now overlaps the next reservation.', 'conflictData', v_conflict);
        perform public.rd_record_mutation_result(v_mutation_id, 'BOOKING', v_booking.id, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
        insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
        values ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'BOOKING', v_booking.id, 'CONFLICT_CREATED', v_result, v_actor);
        return v_result;
      end if;
    end if;
    v_session_id := 'ses_' || replace(gen_random_uuid()::text, '-', '');
    insert into public.sessions (
      id, station_id, setup_type_id, setup_title, platform, tier, player_count, initial_player_count,
      mode, planned_duration_minutes, start_time, end_time, actual_start_time, current_end_time,
      customer_name, customer_phone, booking_id, group_id, start_method
    ) values (
      v_session_id, v_booking.station_id, v_booking.setup_type_id, v_booking.setup_title, v_booking.platform, v_station.tier, v_booking.player_count, v_booking.player_count,
      'FIXED', v_duration, v_booking.scheduled_start_time, v_end, v_now, v_end,
      v_booking.customer_name, v_booking.customer_phone, v_booking.id, v_booking.group_id,
      case when upper(coalesce(p_payload->>'startMethod', 'MANUAL')) = 'AUTO' then 'AUTO' else 'MANUAL' end
    );
    update public.bookings set status = 'ACTIVE', session_id = v_session_id, actual_start_time = v_now, start_method = case when upper(coalesce(p_payload->>'startMethod', 'MANUAL')) = 'AUTO' then 'AUTO' else 'MANUAL' end, version = version + 1 where id = v_booking.id;
    v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session_id), 'booking', public.rd_booking_json(v_booking.id));
    v_event_type := case when upper(coalesce(p_payload->>'startMethod', 'MANUAL')) = 'AUTO'
      then 'SESSION_AUTO_STARTED' else 'SESSION_STARTED' end;

  elsif p_operation = 'save_display_profile' then
    insert into public.display_profiles (id, name, selected_station_ids, show_upcoming, layout_mode)
    values (
      coalesce(nullif(p_payload->>'id', ''), 'default'),
      coalesce(nullif(btrim(p_payload->>'name'), ''), 'Main Reception Display'),
      coalesce(array(select jsonb_array_elements_text(coalesce(p_payload->'selectedStationIds', '[]'::jsonb))), '{}'::text[]),
      coalesce((p_payload->>'showUpcoming')::boolean, false),
      case when p_payload->>'layoutMode' in ('board', 'compact', 'focus') then p_payload->>'layoutMode' else 'board' end
    ) on conflict (id) do update set
      name = excluded.name,
      selected_station_ids = excluded.selected_station_ids,
      show_upcoming = excluded.show_upcoming,
      layout_mode = excluded.layout_mode;
    select jsonb_build_object('id', id, 'name', name, 'selectedStationIds', selected_station_ids, 'showUpcoming', show_upcoming, 'layoutMode', layout_mode, 'updatedAt', updated_at)
    into v_result from public.display_profiles where id = coalesce(nullif(p_payload->>'id', ''), 'default');
    v_result := jsonb_build_object('ok', true, 'displayProfile', v_result);
    v_event_type := 'DISPLAY_PROFILE_UPDATED';

  else
    raise exception 'Unsupported dashboard operation: %', p_operation;
  end if;

  perform public.rd_record_mutation_result(
    v_mutation_id,
    case when p_operation like '%session%' then 'SESSION' when p_operation like '%booking%' then 'BOOKING' else 'DISPLAY' end,
    coalesce(v_session_id, v_booking_id, nullif(p_payload->>'sessionId', ''), nullif(p_payload->>'bookingId', ''), 'default'),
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
      case when p_operation like '%session%' then 'SESSION' when p_operation like '%booking%' then 'BOOKING' else 'DISPLAY' end,
      coalesce(v_session_id, v_booking_id, nullif(p_payload->>'sessionId', ''), nullif(p_payload->>'bookingId', ''), 'default'),
      v_event_type,
      v_result,
      v_actor
    );
  end if;

  return v_result;
end;
$$;

-- ===========================================================================
-- 3. Update rd_edit_session_start_time
-- ===========================================================================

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
  v_actor text := coalesce(auth.jwt()->>'sub', '');
  v_mutation_id text := coalesce(nullif(trim(p_mutation_id), ''), 'mut_' || replace(gen_random_uuid()::text, '-', ''));
  v_existing jsonb;
  v_session public.sessions%rowtype;
  v_booking public.bookings%rowtype;
  v_station public.stations%rowtype;
  v_corrected_start timestamptz;
  v_corrected_end timestamptz;
  v_open timestamptz;
  v_close timestamptz;
  v_other_booking public.bookings%rowtype;
  v_result jsonb;
  v_conflict jsonb;
  v_now timestamptz := now();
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

  select * into v_session from public.sessions where id = p_payload->>'sessionId' for update;
  if not found then raise exception 'Session not found.'; end if;
  if v_session.status not in ('active', 'paused') then raise exception 'Cannot edit start time of an inactive session.'; end if;

  v_corrected_start := nullif(p_payload->>'newStartTime', '')::timestamptz;
  if v_corrected_start is null then raise exception 'newStartTime is required.'; end if;

  v_open := (((v_corrected_start at time zone 'Asia/Kolkata')::date)::timestamp + time '10:00') at time zone 'Asia/Kolkata';
  v_close := (((v_corrected_start at time zone 'Asia/Kolkata')::date)::timestamp + time '23:30') at time zone 'Asia/Kolkata';
  if v_corrected_start < v_open or v_corrected_start >= v_close then
    raise exception 'Start time must be within operating hours (10:00 AM to 11:30 PM).';
  end if;

  if v_session.mode = 'FIXED' then
    v_corrected_end := v_corrected_start + make_interval(mins => v_session.planned_duration_minutes);
    if v_corrected_end > v_close then
      raise exception 'Adjusted end time exceeds 11:30 PM closing boundary.';
    end if;

    select * into v_other_booking from public.bookings
    where station_id = v_session.station_id
      and status in ('SCHEDULED', 'READY')
      and id is distinct from v_session.booking_id
      and scheduled_start_time < v_corrected_end
      and scheduled_end_time > v_corrected_start
    order by scheduled_start_time asc limit 1;

    if found and not coalesce((p_payload->>'overrideConflict')::boolean, false) then
      v_conflict := public.rd_conflict_json(v_session.station_id, 'SESSION_VS_BOOKING',
        jsonb_build_object('id', v_session.id, 'type', 'SESSION', 'name', v_session.customer_name, 'stationId', v_session.station_id, 'startTime', v_corrected_start, 'endTime', v_corrected_end),
        jsonb_build_object('id', v_other_booking.id, 'type', 'BOOKING', 'name', v_other_booking.customer_name, 'stationId', v_other_booking.station_id, 'startTime', v_other_booking.scheduled_start_time, 'endTime', v_other_booking.scheduled_end_time),
        0, 'Corrected start time overlaps an upcoming reservation.'
      );
      v_result := jsonb_build_object('ok', false, 'conflict', true, 'message', 'Corrected start time overlaps an upcoming reservation.', 'conflictData', v_conflict);
      perform public.rd_record_mutation_result(v_mutation_id, 'SESSION', v_session.id, 'edit_session_start_time', p_payload, v_result, v_actor, p_client_timestamp);
      return v_result;
    end if;
  else
    v_corrected_end := null;
  end if;

  update public.sessions
  set actual_start_time = v_corrected_start,
      start_time = v_corrected_start,
      current_end_time = v_corrected_end,
      end_time = v_corrected_end,
      version = version + 1
  where id = v_session.id;

  if v_session.booking_id is not null then
    update public.bookings
    set actual_start_time = v_corrected_start,
        version = version + 1
    where id = v_session.booking_id;
  end if;

  v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));
  perform public.rd_record_mutation_result(v_mutation_id, 'SESSION', v_session.id, 'edit_session_start_time', p_payload, v_result, v_actor, p_client_timestamp);
  insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
  values ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'SESSION', v_session.id, 'SESSION_START_TIME_EDITED', v_result, v_actor);

  return v_result;
end;
$$;

-- ===========================================================================
-- 4. Update rd_start_booking_locked_window
-- ===========================================================================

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

  if v_booking.scheduled_end_time > v_close then
    raise exception 'Booking scheduled end extends past 11:30 PM closing boundary.';
  end if;

  v_session_id := 'ses_' || replace(gen_random_uuid()::text, '-', '');
  insert into public.sessions (
    id, station_id, setup_type_id, setup_title, platform, tier, player_count, initial_player_count,
    mode, planned_duration_minutes, start_time, end_time, actual_start_time, current_end_time,
    customer_name, customer_phone, booking_id, group_id, start_method
  ) values (
    v_session_id, v_booking.station_id, v_booking.setup_type_id, v_booking.setup_title, v_booking.platform, v_station.tier, v_booking.player_count, v_booking.player_count,
    'FIXED', v_booking.duration_minutes, v_booking.scheduled_start_time, v_booking.scheduled_end_time, v_now, v_booking.scheduled_end_time,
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

-- ===========================================================================
-- 5. Update rd_reschedule_booking_group
-- ===========================================================================

create or replace function public.rd_reschedule_booking_group(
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
  v_group_id text;
  v_new_date date;
  v_start timestamptz;
  v_end timestamptz;
  v_open timestamptz;
  v_close timestamptz;
  v_booking record;
  v_other record;
  v_result jsonb;
  v_updated jsonb := '[]'::jsonb;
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

  v_group_id := nullif(p_payload->>'groupId', '');
  if v_group_id is null then raise exception 'groupId is required.'; end if;
  v_start := nullif(p_payload->>'newStartTime', '')::timestamptz;
  if v_start is null then raise exception 'newStartTime is required.'; end if;

  v_new_date := (v_start at time zone 'Asia/Kolkata')::date;
  v_open := (v_new_date::timestamp + time '10:00') at time zone 'Asia/Kolkata';
  v_close := (v_new_date::timestamp + time '23:30') at time zone 'Asia/Kolkata';

  if v_start < v_open then
    raise exception 'Group rescheduled start time cannot be before 10:00 AM.';
  end if;

  for v_booking in select * from public.bookings where group_id = v_group_id and status in ('SCHEDULED', 'READY') for update loop
    v_end := v_start + make_interval(mins => v_booking.duration_minutes);
    if v_end > v_close then
      raise exception 'Group item on station % extends past 11:30 PM closing boundary.', v_booking.station_id;
    end if;

    select * into v_other from public.bookings
    where station_id = v_booking.station_id
      and id <> v_booking.id
      and status in ('SCHEDULED', 'READY', 'ACTIVE')
      and scheduled_start_time < v_end
      and scheduled_end_time > v_start
    limit 1;

    if found and not coalesce((p_payload->>'overrideConflict')::boolean, false) then
      raise exception 'Group rescheduling collides with reservation on station %.', v_booking.station_id;
    end if;

    update public.bookings
    set scheduled_date = v_new_date,
        scheduled_start_time = v_start,
        scheduled_end_time = v_end,
        version = version + 1
    where id = v_booking.id;

    v_updated := v_updated || public.rd_booking_json(v_booking.id);
  end loop;

  v_result := jsonb_build_object('ok', true, 'updatedBookings', v_updated);
  perform public.rd_record_mutation_result(v_mutation_id, 'BOOKING', v_group_id, 'reschedule_booking_group', p_payload, v_result, v_actor, p_client_timestamp);
  insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
  values ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'BOOKING', v_group_id, 'BOOKING_GROUP_RESCHEDULED', v_result, v_actor);

  return v_result;
end;
$$;

-- ===========================================================================
-- 6. Update rd_auto_start_due_bookings scheduler
-- ===========================================================================

create or replace function public.rd_auto_start_due_bookings()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_booking public.bookings%rowtype;
  v_station public.stations%rowtype;
  v_session_id text;
  v_now timestamptz := now();
  v_local_day date := (v_now at time zone 'Asia/Kolkata')::date;
  v_open timestamptz := (v_local_day::timestamp + time '10:00') at time zone 'Asia/Kolkata';
  v_close timestamptz := (v_local_day::timestamp + time '23:30') at time zone 'Asia/Kolkata';
  v_end timestamptz;
  v_started jsonb := '[]'::jsonb;
  v_skipped integer := 0;
begin
  if auth.role() <> 'service_role' then
    raise exception 'This scheduler operation is reserved for the service role.' using errcode = '42501';
  end if;
  if v_now < v_open or v_now >= v_close then
    return jsonb_build_object('started', v_started, 'count', 0, 'skipped', 0, 'serverTime', v_now, 'notRun', 'outside-operating-hours');
  end if;

  update public.bookings
  set status = 'READY', version = version + 1
  where status = 'SCHEDULED' and scheduled_date = v_local_day and scheduled_start_time <= v_now;

  for v_booking in
    select * from public.bookings
    where status in ('SCHEDULED', 'READY')
      and scheduled_date = v_local_day
      and scheduled_start_time <= v_now - interval '6 minutes'
    order by scheduled_start_time asc
    for update skip locked
  loop
    select * into v_station from public.stations where id = v_booking.station_id for update;
    v_end := v_booking.scheduled_end_time;
    if not found or v_station.status = 'maintenance'
      or v_end is null or v_end <= v_now or v_end > v_close
      or exists (select 1 from public.sessions where station_id = v_booking.station_id and status in ('active', 'paused'))
      or exists (
        select 1 from public.bookings b
        where b.station_id = v_booking.station_id
          and b.id <> v_booking.id
          and b.status in ('SCHEDULED', 'READY')
          and b.scheduled_start_time < v_end
          and b.scheduled_end_time > v_booking.scheduled_start_time
      ) then
      v_skipped := v_skipped + 1;
      continue;
    end if;

    v_session_id := 'ses_' || replace(gen_random_uuid()::text, '-', '');
    insert into public.sessions (
      id, station_id, setup_type_id, setup_title, platform, tier, player_count, initial_player_count,
      mode, planned_duration_minutes, start_time, end_time, actual_start_time, current_end_time,
      customer_name, customer_phone, booking_id, group_id, start_method
    ) values (
      v_session_id, v_booking.station_id, v_booking.setup_type_id, v_booking.setup_title, v_booking.platform, v_station.tier, v_booking.player_count, v_booking.player_count,
      'FIXED', v_booking.duration_minutes, v_booking.scheduled_start_time, v_end, v_now, v_end,
      v_booking.customer_name, v_booking.customer_phone, v_booking.id, v_booking.group_id, 'AUTO'
    );

    update public.bookings
    set status = 'ACTIVE', session_id = v_session_id, actual_start_time = v_now, start_method = 'AUTO', version = version + 1
    where id = v_booking.id;

    v_started := v_started || jsonb_build_object('bookingId', v_booking.id, 'sessionId', v_session_id, 'stationId', v_booking.station_id);
  end loop;

  return jsonb_build_object('started', v_started, 'count', jsonb_array_length(v_started), 'skipped', v_skipped, 'serverTime', v_now);
end;
$$;

commit;
