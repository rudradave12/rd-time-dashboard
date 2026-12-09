-- ====================================================================
-- Migration: 20260922180000_rd_daily_token_system.sql
-- Description: Implement Daily Token Number System with transactional sequence,
--              business-date boundary (Asia/Kolkata), multi-setup group sharing,
--              and preservation across transfers, edits, and auto-starts.
-- ====================================================================

-- 1. Daily Token Sequence Table
CREATE TABLE IF NOT EXISTS public.daily_token_sequences (
  business_date date PRIMARY KEY,
  last_token_number integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.daily_token_sequences ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE tablename = 'daily_token_sequences' AND policyname = 'Allow staff and service access to daily_token_sequences'
  ) THEN
    CREATE POLICY "Allow staff and service access to daily_token_sequences"
      ON public.daily_token_sequences
      FOR ALL
      TO authenticated, service_role
      USING (true)
      WITH CHECK (true);
  END IF;
END $$;

-- 2. Add Token columns to booking_groups, bookings, sessions
ALTER TABLE public.booking_groups
  ADD COLUMN IF NOT EXISTS token_number integer,
  ADD COLUMN IF NOT EXISTS token_display text,
  ADD COLUMN IF NOT EXISTS business_date date;

ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS token_number integer,
  ADD COLUMN IF NOT EXISTS token_display text,
  ADD COLUMN IF NOT EXISTS business_date date;

ALTER TABLE public.sessions
  ADD COLUMN IF NOT EXISTS token_number integer,
  ADD COLUMN IF NOT EXISTS token_display text,
  ADD COLUMN IF NOT EXISTS business_date date;

CREATE INDEX IF NOT EXISTS idx_booking_groups_date_token ON public.booking_groups (business_date, token_number);
CREATE INDEX IF NOT EXISTS idx_bookings_date_token ON public.bookings (business_date, token_number);
CREATE INDEX IF NOT EXISTS idx_sessions_date_token ON public.sessions (business_date, token_number);

