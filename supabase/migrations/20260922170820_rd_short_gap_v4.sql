-- Recovered from production supabase_migrations.schema_migrations (version 20260922170820, name rd_short_gap_v4)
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
    v_end := CASE WHEN v_mode = 'FIXED' THEN v_start + make_interval(mins => v_duration) ELSE null END;
    IF v_end is not null and v_end > v_close THEN RAISE EXCEPTION 'Session cannot extend beyond closing time (11:30 PM).'; END IF;

    -- Full-interval conflict check with 1-minute internal safety buffer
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

    v_session_id := 'ses_' || replace(gen_random_uuid()::text, '-', '');
    v_customer_name := coalesce(nullif(btrim(p_payload->>'customerName'), ''), 'Customer');
    v_customer_phone := nullif(btrim(p_payload->>'customerPhone'), '');
    v_group_id := nullif(p_payload->>'groupId', '');
    v_business_date := (v_start at time zone 'Asia/Kolkata')::date;

    -- Generate sequential daily token
    SELECT token_num, token_disp INTO v_token_number, v_token_display
    FROM public.rd_generate_daily_token(v_business_date);

    INSERT INTO public.sessions (
      id, group_id, station_id, setup_type_id, customer_name, customer_phone,
      player_count, initial_player_count, mode, planned_duration_minutes,
      actual_start_time, scheduled_end_time, status, created_by,
      token_number, token_display, business_date
    ) VALUES (
      v_session_id, v_group_id, v_station.id, v_setup.id, v_customer_name, v_customer_phone,
      v_player_count, v_player_count, v_mode, v_duration,
      v_start, v_end, 'active', v_actor,
      v_token_number, v_token_display, v_business_date
    );

    IF p_payload->>'bookingId' is not null THEN
      UPDATE public.bookings
      SET status = 'COMPLETED', session_id = v_session_id, updated_at = now()
      WHERE id = p_payload->>'bookingId';
    END IF;

    v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session_id));
    PERFORM public.rd_record_mutation_result(v_mutation_id, 'SESSION', v_session_id, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
    INSERT INTO public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
    VALUES ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'SESSION', v_session_id, 'SESSION_CREATED', v_result, v_actor);
    RETURN v_result;

  ELSIF p_operation = 'end_session' THEN
    v_session_id := nullif(p_payload->>'sessionId', '');
    IF v_session_id is null THEN RAISE EXCEPTION 'sessionId is required.'; END IF;
    SELECT * INTO v_session FROM public.sessions WHERE id = v_session_id FOR UPDATE;
    IF not found THEN RAISE EXCEPTION 'Session % not found.', v_session_id; END IF;
    IF v_session.status = 'ended' THEN
      v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session_id), 'alreadyEnded', true);
      PERFORM public.rd_record_mutation_result(v_mutation_id, 'SESSION', v_session_id, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
      RETURN v_result;
    END IF;

    UPDATE public.sessions
    SET status = 'ended', actual_end_time = coalesce(v_session.actual_end_time, v_now), updated_at = now()
    WHERE id = v_session.id;

    v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session_id));
    PERFORM public.rd_record_mutation_result(v_mutation_id, 'SESSION', v_session_id, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
    INSERT INTO public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
    VALUES ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'SESSION', v_session_id, 'SESSION_ENDED', v_result, v_actor);
    RETURN v_result;

  ELSIF p_operation = 'pause_session' THEN
    v_session_id := nullif(p_payload->>'sessionId', '');
    IF v_session_id is null THEN RAISE EXCEPTION 'sessionId is required.'; END IF;
    SELECT * INTO v_session FROM public.sessions WHERE id = v_session_id FOR UPDATE;
    IF not found THEN RAISE EXCEPTION 'Session % not found.', v_session_id; END IF;
    IF v_session.status <> 'active' THEN RAISE EXCEPTION 'Only active sessions can be paused.'; END IF;

    UPDATE public.sessions
    SET status = 'paused', is_paused = true, paused_at = v_now, updated_at = now()
    WHERE id = v_session.id;

    v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session_id));
    PERFORM public.rd_record_mutation_result(v_mutation_id, 'SESSION', v_session_id, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
    INSERT INTO public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
    VALUES ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'SESSION', v_session_id, 'SESSION_PAUSED', v_result, v_actor);
    RETURN v_result;

  ELSIF p_operation = 'resume_session' THEN
    v_session_id := nullif(p_payload->>'sessionId', '');
    IF v_session_id is null THEN RAISE EXCEPTION 'sessionId is required.'; END IF;
    SELECT * INTO v_session FROM public.sessions WHERE id = v_session_id FOR UPDATE;
    IF not found THEN RAISE EXCEPTION 'Session % not found.', v_session_id; END IF;
    IF v_session.status <> 'paused' THEN RAISE EXCEPTION 'Only paused sessions can be resumed.'; END IF;

    v_pause_seconds := coalesce(v_session.total_paused_seconds, 0);
    IF v_session.paused_at is not null THEN
      v_pause_seconds := v_pause_seconds + greatest(0, floor(extract(epoch from (v_now - v_session.paused_at)))::integer);
    END IF;

    UPDATE public.sessions
    SET status = 'active',
        is_paused = false,
        paused_at = null,
        total_paused_seconds = v_pause_seconds,
        scheduled_end_time = CASE
          WHEN v_session.scheduled_end_time is not null AND v_session.paused_at is not null
          THEN v_session.scheduled_end_time + (v_now - v_session.paused_at)
          ELSE v_session.scheduled_end_time
        END,
        updated_at = now()
    WHERE id = v_session.id;

    v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session_id));
    PERFORM public.rd_record_mutation_result(v_mutation_id, 'SESSION', v_session_id, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
    INSERT INTO public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
    VALUES ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'SESSION', v_session_id, 'SESSION_RESUMED', v_result, v_actor);
    RETURN v_result;

  ELSIF p_operation = 'extend_session' THEN
    v_session_id := nullif(p_payload->>'sessionId', '');
    v_added_minutes := coalesce((p_payload->>'addedMinutes')::integer, 0);
    IF v_session_id is null THEN RAISE EXCEPTION 'sessionId is required.'; END IF;
    IF v_added_minutes <= 0 THEN RAISE EXCEPTION 'addedMinutes must be positive.'; END IF;
    SELECT * INTO v_session FROM public.sessions WHERE id = v_session_id FOR UPDATE;
    IF not found THEN RAISE EXCEPTION 'Session % not found.', v_session_id; END IF;
    IF v_session.status not in ('active', 'paused') THEN RAISE EXCEPTION 'Only live sessions can be extended.'; END IF;
    IF v_session.mode = 'OPEN_TIMER' THEN RAISE EXCEPTION 'Open timer sessions cannot be extended by fixed duration.'; END IF;

    v_end := coalesce(v_session.scheduled_end_time, v_session.actual_start_time) + make_interval(mins => v_added_minutes);
    v_close := (((v_session.actual_start_time at time zone 'Asia/Kolkata')::date)::timestamp + time '23:30') at time zone 'Asia/Kolkata';
    IF v_end > v_close THEN RAISE EXCEPTION 'Extended session cannot exceed 11:30 PM closing time.'; END IF;

    IF not coalesce((p_payload->>'overrideConflict')::boolean, false) THEN
      SELECT * INTO v_other_booking FROM public.bookings
      WHERE station_id = v_session.station_id
        and status in ('SCHEDULED', 'READY')
        and scheduled_start_time < (v_end + interval '1 minute')
        and scheduled_end_time > v_session.actual_start_time
      ORDER BY scheduled_start_time asc LIMIT 1;
      IF found THEN
        v_conflict := public.rd_conflict_json(v_session.station_id, 'SESSION_VS_BOOKING',
          public.rd_session_json(v_session.id),
          public.rd_booking_json(v_other_booking.id),
          greatest(0, floor(extract(epoch from (v_end - v_other_booking.scheduled_start_time)) / 60)::integer),
          format('Extension conflicts with booking at %s.', to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM'))
        );
        INSERT INTO public.sync_conflicts (entity_type, entity_id, conflict_type, local_payload, authoritative_payload)
        VALUES ('SESSION', v_session.id, 'SESSION_VS_BOOKING', p_payload, public.rd_booking_json(v_other_booking.id));
        v_result := jsonb_build_object('ok', false, 'conflict', true, 'message', 'Extension overlaps an upcoming booking.', 'conflictData', v_conflict);
        PERFORM public.rd_record_mutation_result(v_mutation_id, 'SESSION', v_session.id, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
        RETURN v_result;
      END IF;
    END IF;

    UPDATE public.sessions
    SET planned_duration_minutes = planned_duration_minutes + v_added_minutes,
        scheduled_end_time = v_end,
        extended_minutes = coalesce(extended_minutes, 0) + v_added_minutes,
        extension_count = coalesce(extension_count, 0) + 1,
        updated_at = now()
    WHERE id = v_session.id;

    v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));
    PERFORM public.rd_record_mutation_result(v_mutation_id, 'SESSION', v_session.id, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
    INSERT INTO public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
    VALUES ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'SESSION', v_session.id, 'SESSION_EXTENDED', v_result, v_actor);
    RETURN v_result;

  ELSIF p_operation = 'change_players' THEN
    v_session_id := nullif(p_payload->>'sessionId', '');
    v_new_count := coalesce((p_payload->>'playerCount')::integer, 0);
    IF v_session_id is null THEN RAISE EXCEPTION 'sessionId is required.'; END IF;
    SELECT * INTO v_session FROM public.sessions WHERE id = v_session_id FOR UPDATE;
    IF not found THEN RAISE EXCEPTION 'Session % not found.', v_session_id; END IF;
    SELECT * INTO v_setup FROM public.setup_types WHERE id = v_session.setup_type_id;
    IF not (v_new_count = any(v_setup.allowed_player_counts)) THEN
      RAISE EXCEPTION 'Player count % is not allowed for this setup.', v_new_count;
    END IF;

    UPDATE public.sessions
    SET player_count = v_new_count, updated_at = now()
    WHERE id = v_session.id;

    v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));
    PERFORM public.rd_record_mutation_result(v_mutation_id, 'SESSION', v_session.id, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
    INSERT INTO public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
    VALUES ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'SESSION', v_session.id, 'PLAYER_COUNT_CHANGED', v_result, v_actor);
    RETURN v_result;

  ELSIF p_operation = 'transfer_session' THEN
    v_session_id := nullif(p_payload->>'sessionId', '');
    v_target_station_id := nullif(p_payload->>'targetStationId', '');
    IF v_session_id is null or v_target_station_id is null THEN
      RAISE EXCEPTION 'sessionId and targetStationId are required.';
    END IF;
    SELECT * INTO v_session FROM public.sessions WHERE id = v_session_id FOR UPDATE;
    IF not found THEN RAISE EXCEPTION 'Session % not found.', v_session_id; END IF;
    SELECT * INTO v_station FROM public.stations WHERE id = v_target_station_id FOR UPDATE;
    IF not found THEN RAISE EXCEPTION 'Target station % not found.', v_target_station_id; END IF;
    IF v_station.status = 'maintenance' THEN RAISE EXCEPTION 'Target station is in maintenance.'; END IF;
    IF exists (SELECT 1 FROM public.sessions WHERE station_id = v_station.id and status in ('active', 'paused')) THEN
      RAISE EXCEPTION 'Target station % already has an active session.', v_station.name;
    END IF;

    -- Validate remaining session time against target station bookings
    v_end := v_session.scheduled_end_time;
    IF v_end is not null and not coalesce((p_payload->>'overrideConflict')::boolean, false) THEN
      SELECT * INTO v_other_booking FROM public.bookings
      WHERE station_id = v_station.id
        and status in ('SCHEDULED', 'READY')
        and scheduled_start_time < (v_end + interval '1 minute')
        and scheduled_end_time > v_now
      ORDER BY scheduled_start_time asc LIMIT 1;
      IF found THEN
        v_conflict := public.rd_conflict_json(v_station.id, 'SESSION_VS_BOOKING',
          public.rd_session_json(v_session.id),
          public.rd_booking_json(v_other_booking.id),
          greatest(0, floor(extract(epoch from (v_end - v_other_booking.scheduled_start_time)) / 60)::integer),
          format('Target station %s has a reservation at %s.', v_station.name, to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM'))
        );
        INSERT INTO public.sync_conflicts (entity_type, entity_id, conflict_type, local_payload, authoritative_payload)
        VALUES ('SESSION', v_session.id, 'SESSION_VS_BOOKING', p_payload, public.rd_booking_json(v_other_booking.id));
        v_result := jsonb_build_object('ok', false, 'conflict', true, 'message', 'Target station conflicts with an upcoming booking.', 'conflictData', v_conflict);
        PERFORM public.rd_record_mutation_result(v_mutation_id, 'SESSION', v_session.id, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
        RETURN v_result;
      END IF;
    END IF;

    UPDATE public.sessions
    SET station_id = v_station.id,
        transferred_from_station_id = coalesce(transferred_from_station_id, v_session.station_id),
        transferred_at = v_now,
        transfer_reason = nullif(p_payload->>'reason', ''),
        updated_at = now()
    WHERE id = v_session.id;

    v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));
    PERFORM public.rd_record_mutation_result(v_mutation_id, 'SESSION', v_session.id, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
    INSERT INTO public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
    VALUES ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'SESSION', v_session.id, 'SESSION_TRANSFERRED', jsonb_build_object('from', v_session.station_id, 'to', v_station.id), v_actor);
    RETURN v_result;

  ELSIF p_operation = 'create_booking' THEN
    v_target_station_id := nullif(p_payload->>'stationId', '');
    IF v_target_station_id is null THEN RAISE EXCEPTION 'stationId is required.'; END IF;
    SELECT * INTO v_station FROM public.stations WHERE id = v_target_station_id;
    IF not found THEN RAISE EXCEPTION 'Station not found.'; END IF;
    SELECT * INTO v_setup FROM public.setup_types WHERE id = coalesce(nullif(p_payload->>'setupTypeId', ''), v_station.setup_type_id);
    IF not found THEN RAISE EXCEPTION 'Setup type not found.'; END IF;

    v_start := (p_payload->>'scheduledStartTime')::timestamptz;
    v_duration := coalesce((p_payload->>'durationMinutes')::integer, 60);
    v_end := v_start + make_interval(mins => v_duration);
    v_player_count := greatest(1, coalesce((p_payload->>'playerCount')::integer, 1));
    v_customer_name := coalesce(nullif(btrim(p_payload->>'customerName'), ''), 'Booking Customer');
    v_customer_phone := nullif(btrim(p_payload->>'customerPhone'), '');
    v_booking_id := 'bok_' || replace(gen_random_uuid()::text, '-', '');

    IF v_duration < 60 or v_duration > 300 or mod(v_duration, 30) <> 0 THEN
      RAISE EXCEPTION 'Booking duration must be between 60 minutes and 5 hours in 30-minute increments.';
    END IF;

    v_close := (((v_start at time zone 'Asia/Kolkata')::date)::timestamp + time '23:30') at time zone 'Asia/Kolkata';
    IF v_start < (((v_start at time zone 'Asia/Kolkata')::date)::timestamp + time '10:00') at time zone 'Asia/Kolkata' THEN
      RAISE EXCEPTION 'Booking cannot start before operating hours (10:00 AM).';
    END IF;
    IF v_end > v_close THEN RAISE EXCEPTION 'Booking cannot extend beyond closing time (11:30 PM).'; END IF;

    -- Conflict check against existing bookings
    IF not coalesce((p_payload->>'overrideConflict')::boolean, false) THEN
      SELECT * INTO v_other_booking FROM public.bookings
      WHERE station_id = v_station.id
        and status in ('SCHEDULED', 'READY')
        and scheduled_start_time < (v_end + interval '1 minute')
        and scheduled_end_time > (v_start - interval '1 minute')
      ORDER BY scheduled_start_time asc LIMIT 1;
      IF found THEN
        v_conflict := public.rd_conflict_json(v_station.id, 'BOOKING_VS_BOOKING',
          jsonb_build_object('id', 'pending', 'type', 'BOOKING', 'name', v_customer_name, 'stationId', v_station.id, 'stationName', v_station.name, 'startTime', v_start, 'endTime', v_end, 'playerCount', v_player_count, 'status', 'SCHEDULED'),
          public.rd_booking_json(v_other_booking.id),
          greatest(0, floor(extract(epoch from (v_end - v_other_booking.scheduled_start_time)) / 60)::integer),
          format('Booking overlaps existing reservation for %s.', v_other_booking.customer_name)
        );
        INSERT INTO public.sync_conflicts (entity_type, entity_id, conflict_type, local_payload, authoritative_payload)
        VALUES ('BOOKING', null, 'BOOKING_VS_BOOKING', p_payload, public.rd_booking_json(v_other_booking.id));
        v_result := jsonb_build_object('ok', false, 'conflict', true, 'message', 'Booking overlaps an existing reservation.', 'conflictData', v_conflict);
        PERFORM public.rd_record_mutation_result(v_mutation_id, 'BOOKING', null, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
        RETURN v_result;
      END IF;
    END IF;

    INSERT INTO public.bookings (
      id, station_id, setup_type_id, customer_name, customer_phone,
      player_count, scheduled_date, scheduled_start_time, scheduled_end_time,
      duration_minutes, status, start_method
    ) VALUES (
      v_booking_id, v_station.id, v_setup.id, v_customer_name, v_customer_phone,
      v_player_count, (v_start at time zone 'Asia/Kolkata')::date, v_start, v_end,
      v_duration, 'SCHEDULED', coalesce(nullif(p_payload->>'startMethod', ''), 'MANUAL')
    );

    v_result := jsonb_build_object('ok', true, 'booking', public.rd_booking_json(v_booking_id));
    PERFORM public.rd_record_mutation_result(v_mutation_id, 'BOOKING', v_booking_id, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
    INSERT INTO public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
    VALUES ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'BOOKING', v_booking_id, 'BOOKING_CREATED', v_result, v_actor);
    RETURN v_result;

  ELSIF p_operation = 'cancel_booking' THEN
    v_booking_id := nullif(p_payload->>'bookingId', '');
    IF v_booking_id is null THEN RAISE EXCEPTION 'bookingId is required.'; END IF;
    SELECT * INTO v_booking FROM public.bookings WHERE id = v_booking_id FOR UPDATE;
    IF not found THEN RAISE EXCEPTION 'Booking % not found.', v_booking_id; END IF;

    UPDATE public.bookings
    SET status = 'CANCELLED', cancelled_at = v_now, updated_at = now()
    WHERE id = v_booking.id;

    v_result := jsonb_build_object('ok', true, 'booking', public.rd_booking_json(v_booking_id));
    PERFORM public.rd_record_mutation_result(v_mutation_id, 'BOOKING', v_booking_id, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
    INSERT INTO public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
    VALUES ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'BOOKING', v_booking_id, 'BOOKING_CANCELLED', v_result, v_actor);
    RETURN v_result;

  ELSIF p_operation = 'reassign_booking' THEN
    v_booking_id := nullif(p_payload->>'bookingId', '');
    v_target_station_id := nullif(p_payload->>'targetStationId', '');
    IF v_booking_id is null or v_target_station_id is null THEN
      RAISE EXCEPTION 'bookingId and targetStationId are required.';
    END IF;
    SELECT * INTO v_booking FROM public.bookings WHERE id = v_booking_id FOR UPDATE;
    IF not found THEN RAISE EXCEPTION 'Booking % not found.', v_booking_id; END IF;
    SELECT * INTO v_station FROM public.stations WHERE id = v_target_station_id FOR UPDATE;
    IF not found THEN RAISE EXCEPTION 'Target station % not found.', v_target_station_id; END IF;

    UPDATE public.bookings
    SET station_id = v_station.id, updated_at = now()
    WHERE id = v_booking.id;

    v_result := jsonb_build_object('ok', true, 'booking', public.rd_booking_json(v_booking_id));
    PERFORM public.rd_record_mutation_result(v_mutation_id, 'BOOKING', v_booking_id, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
    INSERT INTO public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
    VALUES ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'BOOKING', v_booking_id, 'BOOKING_REASSIGNED', jsonb_build_object('from', v_booking.station_id, 'to', v_station.id), v_actor);
    RETURN v_result;

  ELSIF p_operation = 'create_group_booking' THEN
    v_group_id := 'grp_' || replace(gen_random_uuid()::text, '-', '');
    FOR v_item IN SELECT * FROM jsonb_array_elements(coalesce(p_payload->'bookings', '[]'::jsonb))
    LOOP
      v_booking_id := 'bok_' || replace(gen_random_uuid()::text, '-', '');
      v_start := (v_item->>'scheduledStartTime')::timestamptz;
      v_duration := coalesce((v_item->>'durationMinutes')::integer, 60);
      v_end := v_start + make_interval(mins => v_duration);

      INSERT INTO public.bookings (
        id, group_id, group_name, station_id, setup_type_id, customer_name, customer_phone,
        player_count, scheduled_date, scheduled_start_time, scheduled_end_time,
        duration_minutes, status, start_method
      ) VALUES (
        v_booking_id, v_group_id, nullif(p_payload->>'groupName', ''),
        v_item->>'stationId', v_item->>'setupTypeId',
        coalesce(nullif(v_item->>'customerName', ''), p_payload->>'groupName', 'Group Booking'),
        nullif(p_payload->>'customerPhone', ''),
        coalesce((v_item->>'playerCount')::integer, 1),
        (v_start at time zone 'Asia/Kolkata')::date,
        v_start, v_end, v_duration, 'SCHEDULED', 'MANUAL'
      );
      v_created_bookings := v_created_bookings || jsonb_build_array(public.rd_booking_json(v_booking_id));
    END LOOP;

    v_result := jsonb_build_object('ok', true, 'groupId', v_group_id, 'bookings', v_created_bookings);
    PERFORM public.rd_record_mutation_result(v_mutation_id, 'BOOKING_GROUP', v_group_id, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
    RETURN v_result;

  ELSE
    RAISE EXCEPTION 'Unsupported operation %.', p_operation;
  END IF;
END;
$function$;
