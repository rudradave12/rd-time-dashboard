-- ==============================================================================
-- Migration: 20261211162000_rd_pos_billing_rpcs.sql
-- RD TIME DASHBOARD — PHASE 2: Independent POS Billing, Correction, Deletion
-- and Financial Aggregation RPCs
--
-- Security & Architecture:
--   - All public RPCs verify Firebase staff identity via `public.is_rd_firebase_staff()`.
--   - `SET search_path = public` enforced on every function.
--   - Short monotonic RD Bill IDs (`RD-00001`, ...) never reused even on delete.
--   - Atomic bill creation + payment settlement in one transaction.
--   - Staff corrections re-price from authoritative DB rules, reconcile payments
--     via append-only adjustment entries, and persist before/after snapshots.
--   - Permanent deletion removes bill + child rows transactionally after logging
--     minimal non-restorable accountability into `pos_bill_deletion_audit`.
-- ==============================================================================

begin;

-- ==============================================================================
-- 1. Private Helpers (Revoked from public, anon, authenticated)
-- ==============================================================================

create or replace function public.rd_pos_require_staff()
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_actor text := coalesce(nullif(trim(auth.jwt()->>'sub'), ''), '');
begin
  if not public.is_rd_firebase_staff() or v_actor = '' then
    raise exception 'Authenticated RD Dashboard staff access is required.' using errcode = '42501';
  end if;
  return v_actor;
end;
$$;

create or replace function public.rd_pos_next_rd_bill_id()
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_seq bigint;
begin
  v_seq := nextval('public.pos_rd_bill_seq');
  if v_seq < 100000 then
    return 'RD-' || lpad(v_seq::text, 5, '0');
  end if;
  return 'RD-' || v_seq::text;
end;
$$;

create or replace function public.rd_pos_compute_payment_mode(
  p_cash integer,
  p_upi integer,
  p_total integer
)
returns text
language plpgsql
immutable
set search_path = public
as $$
begin
  if p_total <= 0 then
    raise exception 'Bill total must be a positive integer INR amount.';
  end if;
  if p_cash < 0 or p_upi < 0 then
    raise exception 'Cash and UPI amounts cannot be negative.';
  end if;
  if (p_cash + p_upi) <> p_total then
    raise exception 'Cash (Rs %) + UPI (Rs %) must strictly equal bill total (Rs %).',
      p_cash, p_upi, p_total;
  end if;

  if p_cash > 0 and p_upi > 0 then
    return 'PARTIAL_CASH_UPI';
  elsif p_cash > 0 then
    return 'FULL_CASH';
  else
    return 'FULL_UPI';
  end if;
end;
$$;

create or replace function public.rd_pos_parse_json_int(p_val jsonb, p_field text)
returns integer
language plpgsql
immutable
set search_path = public
as $$
declare
  v_num numeric;
