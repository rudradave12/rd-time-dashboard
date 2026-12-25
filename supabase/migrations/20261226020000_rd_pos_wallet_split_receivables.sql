-- ==============================================================================
-- MIGRATION (PREPARED — NOT APPLIED TO PRODUCTION):
--   20261226020000_rd_pos_wallet_split_receivables.sql
--
-- Purpose:
--   Additive, zero-destructive migration adding Wallet + Split POS settlements
--   and partial-payment receivables (`PAID` / `PARTIALLY_PAID` / `UNPAID`) while
--   preserving every existing historical `PAID` bill and payment ledger row.
--
-- Live Schema Alignment Notes (rd-time-webapp / dlswlqfmxmcbqtdzsfjf):
--   - `public.wallet_transactions` columns: `id, wallet_id, member_uuid,
--     transaction_type, direction, amount_inr, previous_balance_inr,
--     resulting_balance_inr, source_type, source_id, payment_method,
--     payment_reference, idempotency_key, actor_uid, notes, created_at`.
--     Valid `transaction_type` values: `'OPENING_CREDIT'`, `'TOP_UP'`,
--     `'BILL_DEBIT'`, `'REFUND'`, `'REVERSAL'`, `'MANUAL_ADJUSTMENT'`.
--   - `public.wallet_member_audit` columns: `id, member_uuid, event_type,
--     actor_uid, before_state, after_state, reason, created_at`.
--   - `public.pos_bills` has `pos_bills_guard` (`rd_pos_guard_bill_mutation()`)
--     blocking direct UPDATEs unless `rd_pos.allow_correction_update = 'on'`.
--
-- Safety & Rollout Rules:
--   - DO NOT APPLY blindly to production. Keep `RD_POS_WALLET_SPLIT_MIGRATION_APPLIED=false`
--     until reviewed and verified.
--   - Preserves all existing `RD-XXXXX` bill numbers, `pos_bill_payments` rows,
--     and `payment_mode` values (`FULL_CASH`, `FULL_UPI`, `PARTIAL_CASH_UPI`).
--   - Strictly prevents negative wallet balances (wallet row locked `FOR UPDATE`).
--   - Strictly separates Sales (`total_amount_inr`), Collections (`CASH`/`UPI`
--     received), Wallet Debits (tender settlement), and Receivables (`amount_due_inr`).
-- ==============================================================================

begin;

-- ==============================================================================
-- 1. Additive Columns & Constraints on `public.pos_bills`
-- ==============================================================================

alter table public.pos_bills
  add column if not exists wallet_member_uuid uuid null
    references public.wallet_members(id) on update restrict on delete restrict,
  add column if not exists wallet_paid_total_inr bigint not null default 0,
  add column if not exists amount_due_inr bigint not null default 0;

-- Ensure any non-compliant bills satisfy receivable invariants while honoring
-- `pos_bills_guard` (`rd_pos.allow_correction_update`). Historical `PAID` bills
-- whose existing Cash+UPI equals `total_amount_inr` match the WHERE predicate
-- and remain untouched.
do $$
begin
  perform pg_catalog.set_config('rd_pos.allow_correction_update', 'on', true);

  update public.pos_bills
  set
    wallet_paid_total_inr = coalesce(wallet_paid_total_inr, 0),
    amount_due_inr = greatest(
      0::bigint,
      total_amount_inr::bigint - (
        cash_paid_total_inr::bigint
        + upi_paid_total_inr::bigint
        + coalesce(wallet_paid_total_inr, 0)::bigint
      )
    )
  where wallet_paid_total_inr is null
     or amount_due_inr <> greatest(
       0::bigint,
       total_amount_inr::bigint - (
         cash_paid_total_inr::bigint
         + upi_paid_total_inr::bigint
         + coalesce(wallet_paid_total_inr, 0)::bigint
       )
     );

  perform pg_catalog.set_config('rd_pos.allow_correction_update', 'off', true);
exception when others then
  perform pg_catalog.set_config('rd_pos.allow_correction_update', 'off', true);
  raise;
end $$;

-- Drop only the narrow legacy payment CHECK constraints while preserving all
-- unrelated subtotal, identity, and sequence constraints.
do $$
declare
  v_con record;
