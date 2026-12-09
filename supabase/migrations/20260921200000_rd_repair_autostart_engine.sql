-- ====================================================================
-- Migration: 20260921200000_rd_repair_autostart_engine.sql
-- Description: Full-reliability repair of server-side 5-minute auto-start engine
-- ====================================================================

CREATE OR REPLACE FUNCTION public.rd_auto_start_due_bookings()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_booking public.bookings%rowtype;
  v_station public.stations%rowtype;
  v_session_id text;
  v_mutation_id text;
  v_now timestamptz := now();
  v_local_day date := (v_now at time zone 'Asia/Kolkata')::date;
  v_open timestamptz := (v_local_day::timestamp + time '10:00') at time zone 'Asia/Kolkata';
  v_close timestamptz := (v_local_day::timestamp + time '23:30') at time zone 'Asia/Kolkata';
  v_end timestamptz;
  v_result jsonb;
  v_started jsonb := '[]'::jsonb;
  v_skipped integer := 0;
  v_auto_ended integer := 0;
  v_expired_count integer := 0;
BEGIN
  -- Allow service_role (Edge Function) and postgres (direct pg_cron internal worker)
  IF auth.role() <> 'service_role' AND current_user <> 'postgres' AND session_user <> 'postgres' THEN
    RAISE EXCEPTION 'This scheduler operation is reserved for the service role or database background workers.' USING errcode = '42501';
  END IF;

  -- 1. Run automatic end of past-grace sessions before checking station availability
  -- This ensures any session past its 10-minute grace releases the station immediately
  BEGIN
    v_auto_ended := public.rd_auto_end_midnight_sessions();
  EXCEPTION WHEN OTHERS THEN
    v_auto_ended := 0;
  END;

  -- Shop operating window check (10:00 AM - 11:30 PM Asia/Kolkata)
  IF v_now < v_open OR v_now >= v_close THEN
    RETURN jsonb_build_object(
      'started', v_started,
      'count', 0,
      'skipped', 0,
      'serverTime', v_now,
      'notRun', 'outside-operating-hours'
    );
  END IF;

  -- 2. Transition SCHEDULED bookings to READY when their scheduled start time has arrived
  UPDATE public.bookings
  SET status = 'READY', version = version + 1
  WHERE status = 'SCHEDULED'
    AND scheduled_date = v_local_day
    AND scheduled_start_time <= v_now;

  -- 3. Transition unstarted bookings whose scheduled window has fully expired to CANCELLED
  -- If a booking was never started and its scheduled end has passed, it is an expired no-show
  -- This prevents stale bookings from remaining READY indefinitely or blocking future bookings
  WITH expired AS (
    UPDATE public.bookings
    SET status = 'CANCELLED',
        cancelled_at = v_now,
        version = version + 1
    WHERE status IN ('SCHEDULED', 'READY')
      AND scheduled_date = v_local_day
      AND scheduled_end_time <= v_now
    RETURNING id
  )
  SELECT count(*) INTO v_expired_count FROM expired;

  -- 4. Process all eligible overdue bookings (scheduled_start + 5 minutes has elapsed)
  -- Order by scheduled_start_time ASC so earlier bookings get priority
  FOR v_booking IN
    SELECT * FROM public.bookings
    WHERE status IN ('SCHEDULED', 'READY')
      AND scheduled_date = v_local_day
      AND scheduled_start_time <= v_now - interval '5 minutes'
      AND scheduled_end_time > v_now
    ORDER BY scheduled_start_time ASC
    FOR UPDATE SKIP LOCKED
  LOOP
    SELECT * INTO v_station FROM public.stations WHERE id = v_booking.station_id FOR UPDATE;
    v_end := v_booking.scheduled_end_time;

    -- Eligibility guard checks:
    -- - Station must exist and not be under maintenance
    -- - Booking end must be valid and within operating hours
    -- - Station must NOT already have an active or paused session
    -- - No valid conflicting booking on the same station
    IF NOT FOUND OR v_station.status = 'maintenance'
      OR v_end IS NULL OR v_end <= v_now OR v_end > v_close
      OR EXISTS (
        SELECT 1 FROM public.sessions
        WHERE station_id = v_booking.station_id
          AND status IN ('active', 'paused')
      )
      OR EXISTS (
        SELECT 1 FROM public.bookings b
        WHERE b.station_id = v_booking.station_id
          AND b.id <> v_booking.id
          AND b.status IN ('SCHEDULED', 'READY')
          AND b.scheduled_start_time < v_end
          AND b.scheduled_end_time > v_booking.scheduled_start_time
          AND b.scheduled_end_time > v_now
      ) THEN
      v_skipped := v_skipped + 1;
      CONTINUE;
    END IF;

    -- Create active session matching production start_booking path
    v_session_id := 'ses_' || replace(gen_random_uuid()::text, '-', '');
    v_mutation_id := 'mut_autostart_' || replace(gen_random_uuid()::text, '-', '');

    INSERT INTO public.sessions (
      id, station_id, setup_type_id, setup_title, platform, tier, player_count, initial_player_count,
      mode, planned_duration_minutes, start_time, end_time, actual_start_time, current_end_time,
      customer_name, customer_phone, booking_id, group_id, start_method
    ) VALUES (
      v_session_id, v_booking.station_id, v_booking.setup_type_id, v_booking.setup_title, v_booking.platform,
      COALESCE(v_station.tier, v_booking.tier, 'REG'),
      v_booking.player_count, v_booking.player_count,
      'FIXED', v_booking.duration_minutes, v_booking.scheduled_start_time, v_end, v_now, v_end,
      v_booking.customer_name, v_booking.customer_phone, v_booking.id, v_booking.group_id, 'AUTO'
    );

    -- Transition booking to ACTIVE
    UPDATE public.bookings
    SET status = 'ACTIVE',
        session_id = v_session_id,
        actual_start_time = v_now,
        start_method = 'AUTO',
        version = version + 1
    WHERE id = v_booking.id;

    -- Refresh station status to 'active'
    PERFORM public.refresh_station_status(v_booking.station_id);

    -- Build result payload and record operational event for realtime sync
    v_result := jsonb_build_object(
      'ok', true,
      'session', public.rd_session_json(v_session_id),
      'booking', public.rd_booking_json(v_booking.id)
    );

    INSERT INTO public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
    VALUES (
      'evt_' || replace(gen_random_uuid()::text, '-', ''),
      v_mutation_id,
      'BOOKING',
      v_booking.id,
      'SESSION_STARTED',
      v_result,
      'system:scheduler'
    );

    v_started := v_started || jsonb_build_object(
      'bookingId', v_booking.id,
      'sessionId', v_session_id,
      'stationId', v_booking.station_id,
      'scheduledStart', v_booking.scheduled_start_time,
      'actualStart', v_now,
      'effectiveEnd', v_end
    );
  END LOOP;

  RETURN jsonb_build_object(
    'started', v_started,
    'count', jsonb_array_length(v_started),
    'skipped', v_skipped,
    'expired', v_expired_count,
    'autoEnded', v_auto_ended,
    'serverTime', v_now
  );
