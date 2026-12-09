-- RD Dashboard: authoritative start-time corrections, locked advance slots,
-- grouped rescheduling, and the five-minute auto-start threshold.
--
-- This migration is additive. It leaves the established schema and the
-- original mutation implementation intact, routing only the new/changed
-- operations through narrowly scoped security-definer helpers.

begin;

-- ===========================================================================
-- Shared, authenticated mutation helpers
-- ===========================================================================

create or replace function public.rd_edit_session_start_time(
  p_payload jsonb,
  p_mutation_id text,
  p_client_timestamp timestamptz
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
  v_session public.sessions%rowtype;
  v_booking public.bookings%rowtype;
  v_other_booking public.bookings%rowtype;
  v_now timestamptz := now();
  v_corrected_start timestamptz;
  v_corrected_end timestamptz;
  v_open timestamptz;
  v_close timestamptz;
begin
  if not public.is_rd_firebase_staff() or v_actor = '' then
    raise exception 'Authenticated RD Dashboard staff access is required.' using errcode = '42501';
  end if;

  select result into v_existing
  from public.mutation_receipts
  where mutation_id = v_mutation_id and actor_uid = v_actor;
  if found then return v_existing; end if;
  if exists (select 1 from public.mutation_receipts where mutation_id = v_mutation_id) then
    raise exception 'Mutation ID belongs to another user.' using errcode = '42501';
  end if;

  if nullif(p_payload->>'sessionId', '') is null or nullif(p_payload->>'actualStartTime', '') is null then
    raise exception 'sessionId and actualStartTime are required.';
  end if;

  select * into v_session from public.sessions where id = p_payload->>'sessionId' for update;
  if not found then raise exception 'Session not found.'; end if;
  if v_session.status not in ('active', 'paused') then raise exception 'Only an active session can have its start time corrected.'; end if;
  if v_session.is_paused then raise exception 'Resume the session before correcting its start time.'; end if;

  v_corrected_start := (p_payload->>'actualStartTime')::timestamptz;
  if v_corrected_start > v_now then raise exception 'Actual start time cannot be in the future.'; end if;
  if (v_corrected_start at time zone 'Asia/Kolkata')::date <> (v_session.actual_start_time at time zone 'Asia/Kolkata')::date then
    raise exception 'Start time can only be corrected within the same operating day.';
  end if;

  v_open := (((v_corrected_start at time zone 'Asia/Kolkata')::date)::timestamp + time '10:00') at time zone 'Asia/Kolkata';
  v_close := (((v_corrected_start at time zone 'Asia/Kolkata')::date + 1)::timestamp) at time zone 'Asia/Kolkata';
  if v_corrected_start < v_open or v_corrected_start >= v_close then
    raise exception 'Actual start must be between 10:00 AM and 12:00 AM Midnight.';
  end if;

  if v_session.booking_id is not null then
    select * into v_booking from public.bookings where id = v_session.booking_id for update;
    if not found then raise exception 'Linked advance booking not found.'; end if;
    if v_corrected_start < v_booking.scheduled_start_time then
      raise exception 'An advance booking cannot have an actual start before its booked start.';
    end if;
    if v_corrected_start >= v_booking.scheduled_end_time then
      raise exception 'The booked slot has already ended. Create a new session instead.';
    end if;

    -- A booked slot always remains anchored to its booked end. This also
    -- repairs any existing legacy session whose end was calculated from a
    -- late manual start rather than its locked reservation window.
    update public.sessions
    set actual_start_time = v_corrected_start,
        start_time = v_booking.scheduled_start_time,
        current_end_time = v_booking.scheduled_end_time,
        end_time = v_booking.scheduled_end_time,
        version = version + 1
    where id = v_session.id;
    update public.bookings
    set actual_start_time = v_corrected_start,
        version = version + 1
    where id = v_booking.id;
  elsif v_session.mode = 'FIXED' then
    v_corrected_end := v_corrected_start
      + make_interval(mins => v_session.planned_duration_minutes)
      + make_interval(secs => v_session.total_pause_seconds);
    if v_corrected_end > v_close then
      raise exception 'This correction would move the session past 12:00 AM Midnight.';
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
    if found then
      v_result := jsonb_build_object(
        'ok', false,
        'conflict', true,
        'message', 'This corrected start time would overlap an upcoming booking.',
        'conflictData', public.rd_conflict_json(
          v_session.station_id,
          'SESSION_VS_BOOKING',
          jsonb_build_object('id', v_session.id, 'type', 'SESSION', 'name', v_session.customer_name, 'stationId', v_session.station_id, 'stationName', (select name from public.stations where id = v_session.station_id), 'startTime', v_corrected_start, 'endTime', v_corrected_end, 'playerCount', v_session.player_count, 'status', v_session.status),
          jsonb_build_object('id', v_other_booking.id, 'type', 'BOOKING', 'name', v_other_booking.customer_name, 'stationId', v_other_booking.station_id, 'stationName', (select name from public.stations where id = v_other_booking.station_id), 'startTime', v_other_booking.scheduled_start_time, 'endTime', v_other_booking.scheduled_end_time, 'playerCount', v_other_booking.player_count, 'status', v_other_booking.status),
          greatest(0, floor(extract(epoch from (v_corrected_end - v_other_booking.scheduled_start_time)) / 60)::integer),
          'Corrected session overlaps an upcoming reservation.'
        )
      );
      perform public.rd_record_mutation_result(v_mutation_id, 'SESSION', v_session.id, 'edit_session_start_time', p_payload, v_result, v_actor, p_client_timestamp);
      insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
      values ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'SESSION', v_session.id, 'CONFLICT_CREATED', v_result, v_actor);
      return v_result;
    end if;

    update public.sessions
    set actual_start_time = v_corrected_start,
        start_time = v_corrected_start,
        current_end_time = v_corrected_end,
        end_time = v_corrected_end,
        version = version + 1
    where id = v_session.id;
  else
    update public.sessions
    set actual_start_time = v_corrected_start,
        start_time = v_corrected_start,
        version = version + 1
    where id = v_session.id;
  end if;

  v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));
  perform public.rd_record_mutation_result(v_mutation_id, 'SESSION', v_session.id, 'edit_session_start_time', p_payload, v_result, v_actor, p_client_timestamp);
  insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
  values ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'SESSION', v_session.id, 'SESSION_START_TIME_EDITED', v_result, v_actor);
  return v_result;