begin
  for v_con in
    select c.conname
    from pg_constraint c
    where c.conrelid = 'public.pos_bills'::regclass
      and c.contype = 'c'
      and (
        c.conname in (
          'pos_bills_payment_mode_check',
          'pos_bills_payment_status_check',
          'pos_bills_check1',
          'pos_bills_check2',
          'pos_bills_check3',
          'pos_bills_payment_breakdown_invariant_check',
          'pos_bills_payment_status_wallet_check',
          'pos_bills_payment_mode_wallet_check',
          'pos_bills_total_received_wallet_sum_check',
          'pos_bills_wallet_paid_non_neg_chk',
          'pos_bills_amount_due_non_neg_chk',
          'pos_bills_total_received_non_neg_chk',
          'pos_bills_payment_mode_chk',
          'pos_bills_payment_status_chk',
          'pos_bills_received_sum_chk',
          'pos_bills_balance_equation_chk',
          'pos_bills_status_consistency_chk',
          'pos_bills_mode_consistency_chk'
        )
        or (
          pg_get_constraintdef(c.oid) ~* '\y(payment_mode|payment_status|total_received_inr|wallet_paid_total_inr|amount_due_inr)\y'
          and pg_get_constraintdef(c.oid) !~* '\y(initial_subtotal_inr|extension_subtotal_inr|food_subtotal_inr|bill_number|correction_count|version|customer_name)\y'
        )
      )
  loop
    execute format('alter table public.pos_bills drop constraint %I', v_con.conname);
  end loop;
end $$;

alter table public.pos_bills
  add constraint pos_bills_wallet_paid_non_neg_chk
    check (wallet_paid_total_inr >= 0),
  add constraint pos_bills_amount_due_non_neg_chk
    check (amount_due_inr >= 0),
  add constraint pos_bills_total_received_non_neg_chk
    check (total_received_inr >= 0),
  add constraint pos_bills_payment_mode_chk
    check (payment_mode in ('FULL_CASH', 'FULL_UPI', 'PARTIAL_CASH_UPI', 'FULL_WALLET', 'PARTIAL_WALLET')),
  add constraint pos_bills_payment_status_chk
    check (payment_status in ('PAID', 'PARTIALLY_PAID', 'UNPAID')),
  add constraint pos_bills_received_sum_chk
    check (total_received_inr::bigint = cash_paid_total_inr::bigint + upi_paid_total_inr::bigint + wallet_paid_total_inr::bigint),
  add constraint pos_bills_balance_equation_chk
    check (total_received_inr::bigint + amount_due_inr::bigint = total_amount_inr::bigint),
  add constraint pos_bills_status_consistency_chk
    check (
      (payment_status = 'PAID' and amount_due_inr = 0 and total_received_inr::bigint = total_amount_inr::bigint)
      or (payment_status = 'PARTIALLY_PAID' and total_received_inr > 0 and amount_due_inr > 0)
      or (payment_status = 'UNPAID' and total_received_inr = 0 and amount_due_inr = total_amount_inr::bigint)
    ),
  add constraint pos_bills_mode_consistency_chk
    check (
      (payment_mode = 'FULL_CASH' and wallet_paid_total_inr = 0 and upi_paid_total_inr = 0 and (payment_status <> 'PAID' or cash_paid_total_inr = total_amount_inr))
      or (payment_mode = 'FULL_UPI' and wallet_paid_total_inr = 0 and cash_paid_total_inr = 0 and (payment_status <> 'PAID' or upi_paid_total_inr = total_amount_inr))
      or (payment_mode = 'PARTIAL_CASH_UPI' and wallet_paid_total_inr = 0 and cash_paid_total_inr > 0 and upi_paid_total_inr > 0)
      or (payment_mode = 'FULL_WALLET' and wallet_member_uuid is not null and cash_paid_total_inr = 0 and upi_paid_total_inr = 0 and (wallet_paid_total_inr > 0 or payment_status = 'UNPAID'))
      or (payment_mode = 'PARTIAL_WALLET' and wallet_member_uuid is not null and (wallet_paid_total_inr > 0 or cash_paid_total_inr > 0 or upi_paid_total_inr > 0 or payment_status = 'UNPAID'))
    );

create index if not exists pos_bills_receivables_idx
  on public.pos_bills (payment_status, business_date desc)
  where payment_status in ('PARTIALLY_PAID', 'UNPAID');

create index if not exists pos_bills_wallet_member_idx
  on public.pos_bills (wallet_member_uuid, created_at desc)
  where wallet_member_uuid is not null;

-- ==============================================================================
-- 2. Additive Columns & Constraints on `public.pos_bill_payments`
-- ==============================================================================

alter table public.pos_bill_payments
  add column if not exists wallet_transaction_id uuid null
    references public.wallet_transactions(id) on update restrict on delete restrict;

do $$
declare
  v_con record;
begin
  for v_con in
    select c.conname
    from pg_constraint c
    where c.conrelid = 'public.pos_bill_payments'::regclass
      and c.contype = 'c'
      and (
        c.conname in (
          'pos_bill_payments_method_check',
          'pos_bill_payments_entry_type_check',
          'pos_bill_payments_method_wallet_check',
          'pos_bill_payments_check',
          'pos_bill_payments_method_chk',
          'pos_bill_payments_entry_type_chk',
          'pos_bill_payments_wallet_link_chk',
          'pos_bill_payments_entry_amount_chk'
        )
        or (
          pg_get_constraintdef(c.oid) ~* '\y(method|entry_type|wallet_transaction_id)\y'
          and pg_get_constraintdef(c.oid) !~* '\y(bill_id|payment_group_id|recorded_at|mutation_id)\y'
        )
      )
  loop
    execute format('alter table public.pos_bill_payments drop constraint %I', v_con.conname);
  end loop;
