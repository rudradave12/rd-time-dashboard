-- ===========================================================================
-- RD DASHBOARD — Full Audit Fixes Migration
-- Migration: 20260920110000_rd_audit_fixes.sql
--
-- Fixes Confirmed Audit Issues:
-- 1. rd_auto_start_due_bookings: 5 minutes auto-start threshold (Section 9)
-- 2. rd_auto_end_midnight_sessions: 10 minutes exact auto-end limit without hidden 2 min (Section 10)
-- 3. rd_edit_session_start_time: Accept actualStartTime and newStartTime payload keys (Section 12)
-- 4. get_public_display: Emit s.start_time for startTime and s.booking_id (Section 25)
-- ===========================================================================

-- 1. Update rd_auto_start_due_bookings to exact 5 minutes tolerance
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

revoke all on function public.rd_auto_start_due_bookings() from public;
grant execute on function public.rd_auto_start_due_bookings() to service_role;


-- 2. Update rd_auto_end_midnight_sessions to 10 minutes exact auto-end (no hidden 2m)
create or replace function public.rd_auto_end_midnight_sessions()
returns integer
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_session record;
  v_count integer := 0;
  v_now timestamptz := now();
  v_session_close timestamptz;
  v_session_end timestamptz;
  v_pause_sec integer;
  v_final_end timestamptz;
  v_should_end boolean;
begin
  for v_session in
    select s.*
    from public.sessions s
    where s.status in ('active', 'paused')
    for update
  loop
    -- Calculate 11:30 PM closing time for the session operating day in Asia/Kolkata
    v_session_close := (((v_session.actual_start_time at time zone 'Asia/Kolkata')::date)::timestamp + interval '23 hours 30 minutes') at time zone 'Asia/Kolkata';

    v_should_end := false;

    -- 1. Check if past 11:30 PM closing
    if v_now >= v_session_close then
      v_should_end := true;
      v_final_end := v_session_close;
    -- 2. For regular/fixed sessions: check if past scheduled/effective end + 10 minutes (Section 10)
    elsif v_session.mode <> 'OPEN_TIMER' then
      -- If early start booking, anchor end to actualStart + duration
      if v_session.booking_id is not null and v_session.actual_start_time is not null and v_session.start_time is not null and v_session.actual_start_time < v_session.start_time then
        v_session_end := v_session.actual_start_time + make_interval(mins => v_session.planned_duration_minutes);
      else
        v_session_end := coalesce(v_session.current_end_time, v_session.end_time);
      end if;

      if v_session_end is not null and v_now >= (v_session_end + interval '10 minutes') then
        v_should_end := true;
        v_final_end := least(v_session_end + interval '10 minutes', v_session_close);
      end if;
    end if;

    if v_should_end then
      if v_session.is_paused and v_session.current_pause_start is not null then
        v_pause_sec := greatest(0, round(extract(epoch from (least(v_now, v_final_end) - v_session.current_pause_start)))::integer);
        update public.session_pause_intervals
        set resumed_at = v_final_end,
            duration_seconds = v_pause_sec
        where session_id = v_session.id
          and resumed_at is null;

        update public.sessions
        set total_pause_seconds = total_pause_seconds + v_pause_sec
        where id = v_session.id;
      end if;

      update public.sessions
      set status = 'completed',
          is_paused = false,
          current_pause_start = null,
          final_end_time = least(coalesce(v_session.current_end_time, v_final_end), v_final_end),
          completed_at = least(coalesce(v_session.current_end_time, v_final_end), v_final_end),
          version = version + 1,
          updated_at = v_now
      where id = v_session.id;

      if v_session.booking_id is not null then
        update public.bookings
        set status = 'COMPLETED',
            version = version + 1,
            updated_at = v_now
        where id = v_session.booking_id;
      end if;

      perform public.refresh_station_status(v_session.station_id);

      v_count := v_count + 1;
    end if;
  end loop;

  update public.stations
  set status = 'available',
      updated_at = v_now
  where status <> 'available'
    and status <> 'maintenance'
    and id not in (
      select station_id from public.sessions where status in ('active', 'paused')
    );

  return v_count;
end;
$$;

grant execute on function public.rd_auto_end_midnight_sessions() to anon, authenticated, service_role;


-- 3. Update rd_edit_session_start_time to support both actualStartTime and newStartTime
create or replace function public.rd_edit_session_start_time(
  p_payload jsonb,
  p_mutation_id text default null,
  p_client_timestamp timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor text := auth.uid()::text;
  v_mutation_id text := coalesce(p_mutation_id, 'mut_' || replace(gen_random_uuid()::text, '-', ''));
  v_existing jsonb;
  v_session public.sessions%rowtype;
  v_other_booking public.bookings%rowtype;
  v_corrected_start timestamptz;
  v_corrected_end timestamptz;
  v_open timestamptz;
  v_close timestamptz;
  v_conflict jsonb;
  v_result jsonb;
begin
  if auth.role() = 'anon' then
    raise exception 'Authentication required.' using errcode = '42501';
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

  v_corrected_start := coalesce(nullif(p_payload->>'actualStartTime', ''), nullif(p_payload->>'newStartTime', ''))::timestamptz;
  if v_corrected_start is null then raise exception 'actualStartTime or newStartTime is required.'; end if;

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

grant execute on function public.rd_edit_session_start_time(jsonb, text, timestamptz) to anon, authenticated, service_role;


-- 4. Update get_public_display to emit s.start_time and s.booking_id
create or replace function public.get_public_display()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now timestamptz := now();
  v_result jsonb;
begin
  perform public.rd_auto_end_midnight_sessions();

  select jsonb_build_object(
    'profile', coalesce((
      select jsonb_build_object(
        'id', p.id,
        'selectedStationIds', p.selected_station_ids,
        'showUpcoming', false,
        'layoutMode', p.layout_mode,
        'updatedAt', p.updated_at
      )
      from public.display_profiles p
      where p.id = 'default'
    ), '{}'::jsonb),
    'sessions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'stationId', s.station_id,
        'stationName', st.name,
        'stationLabel', st.label,
        'setupTitle', s.setup_title,
        'platform', s.platform,
        'playerCount', s.player_count,
        'actualStartTime', s.actual_start_time,
        'startTime', s.start_time,
        'endTime', coalesce(s.end_time::text, ''),
        'plannedDurationMinutes', s.planned_duration_minutes,
        'durationMinutes', s.planned_duration_minutes,
        'mode', s.mode,
        'currentEndTime', coalesce(s.current_end_time::text, ''),
        'isPaused', s.is_paused,
        'currentPauseStart', s.current_pause_start,
        'totalPauseSeconds', s.total_pause_seconds,
        'status', s.status,
        'bookingId', s.booking_id,
        'isAdvanceBooking', (s.booking_id is not null),
        'startMethod', s.start_method
      ) order by s.actual_start_time asc, s.station_id asc)
      from public.sessions s
      join public.stations st on st.id = s.station_id
      where s.status in ('active', 'paused')
        and v_now < ((((s.actual_start_time at time zone 'Asia/Kolkata')::date)::timestamp + interval '23 hours 30 minutes') at time zone 'Asia/Kolkata')
    ), '[]'::jsonb)
  ) into v_result;

  return v_result;
end;
$$;

grant execute on function public.get_public_display() to anon, authenticated, service_role;
