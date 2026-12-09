-- RD Dashboard managed scheduler setup
--
-- Run this ONCE in the Supabase SQL Editor after:
--   1. enabling the pg_cron, pg_net, and Supabase Vault extensions;
--   2. deploying both Edge Functions; and
--   3. storing a strong random EDGE_JOB_SECRET in Vault under the name
--      rd_dashboard_edge_job_secret.
--
-- This script is intentionally not a schema migration: the Vault secret must
-- be created by an authorized operator and must never be present in source.
-- Once installed, it invokes the two private Edge Functions every minute.

do $$
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron')
    or not exists (select 1 from pg_extension where extname = 'pg_net')
    or not exists (select 1 from pg_extension where extname = 'supabase_vault') then
    raise exception 'Enable pg_cron, pg_net, and Supabase Vault before installing the RD Dashboard scheduler.';
  end if;
end;
$$;

create or replace function public.rd_trigger_scheduled_edge_jobs()
returns void
language plpgsql
security definer
set search_path = public, vault, net
as $$
declare
  v_job_secret text;
  v_headers jsonb;
begin
  select decrypted_secret
  into v_job_secret
  from vault.decrypted_secrets
  where name = 'rd_dashboard_edge_job_secret'
  limit 1;

  if coalesce(v_job_secret, '') = '' then
    raise exception 'RD Dashboard scheduler secret is not configured in Vault.';
  end if;

  v_headers := jsonb_build_object(
    'Content-Type', 'application/json',
    'x-rd-job-secret', v_job_secret
  );

  perform net.http_post(
    url := 'https://dlswlqfmxmcbqtdzsfjf.supabase.co/functions/v1/auto-start-bookings',
    headers := v_headers,
    body := '{}'::jsonb
  );

  perform net.http_post(
    url := 'https://dlswlqfmxmcbqtdzsfjf.supabase.co/functions/v1/google-sheets-backup',
    headers := v_headers,
    body := '{}'::jsonb
  );
end;
$$;

revoke all on function public.rd_trigger_scheduled_edge_jobs() from public, anon, authenticated, service_role;

select cron.unschedule(jobid)
from cron.job
where jobname = 'rd-dashboard-edge-jobs';

select cron.schedule(
  'rd-dashboard-edge-jobs',
  '* * * * *',
  $$select public.rd_trigger_scheduled_edge_jobs();$$
);