end $$;

alter table public.pos_bill_payments
  add constraint pos_bill_payments_method_chk
    check (method in ('CASH', 'UPI', 'WALLET')),
  add constraint pos_bill_payments_entry_type_chk
    check (entry_type in ('INITIAL', 'SETTLEMENT_COLLECTION', 'CORRECTION_ADJUSTMENT')),
  add constraint pos_bill_payments_wallet_link_chk
    check (method <> 'WALLET' or wallet_transaction_id is not null),
  add constraint pos_bill_payments_entry_amount_chk
    check (
      (entry_type in ('INITIAL', 'SETTLEMENT_COLLECTION') and amount_inr > 0 and correction_id is null)
      or (entry_type = 'CORRECTION_ADJUSTMENT' and amount_inr <> 0 and correction_id is not null)
    );

-- ==============================================================================
-- 3. `public.wallet_transactions` POS Link & Duplicate-Debit Guard
-- ==============================================================================

alter table public.wallet_transactions
  add column if not exists pos_bill_id uuid null
    references public.pos_bills(id) on update restrict on delete restrict;

-- A single POS bill can never record two initial POS_BILL wallet debit entries,
-- while subsequent partial due settlements use source_type = 'POS_DUE_SETTLEMENT'.
create unique index if not exists wallet_transactions_unique_pos_bill_debit_idx
  on public.wallet_transactions (pos_bill_id)
  where pos_bill_id is not null
    and transaction_type = 'BILL_DEBIT'
    and source_type = 'POS_BILL';

-- ==============================================================================
-- 4. Atomic Settlement RPC — `public.rd_pos_create_bill_with_wallet`
--    Supports Full Wallet, Wallet + Cash, Wallet + UPI, Wallet + Cash + UPI,
--    bounded partial settlement (`PARTIALLY_PAID`), and Cash/UPI compatibility.
-- ==============================================================================

