begin;

-- ==============================================================================
-- RD TIME DASHBOARD — PHASE 3: HISTORY INTEGRITY & AUTO-END AUDIT REMEDIATION
-- Safe, additive migration:
--   1. Indexes for effective History timestamp range scans (past 1,000/2,000+ rows)
--   2. Unique partial index preventing duplicate SESSION_ENDED operational events
--   3. rd_get_history_data(jsonb) & rd_get_history_detail(text) server-side RPCs
--   4. Idempotent SESSION_ENDED & duplicate-receipt guard in
--      rd_auto_end_midnight_sessions() and rd_apply_mutation_core()
-- Preserves all existing historical rows, live sessions, token numbers,
-- booking food/payment behavior, Session Billing, and printer configuration.
-- ==============================================================================

create index if not exists idx_sessions_history_effective_ts
  on public.sessions ((coalesce(final_end_time, completed_at, updated_at, actual_start_time, created_at)) desc, id desc)
  where status in ('completed', 'cancelled');

create index if not exists idx_sessions_history_business_date
  on public.sessions (business_date desc, completed_at desc nulls last, id desc)
  where status in ('completed', 'cancelled');

create index if not exists idx_bookings_cancelled_effective_ts
  on public.bookings ((coalesce(cancelled_at, updated_at, created_at, scheduled_start_time)) desc, id desc)
  where status = 'CANCELLED';

create index if not exists idx_bookings_history_cancelled_date
  on public.bookings (business_date desc, updated_at desc, id desc)
  where status = 'CANCELLED';

create unique index if not exists idx_operational_events_unique_session_ended
  on public.operational_events (entity_id)
  where event_type = 'SESSION_ENDED';