-- 3. Core Token Generation Function
CREATE OR REPLACE FUNCTION public.rd_generate_daily_token(p_business_date date)
RETURNS TABLE(token_num integer, token_disp text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_num integer;
BEGIN
  INSERT INTO public.daily_token_sequences (business_date, last_token_number, updated_at)
  VALUES (p_business_date, 1, now())
  ON CONFLICT (business_date)
  DO UPDATE SET
    last_token_number = public.daily_token_sequences.last_token_number + 1,
    updated_at = now()
  RETURNING last_token_number INTO v_num;

  RETURN QUERY SELECT v_num, 'TOKEN #' || lpad(v_num::text, 3, '0');
END;
$$;

-- 4. Group Token Resolver (Ensures entire multi-setup group shares ONE token)
CREATE OR REPLACE FUNCTION public.rd_get_or_create_group_token(p_group_id text, p_business_date date)
RETURNS TABLE(token_num integer, token_disp text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_n integer;
  v_d text;
BEGIN
  IF p_group_id IS NULL OR trim(p_group_id) = '' THEN
    RETURN QUERY SELECT g.token_num, g.token_disp FROM public.rd_generate_daily_token(p_business_date) g;
    RETURN;
  END IF;

  SELECT bg.token_number, bg.token_display INTO v_n, v_d
  FROM public.booking_groups bg
  WHERE bg.id = p_group_id AND bg.token_number IS NOT NULL;

  IF FOUND AND v_n IS NOT NULL THEN
    RETURN QUERY SELECT v_n, v_d;
    RETURN;
  END IF;

  SELECT g.token_num, g.token_disp INTO v_n, v_d
  FROM public.rd_generate_daily_token(p_business_date) g;

  UPDATE public.booking_groups bg
  SET token_number = v_n,
      token_display = v_d,
      business_date = p_business_date,
      updated_at = now()
  WHERE bg.id = p_group_id;

  RETURN QUERY SELECT v_n, v_d;
END;
$$;

-- 5. Updated JSON Serializers for Bookings and Sessions
CREATE OR REPLACE FUNCTION public.rd_booking_json(p_booking_id text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'id', b.id,
    'groupId', b.group_id,
    'groupName', b.group_name,
    'stationId', b.station_id,
    'stationName', st.name,
    'stationLabel', st.label,
    'setupTypeId', b.setup_type_id,
    'setupTitle', b.setup_title,
    'platform', b.platform,
    'playerCount', b.player_count,
    'customerName', b.customer_name,
    'customerPhone', b.customer_phone,
    'scheduledDate', b.scheduled_date::text,
    'scheduledStartTime', b.scheduled_start_time,
    'scheduledEndTime', b.scheduled_end_time,
    'durationMinutes', b.duration_minutes,
    'mode', b.mode,
    'actualStartTime', b.actual_start_time,
    'startMethod', b.start_method,
    'status', b.status,
    'sessionId', b.session_id,
    'tokenNumber', b.token_number,
    'tokenDisplay', b.token_display,
    'businessDate', b.business_date::text,
    'createdAt', b.created_at,
    'updatedAt', b.updated_at
  )
  FROM public.bookings b
  JOIN public.stations st ON st.id = b.station_id
  WHERE b.id = p_booking_id
    AND public.is_rd_firebase_staff();
$$;

CREATE OR REPLACE FUNCTION public.rd_session_json(p_session_id text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'id', s.id,
    'stationId', s.station_id,
    'stationName', st.name,
    'stationLabel', st.label,
    'setupTypeId', s.setup_type_id,
    'setupTitle', s.setup_title,
    'platform', s.platform,
    'playerCount', s.player_count,
    'initialPlayerCount', s.initial_player_count,
    'actualStartTime', s.actual_start_time,
    'startTime', s.start_time,
    'endTime', coalesce(s.end_time::text, ''),
    'plannedDurationMinutes', s.planned_duration_minutes,
    'durationMinutes', s.planned_duration_minutes,
    'mode', s.mode,
    'currentEndTime', coalesce(s.current_end_time::text, ''),
    'finalEndTime', s.final_end_time,
    'isPaused', s.is_paused,
    'currentPauseStart', s.current_pause_start,
    'totalPauseSeconds', s.total_pause_seconds,
    'status', s.status,
    'customerName', s.customer_name,
    'customerPhone', s.customer_phone,
    'startMethod', s.start_method,
    'bookingId', s.booking_id,
    'groupId', s.group_id,
    'tokenNumber', s.token_number,
    'tokenDisplay', s.token_display,
    'businessDate', s.business_date::text,
    'extensions', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', e.id,
        'sessionId', e.session_id,
        'addedMinutes', e.added_minutes,
        'createdAt', e.created_at
      ) ORDER BY e.created_at ASC)
      FROM public.session_extensions e WHERE e.session_id = s.id
    ), '[]'::jsonb),
    'playerChanges', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', c.id,
        'sessionId', c.session_id,
        'delta', c.delta,
        'newPlayerCount', c.new_player_count,
        'timestamp', c.changed_at,
        'createdAt', c.created_at
      ) ORDER BY c.changed_at ASC)
      FROM public.session_player_changes c WHERE c.session_id = s.id
    ), '[]'::jsonb),
    'pauseIntervals', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', p.id,
        'sessionId', p.session_id,
        'pausedAt', p.paused_at,
        'resumedAt', p.resumed_at,
        'durationSeconds', p.duration_seconds,
        'createdAt', p.created_at
      ) ORDER BY p.paused_at ASC)
      FROM public.session_pause_intervals p WHERE p.session_id = s.id
    ), '[]'::jsonb),
    'transfers', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', t.id,
        'sessionId', t.session_id,
        'fromStationId', t.from_station_id,
        'fromStationName', t.from_station_name,
        'toStationId', t.to_station_id,
        'toStationName', t.to_station_name,
        'reason', t.reason,
        'markSourceOutOfService', t.mark_source_out_of_service,
        'transferredAt', t.transferred_at,
        'createdAt', t.created_at
      ) ORDER BY t.transferred_at ASC)
      FROM public.session_transfers t WHERE t.session_id = s.id
    ), '[]'::jsonb),
    'createdAt', s.created_at,
    'updatedAt', s.updated_at
  )
  FROM public.sessions s
  JOIN public.stations st ON st.id = s.station_id
  WHERE s.id = p_session_id
    AND public.is_rd_firebase_staff();
$$;

