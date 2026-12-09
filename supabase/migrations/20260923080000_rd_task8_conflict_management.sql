-- ==============================================================================
-- Migration: 20260923080000_rd_task8_conflict_management.sql
-- TASK 8: Final Conflict Handling + Counter/Admin Exception Management
--
-- Key Highlights:
-- 1. Full interval validation across bookings & active sessions on reschedule/update.
-- 2. Proper handling for 'update_booking', 'reschedule_booking', 'transfer_booking'.
-- 3. Operational audit event dispatch ('BOOKING_RESCHEDULED', 'BOOKING_TRANSFERRED', 'CONFLICT_CREATED').
-- 4. No orphan records, clean error return, token preservation untouched.
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.rd_apply_mutation_core(
  p_operation text,
  p_payload jsonb DEFAULT '{}'::jsonb,
  p_mutation_id text DEFAULT NULL::text,
  p_client_timestamp timestamptz DEFAULT NULL::timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_actor text := coalesce(nullif(auth.jwt()->>'sub', ''), case when auth.role() = 'service_role' then 'service_role' else '' end);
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
  v_token_number integer;
  v_token_display text;
  v_business_date date;
  v_is_short_gap boolean := false;
BEGIN
  IF not public.is_rd_firebase_staff() or v_actor = '' THEN
    RAISE EXCEPTION 'Authenticated RD Dashboard staff access is required.' USING errcode = '42501';
  END IF;

  SELECT result INTO v_existing
  FROM public.mutation_receipts
  WHERE mutation_id = v_mutation_id and actor_uid = v_actor;
  IF found THEN
    RETURN v_existing;
  END IF;

  IF exists (SELECT 1 FROM public.mutation_receipts WHERE mutation_id = v_mutation_id) THEN
    RAISE EXCEPTION 'Mutation ID belongs to another user.' USING errcode = '42501';
  END IF;

  -- Authoritatively auto-end any sessions that finished their 10-minute grace or reached 11:30 PM
  PERFORM public.rd_auto_end_midnight_sessions();

  IF p_operation = 'create_session' THEN
    v_target_station_id := nullif(p_payload->>'stationId', '');
    IF v_target_station_id is null THEN
      RAISE EXCEPTION 'stationId is required.';
    END IF;
    SELECT * INTO v_station FROM public.stations WHERE id = v_target_station_id FOR UPDATE;
    IF not found THEN RAISE EXCEPTION 'Station % not found.', v_target_station_id; END IF;
    IF v_station.status = 'maintenance' THEN RAISE EXCEPTION 'Station % is under maintenance.', v_station.name; END IF;
    IF exists (SELECT 1 FROM public.sessions WHERE station_id = v_station.id and status in ('active', 'paused')) THEN
      RAISE EXCEPTION 'Station % is already in an active session.', v_station.name;
    END IF;
    SELECT * INTO v_setup FROM public.setup_types WHERE id = coalesce(nullif(p_payload->>'setupTypeId', ''), v_station.setup_type_id);
    IF not found THEN RAISE EXCEPTION 'Setup type not found.'; END IF;
    v_player_count := greatest(1, coalesce((p_payload->>'playerCount')::integer, 1));
    IF not (v_player_count = any(v_setup.allowed_player_counts)) THEN
      RAISE EXCEPTION 'Player count % is not supported for %.', v_player_count, v_station.name;
    END IF;
    v_mode := CASE WHEN upper(coalesce(p_payload->>'mode', 'FIXED')) = 'OPEN_TIMER' THEN 'OPEN_TIMER' ELSE 'FIXED' END;
    v_duration := CASE WHEN v_mode = 'OPEN_TIMER' THEN 0 ELSE coalesce((p_payload->>'plannedDurationMinutes')::integer, 60) END;

    v_start := v_now;
    v_is_short_gap := coalesce((p_payload->>'isShortGap')::boolean, false);

    -- Strict duration rule: 60-300 minutes, 30m increments, OR valid short gap justified by upcoming booking
    IF v_mode = 'FIXED' THEN
      IF (v_duration < 60 or mod(v_duration, 30) <> 0) THEN
        IF v_duration < 10 or v_duration > 300 THEN
          RAISE EXCEPTION 'Session duration must be at least 10 minutes and cannot exceed 5 hours.';
        END IF;

        -- Authoritative verification: Must have an upcoming confirmed booking on this station
        -- and the session must complete at least 5 minutes before that booking starts!
        SELECT * INTO v_other_booking FROM public.bookings
        WHERE station_id = v_station.id
          and status in ('SCHEDULED', 'READY')
          and id is distinct from nullif(p_payload->>'bookingId', '')
          and scheduled_start_time >= v_start
        ORDER BY scheduled_start_time asc LIMIT 1;

        IF not found THEN
          RAISE EXCEPTION 'Session duration (% minutes) below 60m is only permitted when justified by an upcoming confirmed booking.', v_duration;
        END IF;

        IF (v_start + make_interval(mins => v_duration) + interval '5 minutes') > v_other_booking.scheduled_start_time THEN
          RAISE EXCEPTION 'Short-gap session exceeds available time. Must finish at least 5 minutes before booking at %.', to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM');
        END IF;

        v_is_short_gap := true;
      ELSIF v_duration > 300 THEN
        RAISE EXCEPTION 'Initial session duration cannot exceed 5 hours.';
      END IF;
    END IF;

    v_start := v_now;
    v_close := (((v_start at time zone 'Asia/Kolkata')::date)::timestamp + time '23:30') at time zone 'Asia/Kolkata';
    IF v_start < (((v_start at time zone 'Asia/Kolkata')::date)::timestamp + time '10:00') at time zone 'Asia/Kolkata' THEN
      RAISE EXCEPTION 'Session cannot start before operating hours (10:00 AM).';
    END IF;
    IF v_start >= v_close THEN RAISE EXCEPTION 'Session cannot start at or after closing time (11:30 PM).'; END IF;

    -- Open Timer 10-minute closing buffer
    IF v_mode = 'OPEN_TIMER' AND (v_start + interval '10 minutes') > v_close THEN
      RAISE EXCEPTION 'Open Timer cannot be started within 10 minutes of 11:30 PM closing time.';
    END IF;

    v_end := CASE WHEN v_mode = 'FIXED' THEN v_start + make_interval(mins => v_duration) ELSE null END;
    IF v_end is not null and v_end > v_close THEN RAISE EXCEPTION 'Session cannot extend beyond closing time (11:30 PM).'; END IF;

    -- Full-interval conflict check with 1-minute internal safety buffer for FIXED sessions
    IF v_end is not null and not coalesce((p_payload->>'overrideConflict')::boolean, false) THEN
      SELECT * INTO v_other_booking FROM public.bookings
      WHERE station_id = v_station.id
        and status in ('SCHEDULED', 'READY')
        and id is distinct from nullif(p_payload->>'bookingId', '')
        and scheduled_start_time < (v_end + CASE WHEN v_is_short_gap THEN interval '5 minutes' ELSE interval '1 minute' END)
        and scheduled_end_time > v_start
      ORDER BY scheduled_start_time asc LIMIT 1;
      IF found THEN
        v_conflict := public.rd_conflict_json(v_station.id, 'SESSION_VS_BOOKING',
          jsonb_build_object('id', 'pending', 'type', 'SESSION', 'name', coalesce(nullif(p_payload->>'customerName', ''), 'Customer'), 'stationId', v_station.id, 'stationName', v_station.name, 'startTime', v_start, 'endTime', v_end, 'playerCount', v_player_count, 'status', 'active'),
          jsonb_build_object('id', v_other_booking.id, 'type', 'BOOKING', 'name', v_other_booking.customer_name, 'stationId', v_station.id, 'stationName', v_station.name, 'startTime', v_other_booking.scheduled_start_time, 'endTime', v_other_booking.scheduled_end_time, 'playerCount', v_other_booking.player_count, 'status', v_other_booking.status),
          greatest(0, floor(extract(epoch from (v_end - v_other_booking.scheduled_start_time)) / 60)::integer),
          format('Station %s has a reservation at %s.', v_station.name, to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM'))
        );
        INSERT INTO public.sync_conflicts (entity_type, entity_id, conflict_type, local_payload, authoritative_payload)
        VALUES ('SESSION', null, 'SESSION_VS_BOOKING', p_payload, public.rd_booking_json(v_other_booking.id));
        v_result := jsonb_build_object('ok', false, 'conflict', true, 'message', 'Session overlaps an upcoming booking.', 'conflictData', v_conflict);
        PERFORM public.rd_record_mutation_result(v_mutation_id, 'SESSION', null, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
        INSERT INTO public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
        VALUES ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'SESSION', coalesce(nullif(p_payload->>'stationId', ''), 'pending'), 'CONFLICT_CREATED', v_result, v_actor);
        RETURN v_result;
      END IF;
    END IF;

    -- Strict conflict check for OPEN_TIMER: Any upcoming booking today strictly blocks Open Timer on this physical setup!
    IF v_mode = 'OPEN_TIMER' AND not coalesce((p_payload->>'overrideConflict')::boolean, false) THEN
      SELECT * INTO v_other_booking FROM public.bookings
      WHERE station_id = v_station.id
        and status in ('SCHEDULED', 'READY', 'ACTIVE')
        and scheduled_start_time >= v_start
        and scheduled_start_time <= v_close
      ORDER BY scheduled_start_time asc LIMIT 1;

      IF found THEN
        v_conflict := public.rd_conflict_json(v_station.id, 'SESSION_VS_BOOKING',
          jsonb_build_object('id', 'pending', 'type', 'SESSION', 'name', coalesce(nullif(p_payload->>'customerName', ''), 'Customer'), 'stationId', v_station.id, 'stationName', v_station.name, 'startTime', v_start, 'mode', 'OPEN_TIMER', 'playerCount', v_player_count, 'status', 'active'),
          jsonb_build_object('id', v_other_booking.id, 'type', 'BOOKING', 'name', v_other_booking.customer_name, 'stationId', v_station.id, 'stationName', v_station.name, 'startTime', v_other_booking.scheduled_start_time, 'endTime', v_other_booking.scheduled_end_time, 'playerCount', v_other_booking.player_count, 'status', v_other_booking.status),
          greatest(0, floor(extract(epoch from (v_other_booking.scheduled_start_time - v_start)) / 60)::integer),
          format('Station %s has an upcoming booking at %s (%s). Open Timer is not permitted on this setup.', v_station.name, to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM'), v_other_booking.customer_name)
        );
        INSERT INTO public.sync_conflicts (entity_type, entity_id, conflict_type, local_payload, authoritative_payload)
        VALUES ('SESSION', null, 'SESSION_VS_BOOKING', p_payload, public.rd_booking_json(v_other_booking.id));
        v_result := jsonb_build_object('ok', false, 'conflict', true, 'message', format('Station %s has an upcoming booking at %s (%s). Open Timer cannot be started.', v_station.name, to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM'), v_other_booking.customer_name), 'conflictData', v_conflict);
        PERFORM public.rd_record_mutation_result(v_mutation_id, 'SESSION', null, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
        INSERT INTO public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
        VALUES ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'SESSION', coalesce(nullif(p_payload->>'stationId', ''), 'pending'), 'CONFLICT_CREATED', v_result, v_actor);
        RETURN v_result;
      END IF;
    END IF;

    v_session_id := 'ses_' || replace(gen_random_uuid()::text, '-', '');
    v_customer_name := coalesce(nullif(btrim(p_payload->>'customerName'), ''), 'Customer');
    v_customer_phone := nullif(btrim(p_payload->>'customerPhone'), '');
    v_group_id := nullif(p_payload->>'groupId', '');
    v_business_date := (v_start at time zone 'Asia/Kolkata')::date;

    -- Token assignment logic:
    -- If starting an existing booking, inherit the booking's token
    IF nullif(p_payload->>'bookingId', '') is not null THEN
      SELECT * INTO v_other_booking FROM public.bookings WHERE id = p_payload->>'bookingId';
      IF found THEN
        v_token_number := v_other_booking.token_number;
        v_token_display := v_other_booking.token_display;
        v_business_date := coalesce(v_other_booking.business_date, v_business_date);
      END IF;
      IF v_token_number is null THEN
        SELECT token_num, token_disp INTO v_token_number, v_token_display
        FROM public.rd_get_or_create_group_token(coalesce(v_group_id, v_other_booking.group_id), v_business_date);
        IF v_other_booking.id is not null THEN
          UPDATE public.bookings SET token_number = v_token_number, token_display = v_token_display, business_date = v_business_date WHERE id = v_other_booking.id;
        END IF;
      END IF;
    ELSE
      -- New Regular Session or Open Timer
      SELECT token_num, token_disp INTO v_token_number, v_token_display
      FROM public.rd_get_or_create_group_token(v_group_id, v_business_date);
    END IF;

    IF v_group_id is not null THEN
      INSERT INTO public.booking_groups (id, name, customer_name, customer_phone, token_number, token_display, business_date)
      VALUES (
        v_group_id,
        coalesce(nullif(btrim(p_payload->>'groupName'), ''), v_customer_name),
        v_customer_name,
        v_customer_phone,
        v_token_number,
        v_token_display,
        v_business_date
      )
      ON CONFLICT (id) DO UPDATE SET
        token_number = coalesce(public.booking_groups.token_number, excluded.token_number),
        token_display = coalesce(public.booking_groups.token_display, excluded.token_display),
        business_date = coalesce(public.booking_groups.business_date, excluded.business_date);
    END IF;

    INSERT INTO public.sessions (
      id, station_id, setup_type_id, setup_title, platform, tier, player_count, initial_player_count,
      mode, planned_duration_minutes, start_time, end_time, actual_start_time, current_end_time,
      customer_name, customer_phone, booking_id, group_id, start_method,
      token_number, token_display, business_date
    ) VALUES (
      v_session_id, v_station.id, v_setup.id, v_setup.title, v_setup.platform, v_station.tier, v_player_count, v_player_count,
      v_mode, v_duration, v_start, v_end, v_start, v_end,
      v_customer_name, v_customer_phone, nullif(p_payload->>'bookingId', ''), v_group_id, 'MANUAL',
      v_token_number, v_token_display, v_business_date
    );
    IF nullif(p_payload->>'bookingId', '') is not null THEN
      UPDATE public.bookings SET status = 'ACTIVE', session_id = v_session_id, actual_start_time = v_start, start_method = 'MANUAL', version = version + 1 WHERE id = p_payload->>'bookingId';
    END IF;
    v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session_id));
    v_event_type := 'SESSION_STARTED';

  ELSIF p_operation = 'pause_session' THEN
    SELECT * INTO v_session FROM public.sessions WHERE id = p_payload->>'sessionId' FOR UPDATE;
    IF not found THEN RAISE EXCEPTION 'Session not found.'; END IF;
    IF v_session.status = 'paused' THEN
      v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));
    ELSE
      IF v_session.status <> 'active' THEN RAISE EXCEPTION 'Cannot pause session with status %.', v_session.status; END IF;
      INSERT INTO public.session_pause_intervals (id, session_id, paused_at)
      VALUES ('psi_' || replace(gen_random_uuid()::text, '-', ''), v_session.id, v_now);
      UPDATE public.sessions SET is_paused = true, current_pause_start = v_now, status = 'paused', version = version + 1 WHERE id = v_session.id;
      v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));
      v_event_type := 'SESSION_PAUSED';
    END IF;

  ELSIF p_operation = 'resume_session' THEN
    SELECT * INTO v_session FROM public.sessions WHERE id = p_payload->>'sessionId' FOR UPDATE;
    IF not found THEN RAISE EXCEPTION 'Session not found.'; END IF;
    IF not v_session.is_paused or v_session.current_pause_start is null THEN RAISE EXCEPTION 'Session is not currently paused.'; END IF;
    v_pause_seconds := greatest(1, round(extract(epoch from (v_now - v_session.current_pause_start)))::integer);
    v_end := CASE WHEN v_session.mode = 'FIXED' THEN v_session.current_end_time + make_interval(secs => v_pause_seconds) ELSE null END;
    UPDATE public.session_pause_intervals SET resumed_at = v_now, duration_seconds = v_pause_seconds WHERE session_id = v_session.id and resumed_at is null;
    UPDATE public.sessions
      SET is_paused = false, current_pause_start = null, total_pause_seconds = total_pause_seconds + v_pause_seconds,
          current_end_time = v_end, end_time = v_end, status = 'active', version = version + 1
      WHERE id = v_session.id;
    v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));
    v_event_type := 'SESSION_RESUMED';

  ELSIF p_operation = 'extend_session' THEN
    SELECT * INTO v_session FROM public.sessions WHERE id = p_payload->>'sessionId' FOR UPDATE;
    IF not found THEN RAISE EXCEPTION 'Session not found.'; END IF;
    IF v_session.mode = 'OPEN_TIMER' THEN RAISE EXCEPTION 'Cannot extend an Open Timer session.'; END IF;
    IF v_session.status not in ('active', 'paused') THEN RAISE EXCEPTION 'Cannot extend session with status %.', v_session.status; END IF;
    v_added_minutes := (p_payload->>'addedMinutes')::integer;
    IF v_added_minutes not in (30, 60, 90) THEN RAISE EXCEPTION 'Extensions must be 30, 60, or 90 minutes.'; END IF;
    IF (v_session.planned_duration_minutes + v_added_minutes) > 300 THEN
      RAISE EXCEPTION 'Total session duration cannot exceed 300 minutes (5 hours).';
    END IF;

    v_end := v_session.current_end_time + make_interval(mins => v_added_minutes);
    v_close := (((v_session.actual_start_time at time zone 'Asia/Kolkata')::date)::timestamp + time '23:30') at time zone 'Asia/Kolkata';
    IF v_end > v_close THEN RAISE EXCEPTION 'Extension cannot extend session beyond closing time (11:30 PM).'; END IF;

    -- Conflict check with 1-minute internal safety buffer
    IF not coalesce((p_payload->>'overrideConflict')::boolean, false) THEN
      SELECT * INTO v_other_booking FROM public.bookings
      WHERE station_id = v_session.station_id
        and status in ('SCHEDULED', 'READY')
        and id is distinct from v_session.booking_id
        and scheduled_start_time < (v_end + interval '1 minute')
        and scheduled_end_time > v_session.current_end_time
      ORDER BY scheduled_start_time asc LIMIT 1;
      IF found THEN
        v_conflict := public.rd_conflict_json(v_session.station_id, 'EXTENSION_VS_BOOKING',
          jsonb_build_object('id', v_session.id, 'type', 'SESSION', 'name', v_session.customer_name, 'stationId', v_session.station_id, 'startTime', v_session.actual_start_time, 'endTime', v_end),
          jsonb_build_object('id', v_other_booking.id, 'type', 'BOOKING', 'name', v_other_booking.customer_name, 'stationId', v_other_booking.station_id, 'startTime', v_other_booking.scheduled_start_time, 'endTime', v_other_booking.scheduled_end_time),
          greatest(0, floor(extract(epoch from (v_end - v_other_booking.scheduled_start_time)) / 60)::integer),
          format('Extension overlaps upcoming booking at %s.', to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM'))
        );
        v_result := jsonb_build_object('ok', false, 'conflict', true, 'message', 'Extension overlaps an upcoming booking.', 'conflictData', v_conflict);
        PERFORM public.rd_record_mutation_result(v_mutation_id, 'SESSION', v_session.id, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
        RETURN v_result;
      END IF;
    END IF;

    INSERT INTO public.session_extensions (id, session_id, added_minutes)
    VALUES ('ext_' || replace(gen_random_uuid()::text, '-', ''), v_session.id, v_added_minutes);

    UPDATE public.sessions
    SET planned_duration_minutes = planned_duration_minutes + v_added_minutes,
        current_end_time = v_end,
        end_time = v_end,
        version = version + 1
    WHERE id = v_session.id;

    v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));
    v_event_type := 'SESSION_EXTENDED';

  ELSIF p_operation = 'change_player_count' THEN
    SELECT * INTO v_session FROM public.sessions WHERE id = p_payload->>'sessionId' FOR UPDATE;
    IF not found THEN RAISE EXCEPTION 'Session not found.'; END IF;
    IF v_session.status not in ('active', 'paused') THEN RAISE EXCEPTION 'Cannot change player count of inactive session.'; END IF;
    SELECT * INTO v_setup FROM public.setup_types WHERE id = v_session.setup_type_id;
    v_new_count := (p_payload->>'newPlayerCount')::integer;
    IF not (v_new_count = any(v_setup.allowed_player_counts)) THEN RAISE EXCEPTION 'Player count % not supported for this setup.', v_new_count; END IF;
    IF v_new_count = v_session.player_count THEN
      v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));
    ELSE
      INSERT INTO public.session_player_changes (id, session_id, delta, new_player_count, changed_at)
      VALUES ('spc_' || replace(gen_random_uuid()::text, '-', ''), v_session.id, v_new_count - v_session.player_count, v_new_count, v_now);
      UPDATE public.sessions SET player_count = v_new_count, version = version + 1 WHERE id = v_session.id;
      v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));
      v_event_type := 'PLAYER_COUNT_CHANGED';
    END IF;

  ELSIF p_operation = 'transfer_session' THEN
    SELECT * INTO v_session FROM public.sessions WHERE id = p_payload->>'sessionId' FOR UPDATE;
    IF not found THEN RAISE EXCEPTION 'Session not found.'; END IF;
    IF v_session.status not in ('active', 'paused') THEN RAISE EXCEPTION 'Cannot transfer session with status %.', v_session.status; END IF;

    v_target_station_id := nullif(p_payload->>'targetStationId', '');
    IF v_target_station_id is null THEN RAISE EXCEPTION 'targetStationId is required.'; END IF;
    IF v_target_station_id = v_session.station_id THEN RAISE EXCEPTION 'Cannot transfer to the same station.'; END IF;

    SELECT * INTO v_station FROM public.stations WHERE id = v_target_station_id FOR UPDATE;
    IF not found THEN RAISE EXCEPTION 'Target station % not found.', v_target_station_id; END IF;
    IF v_station.status = 'maintenance' THEN RAISE EXCEPTION 'Target station % is under maintenance.', v_station.name; END IF;

    SELECT * INTO v_setup FROM public.setup_types WHERE id = v_station.setup_type_id;
    IF not (v_session.player_count = any(v_setup.allowed_player_counts)) THEN
      RAISE EXCEPTION 'Session player count (% players) exceeds target setup capacity.', v_session.player_count;
    END IF;

    IF exists (SELECT 1 FROM public.sessions WHERE station_id = v_station.id and status in ('active', 'paused') and id <> v_session.id) THEN
      RAISE EXCEPTION 'Target station % already has an active session.', v_station.name;
    END IF;

    -- Conflict check with 1-minute internal safety buffer
    IF v_session.mode = 'FIXED' and v_session.current_end_time is not null and not coalesce((p_payload->>'overrideConflict')::boolean, false) THEN
      SELECT * INTO v_other_booking FROM public.bookings
      WHERE station_id = v_station.id
        and status in ('SCHEDULED', 'READY')
        and id is distinct from v_session.booking_id
        and scheduled_start_time < (v_session.current_end_time + interval '1 minute')
        and scheduled_end_time > v_now
      ORDER BY scheduled_start_time asc LIMIT 1;
      IF found THEN
        v_conflict := public.rd_conflict_json(v_station.id, 'TRANSFER_VS_BOOKING',
          jsonb_build_object('id', v_session.id, 'type', 'SESSION', 'name', v_session.customer_name, 'stationId', v_station.id, 'stationName', v_station.name, 'startTime', v_session.actual_start_time, 'endTime', v_session.current_end_time, 'playerCount', v_session.player_count, 'status', 'active'),
          jsonb_build_object('id', v_other_booking.id, 'type', 'BOOKING', 'name', v_other_booking.customer_name, 'stationId', v_other_booking.station_id, 'stationName', v_station.name, 'startTime', v_other_booking.scheduled_start_time, 'endTime', v_other_booking.scheduled_end_time, 'playerCount', v_other_booking.player_count, 'status', v_other_booking.status),
          greatest(0, floor(extract(epoch from (v_session.current_end_time - v_other_booking.scheduled_start_time)) / 60)::integer),
          format('Target station %s has a reservation at %s.', v_station.name, to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM'))
        );
        INSERT INTO public.sync_conflicts (entity_type, entity_id, conflict_type, local_payload, authoritative_payload)
        VALUES ('SESSION', v_session.id, 'TRANSFER_VS_BOOKING', p_payload, public.rd_booking_json(v_other_booking.id));
        v_result := jsonb_build_object('ok', false, 'conflict', true, 'message', 'Transfer collides with an upcoming reservation on target station.', 'conflictData', v_conflict);
        PERFORM public.rd_record_mutation_result(v_mutation_id, 'SESSION', v_session.id, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
        RETURN v_result;
      END IF;
    END IF;

    INSERT INTO public.session_transfers (
      id, session_id, from_station_id, from_station_name, to_station_id, to_station_name, reason, mark_source_out_of_service, transferred_at, created_at
    ) VALUES (
      'st_' || replace(gen_random_uuid()::text, '-', ''),
      v_session.id,
      v_session.station_id,
      coalesce((SELECT name FROM public.stations WHERE id = v_session.station_id), v_session.station_id),
      v_station.id,
      v_station.name,
      coalesce(nullif(btrim(p_payload->>'reason'), ''), 'Staff Adjustment'),
      coalesce((p_payload->>'markSourceOutOfService')::boolean, false),
      v_now,
      v_now
    );

    -- Token fields are preserved untouched across station transfer
    UPDATE public.sessions
    SET station_id = v_station.id,
        setup_type_id = v_setup.id,
        setup_title = v_setup.title,
        platform = v_setup.platform,
        tier = v_station.tier,
        version = version + 1
    WHERE id = v_session.id;

    IF v_session.booking_id is not null THEN
      UPDATE public.bookings
      SET station_id = v_station.id,
          setup_type_id = v_setup.id,
          setup_title = v_setup.title,
          platform = v_setup.platform,
          version = version + 1
      WHERE id = v_session.booking_id;
    END IF;

    IF coalesce((p_payload->>'markSourceOutOfService')::boolean, false) THEN
      UPDATE public.stations
      SET status = 'maintenance'
      WHERE id = v_session.station_id;
    END IF;

    v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));
    v_event_type := 'SESSION_TRANSFERRED';

  ELSIF p_operation = 'end_session' THEN
    SELECT * INTO v_session FROM public.sessions WHERE id = p_payload->>'sessionId' FOR UPDATE;
    IF not found THEN RAISE EXCEPTION 'Session not found.'; END IF;
    IF v_session.status <> 'completed' THEN
      IF v_session.is_paused and v_session.current_pause_start is not null THEN
        v_pause_seconds := greatest(0, round(extract(epoch from (v_now - v_session.current_pause_start)))::integer);
        UPDATE public.session_pause_intervals SET resumed_at = v_now, duration_seconds = v_pause_seconds WHERE session_id = v_session.id and resumed_at is null;
        UPDATE public.sessions SET total_pause_seconds = total_pause_seconds + v_pause_seconds WHERE id = v_session.id;
      END IF;
      UPDATE public.sessions SET status = 'completed', is_paused = false, current_pause_start = null, final_end_time = v_now, completed_at = v_now, version = version + 1 WHERE id = v_session.id;
      IF v_session.booking_id is not null THEN UPDATE public.bookings SET status = 'COMPLETED', version = version + 1 WHERE id = v_session.booking_id; END IF;
      v_event_type := 'SESSION_ENDED';
    END IF;
    v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));

  ELSIF p_operation = 'create_booking' THEN
    v_target_station_id := nullif(p_payload->>'stationId', '');
    IF v_target_station_id is null THEN RAISE EXCEPTION 'stationId is required.'; END IF;
    SELECT * INTO v_station FROM public.stations WHERE id = v_target_station_id FOR UPDATE;
    IF not found THEN RAISE EXCEPTION 'Station not found.'; END IF;
    SELECT * INTO v_setup FROM public.setup_types WHERE id = v_station.setup_type_id;
    v_player_count := greatest(1, coalesce((p_payload->>'playerCount')::integer, 1));
    IF not (v_player_count = any(v_setup.allowed_player_counts)) THEN RAISE EXCEPTION 'Player count exceeds setup capacity.'; END IF;

    v_start := (p_payload->>'scheduledStartTime')::timestamptz;
    v_duration := (p_payload->>'durationMinutes')::integer;
    -- Strict duration rule: 60-300 minutes, 30m increments (no 30m session, no >5h)
    IF v_duration < 60 or v_duration > 300 or mod(v_duration, 30) <> 0 THEN
      RAISE EXCEPTION 'Booking duration must be between 60 minutes and 5 hours in 30-minute increments.';
    END IF;

    v_end := v_start + make_interval(mins => v_duration);
    v_close := (((v_start at time zone 'Asia/Kolkata')::date)::timestamp + time '23:30') at time zone 'Asia/Kolkata';
    IF v_start < (((v_start at time zone 'Asia/Kolkata')::date)::timestamp + time '10:00') at time zone 'Asia/Kolkata' or v_end > v_close THEN
      RAISE EXCEPTION 'Booking must fit within 10:00 AM to 11:30 PM operating hours.';
    END IF;

    -- Conflict check with active sessions
    IF exists (
      SELECT 1 FROM public.sessions
      WHERE station_id = v_station.id
        and status in ('active', 'paused')
        and (current_end_time is null or current_end_time > (v_start - interval '1 minute'))
        and actual_start_time < (v_end + interval '1 minute')
    ) AND not coalesce((p_payload->>'allowConflict')::boolean, false) THEN
      v_result := jsonb_build_object('ok', false, 'conflict', true, 'message', 'Booking overlaps an active playing session.', 'conflictData', jsonb_build_object('type', 'BOOKING_VS_SESSION', 'stationId', v_station.id));
      PERFORM public.rd_record_mutation_result(v_mutation_id, 'BOOKING', null, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
      INSERT INTO public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid) VALUES ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'BOOKING', v_station.id, 'CONFLICT_CREATED', v_result, v_actor);
      RETURN v_result;
    END IF;

    -- Conflict check with 1-minute internal safety buffer against other bookings
    SELECT * INTO v_other_booking FROM public.bookings
    WHERE station_id = v_station.id
      and status in ('SCHEDULED', 'READY', 'ACTIVE')
      and scheduled_start_time < (v_end + interval '1 minute')
      and scheduled_end_time > (v_start - interval '1 minute')
    ORDER BY scheduled_start_time asc LIMIT 1;

    IF found and not coalesce((p_payload->>'allowConflict')::boolean, false) THEN
      v_conflict := public.rd_conflict_json(v_station.id, 'BOOKING_VS_BOOKING',
        jsonb_build_object('id', 'pending', 'type', 'BOOKING', 'name', coalesce(nullif(p_payload->>'customerName', ''), 'Customer'), 'stationId', v_station.id, 'stationName', v_station.name, 'startTime', v_start, 'endTime', v_end, 'playerCount', v_player_count, 'status', 'SCHEDULED'),
        jsonb_build_object('id', v_other_booking.id, 'type', 'BOOKING', 'name', v_other_booking.customer_name, 'stationId', v_station.id, 'stationName', v_station.name, 'startTime', v_other_booking.scheduled_start_time, 'endTime', v_other_booking.scheduled_end_time, 'playerCount', v_other_booking.player_count, 'status', v_other_booking.status),
        greatest(0, floor(extract(epoch from least(v_end, v_other_booking.scheduled_end_time) - greatest(v_start, v_other_booking.scheduled_start_time)) / 60)::integer), 'Booking overlaps an existing reservation.');
      INSERT INTO public.sync_conflicts (entity_type, entity_id, conflict_type, local_payload, authoritative_payload) VALUES ('BOOKING', null, 'BOOKING_VS_BOOKING', p_payload, public.rd_booking_json(v_other_booking.id));
      v_result := jsonb_build_object('ok', false, 'conflict', true, 'message', 'Booking overlaps an existing reservation.', 'conflictData', v_conflict);
      PERFORM public.rd_record_mutation_result(v_mutation_id, 'BOOKING', null, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
      INSERT INTO public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid) VALUES ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'BOOKING', coalesce(nullif(p_payload->>'stationId', ''), 'pending'), 'CONFLICT_CREATED', v_result, v_actor);
      RETURN v_result;
    END IF;

    v_group_id := nullif(p_payload->>'groupId', '');
    v_business_date := (v_start at time zone 'Asia/Kolkata')::date;

    -- Token assignment logic:
    -- If group_id is provided, get or create the shared group token
    IF v_group_id is not null THEN
      SELECT token_num, token_disp INTO v_token_number, v_token_display
      FROM public.rd_get_or_create_group_token(v_group_id, v_business_date);

      INSERT INTO public.booking_groups (id, name, customer_name, customer_phone, token_number, token_display, business_date)
      VALUES (
        v_group_id,
        coalesce(nullif(btrim(p_payload->>'groupName'), ''), coalesce(nullif(btrim(p_payload->>'customerName'), ''), 'Group')),
        coalesce(nullif(btrim(p_payload->>'customerName'), ''), 'Customer'),
        nullif(btrim(p_payload->>'customerPhone'), ''),
        v_token_number,
        v_token_display,
        v_business_date
      )
      ON CONFLICT (id) DO UPDATE SET
        token_number = coalesce(public.booking_groups.token_number, excluded.token_number),
        token_display = coalesce(public.booking_groups.token_display, excluded.token_display),
        business_date = coalesce(public.booking_groups.business_date, excluded.business_date);
    ELSE
      SELECT token_num, token_disp INTO v_token_number, v_token_display
      FROM public.rd_generate_daily_token(v_business_date);
    END IF;

    v_booking_id := 'bok_' || replace(gen_random_uuid()::text, '-', '');
    INSERT INTO public.bookings (
      id, station_id, setup_type_id, setup_title, platform, tier, player_count,
      scheduled_date, scheduled_start_time, scheduled_end_time, duration_minutes,
      customer_name, customer_phone, group_id, group_name, start_method,
      token_number, token_display, business_date
    ) VALUES (
      v_booking_id, v_station.id, v_setup.id, v_setup.title, v_setup.platform, v_station.tier, v_player_count,
      v_business_date, v_start, v_end, v_duration,
      coalesce(nullif(btrim(p_payload->>'customerName'), ''), 'Customer'), nullif(btrim(p_payload->>'customerPhone'), ''),
      v_group_id, nullif(p_payload->>'groupName', ''), 'MANUAL',
      v_token_number, v_token_display, v_business_date
    );
    v_result := jsonb_build_object('ok', true, 'booking', public.rd_booking_json(v_booking_id));
    v_event_type := 'BOOKING_CREATED';

  ELSIF p_operation in ('update_booking', 'reschedule_booking', 'transfer_booking') THEN
    SELECT * INTO v_booking FROM public.bookings WHERE id = p_payload->>'bookingId' FOR UPDATE;
    IF not found THEN RAISE EXCEPTION 'Booking not found.'; END IF;
    IF v_booking.status not in ('SCHEDULED', 'READY') THEN RAISE EXCEPTION 'Cannot modify booking with status %.', v_booking.status; END IF;
    v_station := (SELECT s FROM public.stations s WHERE s.id = coalesce(nullif(p_payload->>'stationId', ''), nullif(p_payload->>'targetStationId', ''), v_booking.station_id));
    SELECT * INTO v_setup FROM public.setup_types WHERE id = v_station.setup_type_id;
    v_player_count := greatest(1, coalesce((p_payload->>'playerCount')::integer, v_booking.player_count));
    IF not (v_player_count = any(v_setup.allowed_player_counts)) THEN RAISE EXCEPTION 'Player count exceeds setup capacity.'; END IF;

    v_start := coalesce((p_payload->>'scheduledStartTime')::timestamptz, v_booking.scheduled_start_time);
    v_duration := coalesce((p_payload->>'durationMinutes')::integer, v_booking.duration_minutes);
    -- Strict duration rule: 60-300 minutes, 30m increments
    IF v_duration < 60 or v_duration > 300 or mod(v_duration, 30) <> 0 THEN
      RAISE EXCEPTION 'Booking duration must be between 60 minutes and 5 hours in 30-minute increments.';
    END IF;

    v_end := v_start + make_interval(mins => v_duration);
    v_close := (((v_start at time zone 'Asia/Kolkata')::date)::timestamp + time '23:30') at time zone 'Asia/Kolkata';
    IF v_start < (((v_start at time zone 'Asia/Kolkata')::date)::timestamp + time '10:00') at time zone 'Asia/Kolkata' or v_end > v_close THEN
      RAISE EXCEPTION 'Booking must fit within 10:00 AM to 11:30 PM operating hours.';
    END IF;

    -- Full interval conflict check with active sessions
    IF exists (
      SELECT 1 FROM public.sessions
      WHERE station_id = v_station.id
        and status in ('active', 'paused')
        and id is distinct from v_booking.session_id
        and (current_end_time is null or current_end_time > (v_start - interval '1 minute'))
        and actual_start_time < (v_end + interval '1 minute')
    ) AND not coalesce((p_payload->>'allowConflict')::boolean, false) THEN
      v_result := jsonb_build_object('ok', false, 'conflict', true, 'message', 'Reschedule slot overlaps an active playing session.', 'conflictData', jsonb_build_object('type', 'RESCHEDULE_VS_SESSION', 'stationId', v_station.id));
      PERFORM public.rd_record_mutation_result(v_mutation_id, 'BOOKING', v_booking.id, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
      INSERT INTO public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid) VALUES ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'BOOKING', v_booking.id, 'CONFLICT_CREATED', v_result, v_actor);
      RETURN v_result;
    END IF;

    -- Full interval conflict check with 1-minute internal safety buffer against other bookings
    SELECT * INTO v_other_booking FROM public.bookings
    WHERE station_id = v_station.id
      and id <> v_booking.id
      and status in ('SCHEDULED', 'READY', 'ACTIVE')
      and scheduled_start_time < (v_end + interval '1 minute')
      and scheduled_end_time > (v_start - interval '1 minute')
    ORDER BY scheduled_start_time asc LIMIT 1;

    IF found and not coalesce((p_payload->>'allowConflict')::boolean, false) THEN
      v_conflict := public.rd_conflict_json(v_station.id, 'BOOKING_VS_BOOKING',
        jsonb_build_object('id', v_booking.id, 'type', 'BOOKING', 'name', coalesce(nullif(p_payload->>'customerName', ''), v_booking.customer_name), 'stationId', v_station.id, 'stationName', v_station.name, 'startTime', v_start, 'endTime', v_end, 'playerCount', v_player_count, 'status', v_booking.status),
        jsonb_build_object('id', v_other_booking.id, 'type', 'BOOKING', 'name', v_other_booking.customer_name, 'stationId', v_other_booking.station_id, 'stationName', v_station.name, 'startTime', v_other_booking.scheduled_start_time, 'endTime', v_other_booking.scheduled_end_time, 'playerCount', v_other_booking.player_count, 'status', v_other_booking.status),
        greatest(0, floor(extract(epoch from least(v_end, v_other_booking.scheduled_end_time) - greatest(v_start, v_other_booking.scheduled_start_time)) / 60)::integer), 'Booking overlaps an existing reservation.');
      INSERT INTO public.sync_conflicts (entity_type, entity_id, conflict_type, local_payload, authoritative_payload) VALUES ('BOOKING', v_booking.id, 'BOOKING_VS_BOOKING', p_payload, public.rd_booking_json(v_other_booking.id));
      v_result := jsonb_build_object('ok', false, 'conflict', true, 'message', 'Booking overlaps an existing reservation.', 'conflictData', v_conflict);
      PERFORM public.rd_record_mutation_result(v_mutation_id, 'BOOKING', v_booking.id, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
      INSERT INTO public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid) VALUES ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'BOOKING', v_booking.id, 'CONFLICT_CREATED', v_result, v_actor);
      RETURN v_result;
    END IF;

    -- Token fields are preserved untouched across update/reschedule/transfer
    UPDATE public.bookings SET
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
    WHERE id = v_booking.id;
    v_result := jsonb_build_object('ok', true, 'booking', public.rd_booking_json(v_booking.id));
    v_event_type := CASE
      WHEN p_operation = 'transfer_booking' THEN 'BOOKING_TRANSFERRED'
      WHEN p_operation = 'reschedule_booking' THEN 'BOOKING_RESCHEDULED'
      ELSE 'BOOKING_UPDATED'
    END;

  ELSIF p_operation = 'cancel_booking' THEN
    SELECT * INTO v_booking FROM public.bookings WHERE id = p_payload->>'bookingId' FOR UPDATE;
    IF not found THEN RAISE EXCEPTION 'Booking not found.'; END IF;
    IF v_booking.status in ('ACTIVE', 'COMPLETED') THEN RAISE EXCEPTION 'Cannot cancel booking in status %.', v_booking.status; END IF;
    -- Token is preserved on the cancelled booking record and NOT reused
    UPDATE public.bookings SET status = 'CANCELLED', version = version + 1 WHERE id = v_booking.id;
    v_result := jsonb_build_object('ok', true, 'booking', public.rd_booking_json(v_booking.id));
    v_event_type := 'BOOKING_CANCELLED';

  ELSE
    RAISE EXCEPTION 'Unsupported operation %.', p_operation;
  END IF;

  PERFORM public.rd_record_mutation_result(v_mutation_id,
    CASE WHEN p_operation like '%session%' THEN 'SESSION' ELSE 'BOOKING' END,
    coalesce(v_session_id, v_booking_id, p_payload->>'sessionId', p_payload->>'bookingId'),
    p_operation, p_payload, v_result, v_actor, p_client_timestamp);

  IF v_event_type is not null THEN
    INSERT INTO public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
    VALUES ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id,
      CASE WHEN p_operation like '%session%' THEN 'SESSION' ELSE 'BOOKING' END,
      coalesce(v_session_id, v_booking_id, p_payload->>'sessionId', p_payload->>'bookingId'),
      v_event_type, v_result, v_actor);
  END IF;

  RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION public.rd_apply_mutation_core(text, jsonb, text, timestamptz) FROM public;
GRANT EXECUTE ON FUNCTION public.rd_apply_mutation_core(text, jsonb, text, timestamptz) TO authenticated;
