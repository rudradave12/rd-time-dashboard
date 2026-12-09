-- Public TV payload minimization.
--
-- The TV must receive only the fields required to render a live timer board.
-- This replacement deliberately removes even generic customer-name placeholders
-- and all internal booking/group identifiers from the anonymous response.

begin;

create or replace function public.get_public_display()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'profile', coalesce((
      select jsonb_build_object(
        'id', p.id,
        'selectedStationIds', p.selected_station_ids,
        'showUpcoming', false,
        'layoutMode', p.layout_mode,
        'updatedAt', p.updated_at
      )
      from public.display_profiles p
      where p.id = 'default'
    ), '{}'::jsonb),
    'sessions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'stationId', s.station_id,
        'stationName', st.name,
        'stationLabel', st.label,
        'setupTitle', s.setup_title,
        'platform', s.platform,
        'playerCount', s.player_count,
        'actualStartTime', s.actual_start_time,
        'startTime', s.actual_start_time,
        'endTime', coalesce(s.end_time::text, ''),
        'plannedDurationMinutes', s.planned_duration_minutes,
        'durationMinutes', s.planned_duration_minutes,
        'mode', s.mode,
        'currentEndTime', coalesce(s.current_end_time::text, ''),
        'isPaused', s.is_paused,
        'currentPauseStart', s.current_pause_start,
        'totalPauseSeconds', s.total_pause_seconds,
        'status', s.status,
        'isAdvanceBooking', (s.booking_id is not null),
        'startMethod', s.start_method
      ) order by s.actual_start_time asc, s.station_id asc)
      from public.sessions s
      join public.stations st on st.id = s.station_id
      where s.status in ('active', 'paused')
    ), '[]'::jsonb)
  );
$$;

revoke all on function public.get_public_display() from public;
grant execute on function public.get_public_display() to anon, authenticated;

commit;