begin
  if p_val is null or jsonb_typeof(p_val) = 'null' then
    raise exception '% is required.', p_field;
  end if;

  if jsonb_typeof(p_val) not in ('number', 'string') then
    raise exception '% must be an integer.', p_field;
  end if;

  begin
    v_num := (p_val #>> '{}')::numeric;
  exception when others then
    raise exception '% must be a valid integer.', p_field;
  end;

  if v_num <> floor(v_num) or v_num > 2147483647 or v_num < -2147483648 then
    raise exception '% must be a whole integer.', p_field;
  end if;

  return v_num::integer;
end;
$$;

create or replace function public.rd_pos_payload_hash(p_payload jsonb)
returns text
language sql
immutable
set search_path = public
as $$
  select encode(sha256(convert_to(coalesce(p_payload, '{}'::jsonb)::text, 'UTF8')), 'hex');
$$;

create or replace function public.rd_pos_record_mutation_result(
  p_mutation_id text,
  p_operation text,
  p_entity_id uuid,
  p_payload_hash text,
  p_result jsonb,
  p_actor_uid text,
  p_client_timestamp timestamptz
)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.pos_mutation_receipts (
    mutation_id, operation, entity_id, payload_hash, result, actor_uid, client_timestamp
  ) values (
    p_mutation_id, p_operation, p_entity_id, p_payload_hash, p_result, p_actor_uid, p_client_timestamp
  )
  on conflict (mutation_id) do nothing;
$$;

-- Validates all setup IDs, player capacities, hours, extensions, and computes
-- authoritative prices strictly from active `pos_pricing_rules`.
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
  v_seen_setups text[] := array[]::text[];
  v_setup public.pos_setups%rowtype;
  v_rule public.pos_pricing_rules%rowtype;
  v_player_count integer;
  v_initial_hours integer;
  v_ext_count integer;
  v_init_mins integer;
  v_ext_mins integer;
  v_tot_mins integer;
  v_base_amt integer;
  v_ext_amt integer;
  v_line_total integer;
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
    if v_setup_id is null then
      raise exception 'Each line item requires setupId.';
    end if;

    if v_setup_id = any(v_seen_setups) then
      raise exception 'Duplicate setup % in the same POS bill is not allowed.', v_setup_id;
    end if;
    v_seen_setups := array_append(v_seen_setups, v_setup_id);

    select * into v_setup
    from public.pos_setups s
    where s.id = v_setup_id and s.is_active = true;

    if not found then
      raise exception 'Invalid or inactive POS setup "%".', v_setup_id;
    end if;

    v_player_count := public.rd_pos_parse_json_int(v_line->'playerCount', 'playerCount');
    if v_player_count < 1 or v_player_count > v_setup.max_players then
      raise exception 'Player count % is out of bounds (1..%) for setup %.',
        v_player_count, v_setup.max_players, v_setup.setup_code;
    end if;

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

    select * into v_rule
    from public.pos_pricing_rules r
    where r.setup_id = v_setup.id
      and r.player_count = v_player_count
      and r.is_active = true;

    if not found then
      raise exception 'No active pricing rule for setup % with % player(s).',
        v_setup.setup_code, v_player_count;
    end if;

    v_init_mins := v_initial_hours * 60;
    v_ext_mins := v_ext_count * 30;
    v_tot_mins := v_init_mins + v_ext_mins;
    v_base_amt := v_rule.hourly_rate_inr * v_initial_hours;
    v_ext_amt := v_rule.extension_rate_inr * v_ext_count;
    v_line_total := v_base_amt + v_ext_amt;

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

-- Validates payment breakdown strictly against authoritative bill total.
create or replace function public.rd_pos_resolve_payment_split(
  p_payment jsonb,
  p_total integer
)
returns jsonb
language plpgsql
immutable
set search_path = public
as $$
declare
  v_cash integer := 0;
  v_upi integer := 0;
  v_declared_mode text;
  v_derived_mode text;
  v_manual_cash integer;
  v_ref_note text;
begin
  if p_payment is null or jsonb_typeof(p_payment) <> 'object' then
    raise exception 'Payment details are required to create a POS bill.';
  end if;

  v_ref_note := nullif(trim(p_payment->>'referenceNote'), '');
  v_declared_mode := upper(nullif(trim(p_payment->>'mode'), ''));

  if (p_payment ? 'cashAmountInr') or (p_payment ? 'upiAmountInr') then
    v_cash := case
      when p_payment ? 'cashAmountInr' and jsonb_typeof(p_payment->'cashAmountInr') <> 'null'
        then public.rd_pos_parse_json_int(p_payment->'cashAmountInr', 'cashAmountInr')
      else 0
    end;
    v_upi := case
      when p_payment ? 'upiAmountInr' and jsonb_typeof(p_payment->'upiAmountInr') <> 'null'
        then public.rd_pos_parse_json_int(p_payment->'upiAmountInr', 'upiAmountInr')
      else 0
    end;

    v_derived_mode := public.rd_pos_compute_payment_mode(v_cash, v_upi, p_total);
    if v_declared_mode is not null and v_declared_mode <> v_derived_mode then
      raise exception 'Payment mode (%) does not match Cash (Rs %) + UPI (Rs %).',
        v_declared_mode, v_cash, v_upi;
    end if;
  elsif v_declared_mode is not null then
    if v_declared_mode = 'FULL_CASH' then
      v_cash := p_total;
      v_upi := 0;
    elsif v_declared_mode = 'FULL_UPI' then
      v_cash := 0;
      v_upi := p_total;
    elsif v_declared_mode = 'PARTIAL_CASH_UPI' then
      v_manual_cash := public.rd_pos_parse_json_int(p_payment->'manualCashAmountInr', 'manualCashAmountInr');
      if v_manual_cash < 0 or v_manual_cash > p_total then
        raise exception 'manualCashAmountInr (Rs %) must be between 0 and bill total (Rs %).',
          v_manual_cash, p_total;
      end if;
      v_cash := v_manual_cash;
      v_upi := p_total - v_manual_cash;
    else
      raise exception 'Unsupported payment mode "%". Use FULL_CASH, FULL_UPI, or PARTIAL_CASH_UPI.',
        v_declared_mode;
    end if;

    v_derived_mode := public.rd_pos_compute_payment_mode(v_cash, v_upi, p_total);
  else
    raise exception 'Payment must specify Cash/UPI amounts or a valid mode.';
  end if;

  return jsonb_build_object(
    'paymentMode', v_derived_mode,
    'cashAmountInr', v_cash,
    'upiAmountInr', v_upi,
    'totalReceivedInr', v_cash + v_upi,
    'referenceNote', v_ref_note
  );
end;
$$;

revoke all on function
  public.rd_pos_require_staff(),
  public.rd_pos_next_rd_bill_id(),
  public.rd_pos_compute_payment_mode(integer, integer, integer),
  public.rd_pos_parse_json_int(jsonb, text),
  public.rd_pos_payload_hash(jsonb),
  public.rd_pos_record_mutation_result(text, text, uuid, text, jsonb, text, timestamptz),
  public.rd_pos_calculate_validated_lines(jsonb),
  public.rd_pos_resolve_payment_split(jsonb, integer)
from public, anon, authenticated;

-- ==============================================================================
-- 2. Immutable Bill JSON Serializer & Single-Bill Fetch RPC (for Reprints)
-- ==============================================================================

create or replace function public.rd_pos_bill_json(p_bill_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'id', b.id::text,
    'billNumber', b.bill_number,
    'businessDate', b.business_date::text,
    'customerName', b.customer_name,
    'customerPhone', b.customer_phone,
    'initialSubtotalInr', b.initial_subtotal_inr,
    'extensionSubtotalInr', b.extension_subtotal_inr,
    'totalAmountInr', b.total_amount_inr,
    'paymentMode', b.payment_mode,
    'paymentStatus', b.payment_status,
    'cashAmountInr', b.cash_paid_total_inr,
    'upiAmountInr', b.upi_paid_total_inr,
    'totalReceivedInr', b.total_received_inr,
    'correctionCount', b.correction_count,
    'currency', 'INR',
    'pricingSnapshotAtIso', b.pricing_snapshot_at,
    'pricingVersion', b.pricing_version,
    'version', b.version,
    'createdBy', b.created_by,
    'createdAtIso', b.created_at,
    'updatedBy', b.updated_by,
    'updatedAtIso', b.updated_at,
    'items', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', i.id::text,
          'billId', i.bill_id::text,
          'setupId', i.setup_id,
          'setupCodeSnapshot', i.setup_code_snapshot,
          'setupNameSnapshot', i.setup_name_snapshot,
          'categorySnapshot', i.category_snapshot,
          'categoryLabelSnapshot', i.category_label_snapshot,
          'platformSnapshot', i.platform_snapshot,
          'playerCount', i.player_count,
          'initialHours', i.initial_hours,
          'initialDurationMinutes', i.initial_duration_minutes,
          'extensionCount', i.extension_count,
          'extensionDurationMinutes', i.extended_minutes,
          'totalDurationMinutes', i.total_duration_minutes,
          'hourlyRateSnapshotInr', i.hourly_rate_snapshot_inr,
          'extensionRate30mSnapshotInr', i.extension_rate_snapshot_inr,
          'initialAmountInr', i.base_amount_inr,
          'extensionAmountInr', i.extension_amount_inr,
          'lineTotalInr', i.line_total_inr,
          'pricingVersionSnapshot', b.pricing_version,
          'createdAtIso', i.created_at
        )
        order by i.sort_order asc, i.created_at asc
      )
      from public.pos_bill_items i
      where i.bill_id = b.id
    ), '[]'::jsonb),
    'categorySubtotals', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'category', grp.category_snapshot,
          'categoryLabel', grp.category_label_snapshot,
          'setupCount', grp.setup_count,
          'totalPlayers', grp.total_players,
          'initialAmountInr', grp.initial_amount_inr,
          'extensionAmountInr', grp.extension_amount_inr,
          'subtotalInr', grp.subtotal_inr
        )
        order by grp.cat_rank asc
      )
      from (
        select
          i.category_snapshot,
          min(i.category_label_snapshot) as category_label_snapshot,
          count(*)::integer as setup_count,
          sum(i.player_count)::integer as total_players,
          sum(i.base_amount_inr)::integer as initial_amount_inr,
          sum(i.extension_amount_inr)::integer as extension_amount_inr,
          sum(i.line_total_inr)::integer as subtotal_inr,
          case i.category_snapshot
            when '32_ps4' then 1
            when '50_ps5' then 2
            when '50_ps4' then 3
            when '65_ps5' then 4
            when 'pro_pc' then 5
            else 6
          end as cat_rank
        from public.pos_bill_items i
        where i.bill_id = b.id
        group by i.category_snapshot
      ) grp
    ), '[]'::jsonb),
    'payments', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', p.id::text,
          'billId', p.bill_id::text,
          'paymentGroupId', p.payment_group_id::text,
          'entryType', p.entry_type,
          'method', p.method,
          'amountInr', p.amount_inr,
          'received', true,
          'correctionId', p.correction_id::text,
          'referenceNote', p.reference_note,
          'actorUid', p.actor_uid,
          'mutationId', p.mutation_id,
          'createdAtIso', p.recorded_at
        )
        order by p.recorded_at asc, p.id asc
      )
      from public.pos_bill_payments p
      where p.bill_id = b.id
    ), '[]'::jsonb),
    'corrections', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', c.id::text,
          'billId', c.bill_id::text,
          'billNumber', c.bill_number,
          'correctionReason', c.correction_reason,
          'beforeSnapshot', c.before_snapshot,
          'afterSnapshot', c.after_snapshot,
          'correctedBy', c.corrected_by,
          'correctedAtIso', c.corrected_at
        )
        order by c.corrected_at desc, c.id desc
      )
      from public.pos_bill_correction_audit c
      where c.bill_id = b.id
    ), '[]'::jsonb)
  )
  from public.pos_bills b
  where b.id = p_bill_id
    and public.is_rd_firebase_staff();
