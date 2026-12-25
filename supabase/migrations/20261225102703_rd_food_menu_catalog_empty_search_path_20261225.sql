-- ==============================================================================
-- Migration: 20261225102703_rd_food_menu_catalog_empty_search_path_20261225.sql
-- STATUS: ALREADY APPLIED REMOTELY ON rd-time-webapp (dlswlqfmxmcbqtdzsfjf).
-- DO NOT REAPPLY TO PRODUCTION.
--
-- Exact local record of production migration applied on 2026-12-25 pinning
-- `public.rd_food_menu_list_catalog(boolean)` (reconciling earlier notes that
-- referred to `rd_get_food_menu_catalog`) to an empty execution `search_path`.
--
-- NOTE FOR FRESH BOOTSTRAP ENVIRONMENTS:
--   Ensure `public.rd_food_menu_list_catalog(boolean)` uses strictly
--   schema-qualified references (`public.*` / `rd_internal.*`) before or when
--   applying `SET search_path = ''`, matching live production state.
-- ==============================================================================

begin;

alter function public.rd_food_menu_list_catalog(boolean)
  set search_path = '';

comment on function public.rd_food_menu_list_catalog(boolean) is
  'Lists RD Game Zone POS food categories & items; execution search_path locked empty on 2026-12-25.';

notify pgrst, 'reload schema';

commit;
