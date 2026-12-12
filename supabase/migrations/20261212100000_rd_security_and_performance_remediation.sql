-- ==============================================================================
-- Migration: 20261212100000_rd_security_and_performance_remediation.sql
-- RD TIME DASHBOARD — Production Supabase Security & Performance Remediation
--
-- Scope (Idempotent, Non-Destructive, Zero App Logic Changes):
--   1. Security Definer Privilege Hardening (Principle of Least Privilege):
--      - Retain `anon` + `authenticated` ONLY on `public.get_public_display()`
--        (anonymized public /display TV feed behind table RLS).
--      - Revoke `PUBLIC` & `anon` (keep `authenticated` + `service_role`) on
--        legitimate Firebase-staff client RPCs (`rd_apply_mutation`,
--        `rd_auto_end_midnight_sessions`, `rd_backup_status`, `rd_booking_json`,
--        `rd_mark_due_bookings_ready`, `rd_session_json`,
--        `rd_staff_dashboard_snapshot`, and the 7 `rd_pos_*` staff APIs).
--      - Revoke `PUBLIC`, `anon`, and `authenticated` from internal triggers,
--        event triggers, Edge/cron jobs, and internal dispatcher delegates:
--        `rls_auto_enable`, `rd_queue_backup_event`,
--        `rd_trigger_scheduled_edge_jobs`, `rd_auto_start_due_bookings`,
--        `rd_auto_start_due_bookings_core`, `rd_claim_backup_events`,
--        `rd_complete_backup_event`, `rd_set_backup_sync_state`,
--        `rd_apply_mutation_core`, `rd_edit_session_start_time`,
--        `rd_reschedule_booking_group`, `rd_start_booking_locked_window`,
--        `rd_transfer_session`, `rd_conflict_json`, `rd_record_mutation_result`,
--        `rd_generate_daily_token`, `rd_get_or_create_group_token`,
--        `rd_pos_bill_json`, `rd_pos_calculate_validated_lines`,
--        `rd_pos_next_rd_bill_id`, `rd_pos_record_mutation_result`,
--        `rd_pos_require_staff`.
--      - Add explicit Firebase staff entry guard on `rd_apply_mutation` and
--        `rd_auto_end_midnight_sessions`, and replace the `current_user` check
--        in `rd_auto_start_due_bookings` with `session_user` + empty JWT guard.
--   2. Duplicate Index Cleanup (Zero constraint/query impact):
--      - Drop redundant `idx_booking_groups_token`, `idx_bookings_token`,
--        `idx_sessions_token` (0 idx_scan; identical to `*_date_token`).
--      - Retain `idx_booking_groups_date_token`, `idx_bookings_date_token`,
--        `idx_sessions_date_token`.
--      - Reversibility SQL:
--          CREATE INDEX IF NOT EXISTS idx_booking_groups_token ON public.booking_groups USING btree (business_date, token_number);
--          CREATE INDEX IF NOT EXISTS idx_bookings_token ON public.bookings USING btree (business_date, token_number);
--          CREATE INDEX IF NOT EXISTS idx_sessions_token ON public.sessions USING btree (business_date, token_number);
--   3. pg_net Extension Decision:
--      - Explicitly NOT moved here: `pg_net` v0.20.4 has `extrelocatable = false`,
--        `extowner = supabase_admin`, stores all 3 relations and 12 functions in
--        dedicated schema `net` (0 objects in `public`), and actively powers
--        the 1-minute `pg_cron` edge scheduler with HTTP 200 responses.
-- ==============================================================================

begin;

-- ==============================================================================
-- 1. Harden SECURITY DEFINER entry & background workers
-- ==============================================================================

