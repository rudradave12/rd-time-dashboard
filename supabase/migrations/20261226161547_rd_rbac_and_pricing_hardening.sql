-- ==============================================================================
-- Migration: 20261225170000_rd_rbac_and_pricing_hardening.sql
-- Purpose:
--   Phase 2 (Database RBAC) & Phase 3 (Gaming Rate Management RPC Hardening)
--   1. Align public.rd_get_food_menu_role(), public.rd_pos_require_admin(),
--      public.rd_can_override_session_conflict(), and
--      public.rd_edit_session_start_time() with rd_internal.is_rd_firebase_admin()
--      and rd_internal.firebase_staff_allowlist instead of empty legacy tables.
--   2. Enforce admin-only RBAC on public.rd_pos_delete_bill(),
--      public.rd_pos_correct_bill(), and public.rd_pos_get_financials().
--   3. Create immutable public.pos_pricing_rule_audit table and repair
--      public.rd_pos_update_pricing_rule(), public.rd_pos_upsert_pricing_tier(),
--      and public.rd_pos_delete_pricing_tier() to enforce rd_pos_require_admin(),
--      validate setups/capacities/2h restrictions, pin search_path = '', and
--      revoke PUBLIC/anon EXECUTE grants.
--   4. Harden remaining trigger and POS SECURITY DEFINER helpers with empty
--      search_path and strict privilege revocations without altering UI or
--      four-mode operational logic.
-- ==============================================================================

BEGIN;

-- Ensure private Firebase UID helper exists in rd_internal for persistent device session
-- and strict claim checks even when earlier baseline drifted directly in production.
CREATE OR REPLACE FUNCTION rd_internal.current_verified_firebase_uid()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT CASE
    WHEN auth.role() = 'authenticated'
      AND auth.jwt() ->> 'iss' = 'https://securetoken.google.com/rd-time-management-web'
      AND auth.jwt() ->> 'aud' = 'rd-time-management-web'
      AND coalesce(auth.jwt() -> 'firebase' ->> 'sign_in_provider', '') <> 'anonymous'
      AND nullif(btrim(coalesce(auth.jwt() ->> 'sub', '')), '') IS NOT NULL
    THEN btrim(auth.jwt() ->> 'sub')
    ELSE NULL
  END;
$function$;

REVOKE ALL ON FUNCTION rd_internal.current_verified_firebase_uid() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION rd_internal.current_verified_firebase_uid() TO service_role;

-- ------------------------------------------------------------------------------
-- 1. Canonical Firebase Admin / Role Helpers
-- ------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rd_get_food_menu_role()
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_uid text;
  v_sign_in_provider text;
BEGIN
  IF auth.role() = 'service_role' THEN
    RETURN 'OWNER';
  END IF;

  IF NOT public.is_rd_firebase_staff() THEN
    RETURN NULL;
  END IF;

  v_sign_in_provider := coalesce(auth.jwt()->'firebase'->>'sign_in_provider', '');
  IF v_sign_in_provider = 'anonymous' THEN
    RETURN NULL;
  END IF;

  v_uid := nullif(btrim(coalesce(auth.jwt()->>'sub', '')), '');
  IF v_uid IS NULL THEN
    RETURN NULL;
  END IF;

  IF rd_internal.is_rd_firebase_admin() THEN
    RETURN 'ADMIN';
  END IF;

  RETURN 'STAFF';
END;
$function$;

REVOKE ALL ON FUNCTION public.rd_get_food_menu_role() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rd_get_food_menu_role() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.rd_pos_require_admin()
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_sign_in_provider text := coalesce(auth.jwt()->'firebase'->>'sign_in_provider', '');
BEGIN
  IF auth.role() <> 'service_role' AND v_sign_in_provider = 'anonymous' THEN
    RAISE EXCEPTION 'RD Dashboard administrator access is required.'
      USING ERRCODE = '42501';
  END IF;

  RETURN rd_internal.require_rd_admin();
END;
$function$;

REVOKE ALL ON FUNCTION public.rd_pos_require_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rd_pos_require_admin() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.rd_can_override_session_conflict()
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_sign_in_provider text := coalesce(auth.jwt()->'firebase'->>'sign_in_provider', '');
BEGIN
  IF auth.role() = 'service_role' THEN
    RETURN true;
  END IF;

  IF v_sign_in_provider = 'anonymous' THEN
    RETURN false;
  END IF;

  RETURN rd_internal.is_rd_firebase_admin();
END;
$function$;

