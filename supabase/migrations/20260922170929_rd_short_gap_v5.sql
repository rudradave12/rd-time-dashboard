-- Recovered from production supabase_migrations.schema_migrations (version 20260922170929, name rd_short_gap_v5)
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

    -- Ensure booking group exists if group_id is provided
    IF v_group_id is not null THEN
      INSERT INTO public.booking_groups (
        id, title, primary_contact_name, primary_contact_phone,
        token_number, token_display, business_date
      )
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
      UPDATE public.sessions
      SET status = 'paused', is_paused = true, paused_at = v_now, pause_count = pause_count + 1, version = version + 1
      WHERE id = v_session.id;
      v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));
      v_event_type := 'SESSION_PAUSED';
    END IF;

  ELSIF p_operation = 'resume_session' THEN
    SELECT * INTO v_session FROM public.sessions WHERE id = p_payload->>'sessionId' FOR UPDATE;
    IF not found THEN RAISE EXCEPTION 'Session not found.'; END IF;
    IF v_session.status = 'active' THEN
      v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));
    ELSE
      IF v_session.status <> 'paused' THEN RAISE EXCEPTION 'Cannot resume session with status %.', v_session.status; END IF;
      UPDATE public.session_pause_intervals
      SET resumed_at = v_now, duration_seconds = greatest(0, floor(extract(epoch from (v_now - paused_at)))::integer)
      WHERE session_id = v_session.id and resumed_at is null;

      SELECT coalesce(sum(coalesce(duration_seconds, greatest(0, floor(extract(epoch from (v_now - paused_at)))::integer))), 0)::integer
      INTO v_pause_seconds
      FROM public.session_pause_intervals WHERE session_id = v_session.id;

      v_end := CASE WHEN v_session.mode = 'FIXED' THEN v_session.start_time + make_interval(mins => v_session.planned_duration_minutes) + make_interval(secs => v_pause_seconds) ELSE null END;
      v_close := (((v_session.start_time at time zone 'Asia/Kolkata')::date)::timestamp + time '23:30') at time zone 'Asia/Kolkata';
      IF v_end is not null and v_end > v_close THEN v_end := v_close; END IF;

      UPDATE public.sessions
      SET status = 'active', is_paused = false, paused_at = null,
          total_paused_seconds = v_pause_seconds,
          current_end_time = coalesce(v_end, current_end_time),
          end_time = coalesce(v_end, end_time),
          version = version + 1
      WHERE id = v_session.id;
      v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));
      v_event_type := 'SESSION_RESUMED';
    END IF;

  ELSIF p_operation = 'end_session' THEN
    SELECT * INTO v_session FROM public.sessions WHERE id = p_payload->>'sessionId' FOR UPDATE;
    IF not found THEN RAISE EXCEPTION 'Session not found.'; END IF;
    IF v_session.status = 'ended' THEN
      v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));
    ELSE
      UPDATE public.session_pause_intervals
      SET resumed_at = coalesce(resumed_at, v_now),
          duration_seconds = coalesce(duration_seconds, greatest(0, floor(extract(epoch from (v_now - paused_at)))::integer))
      WHERE session_id = v_session.id and resumed_at is null;

      UPDATE public.sessions
      SET status = 'ended', is_paused = false, paused_at = null,
          actual_end_time = v_now,
          current_end_time = coalesce(current_end_time, v_now),
          version = version + 1
      WHERE id = v_session.id;

      IF v_session.booking_id is not null THEN
        UPDATE public.bookings SET status = 'COMPLETED', version = version + 1 WHERE id = v_session.booking_id;
      END IF;

      v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));
      v_event_type := 'SESSION_ENDED';
    END IF;

  ELSIF p_operation = 'extend_session' THEN
    SELECT * INTO v_session FROM public.sessions WHERE id = p_payload->>'sessionId' FOR UPDATE;
    IF not found THEN RAISE EXCEPTION 'Session not found.'; END IF;
    IF v_session.status <> 'active' and v_session.status <> 'paused' THEN
      RAISE EXCEPTION 'Cannot extend session with status %.', v_session.status;
    END IF;
    IF v_session.mode = 'OPEN_TIMER' THEN
      RAISE EXCEPTION 'Open timer sessions cannot be extended by fixed duration.';
    END IF;

    v_added_minutes := coalesce((p_payload->>'addedMinutes')::integer, 0);
    IF v_added_minutes <= 0 or mod(v_added_minutes, 15) <> 0 THEN
      RAISE EXCEPTION 'Extension minutes must be a positive multiple of 15.';
    END IF;

    v_end := coalesce(v_session.current_end_time, v_session.end_time, v_session.start_time + make_interval(mins => v_session.planned_duration_minutes)) + make_interval(mins => v_added_minutes);
    v_close := (((v_session.start_time at time zone 'Asia/Kolkata')::date)::timestamp + time '23:30') at time zone 'Asia/Kolkata';
    IF v_end > v_close THEN
      RAISE EXCEPTION 'Extended session cannot extend beyond closing time (11:30 PM).';
    END IF;

    IF not coalesce((p_payload->>'overrideConflict')::boolean, false) THEN
      SELECT * INTO v_other_booking FROM public.bookings
      WHERE station_id = v_session.station_id
        and status in ('SCHEDULED', 'READY')
        and scheduled_start_time < (v_end + interval '1 minute')
        and scheduled_end_time > v_session.start_time
      ORDER BY scheduled_start_time asc LIMIT 1;
      IF found THEN
        v_conflict := public.rd_conflict_json(v_session.station_id, 'SESSION_VS_BOOKING',
          public.rd_session_json(v_session.id),
          public.rd_booking_json(v_other_booking.id),
          greatest(0, floor(extract(epoch from (v_end - v_other_booking.scheduled_start_time)) / 60)::integer),
          format('Extended session overlaps reservation for %s.', v_other_booking.customer_name)
        );
        INSERT INTO public.sync_conflicts (entity_type, entity_id, conflict_type, local_payload, authoritative_payload)
        VALUES ('SESSION', v_session.id, 'SESSION_VS_BOOKING', p_payload, public.rd_booking_json(v_other_booking.id));
        v_result := jsonb_build_object('ok', false, 'conflict', true, 'message', 'Extension overlaps an existing reservation.', 'conflictData', v_conflict);
        PERFORM public.rd_record_mutation_result(v_mutation_id, 'SESSION', v_session.id, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
        RETURN v_result;
      END IF;
    END IF;

    UPDATE public.sessions SET
      planned_duration_minutes = planned_duration_minutes + v_added_minutes,
      end_time = v_end,
      current_end_time = v_end,
      extended_minutes = coalesce(extended_minutes, 0) + v_added_minutes,
      extension_count = coalesce(extension_count, 0) + 1,
      version = version + 1
    WHERE id = v_session.id;

    v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));
    v_event_type := 'SESSION_EXTENDED';

  ELSIF p_operation = 'change_players' THEN
    SELECT * INTO v_session FROM public.sessions WHERE id = p_payload->>'sessionId' FOR UPDATE;
    IF not found THEN RAISE EXCEPTION 'Session not found.'; END IF;
    IF v_session.status <> 'active' and v_session.status <> 'paused' THEN
      RAISE EXCEPTION 'Cannot change players for session with status %.', v_session.status;
    END IF;
    SELECT * INTO v_setup FROM public.setup_types WHERE id = v_session.setup_type_id;
    v_player_count := greatest(1, coalesce((p_payload->>'playerCount')::integer, 1));
    IF not (v_player_count = any(v_setup.allowed_player_counts)) THEN
      RAISE EXCEPTION 'Player count % is not supported for setup %.', v_player_count, v_setup.title;
    END IF;
    UPDATE public.sessions SET player_count = v_player_count, version = version + 1 WHERE id = v_session.id;
    v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));
    v_event_type := 'PLAYERS_CHANGED';

  ELSIF p_operation = 'transfer_session' THEN
    SELECT * INTO v_session FROM public.sessions WHERE id = p_payload->>'sessionId' FOR UPDATE;
    IF not found THEN RAISE EXCEPTION 'Session not found.'; END IF;
    IF v_session.status <> 'active' and v_session.status <> 'paused' THEN
      RAISE EXCEPTION 'Cannot transfer session with status %.', v_session.status;
    END IF;

    v_target_station_id := nullif(p_payload->>'targetStationId', '');
    IF v_target_station_id is null THEN RAISE EXCEPTION 'targetStationId is required.'; END IF;
    IF v_target_station_id = v_session.station_id THEN RAISE EXCEPTION 'Target station must be different.'; END IF;

    SELECT * INTO v_station FROM public.stations WHERE id = v_target_station_id FOR UPDATE;
    IF not found THEN RAISE EXCEPTION 'Target station % not found.', v_target_station_id; END IF;
    IF v_station.status = 'maintenance' THEN RAISE EXCEPTION 'Target station % is under maintenance.', v_station.name; END IF;
    IF exists (SELECT 1 FROM public.sessions WHERE station_id = v_station.id and status in ('active', 'paused')) THEN
      RAISE EXCEPTION 'Target station % already has an active session.', v_station.name;
    END IF;

    SELECT * INTO v_setup FROM public.setup_types WHERE id = v_station.setup_type_id;
    IF not (v_session.player_count = any(v_setup.allowed_player_counts)) THEN
      RAISE EXCEPTION 'Target setup % does not support current player count %.', v_setup.title, v_session.player_count;
    END IF;

    v_end := coalesce(v_session.current_end_time, v_session.end_time);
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
          format('Transfer to %s overlaps reservation for %s.', v_station.name, v_other_booking.customer_name)
        );
        INSERT INTO public.sync_conflicts (entity_type, entity_id, conflict_type, local_payload, authoritative_payload)
        VALUES ('SESSION', v_session.id, 'SESSION_VS_BOOKING', p_payload, public.rd_booking_json(v_other_booking.id));
        v_result := jsonb_build_object('ok', false, 'conflict', true, 'message', 'Transfer overlaps an existing reservation on target station.', 'conflictData', v_conflict);
        PERFORM public.rd_record_mutation_result(v_mutation_id, 'SESSION', v_session.id, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
        RETURN v_result;
      END IF;
    END IF;

    -- Token fields (token_number, token_display, business_date) are intentionally preserved untouched
    UPDATE public.sessions SET
      station_id = v_station.id,
      setup_type_id = v_setup.id,
      setup_title = v_setup.title,
      platform = v_setup.platform,
      tier = v_station.tier,
      transferred_from_station_id = coalesce(transferred_from_station_id, v_session.station_id),
      transferred_at = v_now,
      transfer_reason = nullif(btrim(p_payload->>'reason'), ''),
      version = version + 1
    WHERE id = v_session.id;

    v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));
    v_event_type := 'SESSION_TRANSFERRED';

  ELSIF p_operation = 'create_booking' THEN
    v_target_station_id := nullif(p_payload->>'stationId', '');
    IF v_target_station_id is null THEN RAISE EXCEPTION 'stationId is required.'; END IF;
    SELECT * INTO v_station FROM public.stations WHERE id = v_target_station_id;
    IF not found THEN RAISE EXCEPTION 'Station % not found.', v_target_station_id; END IF;
    IF v_station.status = 'maintenance' THEN RAISE EXCEPTION 'Station % is under maintenance.', v_station.name; END IF;
    SELECT * INTO v_setup FROM public.setup_types WHERE id = coalesce(nullif(p_payload->>'setupTypeId', ''), v_station.setup_type_id);
    IF not found THEN RAISE EXCEPTION 'Setup type not found.'; END IF;

    v_player_count := greatest(1, coalesce((p_payload->>'playerCount')::integer, 1));
    IF not (v_player_count = any(v_setup.allowed_player_counts)) THEN
      RAISE EXCEPTION 'Player count % is not supported for %.', v_player_count, v_station.name;
    END IF;

    v_start := (p_payload->>'scheduledStartTime')::timestamptz;
    IF v_start is null THEN RAISE EXCEPTION 'scheduledStartTime is required.'; END IF;
    v_duration := coalesce((p_payload->>'durationMinutes')::integer, 60);
    IF v_duration < 60 or v_duration > 300 or mod(v_duration, 30) <> 0 THEN
      RAISE EXCEPTION 'Booking duration must be between 60 minutes and 5 hours in 30-minute increments.';
    END IF;

    v_close := (((v_start at time zone 'Asia/Kolkata')::date)::timestamp + time '23:30') at time zone 'Asia/Kolkata';
    IF v_start < (((v_start at time zone 'Asia/Kolkata')::date)::timestamp + time '10:00') at time zone 'Asia/Kolkata' THEN
      RAISE EXCEPTION 'Booking cannot start before operating hours (10:00 AM).';
    END IF;
    IF v_start >= v_close THEN RAISE EXCEPTION 'Booking cannot start at or after closing time (11:30 PM).'; END IF;
    v_end := v_start + make_interval(mins => v_duration);
    IF v_end > v_close THEN RAISE EXCEPTION 'Booking cannot extend beyond closing time (11:30 PM).'; END IF;

    IF not coalesce((p_payload->>'overrideConflict')::boolean, false) THEN
      SELECT * INTO v_other_booking FROM public.bookings
      WHERE station_id = v_station.id
        and status in ('SCHEDULED', 'READY')
        and scheduled_start_time < (v_end + interval '1 minute')
        and scheduled_end_time > (v_start - interval '1 minute')
      ORDER BY scheduled_start_time asc LIMIT 1;
      IF found THEN
        v_conflict := public.rd_conflict_json(v_station.id, 'BOOKING_VS_BOOKING',
          jsonb_build_object('id', 'pending', 'type', 'BOOKING', 'name', coalesce(nullif(p_payload->>'customerName', ''), 'Customer'), 'stationId', v_station.id, 'stationName', v_station.name, 'startTime', v_start, 'endTime', v_end, 'playerCount', v_player_count, 'status', 'SCHEDULED'),
          public.rd_booking_json(v_other_booking.id),
          greatest(0, floor(extract(epoch from (v_end - v_other_booking.scheduled_start_time)) / 60)::integer),
          format('Booking overlaps reservation for %s.', v_other_booking.customer_name)
        );
        INSERT INTO public.sync_conflicts (entity_type, entity_id, conflict_type, local_payload, authoritative_payload)
        VALUES ('BOOKING', null, 'BOOKING_VS_BOOKING', p_payload, public.rd_booking_json(v_other_booking.id));
        v_result := jsonb_build_object('ok', false, 'conflict', true, 'message', 'Booking overlaps an existing reservation.', 'conflictData', v_conflict);
        PERFORM public.rd_record_mutation_result(v_mutation_id, 'BOOKING', null, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
        RETURN v_result;
      END IF;
    END IF;

    v_booking_id := 'bok_' || replace(gen_random_uuid()::text, '-', '');
    v_customer_name := coalesce(nullif(btrim(p_payload->>'customerName'), ''), 'Customer');
    v_customer_phone := nullif(btrim(p_payload->>'customerPhone'), '');
    v_group_id := nullif(p_payload->>'groupId', '');
    v_business_date := (v_start at time zone 'Asia/Kolkata')::date;

    -- Generate sequential daily token
    SELECT token_num, token_disp INTO v_token_number, v_token_display
    FROM public.rd_generate_daily_token(v_business_date);

    -- Ensure booking group exists if group_id is provided
    IF v_group_id is not null THEN
      INSERT INTO public.booking_groups (
        id, title, primary_contact_name, primary_contact_phone,
        token_number, token_display, business_date
      )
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
    END IF;

    INSERT INTO public.bookings (
      id, group_id, station_id, setup_type_id, setup_title, platform, tier,
      player_count, customer_name, customer_phone, scheduled_date,
      scheduled_start_time, scheduled_end_time, duration_minutes, status, start_method,
      token_number, token_display, business_date
    ) VALUES (
      v_booking_id, v_group_id, v_station.id, v_setup.id, v_setup.title, v_setup.platform, v_station.tier,
      v_player_count, v_customer_name, v_customer_phone, v_business_date,
      v_start, v_end, v_duration, 'SCHEDULED', coalesce(nullif(p_payload->>'startMethod', ''), 'MANUAL'),
      v_token_number, v_token_display, v_business_date
    );

    v_result := jsonb_build_object('ok', true, 'booking', public.rd_booking_json(v_booking_id));
    v_event_type := 'BOOKING_CREATED';

  ELSIF p_operation = 'create_group_booking' THEN
    v_group_id := 'grp_' || replace(gen_random_uuid()::text, '-', '');
    v_business_date := null;

    -- Pick first booking date as representative date for token sequence
    FOR v_item IN SELECT * FROM jsonb_array_elements(coalesce(p_payload->'bookings', '[]'::jsonb))
    LOOP
      IF v_business_date is null AND (v_item->>'scheduledStartTime') is not null THEN
        v_business_date := ((v_item->>'scheduledStartTime')::timestamptz at time zone 'Asia/Kolkata')::date;
      END IF;
    END LOOP;
    v_business_date := coalesce(v_business_date, (v_now at time zone 'Asia/Kolkata')::date);

    -- Generate sequential daily token for the group
    SELECT token_num, token_disp INTO v_token_number, v_token_display
    FROM public.rd_generate_daily_token(v_business_date);

    INSERT INTO public.booking_groups (
      id, title, primary_contact_name, primary_contact_phone,
      token_number, token_display, business_date
    )
    VALUES (
      v_group_id,
      coalesce(nullif(btrim(p_payload->>'groupName'), ''), 'Group Booking'),
      coalesce(nullif(btrim(p_payload->>'customerName'), ''), 'Group Customer'),
      nullif(btrim(p_payload->>'customerPhone'), ''),
      v_token_number,
      v_token_display,
      v_business_date
    );

    FOR v_item IN SELECT * FROM jsonb_array_elements(coalesce(p_payload->'bookings', '[]'::jsonb))
    LOOP
      v_booking_id := 'bok_' || replace(gen_random_uuid()::text, '-', '');
      SELECT * INTO v_station FROM public.stations WHERE id = v_item->>'stationId';
      SELECT * INTO v_setup FROM public.setup_types WHERE id = coalesce(nullif(v_item->>'setupTypeId', ''), v_station.setup_type_id);
      v_start := (v_item->>'scheduledStartTime')::timestamptz;
      v_duration := coalesce((v_item->>'durationMinutes')::integer, 60);
      v_end := v_start + make_interval(mins => v_duration);
      v_player_count := greatest(1, coalesce((v_item->>'playerCount')::integer, 1));

      INSERT INTO public.bookings (
        id, group_id, station_id, setup_type_id, setup_title, platform, tier,
        player_count, customer_name, customer_phone, scheduled_date,
        scheduled_start_time, scheduled_end_time, duration_minutes, status, start_method,
        token_number, token_display, business_date
      ) VALUES (
        v_booking_id, v_group_id, v_station.id, v_setup.id, v_setup.title, v_setup.platform, v_station.tier,
        v_player_count,
        coalesce(nullif(btrim(v_item->>'customerName'), ''), nullif(btrim(p_payload->>'customerName'), ''), 'Group Guest'),
        nullif(btrim(v_item->>'customerPhone'), ''),
        (v_start at time zone 'Asia/Kolkata')::date,
        v_start, v_end, v_duration, 'SCHEDULED', 'MANUAL',
        v_token_number, v_token_display, v_business_date
      );

      v_created_bookings := v_created_bookings || jsonb_build_array(public.rd_booking_json(v_booking_id));
    END LOOP;

    v_result := jsonb_build_object('ok', true, 'group', jsonb_build_object('id', v_group_id, 'tokenDisplay', v_token_display, 'tokenNumber', v_token_number), 'bookings', v_created_bookings);
    v_event_type := 'GROUP_BOOKING_CREATED';

  ELSIF p_operation = 'update_booking' THEN
    SELECT * INTO v_booking FROM public.bookings WHERE id = p_payload->>'bookingId' FOR UPDATE;
    IF not found THEN RAISE EXCEPTION 'Booking not found.'; END IF;
    IF v_booking.status in ('ACTIVE', 'COMPLETED', 'CANCELLED') THEN
      RAISE EXCEPTION 'Cannot update booking in status %.', v_booking.status;
    END IF;

    v_target_station_id := coalesce(nullif(p_payload->>'stationId', ''), v_booking.station_id);
    SELECT * INTO v_station FROM public.stations WHERE id = v_target_station_id;
    IF not found THEN RAISE EXCEPTION 'Station not found.'; END IF;
    IF v_station.status = 'maintenance' THEN RAISE EXCEPTION 'Station % is under maintenance.', v_station.name; END IF;

    SELECT * INTO v_setup FROM public.setup_types WHERE id = coalesce(nullif(p_payload->>'setupTypeId', ''), v_station.setup_type_id);
    v_player_count := greatest(1, coalesce((p_payload->>'playerCount')::integer, v_booking.player_count));
    IF not (v_player_count = any(v_setup.allowed_player_counts)) THEN
      RAISE EXCEPTION 'Player count % is not supported for %.', v_player_count, v_station.name;
    END IF;

    v_start := coalesce((p_payload->>'scheduledStartTime')::timestamptz, v_booking.scheduled_start_time);
    v_duration := coalesce((p_payload->>'durationMinutes')::integer, v_booking.duration_minutes);
    IF v_duration < 60 or v_duration > 300 or mod(v_duration, 30) <> 0 THEN
      RAISE EXCEPTION 'Booking duration must be between 60 minutes and 5 hours in 30-minute increments.';
    END IF;

    v_close := (((v_start at time zone 'Asia/Kolkata')::date)::timestamp + time '23:30') at time zone 'Asia/Kolkata';
    IF v_start < (((v_start at time zone 'Asia/Kolkata')::date)::timestamp + time '10:00') at time zone 'Asia/Kolkata' THEN
      RAISE EXCEPTION 'Booking cannot start before operating hours (10:00 AM).';
    END IF;
    IF v_start >= v_close THEN RAISE EXCEPTION 'Booking cannot start at or after closing time (11:30 PM).'; END IF;
    v_end := v_start + make_interval(mins => v_duration);
    IF v_end > v_close THEN RAISE EXCEPTION 'Booking cannot extend beyond closing time (11:30 PM).'; END IF;

    IF not coalesce((p_payload->>'overrideConflict')::boolean, false) THEN
      SELECT * INTO v_other_booking FROM public.bookings
      WHERE station_id = v_station.id
        and id <> v_booking.id
        and status in ('SCHEDULED', 'READY')
        and scheduled_start_time < (v_end + interval '1 minute')
        and scheduled_end_time > (v_start - interval '1 minute')
      ORDER BY scheduled_start_time asc LIMIT 1;
      IF found THEN
        v_conflict := public.rd_conflict_json(v_station.id, 'BOOKING_VS_BOOKING',
          public.rd_booking_json(v_booking.id),
          public.rd_booking_json(v_other_booking.id),
          greatest(0, floor(extract(epoch from (v_end - v_other_booking.scheduled_start_time)) / 60)::integer),
          format('Updated booking overlaps reservation for %s.', v_other_booking.customer_name)
        );
        INSERT INTO public.sync_conflicts (entity_type, entity_id, conflict_type, local_payload, authoritative_payload)
        VALUES ('BOOKING', v_booking.id, 'BOOKING_VS_BOOKING', p_payload, public.rd_booking_json(v_other_booking.id));
        v_result := jsonb_build_object('ok', false, 'conflict', true, 'message', 'Booking overlaps an existing reservation.', 'conflictData', v_conflict);
        PERFORM public.rd_record_mutation_result(v_mutation_id, 'BOOKING', v_booking.id, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
        RETURN v_result;
      END IF;
    END IF;

    -- Token fields are preserved untouched across update/reschedule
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
    v_event_type := 'BOOKING_UPDATED';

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
