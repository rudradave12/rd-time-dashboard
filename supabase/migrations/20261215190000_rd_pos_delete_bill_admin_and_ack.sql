-- ==============================================================================
-- Migration: 20261215190000_rd_pos_delete_bill_admin_and_ack.sql
-- RD TIME DASHBOARD — POS Bill Permanent Deletion Hardening
--
-- 1. Enforces OWNER / ADMIN server-side permission via `public.rd_pos_require_admin()`
--    backed by existing `public.rd_get_food_menu_role()` / `public.rd_food_menu_admins`.
-- 2. Removes mandatory free-text deletion reason requirement and replaces it with
--    explicit confirmation acknowledgement (`acknowledged: true`).
-- 3. Extends `public.pos_bill_deletion_audit` additively with `delete_mode`,
--    `payment_status`, `payment_mode`, `customer_name`, and `acknowledged` so
--    settled-bill void/reversal accountability stays fully reconcilable while
--    removing active bill + dependent rows atomically without reusing `bill_number`.
-- ==============================================================================

begin;

-- ==============================================================================
-- 1. Additive audit columns on pos_bill_deletion_audit
-- ==============================================================================

alter table public.pos_bill_deletion_audit
  add column if not exists delete_mode text not null default 'VOID_REVERSAL'
    check (delete_mode in ('HARD_DELETE', 'VOID_REVERSAL')),
  add column if not exists payment_status text not null default 'PAID',
  add column if not exists payment_mode text,
  add column if not exists customer_name text,
  add column if not exists acknowledged boolean not null default true;

-- ==============================================================================
-- 2. Server-side OWNER / ADMIN guard for destructive POS bill deletion
-- ==============================================================================

create or replace function public.rd_pos_require_admin()
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_actor text;
  v_role text;
begin
  v_actor := public.rd_pos_require_staff();
  v_role := public.rd_get_food_menu_role();

  if v_role not in ('OWNER', 'ADMIN') then
    raise exception 'Only authorized Owners or Admins can permanently delete POS bills.'
      using errcode = '42501';
  end if;

  return v_actor;
end;
$$;

-- ==============================================================================
-- 3. Upgraded RPC: rd_pos_delete_bill
--    - OWNER / ADMIN enforced server-side
--    - No mandatory deletion reason; requires explicit `acknowledged = true`
--      (backward compatible if legacy caller supplies a non-empty deletionReason)
--    - Atomic cleanup of payments, corrections, gaming items, food items, and bill
--    - Immutable reconciliation entry in `pos_bill_deletion_audit`
--    - Never resets `pos_rd_bill_seq` so `bill_number` is never reused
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
  v_actor text;
  v_mutation_id text := coalesce(
    nullif(trim(p_mutation_id), ''),
    nullif(trim(p_payload->>'mutationId'), ''),
    'posdel_' || replace(gen_random_uuid()::text, '-', '')
  );
  v_payload_hash text;
  v_existing jsonb;
  v_existing_actor text;
  v_existing_hash text;
  v_bill_id_raw text;
  v_bill_id uuid;
  v_expected_version bigint;
  v_acknowledged boolean;
  v_raw_reason text;
  v_reason text;
  v_delete_mode text;
  v_bill public.pos_bills%rowtype;
  v_audit_id uuid := gen_random_uuid();
  v_now timestamptz := now();
  v_audit_json jsonb;
  v_response jsonb;