-- 6. Updated rd_apply_mutation_core with Token assignment & group sharing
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

    -- Strict duration rule: 60-300 minutes, 30m increments (no 30m session, no >5h)
    IF v_mode = 'FIXED' and (v_duration < 60 or v_duration > 300 or mod(v_duration, 30) <> 0) THEN
      RAISE EXCEPTION 'Initial session duration must be between 60 minutes and 5 hours in 30-minute increments.';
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
        and scheduled_start_time < (v_end + interval '1 minute')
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
      IF v_group_id is not null THEN
        SELECT token_num, token_disp INTO v_token_number, v_token_display
        FROM public.rd_get_or_create_group_token(v_group_id, v_business_date);
      ELSE
        SELECT token_num, token_disp INTO v_token_number, v_token_display
        FROM public.rd_generate_daily_token(v_business_date);
      END IF;
    END IF;

    IF v_group_id is not null THEN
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

    -- Conflict check with 1-minute internal safety buffer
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

  ELSIF p_operation = 'update_booking' THEN
    SELECT * INTO v_booking FROM public.bookings WHERE id = p_payload->>'bookingId' FOR UPDATE;
    IF not found THEN RAISE EXCEPTION 'Booking not found.'; END IF;
    IF v_booking.status not in ('SCHEDULED', 'READY') THEN RAISE EXCEPTION 'Cannot modify booking with status %.', v_booking.status; END IF;
    v_station := (SELECT s FROM public.stations s WHERE s.id = coalesce(nullif(p_payload->>'stationId', ''), v_booking.station_id));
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

    -- Conflict check with 1-minute internal safety buffer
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

-- 7. Updated rd_start_booking_locked_window (Inherit booking token when starting)
CREATE OR REPLACE FUNCTION public.rd_start_booking_locked_window(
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
  v_booking public.bookings%rowtype;
  v_station public.stations%rowtype;
  v_session_id text;
  v_now timestamptz := now();
  v_local_day date := (v_now at time zone 'Asia/Kolkata')::date;
  v_open timestamptz := (v_local_day::timestamp + time '10:00') at time zone 'Asia/Kolkata';
  v_close timestamptz := (v_local_day::timestamp + time '23:30') at time zone 'Asia/Kolkata';
  v_duration integer;
  v_end timestamptz;
  v_result jsonb;
  v_token_number integer;
  v_token_display text;
  v_business_date date;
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

  SELECT * INTO v_booking FROM public.bookings WHERE id = p_payload->>'bookingId' FOR UPDATE;
  IF not found THEN RAISE EXCEPTION 'Booking not found.'; END IF;
  IF v_booking.status not in ('SCHEDULED', 'READY') THEN RAISE EXCEPTION 'Cannot start booking with status %.', v_booking.status; END IF;

  IF v_now < v_open or v_now >= v_close THEN
    RAISE EXCEPTION 'Bookings can only start between 10:00 AM and 11:30 PM.';
  END IF;

  SELECT * INTO v_station FROM public.stations WHERE id = v_booking.station_id FOR UPDATE;
  IF exists (SELECT 1 FROM public.sessions WHERE station_id = v_station.id and status in ('active', 'paused')) THEN
    RAISE EXCEPTION 'Station % is currently occupied.', v_station.name;
  END IF;

  v_duration := coalesce(nullif(p_payload->>'adjustedDurationMinutes', '')::integer, v_booking.duration_minutes);
  IF v_duration < 60 or v_duration > 300 or mod(v_duration, 30) <> 0 THEN
    RAISE EXCEPTION 'Booking duration must be between 60 minutes and 5 hours in 30-minute increments.';
  END IF;

  -- Early vs Late start authoritative rules (Sections 8 & 28)
  IF v_now < v_booking.scheduled_start_time THEN
    -- Early start: actual start + full duration (preserves booked playtime)
    v_end := v_now + make_interval(mins => v_duration);
  ELSE
    -- On-time or Late start: scheduled end remains strictly authoritative
    v_end := v_booking.scheduled_end_time;
  END IF;

  IF v_end > v_close THEN
    RAISE EXCEPTION 'Booking end time extends past 11:30 PM closing boundary.';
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

  v_session_id := 'ses_' || replace(gen_random_uuid()::text, '-', '');
  INSERT INTO public.sessions (
    id, station_id, setup_type_id, setup_title, platform, tier, player_count, initial_player_count,
    mode, planned_duration_minutes, start_time, end_time, actual_start_time, current_end_time,
    customer_name, customer_phone, booking_id, group_id, start_method,
    token_number, token_display, business_date
  ) VALUES (
    v_session_id, v_booking.station_id, v_booking.setup_type_id, v_booking.setup_title, v_booking.platform, v_station.tier, v_booking.player_count, v_booking.player_count,
    'FIXED', v_duration, v_booking.scheduled_start_time, v_end, v_now, v_end,
    v_booking.customer_name, v_booking.customer_phone, v_booking.id, v_booking.group_id, 'MANUAL',
    v_token_number, v_token_display, v_business_date
  );

  UPDATE public.bookings
  SET status = 'ACTIVE', session_id = v_session_id, actual_start_time = v_now, start_method = 'MANUAL', version = version + 1
  WHERE id = v_booking.id;

  v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session_id), 'booking', public.rd_booking_json(v_booking.id));
  PERFORM public.rd_record_mutation_result(v_mutation_id, 'BOOKING', v_booking.id, 'start_booking', p_payload, v_result, v_actor, p_client_timestamp);
  INSERT INTO public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
  VALUES ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'BOOKING', v_booking.id, 'SESSION_STARTED', v_result, v_actor);

  RETURN v_result;