-- ==============================================================================
-- Server-side, Asia/Kolkata date-bounded, grouped History RPC
-- Avoids PostgREST default 1,000-row truncation, avoids >37KB GET .in() URLs,
-- computes summary KPIs across the full filtered dataset, never splits multi-
-- setup groups across pages, and hydrates extensions/playerChanges/pauses/transfers.
-- ==============================================================================
create or replace function public.rd_get_history_data(p_params jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
security definer
set search_path = 'public'
as $function$
declare
  v_params jsonb := coalesce(p_params, '{}'::jsonb);
  v_date_range text := lower(coalesce(nullif(btrim(v_params->>'dateRange'), ''), 'today'));
  v_start_date_text text := nullif(btrim(v_params->>'startDate'), '');
  v_end_date_text text := nullif(btrim(v_params->>'endDate'), '');
  v_station_id text := nullif(btrim(v_params->>'stationId'), '');
  v_mode text := upper(coalesce(nullif(btrim(v_params->>'mode'), ''), 'ALL'));
  v_status text := upper(coalesce(nullif(btrim(v_params->>'status'), ''), 'ALL'));
  v_raw_search text := btrim(coalesce(v_params->>'customer', ''));
  v_escaped_search text;
  v_search_pattern text := null;
  v_page integer := greatest(1, coalesce(nullif(v_params->>'page', '')::integer, 1));
  v_limit integer := greatest(1, least(200, coalesce(nullif(v_params->>'limit', '')::integer, 10)));
  v_today_ist date := (now() at time zone 'Asia/Kolkata')::date;
  v_win_start_date date := null;
  v_win_end_date date := null;
  v_win_start timestamptz := null;
  v_win_end_excl timestamptz := null;
  v_offset integer;
  v_result jsonb;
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

  if v_station_id is not null and upper(v_station_id) = 'ALL' then
    v_station_id := null;
  end if;

  if v_start_date_text is not null and v_start_date_text !~ '^\d{4}-\d{2}-\d{2}$' then
    raise exception 'Invalid startDate format. Expected YYYY-MM-DD.' using errcode = '22023';
  end if;
  if v_end_date_text is not null and v_end_date_text !~ '^\d{4}-\d{2}-\d{2}$' then
    raise exception 'Invalid endDate format. Expected YYYY-MM-DD.' using errcode = '22023';
  end if;

  if v_start_date_text is not null or v_end_date_text is not null then
    v_win_start_date := case when v_start_date_text is not null then v_start_date_text::date else null end;
    v_win_end_date := case when v_end_date_text is not null then v_end_date_text::date else null end;
  elsif v_date_range = 'today' then
    v_win_start_date := v_today_ist;
    v_win_end_date := v_today_ist;
  elsif v_date_range = 'yesterday' then
    v_win_start_date := v_today_ist - 1;
    v_win_end_date := v_today_ist - 1;
  elsif v_date_range = 'last7days' then
    v_win_start_date := v_today_ist - 6;
    v_win_end_date := v_today_ist;
  elsif v_date_range = 'thismonth' then
    v_win_start_date := date_trunc('month', v_today_ist)::date;
    v_win_end_date := (date_trunc('month', v_today_ist) + interval '1 month - 1 day')::date;
  elsif v_date_range = 'custom' then
    v_win_start_date := null;
    v_win_end_date := null;
  else
    v_win_start_date := v_today_ist;
    v_win_end_date := v_today_ist;
  end if;

  if v_win_start_date is not null then
    v_win_start := (v_win_start_date::timestamp at time zone 'Asia/Kolkata');
  end if;
  if v_win_end_date is not null then
    v_win_end_excl := ((v_win_end_date + 1)::timestamp at time zone 'Asia/Kolkata');
  end if;

  if v_raw_search <> '' then
    v_escaped_search := replace(replace(replace(v_raw_search, '\', '\\'), '%', '\%'), '_', '\_');
    v_search_pattern := '%' || v_escaped_search || '%';
  end if;

  v_offset := (v_page - 1) * v_limit;

  with raw_records as (
    select
      s.id as rec_id,
      s.id as session_id,
      s.booking_id,
      s.group_id,
      coalesce(nullif(btrim(bg.name), ''), s.customer_name) as group_name_candidate,
      coalesce(nullif(btrim(s.group_id), ''), s.id) as group_key,
      s.station_id,
      coalesce(st.name, s.station_id) as station_name,
      st.label as station_label,
      s.setup_type_id,
      s.setup_title,
      s.platform,
      coalesce(st.category, '') as category,
      coalesce(s.tier, st.tier) as tier,
      coalesce(nullif(btrim(s.customer_name), ''), 'Customer') as customer_name,
      s.customer_phone,
      greatest(1, coalesce(s.player_count, 1)) as player_count,
      greatest(1, coalesce(s.initial_player_count, s.player_count, 1)) as initial_player_count,
      coalesce(s.actual_start_time, s.start_time, s.created_at) as actual_start_time,
      coalesce(s.start_time, s.actual_start_time, s.created_at) as start_time,
      coalesce(s.final_end_time, s.current_end_time, s.completed_at, s.updated_at, s.actual_start_time, s.created_at) as end_time,
      coalesce(s.planned_duration_minutes, 0) as planned_duration_minutes,
      coalesce(s.planned_duration_minutes, 0) as duration_minutes,
      coalesce(s.mode, 'FIXED') as mode,
      null::timestamptz as scheduled_start_time,
      null::timestamptz as scheduled_end_time,
      coalesce(s.final_end_time, s.current_end_time, s.completed_at, s.updated_at, s.actual_start_time, s.created_at) as final_end_time,
      coalesce(s.start_method, 'MANUAL') as start_method,
      greatest(
        0,
        round(
          extract(
            epoch from (
              coalesce(s.final_end_time, s.current_end_time, s.completed_at, s.updated_at, s.actual_start_time, s.created_at)
              - coalesce(s.actual_start_time, s.start_time, s.created_at)
            )
          )
        )::integer - coalesce(s.total_pause_seconds, 0)
      ) as total_played_seconds,
      coalesce(s.total_pause_seconds, 0) as total_pause_seconds,
      case when lower(s.status) = 'cancelled' then 'CANCELLED' else 'COMPLETED' end as status,
      s.token_number,
      s.token_display,
      s.business_date::text as business_date,
      coalesce(s.final_end_time, s.completed_at, s.updated_at, s.actual_start_time, s.created_at) as eff_ts,
      true as is_session
    from public.sessions s
    left join public.stations st on st.id = s.station_id
    left join public.booking_groups bg on bg.id = s.group_id
    where s.status in ('completed', 'cancelled')
      and (
        v_win_start is null
        or coalesce(s.final_end_time, s.completed_at, s.updated_at, s.actual_start_time, s.created_at) >= v_win_start
      )
      and (
        v_win_end_excl is null
        or coalesce(s.final_end_time, s.completed_at, s.updated_at, s.actual_start_time, s.created_at) < v_win_end_excl
      )

    union all

    select
      ('booking-' || b.id) as rec_id,
      ''::text as session_id,
      b.id as booking_id,
      b.group_id,
      coalesce(nullif(btrim(b.group_name), ''), nullif(btrim(bg.name), ''), b.customer_name) as group_name_candidate,
      coalesce(nullif(btrim(b.group_id), ''), 'booking-' || b.id) as group_key,
      b.station_id,
      coalesce(st.name, b.station_id) as station_name,
      st.label as station_label,
      b.setup_type_id,
      b.setup_title,
      b.platform,
      coalesce(st.category, '') as category,
      coalesce(b.tier, st.tier) as tier,
      coalesce(nullif(btrim(b.customer_name), ''), 'Customer') as customer_name,
      b.customer_phone,
      greatest(1, coalesce(b.player_count, 1)) as player_count,
      greatest(1, coalesce(b.player_count, 1)) as initial_player_count,
      coalesce(b.actual_start_time, b.scheduled_start_time, b.created_at) as actual_start_time,
      coalesce(b.scheduled_start_time, b.created_at) as start_time,
      coalesce(b.scheduled_end_time, b.cancelled_at, b.updated_at, b.created_at) as end_time,
      coalesce(b.duration_minutes, 0) as planned_duration_minutes,
      coalesce(b.duration_minutes, 0) as duration_minutes,
      coalesce(b.mode, 'FIXED') as mode,
      b.scheduled_start_time,
      b.scheduled_end_time,
      coalesce(b.cancelled_at, b.updated_at, b.created_at) as final_end_time,
      coalesce(b.start_method, 'MANUAL') as start_method,
      0 as total_played_seconds,
      0 as total_pause_seconds,
      'CANCELLED'::text as status,
      b.token_number,
      b.token_display,
      b.business_date::text as business_date,
      coalesce(b.cancelled_at, b.updated_at, b.created_at, b.scheduled_start_time) as eff_ts,
      false as is_session
    from public.bookings b
    left join public.stations st on st.id = b.station_id
    left join public.booking_groups bg on bg.id = b.group_id
    where b.status = 'CANCELLED'
      and not exists (
        select 1
        from public.sessions sx
        where sx.id = b.session_id
          and sx.status in ('completed', 'cancelled')
      )
      and (
        v_win_start is null
        or coalesce(b.cancelled_at, b.updated_at, b.created_at, b.scheduled_start_time) >= v_win_start
      )
      and (
        v_win_end_excl is null
        or coalesce(b.cancelled_at, b.updated_at, b.created_at, b.scheduled_start_time) < v_win_end_excl
      )
  ),
  filtered_records as (
    select r.*
    from raw_records r
    where (v_station_id is null or r.station_id = v_station_id)
      and (v_mode = 'ALL' or upper(r.mode) = v_mode)
      and (v_status = 'ALL' or r.status = v_status)
      and (
        v_search_pattern is null
        or r.customer_name ilike v_search_pattern escape '\'
        or coalesce(r.customer_phone, '') ilike v_search_pattern escape '\'
        or coalesce(r.token_display, '') ilike v_search_pattern escape '\'
        or (
          r.token_number is not null
          and (
            r.token_number::text ilike v_search_pattern escape '\'
            or ('#' || lpad(r.token_number::text, 3, '0')) ilike v_search_pattern escape '\'
          )
        )
        or coalesce(r.group_id, '') ilike v_search_pattern escape '\'
        or coalesce(r.group_name_candidate, '') ilike v_search_pattern escape '\'
      )
  ),
  summary_totals as (
    select
      count(*)::integer as total_sessions,
      count(*) filter (where status = 'COMPLETED')::integer as completed_count,
      count(*) filter (where status = 'CANCELLED')::integer as cancelled_count
    from filtered_records
  ),
  grouped_meta as (
    select
      f.group_key,
      max(f.eff_ts) as group_sort_ts,
      count(*)::integer as total_setups,
      sum(f.player_count)::integer as total_players,
      case when bool_or(f.status = 'COMPLETED') then 'COMPLETED' else 'CANCELLED' end as group_status,
      (array_agg(f.group_id order by f.eff_ts desc, f.rec_id desc))[1] as group_id,
      (array_agg(f.customer_name order by f.eff_ts desc, f.rec_id desc))[1] as group_name,
      (array_agg(f.customer_phone order by f.eff_ts desc, f.rec_id desc))[1] as customer_phone,
      (array_agg(f.token_number order by f.eff_ts desc, f.rec_id desc))[1] as token_number,
      (array_agg(f.token_display order by f.eff_ts desc, f.rec_id desc))[1] as token_display,
      (array_agg(f.business_date order by f.eff_ts desc, f.rec_id desc))[1] as business_date,
      to_char(((max(f.eff_ts)) at time zone 'Asia/Kolkata')::date, 'YYYY-MM-DD') as group_date_str
    from filtered_records f
    group by f.group_key
  ),
  total_groups_count as (
    select count(*)::integer as total_groups from grouped_meta
  ),
  paged_groups_meta as (
    select gm.*
    from grouped_meta gm
    order by gm.group_sort_ts desc, gm.group_key desc
    limit v_limit
    offset v_offset
  ),
  paged_hydrated_records as (
    select
      f.group_key,
      f.rec_id,
      f.eff_ts,
      jsonb_strip_nulls(
        jsonb_build_object(
          'id', f.rec_id,
          'sessionId', f.session_id,
          'bookingId', f.booking_id,
          'groupId', f.group_id,
          'stationId', f.station_id,
          'stationName', f.station_name,
          'stationLabel', f.station_label,
          'setupTypeId', f.setup_type_id,
          'setupTitle', f.setup_title,
          'platform', f.platform,
          'category', f.category,
          'tier', f.tier,
          'customerName', f.customer_name,
          'customerPhone', f.customer_phone,
          'playerCount', f.player_count,
          'initialPlayerCount', f.initial_player_count,
          'actualStartTime', f.actual_start_time,
          'startTime', f.start_time,
          'endTime', f.end_time,
          'plannedDurationMinutes', f.planned_duration_minutes,
          'durationMinutes', f.duration_minutes,
          'mode', f.mode,
          'scheduledStartTime', f.scheduled_start_time,
          'scheduledEndTime', f.scheduled_end_time,
          'finalEndTime', f.final_end_time,
          'startMethod', f.start_method,
          'totalPlayedSeconds', f.total_played_seconds,
          'totalPauseSeconds', f.total_pause_seconds,
          'status', f.status,
          'tokenNumber', f.token_number,
          'tokenDisplay', f.token_display,
          'businessDate', f.business_date,
          'completedAt', f.eff_ts,
          'extensions', case when f.is_session then coalesce((
            select jsonb_agg(jsonb_build_object(
              'id', e.id,
              'sessionId', e.session_id,
              'addedMinutes', e.added_minutes,
              'createdAt', e.created_at
            ) order by e.created_at asc, e.id asc)
            from public.session_extensions e
            where e.session_id = f.session_id
          ), '[]'::jsonb) else '[]'::jsonb end,
          'playerChanges', case when f.is_session then coalesce((
            select jsonb_agg(jsonb_build_object(
              'id', c.id,
              'sessionId', c.session_id,
              'delta', c.delta,
              'newPlayerCount', c.new_player_count,
              'timestamp', c.changed_at,
              'createdAt', c.created_at
            ) order by c.changed_at asc, c.id asc)
            from public.session_player_changes c
            where c.session_id = f.session_id
          ), '[]'::jsonb) else '[]'::jsonb end,
          'pauseIntervals', case when f.is_session then coalesce((
            select jsonb_agg(jsonb_build_object(
              'id', p.id,
              'sessionId', p.session_id,
              'pausedAt', p.paused_at,
              'resumedAt', p.resumed_at,
              'durationSeconds', p.duration_seconds,
              'createdAt', p.created_at
            ) order by p.paused_at asc, p.id asc)
            from public.session_pause_intervals p
            where p.session_id = f.session_id
          ), '[]'::jsonb) else '[]'::jsonb end,
          'transfers', case when f.is_session then coalesce((
            select jsonb_agg(jsonb_build_object(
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
            ) order by t.transferred_at asc, t.id asc)
            from public.session_transfers t
            where t.session_id = f.session_id
          ), '[]'::jsonb) else '[]'::jsonb end,
          'sessionBill', case when f.is_session then (
            select public.rd_session_bill_json(sb.id)
            from public.session_bills sb
            where sb.session_id = f.session_id
            limit 1
          ) else null end,
          'pendingFoodBill', case when f.is_session then (
            select public.rd_session_pending_food_bill_json(sp.id)
            from public.session_pending_food_bills sp
            where sp.session_id = f.session_id
            limit 1
          ) else null end,
          'hasUnbilledFood', case when f.is_session and f.status = 'COMPLETED' then (
            not exists (select 1 from public.session_bills sb where sb.session_id = f.session_id)
            and public.rd_session_has_unbilled_food(f.session_id)
          ) else false end
        )
      ) as record_json
    from paged_groups_meta pgm
    join filtered_records f on f.group_key = pgm.group_key
  ),
  assembled_groups as (
    select
      pgm.group_key,
      pgm.group_sort_ts,
      jsonb_strip_nulls(
        jsonb_build_object(
          'id', pgm.group_key,
          'groupId', pgm.group_id,
          'groupName', pgm.group_name,
          'customerPhone', pgm.customer_phone,
          'date', pgm.group_date_str,
          'totalSetups', pgm.total_setups,
          'totalPlayers', pgm.total_players,
          'status', pgm.group_status,
          'tokenNumber', pgm.token_number,
          'tokenDisplay', pgm.token_display,
          'businessDate', pgm.business_date,
          'completedAt', pgm.group_sort_ts,
          'records', coalesce((
            select jsonb_agg(phr.record_json order by phr.eff_ts desc, phr.rec_id desc)
            from paged_hydrated_records phr
            where phr.group_key = pgm.group_key
          ), '[]'::jsonb)
        )
      ) as group_json
    from paged_groups_meta pgm
  )
  select jsonb_build_object(
    'groups', coalesce((
      select jsonb_agg(ag.group_json order by ag.group_sort_ts desc, ag.group_key desc)
      from assembled_groups ag
    ), '[]'::jsonb),
    'records', coalesce((
      select jsonb_agg(phr.record_json order by pgm.group_sort_ts desc, pgm.group_key desc, phr.eff_ts desc, phr.rec_id desc)
      from paged_groups_meta pgm
      join paged_hydrated_records phr on phr.group_key = pgm.group_key
    ), '[]'::jsonb),
    'total', tg.total_groups,
    'page', v_page,
    'limit', v_limit,
    'totalPages', greatest(1, ceil(tg.total_groups::numeric / v_limit::numeric)::integer),
    'summary', jsonb_build_object(
      'totalSessions', st.total_sessions,
      'completedCount', st.completed_count,
      'cancelledCount', st.cancelled_count
    ),
    'dateWindow', jsonb_build_object(
      'dateRange', v_date_range,
      'startDate', case when v_win_start_date is not null then to_char(v_win_start_date, 'YYYY-MM-DD') else null end,
      'endDate', case when v_win_end_date is not null then to_char(v_win_end_date, 'YYYY-MM-DD') else null end
    ),
    'serverTime', now()
  )
  into v_result
  from summary_totals st
  cross join total_groups_count tg;

  return v_result;
end;
$function$;

create or replace function public.rd_get_history_detail(p_id text)
returns jsonb
language plpgsql
security definer
set search_path = 'public'
as $function$
declare
  v_id text := nullif(btrim(coalesce(p_id, '')), '');
  v_session_id text := null;
  v_booking_id text := null;
  v_result jsonb := null;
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

  if v_id is null then
    return null;
  end if;

  select s.id into v_session_id
  from public.sessions s
  where s.status in ('completed', 'cancelled')
    and (s.id = v_id or s.booking_id = v_id)
  limit 1;

  if v_session_id is not null then
    select jsonb_strip_nulls(
      jsonb_build_object(
        'id', s.id,
        'sessionId', s.id,
        'bookingId', s.booking_id,
        'groupId', s.group_id,
        'stationId', s.station_id,
        'stationName', coalesce(st.name, s.station_id),
        'stationLabel', st.label,
        'setupTypeId', s.setup_type_id,
        'setupTitle', s.setup_title,
        'platform', s.platform,
        'category', coalesce(st.category, ''),
        'tier', coalesce(s.tier, st.tier),
        'customerName', coalesce(nullif(btrim(s.customer_name), ''), 'Customer'),
        'customerPhone', s.customer_phone,
        'playerCount', greatest(1, coalesce(s.player_count, 1)),
        'initialPlayerCount', greatest(1, coalesce(s.initial_player_count, s.player_count, 1)),
        'actualStartTime', coalesce(s.actual_start_time, s.start_time, s.created_at),
        'startTime', coalesce(s.start_time, s.actual_start_time, s.created_at),
        'endTime', coalesce(s.final_end_time, s.current_end_time, s.completed_at, s.updated_at, s.actual_start_time, s.created_at),
        'plannedDurationMinutes', coalesce(s.planned_duration_minutes, 0),
        'durationMinutes', coalesce(s.planned_duration_minutes, 0),
        'mode', coalesce(s.mode, 'FIXED'),
        'finalEndTime', coalesce(s.final_end_time, s.current_end_time, s.completed_at, s.updated_at, s.actual_start_time, s.created_at),
        'startMethod', coalesce(s.start_method, 'MANUAL'),
        'totalPlayedSeconds', greatest(
          0,
          round(
            extract(
              epoch from (
                coalesce(s.final_end_time, s.current_end_time, s.completed_at, s.updated_at, s.actual_start_time, s.created_at)
                - coalesce(s.actual_start_time, s.start_time, s.created_at)
              )
            )
          )::integer - coalesce(s.total_pause_seconds, 0)
        ),
        'totalPauseSeconds', coalesce(s.total_pause_seconds, 0),
        'status', case when lower(s.status) = 'cancelled' then 'CANCELLED' else 'COMPLETED' end,
        'tokenNumber', s.token_number,
        'tokenDisplay', s.token_display,
        'businessDate', s.business_date::text,
        'completedAt', coalesce(s.final_end_time, s.completed_at, s.updated_at, s.actual_start_time, s.created_at),
        'extensions', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', e.id, 'sessionId', e.session_id, 'addedMinutes', e.added_minutes, 'createdAt', e.created_at
          ) order by e.created_at asc, e.id asc)
          from public.session_extensions e where e.session_id = s.id
        ), '[]'::jsonb),
        'playerChanges', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', c.id, 'sessionId', c.session_id, 'delta', c.delta, 'newPlayerCount', c.new_player_count, 'timestamp', c.changed_at, 'createdAt', c.created_at
          ) order by c.changed_at asc, c.id asc)
          from public.session_player_changes c where c.session_id = s.id
        ), '[]'::jsonb),
        'pauseIntervals', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', p.id, 'sessionId', p.session_id, 'pausedAt', p.paused_at, 'resumedAt', p.resumed_at, 'durationSeconds', p.duration_seconds, 'createdAt', p.created_at
          ) order by p.paused_at asc, p.id asc)
          from public.session_pause_intervals p where p.session_id = s.id
        ), '[]'::jsonb),
        'transfers', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', t.id, 'sessionId', t.session_id, 'fromStationId', t.from_station_id, 'fromStationName', t.from_station_name,
            'toStationId', t.to_station_id, 'toStationName', t.to_station_name, 'reason', t.reason,
            'markSourceOutOfService', t.mark_source_out_of_service, 'transferredAt', t.transferred_at, 'createdAt', t.created_at
          ) order by t.transferred_at asc, t.id asc)
          from public.session_transfers t where t.session_id = s.id
        ), '[]'::jsonb),
        'sessionBill', (
          select public.rd_session_bill_json(sb.id)
          from public.session_bills sb
          where sb.session_id = s.id
          limit 1
        ),
        'pendingFoodBill', (
          select public.rd_session_pending_food_bill_json(sp.id)
          from public.session_pending_food_bills sp
          where sp.session_id = s.id
          limit 1
        ),
        'hasUnbilledFood', (
          s.status = 'completed'
          and not exists (select 1 from public.session_bills sb where sb.session_id = s.id)
          and public.rd_session_has_unbilled_food(s.id)
        )
      )
    )
    into v_result
    from public.sessions s
    left join public.stations st on st.id = s.station_id
    where s.id = v_session_id;

    return v_result;
  end if;

  v_booking_id := case when v_id like 'booking-%' then substr(v_id, 9) else v_id end;
  select jsonb_strip_nulls(
    jsonb_build_object(
      'id', 'booking-' || b.id,
      'sessionId', ''::text,
      'bookingId', b.id,
      'groupId', b.group_id,
      'stationId', b.station_id,
      'stationName', coalesce(st.name, b.station_id),
      'stationLabel', st.label,
      'setupTypeId', b.setup_type_id,
      'setupTitle', b.setup_title,
      'platform', b.platform,
      'category', coalesce(st.category, ''),
      'tier', coalesce(b.tier, st.tier),
      'customerName', coalesce(nullif(btrim(b.customer_name), ''), 'Customer'),
      'customerPhone', b.customer_phone,
      'playerCount', greatest(1, coalesce(b.player_count, 1)),
      'initialPlayerCount', greatest(1, coalesce(b.player_count, 1)),
      'actualStartTime', coalesce(b.actual_start_time, b.scheduled_start_time, b.created_at),
      'startTime', coalesce(b.scheduled_start_time, b.created_at),
      'endTime', coalesce(b.scheduled_end_time, b.cancelled_at, b.updated_at, b.created_at),
      'plannedDurationMinutes', coalesce(b.duration_minutes, 0),
      'durationMinutes', coalesce(b.duration_minutes, 0),
      'mode', coalesce(b.mode, 'FIXED'),
      'scheduledStartTime', b.scheduled_start_time,
      'scheduledEndTime', b.scheduled_end_time,
      'finalEndTime', coalesce(b.cancelled_at, b.updated_at, b.created_at),
      'startMethod', coalesce(b.start_method, 'MANUAL'),
      'totalPlayedSeconds', 0,
      'totalPauseSeconds', 0,
      'status', 'CANCELLED',
      'tokenNumber', b.token_number,
      'tokenDisplay', b.token_display,
      'businessDate', b.business_date::text,
      'completedAt', coalesce(b.cancelled_at, b.updated_at, b.created_at, b.scheduled_start_time),
      'extensions', '[]'::jsonb,
      'playerChanges', '[]'::jsonb,
      'pauseIntervals', '[]'::jsonb,
      'transfers', '[]'::jsonb
    )
  )
  into v_result
  from public.bookings b
  left join public.stations st on st.id = b.station_id
  where b.id = v_booking_id
    and b.status = 'CANCELLED';

  return v_result;