END;
$function$;

-- Update the scheduler trigger to execute native database auto-start directly on every cron tick
CREATE OR REPLACE FUNCTION public.rd_trigger_scheduled_edge_jobs()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'vault', 'net'
AS $function$
DECLARE
  v_job_secret text;
  v_headers jsonb;
BEGIN
  -- 1. Execute database native auto-start immediately (100% reliable, zero network dependency)
  BEGIN
    PERFORM public.rd_auto_start_due_bookings();
  EXCEPTION WHEN OTHERS THEN
    -- Continue to edge triggers if native auto-start reports any error
    NULL;
  END;

  -- 2. Trigger edge jobs via pg_net (for Google Sheets backup and dual-path Edge Function)
  SELECT decrypted_secret
  INTO v_job_secret
  FROM vault.decrypted_secrets
  WHERE name = 'rd_dashboard_edge_job_secret'
  LIMIT 1;

  IF coalesce(v_job_secret, '') <> '' THEN
    v_headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-rd-job-secret', v_job_secret
    );

    PERFORM net.http_post(
      url := 'https://dlswlqfmxmcbqtdzsfjf.supabase.co/functions/v1/auto-start-bookings',
      headers := v_headers,
      body := '{}'::jsonb
    );

    PERFORM net.http_post(
      url := 'https://dlswlqfmxmcbqtdzsfjf.supabase.co/functions/v1/google-sheets-backup',
      headers := v_headers,
      body := '{}'::jsonb
    );
  END IF;
END;
$function$;

GRANT EXECUTE ON FUNCTION public.rd_auto_start_due_bookings() TO service_role, postgres;
GRANT EXECUTE ON FUNCTION public.rd_trigger_scheduled_edge_jobs() TO service_role, postgres;