end;
$$;

create or replace function public.rd_start_booking_locked_window(
  p_payload jsonb,
  p_mutation_id text,
  p_client_timestamp timestamptz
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
  v_booking public.bookings%rowtype;
  v_station public.stations%rowtype;
  v_session_id text;
  v_now timestamptz := now();
  v_local_day date := (v_now at time zone 'Asia/Kolkata')::date;
  v_open timestamptz := (v_local_day::timestamp + time '10:00') at time zone 'Asia/Kolkata';
  v_close timestamptz := ((v_local_day + 1)::timestamp) at time zone 'Asia/Kolkata';
  v_start_method text;
begin
  if not public.is_rd_firebase_staff() or v_actor = '' then
    raise exception 'Authenticated RD Dashboard staff access is required.' using errcode = '42501';
  end if;
  select result into v_existing from public.mutation_receipts where mutation_id = v_mutation_id and actor_uid = v_actor;
  if found then return v_existing; end if;
  if exists (select 1 from public.mutation_receipts where mutation_id = v_mutation_id) then
    raise exception 'Mutation ID belongs to another user.' using errcode = '42501';
  end if;
  if v_now < v_open or v_now >= v_close then
    raise exception 'A booking can only start between 10:00 AM and 12:00 AM Midnight.';
  end if;

  select * into v_booking from public.bookings where id = p_payload->>'bookingId' for update;
  if not found then raise exception 'Booking not found.'; end if;
  if v_booking.status not in ('SCHEDULED', 'READY') then raise exception 'Cannot start booking with status %.', v_booking.status; end if;
  if v_booking.scheduled_date <> v_local_day then raise exception 'Only a booking from today can be started.'; end if;
  if v_booking.scheduled_end_time <= v_now then raise exception 'The booked slot has already ended. Create a new session instead.'; end if;

  select * into v_station from public.stations where id = v_booking.station_id for update;
  if not found then raise exception 'Station not found.'; end if;
  if exists (select 1 from public.sessions where station_id = v_station.id and status in ('active', 'paused')) then
    raise exception 'Station % is currently occupied.', v_station.name;
  end if;
  v_start_method := case when upper(coalesce(p_payload->>'startMethod', 'MANUAL')) = 'AUTO' then 'AUTO' else 'MANUAL' end;
  v_session_id := 'ses_' || replace(gen_random_uuid()::text, '-', '');

  -- The booking owns the end. A late actual start never creates extra paid or
  -- hidden time; it simply leaves less time remaining in the locked slot.
  insert into public.sessions (
    id, station_id, setup_type_id, setup_title, platform, tier, player_count, initial_player_count,
    mode, planned_duration_minutes, start_time, end_time, actual_start_time, current_end_time,
    customer_name, customer_phone, booking_id, group_id, start_method
  ) values (
    v_session_id, v_booking.station_id, v_booking.setup_type_id, v_booking.setup_title, v_booking.platform, v_station.tier, v_booking.player_count, v_booking.player_count,
    'FIXED', v_booking.duration_minutes, v_booking.scheduled_start_time, v_booking.scheduled_end_time, v_now, v_booking.scheduled_end_time,
    v_booking.customer_name, v_booking.customer_phone, v_booking.id, v_booking.group_id, v_start_method
  );
  update public.bookings
  set status = 'ACTIVE', session_id = v_session_id, actual_start_time = v_now, start_method = v_start_method, version = version + 1
  where id = v_booking.id;
  v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session_id), 'booking', public.rd_booking_json(v_booking.id));
  perform public.rd_record_mutation_result(v_mutation_id, 'BOOKING', v_booking.id, 'start_booking', p_payload, v_result, v_actor, p_client_timestamp);
  insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
  values ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'SESSION', v_session_id, case when v_start_method = 'AUTO' then 'SESSION_AUTO_STARTED' else 'SESSION_STARTED' end, v_result, v_actor);
  return v_result;
