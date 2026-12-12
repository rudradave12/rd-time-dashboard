-- ============================================================================
-- RD TIME DASHBOARD — STAGING-ONLY EDGE FUNCTION & CRON ISOLATION OVERRIDE
-- ============================================================================
-- WARNING:
--   1. DO NOT place this file inside supabase/migrations/.
--   2. DO NOT run this against production (dlswlqfmxmcbqtdzsfjf).
--   3. Run ONLY on an isolated staging database AFTER applying baseline
--      migrations, so staging can NEVER invoke production Edge Functions or
--      Google Sheets backup workflows.
-- ============================================================================

begin;

-- Override public.rd_trigger_scheduled_edge_jobs() so pg_net / Vault / prod URLs
-- are completely severed on staging. Local booking auto-start still works if
-- manually invoked during staging tests without external network calls.
create or replace function public.rd_trigger_scheduled_edge_jobs()
returns void
language plpgsql
security definer
set search_path = 'public'
as $function$
begin
  perform public.rd_auto_start_due_bookings();
end;
$function$;

revoke all on function public.rd_trigger_scheduled_edge_jobs() from public, anon, authenticated, service_role;
grant execute on function public.rd_trigger_scheduled_edge_jobs() to postgres, service_role;

-- Unschedule any pg_cron job that could trigger Edge Functions, Google Sheets
-- backups, or production hosts, and fail closed if dangerous jobs or Vault
-- production job secrets remain.
do $$
declare
  v_job record;
  v_remaining_dangerous integer := 0;
  v_edge_secret_count integer := 0;
  v_fn_src text;
begin
  if to_regclass('cron.job') is not null then
    for v_job in
      select jobid, jobname, command
      from cron.job
      where jobname = 'rd-dashboard-edge-jobs'
         or command ~* 'dlswlqfmxmcbqtdzsfjf|google-sheets-backup|net\.http_post'
    loop
      perform cron.unschedule(v_job.jobid);
    end loop;

    select count(*)
    into v_remaining_dangerous
    from cron.job
    where command ~* 'dlswlqfmxmcbqtdzsfjf|google-sheets-backup|net\.http_post';

    if v_remaining_dangerous > 0 then
      raise exception 'STAGING EDGE ISOLATION FAILED: Dangerous pg_cron job(s) referencing production or pg_net still exist.';
    end if;
  end if;

  if to_regclass('vault.secrets') is not null then
    begin
      select count(*)
      into v_edge_secret_count
      from vault.secrets
      where name = 'rd_dashboard_edge_job_secret';

      if v_edge_secret_count > 0 then
        raise exception 'STAGING EDGE ISOLATION FAILED: Vault secret rd_dashboard_edge_job_secret is present on staging. Remove it from Staging Vault before proceeding.';
      end if;
    exception
      when insufficient_privilege then
        raise notice 'Staging check note: current role cannot inspect vault.secrets; ensure rd_dashboard_edge_job_secret does not exist in Staging Vault UI.';
    end;
  end if;

  select pg_get_functiondef('public.rd_trigger_scheduled_edge_jobs()'::regprocedure)
  into v_fn_src;

  if v_fn_src ~* 'dlswlqfmxmcbqtdzsfjf|google-sheets-backup|http_post|vault\.decrypted_secrets' then
    raise exception 'STAGING EDGE ISOLATION FAILED: rd_trigger_scheduled_edge_jobs() still contains external/production references.';
  end if;
end;
$$;

commit;
