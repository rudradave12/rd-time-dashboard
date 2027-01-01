-- ==============================================================================
-- MIGRATION: 20270101160000_rd_rbac_display_and_role_enforcement.sql
--
-- Purpose (Forward-Only RBAC & Admin RPC Enforcement):
--   1. Enforce `rd_internal.require_rd_admin()` inside `public.rd_apply_mutation_core`
--      before `save_display_profile` mutates `public.display_profiles` or
--      records `DISPLAY_PROFILE_UPDATED`, failing closed with SQLSTATE 42501
--      for staff, unlisted, inactive, anonymous, or unauthenticated callers.
--   2. Preserve `SET search_path TO ''` on `public.rd_apply_mutation_core` and
--      re-assert `service_role`-only execute privileges (callers go through
--      `public.rd_apply_mutation`).
--   3. Harden deprecated `public.rd_require_food_menu_firebase_account()` to
--      delegate to `rd_internal.require_rd_admin()` under `SECURITY DEFINER`
--      and `SET search_path TO ''`.
-- ==============================================================================

begin;

CREATE OR REPLACE FUNCTION public.rd_apply_mutation_core(p_operation text, p_payload jsonb DEFAULT '{}'::jsonb, p_mutation_id text DEFAULT NULL::text, p_client_timestamp timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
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
  v_group_station_ids text[];
  v_food_items jsonb := '[]'::jsonb;
  v_payment_status text := 'UNPAID';
  v_paid_amount_inr integer := null;
  v_schedule_or_station_changed boolean := false;
  v_profile_id text;
  v_layout_mode text;
  v_entity_type text;
  v_entity_id text;
begin
  if auth.role() <> 'service_role' and (not public.is_rd_firebase_staff() or v_actor = '') then
    raise exception 'Authenticated RD Dashboard staff access is required.' using errcode = '42501';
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

  -- Authoritatively auto-end any sessions that finished their 10-minute grace or reached 11:30 PM
  perform public.rd_auto_end_midnight_sessions();

  if p_operation = 'create_session' then
    v_target_station_id := nullif(p_payload->>'stationId', '');
    if v_target_station_id is null then
      raise exception 'stationId is required.';
    end if;
    select * into v_station from public.stations where id = v_target_station_id for update;
    if not found then raise exception 'Station % not found.', v_target_station_id; end if;
    if v_station.status = 'maintenance' then raise exception 'Station % is under maintenance.', v_station.name; end if;
    if exists (select 1 from public.sessions where station_id = v_station.id and status in ('active', 'paused')) then
      raise exception 'Station % is already in an active session.', v_station.name;
    end if;
    select * into v_setup from public.setup_types where id = coalesce(nullif(p_payload->>'setupTypeId', ''), v_station.setup_type_id);
    if not found then raise exception 'Setup type not found.'; end if;
    v_player_count := greatest(1, coalesce((p_payload->>'playerCount')::integer, 1));
    if not (v_player_count = any(v_setup.allowed_player_counts)) then
      raise exception 'Player count % is not supported for %.', v_player_count, v_station.name;
    end if;
    v_mode := case when upper(coalesce(p_payload->>'mode', 'FIXED')) = 'OPEN_TIMER' then 'OPEN_TIMER' else 'FIXED' end;
    v_duration := case when v_mode = 'OPEN_TIMER' then 0 else coalesce((p_payload->>'plannedDurationMinutes')::integer, 60) end;

    v_start := v_now;
    v_is_short_gap := coalesce((p_payload->>'isShortGap')::boolean, false);

    if v_mode = 'FIXED' then
      if (v_duration < 60 or mod(v_duration, 30) <> 0) then
        if v_duration < 10 or v_duration > 300 then
          raise exception 'Session duration must be at least 10 minutes and cannot exceed 5 hours.';
        end if;

        select * into v_other_booking from public.bookings
        where station_id = v_station.id
          and status in ('SCHEDULED', 'READY')
          and id is distinct from nullif(p_payload->>'bookingId', '')
          and scheduled_start_time >= v_start
        order by scheduled_start_time asc limit 1;

        if not found then
          raise exception 'Session duration (% minutes) below 60m is only permitted when justified by an upcoming confirmed booking.', v_duration;
        end if;

        if (v_start + make_interval(mins => v_duration) + interval '5 minutes') > v_other_booking.scheduled_start_time then
          raise exception 'Short-gap session exceeds available time. Must finish at least 5 minutes before booking at %.', to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM');
        end if;

        v_is_short_gap := true;
      elsif v_duration > 300 then
        raise exception 'Initial session duration cannot exceed 5 hours.';
      end if;
    end if;

    v_start := v_now;
    v_close := (((v_start at time zone 'Asia/Kolkata')::date)::timestamp + time '23:30') at time zone 'Asia/Kolkata';
    if v_start < (((v_start at time zone 'Asia/Kolkata')::date)::timestamp + time '10:00') at time zone 'Asia/Kolkata' then
      raise exception 'Session cannot start before operating hours (10:00 AM).';
    end if;
    if v_start >= v_close then raise exception 'Session cannot start at or after closing time (11:30 PM).'; end if;

    if v_mode = 'OPEN_TIMER' and (v_start + interval '10 minutes') > v_close then
      raise exception 'Open Timer cannot be started within 10 minutes of 11:30 PM closing time.';
    end if;

    v_end := case when v_mode = 'FIXED' then v_start + make_interval(mins => v_duration) else null end;
    if v_end is not null and v_end > v_close then raise exception 'Session cannot extend beyond closing time (11:30 PM).'; end if;

    if v_end is not null and not coalesce((p_payload->>'overrideConflict')::boolean, false) then
      select * into v_other_booking from public.bookings
      where station_id = v_station.id
        and status in ('SCHEDULED', 'READY')
        and id is distinct from nullif(p_payload->>'bookingId', '')
        and scheduled_start_time < (v_end + case when v_is_short_gap then interval '5 minutes' else interval '1 minute' end)
        and scheduled_end_time > v_start
      order by scheduled_start_time asc limit 1;
      if found then
        v_conflict := public.rd_conflict_json(v_station.id, 'SESSION_VS_BOOKING',
          jsonb_build_object('id', 'pending', 'type', 'SESSION', 'name', coalesce(nullif(p_payload->>'customerName', ''), 'Customer'), 'stationId', v_station.id, 'stationName', v_station.name, 'startTime', v_start, 'endTime', v_end, 'playerCount', v_player_count, 'status', 'active'),
          jsonb_build_object('id', v_other_booking.id, 'type', 'BOOKING', 'name', v_other_booking.customer_name, 'stationId', v_station.id, 'stationName', v_station.name, 'startTime', v_other_booking.scheduled_start_time, 'endTime', v_other_booking.scheduled_end_time, 'playerCount', v_other_booking.player_count, 'status', v_other_booking.status),
          greatest(0, floor(extract(epoch from (v_end - v_other_booking.scheduled_start_time)) / 60)::integer),
          format('Station %s has a reservation at %s.', v_station.name, to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM'))
        );
        insert into public.sync_conflicts (entity_type, entity_id, conflict_type, local_payload, authoritative_payload)
        values ('SESSION', null, 'SESSION_VS_BOOKING', p_payload, public.rd_booking_json(v_other_booking.id));
        v_result := jsonb_build_object('ok', false, 'conflict', true, 'message', 'Session overlaps an upcoming booking.', 'conflictData', v_conflict);
        perform public.rd_record_mutation_result(v_mutation_id, 'SESSION', null, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
        insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
        values ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'SESSION', coalesce(nullif(p_payload->>'stationId', ''), 'pending'), 'CONFLICT_CREATED', v_result, v_actor);
        return v_result;
      end if;
    end if;

    if v_mode = 'OPEN_TIMER' and not coalesce((p_payload->>'overrideConflict')::boolean, false) then
      select * into v_other_booking from public.bookings
      where station_id = v_station.id
        and status in ('SCHEDULED', 'READY', 'ACTIVE')
        and scheduled_start_time >= v_start
        and scheduled_start_time <= v_close
      order by scheduled_start_time asc limit 1;

      if found then
        v_conflict := public.rd_conflict_json(v_station.id, 'SESSION_VS_BOOKING',
          jsonb_build_object('id', 'pending', 'type', 'SESSION', 'name', coalesce(nullif(p_payload->>'customerName', ''), 'Customer'), 'stationId', v_station.id, 'stationName', v_station.name, 'startTime', v_start, 'mode', 'OPEN_TIMER', 'playerCount', v_player_count, 'status', 'active'),
          jsonb_build_object('id', v_other_booking.id, 'type', 'BOOKING', 'name', v_other_booking.customer_name, 'stationId', v_station.id, 'stationName', v_station.name, 'startTime', v_other_booking.scheduled_start_time, 'endTime', v_other_booking.scheduled_end_time, 'playerCount', v_other_booking.player_count, 'status', v_other_booking.status),
          greatest(0, floor(extract(epoch from (v_other_booking.scheduled_start_time - v_start)) / 60)::integer),
          format('Station %s has an upcoming booking at %s (%s). Open Timer is not permitted on this setup.', v_station.name, to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM'), v_other_booking.customer_name)
        );
        insert into public.sync_conflicts (entity_type, entity_id, conflict_type, local_payload, authoritative_payload)
        values ('SESSION', null, 'SESSION_VS_BOOKING', p_payload, public.rd_booking_json(v_other_booking.id));
        v_result := jsonb_build_object('ok', false, 'conflict', true, 'message', format('Station %s has an upcoming booking at %s (%s). Open Timer cannot be started.', v_station.name, to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM'), v_other_booking.customer_name), 'conflictData', v_conflict);
        perform public.rd_record_mutation_result(v_mutation_id, 'SESSION', null, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
        insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
        values ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'SESSION', coalesce(nullif(p_payload->>'stationId', ''), 'pending'), 'CONFLICT_CREATED', v_result, v_actor);
        return v_result;
      end if;
    end if;

    v_session_id := 'ses_' || replace(gen_random_uuid()::text, '-', '');
    v_customer_name := coalesce(nullif(btrim(p_payload->>'customerName'), ''), 'Customer');
    v_customer_phone := nullif(btrim(p_payload->>'customerPhone'), '');
    v_group_id := nullif(p_payload->>'groupId', '');
    v_business_date := (v_start at time zone 'Asia/Kolkata')::date;

    if nullif(p_payload->>'bookingId', '') is not null then
      select * into v_other_booking from public.bookings where id = p_payload->>'bookingId';
      if found then
        v_token_number := v_other_booking.token_number;
        v_token_display := v_other_booking.token_display;
        v_business_date := coalesce(v_other_booking.business_date, v_business_date);
      end if;
      if v_token_number is null then
        select token_num, token_disp into v_token_number, v_token_display
        from public.rd_get_or_create_group_token(coalesce(v_group_id, v_other_booking.group_id), v_business_date);
        if v_other_booking.id is not null then
          update public.bookings set token_number = v_token_number, token_display = v_token_display, business_date = v_business_date where id = v_other_booking.id;
        end if;
      end if;
    else
      select token_num, token_disp into v_token_number, v_token_display
      from public.rd_get_or_create_group_token(v_group_id, v_business_date);
    end if;

    if v_group_id is not null then
      insert into public.booking_groups (id, name, customer_name, customer_phone, token_number, token_display, business_date)
      values (
        v_group_id,
        coalesce(nullif(btrim(p_payload->>'groupName'), ''), v_customer_name),
        v_customer_name,
        v_customer_phone,
        v_token_number,
        v_token_display,
        v_business_date
      )
      on conflict (id) do update set
        token_number = coalesce(public.booking_groups.token_number, excluded.token_number),
        token_display = coalesce(public.booking_groups.token_display, excluded.token_display),
        business_date = coalesce(public.booking_groups.business_date, excluded.business_date);
    end if;

    insert into public.sessions (
      id, station_id, setup_type_id, setup_title, platform, tier, player_count, initial_player_count,
      mode, planned_duration_minutes, start_time, end_time, actual_start_time, current_end_time,
      customer_name, customer_phone, booking_id, group_id, start_method,
      token_number, token_display, business_date
    ) values (
      v_session_id, v_station.id, v_setup.id, v_setup.title, v_setup.platform, v_station.tier, v_player_count, v_player_count,
      v_mode, v_duration, v_start, v_end, v_start, v_end,
      v_customer_name, v_customer_phone, nullif(p_payload->>'bookingId', ''), v_group_id, 'MANUAL',
      v_token_number, v_token_display, v_business_date
    );
    if nullif(p_payload->>'bookingId', '') is not null then
      update public.bookings set status = 'ACTIVE', session_id = v_session_id, actual_start_time = v_start, start_method = 'MANUAL', version = version + 1 where id = p_payload->>'bookingId';
    end if;
    v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session_id));
    v_event_type := 'SESSION_STARTED';

  elsif p_operation = 'pause_session' then
    select * into v_session from public.sessions where id = p_payload->>'sessionId' for update;
    if not found then raise exception 'Session not found.'; end if;
    if v_session.status = 'paused' then
      v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));
    else
      if v_session.status <> 'active' then raise exception 'Cannot pause session with status %.', v_session.status; end if;
      insert into public.session_pause_intervals (id, session_id, paused_at)
      values ('psi_' || replace(gen_random_uuid()::text, '-', ''), v_session.id, v_now);
      update public.sessions set is_paused = true, current_pause_start = v_now, status = 'paused', version = version + 1 where id = v_session.id;
      v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));
      v_event_type := 'SESSION_PAUSED';
    end if;

  elsif p_operation = 'resume_session' then
    select * into v_session from public.sessions where id = p_payload->>'sessionId' for update;
    if not found then raise exception 'Session not found.'; end if;
    if not v_session.is_paused or v_session.current_pause_start is null then raise exception 'Session is not currently paused.'; end if;
    v_pause_seconds := greatest(1, round(extract(epoch from (v_now - v_session.current_pause_start)))::integer);
    v_end := case when v_session.mode = 'FIXED' then v_session.current_end_time + make_interval(secs => v_pause_seconds) else null end;
    update public.session_pause_intervals set resumed_at = v_now, duration_seconds = v_pause_seconds where session_id = v_session.id and resumed_at is null;
    update public.sessions
      set is_paused = false, current_pause_start = null, total_pause_seconds = total_pause_seconds + v_pause_seconds,
          current_end_time = v_end, end_time = v_end, status = 'active', version = version + 1
      where id = v_session.id;
    v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));
    v_event_type := 'SESSION_RESUMED';

  elsif p_operation = 'extend_session' then
    select * into v_session from public.sessions where id = p_payload->>'sessionId' for update;
    if not found then raise exception 'Session not found.'; end if;
    if v_session.mode = 'OPEN_TIMER' then raise exception 'Cannot extend an Open Timer session.'; end if;
    if v_session.status not in ('active', 'paused') then raise exception 'Cannot extend session with status %.', v_session.status; end if;
    v_added_minutes := (p_payload->>'addedMinutes')::integer;
    if v_added_minutes not in (30, 60, 90) then raise exception 'Extensions must be 30, 60, or 90 minutes.'; end if;
    if (v_session.planned_duration_minutes + v_added_minutes) > 300 then
      raise exception 'Total session duration cannot exceed 300 minutes (5 hours).';
    end if;

    v_end := v_session.current_end_time + make_interval(mins => v_added_minutes);
    v_close := (((v_session.actual_start_time at time zone 'Asia/Kolkata')::date)::timestamp + time '23:30') at time zone 'Asia/Kolkata';
    if v_end > v_close then raise exception 'Extension cannot extend session beyond closing time (11:30 PM).'; end if;

    if not coalesce((p_payload->>'overrideConflict')::boolean, false) then
      select * into v_other_booking from public.bookings
      where station_id = v_session.station_id
        and status in ('SCHEDULED', 'READY')
        and id is distinct from v_session.booking_id
        and scheduled_start_time < (v_end + interval '1 minute')
        and scheduled_end_time > v_session.current_end_time
      order by scheduled_start_time asc limit 1;
      if found then
        v_conflict := public.rd_conflict_json(v_session.station_id, 'EXTENSION_VS_BOOKING',
          jsonb_build_object('id', v_session.id, 'type', 'SESSION', 'name', v_session.customer_name, 'stationId', v_session.station_id, 'startTime', v_session.actual_start_time, 'endTime', v_end),
          jsonb_build_object('id', v_other_booking.id, 'type', 'BOOKING', 'name', v_other_booking.customer_name, 'stationId', v_other_booking.station_id, 'startTime', v_other_booking.scheduled_start_time, 'endTime', v_other_booking.scheduled_end_time),
          greatest(0, floor(extract(epoch from (v_end - v_other_booking.scheduled_start_time)) / 60)::integer),
          format('Extension overlaps upcoming booking at %s.', to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM'))
        );
        v_result := jsonb_build_object('ok', false, 'conflict', true, 'message', 'Extension overlaps an upcoming booking.', 'conflictData', v_conflict);
        perform public.rd_record_mutation_result(v_mutation_id, 'SESSION', v_session.id, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
        return v_result;
      end if;
    end if;

    insert into public.session_extensions (id, session_id, added_minutes)
    values ('ext_' || replace(gen_random_uuid()::text, '-', ''), v_session.id, v_added_minutes);

    update public.sessions
    set planned_duration_minutes = planned_duration_minutes + v_added_minutes,
        current_end_time = v_end,
        end_time = v_end,
        version = version + 1
    where id = v_session.id;

    v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));
    v_event_type := 'SESSION_EXTENDED';

  elsif p_operation in ('change_player_count', 'change_players') then
    select * into v_session from public.sessions where id = p_payload->>'sessionId' for update;
    if not found then raise exception 'Session not found.'; end if;
    if v_session.status not in ('active', 'paused') then raise exception 'Cannot change player count of inactive session.'; end if;
    select * into v_setup from public.setup_types where id = v_session.setup_type_id;
    v_new_count := coalesce(
      nullif(p_payload->>'newPlayerCount', '')::integer,
      v_session.player_count + coalesce(nullif(p_payload->>'delta', '')::integer, 0)
    );
    if v_new_count is null or not (v_new_count = any(v_setup.allowed_player_counts)) then
      raise exception 'Player count % not supported for this setup.', coalesce(v_new_count::text, '<null>');
    end if;
    if v_new_count = v_session.player_count then
      v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));
    else
      insert into public.session_player_changes (id, session_id, delta, new_player_count, changed_at)
      values ('spc_' || replace(gen_random_uuid()::text, '-', ''), v_session.id, v_new_count - v_session.player_count, v_new_count, v_now);
      update public.sessions set player_count = v_new_count, version = version + 1 where id = v_session.id;
      v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));
      v_event_type := 'PLAYER_COUNT_CHANGED';
    end if;

  elsif p_operation = 'transfer_session' then
    select * into v_session from public.sessions where id = p_payload->>'sessionId' for update;
    if not found then raise exception 'Session not found.'; end if;
    if v_session.status not in ('active', 'paused') then raise exception 'Cannot transfer session with status %.', v_session.status; end if;

    v_target_station_id := nullif(p_payload->>'targetStationId', '');
    if v_target_station_id is null then raise exception 'targetStationId is required.'; end if;
    if v_target_station_id = v_session.station_id then raise exception 'Cannot transfer to the same station.'; end if;

    select * into v_station from public.stations where id = v_target_station_id for update;
    if not found then raise exception 'Target station % not found.', v_target_station_id; end if;
    if v_station.status = 'maintenance' then raise exception 'Target station % is under maintenance.', v_station.name; end if;

    select * into v_setup from public.setup_types where id = v_station.setup_type_id;
    if not (v_session.player_count = any(v_setup.allowed_player_counts)) then
      raise exception 'Session player count (% players) exceeds target setup capacity.', v_session.player_count;
    end if;

    if exists (select 1 from public.sessions where station_id = v_station.id and status in ('active', 'paused') and id <> v_session.id) then
      raise exception 'Target station % already has an active session.', v_station.name;
    end if;

    if v_session.mode = 'FIXED' and v_session.current_end_time is not null and not coalesce((p_payload->>'overrideConflict')::boolean, false) then
      select * into v_other_booking from public.bookings
      where station_id = v_station.id
        and status in ('SCHEDULED', 'READY')
        and id is distinct from v_session.booking_id
        and scheduled_start_time < (v_session.current_end_time + interval '1 minute')
        and scheduled_end_time > v_now
      order by scheduled_start_time asc limit 1;
      if found then
        v_conflict := public.rd_conflict_json(v_station.id, 'TRANSFER_VS_BOOKING',
          jsonb_build_object('id', v_session.id, 'type', 'SESSION', 'name', v_session.customer_name, 'stationId', v_station.id, 'stationName', v_station.name, 'startTime', v_session.actual_start_time, 'endTime', v_session.current_end_time, 'playerCount', v_session.player_count, 'status', 'active'),
          jsonb_build_object('id', v_other_booking.id, 'type', 'BOOKING', 'name', v_other_booking.customer_name, 'stationId', v_other_booking.station_id, 'stationName', v_station.name, 'startTime', v_other_booking.scheduled_start_time, 'endTime', v_other_booking.scheduled_end_time, 'playerCount', v_other_booking.player_count, 'status', v_other_booking.status),
          greatest(0, floor(extract(epoch from (v_session.current_end_time - v_other_booking.scheduled_start_time)) / 60)::integer),
          format('Target station %s has a reservation at %s.', v_station.name, to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM'))
        );
        insert into public.sync_conflicts (entity_type, entity_id, conflict_type, local_payload, authoritative_payload)
        values ('SESSION', v_session.id, 'TRANSFER_VS_BOOKING', p_payload, public.rd_booking_json(v_other_booking.id));
        v_result := jsonb_build_object('ok', false, 'conflict', true, 'message', 'Transfer collides with an upcoming reservation on target station.', 'conflictData', v_conflict);
        perform public.rd_record_mutation_result(v_mutation_id, 'SESSION', v_session.id, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
        return v_result;
      end if;
    end if;

    insert into public.session_transfers (
      id, session_id, from_station_id, from_station_name, to_station_id, to_station_name, reason, mark_source_out_of_service, transferred_at, created_at
    ) values (
      'st_' || replace(gen_random_uuid()::text, '-', ''),
      v_session.id,
      v_session.station_id,
      coalesce((select name from public.stations where id = v_session.station_id), v_session.station_id),
      v_station.id,
      v_station.name,
      coalesce(nullif(btrim(p_payload->>'reason'), ''), 'Staff Adjustment'),
      coalesce((p_payload->>'markSourceOutOfService')::boolean, false),
      v_now,
      v_now
    );

    update public.sessions
    set station_id = v_station.id,
        setup_type_id = v_setup.id,
        setup_title = v_setup.title,
        platform = v_setup.platform,
        tier = v_station.tier,
        version = version + 1
    where id = v_session.id;

    if v_session.booking_id is not null then
      update public.bookings
      set station_id = v_station.id,
          setup_type_id = v_setup.id,
          setup_title = v_setup.title,
          platform = v_setup.platform,
          version = version + 1
      where id = v_session.booking_id;
    end if;

    if coalesce((p_payload->>'markSourceOutOfService')::boolean, false) then
      update public.stations
      set status = 'maintenance'
      where id = v_session.station_id;
    end if;

    v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));
    v_event_type := 'SESSION_TRANSFERRED';

  elsif p_operation = 'end_session' then
    v_session_id := nullif(btrim(coalesce(p_payload->>'sessionId', '')), '');
    if v_session_id is null then raise exception 'sessionId is required.'; end if;

    select * into v_session from public.sessions where id = v_session_id for update;
    if not found then raise exception 'Session not found.'; end if;

    if nullif(p_payload->>'expectedVersion', '') is not null then
      if (p_payload->>'expectedVersion') !~ '^[0-9]+$' then
        raise exception 'Invalid expectedVersion.' using errcode = '22023';
      end if;
      if v_session.status in ('active', 'paused')
         and v_session.version <> (p_payload->>'expectedVersion')::integer then
        raise exception 'Session was updated by another operation. Refresh and retry.' using errcode = '40001';
      end if;
    end if;

    if v_session.status in ('completed', 'cancelled') then
      return jsonb_build_object(
        'ok', true,
        'alreadyCompleted', true,
        'session', public.rd_session_json(v_session.id)
      );
    end if;

    if v_session.is_paused and v_session.current_pause_start is not null then
      v_pause_seconds := greatest(0, round(extract(epoch from (v_now - v_session.current_pause_start)))::integer);
      update public.session_pause_intervals set resumed_at = v_now, duration_seconds = v_pause_seconds where session_id = v_session.id and resumed_at is null;
      update public.sessions set total_pause_seconds = total_pause_seconds + v_pause_seconds where id = v_session.id;
    end if;
    update public.sessions set status = 'completed', is_paused = false, current_pause_start = null, final_end_time = v_now, completed_at = v_now, version = version + 1 where id = v_session.id;
    if v_session.booking_id is not null then update public.bookings set status = 'COMPLETED', version = version + 1 where id = v_session.booking_id; end if;
    v_event_type := 'SESSION_ENDED';
    v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));

  elsif p_operation = 'create_booking' then
    v_target_station_id := nullif(p_payload->>'stationId', '');
    if v_target_station_id is null then raise exception 'stationId is required.'; end if;
    select * into v_station from public.stations where id = v_target_station_id for update;
    if not found then raise exception 'Station not found.'; end if;
    select * into v_setup from public.setup_types where id = v_station.setup_type_id;
    v_player_count := greatest(1, coalesce((p_payload->>'playerCount')::integer, 1));
    if not (v_player_count = any(v_setup.allowed_player_counts)) then raise exception 'Player count exceeds setup capacity.'; end if;

    v_start := (p_payload->>'scheduledStartTime')::timestamptz;
    v_duration := (p_payload->>'durationMinutes')::integer;
    if v_duration is null or v_duration < 10 or v_duration > 300 then
      raise exception 'Booking duration must be between 10 minutes and 5 hours.';
    end if;

    v_end := v_start + make_interval(mins => v_duration);
    v_close := (((v_start at time zone 'Asia/Kolkata')::date)::timestamp + time '23:30') at time zone 'Asia/Kolkata';
    if v_start < (((v_start at time zone 'Asia/Kolkata')::date)::timestamp + time '10:00') at time zone 'Asia/Kolkata' or v_end > v_close then
      raise exception 'Booking must fit within 10:00 AM to 11:30 PM operating hours.';
    end if;

    -- Collect group stations if this is part of a multi-setup batch; always include v_station.id
    if jsonb_typeof(p_payload->'groupStationIds') = 'array' then
      select coalesce(array_agg(distinct val), '{}'::text[])
      into v_group_station_ids
      from jsonb_array_elements_text(p_payload->'groupStationIds') as val
      where nullif(btrim(val), '') is not null;
    else
      v_group_station_ids := '{}'::text[];
    end if;
    if not (v_station.id = any(v_group_station_ids)) then
      v_group_station_ids := array_append(v_group_station_ids, v_station.id);
    end if;

    -- Short-gap exception (< 60m or non-30m step): requires an upcoming confirmed booking
    -- on at least one selected setup and must finish >= 5 minutes before the earliest
    -- upcoming confirmed booking across all selected setups.
    if v_duration < 60 or mod(v_duration, 30) <> 0 then
      select * into v_other_booking from public.bookings
      where station_id = any(v_group_station_ids)
        and status in ('SCHEDULED', 'READY')
        and scheduled_start_time > v_start
      order by scheduled_start_time asc limit 1;

      if not found then
        raise exception 'Booking duration (% minutes) outside 60–300m 30-minute increments is only permitted when justified by an upcoming confirmed booking.', v_duration;
      end if;

      if (v_end + interval '5 minutes') > v_other_booking.scheduled_start_time then
        raise exception 'Short-gap booking exceeds available time. Must finish at least 5 minutes before booking at %.', to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM');
      end if;

      v_is_short_gap := true;
    end if;

    if p_payload ? 'foodItems' then
      v_food_items := public.rd_validate_booking_food_items(p_payload->'foodItems');
    else
      v_food_items := '[]'::jsonb;
    end if;

    if p_payload ? 'paymentStatus' then
      v_payment_status := upper(btrim(coalesce(p_payload->>'paymentStatus', '')));
      if v_payment_status not in ('PAID', 'UNPAID') then
        raise exception 'Booking payment status must be PAID or UNPAID.' using errcode = '22023';
      end if;
    else
      v_payment_status := 'UNPAID';
    end if;
    v_paid_amount_inr := public.rd_parse_booking_paid_amount(p_payload);

    if exists (
      select 1 from public.sessions
      where station_id = v_station.id
        and status in ('active', 'paused')
        and (current_end_time is null or current_end_time > (v_start - interval '1 minute'))
        and actual_start_time < (v_end + interval '1 minute')
    ) and not coalesce((p_payload->>'allowConflict')::boolean, false) then
      v_result := jsonb_build_object('ok', false, 'conflict', true, 'message', 'Booking overlaps an active playing session.', 'conflictData', jsonb_build_object('type', 'BOOKING_VS_SESSION', 'stationId', v_station.id));
      perform public.rd_record_mutation_result(v_mutation_id, 'BOOKING', null, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
      insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid) values ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'BOOKING', v_station.id, 'CONFLICT_CREATED', v_result, v_actor);
      return v_result;
    end if;

    -- Conflict protection: 5-minute preparation gap before any upcoming confirmed booking
    -- plus standard 1-minute internal safety buffer for general overlaps.
    select * into v_other_booking from public.bookings
    where station_id = v_station.id
      and status in ('SCHEDULED', 'READY', 'ACTIVE')
      and (
        (
          scheduled_start_time > v_start
          and status in ('SCHEDULED', 'READY')
          and scheduled_start_time < (v_end + interval '5 minutes')
          and scheduled_end_time > v_start
        )
        or (
          scheduled_start_time < (v_end + interval '1 minute')
          and scheduled_end_time > (v_start - interval '1 minute')
        )
      )
    order by scheduled_start_time asc limit 1;

    if found and not coalesce((p_payload->>'allowConflict')::boolean, false) then
      v_conflict := public.rd_conflict_json(v_station.id, 'BOOKING_VS_BOOKING',
        jsonb_build_object('id', 'pending', 'type', 'BOOKING', 'name', coalesce(nullif(p_payload->>'customerName', ''), 'Customer'), 'stationId', v_station.id, 'stationName', v_station.name, 'startTime', v_start, 'endTime', v_end, 'playerCount', v_player_count, 'status', 'SCHEDULED'),
        jsonb_build_object('id', v_other_booking.id, 'type', 'BOOKING', 'name', v_other_booking.customer_name, 'stationId', v_station.id, 'stationName', v_station.name, 'startTime', v_other_booking.scheduled_start_time, 'endTime', v_other_booking.scheduled_end_time, 'playerCount', v_other_booking.player_count, 'status', v_other_booking.status),
        greatest(0, floor(extract(epoch from least(v_end, v_other_booking.scheduled_end_time) - greatest(v_start, v_other_booking.scheduled_start_time)) / 60)::integer),
        case
          when v_other_booking.scheduled_start_time >= v_end
               and v_other_booking.scheduled_start_time < (v_end + interval '5 minutes')
          then format('Booking must end at least 5 minutes before upcoming reservation at %s.', to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM'))
          else 'Booking overlaps an existing reservation.'
        end
      );
      insert into public.sync_conflicts (entity_type, entity_id, conflict_type, local_payload, authoritative_payload) values ('BOOKING', null, 'BOOKING_VS_BOOKING', p_payload, public.rd_booking_json(v_other_booking.id));
      v_result := jsonb_build_object(
        'ok', false,
        'conflict', true,
        'message', case
          when v_other_booking.scheduled_start_time >= v_end
               and v_other_booking.scheduled_start_time < (v_end + interval '5 minutes')
          then format('Booking must end at least 5 minutes before upcoming reservation at %s.', to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM'))
          else 'Booking overlaps an existing reservation.'
        end,
        'conflictData', v_conflict
      );
      perform public.rd_record_mutation_result(v_mutation_id, 'BOOKING', null, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
      insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid) values ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'BOOKING', coalesce(nullif(p_payload->>'stationId', ''), 'pending'), 'CONFLICT_CREATED', v_result, v_actor);
      return v_result;
    end if;

    v_group_id := nullif(p_payload->>'groupId', '');
    v_business_date := (v_start at time zone 'Asia/Kolkata')::date;

    if v_group_id is not null then
      select token_num, token_disp into v_token_number, v_token_display
      from public.rd_get_or_create_group_token(v_group_id, v_business_date);

      insert into public.booking_groups (id, name, customer_name, customer_phone, token_number, token_display, business_date)
      values (
        v_group_id,
        coalesce(nullif(btrim(p_payload->>'groupName'), ''), coalesce(nullif(btrim(p_payload->>'customerName'), ''), 'Group')),
        coalesce(nullif(btrim(p_payload->>'customerName'), ''), 'Customer'),
        nullif(btrim(p_payload->>'customerPhone'), ''),
        v_token_number,
        v_token_display,
        v_business_date
      )
      on conflict (id) do update set
        token_number = coalesce(public.booking_groups.token_number, excluded.token_number),
        token_display = coalesce(public.booking_groups.token_display, excluded.token_display),
        business_date = coalesce(public.booking_groups.business_date, excluded.business_date);
    else
      select token_num, token_disp into v_token_number, v_token_display
      from public.rd_generate_daily_token(v_business_date);
    end if;

    v_booking_id := 'bok_' || replace(gen_random_uuid()::text, '-', '');
    insert into public.bookings (
      id, station_id, setup_type_id, setup_title, platform, tier, player_count,
      scheduled_date, scheduled_start_time, scheduled_end_time, duration_minutes,
      customer_name, customer_phone, group_id, group_name, start_method,
      token_number, token_display, business_date,
      food_items, payment_status, paid_amount_inr
    ) values (
      v_booking_id, v_station.id, v_setup.id, v_setup.title, v_setup.platform, v_station.tier, v_player_count,
      v_business_date, v_start, v_end, v_duration,
      coalesce(nullif(btrim(p_payload->>'customerName'), ''), 'Customer'), nullif(btrim(p_payload->>'customerPhone'), ''),
      v_group_id, nullif(p_payload->>'groupName', ''), 'MANUAL',
      v_token_number, v_token_display, v_business_date,
      v_food_items, v_payment_status, v_paid_amount_inr
    );
    v_result := jsonb_build_object('ok', true, 'booking', public.rd_booking_json(v_booking_id));
    v_event_type := 'BOOKING_CREATED';

  elsif p_operation in ('update_booking', 'reschedule_booking', 'transfer_booking') then
    select * into v_booking from public.bookings where id = p_payload->>'bookingId' for update;
    if not found then raise exception 'Booking not found.'; end if;
    if v_booking.status not in ('SCHEDULED', 'READY') then raise exception 'Cannot modify booking with status %.', v_booking.status; end if;

    select * into v_station
    from public.stations s
    where s.id = coalesce(nullif(p_payload->>'stationId', ''), nullif(p_payload->>'targetStationId', ''), v_booking.station_id);
    if not found then raise exception 'Station not found.'; end if;

    select * into v_setup from public.setup_types where id = v_station.setup_type_id;
    v_player_count := greatest(1, coalesce((p_payload->>'playerCount')::integer, v_booking.player_count));
    if not (v_player_count = any(v_setup.allowed_player_counts)) then raise exception 'Player count exceeds setup capacity.'; end if;

    v_start := coalesce((p_payload->>'scheduledStartTime')::timestamptz, v_booking.scheduled_start_time);
    v_duration := coalesce((p_payload->>'durationMinutes')::integer, v_booking.duration_minutes);
    if v_duration is null or v_duration < 10 or v_duration > 300 then
      raise exception 'Booking duration must be between 10 minutes and 5 hours.';
    end if;

    if p_operation = 'update_booking' and (p_payload ? 'foodItems') then
      v_food_items := public.rd_validate_booking_food_items(p_payload->'foodItems');
    else
      v_food_items := coalesce(v_booking.food_items, '[]'::jsonb);
    end if;

    if p_operation = 'update_booking' and (p_payload ? 'paymentStatus') then
      v_payment_status := upper(btrim(coalesce(p_payload->>'paymentStatus', '')));
      if v_payment_status not in ('PAID', 'UNPAID') then
        raise exception 'Booking payment status must be PAID or UNPAID.' using errcode = '22023';
      end if;
    else
      v_payment_status := coalesce(v_booking.payment_status, 'UNPAID');
    end if;

    if p_operation = 'update_booking' and (p_payload ? 'paidAmountInr') then
      v_paid_amount_inr := public.rd_parse_booking_paid_amount(p_payload);
    else
      v_paid_amount_inr := v_booking.paid_amount_inr;
    end if;

    v_end := v_start + make_interval(mins => v_duration);
    v_schedule_or_station_changed :=
      p_operation in ('reschedule_booking', 'transfer_booking')
      or v_station.id is distinct from v_booking.station_id
      or v_start is distinct from v_booking.scheduled_start_time
      or v_duration is distinct from v_booking.duration_minutes
      or v_player_count is distinct from v_booking.player_count;

    if v_schedule_or_station_changed then
      v_close := (((v_start at time zone 'Asia/Kolkata')::date)::timestamp + time '23:30') at time zone 'Asia/Kolkata';
      if v_start < (((v_start at time zone 'Asia/Kolkata')::date)::timestamp + time '10:00') at time zone 'Asia/Kolkata' or v_end > v_close then
        raise exception 'Booking must fit within 10:00 AM to 11:30 PM operating hours.';
      end if;

      if v_duration < 60 or mod(v_duration, 30) <> 0 then
        select * into v_other_booking from public.bookings
        where station_id = v_station.id
          and id <> v_booking.id
          and status in ('SCHEDULED', 'READY')
          and scheduled_start_time > v_start
        order by scheduled_start_time asc limit 1;

        if not found then
          raise exception 'Booking duration (% minutes) outside 60–300m 30-minute increments is only permitted when justified by an upcoming confirmed booking.', v_duration;
        end if;

        if (v_end + interval '5 minutes') > v_other_booking.scheduled_start_time then
          raise exception 'Short-gap booking exceeds available time. Must finish at least 5 minutes before booking at %.', to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM');
        end if;

        v_is_short_gap := true;
      end if;

      if exists (
        select 1 from public.sessions
        where station_id = v_station.id
          and status in ('active', 'paused')
          and id is distinct from v_booking.session_id
          and (current_end_time is null or current_end_time > (v_start - interval '1 minute'))
          and actual_start_time < (v_end + interval '1 minute')
      ) and not coalesce((p_payload->>'allowConflict')::boolean, false) then
        v_result := jsonb_build_object('ok', false, 'conflict', true, 'message', 'Reschedule slot overlaps an active playing session.', 'conflictData', jsonb_build_object('type', 'RESCHEDULE_VS_SESSION', 'stationId', v_station.id));
        perform public.rd_record_mutation_result(v_mutation_id, 'BOOKING', v_booking.id, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
        insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid) values ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'BOOKING', v_booking.id, 'CONFLICT_CREATED', v_result, v_actor);
        return v_result;
      end if;

      select * into v_other_booking from public.bookings
      where station_id = v_station.id
        and id <> v_booking.id
        and status in ('SCHEDULED', 'READY', 'ACTIVE')
        and (
          (
            scheduled_start_time > v_start
            and status in ('SCHEDULED', 'READY')
            and scheduled_start_time < (v_end + interval '5 minutes')
            and scheduled_end_time > v_start
          )
          or (
            scheduled_start_time < (v_end + interval '1 minute')
            and scheduled_end_time > (v_start - interval '1 minute')
          )
        )
      order by scheduled_start_time asc limit 1;

      if found and not coalesce((p_payload->>'allowConflict')::boolean, false) then
        v_conflict := public.rd_conflict_json(v_station.id, 'BOOKING_VS_BOOKING',
          jsonb_build_object('id', v_booking.id, 'type', 'BOOKING', 'name', coalesce(nullif(p_payload->>'customerName', ''), v_booking.customer_name), 'stationId', v_station.id, 'stationName', v_station.name, 'startTime', v_start, 'endTime', v_end, 'playerCount', v_player_count, 'status', v_booking.status),
          jsonb_build_object('id', v_other_booking.id, 'type', 'BOOKING', 'name', v_other_booking.customer_name, 'stationId', v_other_booking.station_id, 'stationName', v_station.name, 'startTime', v_other_booking.scheduled_start_time, 'endTime', v_other_booking.scheduled_end_time, 'playerCount', v_other_booking.player_count, 'status', v_other_booking.status),
          greatest(0, floor(extract(epoch from least(v_end, v_other_booking.scheduled_end_time) - greatest(v_start, v_other_booking.scheduled_start_time)) / 60)::integer),
          case
            when v_other_booking.scheduled_start_time >= v_end
                 and v_other_booking.scheduled_start_time < (v_end + interval '5 minutes')
            then format('Booking must end at least 5 minutes before upcoming reservation at %s.', to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM'))
            else 'Booking overlaps an existing reservation.'
          end
        );
        insert into public.sync_conflicts (entity_type, entity_id, conflict_type, local_payload, authoritative_payload) values ('BOOKING', v_booking.id, 'BOOKING_VS_BOOKING', p_payload, public.rd_booking_json(v_other_booking.id));
        v_result := jsonb_build_object(
          'ok', false,
          'conflict', true,
          'message', case
            when v_other_booking.scheduled_start_time >= v_end
                 and v_other_booking.scheduled_start_time < (v_end + interval '5 minutes')
            then format('Booking must end at least 5 minutes before upcoming reservation at %s.', to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM'))
            else 'Booking overlaps an existing reservation.'
          end,
          'conflictData', v_conflict
        );
        perform public.rd_record_mutation_result(v_mutation_id, 'BOOKING', v_booking.id, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
        insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid) values ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'BOOKING', v_booking.id, 'CONFLICT_CREATED', v_result, v_actor);
        return v_result;
      end if;
    end if;

    update public.bookings set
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
      customer_phone = case when p_payload ? 'customerPhone' then nullif(btrim(p_payload->>'customerPhone'), '') else customer_phone end,
      food_items = v_food_items,
      payment_status = v_payment_status,
      paid_amount_inr = v_paid_amount_inr,
      version = version + 1
    where id = v_booking.id;
    v_result := jsonb_build_object('ok', true, 'booking', public.rd_booking_json(v_booking.id));
    v_event_type := case
      when p_operation = 'transfer_booking' then 'BOOKING_TRANSFERRED'
      when p_operation = 'reschedule_booking' then 'BOOKING_RESCHEDULED'
      else 'BOOKING_UPDATED'
    end;

  elsif p_operation = 'cancel_booking' then
    select * into v_booking from public.bookings where id = p_payload->>'bookingId' for update;
    if not found then raise exception 'Booking not found.'; end if;
    if v_booking.status in ('ACTIVE', 'COMPLETED') then raise exception 'Cannot cancel booking in status %.', v_booking.status; end if;
    update public.bookings set status = 'CANCELLED', cancelled_at = v_now, version = version + 1 where id = v_booking.id;
    v_result := jsonb_build_object('ok', true, 'booking', public.rd_booking_json(v_booking.id));
    v_event_type := 'BOOKING_CANCELLED';

  elsif p_operation = 'save_display_profile' then
    if coalesce(
      nullif(auth.jwt() ->> 'role', ''),
      nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''),
      auth.role()
    ) <> 'service_role' then
      perform rd_internal.require_rd_admin();
    end if;

    v_profile_id := coalesce(nullif(btrim(p_payload->>'id'), ''), 'default');
    v_layout_mode := lower(coalesce(nullif(btrim(p_payload->>'layoutMode'), ''), 'board'));
    if v_layout_mode = 'spotlight' then
      v_layout_mode := 'compact';
    end if;
    if v_layout_mode not in ('board', 'compact', 'focus', 'smart') then
      v_layout_mode := 'board';
    end if;

    insert into public.display_profiles (id, name, selected_station_ids, show_upcoming, layout_mode)
    values (
      v_profile_id,
      coalesce(nullif(btrim(p_payload->>'name'), ''), 'Main Reception Display'),
      coalesce(array(select jsonb_array_elements_text(coalesce(p_payload->'selectedStationIds', '[]'::jsonb))), '{}'::text[]),
      coalesce((p_payload->>'showUpcoming')::boolean, false),
      v_layout_mode
    )
    on conflict (id) do update set
      name = excluded.name,
      selected_station_ids = excluded.selected_station_ids,
      show_upcoming = excluded.show_upcoming,
      layout_mode = excluded.layout_mode,
      updated_at = now();

    select jsonb_build_object(
      'id', id,
      'name', name,
      'selectedStationIds', selected_station_ids,
      'showUpcoming', show_upcoming,
      'layoutMode', layout_mode,
      'updatedAt', updated_at
    )
    into v_result
    from public.display_profiles
    where id = v_profile_id;

    v_result := jsonb_build_object('ok', true, 'displayProfile', v_result);
    v_event_type := 'DISPLAY_PROFILE_UPDATED';

  else
    raise exception 'Unsupported operation %.', p_operation;
  end if;

  v_entity_type := case
    when p_operation like '%session%' or p_operation in ('change_player_count', 'change_players') then 'SESSION'
    when p_operation = 'save_display_profile' then 'DISPLAY'
    else 'BOOKING'
  end;
  v_entity_id := coalesce(
    v_session_id,
    v_booking_id,
    nullif(p_payload->>'sessionId', ''),
    nullif(p_payload->>'bookingId', ''),
    v_profile_id,
    'default'
  );

  perform public.rd_record_mutation_result(
    v_mutation_id,
    v_entity_type,
    v_entity_id,
    p_operation,
    p_payload,
    v_result,
    v_actor,
    p_client_timestamp
  );

  if v_event_type is not null then
    insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
    values (
      'evt_' || replace(gen_random_uuid()::text, '-', ''),
      v_mutation_id,
      v_entity_type,
      v_entity_id,
      v_event_type,
      v_result,
      v_actor
    )
    on conflict do nothing;
  end if;

  return v_result;
end;
$function$;

revoke all on function public.rd_apply_mutation_core(text, jsonb, text, timestamptz) from public, anon, authenticated;
grant execute on function public.rd_apply_mutation_core(text, jsonb, text, timestamptz) to service_role;

create or replace function public.rd_require_food_menu_firebase_account()
returns text
language plpgsql
stable
security definer
set search_path = ''
as $fn$
begin
  return rd_internal.require_rd_admin();
end;
$fn$;

revoke all on function public.rd_require_food_menu_firebase_account() from public, anon, authenticated;
grant execute on function public.rd_require_food_menu_firebase_account() to service_role;

notify pgrst, 'reload schema';

commit;
