-- RD Dashboard operational time-rule hardening.
--
-- This migration keeps the original operations migration intact and closes
-- two server-side edge cases discovered during a disposable PostgreSQL test:
-- a manual booking start was possible outside shop hours, and a delayed
-- scheduler could pick up a booking from a previous local calendar day.

begin;

-- Keep the full, already-tested mutation implementation private, then place
-- a small time-rule guard in front of the public RPC.  The Firebase check and
-- idempotency logic remain in the original implementation.
alter function public.rd_apply_mutation(text, jsonb, text, timestamptz)
  rename to rd_apply_mutation_core;

revoke all on function public.rd_apply_mutation_core(text, jsonb, text, timestamptz)
  from public, anon, authenticated, service_role;

create function public.rd_apply_mutation(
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
  -- A booking starts a live session at the authoritative database timestamp.
  -- Starting that timer is never valid before 10 AM or at/after midnight.
  if p_operation = 'start_booking' then
    v_open := (v_local_day::timestamp + time '10:00') at time zone 'Asia/Kolkata';
    v_close := ((v_local_day + 1)::timestamp) at time zone 'Asia/Kolkata';
    if v_now < v_open or v_now >= v_close then
      raise exception 'A booking can only start between 10:00 AM and 12:00 AM Midnight.';
    end if;
  end if;

  -- Reschedule, update, and transfer mutations can carry a new duration.
  -- Enforce the same 30-minute / ten-hour rule as booking creation before the
  -- core mutation changes the authoritative record.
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

-- Do not turn a missed booking from a prior calendar day into a current-day
-- READY item.  It remains in its original state for staff review/history.
create or replace function public.rd_mark_due_bookings_ready()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now timestamptz := now();
  v_local_day date := (v_now at time zone 'Asia/Kolkata')::date;
  v_open timestamptz := (v_local_day::timestamp + time '10:00') at time zone 'Asia/Kolkata';
  v_close timestamptz := ((v_local_day + 1)::timestamp) at time zone 'Asia/Kolkata';
  v_count integer := 0;
begin
  if not public.is_rd_firebase_staff() then
    raise exception 'Authenticated RD Dashboard staff access is required.' using errcode = '42501';
  end if;

  if v_now < v_open or v_now >= v_close then
    return 0;
  end if;

  update public.bookings
  set status = 'READY', version = version + 1
  where status = 'SCHEDULED'
    and scheduled_date = v_local_day
    and scheduled_start_time <= v_now;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.rd_mark_due_bookings_ready() from public;
grant execute on function public.rd_mark_due_bookings_ready() to authenticated;

-- Replace the service-only scheduler entrypoint without exposing a public
-- scheduler path.  It runs only during shop hours and only for bookings from
-- the current Asia/Kolkata calendar day, so a short outage cannot auto-start
-- stale reservations after midnight or the next morning.
alter function public.rd_auto_start_due_bookings()
  rename to rd_auto_start_due_bookings_core;

revoke all on function public.rd_auto_start_due_bookings_core()
  from public, anon, authenticated, service_role;

create function public.rd_auto_start_due_bookings()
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
    return jsonb_build_object(
      'started', v_started,
      'count', 0,
      'skipped', 0,
      'serverTime', v_now,
      'notRun', 'outside-operating-hours'
    );
  end if;

  update public.bookings
  set status = 'READY', version = version + 1
  where status = 'SCHEDULED'
    and scheduled_date = v_local_day
    and scheduled_start_time <= v_now;

  for v_booking in
    select * from public.bookings
    where status in ('SCHEDULED', 'READY')
      and scheduled_date = v_local_day
      and scheduled_start_time <= v_now - interval '6 minutes'
    order by scheduled_start_time asc
    for update skip locked
  loop
    select * into v_station from public.stations where id = v_booking.station_id for update;
    if not found or v_station.status = 'maintenance'
      or exists (
        select 1 from public.sessions
        where station_id = v_booking.station_id and status in ('active', 'paused')
      ) then
      v_skipped := v_skipped + 1;
      continue;
    end if;

    v_end := v_now + make_interval(mins => v_booking.duration_minutes);
    if v_end > v_close or exists (
      select 1 from public.bookings b
      where b.station_id = v_booking.station_id
        and b.id <> v_booking.id
        and b.status in ('SCHEDULED', 'READY')
        and b.scheduled_start_time < v_end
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
    set status = 'ACTIVE', session_id = v_session_id, actual_start_time = v_now,
        start_method = 'AUTO', version = version + 1
    where id = v_booking.id;

    insert into public.operational_events (id, entity_type, entity_id, event_type, payload, actor_uid)
    values (
      'evt_' || replace(gen_random_uuid()::text, '-', ''),
      'SESSION',
      v_session_id,
      'SESSION_AUTO_STARTED',
      jsonb_build_object(
        'sessionId', v_session_id,
        'bookingId', v_booking.id,
        'stationId', v_booking.station_id,
        'setupTypeId', v_booking.setup_type_id,
        'setupLabel', v_station.label,
        'customerName', v_booking.customer_name,
        'customerPhone', v_booking.customer_phone,
        'playerCount', v_booking.player_count,
        'bookingMode', v_booking.mode,
        'bookingStatus', 'ACTIVE',
        'sessionStatus', 'active',
        'bookedStart', v_booking.scheduled_start_time,
        'actualStart', v_now,
        'bookedEnd', v_booking.scheduled_end_time,
        'actualEnd', v_end,
        'durationMinutes', v_booking.duration_minutes,
        'startMethod', 'AUTO'
      ),
      'scheduler'
    );

    v_started := v_started || jsonb_build_array(
      jsonb_build_object('sessionId', v_session_id, 'bookingId', v_booking.id)
    );
  end loop;

  return jsonb_build_object(
    'started', v_started,
    'count', jsonb_array_length(v_started),
    'skipped', v_skipped,
    'serverTime', v_now
  );
end;
$$;

revoke all on function public.rd_auto_start_due_bookings() from public;
grant execute on function public.rd_auto_start_due_bookings() to service_role;

commit;