REVOKE ALL ON FUNCTION public.rd_can_override_session_conflict() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rd_can_override_session_conflict() TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 2. Start-Time Edit Conflict Override Alignment
-- ------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rd_edit_session_start_time(
  p_payload jsonb DEFAULT '{}'::jsonb,
  p_mutation_id text DEFAULT NULL::text,
  p_client_timestamp timestamp with time zone DEFAULT NULL::timestamp with time zone
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_now timestamptz := now();
  v_actor text := coalesce(
    nullif(trim(auth.jwt()->>'sub'), ''),
    CASE WHEN auth.role() = 'service_role' THEN 'service_role' ELSE '' END
  );
  v_sign_in_provider text := coalesce(auth.jwt()->'firebase'->>'sign_in_provider', '');
  v_mutation_id text := coalesce(
    nullif(trim(p_mutation_id), ''),
    'mut_' || replace(gen_random_uuid()::text, '-', '')
  );
  v_existing jsonb;
  v_station_id text;
  v_sorted_station_ids text[];
  v_lock_attempt integer := 0;
  v_session public.sessions%rowtype;
  v_other_booking public.bookings%rowtype;
  v_session_id text;
  v_expected_version bigint;
  v_override_conflict boolean := false;
  v_can_override_conflict boolean := false;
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
BEGIN
  IF auth.role() <> 'service_role' AND (
    NOT public.is_rd_firebase_staff()
    OR v_actor = ''
    OR v_sign_in_provider = 'anonymous'
  ) THEN
    RAISE EXCEPTION 'Authenticated RD Dashboard staff access is required.' USING ERRCODE = '42501';
  END IF;

  IF p_payload IS NOT NULL AND jsonb_typeof(p_payload) <> 'object' THEN
    RAISE EXCEPTION 'Mutation payload must be a JSON object.' USING ERRCODE = '22023';
  END IF;

  SELECT result INTO v_existing
  FROM public.mutation_receipts
  WHERE mutation_id = v_mutation_id AND actor_uid = v_actor;
  IF FOUND THEN
    RETURN v_existing;
  END IF;

  IF EXISTS (SELECT 1 FROM public.mutation_receipts WHERE mutation_id = v_mutation_id) THEN
    RAISE EXCEPTION 'Mutation ID belongs to another user.' USING ERRCODE = '42501';
  END IF;

  v_session_id := nullif(btrim(coalesce(p_payload->>'sessionId', '')), '');
  IF v_session_id IS NULL THEN
    RAISE EXCEPTION 'sessionId is required.' USING ERRCODE = '22023';
  END IF;

  <<lock_loop>>
  LOOP
    v_lock_attempt := v_lock_attempt + 1;

    SELECT station_id INTO v_station_id
    FROM public.sessions
    WHERE id = v_session_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Session not found.' USING ERRCODE = 'P0002';
    END IF;

    PERFORM 1 FROM public.stations WHERE id = v_station_id FOR UPDATE;

    SELECT * INTO v_session
    FROM public.sessions
    WHERE id = v_session_id
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Session not found.' USING ERRCODE = 'P0002';
    END IF;

    EXIT lock_loop WHEN v_session.station_id = v_station_id;

    SELECT array_agg(DISTINCT s_id ORDER BY s_id ASC)
    INTO v_sorted_station_ids
    FROM unnest(ARRAY[v_station_id, v_session.station_id]) AS s_id
    WHERE nullif(btrim(s_id), '') IS NOT NULL;

    IF array_length(v_sorted_station_ids, 1) IS NOT NULL THEN
      PERFORM 1
      FROM public.stations st
      WHERE st.id = ANY(v_sorted_station_ids)
      ORDER BY st.id ASC
      FOR UPDATE;
    END IF;

    IF v_lock_attempt >= 2 THEN
      SELECT * INTO v_session
      FROM public.sessions
      WHERE id = v_session_id
      FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Session not found.' USING ERRCODE = 'P0002';
      END IF;
      EXIT lock_loop;
    END IF;
  END LOOP lock_loop;

  IF v_session.status NOT IN ('active', 'paused') THEN
    RAISE EXCEPTION 'Cannot edit start time of an inactive session.' USING ERRCODE = '22023';
  END IF;

  IF v_session.is_paused OR v_session.status = 'paused' THEN
    RAISE EXCEPTION 'Resume this session before correcting its start time.' USING ERRCODE = '22023';
  END IF;

  IF nullif(p_payload->>'expectedVersion', '') IS NOT NULL THEN
    IF (p_payload->>'expectedVersion') !~ '^[0-9]+$' THEN
      RAISE EXCEPTION 'Invalid expectedVersion.' USING ERRCODE = '22023';
    END IF;
    v_expected_version := (p_payload->>'expectedVersion')::bigint;
    IF v_session.version <> v_expected_version THEN
      RAISE EXCEPTION 'Session was updated by another operation. Refresh and retry.' USING ERRCODE = '40001';
    END IF;
  END IF;

  IF p_payload ? 'overrideConflict' AND jsonb_typeof(p_payload->'overrideConflict') <> 'null' THEN
    IF jsonb_typeof(p_payload->'overrideConflict') = 'boolean' THEN
      v_override_conflict := (p_payload->>'overrideConflict')::boolean;
    ELSIF jsonb_typeof(p_payload->'overrideConflict') = 'string' THEN
      v_override_raw := lower(btrim(p_payload->>'overrideConflict'));
      IF v_override_raw = 'true' THEN
        v_override_conflict := true;
      ELSIF v_override_raw = 'false' THEN
        v_override_conflict := false;
      ELSE
        RAISE EXCEPTION 'Invalid overrideConflict flag.' USING ERRCODE = '22023';
      END IF;
    ELSE
      RAISE EXCEPTION 'Invalid overrideConflict flag.' USING ERRCODE = '22023';
    END IF;
  END IF;

  v_can_override_conflict := (auth.role() = 'service_role')
    OR rd_internal.is_rd_firebase_admin();

  IF v_override_conflict AND NOT v_can_override_conflict THEN
    RAISE EXCEPTION 'Only authorized Owners or Admins can override a reservation conflict when editing start time.'
      USING ERRCODE = '42501';
  END IF;

  v_raw_start := coalesce(
    nullif(btrim(p_payload->>'actualStartTime'), ''),
    nullif(btrim(p_payload->>'newStartTime'), '')
  );
  IF v_raw_start IS NULL THEN
    RAISE EXCEPTION 'actualStartTime or newStartTime is required.' USING ERRCODE = '22023';
  END IF;

  BEGIN
    v_corrected_start := v_raw_start::timestamptz;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'Invalid start time format.' USING ERRCODE = '22023';
  END;

  IF v_corrected_start IS NULL THEN
    RAISE EXCEPTION 'Invalid start time format.' USING ERRCODE = '22023';
  END IF;

  IF v_corrected_start > v_now THEN
    RAISE EXCEPTION 'Start time cannot be set in the future.' USING ERRCODE = '22023';
  END IF;

  v_existing_start := coalesce(v_session.actual_start_time, v_session.start_time);
  v_session_day := (v_existing_start AT TIME ZONE 'Asia/Kolkata')::date;
  v_corrected_day := (v_corrected_start AT TIME ZONE 'Asia/Kolkata')::date;
  IF v_corrected_day <> v_session_day THEN
    RAISE EXCEPTION 'Corrected start time must belong to the same IST operating day (%).', v_session_day USING ERRCODE = '22023';
  END IF;

  v_open := (v_session_day::timestamp + time '10:00') AT TIME ZONE 'Asia/Kolkata';
  v_close := (v_session_day::timestamp + time '23:30') AT TIME ZONE 'Asia/Kolkata';
  IF v_corrected_start < v_open OR v_corrected_start >= v_close THEN
    RAISE EXCEPTION 'Start time must be within operating hours (10:00 AM to 11:30 PM IST).' USING ERRCODE = '22023';
  END IF;

  v_previous_actual_start := v_session.actual_start_time;

  IF v_session.booking_id IS NOT NULL THEN
    PERFORM 1 FROM public.bookings WHERE id = v_session.booking_id FOR UPDATE;

    UPDATE public.sessions
    SET actual_start_time = v_corrected_start,
        version = version + 1,
        updated_at = v_now
    WHERE id = v_session.id;

    UPDATE public.bookings
    SET actual_start_time = v_corrected_start,
        version = version + 1,
        updated_at = v_now
    WHERE id = v_session.booking_id;
  ELSIF v_session.mode = 'FIXED' THEN
    IF v_session.planned_duration_minutes IS NULL OR v_session.planned_duration_minutes <= 0 THEN
      RAISE EXCEPTION 'Fixed session has invalid planned duration.' USING ERRCODE = '22023';
    END IF;

    v_pause_seconds := greatest(0, coalesce(v_session.total_pause_seconds, 0));
    v_corrected_end := v_corrected_start + make_interval(mins => v_session.planned_duration_minutes, secs => v_pause_seconds);
    IF v_corrected_end > v_close THEN
      RAISE EXCEPTION 'Adjusted end time exceeds 11:30 PM closing boundary.' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_other_booking
    FROM public.bookings
    WHERE station_id = v_session.station_id
      AND status IN ('SCHEDULED', 'READY')
      AND id IS DISTINCT FROM v_session.booking_id
      AND scheduled_start_time < v_corrected_end
      AND scheduled_end_time > v_corrected_start
    ORDER BY scheduled_start_time ASC
    LIMIT 1;

    IF FOUND AND NOT v_override_conflict THEN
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
        greatest(0, floor(extract(epoch FROM (v_corrected_end - v_other_booking.scheduled_start_time)) / 60)::integer),
        format(
          'Corrected start time overlaps upcoming reservation at %s.',
          to_char(v_other_booking.scheduled_start_time AT TIME ZONE 'Asia/Kolkata', 'HH12:MI AM')
        )
      ) || jsonb_build_object('allowOverride', v_can_override_conflict);

      v_result := jsonb_build_object(
        'ok', false,
        'conflict', true,
        'message', 'Corrected start time overlaps an upcoming reservation.',
        'conflictData', v_conflict
      );
      PERFORM public.rd_record_mutation_result(
        v_mutation_id, 'SESSION', v_session.id, 'edit_session_start_time',
        p_payload, v_result, v_actor, p_client_timestamp
      );
      RETURN v_result;
    END IF;

    UPDATE public.sessions
    SET actual_start_time = v_corrected_start,
        start_time = v_corrected_start,
        current_end_time = v_corrected_end,
        end_time = v_corrected_end,
        version = version + 1,
        updated_at = v_now
    WHERE id = v_session.id;
  ELSE
    v_corrected_end := NULL;

    UPDATE public.sessions
    SET actual_start_time = v_corrected_start,
        start_time = v_corrected_start,
        current_end_time = NULL,
        end_time = NULL,
        version = version + 1,
        updated_at = v_now
    WHERE id = v_session.id;
  END IF;

  v_result := jsonb_build_object(
    'ok', true,
    'stationId', v_session.station_id,
    'overrideConflict', v_override_conflict,
    'previousActualStartTime', v_previous_actual_start,
    'correctedActualStartTime', v_corrected_start,
    'session', public.rd_session_json(v_session.id)
  );

  IF v_session.booking_id IS NOT NULL THEN
    v_result := v_result || jsonb_build_object('booking', public.rd_booking_json(v_session.booking_id));
  END IF;

  PERFORM public.rd_record_mutation_result(
    v_mutation_id, 'SESSION', v_session.id, 'edit_session_start_time',
    p_payload, v_result, v_actor, p_client_timestamp
  );

  INSERT INTO public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
  VALUES (
    'evt_' || replace(gen_random_uuid()::text, '-', ''),
    v_mutation_id,
    'SESSION',
    v_session.id,
    'SESSION_START_TIME_EDITED',
    v_result,
    v_actor
  );

  RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION public.rd_edit_session_start_time(jsonb, text, timestamp with time zone) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rd_edit_session_start_time(jsonb, text, timestamp with time zone) TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 3. Admin-Only Enforcement on POS Financials & Bill Correction / Deletion
