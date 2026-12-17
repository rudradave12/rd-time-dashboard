-- ==============================================================================
-- RD TIME DASHBOARD — Gaming Setup Inventory Correction (50-inch PS4 vs 50-inch PS5)
-- Registers `tv50_ps4` ('50" TV • PS4', PS4, 50", max 2P) and updates physical
-- station `32-ps4-d` to '50 C PS4' (category `50_ps4`) while preserving its
-- station ID and all historical sessions, bookings, and POS references.
-- Resulting 50-inch inventory:
--   - 50-inch PS5 = 2 setups (`50-ps5-a`, `50-ps5-b`)
--   - 50-inch PS4 = 1 setup  (`32-ps4-d` / '50 C PS4')
-- ==============================================================================

begin;

insert into public.setup_types (id, title, platform, display_size, allowed_player_counts)
values ('tv50_ps4', '50" TV • PS4', 'PS4', '50"', array[1, 2]::smallint[])
on conflict (id) do update
set title = excluded.title,
    platform = excluded.platform,
    display_size = excluded.display_size,
    allowed_player_counts = excluded.allowed_player_counts,
    updated_at = now();

update public.stations
set setup_type_id = 'tv50_ps4',
    name = '50 C PS4',
    label = 'C',
    type = 'CONSOLE',
    category = '50_ps4',
    tier = null,
    updated_at = now()
where id = '32-ps4-d';

do $$
begin
  if not exists (
    select 1
    from public.stations
    where id = '32-ps4-d'
      and setup_type_id = 'tv50_ps4'
      and name = '50 C PS4'
      and label = 'C'
      and category = '50_ps4'
  ) then
    raise exception 'Station 32-ps4-d correction to 50 C PS4 (50_ps4) did not apply as expected.';
  end if;
end $$;

commit;
