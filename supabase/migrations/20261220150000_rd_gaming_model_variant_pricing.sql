-- ==============================================================================
-- RD GAME ZONE — Model-Variant Pricing Menus, Per-Setup Rate Control & Active Toggle
-- Additive, backward-compatible migration preserving all existing setups & bills.
-- ==============================================================================

begin;

create or replace function public.rd_pos_get_pricing_rules()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_food_version text := public.rd_food_catalog_version();
begin
  perform public.rd_pos_require_staff();

  return jsonb_build_object(
    'pricingVersion', '2026-pos-food-catalog-v4:' || v_food_version,
    'foodCatalogVersion', v_food_version,
    'setups', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', s.id,
          'setupCode', s.setup_code,
          'displayName', s.display_name,
          'category', s.category,
          'categoryLabel', s.category_label,
          'platform', s.platform,
          'maxPlayers', s.max_players,
          'sortOrder', s.sort_order,
          'isActive', s.is_active
        ) order by s.sort_order asc
      )
      from public.pos_setups s
      where s.is_active = true
    ), '[]'::jsonb),
    'rules', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', r.id,
          'setupId', r.setup_id,
          'setupCode', s.setup_code,
          'displayName', s.display_name,
          'category', s.category,
          'categoryLabel', s.category_label,
          'platform', s.platform,
          'maxPlayers', s.max_players,
          'playerCount', r.player_count,
          'hourlyRateInr', r.hourly_rate_inr,
          'extensionRateInr', r.extension_rate_inr,
          'twoHourRateInr', coalesce(r.two_hour_rate_inr, r.hourly_rate_inr * 2),
          'isActive', r.is_active
        ) order by s.sort_order asc, r.player_count asc
      )
      from public.pos_pricing_rules r
      join public.pos_setups s on s.id = r.setup_id
      where s.is_active = true
    ), '[]'::jsonb),
    'foodCategories', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', c.id,
          'name', c.name,
          'sortOrder', c.sort_order,
          'isActive', c.is_active
        ) order by c.sort_order asc, c.name asc
      )
      from public.pos_food_categories c
      where c.is_active = true
    ), '[]'::jsonb),
    'foodItems', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', f.id,
          'code', f.code,
          'name', f.display_name,
          'category', f.category_id,
          'categoryLabel', c.name,
          'categoryId', f.category_id,
          'categoryName', c.name,
          'categorySortOrder', c.sort_order,
          'itemType', f.item_type,
          'priceInr', f.price_inr,
          'sortOrder', f.sort_order,
          'isActive', f.is_active
        ) order by c.sort_order asc, f.sort_order asc, f.display_name asc
      )
      from public.pos_food_items f
      join public.pos_food_categories c on c.id = f.category_id
      where f.is_active = true and c.is_active = true
    ), '[]'::jsonb)
  );
end;
$$;

drop function if exists public.rd_pos_update_pricing_rule(text, integer, integer, integer, integer);