-- ------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rd_pos_correct_bill(
  p_payload jsonb DEFAULT '{}'::jsonb,
  p_mutation_id text DEFAULT NULL::text,
  p_client_timestamp timestamp with time zone DEFAULT NULL::timestamp with time zone
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_actor text := public.rd_pos_require_admin();
  v_mutation_id text := coalesce(
    nullif(trim(p_mutation_id), ''),
    nullif(trim(p_payload->>'mutationId'), ''),
    'poscorr_' || replace(gen_random_uuid()::text, '-', '')
  );
  v_payload_hash text;
  v_existing jsonb;
  v_existing_actor text;
  v_existing_hash text;
  v_now timestamptz := now();
  v_bill_id_raw text;
  v_bill_uuid uuid;
  v_expected_version bigint;
  v_reason text;
  v_bill public.pos_bills%rowtype;
  v_before_snapshot jsonb;
  v_after_snapshot jsonb;
  v_lines_raw jsonb;
  v_food_lines_raw jsonb;
  v_has_setup_lines boolean := false;
  v_has_food_lines boolean := false;
  v_pricing jsonb;
  v_food_pricing jsonb;
  v_new_init integer := 0;
  v_new_ext integer := 0;
  v_new_food integer := 0;
  v_new_total integer := 0;
  v_new_cash integer;
  v_new_upi integer;
  v_new_mode text;
  v_delta_cash integer;
  v_delta_upi integer;
  v_customer_name text;
  v_customer_phone text;
  v_ref_note text;
  v_corr_id uuid := gen_random_uuid();
  v_pay_group_id uuid := gen_random_uuid();
  v_line jsonb;
  v_result jsonb;
BEGIN
  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' THEN
    RAISE EXCEPTION 'Correction payload must be a JSON object.';
  END IF;

  v_payload_hash := public.rd_pos_payload_hash(p_payload);
  PERFORM pg_advisory_xact_lock(hashtext('pos_mut:' || v_mutation_id));

  SELECT r.result, r.actor_uid, r.payload_hash
  INTO v_existing, v_existing_actor, v_existing_hash
  FROM public.pos_mutation_receipts r
  WHERE r.mutation_id = v_mutation_id;

  IF FOUND THEN
    IF v_existing_actor <> v_actor THEN
      RAISE EXCEPTION 'Mutation ID belongs to another user.' USING ERRCODE = '42501';
    END IF;
    IF v_existing_hash <> v_payload_hash THEN
      RAISE EXCEPTION 'Duplicate mutation ID (%) cannot be reused with a different correction payload.',
        v_mutation_id USING ERRCODE = '23505';
    END IF;
    RETURN v_existing;
  END IF;

  v_bill_id_raw := nullif(trim(p_payload->>'billId'), '');
  IF v_bill_id_raw IS NULL THEN
    RAISE EXCEPTION 'billId is required to correct a POS bill.';
  END IF;

  BEGIN
    v_bill_uuid := v_bill_id_raw::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION 'Invalid billId UUID format: %', v_bill_id_raw;
  END;

  v_reason := trim(coalesce(p_payload->>'correctionReason', ''));
  IF length(v_reason) < 2 THEN
    RAISE EXCEPTION 'A correction reason (at least 2 characters) is required.';
  END IF;

  SELECT * INTO v_bill
  FROM public.pos_bills
  WHERE id = v_bill_uuid
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'POS bill % not found (it may have been permanently deleted).', v_bill_id_raw;
  END IF;

  IF p_payload ? 'expectedVersion' AND jsonb_typeof(p_payload->'expectedVersion') <> 'null' THEN
    v_expected_version := public.rd_pos_parse_json_int(p_payload->'expectedVersion', 'expectedVersion')::bigint;
    IF v_bill.version <> v_expected_version THEN
      RAISE EXCEPTION 'Concurrency conflict: bill % was updated by another staff member (expected v%, actual v%). Refresh and try again.',
        v_bill.bill_number, v_expected_version, v_bill.version
        USING ERRCODE = '40001';
    END IF;
  END IF;

  v_before_snapshot := public.rd_pos_bill_json(v_bill.id) - 'corrections';

  v_lines_raw := p_payload->'lines';
  v_food_lines_raw := p_payload->'foodLines';

  IF v_lines_raw IS NOT NULL AND jsonb_typeof(v_lines_raw) <> 'null' THEN
    IF jsonb_typeof(v_lines_raw) <> 'array' THEN
      RAISE EXCEPTION 'lines must be a JSON array.';
    END IF;
    v_has_setup_lines := jsonb_array_length(v_lines_raw) > 0;
  END IF;

  IF v_food_lines_raw IS NOT NULL AND jsonb_typeof(v_food_lines_raw) <> 'null' THEN
    IF jsonb_typeof(v_food_lines_raw) <> 'array' THEN
      RAISE EXCEPTION 'foodLines must be a JSON array.';
    END IF;
    v_has_food_lines := jsonb_array_length(v_food_lines_raw) > 0;
  END IF;

  IF NOT v_has_setup_lines AND NOT v_has_food_lines THEN
    RAISE EXCEPTION 'At least one POS setup or food item must remain on the bill.';
  END IF;

  IF v_has_setup_lines THEN
    v_pricing := public.rd_pos_calculate_validated_lines(v_lines_raw);
    v_new_init := (v_pricing->>'initialSubtotalInr')::integer;
    v_new_ext := (v_pricing->>'extensionSubtotalInr')::integer;
  ELSE
    v_pricing := jsonb_build_object('initialSubtotalInr', 0, 'extensionSubtotalInr', 0, 'totalAmountInr', 0, 'lines', '[]'::jsonb);
  END IF;

  v_food_pricing := public.rd_pos_calculate_validated_food_lines(v_food_lines_raw);
  v_new_food := (v_food_pricing->>'foodSubtotalInr')::integer;
  v_new_total := v_new_init + v_new_ext + v_new_food;

  v_new_cash := public.rd_pos_parse_json_int(p_payload->'cashAmountInr', 'cashAmountInr');
  v_new_upi := public.rd_pos_parse_json_int(p_payload->'upiAmountInr', 'upiAmountInr');
  v_new_mode := public.rd_pos_compute_payment_mode(v_new_cash, v_new_upi, v_new_total);

  v_delta_cash := v_new_cash - v_bill.cash_paid_total_inr;
  v_delta_upi := v_new_upi - v_bill.upi_paid_total_inr;

  v_customer_name := CASE
    WHEN p_payload ? 'customerName' THEN coalesce(nullif(trim(p_payload->>'customerName'), ''), 'Walk-in Customer')
    ELSE v_bill.customer_name
  END;
  v_customer_phone := CASE
    WHEN p_payload ? 'customerPhone' THEN nullif(trim(p_payload->>'customerPhone'), '')
    ELSE v_bill.customer_phone
  END;
  v_ref_note := coalesce(nullif(trim(p_payload->>'referenceNote'), ''), 'Correction: ' || v_reason);

  PERFORM set_config('rd_pos.allow_correction_update', 'on', true);

  DELETE FROM public.pos_bill_items WHERE bill_id = v_bill.id;
  DELETE FROM public.pos_bill_food_items WHERE bill_id = v_bill.id;

  FOR v_line IN SELECT value FROM jsonb_array_elements(v_pricing->'lines')
  LOOP
    INSERT INTO public.pos_bill_items (
      bill_id, setup_id, setup_code_snapshot, setup_name_snapshot,
      category_snapshot, category_label_snapshot, platform_snapshot, player_count,
      initial_hours, initial_duration_minutes, extension_count, extended_minutes,
      total_duration_minutes, hourly_rate_snapshot_inr, extension_rate_snapshot_inr,
      base_amount_inr, extension_amount_inr, line_total_inr,
      product_sku, duration_minutes, quantity, unit_price_snapshot_inr,
      sort_order, created_at
    ) VALUES (
      v_bill.id, v_line->>'setupId', v_line->>'setupCodeSnapshot', v_line->>'setupNameSnapshot',
      v_line->>'categorySnapshot', v_line->>'categoryLabelSnapshot', v_line->>'platformSnapshot',
      (v_line->>'playerCount')::smallint, (v_line->>'initialHours')::integer,
      (v_line->>'initialDurationMinutes')::integer, (v_line->>'extensionCount')::integer,
      (v_line->>'extendedMinutes')::integer, (v_line->>'totalDurationMinutes')::integer,
      (v_line->>'hourlyRateSnapshotInr')::integer, (v_line->>'extensionRateSnapshotInr')::integer,
      (v_line->>'baseAmountInr')::integer, (v_line->>'extensionAmountInr')::integer,
      (v_line->>'lineTotalInr')::integer,
      nullif(trim(v_line->>'productSku'), ''),
      nullif(trim(v_line->>'durationMinutes'), '')::integer,
      coalesce(nullif(trim(v_line->>'quantity'), '')::integer, 1),
      nullif(trim(v_line->>'unitPriceSnapshotInr'), '')::integer,
      (v_line->>'sortOrder')::integer, v_now
    );
  END LOOP;

  FOR v_line IN SELECT value FROM jsonb_array_elements(v_food_pricing->'foodLines')
  LOOP
    INSERT INTO public.pos_bill_food_items (
      bill_id, food_item_id, food_name_snapshot,
      category_snapshot, category_label_snapshot, category_id_snapshot, item_type_snapshot,
      unit_price_snapshot_inr, quantity, line_total_inr,
      sort_order, created_at
    ) VALUES (
      v_bill.id,
      v_line->>'foodItemId',
      v_line->>'foodNameSnapshot',
      v_line->>'categorySnapshot',
      v_line->>'categoryLabelSnapshot',
      v_line->>'categoryIdSnapshot',
      coalesce(nullif(v_line->>'itemTypeSnapshot', ''), 'FOOD'),
      (v_line->>'unitPriceSnapshotInr')::integer,
      (v_line->>'quantity')::integer,
      (v_line->>'lineTotalInr')::integer,
      (v_line->>'sortOrder')::integer,
      v_now
    );
  END LOOP;

  UPDATE public.pos_bills
  SET customer_name = v_customer_name,
      customer_phone = v_customer_phone,
      initial_subtotal_inr = v_new_init,
      extension_subtotal_inr = v_new_ext,
      food_subtotal_inr = v_new_food,
      total_amount_inr = v_new_total,
      cash_paid_total_inr = v_new_cash,
      upi_paid_total_inr = v_new_upi,
      total_received_inr = v_new_cash + v_new_upi,
      payment_mode = v_new_mode,
      payment_status = 'PAID',
      correction_count = correction_count + 1,
      version = version + 1,
      updated_by = v_actor,
      updated_at = v_now
  WHERE id = v_bill.id;

  IF v_delta_cash <> 0 THEN
    INSERT INTO public.pos_bill_payments (
      bill_id, payment_group_id, entry_type, method, amount_inr, correction_id,
      reference_note, recorded_at, actor_uid, mutation_id
    ) VALUES (
      v_bill.id, v_pay_group_id, 'CORRECTION_ADJUSTMENT', 'CASH', v_delta_cash, v_corr_id,
      v_ref_note, v_now, v_actor, v_mutation_id
    );
  END IF;

  IF v_delta_upi <> 0 THEN
    INSERT INTO public.pos_bill_payments (
      bill_id, payment_group_id, entry_type, method, amount_inr, correction_id,
      reference_note, recorded_at, actor_uid, mutation_id
    ) VALUES (
      v_bill.id, v_pay_group_id, 'CORRECTION_ADJUSTMENT', 'UPI', v_delta_upi, v_corr_id,
      v_ref_note, v_now, v_actor, v_mutation_id
    );
  END IF;

  PERFORM set_config('rd_pos.allow_correction_update', 'off', true);

  v_after_snapshot := public.rd_pos_bill_json(v_bill.id) - 'corrections';

  INSERT INTO public.pos_bill_correction_audit (
    id, bill_id, bill_number, correction_reason,
    before_snapshot, after_snapshot, corrected_by, corrected_at
  ) VALUES (
    v_corr_id, v_bill.id, v_bill.bill_number, v_reason,
    v_before_snapshot, v_after_snapshot, v_actor, v_now
  );

  v_result := jsonb_build_object(
    'ok', true,
    'correctionId', v_corr_id::text,
    'bill', public.rd_pos_bill_json(v_bill.id)
  );

  PERFORM public.rd_pos_record_mutation_result(
    v_mutation_id, 'pos_correct_bill', v_bill.id, v_payload_hash, v_result, v_actor, p_client_timestamp
  );

  RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION public.rd_pos_correct_bill(jsonb, text, timestamp with time zone) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rd_pos_correct_bill(jsonb, text, timestamp with time zone) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.rd_pos_delete_bill(
  p_payload jsonb DEFAULT '{}'::jsonb,
  p_mutation_id text DEFAULT NULL::text,
  p_client_timestamp timestamp with time zone DEFAULT NULL::timestamp with time zone
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_actor text := public.rd_pos_require_admin();
  v_mutation_id text := coalesce(
    nullif(trim(p_mutation_id), ''),
    nullif(trim(p_payload->>'mutationId'), ''),
    'posdel_' || replace(gen_random_uuid()::text, '-', '')
  );
  v_payload_hash text;
  v_existing jsonb;
  v_existing_actor text;
  v_existing_hash text;
  v_bill_id_raw text;
  v_bill_id uuid;
  v_expected_version bigint;
  v_acknowledged boolean;
  v_raw_reason text;
  v_reason text;
  v_delete_mode text;
  v_bill public.pos_bills%rowtype;
  v_audit_id uuid := gen_random_uuid();
  v_now timestamptz := now();
  v_audit_json jsonb;
  v_response jsonb;
BEGIN
  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' THEN
    RAISE EXCEPTION 'Deletion payload must be a JSON object.' USING ERRCODE = '22023';
  END IF;

  v_payload_hash := public.rd_pos_payload_hash(p_payload);
  PERFORM pg_advisory_xact_lock(hashtext('pos_mut:' || v_mutation_id));

  SELECT r.result, r.actor_uid, r.payload_hash
  INTO v_existing, v_existing_actor, v_existing_hash
  FROM public.pos_mutation_receipts r
  WHERE r.mutation_id = v_mutation_id;

  IF FOUND THEN
    IF v_existing_actor <> v_actor THEN
      RAISE EXCEPTION 'Mutation ID belongs to another user.' USING ERRCODE = '42501';
    END IF;
    IF v_existing_hash <> v_payload_hash THEN
      RAISE EXCEPTION 'Duplicate mutation ID (%) cannot be reused with a different deletion payload.',
        v_mutation_id USING ERRCODE = '23505';
    END IF;
    RETURN v_existing;
  END IF;

  v_bill_id_raw := nullif(trim(p_payload->>'billId'), '');
  IF v_bill_id_raw IS NULL THEN
    RAISE EXCEPTION 'billId is required to permanently delete a POS bill.' USING ERRCODE = '22023';
  END IF;

  BEGIN
    v_bill_id := v_bill_id_raw::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION 'Invalid billId UUID format: %', v_bill_id_raw USING ERRCODE = '22023';
  END;

  v_raw_reason := nullif(trim(coalesce(p_payload->>'deletionReason', '')), '');
  v_acknowledged := CASE
    WHEN p_payload ? 'acknowledged' THEN coalesce((p_payload->>'acknowledged')::boolean, false)
    WHEN v_raw_reason IS NOT NULL AND length(v_raw_reason) >= 2 THEN true
    ELSE false
  END;

  IF NOT v_acknowledged THEN
    RAISE EXCEPTION 'Explicit confirmation acknowledgement is required to delete a POS bill.'
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_bill
  FROM public.pos_bills
  WHERE id = v_bill_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'POS bill % not found or already permanently deleted.', v_bill_id_raw
      USING ERRCODE = 'P0002';
  END IF;

  IF p_payload ? 'expectedVersion' AND jsonb_typeof(p_payload->'expectedVersion') <> 'null'
     AND nullif(trim(p_payload->>'expectedVersion'), '') IS NOT NULL THEN
    v_expected_version := public.rd_pos_parse_json_int(p_payload->'expectedVersion', 'expectedVersion')::bigint;
    IF v_bill.version <> v_expected_version THEN
      RAISE EXCEPTION 'POS bill % was modified by another session (expected v%, current v%). Refresh before deleting.',
        v_bill.bill_number, v_expected_version, v_bill.version
        USING ERRCODE = '40001';
    END IF;
  END IF;

  IF coalesce(v_bill.payment_status, 'PAID') = 'PAID' THEN
    v_delete_mode := 'VOID_REVERSAL';
    v_reason := coalesce(
      v_raw_reason,
      'Owner/Admin confirmed permanent deletion and void reversal of settled POS bill'
    );
  ELSE
    v_delete_mode := 'HARD_DELETE';
    v_reason := coalesce(
      v_raw_reason,
      'Owner/Admin confirmed permanent deletion of unpaid POS bill'
    );
  END IF;

  IF length(v_reason) < 2 THEN
    v_reason := 'Owner/Admin confirmed permanent deletion';
  END IF;

  INSERT INTO public.pos_bill_deletion_audit (
    id, bill_number, business_date, deleted_total_inr, cash_amount_inr, upi_amount_inr,
    deletion_reason, delete_mode, payment_status, payment_mode, customer_name,
    acknowledged, deleted_by, deleted_at
  ) VALUES (
    v_audit_id, v_bill.bill_number, v_bill.business_date, v_bill.total_amount_inr,
    v_bill.cash_paid_total_inr, v_bill.upi_paid_total_inr, v_reason, v_delete_mode,
    coalesce(v_bill.payment_status, 'PAID'), v_bill.payment_mode, v_bill.customer_name,
    true, v_actor, v_now
  );

  PERFORM set_config('rd_pos.allow_permanent_delete', 'on', true);

  DELETE FROM public.pos_bill_payments WHERE bill_id = v_bill.id;
  DELETE FROM public.pos_bill_correction_audit WHERE bill_id = v_bill.id;
  DELETE FROM public.pos_bill_items WHERE bill_id = v_bill.id;
  DELETE FROM public.pos_bill_food_items WHERE bill_id = v_bill.id;
  DELETE FROM public.pos_bills WHERE id = v_bill.id;
  DELETE FROM public.pos_mutation_receipts WHERE entity_id = v_bill.id;

  PERFORM set_config('rd_pos.allow_permanent_delete', 'off', true);

  v_audit_json := jsonb_build_object(
    'id', v_audit_id::text,
    'billNumber', v_bill.bill_number,
    'businessDate', to_char(v_bill.business_date, 'YYYY-MM-DD'),
    'deletedTotalInr', v_bill.total_amount_inr,
    'cashAmountInr', v_bill.cash_paid_total_inr,
    'upiAmountInr', v_bill.upi_paid_total_inr,
    'deletionReason', v_reason,
    'deleteMode', v_delete_mode,
    'deletedBy', v_actor,
    'deletedAtIso', v_now
  );

  v_response := jsonb_build_object(
    'ok', true,
    'deletedBillId', v_bill.id::text,
    'billNumber', v_bill.bill_number,
    'deleteMode', v_delete_mode,
    'deletionAudit', v_audit_json
  );

  PERFORM public.rd_pos_record_mutation_result(
    v_mutation_id, 'pos_delete_bill', null, v_payload_hash, v_response, v_actor, p_client_timestamp
  );

  RETURN v_response;
END;
$function$;

REVOKE ALL ON FUNCTION public.rd_pos_delete_bill(jsonb, text, timestamp with time zone) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rd_pos_delete_bill(jsonb, text, timestamp with time zone) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.rd_pos_get_financials(p_filter jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_today date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
  v_date_range text := lower(coalesce(nullif(trim(p_filter->>'dateRange'), ''), 'today'));
  v_explicit_biz_date text := nullif(trim(p_filter->>'businessDate'), '');
  v_start_date date;
  v_end_date date;
  v_totals jsonb;
  v_payment_breakdown jsonb;
  v_setup_revenue jsonb;
  v_food_revenue jsonb;
  v_category_revenue jsonb;
  v_daily_breakdown jsonb;
BEGIN
  PERFORM public.rd_pos_require_admin();

  IF v_explicit_biz_date IS NOT NULL THEN
    v_start_date := v_explicit_biz_date::date;
    v_end_date := v_start_date;
  ELSIF v_date_range = 'today' THEN
    v_start_date := v_today;
    v_end_date := v_today;
  ELSIF v_date_range = 'yesterday' THEN
    v_start_date := v_today - 1;
    v_end_date := v_today - 1;
  ELSIF v_date_range = 'last7days' THEN
    v_start_date := v_today - 6;
    v_end_date := v_today;
  ELSIF v_date_range = 'thismonth' THEN
    v_start_date := date_trunc('month', v_today)::date;
    v_end_date := v_today;
  ELSIF v_date_range = 'thisyear' THEN
    v_start_date := date_trunc('year', v_today)::date;
    v_end_date := v_today;
  ELSIF v_date_range = 'custom' THEN
    v_start_date := nullif(trim(p_filter->>'startDate'), '')::date;
    v_end_date := nullif(trim(p_filter->>'endDate'), '')::date;
    IF v_start_date IS NOT NULL AND v_end_date IS NOT NULL AND v_start_date > v_end_date THEN
      RAISE EXCEPTION 'Custom startDate (%) cannot be after endDate (%).', v_start_date, v_end_date;
    END IF;
  ELSIF v_date_range = 'all' THEN
    v_start_date := NULL;
    v_end_date := NULL;
  ELSE
    v_start_date := v_today;
    v_end_date := v_today;
  END IF;

  WITH matched_bills AS (
    SELECT b.*
    FROM public.pos_bills b
    WHERE (v_start_date IS NULL OR b.business_date >= v_start_date)
      AND (v_end_date IS NULL OR b.business_date <= v_end_date)
  ),
  ledger_totals AS (
    SELECT
      coalesce(sum(p.amount_inr) FILTER (WHERE p.method = 'CASH'), 0)::integer AS ledger_cash_inr,
      coalesce(sum(p.amount_inr) FILTER (WHERE p.method = 'UPI'), 0)::integer AS ledger_upi_inr
    FROM public.pos_bill_payments p
    JOIN matched_bills b ON b.id = p.bill_id
  )
  SELECT
    jsonb_build_object(
      'billCount', count(*)::integer,
      'totalBilledSalesInr', coalesce(sum(b.total_amount_inr), 0)::integer,
      'totalSetupSalesInr', coalesce(sum(b.initial_subtotal_inr + b.extension_subtotal_inr), 0)::integer,
      'totalFoodSalesInr', coalesce(sum(b.food_subtotal_inr), 0)::integer,
      'totalCashInr', coalesce(sum(b.cash_paid_total_inr), 0)::integer,
      'totalUpiInr', coalesce(sum(b.upi_paid_total_inr), 0)::integer,
      'totalReceivedInr', coalesce(sum(b.total_received_inr), 0)::integer
    ),
    jsonb_build_object(
      'fullCashCount', count(*) FILTER (WHERE b.payment_mode = 'FULL_CASH')::integer,
      'fullCashTotalInr', coalesce(sum(b.total_amount_inr) FILTER (WHERE b.payment_mode = 'FULL_CASH'), 0)::integer,
      'fullUpiCount', count(*) FILTER (WHERE b.payment_mode = 'FULL_UPI')::integer,
      'fullUpiTotalInr', coalesce(sum(b.total_amount_inr) FILTER (WHERE b.payment_mode = 'FULL_UPI'), 0)::integer,
      'partialSplitCount', count(*) FILTER (WHERE b.payment_mode = 'PARTIAL_CASH_UPI')::integer,
      'partialCashInr', coalesce(sum(b.cash_paid_total_inr) FILTER (WHERE b.payment_mode = 'PARTIAL_CASH_UPI'), 0)::integer,
      'partialUpiInr', coalesce(sum(b.upi_paid_total_inr) FILTER (WHERE b.payment_mode = 'PARTIAL_CASH_UPI'), 0)::integer,
      'partialTotalInr', coalesce(sum(b.total_amount_inr) FILTER (WHERE b.payment_mode = 'PARTIAL_CASH_UPI'), 0)::integer,
      'ledgerCashInr', coalesce((SELECT ledger_cash_inr FROM ledger_totals), 0),
      'ledgerUpiInr', coalesce((SELECT ledger_upi_inr FROM ledger_totals), 0)
    )
  INTO v_totals, v_payment_breakdown
  FROM matched_bills b;

  SELECT coalesce(jsonb_agg(
    jsonb_build_object(
      'setupId', s.id,
      'setupCode', s.setup_code,
      'setupName', s.display_name,
      'category', s.category,
      'categoryLabel', s.category_label,
      'billCount', coalesce(agg.bill_count, 0),
      'totalPlayers', coalesce(agg.total_players, 0),
      'totalHours', coalesce(agg.total_hours, 0),
      'totalExtensions', coalesce(agg.total_extensions, 0),
      'initialRevenueInr', coalesce(agg.initial_revenue_inr, 0),
      'extensionRevenueInr', coalesce(agg.extension_revenue_inr, 0),
      'totalRevenueInr', coalesce(agg.total_revenue_inr, 0)
    )
    ORDER BY s.sort_order ASC
  ), '[]'::jsonb)
  INTO v_setup_revenue
  FROM public.pos_setups s
  LEFT JOIN (
    SELECT
      i.setup_id,
      count(DISTINCT i.bill_id)::integer AS bill_count,
      coalesce(sum(i.player_count * coalesce(i.quantity, 1)), 0)::integer AS total_players,
      coalesce(sum(i.initial_hours * coalesce(i.quantity, 1)), 0)::integer AS total_hours,
      coalesce(sum(i.extension_count), 0)::integer AS total_extensions,
      coalesce(sum(i.base_amount_inr), 0)::integer AS initial_revenue_inr,
      coalesce(sum(i.extension_amount_inr), 0)::integer AS extension_revenue_inr,
      coalesce(sum(i.line_total_inr), 0)::integer AS total_revenue_inr
    FROM public.pos_bill_items i
    JOIN public.pos_bills b ON b.id = i.bill_id
    WHERE (v_start_date IS NULL OR b.business_date >= v_start_date)
      AND (v_end_date IS NULL OR b.business_date <= v_end_date)
    GROUP BY i.setup_id
  ) agg ON agg.setup_id = s.id
  WHERE s.is_active = true;

  SELECT coalesce(jsonb_agg(
    jsonb_build_object(
      'foodItemId', f.id,
      'foodName', f.display_name,
      'category', c.id,
      'categoryLabel', c.name,
      'categoryId', c.id,
      'categoryName', c.name,
      'itemType', f.item_type,
      'billCount', coalesce(agg.bill_count, 0),
      'totalQuantity', coalesce(agg.total_quantity, 0),
      'totalRevenueInr', coalesce(agg.total_revenue_inr, 0)
    )
    ORDER BY c.sort_order ASC, f.sort_order ASC, f.display_name ASC
  ), '[]'::jsonb)
  INTO v_food_revenue
  FROM public.pos_food_items f
  JOIN public.pos_food_categories c ON c.id = f.category_id
  LEFT JOIN (
    SELECT
      fi.food_item_id,
      count(DISTINCT fi.bill_id)::integer AS bill_count,
      coalesce(sum(fi.quantity), 0)::integer AS total_quantity,
      coalesce(sum(fi.line_total_inr), 0)::integer AS total_revenue_inr
    FROM public.pos_bill_food_items fi
    JOIN public.pos_bills b ON b.id = fi.bill_id
    WHERE (v_start_date IS NULL OR b.business_date >= v_start_date)
      AND (v_end_date IS NULL OR b.business_date <= v_end_date)
    GROUP BY fi.food_item_id
  ) agg ON agg.food_item_id = f.id
  WHERE (f.is_active = true AND c.is_active = true)
     OR coalesce(agg.total_quantity, 0) > 0;

  SELECT coalesce(jsonb_agg(
    jsonb_build_object(
      'category', grp.category,
      'categoryLabel', grp.category_label,
      'categorySortOrder', grp.cat_rank,
      'billCount', grp.bill_count,
      'totalRevenueInr', grp.total_revenue_inr
    )
    ORDER BY grp.cat_rank ASC, grp.category_label ASC
  ), '[]'::jsonb)
  INTO v_category_revenue
  FROM (
    SELECT
      s.category,
      min(s.category_label) AS category_label,
      count(DISTINCT agg.bill_id)::integer AS bill_count,
      coalesce(sum(agg.line_total_inr), 0)::integer AS total_revenue_inr,
      min(s.sort_order) AS cat_rank
    FROM public.pos_setups s
    LEFT JOIN (
      SELECT i.setup_id, i.bill_id, i.line_total_inr
      FROM public.pos_bill_items i
      JOIN public.pos_bills b ON b.id = i.bill_id
      WHERE (v_start_date IS NULL OR b.business_date >= v_start_date)
        AND (v_end_date IS NULL OR b.business_date <= v_end_date)
    ) agg ON agg.setup_id = s.id
    WHERE s.is_active = true
    GROUP BY s.category

    UNION ALL

    SELECT
      c.id AS category,
      c.name AS category_label,
      count(DISTINCT agg.bill_id)::integer AS bill_count,
      coalesce(sum(agg.line_total_inr), 0)::integer AS total_revenue_inr,
      100 + c.sort_order AS cat_rank
    FROM public.pos_food_categories c
    LEFT JOIN (
      SELECT
        coalesce(nullif(fi.category_id_snapshot, ''), f_ref.category_id, fi.category_snapshot) AS resolved_cat_id,
        fi.bill_id,
        fi.line_total_inr
      FROM public.pos_bill_food_items fi
      JOIN public.pos_bills b ON b.id = fi.bill_id
      LEFT JOIN public.pos_food_items f_ref ON f_ref.id = fi.food_item_id
      WHERE (v_start_date IS NULL OR b.business_date >= v_start_date)
        AND (v_end_date IS NULL OR b.business_date <= v_end_date)
    ) agg ON agg.resolved_cat_id = c.id
    WHERE c.is_active = true OR agg.resolved_cat_id IS NOT NULL
    GROUP BY c.id, c.name, c.sort_order
  ) grp;

  SELECT coalesce(jsonb_agg(
    jsonb_build_object(
      'businessDate', d.business_date::text,
      'billCount', d.bill_count,
      'totalBilledSalesInr', d.total_billed_sales_inr,
      'totalSetupSalesInr', d.total_setup_sales_inr,
      'totalFoodSalesInr', d.total_food_sales_inr,
      'totalCashInr', d.total_cash_inr,
      'totalUpiInr', d.total_upi_inr,
      'totalReceivedInr', d.total_received_inr
    )
    ORDER BY d.business_date DESC
  ), '[]'::jsonb)
  INTO v_daily_breakdown
  FROM (
    SELECT
      b.business_date,
      count(*)::integer AS bill_count,
      coalesce(sum(b.total_amount_inr), 0)::integer AS total_billed_sales_inr,
      coalesce(sum(b.initial_subtotal_inr + b.extension_subtotal_inr), 0)::integer AS total_setup_sales_inr,
      coalesce(sum(b.food_subtotal_inr), 0)::integer AS total_food_sales_inr,
      coalesce(sum(b.cash_paid_total_inr), 0)::integer AS total_cash_inr,
      coalesce(sum(b.upi_paid_total_inr), 0)::integer AS total_upi_inr,
      coalesce(sum(b.total_received_inr), 0)::integer AS total_received_inr
    FROM public.pos_bills b
    WHERE (v_start_date IS NULL OR b.business_date >= v_start_date)
      AND (v_end_date IS NULL OR b.business_date <= v_end_date)
    GROUP BY b.business_date
  ) d;

  RETURN jsonb_build_object(
    'timeZone', 'Asia/Kolkata',
    'dateRange', CASE WHEN v_explicit_biz_date IS NOT NULL THEN 'custom' ELSE v_date_range END,
    'startDate', CASE WHEN v_start_date IS NOT NULL THEN v_start_date::text ELSE NULL END,
    'endDate', CASE WHEN v_end_date IS NOT NULL THEN v_end_date::text ELSE NULL END,
    'billCount', (v_totals->>'billCount')::integer,
    'totalBilledSalesInr', (v_totals->>'totalBilledSalesInr')::integer,
    'totalSetupSalesInr', (v_totals->>'totalSetupSalesInr')::integer,
    'totalFoodSalesInr', (v_totals->>'totalFoodSalesInr')::integer,
    'totalCashInr', (v_totals->>'totalCashInr')::integer,
    'totalUpiInr', (v_totals->>'totalUpiInr')::integer,
    'totalReceivedInr', (v_totals->>'totalReceivedInr')::integer,
    'paymentBreakdown', v_payment_breakdown,
    'setupRevenue', v_setup_revenue,
    'foodRevenue', v_food_revenue,
    'categoryRevenue', v_category_revenue,
    'dailyBreakdown', v_daily_breakdown
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.rd_pos_get_financials(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rd_pos_get_financials(jsonb) TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 4. Gaming Rate Management Audit Table & Repaired Admin-Only RPCs
-- ------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.pos_pricing_rule_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  action text NOT NULL CHECK (action IN ('UPDATE_RULE', 'UPSERT_TIER', 'DELETE_TIER')),
  category text NOT NULL,
  setup_id text,
  player_count integer NOT NULL,
  before_state jsonb,
  after_state jsonb,
  actor_uid text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS pos_pricing_rule_audit_created_idx
  ON public.pos_pricing_rule_audit (created_at DESC);

ALTER TABLE public.pos_pricing_rule_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_pricing_rule_audit FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.pos_pricing_rule_audit FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.pos_pricing_rule_audit TO service_role;

CREATE OR REPLACE FUNCTION public.rd_pos_guard_pricing_audit_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
BEGIN
  RAISE EXCEPTION 'pos_pricing_rule_audit records are append-only and cannot be %.', lower(tg_op)
    USING ERRCODE = '42501';
END;
$function$;

REVOKE ALL ON FUNCTION public.rd_pos_guard_pricing_audit_mutation() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS pos_pricing_rule_audit_immutable ON public.pos_pricing_rule_audit;
CREATE TRIGGER pos_pricing_rule_audit_immutable
  BEFORE UPDATE OR DELETE ON public.pos_pricing_rule_audit
  FOR EACH ROW EXECUTE FUNCTION public.rd_pos_guard_pricing_audit_mutation();

CREATE OR REPLACE FUNCTION public.rd_pos_update_pricing_rule(
  p_category text,
  p_player_count integer,
  p_hourly_rate_inr integer,
  p_extension_rate_inr integer,
  p_two_hour_rate_inr integer DEFAULT NULL::integer,
  p_setup_id text DEFAULT NULL::text,
  p_is_active boolean DEFAULT NULL::boolean,
  p_duration_options jsonb DEFAULT NULL::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_actor text;
  v_category text;
  v_setup_id text;
  v_allow_2h boolean;
  v_two_hour integer;
  v_duration_options jsonb;
  v_opt jsonb;
  v_eff_hourly integer;
  v_eff_ext integer;
  v_eff_2h integer;
  v_before jsonb;
  v_after jsonb;
  v_updated_count integer := 0;
BEGIN
  v_actor := public.rd_pos_require_admin();
  v_category := lower(trim(coalesce(p_category, '')));
  v_setup_id := nullif(trim(coalesce(p_setup_id, '')), '');

  IF v_category NOT IN ('32_ps4', '50_ps4', '50_ps5', '65_ps5', 'pro_pc', 'regular_pc') THEN
    RAISE EXCEPTION 'Invalid gaming setup category: %', p_category
      USING ERRCODE = '22023';
  END IF;

  IF p_player_count IS NULL OR p_player_count < 1 OR p_player_count > 4 THEN
    RAISE EXCEPTION 'Player count must be between 1 and 4.'
      USING ERRCODE = '22023';
  END IF;

  IF p_hourly_rate_inr IS NULL OR p_hourly_rate_inr < 0 OR p_hourly_rate_inr > 50000 THEN
    RAISE EXCEPTION 'Hourly rate must be a whole INR amount between 0 and 50000.'
      USING ERRCODE = '22023';
  END IF;

  IF p_extension_rate_inr IS NULL OR p_extension_rate_inr < 0 OR p_extension_rate_inr > 50000 THEN
    RAISE EXCEPTION '30-minute rate must be a whole INR amount between 0 and 50000.'
      USING ERRCODE = '22023';
  END IF;

  v_allow_2h := v_category IN ('regular_pc', 'pro_pc');
  IF NOT v_allow_2h AND p_two_hour_rate_inr IS NOT NULL THEN
    RAISE EXCEPTION '2-hour (120-minute) pricing is permitted only for Regular PC and Pro PC setups.'
      USING ERRCODE = '22023';
  END IF;

  v_two_hour := CASE
    WHEN v_allow_2h THEN coalesce(p_two_hour_rate_inr, p_hourly_rate_inr * 2)
    ELSE NULL
  END;

  IF v_two_hour IS NOT NULL AND (v_two_hour < 0 OR v_two_hour > 50000) THEN
    RAISE EXCEPTION '2-hour rate must be between 0 and 50000.'
      USING ERRCODE = '22023';
  END IF;

  IF v_setup_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1
      FROM public.pos_setups s
      WHERE s.id = v_setup_id
        AND s.category = v_category
        AND s.is_active = true
    ) THEN
      RAISE EXCEPTION 'Setup % does not belong to active category %.', v_setup_id, v_category
        USING ERRCODE = '22023';
    END IF;
  END IF;

  SELECT coalesce(jsonb_agg(row_to_json(r) ORDER BY r.setup_id), '[]'::jsonb)
  INTO v_before
  FROM public.pos_pricing_rules r
  JOIN public.pos_setups s ON s.id = r.setup_id
  WHERE s.category = v_category
    AND r.player_count = p_player_count
    AND s.is_active = true
    AND (v_setup_id IS NULL OR r.setup_id = v_setup_id);

  IF p_duration_options IS NOT NULL THEN
    v_duration_options := public.rd_pos_normalize_duration_options(v_category, p_duration_options);
    v_eff_hourly := p_hourly_rate_inr;
    v_eff_ext := p_extension_rate_inr;
    v_eff_2h := v_two_hour;

    FOR v_opt IN SELECT value FROM jsonb_array_elements(v_duration_options)
    LOOP
      IF (v_opt->>'durationMinutes')::integer = 30 THEN
        v_eff_ext := (v_opt->>'priceInr')::integer;
      ELSIF (v_opt->>'durationMinutes')::integer = 60 THEN
        v_eff_hourly := (v_opt->>'priceInr')::integer;
      ELSIF v_allow_2h AND (v_opt->>'durationMinutes')::integer = 120 THEN
        v_eff_2h := (v_opt->>'priceInr')::integer;
      END IF;
    END LOOP;

    UPDATE public.pos_pricing_rules r
    SET
      hourly_rate_inr = v_eff_hourly,
      extension_rate_inr = v_eff_ext,
      two_hour_rate_inr = v_eff_2h,
      duration_options = v_duration_options,
      is_active = coalesce(p_is_active, r.is_active),
      updated_at = now()
    FROM public.pos_setups s
    WHERE r.setup_id = s.id
      AND s.category = v_category
      AND r.player_count = p_player_count
      AND s.is_active = true
      AND (v_setup_id IS NULL OR r.setup_id = v_setup_id);
  ELSE
    UPDATE public.pos_pricing_rules r
    SET
      hourly_rate_inr = p_hourly_rate_inr,
      extension_rate_inr = p_extension_rate_inr,
      two_hour_rate_inr = v_two_hour,
      duration_options = CASE
        WHEN v_allow_2h THEN
          jsonb_build_array(
            jsonb_build_object('id', 'dur-30m', 'durationMinutes', 30, 'label', '30 Minutes', 'priceInr', p_extension_rate_inr, 'isActive', true, 'sortOrder', 1),
            jsonb_build_object('id', 'dur-60m', 'durationMinutes', 60, 'label', '1 Hour', 'priceInr', p_hourly_rate_inr, 'isActive', true, 'sortOrder', 2),
            jsonb_build_object('id', 'dur-120m', 'durationMinutes', 120, 'label', '2 Hours', 'priceInr', v_two_hour, 'isActive', true, 'sortOrder', 3)
          )
        ELSE
          jsonb_build_array(
            jsonb_build_object('id', 'dur-30m', 'durationMinutes', 30, 'label', '30 Minutes', 'priceInr', p_extension_rate_inr, 'isActive', true, 'sortOrder', 1),
            jsonb_build_object('id', 'dur-60m', 'durationMinutes', 60, 'label', '1 Hour', 'priceInr', p_hourly_rate_inr, 'isActive', true, 'sortOrder', 2)
          )
      END,
      is_active = coalesce(p_is_active, r.is_active),
      updated_at = now()
    FROM public.pos_setups s
    WHERE r.setup_id = s.id
      AND s.category = v_category
      AND r.player_count = p_player_count
      AND s.is_active = true
      AND (v_setup_id IS NULL OR r.setup_id = v_setup_id);
  END IF;

  GET DIAGNOSTICS v_updated_count = ROW_COUNT;

  IF v_updated_count = 0 THEN
    RAISE EXCEPTION 'No pricing rules found for % (% players).',
      coalesce(v_setup_id, v_category), p_player_count
      USING ERRCODE = 'P0002';
  END IF;

  SELECT coalesce(jsonb_agg(row_to_json(r) ORDER BY r.setup_id), '[]'::jsonb)
  INTO v_after
  FROM public.pos_pricing_rules r
  JOIN public.pos_setups s ON s.id = r.setup_id
  WHERE s.category = v_category
    AND r.player_count = p_player_count
    AND s.is_active = true
    AND (v_setup_id IS NULL OR r.setup_id = v_setup_id);

  INSERT INTO public.pos_pricing_rule_audit (
    action, category, setup_id, player_count, before_state, after_state, actor_uid
  ) VALUES (
    'UPDATE_RULE', v_category, v_setup_id, p_player_count, v_before, v_after, v_actor
  );

  RETURN public.rd_pos_get_pricing_rules();
END;
$function$;

REVOKE ALL ON FUNCTION public.rd_pos_update_pricing_rule(text, integer, integer, integer, integer, text, boolean, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rd_pos_update_pricing_rule(text, integer, integer, integer, integer, text, boolean, jsonb) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.rd_pos_upsert_pricing_tier(
  p_category text,
  p_setup_id text DEFAULT NULL::text,
  p_previous_player_count integer DEFAULT NULL::integer,
  p_player_count integer DEFAULT 1,
  p_duration_options jsonb DEFAULT '[]'::jsonb,
  p_is_active boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_actor text;
  v_category text := lower(trim(coalesce(p_category, '')));
  v_setup_id text := nullif(trim(coalesce(p_setup_id, '')), '');
  v_allow_2h boolean := v_category IN ('regular_pc', 'pro_pc');
  v_durations jsonb;
  v_opt jsonb;
  v_hourly integer := 0;
  v_ext integer := 0;
  v_2h integer := NULL;
  v_setup public.pos_setups%rowtype;
  v_rule_id text;
  v_matched integer := 0;
  v_before jsonb;
  v_after jsonb;
BEGIN
  v_actor := public.rd_pos_require_admin();

  IF v_category NOT IN ('32_ps4', '50_ps4', '50_ps5', '65_ps5', 'pro_pc', 'regular_pc') THEN
    RAISE EXCEPTION 'Invalid gaming setup category: %', p_category USING ERRCODE = '22023';
  END IF;

  IF p_player_count IS NULL OR p_player_count < 1 OR p_player_count > 4 THEN
    RAISE EXCEPTION 'Player count must be between 1 and 4.' USING ERRCODE = '22023';
  END IF;

  IF v_setup_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1
      FROM public.pos_setups s
      WHERE s.id = v_setup_id
        AND s.category = v_category
        AND s.is_active = true
    ) THEN
      RAISE EXCEPTION 'Setup % does not belong to active category %.', v_setup_id, v_category
        USING ERRCODE = '22023';
    END IF;
  END IF;

  v_durations := public.rd_pos_normalize_duration_options(v_category, coalesce(p_duration_options, '[]'::jsonb));

  FOR v_opt IN SELECT value FROM jsonb_array_elements(v_durations)
  LOOP
    IF (v_opt->>'durationMinutes')::integer = 30 THEN
      v_ext := (v_opt->>'priceInr')::integer;
    ELSIF (v_opt->>'durationMinutes')::integer = 60 THEN
      v_hourly := (v_opt->>'priceInr')::integer;
    ELSIF v_allow_2h AND (v_opt->>'durationMinutes')::integer = 120 THEN
      v_2h := (v_opt->>'priceInr')::integer;
    END IF;
  END LOOP;

  SELECT coalesce(jsonb_agg(row_to_json(r) ORDER BY r.setup_id), '[]'::jsonb)
  INTO v_before
  FROM public.pos_pricing_rules r
  JOIN public.pos_setups s ON s.id = r.setup_id
  WHERE s.category = v_category
    AND r.player_count IN (p_player_count, coalesce(p_previous_player_count, p_player_count))
    AND s.is_active = true
    AND (v_setup_id IS NULL OR r.setup_id = v_setup_id);

  FOR v_setup IN
    SELECT *
    FROM public.pos_setups s
    WHERE s.category = v_category
      AND s.is_active = true
      AND (v_setup_id IS NULL OR s.id = v_setup_id)
  LOOP
    v_matched := v_matched + 1;
    IF p_player_count < 1 OR p_player_count > v_setup.max_players THEN
      RAISE EXCEPTION 'Player count % exceeds max capacity (%) for %.',
        p_player_count, v_setup.max_players, v_setup.display_name
        USING ERRCODE = '22023';
    END IF;

    IF p_previous_player_count IS NOT NULL AND p_previous_player_count <> p_player_count THEN
      DELETE FROM public.pos_pricing_rules r
      WHERE r.setup_id = v_setup.id
        AND r.player_count = p_previous_player_count;
    END IF;

    v_rule_id := 'pos-rule-' || v_setup.id || '-' || p_player_count::text || 'p';

    INSERT INTO public.pos_pricing_rules (
      id, setup_id, player_count, hourly_rate_inr, extension_rate_inr,
      two_hour_rate_inr, duration_options, is_active, updated_at
    ) VALUES (
      v_rule_id, v_setup.id, p_player_count, v_hourly, v_ext,
      CASE WHEN v_allow_2h THEN v_2h ELSE NULL END,
      v_durations, coalesce(p_is_active, true), now()
    )
    ON CONFLICT (setup_id, player_count) DO UPDATE SET
      hourly_rate_inr = excluded.hourly_rate_inr,
      extension_rate_inr = excluded.extension_rate_inr,
      two_hour_rate_inr = excluded.two_hour_rate_inr,
      duration_options = excluded.duration_options,
      is_active = excluded.is_active,
      updated_at = now();
  END LOOP;

  IF v_matched = 0 THEN
    RAISE EXCEPTION 'No active setups found for category % (setup %).', v_category, coalesce(v_setup_id, 'ALL')
      USING ERRCODE = 'P0002';
  END IF;

  SELECT coalesce(jsonb_agg(row_to_json(r) ORDER BY r.setup_id), '[]'::jsonb)
  INTO v_after
  FROM public.pos_pricing_rules r
  JOIN public.pos_setups s ON s.id = r.setup_id
  WHERE s.category = v_category
    AND r.player_count = p_player_count
    AND s.is_active = true
    AND (v_setup_id IS NULL OR r.setup_id = v_setup_id);

  INSERT INTO public.pos_pricing_rule_audit (
    action, category, setup_id, player_count, before_state, after_state, actor_uid
  ) VALUES (
    'UPSERT_TIER', v_category, v_setup_id, p_player_count, v_before, v_after, v_actor
  );

  RETURN public.rd_pos_get_pricing_rules();
END;
$function$;

REVOKE ALL ON FUNCTION public.rd_pos_upsert_pricing_tier(text, text, integer, integer, jsonb, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rd_pos_upsert_pricing_tier(text, text, integer, integer, jsonb, boolean) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.rd_pos_delete_pricing_tier(
  p_category text,
  p_setup_id text DEFAULT NULL::text,
  p_player_count integer DEFAULT 1
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_actor text;
  v_category text := lower(trim(coalesce(p_category, '')));
  v_setup_id text := nullif(trim(coalesce(p_setup_id, '')), '');
  v_before jsonb;
  v_deleted_count integer := 0;
BEGIN
  v_actor := public.rd_pos_require_admin();

  IF v_category NOT IN ('32_ps4', '50_ps4', '50_ps5', '65_ps5', 'pro_pc', 'regular_pc') THEN
    RAISE EXCEPTION 'Invalid gaming setup category: %', p_category USING ERRCODE = '22023';
  END IF;

  IF p_player_count IS NULL OR p_player_count < 1 OR p_player_count > 4 THEN
    RAISE EXCEPTION 'Player count must be between 1 and 4.' USING ERRCODE = '22023';
  END IF;

  IF v_setup_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1
      FROM public.pos_setups s
      WHERE s.id = v_setup_id
        AND s.category = v_category
        AND s.is_active = true
    ) THEN
      RAISE EXCEPTION 'Setup % does not belong to active category %.', v_setup_id, v_category
        USING ERRCODE = '22023';
    END IF;
  END IF;

  SELECT coalesce(jsonb_agg(row_to_json(r) ORDER BY r.setup_id), '[]'::jsonb)
  INTO v_before
  FROM public.pos_pricing_rules r
  JOIN public.pos_setups s ON s.id = r.setup_id
  WHERE s.category = v_category
    AND r.player_count = p_player_count
    AND (v_setup_id IS NULL OR r.setup_id = v_setup_id);

  DELETE FROM public.pos_pricing_rules r
  USING public.pos_setups s
  WHERE r.setup_id = s.id
    AND s.category = v_category
    AND r.player_count = p_player_count
    AND (v_setup_id IS NULL OR r.setup_id = v_setup_id);

  GET DIAGNOSTICS v_deleted_count = ROW_COUNT;

  IF v_deleted_count = 0 THEN
    RAISE EXCEPTION 'No pricing tier found for % (% players).',
      coalesce(v_setup_id, v_category), p_player_count
      USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.pos_pricing_rule_audit (
    action, category, setup_id, player_count, before_state, after_state, actor_uid
  ) VALUES (
    'DELETE_TIER', v_category, v_setup_id, p_player_count, v_before, '[]'::jsonb, v_actor
  );

  RETURN public.rd_pos_get_pricing_rules();
END;
$function$;

REVOKE ALL ON FUNCTION public.rd_pos_delete_pricing_tier(text, text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rd_pos_delete_pricing_tier(text, text, integer) TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 5. Search Path & Execute Privilege Hardening on POS/Trigger Helpers
-- ------------------------------------------------------------------------------

DO $$
DECLARE
  v_sig text;
  v_trigger_sigs text[] := ARRAY[
    'public.rd_sessions_track_segment_pause()',
    'public.sessions_refresh_station_status()',
    'public.set_updated_at()',
    'public.rd_pos_guard_bill_mutation()',
    'public.rd_pos_guard_bill_item_mutation()',
    'public.rd_pos_guard_bill_food_item_mutation()',
    'public.rd_pos_guard_payment_mutation()',
    'public.rd_pos_guard_correction_audit_mutation()',
    'public.rd_pos_guard_deletion_audit_mutation()',
    'public.rd_pos_validate_pricing_rule()'
  ];
  v_pos_helper_sigs text[] := ARRAY[
    'public.refresh_station_status(text)',
    'public.rd_pos_normalize_duration_options(text, jsonb)',
    'public.rd_pos_parse_json_int(jsonb, text)',
    'public.rd_pos_payload_hash(jsonb)',
    'public.rd_pos_next_rd_bill_id()',
    'public.rd_pos_compute_payment_mode(integer, integer, integer)',
    'public.rd_pos_resolve_payment_split(jsonb, integer)',
    'public.rd_pos_bill_json(uuid)',
    'public.rd_pos_create_bill(jsonb, text, timestamptz)',
    'public.rd_pos_list_bills(jsonb)',
    'public.rd_pos_get_bill(text)',
    'public.rd_pos_get_pricing_rules()',
    'public.rd_pos_calculate_validated_lines(jsonb)',
    'public.rd_pos_calculate_validated_food_lines(jsonb)',
    'public.rd_pos_record_mutation_result(text, text, uuid, text, jsonb, text, timestamptz)'
  ];
BEGIN
  FOREACH v_sig IN ARRAY v_trigger_sigs
  LOOP
    IF to_regprocedure(v_sig) IS NOT NULL THEN
      EXECUTE format('ALTER FUNCTION %s SET search_path = ''''', v_sig);
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', v_sig);
    END IF;
  END LOOP;

  FOREACH v_sig IN ARRAY v_pos_helper_sigs
  LOOP
    IF to_regprocedure(v_sig) IS NOT NULL THEN
      EXECUTE format('ALTER FUNCTION %s SET search_path = ''''', v_sig);
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', v_sig);
      IF v_sig IN (
        'public.rd_pos_create_bill(jsonb, text, timestamptz)',
        'public.rd_pos_list_bills(jsonb)',
        'public.rd_pos_get_bill(text)',
        'public.rd_pos_get_pricing_rules()'
      ) THEN
        EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', v_sig);
      END IF;
    END IF;
  END LOOP;
END;
$$;

NOTIFY pgrst, 'reload schema';

COMMIT;