$$;

revoke all on function public.rd_pos_bill_json(uuid) from public, anon, authenticated;

create or replace function public.rd_pos_get_bill(p_bill_id text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_input text;
  v_bill_uuid uuid;
  v_result jsonb;
begin
  perform public.rd_pos_require_staff();

  v_input := nullif(trim(p_bill_id), '');
  if v_input is null then
    raise exception 'billId is required.';
  end if;

  if upper(v_input) ~ '^RD-[0-9]{5,}$' then
    select b.id
    into v_bill_uuid
    from public.pos_bills b
    where b.bill_number = upper(v_input);

    if v_bill_uuid is null then
      raise exception 'POS bill % not found.', upper(v_input);
    end if;
  else
    begin
      v_bill_uuid := v_input::uuid;
    exception when invalid_text_representation then
      raise exception 'Invalid billId or RD Bill ID format: %', v_input;
    end;
  end if;

  v_result := public.rd_pos_bill_json(v_bill_uuid);
  if v_result is null then
    raise exception 'POS bill % not found.', v_input;
  end if;

  return v_result;
end;
$$;

-- ==============================================================================
-- 3. rd_pos_get_pricing_rules() — Approved 16 Setups & 25 Active Rates
-- ==============================================================================

create or replace function public.rd_pos_get_pricing_rules()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  perform public.rd_pos_require_staff();

  return jsonb_build_object(
    'pricingVersion', '2026-pos-v1',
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
        )
        order by s.sort_order asc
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
          'isActive', r.is_active
        )
        order by s.sort_order asc, r.player_count asc
      )
      from public.pos_pricing_rules r
      join public.pos_setups s on s.id = r.setup_id
      where r.is_active = true
        and s.is_active = true
    ), '[]'::jsonb)
  );
end;
$$;

-- ==============================================================================
-- 4. rd_pos_create_bill() — Atomic Server-Calculated Bill + Cash/UPI Settlement
-- ==============================================================================