end;
$$;

create or replace function public.rd_reschedule_booking_group(
  p_payload jsonb,
  p_mutation_id text,
  p_client_timestamp timestamptz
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
  v_item jsonb;
  v_booking public.bookings%rowtype;
  v_station public.stations%rowtype;
  v_setup public.setup_types%rowtype;
  v_other_booking public.bookings%rowtype;
  v_booking_id text;
  v_station_id text;
  v_booking_ids text[] := '{}'::text[];
  v_station_ids text[] := '{}'::text[];
  v_first_booking_id text;
  v_start timestamptz;
  v_end timestamptz;
  v_close timestamptz;
  v_duration integer;
begin
  if not public.is_rd_firebase_staff() or v_actor = '' then
    raise exception 'Authenticated RD Dashboard staff access is required.' using errcode = '42501';
  end if;
  select result into v_existing from public.mutation_receipts where mutation_id = v_mutation_id and actor_uid = v_actor;
  if found then return v_existing; end if;
  if exists (select 1 from public.mutation_receipts where mutation_id = v_mutation_id) then
    raise exception 'Mutation ID belongs to another user.' using errcode = '42501';
  end if;

  v_start := (p_payload->>'scheduledStartTime')::timestamptz;
  v_duration := (p_payload->>'durationMinutes')::integer;
  if v_duration < 30 or v_duration > 600 or mod(v_duration, 30) <> 0 then
    raise exception 'Booking duration must be 30-minute increments up to 10 hours.';
  end if;
  v_end := v_start + make_interval(mins => v_duration);
  v_close := (((v_start at time zone 'Asia/Kolkata')::date + 1)::timestamp) at time zone 'Asia/Kolkata';
  if v_start < (((v_start at time zone 'Asia/Kolkata')::date)::timestamp + time '10:00') at time zone 'Asia/Kolkata' or v_end > v_close then
    raise exception 'Booking must fit within 10:00 AM to 12:00 AM operating hours.';
  end if;

  if jsonb_typeof(p_payload->'assignments') <> 'array' then
    raise exception 'At least one booking/setup assignment is required.';
  end if;
  if jsonb_array_length(p_payload->'assignments') = 0 then
    raise exception 'At least one booking/setup assignment is required.';
  end if;

  -- Validate and lock every source booking and target station before changing
  -- any row, so a multi-setup reschedule is all-or-nothing.
  for v_item in select value from jsonb_array_elements(p_payload->'assignments') loop
    v_booking_id := nullif(v_item->>'bookingId', '');
    v_station_id := nullif(v_item->>'stationId', '');
    if v_booking_id is null or v_station_id is null then raise exception 'Every reschedule assignment needs a booking and setup.'; end if;
    if v_booking_id = any(v_booking_ids) or v_station_id = any(v_station_ids) then
      raise exception 'Select each booking and setup only once.';
    end if;
    select * into v_booking from public.bookings where id = v_booking_id for update;
    if not found then raise exception 'Booking not found.'; end if;
    if v_booking.status in ('ACTIVE', 'COMPLETED', 'CANCELLED') then raise exception 'Only scheduled bookings can be rescheduled together.'; end if;
    select * into v_station from public.stations where id = v_station_id for update;
    if not found then raise exception 'Target station not found.'; end if;
    if v_station.status = 'maintenance' then raise exception 'Station % is under maintenance.', v_station.name; end if;
    select * into v_setup from public.setup_types where id = v_station.setup_type_id;
    if not (v_booking.player_count = any(v_setup.allowed_player_counts)) then
      raise exception 'Player count for booking % is not supported by %.', v_booking_id, v_station.name;
    end if;
    v_booking_ids := array_append(v_booking_ids, v_booking_id);
    v_station_ids := array_append(v_station_ids, v_station_id);
    if v_first_booking_id is null then v_first_booking_id := v_booking_id; end if;
  end loop;

  -- Check every destination against bookings outside this atomic group.
  foreach v_station_id in array v_station_ids loop
    select * into v_other_booking
    from public.bookings
    where station_id = v_station_id
      and id <> all(v_booking_ids)
      and status in ('SCHEDULED', 'READY', 'ACTIVE')
      and scheduled_start_time < v_end
      and scheduled_end_time > v_start
    order by scheduled_start_time asc
    limit 1;
    if found then
      v_result := jsonb_build_object('ok', false, 'conflict', true, 'message', 'A selected setup already has an overlapping reservation.', 'conflictData', public.rd_conflict_json(v_station_id, 'BOOKING_VS_BOOKING', public.rd_booking_json(v_first_booking_id), public.rd_booking_json(v_other_booking.id), 0, 'Rescheduled booking overlaps an existing reservation.'));
      perform public.rd_record_mutation_result(v_mutation_id, 'BOOKING', v_first_booking_id, 'reschedule_booking_group', p_payload, v_result, v_actor, p_client_timestamp);
      insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
      values ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'BOOKING', v_first_booking_id, 'CONFLICT_CREATED', v_result, v_actor);
      return v_result;
    end if;
  end loop;

  for v_item in select value from jsonb_array_elements(p_payload->'assignments') loop
    v_booking_id := v_item->>'bookingId';
    v_station_id := v_item->>'stationId';
    select * into v_station from public.stations where id = v_station_id;
    select * into v_setup from public.setup_types where id = v_station.setup_type_id;
    update public.bookings
    set station_id = v_station.id,
        setup_type_id = v_setup.id,
        setup_title = v_setup.title,
        platform = v_setup.platform,
        scheduled_date = (v_start at time zone 'Asia/Kolkata')::date,
        scheduled_start_time = v_start,
        scheduled_end_time = v_end,
        duration_minutes = v_duration,
        version = version + 1
    where id = v_booking_id;
  end loop;

  v_result := jsonb_build_object('ok', true, 'booking', public.rd_booking_json(v_first_booking_id));
  perform public.rd_record_mutation_result(v_mutation_id, 'BOOKING', v_first_booking_id, 'reschedule_booking_group', p_payload, v_result, v_actor, p_client_timestamp);
  insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
  values ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'BOOKING', v_first_booking_id, 'BOOKING_GROUP_RESCHEDULED', v_result, v_actor);
  return v_result;
