-- RD DASHBOARD — Auto-End Midnight Sessions & Operating Day Scoping
-- Migration: 20260918103000_rd_auto_end_midnight_sessions.sql
--
-- Fixes:
-- 1. Any session with status in ('active', 'paused') whose operating day midnight has arrived (now() >= session_midnight)
--    is automatically transitioned to 'completed' with final_end_time and completed_at clamped to midnight.
-- 2. Closes open pause intervals for midnight-ended sessions.
-- 3. Marks associated bookings as COMPLETED.
-- 4. Reconciles station status so that stations without genuine active sessions become 'available'.
-- 5. Updates rd_staff_dashboard_snapshot() and get_public_display() to run auto-end and filter to the current operating day.

CREATE OR REPLACE FUNCTION public.rd_auto_end_midnight_sessions()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_session RECORD;
  v_count INTEGER := 0;
  v_now TIMESTAMPTZ := now();
  v_session_midnight TIMESTAMPTZ;
  v_pause_sec INTEGER;
BEGIN
  -- Iterate through active or paused sessions
  FOR v_session IN
    SELECT s.*
    FROM public.sessions s
    WHERE s.status IN ('active', 'paused')
    FOR UPDATE
  LOOP
    -- Calculate midnight for the session's operating day (Asia/Kolkata timezone: 10:00 AM -> 12:00 AM Midnight)
    v_session_midnight := (((v_session.actual_start_time AT TIME ZONE 'Asia/Kolkata')::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata');

    IF v_now >= v_session_midnight THEN
      -- If session was paused, close open pause intervals at midnight
      IF v_session.is_paused AND v_session.current_pause_start IS NOT NULL THEN
        v_pause_sec := GREATEST(0, ROUND(EXTRACT(EPOCH FROM (v_session_midnight - v_session.current_pause_start)))::integer);
        UPDATE public.session_pause_intervals
        SET resumed_at = v_session_midnight,
            duration_seconds = v_pause_sec
        WHERE session_id = v_session.id
          AND resumed_at IS NULL;

        UPDATE public.sessions
        SET total_pause_seconds = total_pause_seconds + v_pause_sec
        WHERE id = v_session.id;
      END IF;

      -- Mark session completed at midnight (preserving historical record)
      UPDATE public.sessions
      SET status = 'completed',
          is_paused = FALSE,
          current_pause_start = NULL,
          final_end_time = LEAST(COALESCE(v_session.current_end_time, v_session_midnight), v_session_midnight),
          completed_at = LEAST(COALESCE(v_session.current_end_time, v_session_midnight), v_session_midnight),
          version = version + 1,
          updated_at = v_now
      WHERE id = v_session.id;

      -- If associated with a booking, mark booking completed
      IF v_session.booking_id IS NOT NULL THEN
        UPDATE public.bookings
        SET status = 'COMPLETED',
            version = version + 1,
            updated_at = v_now
        WHERE id = v_session.booking_id;
      END IF;

      -- Refresh station status
      PERFORM public.refresh_station_status(v_session.station_id);

      v_count := v_count + 1;
    END IF;
  END LOOP;

  -- Ensure any station with no active or paused sessions is marked available
  UPDATE public.stations
  SET status = 'available',
      updated_at = v_now
  WHERE status <> 'maintenance'
    AND NOT EXISTS (
      SELECT 1 FROM public.sessions
      WHERE station_id = public.stations.id
        AND status IN ('active', 'paused')
    );

  RETURN v_count;
END;
$$;

GRANT EXECUTE ON FUNCTION public.rd_auto_end_midnight_sessions() TO anon, authenticated, service_role;

-- Update rd_staff_dashboard_snapshot() to auto-end midnight sessions and strictly scope to current operating day
CREATE OR REPLACE FUNCTION public.rd_staff_dashboard_snapshot()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_now TIMESTAMPTZ := now();
  v_result JSONB;
BEGIN
  IF NOT public.is_rd_firebase_staff() THEN
    RETURN NULL;
  END IF;

  -- Auto-end any sessions that have passed 12:00 AM Midnight
  PERFORM public.rd_auto_end_midnight_sessions();

  SELECT jsonb_build_object(
    'serverTime', v_now,
    'sessions', COALESCE((
      SELECT jsonb_agg(public.rd_session_json(s.id) ORDER BY s.actual_start_time ASC)
      FROM public.sessions s
      WHERE s.status IN ('active', 'paused')
        AND v_now < (((s.actual_start_time AT TIME ZONE 'Asia/Kolkata')::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')
    ), '[]'::jsonb),
    'bookings', COALESCE((
      SELECT jsonb_agg(public.rd_booking_json(b.id) ORDER BY b.scheduled_start_time ASC)
      FROM public.bookings b
      WHERE b.status IN ('SCHEDULED', 'READY', 'ACTIVE')
        AND b.scheduled_date = (v_now AT TIME ZONE 'Asia/Kolkata')::date
    ), '[]'::jsonb),
    'stations', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', st.id,
        'setupTypeId', st.setup_type_id,
        'name', st.name,
        'label', st.label,
        'type', st.type,
        'category', st.category,
        'tier', st.tier,
        'status', CASE
          WHEN st.status = 'maintenance' THEN 'maintenance'
          WHEN EXISTS (
            SELECT 1 FROM public.sessions s
            WHERE s.station_id = st.id
              AND s.status IN ('active', 'paused')
              AND v_now < (((s.actual_start_time AT TIME ZONE 'Asia/Kolkata')::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')
          ) THEN 'active'
          ELSE 'available'
        END,
        'hourlyRate', 0,
        'setupTitle', t.title,
        'displaySize', t.display_size,
        'platform', t.platform,
        'allowedPlayerCounts', t.allowed_player_counts
      ) ORDER BY st.id)
      FROM public.stations st
      JOIN public.setup_types t ON t.id = st.setup_type_id
    ), '[]'::jsonb),
    'displayProfile', COALESCE((
      SELECT jsonb_build_object(
        'id', p.id,
        'name', p.name,
        'selectedStationIds', p.selected_station_ids,
        'showUpcoming', p.show_upcoming,
        'layoutMode', p.layout_mode,
        'updatedAt', p.updated_at
      )
      FROM public.display_profiles p
      WHERE p.id = 'default'
    ), '{}'::jsonb)
  ) INTO v_result;

  RETURN v_result;
END;
$$;

GRANT EXECUTE ON FUNCTION public.rd_staff_dashboard_snapshot() TO anon, authenticated, service_role;

-- Update get_public_display() to auto-end midnight sessions and filter to current operating day
CREATE OR REPLACE FUNCTION public.get_public_display()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_now TIMESTAMPTZ := now();
  v_result JSONB;
BEGIN
  PERFORM public.rd_auto_end_midnight_sessions();

  SELECT jsonb_build_object(
    'profile', COALESCE((
      SELECT jsonb_build_object(
        'id', p.id,
        'selectedStationIds', p.selected_station_ids,
        'showUpcoming', false,
        'layoutMode', p.layout_mode,
        'updatedAt', p.updated_at
      )
      FROM public.display_profiles p
      WHERE p.id = 'default'
    ), '{}'::jsonb),
    'sessions', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'stationId', s.station_id,
        'stationName', st.name,
        'stationLabel', st.label,
        'setupTitle', s.setup_title,
        'platform', s.platform,
        'playerCount', s.player_count,
        'actualStartTime', s.actual_start_time,
        'startTime', s.actual_start_time,
        'endTime', COALESCE(s.end_time::text, ''),
        'plannedDurationMinutes', s.planned_duration_minutes,
        'durationMinutes', s.planned_duration_minutes,
        'mode', s.mode,
        'currentEndTime', COALESCE(s.current_end_time::text, ''),
        'isPaused', s.is_paused,
        'currentPauseStart', s.current_pause_start,
        'totalPauseSeconds', s.total_pause_seconds,
        'status', s.status,
        'isAdvanceBooking', (s.booking_id IS NOT NULL),
        'startMethod', s.start_method
      ) ORDER BY s.actual_start_time ASC, s.station_id ASC)
      FROM public.sessions s
      JOIN public.stations st ON st.id = s.station_id
      WHERE s.status IN ('active', 'paused')
        AND v_now < (((s.actual_start_time AT TIME ZONE 'Asia/Kolkata')::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')
    ), '[]'::jsonb)
  ) INTO v_result;

  RETURN v_result;
END;
$$;

GRANT EXECUTE ON FUNCTION public.get_public_display() TO anon, authenticated, service_role;
