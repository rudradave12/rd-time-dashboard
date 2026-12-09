-- Migration: add missing `tier` column to public.bookings
-- Root cause: rd_apply_mutation_core INSERT/UPDATE on bookings references
-- tier (copied from station as a display snapshot), but the column was never
-- added to the bookings table, causing create_booking and update_booking to
-- raise "column tier of relation bookings does not exist".

alter table public.bookings
  add column if not exists tier text;

-- Backfill tier for any existing bookings using their linked station.
update public.bookings b
set    tier = s.tier
from   public.stations s
where  s.id = b.station_id
  and  b.tier is null;
