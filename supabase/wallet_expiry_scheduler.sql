-- ==============================================================================
-- Operational Scheduler Reference: Digital Wallet Expiry Batch Sweep
-- Target Database: rd-time-webapp
--
-- Note: `20261226161903_rd_wallet_status_expiry_deduct_and_opening.sql` already
-- contains an idempotent `pg_cron` registration block for job
-- `'rd_wallet_expiry_sweep'` (`*/5 * * * *`). This operational script can be
-- used for manual inspection or rescheduling when `pg_cron` is active, and
-- `public.wallet_expiry_job_runs` (added in 20261226162032) records every
-- scheduler execution run.
-- ==============================================================================

-- 1. Register / refresh idempotent pg_cron schedule (every 5 minutes)
SELECT cron.schedule(
  'rd_wallet_expiry_sweep',
  '*/5 * * * *',
  $$SELECT public.rd_process_due_wallet_expiries(100);$$
);

-- 2. Verify scheduled job entry
-- SELECT jobid, jobname, schedule, command, active
-- FROM cron.job
-- WHERE jobname = 'rd_wallet_expiry_sweep';

-- 3. Inspect recent expiry processor execution ledger
-- SELECT id, run_key, batch_limit, actor_identity, status,
--        processed_count, locked_count, total_locked_amount_inr,
--        error_message, started_at, completed_at
-- FROM public.wallet_expiry_job_runs
-- ORDER BY started_at DESC
-- LIMIT 20;
