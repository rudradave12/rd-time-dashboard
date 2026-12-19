-- ============================================================================
-- RD GAME ZONE — GAMING RATE MANAGEMENT RPC LEAST-PRIVILEGE HARDENING
-- Explicitly revokes EXECUTE from anon on rd_pos_update_pricing_rule so
-- PostgreSQL/Supabase default privileges cannot expose the SECURITY DEFINER RPC
-- to unauthenticated callers.
-- Matches existing production security standard (20261212100000).
-- NOTE: Does NOT alter tables, historical bills, pricing rules, or sessions.
-- ============================================================================

begin;

do $hardening$
begin
  if to_regprocedure('public.rd_pos_update_pricing_rule(text, integer, integer, integer)') is not null then
    revoke all on function public.rd_pos_update_pricing_rule(text, integer, integer, integer) from public, anon;
    grant execute on function public.rd_pos_update_pricing_rule(text, integer, integer, integer) to authenticated, service_role;
  end if;
end
$hardening$;

notify pgrst, 'reload schema';

commit;