create or replace function public.rd_pos_create_bill_with_wallet(
  p_business_date date,
  p_customer_name text,
  p_customer_phone text,
  p_initial_subtotal_inr integer,
  p_extension_subtotal_inr integer,
  p_cash_amount_inr integer,
  p_upi_amount_inr integer,
  p_wallet_amount_inr bigint,
  p_wallet_member_uuid uuid,
  p_payment_mode text,
  p_mutation_id text,
  p_allow_partial_due boolean default false,
  p_note text default null,
  p_food_subtotal_inr integer default 0
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_uid text;
  v_now timestamptz := pg_catalog.now();
  v_total_inr bigint;
  v_received_inr bigint;
  v_due_inr bigint;
  v_status text;
  v_existing public.pos_bills%rowtype;
  v_member public.wallet_members%rowtype;
  v_wallet public.member_wallets%rowtype;
  v_wallet_tx_id uuid;
  v_bill_id uuid;
  v_bill_number text;
  v_pay_group_id uuid := pg_catalog.gen_random_uuid();
  v_prev_balance bigint;
  v_new_balance bigint;
  v_cash bigint := coalesce(p_cash_amount_inr, 0)::bigint;
  v_upi bigint := coalesce(p_upi_amount_inr, 0)::bigint;
  v_wallet_amt bigint := coalesce(p_wallet_amount_inr, 0);
  v_food bigint := coalesce(p_food_subtotal_inr, 0)::bigint;
  v_mut_id text := btrim(coalesce(p_mutation_id, ''));
  v_clean_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  v_actor_uid := public.rd_pos_require_staff();

  if length(v_mut_id) < 8 then
    raise exception 'A valid mutation_id is required.' using errcode = '22023';
  end if;

  if p_initial_subtotal_inr is null or p_initial_subtotal_inr < 0 then
    raise exception 'initial_subtotal_inr cannot be negative.' using errcode = '22023';
  end if;

  if coalesce(p_extension_subtotal_inr, 0) < 0
     or v_food < 0
     or v_cash < 0
     or v_upi < 0
     or v_wallet_amt < 0 then
    raise exception 'Payment and subtotal amounts cannot be negative.' using errcode = '22023';
  end if;

  v_total_inr := p_initial_subtotal_inr::bigint + coalesce(p_extension_subtotal_inr, 0)::bigint + v_food;
  if v_total_inr <= 0 then
    raise exception 'Bill total must be positive.' using errcode = '22023';
  end if;

  if p_payment_mode not in ('FULL_CASH', 'FULL_UPI', 'PARTIAL_CASH_UPI', 'FULL_WALLET', 'PARTIAL_WALLET') then
    raise exception 'Unsupported payment_mode %.', coalesce(p_payment_mode, '<null>') using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('rd_pos_create_bill_with_wallet:' || v_mut_id));

  -- Idempotent replay & conflicting payload guard
  select * into v_existing
  from public.pos_bills
  where mutation_id = v_mut_id;

  if found then
    if v_existing.total_amount_inr::bigint <> v_total_inr
       or v_existing.cash_paid_total_inr::bigint <> v_cash
       or v_existing.upi_paid_total_inr::bigint <> v_upi
       or coalesce(v_existing.wallet_paid_total_inr, 0)::bigint <> v_wallet_amt
       or v_existing.wallet_member_uuid is distinct from p_wallet_member_uuid
       or v_existing.payment_mode <> p_payment_mode then
      raise exception 'Idempotency key (mutation_id) has already been used with different bill details.'
        using errcode = '23505';
    end if;

    return jsonb_build_object(
      'idempotentReplay', true,
      'billId', v_existing.id,
      'billNumber', v_existing.bill_number,
      'paymentStatus', v_existing.payment_status,
      'totalAmountInr', v_existing.total_amount_inr,
      'foodSubtotalInr', v_existing.food_subtotal_inr,
      'cashPaidInr', v_existing.cash_paid_total_inr,
      'upiPaidInr', v_existing.upi_paid_total_inr,
      'walletPaidInr', v_existing.wallet_paid_total_inr,
      'totalReceivedInr', v_existing.total_received_inr,
      'amountDueInr', v_existing.amount_due_inr
    );
  end if;

  v_received_inr := v_cash + v_upi + v_wallet_amt;

  if v_received_inr > v_total_inr then
    raise exception 'Total payment (₹%) exceeds bill total (₹%).', v_received_inr, v_total_inr
      using errcode = '22023';
  end if;

  v_due_inr := v_total_inr - v_received_inr;
  if v_due_inr > 0 and not coalesce(p_allow_partial_due, false) then
    raise exception 'Payment incomplete. ₹% remaining. Collect the balance using Cash or UPI.', v_due_inr
      using errcode = '22023';
  end if;

  v_status := case
    when v_due_inr = 0 then 'PAID'
    when v_received_inr > 0 then 'PARTIALLY_PAID'
    else 'UNPAID'
  end;

  -- Enforce strict mode consistency matching table CHECK constraints.
  if (p_payment_mode = 'FULL_CASH' and (v_wallet_amt <> 0 or v_upi <> 0 or (v_status = 'PAID' and v_cash <> v_total_inr)))
     or (p_payment_mode = 'FULL_UPI' and (v_wallet_amt <> 0 or v_cash <> 0 or (v_status = 'PAID' and v_upi <> v_total_inr)))
     or (p_payment_mode = 'PARTIAL_CASH_UPI' and (v_wallet_amt <> 0 or v_cash <= 0 or v_upi <= 0))
     or (p_payment_mode = 'FULL_WALLET' and (p_wallet_member_uuid is null or v_cash <> 0 or v_upi <> 0 or (v_wallet_amt <= 0 and v_status <> 'UNPAID')))
     or (p_payment_mode = 'PARTIAL_WALLET' and (p_wallet_member_uuid is null or (v_wallet_amt <= 0 and v_cash <= 0 and v_upi <= 0 and v_status <> 'UNPAID'))) then
    raise exception 'Payment amounts do not match payment_mode %.', p_payment_mode using errcode = '22023';
  end if;

  -- Lock member & wallet strictly before debiting or inserting bill rows.
  if v_wallet_amt > 0 then
    if p_wallet_member_uuid is null then
      raise exception 'A wallet member must be selected for wallet payments.' using errcode = '22023';
    end if;

    select * into v_member
    from public.wallet_members
    where id = p_wallet_member_uuid
    for update;

    if not found then
      raise exception 'Wallet member not found.' using errcode = 'P0002';
    end if;

    if v_member.membership_status <> 'ACTIVE' then
      raise exception 'Wallet member membership is % and cannot be debited.', v_member.membership_status
        using errcode = '22023';
    end if;

    if v_member.expires_at <= v_now then
      raise exception 'Wallet member membership has expired and cannot be debited.'
        using errcode = '22023';
    end if;

    select * into v_wallet
    from public.member_wallets
    where member_uuid = p_wallet_member_uuid
    for update;

    if not found then
      raise exception 'Member wallet account not found.' using errcode = 'P0002';
    end if;

    if v_wallet.wallet_status <> 'ACTIVE' then
      raise exception 'Member wallet is % and cannot be debited.', v_wallet.wallet_status
        using errcode = '22023';
    end if;

    if v_wallet.balance_inr < v_wallet_amt then
      raise exception 'Wallet balance is insufficient. ₹% available; ₹% remaining. Collect the balance using Cash or UPI.',
        v_wallet.balance_inr,
        greatest(0::bigint, v_total_inr - v_wallet.balance_inr - v_cash - v_upi)
        using errcode = '22023';
    end if;

    v_prev_balance := v_wallet.balance_inr;
    v_new_balance := v_prev_balance - v_wallet_amt;
  end if;

  v_bill_number := public.rd_pos_next_rd_bill_id();

  insert into public.pos_bills (
    bill_number,
    business_date,
    customer_name,
    customer_phone,
    initial_subtotal_inr,
    extension_subtotal_inr,
    food_subtotal_inr,
    total_amount_inr,
    cash_paid_total_inr,
    upi_paid_total_inr,
    wallet_paid_total_inr,
    wallet_member_uuid,
    total_received_inr,
    amount_due_inr,
    payment_mode,
    payment_status,
    mutation_id,
    created_by,
    updated_by
  ) values (
    v_bill_number,
    coalesce(p_business_date, (v_now at time zone 'Asia/Kolkata')::date),
    coalesce(nullif(btrim(p_customer_name), ''), 'Walk-in Customer'),
    nullif(btrim(coalesce(p_customer_phone, '')), ''),
    p_initial_subtotal_inr,
    coalesce(p_extension_subtotal_inr, 0),
    v_food::integer,
    v_total_inr::integer,
    v_cash::integer,
    v_upi::integer,
    v_wallet_amt,
    p_wallet_member_uuid,
    v_received_inr::integer,
    v_due_inr,
    p_payment_mode,
    v_status,
    v_mut_id,
    v_actor_uid,
    v_actor_uid
  )
  returning id into v_bill_id;

  if v_wallet_amt > 0 then
    update public.member_wallets
    set balance_inr = v_new_balance, updated_at = v_now
    where id = v_wallet.id;

    insert into public.wallet_transactions (
      wallet_id,
      member_uuid,
      transaction_type,
      direction,
      amount_inr,
      previous_balance_inr,
      resulting_balance_inr,
      source_type,
      source_id,
      pos_bill_id,
      payment_method,
      payment_reference,
      idempotency_key,
      actor_uid,
      notes
    ) values (
      v_wallet.id,
      p_wallet_member_uuid,
      'BILL_DEBIT',
      'DEBIT',
      v_wallet_amt,
      v_prev_balance,
      v_new_balance,
      'POS_BILL',
      v_bill_id::text,
      v_bill_id,
      'WALLET',
      v_bill_number,
      'pos_bill:' || v_mut_id,
      v_actor_uid,
      v_clean_note
    )
    returning id into v_wallet_tx_id;

    insert into public.pos_bill_payments (
      bill_id,
      payment_group_id,
      entry_type,
      method,
      amount_inr,
      wallet_transaction_id,
      reference_note,
      actor_uid,
      mutation_id
    ) values (
      v_bill_id,
      v_pay_group_id,
      'INITIAL',
      'WALLET',
      v_wallet_amt::integer,
      v_wallet_tx_id,
      v_clean_note,
      v_actor_uid,
      v_mut_id
    );

    insert into public.wallet_member_audit (
      member_uuid,
      event_type,
      actor_uid,
      before_state,
      after_state,
      reason
    ) values (
      p_wallet_member_uuid,
      'BILL_DEBIT',
      v_actor_uid,
      jsonb_build_object('balanceInr', v_prev_balance),
      jsonb_build_object(
        'balanceInr', v_new_balance,
        'sourceType', 'POS_BILL',
        'billId', v_bill_id,
        'billNumber', v_bill_number,
        'walletAmountInr', v_wallet_amt,
        'walletTxId', v_wallet_tx_id
      ),
      'POS bill settlement ' || v_bill_number
    );
  end if;

  if v_cash > 0 then
    insert into public.pos_bill_payments (
      bill_id,
      payment_group_id,
      entry_type,
      method,
      amount_inr,
      reference_note,
      actor_uid,
      mutation_id
    ) values (
      v_bill_id,
      v_pay_group_id,
      'INITIAL',
      'CASH',
      v_cash::integer,
      v_clean_note,
      v_actor_uid,
      v_mut_id
    );
  end if;

  if v_upi > 0 then
    insert into public.pos_bill_payments (
      bill_id,
      payment_group_id,
      entry_type,
      method,
      amount_inr,
      reference_note,
      actor_uid,
      mutation_id
    ) values (
      v_bill_id,
      v_pay_group_id,
      'INITIAL',
      'UPI',
      v_upi::integer,
      v_clean_note,
      v_actor_uid,
      v_mut_id
    );
  end if;

  return jsonb_build_object(
    'idempotentReplay', false,
    'billId', v_bill_id,
    'billNumber', v_bill_number,
    'paymentStatus', v_status,
    'totalAmountInr', v_total_inr,
    'foodSubtotalInr', v_food,
    'cashPaidInr', v_cash,
    'upiPaidInr', v_upi,
    'walletPaidInr', v_wallet_amt,
    'totalReceivedInr', v_received_inr,
    'amountDueInr', v_due_inr,
    'walletTransactionId', v_wallet_tx_id,
    'walletBalanceAfterInr', v_new_balance
  );