create or replace function public.rd_apply_mutation(
  p_operation text,
  p_payload jsonb default '{}'::jsonb,
  p_mutation_id text default null::text,
  p_client_timestamp timestamp with time zone default null::timestamp with time zone
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_now timestamptz := now();
  v_local_day date := (v_now at time zone 'Asia/Kolkata')::date;
  v_open timestamptz;
  v_close timestamptz;
  v_duration integer;
begin
  if not (
    public.is_rd_firebase_staff()
    and (
      auth.role() = 'service_role'
      or coalesce(nullif(trim(auth.jwt()->>'sub'), ''), '') <> ''
    )
  ) then
    raise exception 'Authenticated RD Dashboard staff access is required.' using errcode = '42501';
  end if;

  if p_operation = 'edit_session_start_time' then
    return public.rd_edit_session_start_time(coalesce(p_payload, '{}'::jsonb), p_mutation_id, p_client_timestamp);
  end if;
  if p_operation = 'start_booking' then
    return public.rd_start_booking_locked_window(coalesce(p_payload, '{}'::jsonb), p_mutation_id, p_client_timestamp);
  end if;
  if p_operation = 'reschedule_booking_group' then
    return public.rd_reschedule_booking_group(coalesce(p_payload, '{}'::jsonb), p_mutation_id, p_client_timestamp);
  end if;

  if p_operation in ('update_booking', 'reschedule_booking', 'transfer_booking')
    and nullif(p_payload->>'durationMinutes', '') is not null then
    v_duration := (p_payload->>'durationMinutes')::integer;
    if v_duration < 60 or v_duration > 300 or mod(v_duration, 30) <> 0 then
      raise exception 'Booking duration must be between 60 minutes and 5 hours in 30-minute increments.';
    end if;
  end if;

  return public.rd_apply_mutation_core(
    p_operation,
    coalesce(p_payload, '{}'::jsonb),
    p_mutation_id,
    p_client_timestamp
  );
end;
$function$;

create or replace function public.rd_auto_end_midnight_sessions()
returns integer
language plpgsql
security definer
set search_path to 'public'
as $function$
DECLARE
  v_session RECORD;
  v_now TIMESTAMPTZ := now();
  v_session_close TIMESTAMPTZ;
  v_effective_end TIMESTAMPTZ;
  v_auto_end_limit TIMESTAMPTZ;
  v_ended_count INTEGER := 0;
BEGIN
  IF NOT (
    (
      public.is_rd_firebase_staff()
      AND (
        auth.role() = 'service_role'
        OR COALESCE(NULLIF(trim(auth.jwt()->>'sub'), ''), '') <> ''
      )
    )
    OR (
      NULLIF(current_setting('request.jwt.claims', true), '') IS NULL
      AND session_user IN ('postgres', 'supabase_admin')
    )
  ) THEN
    RAISE EXCEPTION 'Authenticated RD Dashboard staff access is required.' USING errcode = '42501';
  END IF;

  FOR v_session IN
    SELECT id, station_id, start_time, actual_start_time, current_end_time, end_time, mode, planned_duration_minutes, booking_id, is_paused, current_pause_start
    FROM public.sessions
    WHERE status IN ('active', 'paused')
    FOR UPDATE
  LOOP
    -- 11:30 PM Hard Close for the operating day of the session
    v_session_close := (((v_session.actual_start_time AT TIME ZONE 'Asia/Kolkata')::date)::timestamp + time '23:30') AT TIME ZONE 'Asia/Kolkata';

    IF v_now >= v_session_close THEN
      IF v_session.is_paused AND v_session.current_pause_start IS NOT NULL THEN
        UPDATE public.session_pause_intervals
        SET resumed_at = v_session_close,
            duration_seconds = GREATEST(0, ROUND(EXTRACT(EPOCH FROM (v_session_close - v_session.current_pause_start)))::integer)
        WHERE session_id = v_session.id AND resumed_at IS NULL;
      END IF;

      UPDATE public.sessions
      SET status = 'completed',
          is_paused = FALSE,
          current_pause_start = NULL,
          final_end_time = v_session_close,
          completed_at = v_session_close,
          version = version + 1
      WHERE id = v_session.id;

      IF v_session.booking_id IS NOT NULL THEN
        UPDATE public.bookings
        SET status = 'COMPLETED',
            version = version + 1
        WHERE id = v_session.booking_id;
      END IF;

      PERFORM public.refresh_station_status(v_session.station_id);
      v_ended_count := v_ended_count + 1;

    ELSIF v_session.mode <> 'OPEN_TIMER' THEN
      -- In FIXED mode: effective end is actualStart + duration for early starts, else current_end_time
      IF v_session.booking_id IS NOT NULL AND v_session.actual_start_time < v_session.start_time THEN
        v_effective_end := v_session.actual_start_time + make_interval(mins => v_session.planned_duration_minutes);
      ELSE
        v_effective_end := COALESCE(v_session.current_end_time, v_session.end_time);
      END IF;

      IF v_effective_end IS NOT NULL THEN
        v_auto_end_limit := v_effective_end + interval '10 minutes';
        IF v_now >= v_auto_end_limit THEN
          IF v_session.is_paused AND v_session.current_pause_start IS NOT NULL THEN
            UPDATE public.session_pause_intervals
            SET resumed_at = v_auto_end_limit,
                duration_seconds = GREATEST(0, ROUND(EXTRACT(EPOCH FROM (v_auto_end_limit - v_session.current_pause_start)))::integer)
            WHERE session_id = v_session.id AND resumed_at IS NULL;
          END IF;

          UPDATE public.sessions
          SET status = 'completed',
              is_paused = FALSE,
              current_pause_start = NULL,
              final_end_time = v_auto_end_limit,
              completed_at = v_auto_end_limit,
              version = version + 1
          WHERE id = v_session.id;

          IF v_session.booking_id IS NOT NULL THEN
            UPDATE public.bookings
            SET status = 'COMPLETED',
                version = version + 1
            WHERE id = v_session.booking_id;
          END IF;

          PERFORM public.refresh_station_status(v_session.station_id);
          v_ended_count := v_ended_count + 1;
        END IF;
      END IF;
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

  RETURN v_ended_count;
END;
$function$;

create or replace function public.rd_auto_start_due_bookings()
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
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
  v_token_number integer;
  v_token_display text;
  v_business_date date;
BEGIN
  -- Allow service_role (Edge Function) and postgres (direct pg_cron internal worker)
  IF NOT (
    auth.role() = 'service_role'
    OR (
      NULLIF(current_setting('request.jwt.claims', true), '') IS NULL
      AND session_user IN ('postgres', 'supabase_admin')
    )
  ) THEN
    RAISE EXCEPTION 'This scheduler operation is reserved for the service role or database background workers.' USING errcode = '42501';
  END IF;

  -- 1. Run automatic end of past-grace sessions before checking station availability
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

    -- Inherit token from booking; if not set, generate via group token resolver
    v_token_number := v_booking.token_number;
    v_token_display := v_booking.token_display;
    v_business_date := coalesce(v_booking.business_date, v_local_day);
    IF v_token_number is null THEN
      SELECT token_num, token_disp INTO v_token_number, v_token_display
      FROM public.rd_get_or_create_group_token(v_booking.group_id, v_business_date);
      UPDATE public.bookings SET token_number = v_token_number, token_display = v_token_display, business_date = v_business_date WHERE id = v_booking.id;
    END IF;

    -- Create active session matching production start_booking path
    v_session_id := 'ses_' || replace(gen_random_uuid()::text, '-', '');
    v_mutation_id := 'mut_autostart_' || replace(gen_random_uuid()::text, '-', '');

    INSERT INTO public.sessions (
      id, station_id, setup_type_id, setup_title, platform, tier, player_count, initial_player_count,
      mode, planned_duration_minutes, start_time, end_time, actual_start_time, current_end_time,
      customer_name, customer_phone, booking_id, group_id, start_method,
      token_number, token_display, business_date
    ) VALUES (
      v_session_id, v_booking.station_id, v_booking.setup_type_id, v_booking.setup_title, v_booking.platform,
      COALESCE(v_station.tier, v_booking.tier, 'REG'),
      v_booking.player_count, v_booking.player_count,
      'FIXED', v_booking.duration_minutes, v_booking.scheduled_start_time, v_end, v_now, v_end,
      v_booking.customer_name, v_booking.customer_phone, v_booking.id, v_booking.group_id, 'AUTO',
      v_token_number, v_token_display, v_business_date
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
      'tokenDisplay', v_token_display,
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

-- ==============================================================================
-- 2. Explicit Least-Privilege Function Grants (All SECURITY DEFINER functions)
-- ==============================================================================

-- Group A: Intentional Public TV Display RPC (strictly anonymized output)
revoke all on function public.get_public_display() from public;
grant execute on function public.get_public_display() to anon, authenticated, service_role;

-- Group B: Firebase-Staff Client RPCs (no anon access)
revoke all on function public.rd_apply_mutation(text, jsonb, text, timestamp with time zone) from public, anon;
grant execute on function public.rd_apply_mutation(text, jsonb, text, timestamp with time zone) to authenticated, service_role;

revoke all on function public.rd_auto_end_midnight_sessions() from public, anon;
grant execute on function public.rd_auto_end_midnight_sessions() to authenticated, service_role;

revoke all on function public.rd_backup_status() from public, anon;
grant execute on function public.rd_backup_status() to authenticated, service_role;

revoke all on function public.rd_booking_json(text) from public, anon;
grant execute on function public.rd_booking_json(text) to authenticated, service_role;

revoke all on function public.rd_mark_due_bookings_ready() from public, anon;
grant execute on function public.rd_mark_due_bookings_ready() to authenticated, service_role;

revoke all on function public.rd_session_json(text) from public, anon;
grant execute on function public.rd_session_json(text) to authenticated, service_role;

revoke all on function public.rd_staff_dashboard_snapshot() from public, anon;
grant execute on function public.rd_staff_dashboard_snapshot() to authenticated, service_role;

revoke all on function public.rd_pos_get_pricing_rules() from public, anon;
grant execute on function public.rd_pos_get_pricing_rules() to authenticated, service_role;

revoke all on function public.rd_pos_create_bill(jsonb, text, timestamp with time zone) from public, anon;
grant execute on function public.rd_pos_create_bill(jsonb, text, timestamp with time zone) to authenticated, service_role;

revoke all on function public.rd_pos_correct_bill(jsonb, text, timestamp with time zone) from public, anon;
grant execute on function public.rd_pos_correct_bill(jsonb, text, timestamp with time zone) to authenticated, service_role;

revoke all on function public.rd_pos_delete_bill(jsonb, text, timestamp with time zone) from public, anon;
grant execute on function public.rd_pos_delete_bill(jsonb, text, timestamp with time zone) to authenticated, service_role;

revoke all on function public.rd_pos_list_bills(jsonb) from public, anon;
grant execute on function public.rd_pos_list_bills(jsonb) to authenticated, service_role;

revoke all on function public.rd_pos_get_bill(text) from public, anon;
grant execute on function public.rd_pos_get_bill(text) to authenticated, service_role;

revoke all on function public.rd_pos_get_financials(jsonb) from public, anon;
grant execute on function public.rd_pos_get_financials(jsonb) to authenticated, service_role;

-- Group C: Triggers, Event Triggers, Background/Edge Jobs & Internal Helpers
revoke all on function public.rls_auto_enable() from public, anon, authenticated;
revoke all on function public.rd_queue_backup_event() from public, anon, authenticated;
revoke all on function public.rd_trigger_scheduled_edge_jobs() from public, anon, authenticated, service_role;

revoke all on function public.rd_auto_start_due_bookings() from public, anon, authenticated;
grant execute on function public.rd_auto_start_due_bookings() to service_role;

revoke all on function public.rd_auto_start_due_bookings_core() from public, anon, authenticated, service_role;

revoke all on function public.rd_claim_backup_events(integer) from public, anon, authenticated;
grant execute on function public.rd_claim_backup_events(integer) to service_role;

revoke all on function public.rd_complete_backup_event(text, boolean, text) from public, anon, authenticated;
grant execute on function public.rd_complete_backup_event(text, boolean, text) to service_role;

revoke all on function public.rd_set_backup_sync_state(boolean, boolean, text, boolean) from public, anon, authenticated;
grant execute on function public.rd_set_backup_sync_state(boolean, boolean, text, boolean) to service_role;

revoke all on function public.rd_apply_mutation_core(text, jsonb, text, timestamp with time zone) from public, anon, authenticated;
grant execute on function public.rd_apply_mutation_core(text, jsonb, text, timestamp with time zone) to service_role;

revoke all on function public.rd_edit_session_start_time(jsonb, text, timestamp with time zone) from public, anon, authenticated;
grant execute on function public.rd_edit_session_start_time(jsonb, text, timestamp with time zone) to service_role;

revoke all on function public.rd_reschedule_booking_group(jsonb, text, timestamp with time zone) from public, anon, authenticated;
grant execute on function public.rd_reschedule_booking_group(jsonb, text, timestamp with time zone) to service_role;

revoke all on function public.rd_start_booking_locked_window(jsonb, text, timestamp with time zone) from public, anon, authenticated;
grant execute on function public.rd_start_booking_locked_window(jsonb, text, timestamp with time zone) to service_role;

revoke all on function public.rd_transfer_session(jsonb, text, timestamp with time zone) from public, anon, authenticated;
grant execute on function public.rd_transfer_session(jsonb, text, timestamp with time zone) to service_role;

revoke all on function public.rd_conflict_json(text, text, jsonb, jsonb, integer, text) from public, anon, authenticated;
grant execute on function public.rd_conflict_json(text, text, jsonb, jsonb, integer, text) to service_role;

revoke all on function public.rd_record_mutation_result(text, text, text, text, jsonb, jsonb, text, timestamp with time zone) from public, anon, authenticated;
grant execute on function public.rd_record_mutation_result(text, text, text, text, jsonb, jsonb, text, timestamp with time zone) to service_role;

revoke all on function public.rd_generate_daily_token(date) from public, anon, authenticated;
grant execute on function public.rd_generate_daily_token(date) to service_role;

revoke all on function public.rd_get_or_create_group_token(text, date) from public, anon, authenticated;
grant execute on function public.rd_get_or_create_group_token(text, date) to service_role;

revoke all on function public.rd_pos_bill_json(uuid) from public, anon, authenticated;
grant execute on function public.rd_pos_bill_json(uuid) to service_role;

revoke all on function public.rd_pos_calculate_validated_lines(jsonb) from public, anon, authenticated;
grant execute on function public.rd_pos_calculate_validated_lines(jsonb) to service_role;

revoke all on function public.rd_pos_next_rd_bill_id() from public, anon, authenticated;
grant execute on function public.rd_pos_next_rd_bill_id() to service_role;

revoke all on function public.rd_pos_record_mutation_result(text, text, uuid, text, jsonb, text, timestamp with time zone) from public, anon, authenticated;
grant execute on function public.rd_pos_record_mutation_result(text, text, uuid, text, jsonb, text, timestamp with time zone) to service_role;

revoke all on function public.rd_pos_require_staff() from public, anon, authenticated;
grant execute on function public.rd_pos_require_staff() to service_role;

-- ==============================================================================
-- 3. Duplicate Index Cleanup (Retain *_date_token; drop identical *_token)
-- ==============================================================================

drop index if exists public.idx_booking_groups_token;
drop index if exists public.idx_bookings_token;
drop index if exists public.idx_sessions_token;

-- ==============================================================================
-- 4. Reload PostgREST schema cache so /rest/v1/rpc permissions update immediately
-- ==============================================================================

notify pgrst, 'reload schema';

commit;
