-- ==============================================================================
-- Migration: 20261225053651_rd_wallet_topup_optional_upi_reference.sql
-- STATUS: ALREADY APPLIED REMOTELY ON rd-time-webapp (dlswlqfmxmcbqtdzsfjf).
-- DO NOT REAPPLY TO PRODUCTION.
--
-- Reproducible clean-database migration updating:
--   public.rd_wallet_record_topup(uuid, bigint, text, text, text, text)
-- so that p_payment_reference is OPTIONAL (may be NULL) for UPI top-ups.
--
-- Guarantees preserved:
--   1. Authenticated non-anonymous RD staff required via rd_pos_require_staff().
--   2. Row-level wallet lock (`FOR UPDATE`) serializes concurrent credits.
--   3. CASH or UPI only; positive whole INR amount between 1 and 50000.
--   4. Idempotency key prevents duplicate crediting and rejects payload conflicts.
--   5. Partial unique index still prevents duplicate non-NULL UPI references.
--   6. Payment method, amount, timestamp, actor_uid, wallet_transactions row,
--      and wallet_member_audit row are still saved atomically.
-- ==============================================================================

begin;

-- Ensure partial unique index ignores NULL / blank references (only enforces uniqueness when provided).
create unique index if not exists wallet_transactions_unique_upi_topup_ref_idx
  on public.wallet_transactions (lower(btrim(payment_reference)))
  where tx_type = 'TOPUP_UPI'
    and status = 'COMPLETED'
    and payment_reference is not null
    and btrim(payment_reference) <> '';