end;
$$;

revoke all on function public.rd_pos_create_bill_with_wallet(date, text, text, integer, integer, integer, integer, bigint, uuid, text, text, boolean, text, integer) from public, anon;
grant execute on function public.rd_pos_create_bill_with_wallet(date, text, text, integer, integer, integer, integer, bigint, uuid, text, text, boolean, text, integer) to authenticated, service_role;

-- ==============================================================================
-- 5. Outstanding Balance Collection RPC — `public.rd_pos_resolve_payment_split`
-- ==============================================================================

create or replace function public.rd_pos_resolve_payment_split(
  p_bill_id uuid,
  p_cash_amount_inr integer,
  p_upi_amount_inr integer,
  p_wallet_amount_inr bigint,
  p_mutation_id text,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_uid text;
  v_now timestamptz := pg_catalog.now();
  v_mut_id text := btrim(coalesce(p_mutation_id, ''));
  v_clean_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_cash bigint := coalesce(p_cash_amount_inr, 0)::bigint;
  v_upi bigint := coalesce(p_upi_amount_inr, 0)::bigint;
  v_wallet_amt bigint := coalesce(p_wallet_amount_inr, 0);
  v_bill public.pos_bills%rowtype;
  v_member public.wallet_members%rowtype;
  v_wallet public.member_wallets%rowtype;
  v_pay_group_id uuid := pg_catalog.gen_random_uuid();
  v_collect_inr bigint;
  v_new_cash bigint;
  v_new_upi bigint;
  v_new_wallet bigint;
  v_new_mode text;
  v_new_received bigint;
  v_new_due bigint;
  v_new_status text;
  v_prev_balance bigint;
  v_new_balance bigint;
  v_wallet_tx_id uuid;
  v_existing_count integer := 0;
  v_existing_bill_id uuid;
  v_existing_cash bigint := 0;
  v_existing_upi bigint := 0;
  v_existing_wallet bigint := 0;
begin
  v_actor_uid := public.rd_pos_require_staff();

  if p_bill_id is null then
    raise exception 'bill_id is required.' using errcode = '22023';
  end if;

  if length(v_mut_id) < 8 then
    raise exception 'A valid mutation_id is required.' using errcode = '22023';
  end if;

  if v_cash < 0 or v_upi < 0 or v_wallet_amt < 0 then
    raise exception 'Collection amounts cannot be negative.' using errcode = '22023';
  end if;

  v_collect_inr := v_cash + v_upi + v_wallet_amt;
  if v_collect_inr <= 0 then
    raise exception 'At least one positive payment amount is required.' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('rd_pos_resolve_payment_split:' || v_mut_id));

  -- Check existing mutation rows for idempotent replay vs conflicting reuse
  select
    count(*)::integer,
    case when count(distinct bill_id) = 1 then min(bill_id::text)::uuid else null end,
    coalesce(sum(amount_inr) filter (where method = 'CASH'), 0)::bigint,
    coalesce(sum(amount_inr) filter (where method = 'UPI'), 0)::bigint,
    coalesce(sum(amount_inr) filter (where method = 'WALLET'), 0)::bigint
  into
    v_existing_count,
    v_existing_bill_id,
    v_existing_cash,
    v_existing_upi,
    v_existing_wallet
  from public.pos_bill_payments
  where mutation_id = v_mut_id;

  select * into v_bill
  from public.pos_bills
  where id = p_bill_id
  for update;

  if not found then
    raise exception 'POS bill not found.' using errcode = 'P0002';
  end if;

  if v_existing_count > 0 then
    if v_existing_bill_id is distinct from p_bill_id
       or v_existing_cash <> v_cash
       or v_existing_upi <> v_upi
       or v_existing_wallet <> v_wallet_amt then
      raise exception 'Idempotency key (mutation_id) has already been used with different collection details.'
        using errcode = '23505';
    end if;

    return jsonb_build_object(
      'idempotentReplay', true,
      'billId', v_bill.id,
      'billNumber', v_bill.bill_number,
      'paymentStatus', v_bill.payment_status,
      'totalReceivedInr', v_bill.total_received_inr,
      'amountDueInr', v_bill.amount_due_inr
    );
  end if;

  if v_bill.amount_due_inr <= 0 then
    raise exception 'Bill % is already fully paid.', v_bill.bill_number using errcode = '22023';
  end if;

  if v_collect_inr > v_bill.amount_due_inr then
    raise exception 'Collection (₹%) exceeds remaining amount due (₹%).', v_collect_inr, v_bill.amount_due_inr
      using errcode = '22023';
  end if;

  if v_wallet_amt > 0 then
    if v_bill.wallet_member_uuid is null then
      raise exception 'Bill % has no attached wallet member.', v_bill.bill_number using errcode = '22023';
    end if;

    select * into v_member
    from public.wallet_members
    where id = v_bill.wallet_member_uuid
    for update;

    if not found or v_member.membership_status <> 'ACTIVE' or v_member.expires_at <= v_now then
      raise exception 'Attached wallet member membership is unavailable or expired for debit.' using errcode = '22023';
    end if;

    select * into v_wallet
    from public.member_wallets
    where member_uuid = v_bill.wallet_member_uuid
    for update;

    if not found or v_wallet.wallet_status <> 'ACTIVE' then
      raise exception 'Attached member wallet is unavailable.' using errcode = '22023';
    end if;

    if v_wallet.balance_inr < v_wallet_amt then
      raise exception 'Wallet balance is insufficient. ₹% available; ₹% remaining. Collect the balance using Cash or UPI.',
        v_wallet.balance_inr,
        greatest(0::bigint, v_bill.amount_due_inr::bigint - v_wallet.balance_inr - v_cash - v_upi)
        using errcode = '22023';
    end if;

    v_prev_balance := v_wallet.balance_inr;
    v_new_balance := v_prev_balance - v_wallet_amt;

    update public.member_wallets
    set balance_inr = v_new_balance, updated_at = v_now
    where id = v_wallet.id;

    insert into public.wallet_transactions (
      wallet_id,
      member_uuid,
      transaction_type,
      direction,
      amount_inr,
      previous_balance_inr,
      resulting_balance_inr,
      source_type,
      source_id,
      pos_bill_id,
      payment_method,
      payment_reference,
      idempotency_key,
      actor_uid,
      notes
    ) values (
      v_wallet.id,
      v_bill.wallet_member_uuid,
      'BILL_DEBIT',
      'DEBIT',
      v_wallet_amt,
      v_prev_balance,
      v_new_balance,
      'POS_DUE_SETTLEMENT',
      v_bill.id::text,
      v_bill.id,
      'WALLET',
      v_bill.bill_number,
      'pos_resolve:' || v_mut_id,
      v_actor_uid,
      v_clean_note
    )
    returning id into v_wallet_tx_id;

    insert into public.pos_bill_payments (
      bill_id,
      payment_group_id,
      entry_type,
      method,
      amount_inr,
      wallet_transaction_id,
      reference_note,
      actor_uid,
      mutation_id
    ) values (
      v_bill.id,
      v_pay_group_id,
      'SETTLEMENT_COLLECTION',
      'WALLET',
      v_wallet_amt::integer,
      v_wallet_tx_id,
      v_clean_note,
      v_actor_uid,
      v_mut_id
    );

    insert into public.wallet_member_audit (
      member_uuid,
      event_type,
      actor_uid,
      before_state,
      after_state,
      reason
    ) values (
      v_bill.wallet_member_uuid,
      'BILL_DEBIT',
      v_actor_uid,
      jsonb_build_object('balanceInr', v_prev_balance),
      jsonb_build_object(
        'balanceInr', v_new_balance,
        'sourceType', 'POS_DUE_SETTLEMENT',
        'billId', v_bill.id,
        'billNumber', v_bill.bill_number,
        'walletAmountInr', v_wallet_amt,
        'walletTxId', v_wallet_tx_id
      ),
      'POS receivable settlement ' || v_bill.bill_number
    );
  end if;

  if v_cash > 0 then
    insert into public.pos_bill_payments (
      bill_id,
      payment_group_id,
      entry_type,
      method,
      amount_inr,
      reference_note,
      actor_uid,
      mutation_id
    ) values (
      v_bill.id,
      v_pay_group_id,
      'SETTLEMENT_COLLECTION',
      'CASH',
      v_cash::integer,
      v_clean_note,
      v_actor_uid,
      v_mut_id
    );
  end if;

  if v_upi > 0 then
    insert into public.pos_bill_payments (
      bill_id,
      payment_group_id,
      entry_type,
      method,
      amount_inr,
      reference_note,
      actor_uid,
      mutation_id
    ) values (
      v_bill.id,
      v_pay_group_id,
      'SETTLEMENT_COLLECTION',
      'UPI',
      v_upi::integer,
      v_clean_note,
      v_actor_uid,
      v_mut_id
    );
  end if;

  v_new_cash := v_bill.cash_paid_total_inr::bigint + v_cash;
  v_new_upi := v_bill.upi_paid_total_inr::bigint + v_upi;
  v_new_wallet := coalesce(v_bill.wallet_paid_total_inr, 0)::bigint + v_wallet_amt;
  v_new_received := v_bill.total_received_inr::bigint + v_collect_inr;
  v_new_due := v_bill.total_amount_inr::bigint - v_new_received;
  v_new_status := case when v_new_due = 0 then 'PAID' else 'PARTIALLY_PAID' end;
  v_new_mode := case
    when v_new_wallet > 0 and v_new_cash = 0 and v_new_upi = 0 then 'FULL_WALLET'
    when v_new_wallet > 0 then 'PARTIAL_WALLET'
    when v_new_cash > 0 and v_new_upi > 0 then 'PARTIAL_CASH_UPI'
    when v_new_upi > 0 then 'FULL_UPI'
    when v_new_cash > 0 then 'FULL_CASH'
    else v_bill.payment_mode
  end;

  -- Authorize controlled bill balance update through `pos_bills_guard`
  perform pg_catalog.set_config('rd_pos.allow_correction_update', 'on', true);

  update public.pos_bills
  set
    cash_paid_total_inr = v_new_cash::integer,
    upi_paid_total_inr = v_new_upi::integer,
    wallet_paid_total_inr = v_new_wallet,
    total_received_inr = v_new_received::integer,
    amount_due_inr = v_new_due,
    payment_mode = v_new_mode,
    payment_status = v_new_status,
    version = version + 1,
    updated_by = v_actor_uid,
    updated_at = v_now
  where id = v_bill.id;

  perform pg_catalog.set_config('rd_pos.allow_correction_update', 'off', true);

  return jsonb_build_object(
    'idempotentReplay', false,
    'billId', v_bill.id,
    'billNumber', v_bill.bill_number,
    'paymentMode', v_new_mode,
    'paymentStatus', v_new_status,
    'totalReceivedInr', v_new_received,
    'amountDueInr', v_new_due,
    'walletTransactionId', v_wallet_tx_id,
    'walletBalanceAfterInr', v_new_balance
  );
