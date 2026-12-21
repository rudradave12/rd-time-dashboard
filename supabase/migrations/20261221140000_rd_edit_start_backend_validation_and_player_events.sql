begin;

-- Correct an active session's actual start timestamp with server-authoritative
-- validation. Linked bookings retain their existing scheduled window; this
-- migration deliberately does not validate or rewrite booked start/end times.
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
  v_actor text := coalesce(
    nullif(auth.jwt()->>'sub', ''),
    case when auth.role() = 'service_role' then 'service_role' else '' end
  );
  v_mutation_id text := coalesce(
    nullif(trim(p_mutation_id), ''),
    'mut_' || replace(gen_random_uuid()::text, '-', '')
  );
  v_existing jsonb;
  v_session public.sessions%rowtype;
  v_other_booking public.bookings%rowtype;
  v_corrected_start timestamptz;
  v_corrected_end timestamptz;
  v_open timestamptz;
  v_close timestamptz;
  v_conflict jsonb;
  v_result jsonb;
  v_now timestamptz := clock_timestamp();
begin
  if auth.role() <> 'service_role'
    and (not public.is_rd_firebase_staff() or v_actor = '')
  then
    raise exception 'Authenticated RD Dashboard staff access is required.' using errcode = '42501';
  end if;

  select result into v_existing
  from public.mutation_receipts
  where mutation_id = v_mutation_id and actor_uid = v_actor;
  if found then return v_existing; end if;

  if exists (
    select 1 from public.mutation_receipts where mutation_id = v_mutation_id
  ) then
    raise exception 'Mutation ID belongs to another user.' using errcode = '42501';
  end if;

  if nullif(p_payload->>'sessionId', '') is null then
    raise exception 'sessionId is required.';
  end if;

  if coalesce(
    nullif(p_payload->>'actualStartTime', ''),
    nullif(p_payload->>'newStartTime', '')
  ) is null then
    raise exception 'actualStartTime is required.';
  end if;

  select *
  into v_session
  from public.sessions
  where id = p_payload->>'sessionId'
  for update;

  if not found then raise exception 'Session not found.'; end if;

  if v_session.status <> 'active' then
    raise exception 'Only an active session can have its start time corrected.';
  end if;

  if coalesce(v_session.is_paused, false) then
    raise exception 'Resume the session before correcting its start time.';
  end if;

  if nullif(p_payload->>'expectedVersion', '') is not null then
    if p_payload->>'expectedVersion' !~ '^\d+$' then
      raise exception 'Invalid expected session version.';
    end if;
    if coalesce(v_session.version, 0) <> (p_payload->>'expectedVersion')::integer then
      raise exception 'Session changed after it was loaded. Refresh and try again.' using errcode = '40001';
    end if;
  end if;

  v_corrected_start := coalesce(
    nullif(p_payload->>'actualStartTime', ''),
    nullif(p_payload->>'newStartTime', '')
  )::timestamptz;

  if v_corrected_start > v_now then
    raise exception 'Actual start time cannot be in the future.';
  end if;

  if (v_corrected_start at time zone 'Asia/Kolkata')::date
     <> (coalesce(v_session.actual_start_time, v_session.start_time) at time zone 'Asia/Kolkata')::date
  then
    raise exception 'Start time can only be corrected within the same operating day.';
  end if;

  v_open := (
    ((v_corrected_start at time zone 'Asia/Kolkata')::date)::timestamp
    + time '10:00'
  ) at time zone 'Asia/Kolkata';

  v_close := (
    ((v_corrected_start at time zone 'Asia/Kolkata')::date)::timestamp
    + time '23:30'
  ) at time zone 'Asia/Kolkata';

  if v_corrected_start < v_open or v_corrected_start >= v_close then
    raise exception 'Actual start must be between 10:00 AM and 11:30 PM.';
  end if;

  if v_session.mode = 'OPEN_TIMER' then
    v_corrected_end := null;

  elsif v_session.booking_id is not null then
    -- Keep the existing booking-owned timeline. No booked-window validation
    -- or recalculation is performed by this start-time correction.
    v_corrected_end := v_session.current_end_time;

  else
    if coalesce(v_session.planned_duration_minutes, 0) <= 0 then
      raise exception 'A fixed session must have a valid planned duration.';
    end if;

    v_corrected_end := v_corrected_start
      + make_interval(mins => v_session.planned_duration_minutes)
      + make_interval(secs => greatest(0, coalesce(v_session.total_pause_seconds, 0)));

    if v_corrected_end > v_close then
      raise exception 'This correction would move the session past the 11:30 PM closing boundary.';
    end if;

    if not coalesce((p_payload->>'overrideConflict')::boolean, false) then
      select *
      into v_other_booking
      from public.bookings
      where station_id = v_session.station_id
        and status in ('SCHEDULED', 'READY')
        and scheduled_start_time < v_corrected_end
        and scheduled_end_time > v_corrected_start
      order by scheduled_start_time asc
      limit 1;

      if found then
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
          greatest(
            0,
            floor(extract(epoch from (v_corrected_end - v_other_booking.scheduled_start_time)) / 60)::integer
          ),
          'Corrected session time overlaps an upcoming reservation.'
        );

        v_result := jsonb_build_object(
          'ok', false,
          'conflict', true,
          'message', 'Corrected session time overlaps an upcoming reservation.',
          'conflictData', v_conflict
        );

        perform public.rd_record_mutation_result(
          v_mutation_id,
          'SESSION',
          v_session.id,
          'edit_session_start_time',
          p_payload,
          v_result,
          v_actor,
          p_client_timestamp
        );

        insert into public.operational_events (
          id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid
        )
        values (
          'evt_' || replace(gen_random_uuid()::text, '-', ''),
          v_mutation_id,
          'SESSION',
          v_session.id,
          'CONFLICT_CREATED',
          v_result,
          v_actor
        );

        return v_result;
      end if;
    end if;
  end if;

  update public.sessions
  set actual_start_time = v_corrected_start,
      start_time = case
        when v_session.booking_id is null then v_corrected_start
        else v_session.start_time
      end,
      current_end_time = case
        when v_session.booking_id is null then v_corrected_end
        else v_session.current_end_time
      end,
      end_time = case
        when v_session.booking_id is null then v_corrected_end
        else v_session.end_time
      end,
      version = version + 1
  where id = v_session.id;

  if v_session.booking_id is not null then
    update public.bookings
    set actual_start_time = v_corrected_start,
        version = version + 1
    where id = v_session.booking_id;
  end if;

  v_result := jsonb_build_object(
    'ok', true,
    'session', public.rd_session_json(v_session.id)
  );

  perform public.rd_record_mutation_result(
    v_mutation_id,
    'SESSION',
    v_session.id,
    'edit_session_start_time',
    p_payload,
    v_result,
    v_actor,
    p_client_timestamp
  );

  insert into public.operational_events (
    id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid
  )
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

revoke all on function public.rd_edit_session_start_time(jsonb, text, timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function public.rd_edit_session_start_time(jsonb, text, timestamptz)
  to authenticated, service_role;

commit;