create or replace function public.rd_pos_update_pricing_rule(
  p_category text,
  p_player_count integer,
  p_hourly_rate_inr integer,
  p_extension_rate_inr integer,
  p_two_hour_rate_inr integer default null,
  p_setup_id text default null,
  p_is_active boolean default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor text;
  v_category text;
  v_setup_id text;
  v_two_hour integer;
  v_updated_count integer := 0;
begin
  v_actor := public.rd_pos_require_firebase_staff();
  v_category := lower(trim(coalesce(p_category, '')));
  v_setup_id := nullif(trim(coalesce(p_setup_id, '')), '');

  if v_category not in ('32_ps4', '50_ps4', '50_ps5', '65_ps5', 'pro_pc', 'regular_pc') then
    raise exception 'Invalid gaming setup category: %', p_category
      using errcode = '22023';
  end if;

  if p_player_count is null or p_player_count < 1 or p_player_count > 4 then
    raise exception 'Player count must be between 1 and 4.'
      using errcode = '22023';
  end if;

  if p_hourly_rate_inr is null or p_hourly_rate_inr < 10 or p_hourly_rate_inr > 25000 then
    raise exception 'Hourly rate must be a whole INR amount between 10 and 25000.'
      using errcode = '22023';
  end if;

  if p_extension_rate_inr is null or p_extension_rate_inr < 10 or p_extension_rate_inr > p_hourly_rate_inr then
    raise exception '30-minute extension rate must be between 10 and the hourly rate.'
      using errcode = '22023';
  end if;

  v_two_hour := coalesce(p_two_hour_rate_inr, p_hourly_rate_inr * 2);
  if v_two_hour < p_hourly_rate_inr or v_two_hour > 50000 then
    raise exception '2-hour rate must be at least the hourly rate and at most 50000.'
      using errcode = '22023';
  end if;

  if v_setup_id is not null then
    if not exists (
      select 1
      from public.pos_setups s
      where s.id = v_setup_id
        and s.category = v_category
        and s.is_active = true
    ) then
      raise exception 'Setup % does not belong to category %.', v_setup_id, v_category
        using errcode = '22023';
    end if;
  end if;

  update public.pos_pricing_rules r
  set
    hourly_rate_inr = p_hourly_rate_inr,
    extension_rate_inr = p_extension_rate_inr,
    two_hour_rate_inr = v_two_hour,
    is_active = coalesce(p_is_active, r.is_active),
    updated_at = now()
  from public.pos_setups s
  where r.setup_id = s.id
    and s.category = v_category
    and r.player_count = p_player_count
    and s.is_active = true
    and (v_setup_id is null or r.setup_id = v_setup_id);

  get diagnostics v_updated_count = row_count;

  if v_updated_count = 0 then
    raise exception 'No pricing rules found for % (% players).',
      coalesce(v_setup_id, v_category), p_player_count
      using errcode = 'P0002';
  end if;

  return public.rd_pos_get_pricing_rules();
end;
$$;

revoke all on function public.rd_pos_update_pricing_rule(text, integer, integer, integer, integer, text, boolean) from public;
grant execute on function public.rd_pos_update_pricing_rule(text, integer, integer, integer, integer, text, boolean) to authenticated, service_role;

create or replace function public.rd_pos_calculate_validated_lines(p_lines jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_line jsonb;
  v_idx integer := 0;
  v_setup_id text;
  v_category text;
  v_product_sku text;
  v_dedupe_key text;
  v_seen_keys text[] := array[]::text[];
  v_setup public.pos_setups%rowtype;
  v_rule public.pos_pricing_rules%rowtype;
  v_player_count integer;
  v_initial_hours integer;
  v_ext_count integer;
  v_duration_minutes integer;
  v_quantity integer;
  v_unit_price integer;
  v_init_mins integer;
  v_ext_mins integer;
  v_tot_mins integer;
  v_base_amt integer;
  v_ext_amt integer;
  v_line_total integer;
  v_is_sku boolean := false;
  v_initial_subtotal integer := 0;
  v_extension_subtotal integer := 0;
  v_bill_total integer := 0;
  v_resolved_lines jsonb := '[]'::jsonb;
begin
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'At least one POS setup line item is required.';
  end if;

  for v_line in select value from jsonb_array_elements(p_lines)
  loop
    v_idx := v_idx + 1;
    v_setup_id := nullif(trim(v_line->>'setupId'), '');
    v_category := nullif(trim(v_line->>'category'), '');
    v_product_sku := nullif(trim(v_line->>'productSku'), '');

    if v_setup_id is not null then
      select * into v_setup
      from public.pos_setups s
      where s.id = v_setup_id and s.is_active = true;
    elsif v_category is not null then
      select * into v_setup
      from public.pos_setups s
      where s.category = v_category and s.is_active = true
      order by s.sort_order asc, s.setup_code asc
      limit 1;
    else
      raise exception 'Each gaming line item requires setupId or category.';
    end if;

    if not found then
      raise exception 'Invalid or inactive POS setup "%".', coalesce(v_setup_id, v_category);
    end if;

    v_player_count := public.rd_pos_parse_json_int(v_line->'playerCount', 'playerCount');
    if v_player_count < 1 or v_player_count > v_setup.max_players then
      raise exception 'Player count % is out of bounds (1..%) for %.',
        v_player_count, v_setup.max_players, v_setup.category_label;
    end if;

    select * into v_rule
    from public.pos_pricing_rules r
    where r.setup_id = v_setup.id
      and r.player_count = v_player_count
      and r.is_active = true;

    if not found then
      raise exception 'No active pricing rule for % (%s) with % player(s).',
        v_setup.category_label, v_setup.id, v_player_count;
    end if;

    v_is_sku := (v_product_sku is not null)
      or (v_line ? 'durationMinutes' and jsonb_typeof(v_line->'durationMinutes') <> 'null')
      or (v_line ? 'quantity' and jsonb_typeof(v_line->'quantity') <> 'null');

    if v_is_sku then
      if v_line ? 'durationMinutes' and jsonb_typeof(v_line->'durationMinutes') <> 'null' then
        v_duration_minutes := public.rd_pos_parse_json_int(v_line->'durationMinutes', 'durationMinutes');
      else
        v_initial_hours := public.rd_pos_parse_json_int(v_line->'initialHours', 'initialHours');
        v_duration_minutes := v_initial_hours * 60;
      end if;

      if v_duration_minutes <> 30 and (v_duration_minutes < 60 or v_duration_minutes % 60 <> 0) then
        raise exception 'Invalid gaming product duration (% minutes) for %.',
          v_duration_minutes, v_setup.category_label;
      end if;

      if v_line ? 'quantity' and jsonb_typeof(v_line->'quantity') <> 'null' then
        v_quantity := public.rd_pos_parse_json_int(v_line->'quantity', 'quantity');
      else
        v_quantity := 1;
      end if;

      if v_quantity < 1 or v_quantity > 100 then
        raise exception 'Gaming product quantity (%) must be between 1 and 100.', v_quantity;
      end if;

      v_product_sku := coalesce(
        v_product_sku,
        case
          when v_setup.category in ('50_ps4', '50_ps5', '65_ps5')
            then v_setup.category || '::' || lower(v_setup.id) || '::' || v_player_count::text || 'p::' || v_duration_minutes::text || 'm'
          else
            v_setup.category || '::' || v_player_count::text || 'p::' || v_duration_minutes::text || 'm'
        end
      );
      v_dedupe_key := 'sku:' || v_product_sku;
      if v_dedupe_key = any(v_seen_keys) then
        raise exception 'Duplicate gaming product % in the same POS bill is not allowed.', v_product_sku;
      end if;
      v_seen_keys := array_append(v_seen_keys, v_dedupe_key);

      if v_duration_minutes = 30 then
        v_unit_price := v_rule.extension_rate_inr;
        v_initial_hours := 0;
      elsif v_duration_minutes = 120 then
        v_initial_hours := 2;
        v_unit_price := coalesce(v_rule.two_hour_rate_inr, v_rule.hourly_rate_inr * 2);
      else
        v_initial_hours := v_duration_minutes / 60;
        v_unit_price := v_rule.hourly_rate_inr * v_initial_hours;
      end if;

      v_ext_count := 0;
      v_init_mins := v_duration_minutes;
      v_ext_mins := 0;
      v_tot_mins := v_duration_minutes * v_quantity;
      v_base_amt := v_unit_price * v_quantity;
      v_ext_amt := 0;
      v_line_total := v_base_amt;
    else
      v_dedupe_key := 'setup:' || v_setup.id;
      if v_dedupe_key = any(v_seen_keys) then
        raise exception 'Duplicate setup % in the same POS bill is not allowed.', v_setup.id;
      end if;
      v_seen_keys := array_append(v_seen_keys, v_dedupe_key);

      v_initial_hours := public.rd_pos_parse_json_int(v_line->'initialHours', 'initialHours');
      if v_initial_hours < 1 then
        raise exception 'initialHours must be at least 1 hour.';
      end if;

      if v_line ? 'extensionCount' and jsonb_typeof(v_line->'extensionCount') <> 'null' then
        v_ext_count := public.rd_pos_parse_json_int(v_line->'extensionCount', 'extensionCount');
        if v_ext_count < 0 then
          raise exception 'extensionCount cannot be negative.';
        end if;
      else
        v_ext_count := 0;
      end if;

      v_quantity := 1;
      v_duration_minutes := null;
      v_unit_price := null;
      v_init_mins := v_initial_hours * 60;
      v_ext_mins := v_ext_count * 30;
      v_tot_mins := v_init_mins + v_ext_mins;
      v_base_amt := v_rule.hourly_rate_inr * v_initial_hours;
      v_ext_amt := v_rule.extension_rate_inr * v_ext_count;
      v_line_total := v_base_amt + v_ext_amt;
    end if;

    v_initial_subtotal := v_initial_subtotal + v_base_amt;
    v_extension_subtotal := v_extension_subtotal + v_ext_amt;
    v_bill_total := v_bill_total + v_line_total;

    v_resolved_lines := v_resolved_lines || jsonb_build_array(
      jsonb_build_object(
        'setupId', v_setup.id,
        'setupCodeSnapshot', v_setup.setup_code,
        'setupNameSnapshot', v_setup.display_name,
        'categorySnapshot', v_setup.category,
        'categoryLabelSnapshot', v_setup.category_label,
        'platformSnapshot', v_setup.platform,
        'playerCount', v_player_count,
        'initialHours', v_initial_hours,
        'initialDurationMinutes', v_init_mins,
        'extensionCount', v_ext_count,
        'extendedMinutes', v_ext_mins,
        'totalDurationMinutes', v_tot_mins,
        'hourlyRateSnapshotInr', v_rule.hourly_rate_inr,
        'extensionRateSnapshotInr', v_rule.extension_rate_inr,
        'baseAmountInr', v_base_amt,
        'extensionAmountInr', v_ext_amt,
        'lineTotalInr', v_line_total,
        'productSku', v_product_sku,
        'durationMinutes', v_duration_minutes,
        'quantity', v_quantity,
        'unitPriceSnapshotInr', v_unit_price,
        'sortOrder', v_idx
      )
    );
  end loop;

  return jsonb_build_object(
    'initialSubtotalInr', v_initial_subtotal,
    'extensionSubtotalInr', v_extension_subtotal,
    'totalAmountInr', v_bill_total,
    'lines', v_resolved_lines
  );
end;
$$;

commit;