exception when others then
  perform pg_catalog.set_config('rd_pos.allow_correction_update', 'off', true);
  raise;
end;
$$;

revoke all on function public.rd_pos_resolve_payment_split(uuid, integer, integer, bigint, text, text) from public, anon;
grant execute on function public.rd_pos_resolve_payment_split(uuid, integer, integer, bigint, text, text) to authenticated, service_role;

-- ==============================================================================
-- 6. Admin-Only Reconciliation Summary RPC (Separates Sales, Collections, Receivables)
-- ==============================================================================

create or replace function public.rd_pos_get_financial_reconciliation(
  p_start_date date,
  p_end_date date
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_sales bigint;
  v_cash bigint;
  v_upi bigint;
  v_wallet_debits bigint;
  v_receivables bigint;
  v_topups_cash bigint;
  v_topups_upi bigint;
begin
  perform rd_internal.require_rd_admin();

  if p_start_date is null or p_end_date is null or p_start_date > p_end_date then
    raise exception 'Valid start and end dates (start <= end) are required.' using errcode = '22023';
  end if;

  select
    coalesce(sum(total_amount_inr), 0),
    coalesce(sum(cash_paid_total_inr), 0),
    coalesce(sum(upi_paid_total_inr), 0),
    coalesce(sum(wallet_paid_total_inr), 0),
    coalesce(sum(amount_due_inr), 0)
  into v_sales, v_cash, v_upi, v_wallet_debits, v_receivables
  from public.pos_bills
  where business_date between p_start_date and p_end_date;

  select
    coalesce(sum(case when payment_method = 'CASH' then amount_inr else 0 end), 0),
    coalesce(sum(case when payment_method = 'UPI' then amount_inr else 0 end), 0)
  into v_topups_cash, v_topups_upi
  from public.wallet_transactions
  where direction = 'CREDIT'
    and transaction_type in ('TOP_UP', 'OPENING_CREDIT')
    and (created_at at time zone 'Asia/Kolkata')::date between p_start_date and p_end_date;

  return jsonb_build_object(
    'totalSalesInr', v_sales,
    'posCashCollectedInr', v_cash,
    'posUpiCollectedInr', v_upi,
    'walletDebitsAppliedInr', v_wallet_debits,
    'outstandingReceivablesInr', v_receivables,
    'walletTopupsCashCollectedInr', v_topups_cash,
    'walletTopupsUpiCollectedInr', v_topups_upi
  );
end;
$$;

revoke all on function public.rd_pos_get_financial_reconciliation(date, date) from public, anon;
grant execute on function public.rd_pos_get_financial_reconciliation(date, date) to authenticated, service_role;

commit;