create or replace function public.rd_wallet_record_topup(
  p_member_uuid uuid,
  p_amount_inr bigint,
  p_payment_method text,
  p_payment_reference text default null,
  p_idempotency_key text default null,
  p_notes text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor text := public.rd_pos_require_staff();
  v_method text := upper(btrim(coalesce(p_payment_method, '')));
  v_ref text := nullif(btrim(coalesce(p_payment_reference, '')), '');
  v_idem text := btrim(coalesce(p_idempotency_key, ''));
  v_notes text := nullif(btrim(coalesce(p_notes, '')), '');
  v_fingerprint text;
  v_existing public.wallet_transactions;
  v_member public.wallet_members;
  v_wallet public.member_wallets;
  v_prev_balance bigint;
  v_new_balance bigint;
  v_tx public.wallet_transactions;
begin
  if p_member_uuid is null then
    raise exception 'Member UUID is required.' using errcode = '22023';
  end if;
  if p_amount_inr is null or p_amount_inr < 1 or p_amount_inr > 50000 then
    raise exception 'Top-up amount must be a whole rupee amount between 1 and 50000.' using errcode = '22023';
  end if;
  if v_method not in ('CASH', 'UPI') then
    raise exception 'Top-up payment method must be CASH or UPI.' using errcode = '22023';
  end if;
  if v_ref is not null and (length(v_ref) < 4 or length(v_ref) > 100) then
    raise exception 'When provided, UPI reference must be between 4 and 100 characters.' using errcode = '22023';
  end if;
  if v_idem = '' then
    raise exception 'Idempotency key is required.' using errcode = '22023';
  end if;

  v_fingerprint := p_member_uuid::text || '|' || p_amount_inr::text || '|' || v_method || '|' || coalesce(lower(v_ref), '');

  -- 1. Check idempotency key first (exact replay vs conflicting payload)
  select * into v_existing
  from public.wallet_transactions
  where idempotency_key = v_idem;

  if found then
    if coalesce(v_existing.request_fingerprint, '') <> v_fingerprint then
      raise exception 'Idempotency key has already been used with different payment details.' using errcode = '23505';
    end if;

    return jsonb_build_object(
      'ok', true,
      'replayed', true,
      'transactionId', v_existing.id,
      'memberUuid', v_existing.member_uuid,
      'amountInr', v_existing.amount_inr,
      'previousBalanceInr', v_existing.previous_balance_inr,
      'balanceInr', v_existing.balance_after_inr,
      'paymentMethod', v_existing.payment_method,
      'paymentReference', v_existing.payment_reference,
      'createdAt', v_existing.created_at
    );
  end if;

  -- 2. Prevent duplicate non-NULL manual/provider UPI reference across distinct top-ups
  if v_method = 'UPI' and v_ref is not null then
    if exists (
      select 1
      from public.wallet_transactions
      where tx_type = 'TOPUP_UPI'
        and status = 'COMPLETED'
        and payment_reference is not null
        and lower(btrim(payment_reference)) = lower(v_ref)
    ) then
      raise exception 'This UPI transaction reference has already been used for another top-up.' using errcode = '23505';
    end if;
  end if;

  -- 3. Validate member & lock wallet row atomically
  select * into v_member
  from public.wallet_members
  where id = p_member_uuid;

  if not found then
    raise exception 'Member card not found.' using errcode = 'P0002';
  end if;
  if v_member.membership_status in ('BLOCKED', 'ARCHIVED') then
    raise exception 'Cannot top up a blocked or archived member pass.' using errcode = '42501';
  end if;
  if v_member.membership_status = 'EXPIRED' or v_member.expires_at < now() then
    raise exception 'Cannot top up an expired membership pass. Renew it first.' using errcode = '42501';
  end if;

  select * into v_wallet
  from public.member_wallets
  where member_uuid = p_member_uuid
  for update;

  if not found then
    raise exception 'Member wallet account not found.' using errcode = 'P0002';
  end if;
  if v_wallet.wallet_status <> 'ACTIVE' then
    raise exception 'Member wallet is not active.' using errcode = '42501';
  end if;

  v_prev_balance := v_wallet.balance_inr;
  v_new_balance := v_prev_balance + p_amount_inr;

  update public.member_wallets
  set balance_inr = v_new_balance,
      updated_at = now()
  where id = v_wallet.id;

  insert into public.wallet_transactions (
    wallet_id, member_uuid, direction, tx_type, status,
    amount_inr, previous_balance_inr, balance_after_inr,
    payment_method, payment_reference, idempotency_key,
    request_fingerprint, notes, actor_uid
  )
  values (
    v_wallet.id, p_member_uuid, 'CREDIT',
    case when v_method = 'UPI' then 'TOPUP_UPI' else 'TOPUP_CASH' end,
    'COMPLETED',
    p_amount_inr, v_prev_balance, v_new_balance,
    v_method, v_ref, v_idem,
    v_fingerprint, v_notes, v_actor
  )
  returning * into v_tx;

  insert into public.wallet_member_audit (
    member_uuid, action_type, reason, metadata, actor_uid
  )
  values (
    p_member_uuid, 'WALLET_TOPUP',
    coalesce(v_notes, 'Staff-confirmed ' || v_method || ' top-up'),
    jsonb_build_object(
      'transactionId', v_tx.id,
      'amountInr', p_amount_inr,
      'paymentMethod', v_method,
      'paymentReference', v_ref,
      'previousBalanceInr', v_prev_balance,
      'balanceInr', v_new_balance
    ),
    v_actor
  );

  return jsonb_build_object(
    'ok', true,
    'replayed', false,
    'transactionId', v_tx.id,
    'memberUuid', v_tx.member_uuid,
    'amountInr', v_tx.amount_inr,
    'previousBalanceInr', v_tx.previous_balance_inr,
    'balanceInr', v_tx.balance_after_inr,
    'paymentMethod', v_tx.payment_method,
    'paymentReference', v_tx.payment_reference,
    'createdAt', v_tx.created_at
  );
end;
$$;

revoke all on function public.rd_wallet_record_topup(uuid, bigint, text, text, text, text) from public, anon;
grant execute on function public.rd_wallet_record_topup(uuid, bigint, text, text, text, text) to authenticated, service_role;

commit;
