# STAGING-ONLY DATABASE OVERRIDES

**CRITICAL SAFETY WARNING**
Do **NOT** move these files into `supabase/migrations/` and do **NOT** execute them against production (`dlswlqfmxmcbqtdzsfjf` / `rd-time-management-web`).

## Purpose

The 25 migrations in `supabase/migrations/` remain untouched so production migration history stays clean and deterministic:

1. `20260914170000_rd_dashboard_cloud_schema.sql` hardcodes the production Firebase project (`rd-time-management-web`) inside `public.is_rd_firebase_staff()`.
2. `20260921200000_rd_repair_autostart_engine.sql` hardcodes production Edge Function URLs inside `public.rd_trigger_scheduled_edge_jobs()`.

These two staging-only scripts isolate an already-verified staging Supabase database cleanly without modifying historical migrations.

## Required Execution Order (Phase 9 Only — Never Run Before Gate Passes)

1. Run `node scripts/verify-staging-isolation.mjs` and confirm `PASSED` (`exit code 0`).
2. Apply migrations `supabase/migrations/*.sql` to the verified staging database only.
3. Substitute `__STAGING_FIREBASE_PROJECT_ID__` with your staging Firebase project ID (for example `rd-time-dashboard-staging`) in a temporary working copy or SQL Editor buffer of `staging_01_firebase_staff_override.sql`, and run it on staging.
4. Run `staging_02_edge_cron_isolation.sql` on staging to disable outbound production HTTP/Vault/Google Sheets cron triggers.