end;
$function$;

-- ==============================================================================
-- Auto-end audit safety:
--   Emit exactly one idempotent SESSION_ENDED operational event and one
--   deterministic end_session receipt when sessions auto-close at +10m grace
--   or 11:30 PM boundary. Works under pg_cron (postgres), service_role, or staff.
-- ==============================================================================
create or replace function public.rd_auto_end_midnight_sessions()
returns integer
language plpgsql
security definer
set search_path = 'public'
as $function$
DECLARE
  v_session RECORD;
  v_now TIMESTAMPTZ := now();
  v_session_close TIMESTAMPTZ;
  v_effective_end TIMESTAMPTZ;
  v_auto_end_limit TIMESTAMPTZ;
  v_pause_end TIMESTAMPTZ;
  v_pause_seconds INTEGER := 0;
  v_ended_count INTEGER := 0;
  v_closed_at TIMESTAMPTZ;
  v_closure_reason TEXT;
  v_auto_mut_id TEXT;
  v_auto_evt_id TEXT;
  v_auto_session_json JSONB;
  v_auto_payload JSONB;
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

  PERFORM set_config('rd_session_bill.closure_mode', 'AUTO_EXPIRED', true);

  FOR v_session IN
    SELECT
      s.id,
      s.station_id,
      COALESCE(st.name, s.station_id) AS station_name,
      st.label AS station_label,
      s.setup_type_id,
      s.setup_title,
      s.platform,
      s.player_count,
      s.initial_player_count,
      s.start_time,
      s.actual_start_time,
      s.current_end_time,
      s.end_time,
      s.mode,
      s.planned_duration_minutes,
      s.customer_name,
      s.customer_phone,
      s.booking_id,
      s.group_id,
      s.start_method,
      s.token_number,
      s.token_display,
      s.business_date,
      s.is_paused,
      s.current_pause_start,
      s.total_pause_seconds,
      s.version,
      s.created_at
    FROM public.sessions s
    LEFT JOIN public.stations st ON st.id = s.station_id
    WHERE s.status IN ('active', 'paused')
    FOR UPDATE OF s
  LOOP
    v_closed_at := NULL;
    v_closure_reason := NULL;

    -- 11:30 PM Hard Close for the operating day of the session
    v_session_close := (((v_session.actual_start_time AT TIME ZONE 'Asia/Kolkata')::date)::timestamp + time '23:30') AT TIME ZONE 'Asia/Kolkata';

    IF v_now >= v_session_close THEN
      v_closed_at := v_session_close;
      v_closure_reason := 'CLOSING_BOUNDARY';
    ELSIF v_session.mode <> 'OPEN_TIMER' THEN
      IF v_session.booking_id IS NOT NULL AND v_session.actual_start_time < v_session.start_time THEN
        v_effective_end := v_session.actual_start_time + make_interval(mins => v_session.planned_duration_minutes);
      ELSE
        v_effective_end := COALESCE(v_session.current_end_time, v_session.end_time);
      END IF;

      IF v_effective_end IS NOT NULL THEN
        v_auto_end_limit := LEAST(v_effective_end + interval '10 minutes', v_session_close);
        IF v_now >= v_auto_end_limit THEN
          v_closed_at := v_auto_end_limit;
          v_closure_reason := 'GRACE_PERIOD_EXPIRED';
        END IF;
      END IF;
    END IF;

    IF v_closed_at IS NOT NULL THEN
      v_pause_seconds := 0;
      IF v_session.is_paused AND v_session.current_pause_start IS NOT NULL THEN
        v_pause_end := GREATEST(v_session.current_pause_start, v_closed_at);
        v_pause_seconds := GREATEST(0, ROUND(EXTRACT(EPOCH FROM (v_pause_end - v_session.current_pause_start)))::integer);
        UPDATE public.session_pause_intervals
        SET resumed_at = v_pause_end,
            duration_seconds = v_pause_seconds
        WHERE session_id = v_session.id AND resumed_at IS NULL;
      END IF;

      UPDATE public.sessions
      SET total_pause_seconds = COALESCE(total_pause_seconds, 0) + v_pause_seconds,
          status = 'completed',
          is_paused = FALSE,
          current_pause_start = NULL,
          final_end_time = v_closed_at,
          completed_at = v_closed_at,
          version = version + 1
      WHERE id = v_session.id;

      IF v_session.booking_id IS NOT NULL THEN
        UPDATE public.bookings
        SET status = 'COMPLETED',
            version = version + 1
        WHERE id = v_session.booking_id;
      END IF;

      PERFORM public.refresh_station_status(v_session.station_id);

      v_auto_mut_id := 'mut_autoend_' || v_session.id;
      v_auto_evt_id := 'evt_autoend_' || v_session.id;

      -- Build payload cleanly even when invoked from pg_cron (where request.jwt.claims is NULL)
      v_auto_session_json := NULL;
      IF auth.role() = 'service_role' OR public.is_rd_firebase_staff() THEN
        v_auto_session_json := public.rd_session_json(v_session.id);
      END IF;
      IF v_auto_session_json IS NULL THEN
        v_auto_session_json := jsonb_build_object(
          'id', v_session.id,
          'stationId', v_session.station_id,
          'stationName', v_session.station_name,
          'stationLabel', v_session.station_label,
          'setupTypeId', v_session.setup_type_id,
          'setupTitle', v_session.setup_title,
          'platform', v_session.platform,
          'playerCount', v_session.player_count,
          'initialPlayerCount', v_session.initial_player_count,
          'actualStartTime', v_session.actual_start_time,
          'startTime', v_session.start_time,
          'endTime', COALESCE(v_session.end_time::text, ''),
          'plannedDurationMinutes', v_session.planned_duration_minutes,
          'durationMinutes', v_session.planned_duration_minutes,
          'mode', v_session.mode,
          'currentEndTime', COALESCE(v_session.current_end_time::text, ''),
          'finalEndTime', v_closed_at,
          'completedAt', v_closed_at,
          'isPaused', FALSE,
          'currentPauseStart', NULL,
          'totalPauseSeconds', COALESCE(v_session.total_pause_seconds, 0) + v_pause_seconds,
          'status', 'completed',
          'customerName', v_session.customer_name,
          'customerPhone', v_session.customer_phone,
          'startMethod', v_session.start_method,
          'bookingId', v_session.booking_id,
          'groupId', v_session.group_id,
          'tokenNumber', v_session.token_number,
          'tokenDisplay', v_session.token_display,
          'businessDate', v_session.business_date::text,
          'version', v_session.version + 1,
          'createdAt', v_session.created_at,
          'updatedAt', v_now
        );
      END IF;

      v_auto_payload := jsonb_build_object(
        'ok', TRUE,
        'autoEnded', TRUE,
        'closureReason', v_closure_reason,
        'session', v_auto_session_json
      );

      PERFORM public.rd_record_mutation_result(
        v_auto_mut_id,
        'SESSION',
        v_session.id,
        'end_session',
        jsonb_build_object(
          'sessionId', v_session.id,
          'allowUnbilledFoodAutoClose', TRUE,
          'closureReason', v_closure_reason
        ),
        v_auto_payload,
        'system:auto_end',
        v_closed_at
      );

      INSERT INTO public.operational_events (
        id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid, occurred_at
      )
      VALUES (
        v_auto_evt_id,
        v_auto_mut_id,
        'SESSION',
        v_session.id,
        'SESSION_ENDED',
        v_auto_payload,
        'system:auto_end',
        v_closed_at
      )
      ON CONFLICT DO NOTHING;

      v_ended_count := v_ended_count + 1;
    END IF;
  END LOOP;

  PERFORM set_config('rd_session_bill.closure_mode', '', true);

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
EXCEPTION
  WHEN OTHERS THEN
    PERFORM set_config('rd_session_bill.closure_mode', '', true);
    RAISE;
