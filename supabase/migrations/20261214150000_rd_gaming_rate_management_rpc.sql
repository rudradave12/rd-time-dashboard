-- ============================================================================
-- RD GAME ZONE — AUTHORITATIVE GAMING RATE MANAGEMENT RPC
-- Allows authenticated Firebase staff to update hourly & 30-min extension rates
-- for any setup category + player count in public.pos_pricing_rules.
-- Pricing Safety: NEVER alters historical pos_bills, pos_bill_items, or session_bills.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.rd_pos_update_pricing_rule(
  p_category text,
  p_player_count integer,
  p_hourly_rate_inr integer,
  p_extension_rate_inr integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor text;
  v_category text;
  v_updated_count integer := 0;
BEGIN
  v_actor := public.rd_pos_require_firebase_staff();
  v_category := lower(trim(coalesce(p_category, '')));

  IF v_category NOT IN ('32_ps4', '50_ps4', '50_ps5', '65_ps5', 'pro_pc', 'regular_pc') THEN
    RAISE EXCEPTION 'Invalid gaming setup category: %', p_category
      USING ERRCODE = '22023';
  END IF;

  IF p_player_count IS NULL OR p_player_count < 1 OR p_player_count > 4 THEN
    RAISE EXCEPTION 'Player count must be between 1 and 4.'
      USING ERRCODE = '22023';
  END IF;

  IF p_hourly_rate_inr IS NULL OR p_hourly_rate_inr < 10 OR p_hourly_rate_inr > 25000 THEN
    RAISE EXCEPTION 'Hourly rate must be a whole INR amount between 10 and 25000.'
      USING ERRCODE = '22023';
  END IF;

  IF p_extension_rate_inr IS NULL OR p_extension_rate_inr < 10 OR p_extension_rate_inr > p_hourly_rate_inr THEN
    RAISE EXCEPTION '30-minute extension rate must be between 10 and the hourly rate.'
      USING ERRCODE = '22023';
  END IF;

  UPDATE public.pos_pricing_rules r
  SET
    hourly_rate_inr = p_hourly_rate_inr,
    extension_rate_inr = p_extension_rate_inr,
    updated_at = now()
  FROM public.pos_setups s
  WHERE r.setup_id = s.id
    AND s.category = v_category
    AND r.player_count = p_player_count
    AND r.is_active = true;

  GET DIAGNOSTICS v_updated_count = ROW_COUNT;

  IF v_updated_count = 0 THEN
    RAISE EXCEPTION 'No active pricing rules found for category % (% players).', v_category, p_player_count
      USING ERRCODE = 'P0002';
  END IF;

  RETURN public.rd_pos_get_pricing_rules();
END;
$$;

REVOKE ALL ON FUNCTION public.rd_pos_update_pricing_rule(text, integer, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rd_pos_update_pricing_rule(text, integer, integer, integer) TO authenticated, service_role;
