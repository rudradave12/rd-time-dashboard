-- ==============================================================================
-- Migration: 20261221120000_rd_phase1_edit_start_time_hardening.sql
-- RD TIME DASHBOARD — PHASE 1: Edit Start Time Final Production Hardening
--
-- Scope (Additive Only; preserves 20261221100000_rd_phase1_edit_start_time.sql):
--   Hardens `public.rd_edit_session_start_time(jsonb, text, timestamptz)`:
--     1. Canonical lock order (`stations` -> `sessions` -> optional `bookings`)
--        matching `create_booking` / `create_session` to eliminate TOCTOU booking
--        overlap races and cross-transaction deadlocks.
--     2. Handles concurrent `transfer_session` station changes safely during locking.
--     3. Casts `expectedVersion` to `bigint` matching `sessions.version` schema.
--     4. Safely validates `overrideConflict` boolean inputs without raw 22P02 cast crashes.
--     5. Uses explicit domain errcodes (`P0002`, `22023`, `40001`, `42501`).
--     6. Returns `'booking', public.rd_booking_json(v_session.booking_id)` alongside
--        `'session'` when a linked advance booking is updated so client IndexedDB
--        caches, realtime listeners, and backup payloads remain synchronized.
--     7. Enforces positive `planned_duration_minutes` on FIXED sessions.
--     8. Preserves `service_role`-only execution grant + PostgREST schema reload.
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
    nullif(auth.jwt()->>'sub', ''),
    case when auth.role() = 'service_role' then 'service_role' else '' end
  );
  v_mutation_id text := coalesce(
    nullif(trim(p_mutation_id), ''),
    'mut_' || replace(gen_random_uuid()::text, '-', '')
  );
  v_existing jsonb;
  v_station_id text;
  v_session public.sessions%rowtype;
  v_other_booking public.bookings%rowtype;
  v_session_id text;
  v_expected_version bigint;
  v_override_conflict boolean := false;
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
  if auth.role() <> 'service_role' and (not public.is_rd_firebase_staff() or v_actor = '') then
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

  -- Canonical lock acquisition: lock owning station BEFORE sessions row
  -- so concurrent create_booking / create_session calls cannot slip past
  -- the overlap check or deadlock against inverted lock order.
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

  if v_session.station_id <> v_station_id then
    perform 1 from public.stations where id = v_session.station_id for update;
  end if;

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
      );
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

notify pgrst, 'reload schema';

commit;