create or replace function public.rd_pos_create_bill(
  p_payload jsonb default '{}'::jsonb,
  p_mutation_id text default null,
  p_client_timestamp timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor text := public.rd_pos_require_staff();
  v_mutation_id text := coalesce(
    nullif(trim(p_mutation_id), ''),
    nullif(trim(p_payload->>'mutationId'), ''),
    'posmut_' || replace(gen_random_uuid()::text, '-', '')
  );
  v_payload_hash text;
  v_existing jsonb;
  v_existing_actor text;
  v_existing_hash text;
  v_now timestamptz := now();
  v_business_date date := (v_now at time zone 'Asia/Kolkata')::date;
  v_pricing jsonb;
  v_payment_input jsonb;
  v_resolved_pay jsonb;
  v_init_subtotal integer;
  v_ext_subtotal integer;
  v_bill_total integer;
  v_cash_amt integer;
  v_upi_amt integer;
  v_pay_mode text;
  v_ref_note text;
  v_bill_id uuid := gen_random_uuid();
  v_bill_number text;
  v_pay_group_id uuid := gen_random_uuid();
  v_customer_name text;
  v_customer_phone text;
  v_line jsonb;
  v_result jsonb;
begin
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Payload must be a JSON object.';
  end if;

  v_payload_hash := public.rd_pos_payload_hash(p_payload);
  perform pg_advisory_xact_lock(hashtext('pos_mut:' || v_mutation_id));

  select r.result, r.actor_uid, r.payload_hash
  into v_existing, v_existing_actor, v_existing_hash
  from public.pos_mutation_receipts r
  where r.mutation_id = v_mutation_id;

  if found then
    if v_existing_actor <> v_actor then
      raise exception 'Mutation ID belongs to another user.' using errcode = '42501';
    end if;
    if v_existing_hash <> v_payload_hash then
      raise exception 'Duplicate mutation ID (%) cannot be reused with a different payload.',
        v_mutation_id using errcode = '23505';
    end if;
    return v_existing;
  end if;

  v_pricing := public.rd_pos_calculate_validated_lines(p_payload->'lines');
  v_init_subtotal := (v_pricing->>'initialSubtotalInr')::integer;
  v_ext_subtotal := (v_pricing->>'extensionSubtotalInr')::integer;
  v_bill_total := (v_pricing->>'totalAmountInr')::integer;

  v_payment_input := case
    when p_payload ? 'payment' and jsonb_typeof(p_payload->'payment') = 'object'
      then p_payload->'payment'
    else jsonb_build_object(
      'mode', p_payload->>'paymentMode',
      'manualCashAmountInr', p_payload->'manualCashAmountInr',
      'cashAmountInr', p_payload->'cashAmountInr',
      'upiAmountInr', p_payload->'upiAmountInr',
      'referenceNote', p_payload->>'referenceNote'
    )
  end;

  v_resolved_pay := public.rd_pos_resolve_payment_split(v_payment_input, v_bill_total);
  v_pay_mode := v_resolved_pay->>'paymentMode';
  v_cash_amt := (v_resolved_pay->>'cashAmountInr')::integer;
  v_upi_amt := (v_resolved_pay->>'upiAmountInr')::integer;
  v_ref_note := nullif(trim(v_resolved_pay->>'referenceNote'), '');

  v_bill_number := public.rd_pos_next_rd_bill_id();
  v_customer_name := coalesce(nullif(trim(p_payload->>'customerName'), ''), 'Walk-in Customer');
  v_customer_phone := nullif(trim(p_payload->>'customerPhone'), '');

  insert into public.pos_bills (
    id, bill_number, business_date, customer_name, customer_phone,
    initial_subtotal_inr, extension_subtotal_inr, total_amount_inr,
    cash_paid_total_inr, upi_paid_total_inr, total_received_inr,
    payment_mode, payment_status, correction_count,
    pricing_snapshot_at, pricing_version, mutation_id, version,
    created_by, created_at, updated_by, updated_at
  ) values (
    v_bill_id, v_bill_number, v_business_date, v_customer_name, v_customer_phone,
    v_init_subtotal, v_ext_subtotal, v_bill_total,
    v_cash_amt, v_upi_amt, v_cash_amt + v_upi_amt,
    v_pay_mode, 'PAID', 0,
    v_now, '2026-pos-v1', v_mutation_id, 1,
    v_actor, v_now, v_actor, v_now
  );

  for v_line in select value from jsonb_array_elements(v_pricing->'lines')
  loop
    insert into public.pos_bill_items (
      bill_id, setup_id, setup_code_snapshot, setup_name_snapshot,
      category_snapshot, category_label_snapshot, platform_snapshot, player_count,
      initial_hours, initial_duration_minutes, extension_count, extended_minutes,
      total_duration_minutes, hourly_rate_snapshot_inr, extension_rate_snapshot_inr,
      base_amount_inr, extension_amount_inr, line_total_inr, sort_order, created_at
    ) values (
      v_bill_id,
      v_line->>'setupId',
      v_line->>'setupCodeSnapshot',
      v_line->>'setupNameSnapshot',
      v_line->>'categorySnapshot',
      v_line->>'categoryLabelSnapshot',
      v_line->>'platformSnapshot',
      (v_line->>'playerCount')::smallint,
      (v_line->>'initialHours')::integer,
      (v_line->>'initialDurationMinutes')::integer,
      (v_line->>'extensionCount')::integer,
      (v_line->>'extendedMinutes')::integer,
      (v_line->>'totalDurationMinutes')::integer,
      (v_line->>'hourlyRateSnapshotInr')::integer,
      (v_line->>'extensionRateSnapshotInr')::integer,
      (v_line->>'baseAmountInr')::integer,
      (v_line->>'extensionAmountInr')::integer,
      (v_line->>'lineTotalInr')::integer,
      (v_line->>'sortOrder')::integer,
      v_now
    );
  end loop;

  if v_cash_amt > 0 then
    insert into public.pos_bill_payments (
      bill_id, payment_group_id, entry_type, method, amount_inr,
      reference_note, recorded_at, actor_uid, mutation_id
    ) values (
      v_bill_id, v_pay_group_id, 'INITIAL', 'CASH', v_cash_amt,
      v_ref_note, v_now, v_actor, v_mutation_id
    );
  end if;

  if v_upi_amt > 0 then
    insert into public.pos_bill_payments (
      bill_id, payment_group_id, entry_type, method, amount_inr,
      reference_note, recorded_at, actor_uid, mutation_id
    ) values (
      v_bill_id, v_pay_group_id, 'INITIAL', 'UPI', v_upi_amt,
      v_ref_note, v_now, v_actor, v_mutation_id
    );
  end if;

  v_result := jsonb_build_object(
    'ok', true,
    'paymentGroupId', v_pay_group_id::text,
    'bill', public.rd_pos_bill_json(v_bill_id)
  );

  perform public.rd_pos_record_mutation_result(
    v_mutation_id, 'pos_create_bill', v_bill_id, v_payload_hash, v_result, v_actor, p_client_timestamp
  );

  return v_result;
end;
$$;

-- ==============================================================================
-- 5. rd_pos_correct_bill() — Transactional Staff Corrections with Audit & Delta Ledger
-- ==============================================================================

create or replace function public.rd_pos_correct_bill(
  p_payload jsonb default '{}'::jsonb,
  p_mutation_id text default null,
  p_client_timestamp timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor text := public.rd_pos_require_staff();
  v_mutation_id text := coalesce(
    nullif(trim(p_mutation_id), ''),
    nullif(trim(p_payload->>'mutationId'), ''),
    'poscorr_' || replace(gen_random_uuid()::text, '-', '')
  );
  v_payload_hash text;
  v_existing jsonb;
  v_existing_actor text;
  v_existing_hash text;
  v_now timestamptz := now();
  v_bill_id_raw text;
  v_bill_uuid uuid;
  v_expected_version bigint;
  v_reason text;
  v_bill public.pos_bills%rowtype;
  v_before_snapshot jsonb;
  v_after_snapshot jsonb;
  v_pricing jsonb;
  v_new_init integer;
  v_new_ext integer;
  v_new_total integer;
  v_new_cash integer;
  v_new_upi integer;
  v_new_mode text;
  v_delta_cash integer;
  v_delta_upi integer;
  v_customer_name text;
  v_customer_phone text;
  v_ref_note text;
  v_corr_id uuid := gen_random_uuid();
  v_pay_group_id uuid := gen_random_uuid();
  v_line jsonb;
  v_result jsonb;
begin
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Correction payload must be a JSON object.';
  end if;

  v_payload_hash := public.rd_pos_payload_hash(p_payload);
  perform pg_advisory_xact_lock(hashtext('pos_mut:' || v_mutation_id));

  select r.result, r.actor_uid, r.payload_hash
  into v_existing, v_existing_actor, v_existing_hash
  from public.pos_mutation_receipts r
  where r.mutation_id = v_mutation_id;

  if found then
    if v_existing_actor <> v_actor then
      raise exception 'Mutation ID belongs to another user.' using errcode = '42501';
    end if;
    if v_existing_hash <> v_payload_hash then
      raise exception 'Duplicate mutation ID (%) cannot be reused with a different correction payload.',
        v_mutation_id using errcode = '23505';
    end if;
    return v_existing;
  end if;

  v_bill_id_raw := nullif(trim(p_payload->>'billId'), '');
  if v_bill_id_raw is null then
    raise exception 'billId is required to correct a POS bill.';
  end if;

  begin
    v_bill_uuid := v_bill_id_raw::uuid;
  exception when invalid_text_representation then
    raise exception 'Invalid billId UUID format: %', v_bill_id_raw;
  end;

  v_reason := trim(coalesce(p_payload->>'correctionReason', ''));
  if length(v_reason) < 2 then
    raise exception 'A correction reason (at least 2 characters) is required.';
  end if;

  select * into v_bill
  from public.pos_bills
  where id = v_bill_uuid
  for update;

  if not found then
    raise exception 'POS bill % not found (it may have been permanently deleted).', v_bill_id_raw;
  end if;

  if p_payload ? 'expectedVersion' and jsonb_typeof(p_payload->'expectedVersion') <> 'null' then
    v_expected_version := public.rd_pos_parse_json_int(p_payload->'expectedVersion', 'expectedVersion')::bigint;
    if v_bill.version <> v_expected_version then
      raise exception 'Concurrency conflict: bill % was updated by another staff member (expected v%, actual v%). Refresh and try again.',
        v_bill.bill_number, v_expected_version, v_bill.version
        using errcode = '40001';
    end if;
  end if;

  v_before_snapshot := public.rd_pos_bill_json(v_bill.id) - 'corrections';

  v_pricing := public.rd_pos_calculate_validated_lines(p_payload->'lines');
  v_new_init := (v_pricing->>'initialSubtotalInr')::integer;
  v_new_ext := (v_pricing->>'extensionSubtotalInr')::integer;
  v_new_total := (v_pricing->>'totalAmountInr')::integer;

  v_new_cash := public.rd_pos_parse_json_int(p_payload->'cashAmountInr', 'cashAmountInr');
  v_new_upi := public.rd_pos_parse_json_int(p_payload->'upiAmountInr', 'upiAmountInr');
  v_new_mode := public.rd_pos_compute_payment_mode(v_new_cash, v_new_upi, v_new_total);

  v_delta_cash := v_new_cash - v_bill.cash_paid_total_inr;
  v_delta_upi := v_new_upi - v_bill.upi_paid_total_inr;

  v_customer_name := case
    when p_payload ? 'customerName' then coalesce(nullif(trim(p_payload->>'customerName'), ''), 'Walk-in Customer')
    else v_bill.customer_name
  end;
  v_customer_phone := case
    when p_payload ? 'customerPhone' then nullif(trim(p_payload->>'customerPhone'), '')
    else v_bill.customer_phone
  end;
  v_ref_note := coalesce(nullif(trim(p_payload->>'referenceNote'), ''), 'Correction: ' || v_reason);

  perform set_config('rd_pos.allow_correction_update', 'on', true);

  delete from public.pos_bill_items where bill_id = v_bill.id;

  for v_line in select value from jsonb_array_elements(v_pricing->'lines')
  loop
    insert into public.pos_bill_items (
      bill_id, setup_id, setup_code_snapshot, setup_name_snapshot,
      category_snapshot, category_label_snapshot, platform_snapshot, player_count,
      initial_hours, initial_duration_minutes, extension_count, extended_minutes,
      total_duration_minutes, hourly_rate_snapshot_inr, extension_rate_snapshot_inr,
      base_amount_inr, extension_amount_inr, line_total_inr, sort_order, created_at
    ) values (
      v_bill.id,
      v_line->>'setupId',
      v_line->>'setupCodeSnapshot',
      v_line->>'setupNameSnapshot',
      v_line->>'categorySnapshot',
      v_line->>'categoryLabelSnapshot',
      v_line->>'platformSnapshot',
      (v_line->>'playerCount')::smallint,
      (v_line->>'initialHours')::integer,
      (v_line->>'initialDurationMinutes')::integer,
      (v_line->>'extensionCount')::integer,
      (v_line->>'extendedMinutes')::integer,
      (v_line->>'totalDurationMinutes')::integer,
      (v_line->>'hourlyRateSnapshotInr')::integer,
      (v_line->>'extensionRateSnapshotInr')::integer,
      (v_line->>'baseAmountInr')::integer,
      (v_line->>'extensionAmountInr')::integer,
      (v_line->>'lineTotalInr')::integer,
      (v_line->>'sortOrder')::integer,
      v_now
    );
  end loop;

  update public.pos_bills
  set customer_name = v_customer_name,
      customer_phone = v_customer_phone,
      initial_subtotal_inr = v_new_init,
      extension_subtotal_inr = v_new_ext,
      total_amount_inr = v_new_total,
      cash_paid_total_inr = v_new_cash,
      upi_paid_total_inr = v_new_upi,
      total_received_inr = v_new_cash + v_new_upi,
      payment_mode = v_new_mode,
      payment_status = 'PAID',
      correction_count = correction_count + 1,
      version = version + 1,
      updated_by = v_actor,
      updated_at = v_now
  where id = v_bill.id;

  -- Append signed compensating payment ledger entries so old entries are never discarded
  -- and SUM(amount_inr) by method remains strictly synchronized with pos_bills totals.
  if v_delta_cash <> 0 then
    insert into public.pos_bill_payments (
      bill_id, payment_group_id, entry_type, method, amount_inr, correction_id,
      reference_note, recorded_at, actor_uid, mutation_id
    ) values (
      v_bill.id, v_pay_group_id, 'CORRECTION_ADJUSTMENT', 'CASH', v_delta_cash, v_corr_id,
      v_ref_note, v_now, v_actor, v_mutation_id
    );
  end if;

  if v_delta_upi <> 0 then
    insert into public.pos_bill_payments (
      bill_id, payment_group_id, entry_type, method, amount_inr, correction_id,
      reference_note, recorded_at, actor_uid, mutation_id
    ) values (
      v_bill.id, v_pay_group_id, 'CORRECTION_ADJUSTMENT', 'UPI', v_delta_upi, v_corr_id,
      v_ref_note, v_now, v_actor, v_mutation_id
    );
  end if;

  perform set_config('rd_pos.allow_correction_update', 'off', true);

  v_after_snapshot := public.rd_pos_bill_json(v_bill.id) - 'corrections';

  insert into public.pos_bill_correction_audit (
    id, bill_id, bill_number, correction_reason,
    before_snapshot, after_snapshot, corrected_by, corrected_at
  ) values (
    v_corr_id, v_bill.id, v_bill.bill_number, v_reason,
    v_before_snapshot, v_after_snapshot, v_actor, v_now
  );

  v_result := jsonb_build_object(
    'ok', true,
    'correctionId', v_corr_id::text,
    'bill', public.rd_pos_bill_json(v_bill.id)
  );

  perform public.rd_pos_record_mutation_result(
    v_mutation_id, 'pos_correct_bill', v_bill.id, v_payload_hash, v_result, v_actor, p_client_timestamp
  );

  return v_result;
end;
$$;

-- ==============================================================================
-- 6. rd_pos_delete_bill() — Permanent Deletion + Minimal Non-Restorable Audit
-- ==============================================================================

create or replace function public.rd_pos_delete_bill(
  p_payload jsonb default '{}'::jsonb,
  p_mutation_id text default null,
  p_client_timestamp timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor text := public.rd_pos_require_staff();
  v_mutation_id text := coalesce(
    nullif(trim(p_mutation_id), ''),
    nullif(trim(p_payload->>'mutationId'), ''),
    'posdel_' || replace(gen_random_uuid()::text, '-', '')
  );
  v_payload_hash text;
  v_existing jsonb;
  v_existing_actor text;
  v_existing_hash text;
  v_now timestamptz := now();
  v_bill_id_raw text;
  v_bill_uuid uuid;
  v_expected_version bigint;
  v_reason text;
  v_bill public.pos_bills%rowtype;
  v_audit_id uuid := gen_random_uuid();
  v_audit_json jsonb;
  v_result jsonb;
begin
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Deletion payload must be a JSON object.';
  end if;

  v_payload_hash := public.rd_pos_payload_hash(p_payload);
  perform pg_advisory_xact_lock(hashtext('pos_mut:' || v_mutation_id));

  select r.result, r.actor_uid, r.payload_hash
  into v_existing, v_existing_actor, v_existing_hash
  from public.pos_mutation_receipts r
  where r.mutation_id = v_mutation_id;

  if found then
    if v_existing_actor <> v_actor then
      raise exception 'Mutation ID belongs to another user.' using errcode = '42501';
    end if;
    if v_existing_hash <> v_payload_hash then
      raise exception 'Duplicate mutation ID (%) cannot be reused with a different deletion payload.',
        v_mutation_id using errcode = '23505';
    end if;
    return v_existing;
  end if;

  v_bill_id_raw := nullif(trim(p_payload->>'billId'), '');
  if v_bill_id_raw is null then
    raise exception 'billId is required to permanently delete a POS bill.';
  end if;

  begin
    v_bill_uuid := v_bill_id_raw::uuid;
  exception when invalid_text_representation then
    raise exception 'Invalid billId UUID format: %', v_bill_id_raw;
  end;

  v_reason := trim(coalesce(p_payload->>'deletionReason', ''));
  if length(v_reason) < 2 then
    raise exception 'A deletion reason (at least 2 characters) is required for accountability.';
  end if;

  select * into v_bill
  from public.pos_bills
  where id = v_bill_uuid
  for update;

  if not found then
    raise exception 'POS bill % not found or already deleted.', v_bill_id_raw;
  end if;

  if p_payload ? 'expectedVersion' and jsonb_typeof(p_payload->'expectedVersion') <> 'null' then
    v_expected_version := public.rd_pos_parse_json_int(p_payload->'expectedVersion', 'expectedVersion')::bigint;
    if v_bill.version <> v_expected_version then
      raise exception 'Concurrency conflict: bill % was modified before deletion (expected v%, actual v%). Refresh and confirm.',
        v_bill.bill_number, v_expected_version, v_bill.version
        using errcode = '40001';
    end if;
  end if;

  insert into public.pos_bill_deletion_audit (
    id, bill_number, business_date, deleted_total_inr,
    cash_amount_inr, upi_amount_inr, deletion_reason,
    deleted_by, deleted_at
  ) values (
    v_audit_id, v_bill.bill_number, v_bill.business_date, v_bill.total_amount_inr,
    v_bill.cash_paid_total_inr, v_bill.upi_paid_total_inr, v_reason,
    v_actor, v_now
  );

  perform set_config('rd_pos.allow_permanent_delete', 'on', true);

  delete from public.pos_bill_payments where bill_id = v_bill.id;
  delete from public.pos_bill_correction_audit where bill_id = v_bill.id;
  delete from public.pos_bill_items where bill_id = v_bill.id;
  delete from public.pos_bills where id = v_bill.id;

  -- Invalidate prior bill creation/correction idempotency receipts so deleted snapshots
  -- do not persist or resurrect via client retry.
  delete from public.pos_mutation_receipts where entity_id = v_bill.id;

  perform set_config('rd_pos.allow_permanent_delete', 'off', true);

  v_audit_json := jsonb_build_object(
    'id', v_audit_id::text,
    'billNumber', v_bill.bill_number,
    'businessDate', v_bill.business_date::text,
    'deletedTotalInr', v_bill.total_amount_inr,
    'cashAmountInr', v_bill.cash_paid_total_inr,
    'upiAmountInr', v_bill.upi_paid_total_inr,
    'deletionReason', v_reason,
    'deletedBy', v_actor,
    'deletedAtIso', v_now
  );

  v_result := jsonb_build_object(
    'ok', true,
    'deletedBillId', v_bill.id::text,
    'billNumber', v_bill.bill_number,
    'deletionAudit', v_audit_json
  );

  perform public.rd_pos_record_mutation_result(
    v_mutation_id, 'pos_delete_bill', null, v_payload_hash, v_result, v_actor, p_client_timestamp
  );

  return v_result;
end;
$$;

-- ==============================================================================
-- 7. rd_pos_list_bills() — Pure Date-Filtered Paginated Bills Registry
-- ==============================================================================

create or replace function public.rd_pos_list_bills(p_filter jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_date_range text := lower(coalesce(nullif(trim(p_filter->>'dateRange'), ''), 'today'));
  v_explicit_biz_date text := nullif(trim(p_filter->>'businessDate'), '');
  v_start_date date;
  v_end_date date;
  v_pay_mode text := upper(coalesce(nullif(trim(p_filter->>'paymentMode'), ''), 'ALL'));
  v_pay_method text := upper(coalesce(nullif(trim(p_filter->>'paymentMethod'), ''), 'ALL'));
  v_setup_id text := coalesce(nullif(trim(p_filter->>'setupId'), ''), 'ALL');
  v_bill_num text := lower(trim(coalesce(p_filter->>'billNumber', '')));
  v_query text := lower(trim(coalesce(p_filter->>'customerQuery', p_filter->>'customer', '')));
  v_page integer := greatest(1, coalesce(nullif(trim(p_filter->>'page'), '')::integer, 1));
  v_limit integer := least(100, greatest(1, coalesce(nullif(trim(p_filter->>'limit'), '')::integer, 20)));
  v_offset integer := (v_page - 1) * v_limit;
  v_total_count integer := 0;
  v_items jsonb;
  v_summary jsonb;
begin
  perform public.rd_pos_require_staff();

  if v_explicit_biz_date is not null then
    v_start_date := v_explicit_biz_date::date;
    v_end_date := v_start_date;
  elsif v_date_range = 'today' then
    v_start_date := v_today;
    v_end_date := v_today;
  elsif v_date_range = 'yesterday' then
    v_start_date := v_today - 1;
    v_end_date := v_today - 1;
  elsif v_date_range = 'last7days' then
    v_start_date := v_today - 6;
    v_end_date := v_today;
  elsif v_date_range = 'thismonth' then
    v_start_date := date_trunc('month', v_today)::date;
    v_end_date := v_today;
  elsif v_date_range = 'thisyear' then
    v_start_date := date_trunc('year', v_today)::date;
    v_end_date := v_today;
  elsif v_date_range = 'custom' then
    v_start_date := nullif(trim(p_filter->>'startDate'), '')::date;
    v_end_date := nullif(trim(p_filter->>'endDate'), '')::date;
    if v_start_date is not null and v_end_date is not null and v_start_date > v_end_date then
      raise exception 'Custom startDate (%) cannot be after endDate (%).', v_start_date, v_end_date;
    end if;
  elsif v_date_range = 'all' then
    v_start_date := null;
    v_end_date := null;
  else
    v_start_date := v_today;
    v_end_date := v_today;
  end if;

  with filtered as (
    select b.*
    from public.pos_bills b
    where (v_start_date is null or b.business_date >= v_start_date)
      and (v_end_date is null or b.business_date <= v_end_date)
      and (v_pay_mode = 'ALL' or b.payment_mode = v_pay_mode)
      and (
        v_pay_method = 'ALL'
        or exists (
          select 1 from public.pos_bill_payments p
          where p.bill_id = b.id and p.method = v_pay_method
          group by p.bill_id
          having sum(p.amount_inr) > 0
        )
      )
      and (
        v_setup_id = 'ALL'
        or exists (
          select 1 from public.pos_bill_items i
          where i.bill_id = b.id and i.setup_id = v_setup_id
        )
      )
      and (
        v_bill_num = ''
        or lower(b.bill_number) like ('%' || v_bill_num || '%')
      )
      and (
        v_query = ''
        or lower(b.customer_name) like ('%' || v_query || '%')
        or lower(coalesce(b.customer_phone, '')) like ('%' || v_query || '%')
        or lower(b.bill_number) like ('%' || v_query || '%')
      )
  ),
  paged as (
    select id, created_at, bill_number
    from filtered
    order by created_at desc, bill_number desc
    limit v_limit offset v_offset
  )
  select
    (select count(*)::integer from filtered),
    coalesce((
      select jsonb_agg(public.rd_pos_bill_json(p.id) order by p.created_at desc, p.bill_number desc)
      from paged p
    ), '[]'::jsonb),
    (
      select jsonb_build_object(
        'totalBills', count(*)::integer,
        'totalBilledInr', coalesce(sum(total_amount_inr), 0)::integer,
        'totalCashInr', coalesce(sum(cash_paid_total_inr), 0)::integer,
        'totalUpiInr', coalesce(sum(upi_paid_total_inr), 0)::integer,
        'totalReceivedInr', coalesce(sum(total_received_inr), 0)::integer,
        'fullCashCount', count(*) filter (where payment_mode = 'FULL_CASH')::integer,
        'fullUpiCount', count(*) filter (where payment_mode = 'FULL_UPI')::integer,
        'partialSplitCount', count(*) filter (where payment_mode = 'PARTIAL_CASH_UPI')::integer
      )
      from filtered
    )
  into v_total_count, v_items, v_summary;

  return jsonb_build_object(
    'items', v_items,
    'totalCount', v_total_count,
    'page', v_page,
    'limit', v_limit,
    'totalPages', greatest(1, ceil(v_total_count::numeric / v_limit)::integer),
    'summary', v_summary
  );
end;
$$;

-- ==============================================================================
-- 8. rd_pos_get_financials() — Unpaginated Server Financial Aggregation
-- ==============================================================================

create or replace function public.rd_pos_get_financials(p_filter jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_date_range text := lower(coalesce(nullif(trim(p_filter->>'dateRange'), ''), 'today'));
  v_explicit_biz_date text := nullif(trim(p_filter->>'businessDate'), '');
  v_start_date date;
  v_end_date date;
  v_totals jsonb;
  v_payment_breakdown jsonb;
  v_setup_revenue jsonb;
  v_category_revenue jsonb;
  v_daily_breakdown jsonb;
begin
  perform public.rd_pos_require_staff();

  if v_explicit_biz_date is not null then
    v_start_date := v_explicit_biz_date::date;
    v_end_date := v_start_date;
  elsif v_date_range = 'today' then
    v_start_date := v_today;
    v_end_date := v_today;
  elsif v_date_range = 'yesterday' then
    v_start_date := v_today - 1;
    v_end_date := v_today - 1;
  elsif v_date_range = 'last7days' then
    v_start_date := v_today - 6;
    v_end_date := v_today;
  elsif v_date_range = 'thismonth' then
    v_start_date := date_trunc('month', v_today)::date;
    v_end_date := v_today;
  elsif v_date_range = 'thisyear' then
    v_start_date := date_trunc('year', v_today)::date;
    v_end_date := v_today;
  elsif v_date_range = 'custom' then
    v_start_date := nullif(trim(p_filter->>'startDate'), '')::date;
    v_end_date := nullif(trim(p_filter->>'endDate'), '')::date;
    if v_start_date is not null and v_end_date is not null and v_start_date > v_end_date then
      raise exception 'Custom startDate (%) cannot be after endDate (%).', v_start_date, v_end_date;
    end if;
  elsif v_date_range = 'all' then
    v_start_date := null;
    v_end_date := null;
  else
    v_start_date := v_today;
    v_end_date := v_today;
  end if;

  with matched_bills as (
    select b.*
    from public.pos_bills b
    where (v_start_date is null or b.business_date >= v_start_date)
      and (v_end_date is null or b.business_date <= v_end_date)
  ),
  ledger_totals as (
    select
      coalesce(sum(p.amount_inr) filter (where p.method = 'CASH'), 0)::integer as ledger_cash_inr,
      coalesce(sum(p.amount_inr) filter (where p.method = 'UPI'), 0)::integer as ledger_upi_inr
    from public.pos_bill_payments p
    join matched_bills b on b.id = p.bill_id
  )
  select
    jsonb_build_object(
      'billCount', count(*)::integer,
      'totalBilledSalesInr', coalesce(sum(b.total_amount_inr), 0)::integer,
      'totalCashInr', coalesce(sum(b.cash_paid_total_inr), 0)::integer,
      'totalUpiInr', coalesce(sum(b.upi_paid_total_inr), 0)::integer,
      'totalReceivedInr', coalesce(sum(b.total_received_inr), 0)::integer
    ),
    jsonb_build_object(
      'fullCashCount', count(*) filter (where b.payment_mode = 'FULL_CASH')::integer,
      'fullCashTotalInr', coalesce(sum(b.total_amount_inr) filter (where b.payment_mode = 'FULL_CASH'), 0)::integer,
      'fullUpiCount', count(*) filter (where b.payment_mode = 'FULL_UPI')::integer,
      'fullUpiTotalInr', coalesce(sum(b.total_amount_inr) filter (where b.payment_mode = 'FULL_UPI'), 0)::integer,
      'partialSplitCount', count(*) filter (where b.payment_mode = 'PARTIAL_CASH_UPI')::integer,
      'partialCashInr', coalesce(sum(b.cash_paid_total_inr) filter (where b.payment_mode = 'PARTIAL_CASH_UPI'), 0)::integer,
      'partialUpiInr', coalesce(sum(b.upi_paid_total_inr) filter (where b.payment_mode = 'PARTIAL_CASH_UPI'), 0)::integer,
      'partialTotalInr', coalesce(sum(b.total_amount_inr) filter (where b.payment_mode = 'PARTIAL_CASH_UPI'), 0)::integer,
      'ledgerCashInr', coalesce((select ledger_cash_inr from ledger_totals), 0),
      'ledgerUpiInr', coalesce((select ledger_upi_inr from ledger_totals), 0)
    )
  into v_totals, v_payment_breakdown
  from matched_bills b;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'setupId', s.id,
      'setupCode', s.setup_code,
      'setupName', s.display_name,
      'category', s.category,
      'categoryLabel', s.category_label,
      'billCount', coalesce(agg.bill_count, 0),
      'totalPlayers', coalesce(agg.total_players, 0),
      'totalHours', coalesce(agg.total_hours, 0),
      'totalExtensions', coalesce(agg.total_extensions, 0),
      'initialRevenueInr', coalesce(agg.initial_revenue_inr, 0),
      'extensionRevenueInr', coalesce(agg.extension_revenue_inr, 0),
      'totalRevenueInr', coalesce(agg.total_revenue_inr, 0)
    )
    order by s.sort_order asc
  ), '[]'::jsonb)
  into v_setup_revenue
  from public.pos_setups s
  left join (
    select
      i.setup_id,
      count(distinct i.bill_id)::integer as bill_count,
      coalesce(sum(i.player_count), 0)::integer as total_players,
      coalesce(sum(i.initial_hours), 0)::integer as total_hours,
      coalesce(sum(i.extension_count), 0)::integer as total_extensions,
      coalesce(sum(i.base_amount_inr), 0)::integer as initial_revenue_inr,
      coalesce(sum(i.extension_amount_inr), 0)::integer as extension_revenue_inr,
      coalesce(sum(i.line_total_inr), 0)::integer as total_revenue_inr
    from public.pos_bill_items i
    join public.pos_bills b on b.id = i.bill_id
    where (v_start_date is null or b.business_date >= v_start_date)
      and (v_end_date is null or b.business_date <= v_end_date)
    group by i.setup_id
  ) agg on agg.setup_id = s.id
  where s.is_active = true;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'category', grp.category,
      'categoryLabel', grp.category_label,
      'billCount', grp.bill_count,
      'totalRevenueInr', grp.total_revenue_inr
    )
    order by grp.cat_rank asc
  ), '[]'::jsonb)
  into v_category_revenue
  from (
    select
      s.category,
      min(s.category_label) as category_label,
      count(distinct agg.bill_id)::integer as bill_count,
      coalesce(sum(agg.line_total_inr), 0)::integer as total_revenue_inr,
      min(s.sort_order) as cat_rank
    from public.pos_setups s
    left join (
      select i.setup_id, i.bill_id, i.line_total_inr
      from public.pos_bill_items i
      join public.pos_bills b on b.id = i.bill_id
      where (v_start_date is null or b.business_date >= v_start_date)
        and (v_end_date is null or b.business_date <= v_end_date)
    ) agg on agg.setup_id = s.id
    where s.is_active = true
    group by s.category
  ) grp;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'businessDate', d.business_date::text,
      'billCount', d.bill_count,
      'totalBilledSalesInr', d.total_billed_sales_inr,
      'totalCashInr', d.total_cash_inr,
      'totalUpiInr', d.total_upi_inr,
      'totalReceivedInr', d.total_received_inr
    )
    order by d.business_date desc
  ), '[]'::jsonb)
  into v_daily_breakdown
  from (
    select
      b.business_date,
      count(*)::integer as bill_count,
      coalesce(sum(b.total_amount_inr), 0)::integer as total_billed_sales_inr,
      coalesce(sum(b.cash_paid_total_inr), 0)::integer as total_cash_inr,
      coalesce(sum(b.upi_paid_total_inr), 0)::integer as total_upi_inr,
      coalesce(sum(b.total_received_inr), 0)::integer as total_received_inr
    from public.pos_bills b
    where (v_start_date is null or b.business_date >= v_start_date)
      and (v_end_date is null or b.business_date <= v_end_date)
    group by b.business_date
  ) d;

  return jsonb_build_object(
    'timeZone', 'Asia/Kolkata',
    'dateRange', case when v_explicit_biz_date is not null then 'custom' else v_date_range end,
    'startDate', case when v_start_date is not null then v_start_date::text else null end,
    'endDate', case when v_end_date is not null then v_end_date::text else null end,
    'billCount', (v_totals->>'billCount')::integer,
    'totalBilledSalesInr', (v_totals->>'totalBilledSalesInr')::integer,
    'totalCashInr', (v_totals->>'totalCashInr')::integer,
    'totalUpiInr', (v_totals->>'totalUpiInr')::integer,
    'totalReceivedInr', (v_totals->>'totalReceivedInr')::integer,
    'paymentBreakdown', v_payment_breakdown,
    'setupRevenue', v_setup_revenue,
    'categoryRevenue', v_category_revenue,
    'dailyBreakdown', v_daily_breakdown
  );
end;
$$;

-- ==============================================================================
-- 9. Explicit Function Execution Grants (Zero Anonymous Access)
-- ==============================================================================

revoke all on function
  public.rd_pos_get_bill(text),
  public.rd_pos_get_pricing_rules(),
  public.rd_pos_create_bill(jsonb, text, timestamptz),
  public.rd_pos_correct_bill(jsonb, text, timestamptz),
  public.rd_pos_delete_bill(jsonb, text, timestamptz),
  public.rd_pos_list_bills(jsonb),
  public.rd_pos_get_financials(jsonb)
from public, anon;

grant execute on function
  public.rd_pos_get_bill(text),
  public.rd_pos_get_pricing_rules(),
  public.rd_pos_create_bill(jsonb, text, timestamptz),
  public.rd_pos_correct_bill(jsonb, text, timestamptz),
  public.rd_pos_delete_bill(jsonb, text, timestamptz),
  public.rd_pos_list_bills(jsonb),
  public.rd_pos_get_financials(jsonb)
to authenticated;

commit;
