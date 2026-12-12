-- ==============================================================================
-- RD TIME DASHBOARD — Time Management Setup Reconfiguration
-- Converts physical station `32-ps4-d` ('32 D PS4') -> '50 C PS5' (tv50_ps5, 50_ps5, max 2P)
-- while preserving `id = '32-ps4-d'` and leaving ALL historical sessions,
-- bookings, and independent POS Billing setups (`50-C` 50-inch PS4) untouched.
-- ==============================================================================

begin;

update public.stations
set setup_type_id = 'tv50_ps5',
    name = '50 C PS5',
    label = 'C',
    type = 'CONSOLE',
    category = '50_ps5',
    tier = null,
    updated_at = now()
where id = '32-ps4-d';

do $$
begin
  if not exists (
    select 1
    from public.stations
    where id = '32-ps4-d'
      and setup_type_id = 'tv50_ps5'
      and name = '50 C PS5'
      and label = 'C'
      and category = '50_ps5'
  ) then
    raise exception 'Station 32-ps4-d reconfiguration to 50 C PS5 did not apply as expected.';
  end if;
end $$;

commit;