END;
$function$;

-- ==============================================================================
-- Harden end_session in rd_apply_mutation_core:
--   - Reject invalid/stale expectedVersion while active/paused
--   - Return alreadyCompleted without recording duplicate mutation_receipts
--     when already closed by auto-end or a concurrent tab/staff request
--   - Ensure SESSION_ENDED insert is ON CONFLICT DO NOTHING
-- All other operations remain verbatim identical to current production logic.
-- ==============================================================================
create or replace function public.rd_apply_mutation_core(
  p_operation text,
  p_payload jsonb default '{}'::jsonb,
  p_mutation_id text default null::text,
  p_client_timestamp timestamptz default null::timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = 'public'
as $function$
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
    if v_duration < 60 or v_duration > 300 or mod(v_duration, 30) <> 0 then
      raise exception 'Booking duration must be between 60 minutes and 5 hours in 30-minute increments.';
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

    v_end := v_start + make_interval(mins => v_duration);
    v_close := (((v_start at time zone 'Asia/Kolkata')::date)::timestamp + time '23:30') at time zone 'Asia/Kolkata';
    if v_start < (((v_start at time zone 'Asia/Kolkata')::date)::timestamp + time '10:00') at time zone 'Asia/Kolkata' or v_end > v_close then
      raise exception 'Booking must fit within 10:00 AM to 11:30 PM operating hours.';
    end if;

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

    select * into v_other_booking from public.bookings
    where station_id = v_station.id
      and status in ('SCHEDULED', 'READY', 'ACTIVE')
      and scheduled_start_time < (v_end + interval '1 minute')
      and scheduled_end_time > (v_start - interval '1 minute')
    order by scheduled_start_time asc limit 1;

    if found and not coalesce((p_payload->>'allowConflict')::boolean, false) then
      v_conflict := public.rd_conflict_json(v_station.id, 'BOOKING_VS_BOOKING',
        jsonb_build_object('id', 'pending', 'type', 'BOOKING', 'name', coalesce(nullif(p_payload->>'customerName', ''), 'Customer'), 'stationId', v_station.id, 'stationName', v_station.name, 'startTime', v_start, 'endTime', v_end, 'playerCount', v_player_count, 'status', 'SCHEDULED'),
        jsonb_build_object('id', v_other_booking.id, 'type', 'BOOKING', 'name', v_other_booking.customer_name, 'stationId', v_station.id, 'stationName', v_station.name, 'startTime', v_other_booking.scheduled_start_time, 'endTime', v_other_booking.scheduled_end_time, 'playerCount', v_other_booking.player_count, 'status', v_other_booking.status),
        greatest(0, floor(extract(epoch from least(v_end, v_other_booking.scheduled_end_time) - greatest(v_start, v_other_booking.scheduled_start_time)) / 60)::integer), 'Booking overlaps an existing reservation.');
      insert into public.sync_conflicts (entity_type, entity_id, conflict_type, local_payload, authoritative_payload) values ('BOOKING', null, 'BOOKING_VS_BOOKING', p_payload, public.rd_booking_json(v_other_booking.id));
      v_result := jsonb_build_object('ok', false, 'conflict', true, 'message', 'Booking overlaps an existing reservation.', 'conflictData', v_conflict);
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
    if v_duration < 60 or v_duration > 300 or mod(v_duration, 30) <> 0 then
      raise exception 'Booking duration must be between 60 minutes and 5 hours in 30-minute increments.';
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
        and scheduled_start_time < (v_end + interval '1 minute')
        and scheduled_end_time > (v_start - interval '1 minute')
      order by scheduled_start_time asc limit 1;

      if found and not coalesce((p_payload->>'allowConflict')::boolean, false) then
        v_conflict := public.rd_conflict_json(v_station.id, 'BOOKING_VS_BOOKING',
          jsonb_build_object('id', v_booking.id, 'type', 'BOOKING', 'name', coalesce(nullif(p_payload->>'customerName', ''), v_booking.customer_name), 'stationId', v_station.id, 'stationName', v_station.name, 'startTime', v_start, 'endTime', v_end, 'playerCount', v_player_count, 'status', v_booking.status),
          jsonb_build_object('id', v_other_booking.id, 'type', 'BOOKING', 'name', v_other_booking.customer_name, 'stationId', v_other_booking.station_id, 'stationName', v_station.name, 'startTime', v_other_booking.scheduled_start_time, 'endTime', v_other_booking.scheduled_end_time, 'playerCount', v_other_booking.player_count, 'status', v_other_booking.status),
          greatest(0, floor(extract(epoch from least(v_end, v_other_booking.scheduled_end_time) - greatest(v_start, v_other_booking.scheduled_start_time)) / 60)::integer), 'Booking overlaps an existing reservation.');
        insert into public.sync_conflicts (entity_type, entity_id, conflict_type, local_payload, authoritative_payload) values ('BOOKING', v_booking.id, 'BOOKING_VS_BOOKING', p_payload, public.rd_booking_json(v_other_booking.id));
        v_result := jsonb_build_object('ok', false, 'conflict', true, 'message', 'Booking overlaps an existing reservation.', 'conflictData', v_conflict);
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

-- ==============================================================================
-- Least-privilege execution grants matching production security architecture
-- ==============================================================================
revoke all on function public.rd_get_history_data(jsonb) from public, anon, authenticated;
grant execute on function public.rd_get_history_data(jsonb) to authenticated, service_role;

revoke all on function public.rd_get_history_detail(text) from public, anon, authenticated;
grant execute on function public.rd_get_history_detail(text) to authenticated, service_role;

revoke all on function public.rd_auto_end_midnight_sessions() from public, anon;
grant execute on function public.rd_auto_end_midnight_sessions() to authenticated, service_role;

revoke all on function public.rd_apply_mutation_core(text, jsonb, text, timestamptz) from public, anon, authenticated;
grant execute on function public.rd_apply_mutation_core(text, jsonb, text, timestamptz) to service_role;

notify pgrst, 'reload schema';

commit;