end;
$$;

revoke all on function public.rd_edit_session_start_time(jsonb, text, timestamptz), public.rd_start_booking_locked_window(jsonb, text, timestamptz), public.rd_reschedule_booking_group(jsonb, text, timestamptz) from public, anon, authenticated, service_role;

-- Keep the established Firebase/session guards in front of the original
-- mutation core, adding only the narrowly scoped operations above.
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
    v_close := ((v_local_day + 1)::timestamp) at time zone 'Asia/Kolkata';
    if v_now < v_open or v_now >= v_close then
      raise exception 'A booking can only start between 10:00 AM and 12:00 AM Midnight.';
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
-- Scheduler: start five minutes after the booked start, but still end at the
-- booked end. A delayed customer never receives a fresh full-duration slot.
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
  v_close timestamptz := ((v_local_day + 1)::timestamp) at time zone 'Asia/Kolkata';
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
      and scheduled_start_time <= v_now - interval '5 minutes'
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
      v_session_id, v_booking.station_id, v_booking.setup_type_id, v_booking.setup_title,
      v_booking.platform, v_station.tier, v_booking.player_count, v_booking.player_count,
      'FIXED', v_booking.duration_minutes, v_booking.scheduled_start_time, v_end, v_now, v_end,
      v_booking.customer_name, v_booking.customer_phone, v_booking.id, v_booking.group_id, 'AUTO'
    );
    update public.bookings
    set status = 'ACTIVE', session_id = v_session_id, actual_start_time = v_now, start_method = 'AUTO', version = version + 1
    where id = v_booking.id;
    insert into public.operational_events (id, entity_type, entity_id, event_type, payload, actor_uid)
    values (
      'evt_' || replace(gen_random_uuid()::text, '-', ''),
      'SESSION', v_session_id, 'SESSION_AUTO_STARTED',
      jsonb_build_object('sessionId', v_session_id, 'bookingId', v_booking.id, 'stationId', v_booking.station_id, 'setupTypeId', v_booking.setup_type_id, 'setupLabel', v_station.label, 'customerName', v_booking.customer_name, 'customerPhone', v_booking.customer_phone, 'playerCount', v_booking.player_count, 'bookingMode', v_booking.mode, 'bookingStatus', 'ACTIVE', 'sessionStatus', 'active', 'bookedStart', v_booking.scheduled_start_time, 'actualStart', v_now, 'bookedEnd', v_booking.scheduled_end_time, 'actualEnd', v_end, 'durationMinutes', v_booking.duration_minutes, 'startMethod', 'AUTO'),
      'scheduler'
    );
    v_started := v_started || jsonb_build_array(jsonb_build_object('sessionId', v_session_id, 'bookingId', v_booking.id));
  end loop;

  return jsonb_build_object('started', v_started, 'count', jsonb_array_length(v_started), 'skipped', v_skipped, 'serverTime', v_now);
end;
$$;

revoke all on function public.rd_auto_start_due_bookings() from public;
grant execute on function public.rd_auto_start_due_bookings() to service_role;

commit;
