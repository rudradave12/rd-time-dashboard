-- RD DASHBOARD — Fix Overtime Auto-End: 12 Minutes (10 Visible + 2 Hidden)
-- Migration: 20260918190000_fix_overtime_12min.sql
--
-- Business Rule:
-- 1. When a fixed/regular session reaches its scheduled end time, a visible
--    "TIME OVER" label appears for 10 minutes (staff can still end manually).
-- 2. After 10 minutes of visible overtime, a 2-minute hidden auto-end grace
--    period begins. At +12:00 total past scheduled end, the session is
--    authoritatively completed by the database.
-- 3. Open Timer sessions are NOT affected (they run until 11:30 PM closing).
-- 4. The 11:30 PM closing boundary still takes absolute precedence.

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
  v_session_close TIMESTAMPTZ;
  v_session_end TIMESTAMPTZ;
  v_pause_sec INTEGER;
  v_final_end TIMESTAMPTZ;
  v_should_end BOOLEAN;
BEGIN
  -- Iterate through active or paused sessions
  FOR v_session IN
    SELECT s.*
    FROM public.sessions s
    WHERE s.status IN ('active', 'paused')
    FOR UPDATE
  LOOP
    -- Calculate 11:30 PM closing time for the session's operating day in Asia/Kolkata
    v_session_close := (((v_session.actual_start_time AT TIME ZONE 'Asia/Kolkata')::date)::timestamp + INTERVAL '23 hours 30 minutes') AT TIME ZONE 'Asia/Kolkata';

    v_should_end := FALSE;

    -- 1. Check if past 11:30 PM closing
    IF v_now >= v_session_close THEN
      v_should_end := TRUE;
      v_final_end := v_session_close;
    -- 2. For regular/fixed sessions: check if past scheduled end + 12 minutes
    --    (10 min visible TIME OVER + 2 min hidden auto-end)
    ELSIF v_session.mode <> 'OPEN_TIMER' THEN
      v_session_end := COALESCE(v_session.current_end_time, v_session.end_time);
      IF v_session_end IS NOT NULL AND v_now >= (v_session_end + INTERVAL '12 minutes') THEN
        v_should_end := TRUE;
        v_final_end := LEAST(v_session_end + INTERVAL '12 minutes', v_session_close);
      END IF;
    END IF;

    IF v_should_end THEN
      -- If session was paused, close open pause intervals
      IF v_session.is_paused AND v_session.current_pause_start IS NOT NULL THEN
        v_pause_sec := GREATEST(0, ROUND(EXTRACT(EPOCH FROM (LEAST(v_now, v_final_end) - v_session.current_pause_start)))::integer);
        UPDATE public.session_pause_intervals
        SET resumed_at = v_final_end,
            duration_seconds = v_pause_sec
        WHERE session_id = v_session.id
          AND resumed_at IS NULL;

        UPDATE public.sessions
        SET total_pause_seconds = total_pause_seconds + v_pause_sec
        WHERE id = v_session.id;
      END IF;

      -- Mark session completed
      UPDATE public.sessions
      SET status = 'completed',
          is_paused = FALSE,
          current_pause_start = NULL,
          final_end_time = LEAST(COALESCE(v_session.current_end_time, v_final_end), v_final_end),
          completed_at = LEAST(COALESCE(v_session.current_end_time, v_final_end), v_final_end),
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
  WHERE status <> 'available'
    AND status <> 'maintenance'
    AND id NOT IN (
      SELECT station_id FROM public.sessions WHERE status IN ('active', 'paused')
    );

  RETURN v_count;
END;
$$;
