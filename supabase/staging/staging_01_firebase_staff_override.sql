-- ============================================================================
-- RD TIME DASHBOARD — STAGING-ONLY FIREBASE STAFF OVERRIDE
-- ============================================================================
-- WARNING:
--   1. DO NOT place this file inside supabase/migrations/.
--   2. DO NOT run this against production (dlswlqfmxmcbqtdzsfjf / rd-time-management-web).
--   3. Run ONLY against an isolated staging database that has PASSED
--      `node scripts/verify-staging-isolation.mjs`.
--   4. Replace __STAGING_FIREBASE_PROJECT_ID__ with the staging Firebase
--      project ID (e.g. rd-time-dashboard-staging) before execution.
-- ============================================================================

begin;

do $$
declare
  v_staging_firebase_project text := '__STAGING_FIREBASE_PROJECT_ID__';
begin
  if v_staging_firebase_project = '__STAGING_FIREBASE_PROJECT_ID__'
     or trim(v_staging_firebase_project) = '' then
    raise exception 'STAGING GUARD: Replace __STAGING_FIREBASE_PROJECT_ID__ before running staging_01_firebase_staff_override.sql.';
  end if;

  if lower(v_staging_firebase_project) = 'rd-time-management-web'
     or lower(v_staging_firebase_project) like '%dlswlqfmxmcbqtdzsfjf%' then
    raise exception 'STAGING GUARD: Production Firebase/Supabase identifiers are strictly forbidden in staging override.';
  end if;

  if v_staging_firebase_project !~ '^[a-z0-9][a-z0-9-]{4,62}$' then
    raise exception 'STAGING GUARD: Invalid staging Firebase project ID format: %', v_staging_firebase_project;
  end if;

  -- Confirm this project is not already running a staging->prod hybrid leak or
  -- non-admin execution role.
  if coalesce(auth.role(), '') not in ('', 'postgres', 'service_role') then
    raise exception 'STAGING GUARD: Only privileged DB admin sessions may apply staging overrides.';
  end if;
end;
$$;

-- Replace public.is_rd_firebase_staff() strictly for the single staging
-- Firebase project ID. Never permit arbitrary issuers, wildcard matching,
-- or dual production+staging fallback issuers.
create or replace function public.is_rd_firebase_staff()
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(
    auth.role() = 'authenticated'
    and auth.jwt()->>'iss' = 'https://securetoken.google.com/__STAGING_FIREBASE_PROJECT_ID__'
    and auth.jwt()->>'aud' = '__STAGING_FIREBASE_PROJECT_ID__'
    and nullif(auth.jwt()->>'sub', '') is not null,
    false
  );
$$;

revoke all on function public.is_rd_firebase_staff() from public, anon, service_role;
grant execute on function public.is_rd_firebase_staff() to authenticated;

commit;