begin
  v_actor := public.rd_pos_require_admin();

  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Deletion payload must be a JSON object.' using errcode = '22023';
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
    raise exception 'billId is required to permanently delete a POS bill.' using errcode = '22023';
  end if;

  begin
    v_bill_id := v_bill_id_raw::uuid;
  exception when invalid_text_representation then
    raise exception 'Invalid billId UUID format: %', v_bill_id_raw using errcode = '22023';
  end;

  v_raw_reason := nullif(trim(coalesce(p_payload->>'deletionReason', '')), '');
  v_acknowledged := case
    when p_payload ? 'acknowledged' then coalesce((p_payload->>'acknowledged')::boolean, false)
    when v_raw_reason is not null and length(v_raw_reason) >= 2 then true
    else false
  end;

  if not v_acknowledged then
    raise exception 'Explicit confirmation acknowledgement is required to delete a POS bill.'
      using errcode = '22023';
  end if;

  select * into v_bill
  from public.pos_bills
  where id = v_bill_id
  for update;

  if not found then
    raise exception 'POS bill % not found or already permanently deleted.', v_bill_id_raw
      using errcode = 'P0002';
  end if;

  if p_payload ? 'expectedVersion' and jsonb_typeof(p_payload->'expectedVersion') <> 'null'
     and nullif(trim(p_payload->>'expectedVersion'), '') is not null then
    v_expected_version := public.rd_pos_parse_json_int(p_payload->'expectedVersion', 'expectedVersion')::bigint;
    if v_bill.version <> v_expected_version then
      raise exception 'POS bill % was modified by another session (expected v%, current v%). Refresh before deleting.',
        v_bill.bill_number, v_expected_version, v_bill.version
        using errcode = '40001';
    end if;
  end if;

  if coalesce(v_bill.payment_status, 'PAID') = 'PAID' then
    v_delete_mode := 'VOID_REVERSAL';
    v_reason := coalesce(
      v_raw_reason,
      'Owner/Admin confirmed permanent deletion and void reversal of settled POS bill'
    );
  else
    v_delete_mode := 'HARD_DELETE';
    v_reason := coalesce(
      v_raw_reason,
      'Owner/Admin confirmed permanent deletion of unpaid POS bill'
    );
  end if;

  if length(v_reason) < 2 then
    v_reason := 'Owner/Admin confirmed permanent deletion';
  end if;

  insert into public.pos_bill_deletion_audit (
    id,
    bill_number,
    business_date,
    deleted_total_inr,
    cash_amount_inr,
    upi_amount_inr,
    deletion_reason,
    delete_mode,
    payment_status,
    payment_mode,
    customer_name,
    acknowledged,
    deleted_by,
    deleted_at
  )
  values (
    v_audit_id,
    v_bill.bill_number,
    v_bill.business_date,
    v_bill.total_amount_inr,
    v_bill.cash_paid_total_inr,
    v_bill.upi_paid_total_inr,
    v_reason,
    v_delete_mode,
    coalesce(v_bill.payment_status, 'PAID'),
    v_bill.payment_mode,
    v_bill.customer_name,
    true,
    v_actor,
    v_now
  );

  -- Authorize controlled deletion through immutability triggers inside this transaction only
  perform set_config('rd_pos.allow_permanent_delete', 'on', true);

  -- Remove all linked child records atomically before deleting bill header
  delete from public.pos_bill_payments where bill_id = v_bill.id;
  delete from public.pos_bill_correction_audit where bill_id = v_bill.id;
  delete from public.pos_bill_items where bill_id = v_bill.id;
  delete from public.pos_bill_food_items where bill_id = v_bill.id;
  delete from public.pos_bills where id = v_bill.id;
  delete from public.pos_mutation_receipts where entity_id = v_bill.id;

  perform set_config('rd_pos.allow_permanent_delete', 'off', true);

  v_audit_json := jsonb_build_object(
    'id', v_audit_id::text,
    'billNumber', v_bill.bill_number,
    'businessDate', to_char(v_bill.business_date, 'YYYY-MM-DD'),
    'deletedTotalInr', v_bill.total_amount_inr,
    'cashAmountInr', v_bill.cash_paid_total_inr,
    'upiAmountInr', v_bill.upi_paid_total_inr,
    'deletionReason', v_reason,
    'deleteMode', v_delete_mode,
    'deletedBy', v_actor,
    'deletedAtIso', v_now
  );

  v_response := jsonb_build_object(
    'ok', true,
    'deletedBillId', v_bill.id::text,
    'billNumber', v_bill.bill_number,
    'deleteMode', v_delete_mode,
    'deletionAudit', v_audit_json
  );

  perform public.rd_pos_record_mutation_result(
    v_mutation_id, 'pos_delete_bill', null, v_payload_hash, v_response, v_actor, p_client_timestamp
  );

  return v_response;
end;
$$;

revoke all on function public.rd_pos_require_admin() from public, anon;
grant execute on function public.rd_pos_require_admin() to authenticated, service_role;

revoke all on function public.rd_pos_delete_bill(jsonb, text, timestamptz) from public, anon;
grant execute on function public.rd_pos_delete_bill(jsonb, text, timestamptz) to authenticated, service_role;

commit;