END;
$function$;

-- 8. Updated rd_auto_start_due_bookings (Inherit booking token when auto-starting)
CREATE OR REPLACE FUNCTION public.rd_auto_start_due_bookings()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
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
  v_token_number integer;
  v_token_display text;
  v_business_date date;
BEGIN
  -- Allow service_role (Edge Function) and postgres (direct pg_cron internal worker)
  IF auth.role() <> 'service_role' AND current_user <> 'postgres' AND session_user <> 'postgres' THEN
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

-- 9. Backfill existing legacy records and initialize daily_token_sequences
DO $$
DECLARE
  rec RECORD;
  v_tok integer;
  v_disp text;
  v_bdate date;
BEGIN
  -- Backfill booking_groups
  FOR rec IN
    SELECT id, COALESCE(business_date, CURRENT_DATE) as bdate
    FROM public.booking_groups
    WHERE token_number IS NULL
    ORDER BY created_at ASC
  LOOP
    SELECT token_num, token_disp INTO v_tok, v_disp FROM public.rd_generate_daily_token(rec.bdate);
    UPDATE public.booking_groups SET token_number = v_tok, token_display = v_disp, business_date = rec.bdate WHERE id = rec.id;
  END LOOP;

  -- Backfill bookings
  FOR rec IN
    SELECT b.id, b.group_id, COALESCE(b.scheduled_date, (b.scheduled_start_time AT TIME ZONE 'Asia/Kolkata')::date, CURRENT_DATE) as bdate
    FROM public.bookings b
    WHERE b.token_number IS NULL
    ORDER BY b.scheduled_start_time ASC
  LOOP
    IF rec.group_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.booking_groups WHERE id = rec.group_id AND token_number IS NOT NULL) THEN
      SELECT token_number, token_display, business_date INTO v_tok, v_disp, v_bdate FROM public.booking_groups WHERE id = rec.group_id;
      UPDATE public.bookings SET token_number = v_tok, token_display = v_disp, business_date = v_bdate WHERE id = rec.id;
    ELSE
      SELECT token_num, token_disp INTO v_tok, v_disp FROM public.rd_generate_daily_token(rec.bdate);
      UPDATE public.bookings SET token_number = v_tok, token_display = v_disp, business_date = rec.bdate WHERE id = rec.id;
    END IF;
  END LOOP;

  -- Backfill sessions
  FOR rec IN
    SELECT s.id, s.booking_id, s.group_id, COALESCE((s.actual_start_time AT TIME ZONE 'Asia/Kolkata')::date, CURRENT_DATE) as bdate
    FROM public.sessions s
    WHERE s.token_number IS NULL
    ORDER BY s.actual_start_time ASC
  LOOP
    IF rec.booking_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.bookings WHERE id = rec.booking_id AND token_number IS NOT NULL) THEN
      SELECT token_number, token_display, business_date INTO v_tok, v_disp, v_bdate FROM public.bookings WHERE id = rec.booking_id;
      UPDATE public.sessions SET token_number = v_tok, token_display = v_disp, business_date = v_bdate WHERE id = rec.id;
    ELSIF rec.group_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.booking_groups WHERE id = rec.group_id AND token_number IS NOT NULL) THEN
      SELECT token_number, token_display, business_date INTO v_tok, v_disp, v_bdate FROM public.booking_groups WHERE id = rec.group_id;
      UPDATE public.sessions SET token_number = v_tok, token_display = v_disp, business_date = v_bdate WHERE id = rec.id;
    ELSE
      SELECT token_num, token_disp INTO v_tok, v_disp FROM public.rd_generate_daily_token(rec.bdate);
      UPDATE public.sessions SET token_number = v_tok, token_display = v_disp, business_date = rec.bdate WHERE id = rec.id;
    END IF;
  END LOOP;
END $$;
