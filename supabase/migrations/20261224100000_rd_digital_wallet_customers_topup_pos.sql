-- ==============================================================================
-- Migration: 20261224100000_rd_digital_wallet_customers_topup_pos.sql
-- RD TIME DASHBOARD — DIGITAL WALLET CUSTOMERS, WALLET TOP-UP & POS WALLET SETTLEMENT
--
-- Forward-only, idempotent additive migration preserving all prior migrations.
--
-- Adds:
--   1. Customer / Person entity (`public.wallet_customers`) + nullable
--      `wallet_members.customer_id` FK supporting multiple independent
--      membership cards & isolated wallets per shared mobile number.
--   2. Staff-gated `rd_lookup_wallet_phone_matches(text)` + updated
--      `rd_register_wallet_member(jsonb)` with explicit `customerId` linking
--      or `createSeparateCustomer` creation (never silently overwriting cards).
--   3. Authoritative `rd_topup_wallet_member(text, integer, text, text, text)`
--      RPC with row-level lock, idempotency, and append-only ledger credit.
--   4. Atomic POS Wallet Settlement (`FULL_WALLET`, `PARTIAL_WALLET`) across
--      `pos_bills`, `pos_bill_payments`, `pos_bill_deletion_audit`,
--      `rd_pos_create_bill`, `rd_pos_correct_bill`, `rd_pos_delete_bill`,
--      `rd_pos_bill_json`, `rd_pos_list_bills`, and `rd_pos_get_financials`.
-- ==============================================================================

begin;

-- ==============================================================================
-- 1. Customer / Person Table (`public.wallet_customers`) & Membership Link
-- ==============================================================================

create table if not exists public.wallet_customers (
  id uuid primary key default gen_random_uuid(),
  full_name text not null check (length(btrim(full_name)) between 1 and 120),
  phone text,
  phone_digits text,
  email text,
  notes text,
  created_by text,
  updated_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_wallet_customers_phone_digits
  on public.wallet_customers (phone_digits)
  where phone_digits is not null;

drop trigger if exists wallet_customers_set_updated_at on public.wallet_customers;
create trigger wallet_customers_set_updated_at
before update on public.wallet_customers
for each row execute function public.set_updated_at();

alter table public.wallet_customers enable row level security;
alter table public.wallet_customers force row level security;

revoke all on table public.wallet_customers from public, anon, authenticated;
grant select on table public.wallet_customers to authenticated;
grant all on table public.wallet_customers to service_role;

drop policy if exists wallet_customers_staff_select on public.wallet_customers;
create policy wallet_customers_staff_select
  on public.wallet_customers
  for select
  to authenticated
  using (
    public.is_rd_firebase_staff()
    and coalesce(auth.jwt()->'firebase'->>'sign_in_provider', '') <> 'anonymous'
  );

alter table public.wallet_members
  add column if not exists customer_id uuid references public.wallet_customers(id) on delete set null;

create index if not exists idx_wallet_members_customer_id
  on public.wallet_members (customer_id)
  where customer_id is not null;

-- Idempotent one-time customer backfill for existing wallet_members rows
do $$
declare
  v_wm record;
  v_digits text;
  v_customer_id uuid;
begin
  for v_wm in
    select id, full_name, phone, email, created_by, updated_by
    from public.wallet_members
    where customer_id is null
    order by created_at asc, id asc
  loop
    v_digits := nullif(regexp_replace(coalesce(v_wm.phone, ''), '[^0-9]', '', 'g'), '');
    v_customer_id := null;

    if v_digits is not null then
      select wc.id
      into v_customer_id
      from public.wallet_customers wc
      where wc.phone_digits = v_digits
        and lower(btrim(wc.full_name)) = lower(btrim(v_wm.full_name))
      limit 1;
    end if;

    if v_customer_id is null then
      insert into public.wallet_customers (
        full_name, phone, phone_digits, email, created_by, updated_by
      ) values (
        v_wm.full_name,
        v_wm.phone,
        v_digits,
        v_wm.email,
        coalesce(v_wm.created_by, 'migration_backfill'),
        coalesce(v_wm.updated_by, 'migration_backfill')
      )
      returning id into v_customer_id;
    end if;

    update public.wallet_members
    set customer_id = v_customer_id
    where id = v_wm.id
      and customer_id is null;
  end loop;
end $$;

-- ==============================================================================
-- 2. Member Serialization Including Customer ID & Shared-Phone Card Count
-- ==============================================================================

create or replace function public.rd_wallet_member_row_to_json(
  p_wm public.wallet_members,
  p_mw public.member_wallets,
  p_reminder_days integer default 7
)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
    'id', p_wm.id,
    'customerId', p_wm.customer_id::text,
    'memberCode', p_wm.member_code,
    'cardLast4', p_wm.card_last4,
    'fullName', p_wm.full_name,
    'phone', p_wm.phone,
    'email', p_wm.email,
    'gamerUsername', p_wm.gamer_username,
    'avatarUrl', p_wm.avatar_url,
    'cardTheme', case p_wm.card_theme
      when 'sunset' then 'muted_apricot'
      when 'obsidian' then 'deep_plum'
      when 'ivory' then 'warm_pearl'
      when 'mint' then 'soft_mint'
      else p_wm.card_theme
    end,
    'status', public.rd_wallet_effective_status(p_wm.status, p_wm.expires_at, p_reminder_days),
    'storedStatus', p_wm.status,
    'balanceInr', coalesce(p_mw.balance_inr, 0),
    'activatedAtIso', p_wm.activated_at,
    'expiresAtIso', p_wm.expires_at,
    'isActiveWallet', coalesce(p_mw.is_active, true),
    'sharedPhoneCardCount', coalesce((
      select count(*)::integer
      from public.wallet_members sibling
      where nullif(regexp_replace(coalesce(p_wm.phone, ''), '[^0-9]', '', 'g'), '') is not null
        and regexp_replace(coalesce(sibling.phone, ''), '[^0-9]', '', 'g')
          = regexp_replace(coalesce(p_wm.phone, ''), '[^0-9]', '', 'g')
    ), 1),
    'updatedAtIso', greatest(p_wm.updated_at, coalesce(p_mw.updated_at, p_wm.updated_at))
  );
$$;

revoke all on function public.rd_wallet_member_row_to_json(public.wallet_members, public.member_wallets, integer) from public, anon, authenticated;
grant execute on function public.rd_wallet_member_row_to_json(public.wallet_members, public.member_wallets, integer) to service_role;

-- ==============================================================================
-- 3. Phone Lookup RPC (`rd_lookup_wallet_phone_matches`) & Multi-Card Registration
-- ==============================================================================

create or replace function public.rd_lookup_wallet_phone_matches(p_phone text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_digits text := regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g');
  v_reminder_days integer := 7;
  v_cards jsonb := '[]'::jsonb;
  v_customers jsonb := '[]'::jsonb;
begin
  perform public.rd_wallet_require_staff();

  if length(v_digits) < 6 then
    return jsonb_build_object(
      'phoneDigits', v_digits,
      'customers', '[]'::jsonb,
      'cards', '[]'::jsonb
    );
  end if;

  select greatest(1, least(coalesce(ws.expiry_reminder_days, 7), 60))
  into v_reminder_days
  from public.wallet_settings ws
  where ws.id = 'default'
  limit 1;
  v_reminder_days := coalesce(v_reminder_days, 7);

  select coalesce(jsonb_agg(row_json order by created_at desc, member_code asc), '[]'::jsonb)
  into v_cards
  from (
    select
      wm.created_at,
      wm.member_code,
      public.rd_wallet_member_row_to_json(wm, mw, v_reminder_days) as row_json
    from public.wallet_members wm
    join public.member_wallets mw on mw.member_id = wm.id
    where regexp_replace(coalesce(wm.phone, ''), '[^0-9]', '', 'g') = v_digits
       or (
         length(v_digits) = 10
         and right(regexp_replace(coalesce(wm.phone, ''), '[^0-9]', '', 'g'), 10) = v_digits
       )
  ) matches_q;

  select coalesce(jsonb_agg(cust_json order by card_count desc, full_name asc), '[]'::jsonb)
  into v_customers
  from (
    select
      wc.full_name,
      count(wm.id)::integer as card_count,
      jsonb_build_object(
        'id', wc.id::text,
        'fullName', wc.full_name,
        'phone', wc.phone,
        'email', wc.email,
        'cardCount', count(wm.id)::integer,
        'memberCodes', coalesce(jsonb_agg(wm.member_code order by wm.created_at asc) filter (where wm.id is not null), '[]'::jsonb)
      ) as cust_json
    from public.wallet_customers wc
    left join public.wallet_members wm on wm.customer_id = wc.id
    where wc.phone_digits = v_digits
       or (length(v_digits) = 10 and right(coalesce(wc.phone_digits, ''), 10) = v_digits)
    group by wc.id, wc.full_name, wc.phone, wc.email
  ) cust_q;

  return jsonb_build_object(
    'phoneDigits', v_digits,
    'customers', v_customers,
    'cards', v_cards
  );
end;
$$;

revoke all on function public.rd_lookup_wallet_phone_matches(text) from public, anon;
grant execute on function public.rd_lookup_wallet_phone_matches(text) to authenticated, service_role;

create or replace function public.rd_register_wallet_member(p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor_uid text;
  v_full_name text;
  v_phone text;
  v_phone_digits text;
  v_email text;
  v_gamer_username text;
  v_avatar_url text;
  v_validity_months integer;
  v_opening_balance_inr integer := 0;
  v_opening_method text := 'CASH';
  v_opening_tx_type text;
  v_idempotency_key text;
  v_req_customer_id_raw text;
  v_create_separate_customer boolean := true;
  v_customer_id uuid := null;
  v_reminder_days integer := 7;
  v_existing_member public.wallet_members%rowtype;
  v_existing_wallet public.member_wallets%rowtype;
  v_member_code text;
  v_card_last4 text;
  v_card_theme text;
  v_activated_at timestamptz;
  v_expires_at timestamptz;
  v_inserted_member public.wallet_members%rowtype;
  v_inserted_wallet public.member_wallets%rowtype;
begin
  v_actor_uid := public.rd_wallet_require_staff();

  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Registration payload object is required.' using errcode = '22023';
  end if;

  v_idempotency_key := nullif(btrim(coalesce(p_payload->>'idempotencyKey', '')), '');
  if v_idempotency_key is not null and length(v_idempotency_key) > 128 then
    raise exception 'Invalid idempotencyKey length.' using errcode = '22023';
  end if;

  select greatest(1, least(coalesce(ws.expiry_reminder_days, 7), 60))
  into v_reminder_days
  from public.wallet_settings ws
  where ws.id = 'default'
  limit 1;
  v_reminder_days := coalesce(v_reminder_days, 7);

  if v_idempotency_key is not null then
    select *
    into v_existing_member
    from public.wallet_members wm
    where wm.idempotency_key = v_idempotency_key
    limit 1;

    if found then
      select *
      into v_existing_wallet
      from public.member_wallets mw
      where mw.member_id = v_existing_member.id
      limit 1;

      insert into public.wallet_member_audit (
        member_id, action_type, actor_uid, idempotency_key, metadata
      ) values (
        v_existing_member.id,
        'IDEMPOTENT_REPLAY',
        v_actor_uid,
        v_idempotency_key,
        jsonb_build_object('operation', 'REGISTER')
      );

      return jsonb_build_object(
        'member', public.rd_wallet_member_row_to_json(v_existing_member, v_existing_wallet, v_reminder_days),
        'idempotentReplay', true
      );
    end if;
  end if;

  v_full_name := btrim(coalesce(p_payload->>'fullName', ''));
  if length(v_full_name) < 2 or length(v_full_name) > 120 then
    raise exception 'Full name must be between 2 and 120 characters.' using errcode = '22023';
  end if;

  v_phone := btrim(coalesce(p_payload->>'phone', ''));
  v_phone_digits := regexp_replace(v_phone, '[^0-9]', '', 'g');
  if length(v_phone_digits) < 6 or length(v_phone_digits) > 15 then
    raise exception 'A valid mobile number (6 to 15 digits) is required.' using errcode = '22023';
  end if;

  v_email := nullif(btrim(coalesce(p_payload->>'email', '')), '');
  if v_email is not null and (length(v_email) > 160 or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$') then
    raise exception 'Please enter a valid email address or leave it blank.' using errcode = '22023';
  end if;

  v_gamer_username := nullif(btrim(coalesce(p_payload->>'gamerUsername', '')), '');
  if v_gamer_username is not null and (length(v_gamer_username) < 2 or length(v_gamer_username) > 64) then
    raise exception 'Gamer username must be between 2 and 64 characters.' using errcode = '22023';
  end if;

  v_avatar_url := nullif(btrim(coalesce(p_payload->>'avatarUrl', '')), '');
  if v_avatar_url is not null and not public.rd_wallet_is_valid_avatar_ref(v_avatar_url) then
    raise exception 'Invalid avatar image reference.' using errcode = '22023';
  end if;

  v_validity_months := coalesce((p_payload->>'validityMonths')::integer, 12);
  if v_validity_months not in (1, 3, 6, 12) then
    raise exception 'Membership duration must be 1, 3, 6, or 12 months.' using errcode = '22023';
  end if;

  if p_payload ? 'openingBalanceInr' and nullif(btrim(coalesce(p_payload->>'openingBalanceInr', '')), '') is not null then
    if btrim(p_payload->>'openingBalanceInr') !~ '^[0-9]+$' then
      raise exception 'Opening wallet top-up must be a whole INR amount.' using errcode = '22023';
    end if;
    v_opening_balance_inr := (p_payload->>'openingBalanceInr')::integer;
    if v_opening_balance_inr < 0 or v_opening_balance_inr > 50000 then
      raise exception 'Opening wallet top-up must be between ₹0 and ₹50,000.' using errcode = '22023';
    end if;
  end if;

  if v_opening_balance_inr > 0 then
    v_opening_method := upper(btrim(coalesce(nullif(p_payload->>'openingPaymentMethod', ''), 'CASH')));
    if v_opening_method not in ('CASH', 'UPI') then
      raise exception 'Opening wallet payment method must be CASH or UPI.' using errcode = '22023';
    end if;
    v_opening_tx_type := case v_opening_method when 'UPI' then 'TOPUP_UPI' else 'TOPUP_CASH' end;
  end if;

  -- Customer / Person resolution (explicit link OR distinct person profile sharing phone)
  v_req_customer_id_raw := nullif(btrim(coalesce(p_payload->>'customerId', '')), '');
  v_create_separate_customer := coalesce((p_payload->>'createSeparateCustomer')::boolean, v_req_customer_id_raw is null);

  if v_req_customer_id_raw is not null and not v_create_separate_customer then
    begin
      select wc.id
      into v_customer_id
      from public.wallet_customers wc
      where wc.id = v_req_customer_id_raw::uuid
      limit 1;
    exception when invalid_text_representation then
      raise exception 'Invalid customerId reference.' using errcode = '22023';
    end;

    if v_customer_id is null then
      raise exception 'Selected customer profile was not found.' using errcode = 'P0002';
    end if;
  else
    insert into public.wallet_customers (
      full_name, phone, phone_digits, email, created_by, updated_by
    ) values (
      v_full_name, v_phone_digits, v_phone_digits, v_email, v_actor_uid, v_actor_uid
    )
    returning id into v_customer_id;
  end if;

  -- Authoritative server-generated Member ID (never uses client input)
  v_member_code := public.rd_wallet_allocate_member_code();
  v_card_last4 := lpad(right(regexp_replace(v_member_code, '[^0-9]', '', 'g'), 4), 4, '0');
  v_card_theme := public.rd_wallet_pick_next_card_theme();
  v_activated_at := now();
  v_expires_at := public.rd_wallet_add_calendar_months_ist(v_activated_at, v_validity_months);

  insert into public.wallet_members (
    customer_id,
    member_code,
    card_last4,
    full_name,
    phone,
    email,
    gamer_username,
    avatar_url,
    card_theme,
    status,
    activated_at,
    expires_at,
    idempotency_key,
    created_by,
    updated_by
  )
  values (
    v_customer_id,
    v_member_code,
    v_card_last4,
    v_full_name,
    v_phone_digits,
    v_email,
    v_gamer_username,
    v_avatar_url,
    v_card_theme,
    'ACTIVE',
    v_activated_at,
    v_expires_at,
    v_idempotency_key,
    v_actor_uid,
    v_actor_uid
  )
  returning * into v_inserted_member;

  insert into public.member_wallets (
    member_id,
    balance_inr,
    currency,
    is_active
  )
  values (
    v_inserted_member.id,
    v_opening_balance_inr,
    'INR',
    true
  )
  returning * into v_inserted_wallet;

  if v_opening_balance_inr > 0 then
    insert into public.wallet_transactions (
      member_id,
      wallet_id,
      direction,
      tx_type,
      status,
      amount_inr,
      previous_balance_inr,
      balance_after_inr,
      payment_method,
      reference_type,
      reference_id,
      reference_label,
      staff_actor_uid,
      notes,
      idempotency_key,
      occurred_at
    )
    values (
      v_inserted_member.id,
      v_inserted_wallet.id,
      'CREDIT',
      v_opening_tx_type,
      'COMPLETED',
      v_opening_balance_inr,
      0,
      v_opening_balance_inr,
      v_opening_method,
      'MEMBER_REGISTRATION',
      v_inserted_member.id,
      'Opening Wallet Top-Up',
      v_actor_uid,
      'Initial top-up at member registration',
      case when v_idempotency_key is not null then v_idempotency_key || ':opening' else null end,
      v_activated_at
    );
  end if;

  insert into public.wallet_member_audit (
    member_id,
    action_type,
    actor_uid,
    idempotency_key,
    validity_months,
    previous_status,
    new_status,
    previous_expires_at,
    new_expires_at,
    metadata
  )
  values (
    v_inserted_member.id,
    'MEMBER_CREATED',
    v_actor_uid,
    v_idempotency_key,
    v_validity_months,
    null,
    'ACTIVE',
    null,
    v_expires_at,
    jsonb_build_object(
      'memberCode', v_member_code,
      'customerId', v_customer_id::text,
      'cardTheme', v_card_theme,
      'openingBalanceInr', v_opening_balance_inr,
      'timezone', 'Asia/Kolkata'
    )
  );

  return jsonb_build_object(
    'member', public.rd_wallet_member_row_to_json(v_inserted_member, v_inserted_wallet, v_reminder_days),
    'idempotentReplay', false
  );
end;
$$;

revoke all on function public.rd_register_wallet_member(jsonb) from public, anon;
grant execute on function public.rd_register_wallet_member(jsonb) to authenticated, service_role;

-- ==============================================================================
-- 4. Authoritative Wallet Top-Up RPC (`rd_topup_wallet_member`)
-- ==============================================================================

create or replace function public.rd_topup_wallet_member(
  p_member_id text,
  p_amount_inr integer,
  p_payment_method text default 'CASH',
  p_idempotency_key text default null,
  p_notes text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor_uid text := public.rd_wallet_require_staff();
  v_member_lookup text := nullif(btrim(coalesce(p_member_id, '')), '');
  v_method text := upper(btrim(coalesce(nullif(p_payment_method, ''), 'CASH')));
  v_idem text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  v_notes text := nullif(btrim(coalesce(p_notes, '')), '');
  v_tx_type text;
  v_reminder_days integer := 7;
  v_member public.wallet_members%rowtype;
  v_wallet public.member_wallets%rowtype;
  v_existing_tx public.wallet_transactions%rowtype;
  v_new_balance integer;
  v_inserted_tx public.wallet_transactions%rowtype;
begin
  if v_member_lookup is null then
    raise exception 'Member ID is required for wallet top-up.' using errcode = '22023';
  end if;

  if p_amount_inr is null or p_amount_inr < 1 or p_amount_inr > 50000 then
    raise exception 'Top-up amount must be a whole INR amount between ₹1 and ₹50,000.' using errcode = '22023';
  end if;

  if v_method not in ('CASH', 'UPI') then
    raise exception 'Wallet top-up payment method must be CASH or UPI.' using errcode = '22023';
  end if;

  if v_idem is not null and length(v_idem) > 128 then
    raise exception 'Invalid idempotency key length.' using errcode = '22023';
  end if;

  select greatest(1, least(coalesce(ws.expiry_reminder_days, 7), 60))
  into v_reminder_days
  from public.wallet_settings ws
  where ws.id = 'default'
  limit 1;
  v_reminder_days := coalesce(v_reminder_days, 7);

  if v_idem is not null then
    select * into v_existing_tx
    from public.wallet_transactions wt
    where wt.idempotency_key = v_idem
    limit 1;

    if found then
      select * into v_member from public.wallet_members where id = v_existing_tx.member_id;
      select * into v_wallet from public.member_wallets where id = v_existing_tx.wallet_id;

      return jsonb_build_object(
        'member', public.rd_wallet_member_row_to_json(v_member, v_wallet, v_reminder_days),
        'transaction', jsonb_build_object(
          'id', v_existing_tx.id,
          'memberId', v_member.id,
          'memberName', v_member.full_name,
          'memberCode', v_member.member_code,
          'memberAvatarUrl', v_member.avatar_url,
          'direction', v_existing_tx.direction,
          'txType', v_existing_tx.tx_type,
          'txLabel', coalesce(nullif(btrim(v_existing_tx.reference_label), ''), public.rd_wallet_tx_default_label(v_existing_tx.tx_type)),
          'status', v_existing_tx.status,
          'amountInr', v_existing_tx.amount_inr,
          'previousBalanceInr', v_existing_tx.previous_balance_inr,
          'balanceAfterInr', v_existing_tx.balance_after_inr,
          'paymentMethod', v_existing_tx.payment_method,
          'referenceType', v_existing_tx.reference_type,
          'referenceId', v_existing_tx.reference_id,
          'referenceLabel', v_existing_tx.reference_label,
          'occurredAtIso', v_existing_tx.occurred_at
        ),
        'idempotentReplay', true
      );
    end if;
  end if;

  select * into v_member
  from public.wallet_members wm
  where wm.id = v_member_lookup
     or upper(wm.member_code) = upper(v_member_lookup)
  for update;

  if not found then
    raise exception 'Digital Wallet member not found.' using errcode = 'P0002';
  end if;

  if v_member.status = 'BLOCKED' then
    raise exception 'Blocked member wallets cannot accept top-ups.' using errcode = '42501';
  end if;

  select * into v_wallet
  from public.member_wallets mw
  where mw.member_id = v_member.id
  for update;

  if not found or not v_wallet.is_active then
    raise exception 'Member wallet account is inactive or unavailable.' using errcode = 'P0002';
  end if;

  v_new_balance := v_wallet.balance_inr + p_amount_inr;
  v_tx_type := case v_method when 'UPI' then 'TOPUP_UPI' else 'TOPUP_CASH' end;

  update public.member_wallets
  set balance_inr = v_new_balance,
      version = version + 1,
      updated_at = now()
  where id = v_wallet.id
  returning * into v_wallet;

  update public.wallet_members
  set updated_by = v_actor_uid,
      updated_at = now()
  where id = v_member.id
  returning * into v_member;

  insert into public.wallet_transactions (
    member_id,
    wallet_id,
    direction,
    tx_type,
    status,
    amount_inr,
    previous_balance_inr,
    balance_after_inr,
    payment_method,
    reference_type,
    reference_id,
    reference_label,
    staff_actor_uid,
    notes,
    idempotency_key,
    occurred_at
  )
  values (
    v_member.id,
    v_wallet.id,
    'CREDIT',
    v_tx_type,
    'COMPLETED',
    p_amount_inr,
    v_wallet.balance_inr - p_amount_inr,
    v_new_balance,
    v_method,
    'WALLET_TOPUP',
    v_member.id,
    coalesce(v_notes, case v_method when 'UPI' then 'UPI Wallet Top-Up' else 'Cash Wallet Top-Up' end),
    v_actor_uid,
    coalesce(v_notes, 'Counter wallet recharge via ' || v_method),
    v_idem,
    now()
  )
  returning * into v_inserted_tx;

  return jsonb_build_object(
    'member', public.rd_wallet_member_row_to_json(v_member, v_wallet, v_reminder_days),
    'transaction', jsonb_build_object(
      'id', v_inserted_tx.id,
      'memberId', v_member.id,
      'memberName', v_member.full_name,
      'memberCode', v_member.member_code,
      'memberAvatarUrl', v_member.avatar_url,
      'direction', v_inserted_tx.direction,
      'txType', v_inserted_tx.tx_type,
      'txLabel', coalesce(nullif(btrim(v_inserted_tx.reference_label), ''), public.rd_wallet_tx_default_label(v_inserted_tx.tx_type)),
      'status', v_inserted_tx.status,
      'amountInr', v_inserted_tx.amount_inr,
      'previousBalanceInr', v_inserted_tx.previous_balance_inr,
      'balanceAfterInr', v_inserted_tx.balance_after_inr,
      'paymentMethod', v_inserted_tx.payment_method,
      'referenceType', v_inserted_tx.reference_type,
      'referenceId', v_inserted_tx.reference_id,
      'referenceLabel', v_inserted_tx.reference_label,
      'occurredAtIso', v_inserted_tx.occurred_at
    ),
    'idempotentReplay', false
  );
end;
$$;

revoke all on function public.rd_topup_wallet_member(text, integer, text, text, text) from public, anon;
grant execute on function public.rd_topup_wallet_member(text, integer, text, text, text) to authenticated, service_role;

-- ==============================================================================
-- 5. POS Wallet Payment Schema & Constraints (`FULL_WALLET`, `PARTIAL_WALLET`)
-- ==============================================================================

alter table public.pos_bills
  add column if not exists wallet_paid_total_inr integer not null default 0 check (wallet_paid_total_inr >= 0);

alter table public.pos_bill_deletion_audit
  add column if not exists wallet_amount_inr integer not null default 0 check (wallet_amount_inr >= 0);

do $$
declare
  v_con record;
begin
  -- Remove prior 3-mode payment constraints on pos_bills so FULL_WALLET & PARTIAL_WALLET can co-exist cleanly
  for v_con in
    select conname
    from pg_constraint
    where conrelid = 'public.pos_bills'::regclass
      and contype = 'c'
      and (
        pg_get_constraintdef(oid) like '%PARTIAL_CASH_UPI%'
        or pg_get_constraintdef(oid) like '%total_received_inr = (cash_paid_total_inr + upi_paid_total_inr)%'
        or pg_get_constraintdef(oid) like '%total_received_inr = cash_paid_total_inr + upi_paid_total_inr%'
      )
  loop
    execute format('alter table public.pos_bills drop constraint %I', v_con.conname);
  end loop;

  -- Remove prior CASH/UPI-only method check on pos_bill_payments
  for v_con in
    select conname
    from pg_constraint
    where conrelid = 'public.pos_bill_payments'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) like '%CASH%'
      and pg_get_constraintdef(oid) like '%UPI%'
      and pg_get_constraintdef(oid) not like '%WALLET%'
  loop
    execute format('alter table public.pos_bill_payments drop constraint %I', v_con.conname);
  end loop;
end $$;

alter table public.pos_bills
  drop constraint if exists pos_bills_payment_mode_wallet_check;
alter table public.pos_bills
  add constraint pos_bills_payment_mode_wallet_check
  check (payment_mode in ('FULL_CASH', 'FULL_UPI', 'PARTIAL_CASH_UPI', 'FULL_WALLET', 'PARTIAL_WALLET'));

alter table public.pos_bills
  drop constraint if exists pos_bills_total_received_wallet_sum_check;
alter table public.pos_bills
  add constraint pos_bills_total_received_wallet_sum_check
  check (total_received_inr = cash_paid_total_inr + upi_paid_total_inr + wallet_paid_total_inr);

alter table public.pos_bills
  drop constraint if exists pos_bills_payment_breakdown_invariant_check;
alter table public.pos_bills
  add constraint pos_bills_payment_breakdown_invariant_check
  check (
    (payment_mode = 'FULL_CASH' and cash_paid_total_inr = total_amount_inr and upi_paid_total_inr = 0 and wallet_paid_total_inr = 0)
    or (payment_mode = 'FULL_UPI' and cash_paid_total_inr = 0 and upi_paid_total_inr = total_amount_inr and wallet_paid_total_inr = 0)
    or (
      payment_mode = 'PARTIAL_CASH_UPI'
      and cash_paid_total_inr > 0
      and upi_paid_total_inr > 0
      and wallet_paid_total_inr = 0
      and cash_paid_total_inr + upi_paid_total_inr = total_amount_inr
    )
    or (
      payment_mode = 'FULL_WALLET'
      and wallet_paid_total_inr = total_amount_inr
      and cash_paid_total_inr = 0
      and upi_paid_total_inr = 0
    )
    or (
      payment_mode = 'PARTIAL_WALLET'
      and wallet_paid_total_inr > 0
      and (cash_paid_total_inr + upi_paid_total_inr) > 0
      and cash_paid_total_inr + upi_paid_total_inr + wallet_paid_total_inr = total_amount_inr
    )
  );

alter table public.pos_bill_payments
  drop constraint if exists pos_bill_payments_method_wallet_check;
alter table public.pos_bill_payments
  add constraint pos_bill_payments_method_wallet_check
  check (method in ('CASH', 'UPI', 'WALLET'));

-- ==============================================================================
-- 6. POS Wallet Settlement Helpers & Updated POS RPCs
-- ==============================================================================

create or replace function public.rd_pos_compute_payment_mode(
  p_cash integer,
  p_upi integer,
  p_wallet integer,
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
  if p_cash < 0 or p_upi < 0 or p_wallet < 0 then
    raise exception 'Cash, UPI, and Wallet amounts cannot be negative.';
  end if;
  if (p_cash + p_upi + p_wallet) <> p_total then
    raise exception 'Cash (Rs %) + UPI (Rs %) + Wallet (Rs %) must strictly equal bill total (Rs %).',
      p_cash, p_upi, p_wallet, p_total;
  end if;

  if p_wallet = p_total then
    return 'FULL_WALLET';
  elsif p_wallet > 0 then
    return 'PARTIAL_WALLET';
  elsif p_cash > 0 and p_upi > 0 then
    return 'PARTIAL_CASH_UPI';
  elsif p_cash > 0 then
    return 'FULL_CASH';
  else
    return 'FULL_UPI';
  end if;
end;
$$;

create or replace function public.rd_pos_compute_payment_mode(
  p_cash integer,
  p_upi integer,
  p_total integer
)
returns text
language sql
immutable
set search_path = public
as $$
  select public.rd_pos_compute_payment_mode(p_cash, p_upi, 0, p_total);
$$;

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
  v_wallet integer := 0;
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

  if (p_payment ? 'cashAmountInr') or (p_payment ? 'upiAmountInr') or (p_payment ? 'walletAmountInr') then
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
    v_wallet := case
      when p_payment ? 'walletAmountInr' and jsonb_typeof(p_payment->'walletAmountInr') <> 'null'
        then public.rd_pos_parse_json_int(p_payment->'walletAmountInr', 'walletAmountInr')
      else 0
    end;

    v_derived_mode := public.rd_pos_compute_payment_mode(v_cash, v_upi, v_wallet, p_total);
    if v_declared_mode is not null and v_declared_mode <> v_derived_mode then
      raise exception 'Payment mode (%) does not match Cash (Rs %) + UPI (Rs %) + Wallet (Rs %).',
        v_declared_mode, v_cash, v_upi, v_wallet;
    end if;
  elsif v_declared_mode is not null then
    if v_declared_mode = 'FULL_CASH' then
      v_cash := p_total;
      v_upi := 0;
      v_wallet := 0;
    elsif v_declared_mode = 'FULL_UPI' then
      v_cash := 0;
      v_upi := p_total;
      v_wallet := 0;
    elsif v_declared_mode = 'FULL_WALLET' then
      v_cash := 0;
      v_upi := 0;
      v_wallet := p_total;
    elsif v_declared_mode = 'PARTIAL_CASH_UPI' then
      v_manual_cash := public.rd_pos_parse_json_int(p_payment->'manualCashAmountInr', 'manualCashAmountInr');
      if v_manual_cash < 0 or v_manual_cash > p_total then
        raise exception 'manualCashAmountInr (Rs %) must be between 0 and bill total (Rs %).',
          v_manual_cash, p_total;
      end if;
      v_cash := v_manual_cash;
      v_upi := p_total - v_manual_cash;
      v_wallet := 0;
    else
      raise exception 'Unsupported payment mode "%". Use FULL_CASH, FULL_UPI, PARTIAL_CASH_UPI, FULL_WALLET, or PARTIAL_WALLET.',
        v_declared_mode;
    end if;

    v_derived_mode := public.rd_pos_compute_payment_mode(v_cash, v_upi, v_wallet, p_total);
  else
    raise exception 'Payment must specify Cash/UPI/Wallet amounts or a valid mode.';
  end if;

  return jsonb_build_object(
    'paymentMode', v_derived_mode,
    'cashAmountInr', v_cash,
    'upiAmountInr', v_upi,
    'walletAmountInr', v_wallet,
    'totalReceivedInr', v_cash + v_upi + v_wallet,
    'referenceNote', v_ref_note
  );
end;
$$;

revoke all on function
  public.rd_pos_compute_payment_mode(integer, integer, integer, integer),
  public.rd_pos_compute_payment_mode(integer, integer, integer),
  public.rd_pos_resolve_payment_split(jsonb, integer)
from public, anon, authenticated;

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
    'memberId', b.member_id,
    'memberCode', b.member_code,
    'initialSubtotalInr', b.initial_subtotal_inr,
    'extensionSubtotalInr', b.extension_subtotal_inr,
    'setupSubtotalInr', (b.initial_subtotal_inr + b.extension_subtotal_inr),
    'foodSubtotalInr', b.food_subtotal_inr,
    'totalAmountInr', b.total_amount_inr,
    'paymentMode', b.payment_mode,
    'paymentStatus', b.payment_status,
    'cashAmountInr', b.cash_paid_total_inr,
    'upiAmountInr', b.upi_paid_total_inr,
    'walletAmountInr', b.wallet_paid_total_inr,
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
          'productSku', i.product_sku,
          'durationMinutes', i.duration_minutes,
          'quantity', coalesce(i.quantity, 1),
          'unitPriceSnapshotInr', i.unit_price_snapshot_inr,
          'pricingVersionSnapshot', b.pricing_version,
          'createdAtIso', i.created_at
        )
        order by i.sort_order asc, i.created_at asc
      )
      from public.pos_bill_items i
      where i.bill_id = b.id
    ), '[]'::jsonb),
    'foodItems', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', f.id::text,
          'billId', f.bill_id::text,
          'foodItemId', f.food_item_id,
          'foodNameSnapshot', f.food_name_snapshot,
          'categorySnapshot', coalesce(nullif(f.category_id_snapshot, ''), f.category_snapshot),
          'categoryLabelSnapshot', f.category_label_snapshot,
          'categoryIdSnapshot', coalesce(nullif(f.category_id_snapshot, ''), f.category_snapshot),
          'categoryNameSnapshot', f.category_label_snapshot,
          'itemTypeSnapshot', f.item_type_snapshot,
          'unitPriceSnapshotInr', f.unit_price_snapshot_inr,
          'quantity', f.quantity,
          'lineTotalInr', f.line_total_inr,
          'sortOrder', f.sort_order,
          'createdAtIso', f.created_at
        )
        order by f.sort_order asc, f.created_at asc
      )
      from public.pos_bill_food_items f
      where f.bill_id = b.id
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
          sum(coalesce(i.quantity, 1))::integer as setup_count,
          sum(i.player_count * coalesce(i.quantity, 1))::integer as total_players,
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
    'foodCategorySubtotals', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'categoryId', grp.cat_key,
          'category', grp.cat_key,
          'categoryLabel', grp.cat_label,
          'categorySortOrder', grp.cat_rank,
          'itemCount', grp.item_count,
          'totalQuantity', grp.total_quantity,
          'subtotalInr', grp.subtotal_inr
        )
        order by grp.cat_rank asc, grp.cat_label asc
      )
      from (
        select
          coalesce(nullif(f.category_id_snapshot, ''), f.category_snapshot) as cat_key,
          min(f.category_label_snapshot) as cat_label,
          count(*)::integer as item_count,
          sum(f.quantity)::integer as total_quantity,
          sum(f.line_total_inr)::integer as subtotal_inr,
          coalesce(min(c.sort_order), 9999) as cat_rank
        from public.pos_bill_food_items f
        left join public.pos_food_categories c
          on c.id = coalesce(nullif(f.category_id_snapshot, ''), f.category_snapshot)
        where f.bill_id = b.id
        group by coalesce(nullif(f.category_id_snapshot, ''), f.category_snapshot)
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
grant execute on function public.rd_pos_bill_json(uuid) to service_role;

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
  v_lines_raw jsonb;
  v_food_lines_raw jsonb;
  v_has_setup_lines boolean := false;
  v_has_food_lines boolean := false;
  v_pricing jsonb;
  v_food_pricing jsonb;
  v_payment_input jsonb;
  v_resolved_pay jsonb;
  v_init_subtotal integer := 0;
  v_ext_subtotal integer := 0;
  v_food_subtotal integer := 0;
  v_bill_total integer := 0;
  v_cash_amt integer;
  v_upi_amt integer;
  v_wallet_amt integer;
  v_pay_mode text;
  v_ref_note text;
  v_bill_id uuid := gen_random_uuid();
  v_bill_number text;
  v_pay_group_id uuid := gen_random_uuid();
  v_customer_name text;
  v_customer_phone text;
  v_req_member_id text;
  v_member public.wallet_members%rowtype;
  v_wallet public.member_wallets%rowtype;
  v_effective_status text;
  v_reminder_days integer := 7;
  v_member_id text := null;
  v_member_code text := null;
  v_new_wallet_balance integer;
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

  v_lines_raw := p_payload->'lines';
  v_food_lines_raw := p_payload->'foodLines';

  if v_lines_raw is not null and jsonb_typeof(v_lines_raw) <> 'null' then
    if jsonb_typeof(v_lines_raw) <> 'array' then
      raise exception 'lines must be a JSON array.';
    end if;
    v_has_setup_lines := jsonb_array_length(v_lines_raw) > 0;
  end if;

  if v_food_lines_raw is not null and jsonb_typeof(v_food_lines_raw) <> 'null' then
    if jsonb_typeof(v_food_lines_raw) <> 'array' then
      raise exception 'foodLines must be a JSON array.';
    end if;
    v_has_food_lines := jsonb_array_length(v_food_lines_raw) > 0;
  end if;

  if not v_has_setup_lines and not v_has_food_lines then
    raise exception 'At least one POS setup or food item is required.';
  end if;

  if v_has_setup_lines then
    v_pricing := public.rd_pos_calculate_validated_lines(v_lines_raw);
    v_init_subtotal := (v_pricing->>'initialSubtotalInr')::integer;
    v_ext_subtotal := (v_pricing->>'extensionSubtotalInr')::integer;
  else
    v_pricing := jsonb_build_object('initialSubtotalInr', 0, 'extensionSubtotalInr', 0, 'totalAmountInr', 0, 'lines', '[]'::jsonb);
  end if;

  v_food_pricing := public.rd_pos_calculate_validated_food_lines(v_food_lines_raw);
  v_food_subtotal := (v_food_pricing->>'foodSubtotalInr')::integer;
  v_bill_total := v_init_subtotal + v_ext_subtotal + v_food_subtotal;

  v_payment_input := case
    when p_payload ? 'payment' and jsonb_typeof(p_payload->'payment') = 'object'
      then p_payload->'payment'
    else jsonb_build_object(
      'mode', p_payload->>'paymentMode',
      'manualCashAmountInr', p_payload->>'manualCashAmountInr',
      'cashAmountInr', p_payload->>'cashAmountInr',
      'upiAmountInr', p_payload->>'upiAmountInr',
      'walletAmountInr', p_payload->>'walletAmountInr',
      'referenceNote', p_payload->>'referenceNote'
    )
  end;

  v_resolved_pay := public.rd_pos_resolve_payment_split(v_payment_input, v_bill_total);
  v_pay_mode := v_resolved_pay->>'paymentMode';
  v_cash_amt := (v_resolved_pay->>'cashAmountInr')::integer;
  v_upi_amt := (v_resolved_pay->>'upiAmountInr')::integer;
  v_wallet_amt := (v_resolved_pay->>'walletAmountInr')::integer;
  v_ref_note := nullif(trim(v_resolved_pay->>'referenceNote'), '');

  v_req_member_id := nullif(btrim(coalesce(p_payload->>'memberId', '')), '');

  if v_wallet_amt > 0 and v_req_member_id is null then
    raise exception 'Select a specific Digital Wallet Member ID to pay with Wallet balance.' using errcode = '22023';
  end if;

  if v_req_member_id is not null then
    select *
    into v_member
    from public.wallet_members wm
    where wm.id = v_req_member_id
       or upper(wm.member_code) = upper(v_req_member_id)
    for update;

    if not found then
      raise exception 'Selected Digital Wallet member does not exist.' using errcode = 'P0002';
    end if;

    v_member_id := v_member.id;
    v_member_code := v_member.member_code;

    if v_wallet_amt > 0 then
      select greatest(1, least(coalesce(ws.expiry_reminder_days, 7), 60))
      into v_reminder_days
      from public.wallet_settings ws
      where ws.id = 'default'
      limit 1;
      v_reminder_days := coalesce(v_reminder_days, 7);

      v_effective_status := public.rd_wallet_effective_status(v_member.status, v_member.expires_at, v_reminder_days);
      if v_effective_status = 'BLOCKED' then
        raise exception 'Blocked member passes (%) cannot be charged from wallet.', v_member.member_code using errcode = '42501';
      end if;
      if v_effective_status = 'EXPIRED' then
        raise exception 'Expired membership (%) cannot use wallet balance until renewed.', v_member.member_code using errcode = '22023';
      end if;

      select *
      into v_wallet
      from public.member_wallets mw
      where mw.member_id = v_member.id
      for update;

      if not found or not v_wallet.is_active then
        raise exception 'Wallet account for member % is inactive.', v_member.member_code using errcode = 'P0002';
      end if;

      if v_wallet.balance_inr < v_wallet_amt then
        raise exception 'Insufficient wallet balance on % (available Rs %, requested Rs %). Top up wallet or split with Cash/UPI.',
          v_member.member_code, v_wallet.balance_inr, v_wallet_amt using errcode = '22023';
      end if;
    end if;
  end if;

  v_bill_number := public.rd_pos_next_rd_bill_id();
  v_customer_name := coalesce(nullif(trim(p_payload->>'customerName'), ''), 'Walk-in Customer');
  v_customer_phone := nullif(trim(p_payload->>'customerPhone'), '');

  insert into public.pos_bills (
    id, bill_number, business_date, customer_name, customer_phone,
    member_id, member_code,
    initial_subtotal_inr, extension_subtotal_inr, food_subtotal_inr, total_amount_inr,
    cash_paid_total_inr, upi_paid_total_inr, wallet_paid_total_inr, total_received_inr,
    payment_mode, payment_status, correction_count,
    pricing_snapshot_at, pricing_version, mutation_id, version,
    created_by, created_at, updated_by, updated_at
  ) values (
    v_bill_id, v_bill_number, v_business_date, v_customer_name, v_customer_phone,
    v_member_id, v_member_code,
    v_init_subtotal, v_ext_subtotal, v_food_subtotal, v_bill_total,
    v_cash_amt, v_upi_amt, v_wallet_amt, v_cash_amt + v_upi_amt + v_wallet_amt,
    v_pay_mode, 'PAID', 0,
    v_now, '2026-pos-food-catalog-v3:' || public.rd_food_catalog_version(), v_mutation_id, 1,
    v_actor, v_now, v_actor, v_now
  );

  for v_line in select value from jsonb_array_elements(v_pricing->'lines')
  loop
    insert into public.pos_bill_items (
      bill_id, setup_id, setup_code_snapshot, setup_name_snapshot,
      category_snapshot, category_label_snapshot, platform_snapshot, player_count,
      initial_hours, initial_duration_minutes, extension_count, extended_minutes,
      total_duration_minutes, hourly_rate_snapshot_inr, extension_rate_snapshot_inr,
      base_amount_inr, extension_amount_inr, line_total_inr,
      product_sku, duration_minutes, quantity, unit_price_snapshot_inr,
      sort_order, created_at
    ) values (
      v_bill_id, v_line->>'setupId', v_line->>'setupCodeSnapshot', v_line->>'setupNameSnapshot',
      v_line->>'categorySnapshot', v_line->>'categoryLabelSnapshot', v_line->>'platformSnapshot',
      (v_line->>'playerCount')::smallint, (v_line->>'initialHours')::integer,
      (v_line->>'initialDurationMinutes')::integer, (v_line->>'extensionCount')::integer,
      (v_line->>'extendedMinutes')::integer, (v_line->>'totalDurationMinutes')::integer,
      (v_line->>'hourlyRateSnapshotInr')::integer, (v_line->>'extensionRateSnapshotInr')::integer,
      (v_line->>'baseAmountInr')::integer, (v_line->>'extensionAmountInr')::integer,
      (v_line->>'lineTotalInr')::integer,
      nullif(trim(v_line->>'productSku'), ''),
      nullif(trim(v_line->>'durationMinutes'), '')::integer,
      coalesce(nullif(trim(v_line->>'quantity'), '')::integer, 1),
      nullif(trim(v_line->>'unitPriceSnapshotInr'), '')::integer,
      (v_line->>'sortOrder')::integer, v_now
    );
  end loop;

  for v_line in select value from jsonb_array_elements(v_food_pricing->'foodLines')
  loop
    insert into public.pos_bill_food_items (
      bill_id, food_item_id, food_name_snapshot,
      category_snapshot, category_label_snapshot, category_id_snapshot, item_type_snapshot,
      unit_price_snapshot_inr, quantity, line_total_inr,
      sort_order, created_at
    ) values (
      v_bill_id,
      v_line->>'foodItemId',
      v_line->>'foodNameSnapshot',
      v_line->>'categorySnapshot',
      v_line->>'categoryLabelSnapshot',
      v_line->>'categoryIdSnapshot',
      coalesce(nullif(v_line->>'itemTypeSnapshot', ''), 'FOOD'),
      (v_line->>'unitPriceSnapshotInr')::integer,
      (v_line->>'quantity')::integer,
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

  if v_wallet_amt > 0 then
    insert into public.pos_bill_payments (
      bill_id, payment_group_id, entry_type, method, amount_inr,
      reference_note, recorded_at, actor_uid, mutation_id
    ) values (
      v_bill_id, v_pay_group_id, 'INITIAL', 'WALLET', v_wallet_amt,
      coalesce(v_ref_note, 'Digital Wallet (' || v_member_code || ')'), v_now, v_actor, v_mutation_id
    );

    v_new_wallet_balance := v_wallet.balance_inr - v_wallet_amt;

    update public.member_wallets
    set balance_inr = v_new_wallet_balance,
        version = version + 1,
        updated_at = v_now
    where id = v_wallet.id;

    update public.wallet_members
    set updated_by = v_actor,
        updated_at = v_now
    where id = v_member_id;

    insert into public.wallet_transactions (
      member_id,
      wallet_id,
      direction,
      tx_type,
      status,
      amount_inr,
      previous_balance_inr,
      balance_after_inr,
      payment_method,
      reference_type,
      reference_id,
      reference_label,
      staff_actor_uid,
      notes,
      idempotency_key,
      occurred_at
    )
    values (
      v_member_id,
      v_wallet.id,
      'DEBIT',
      'POS_BILL_DEBIT',
      'COMPLETED',
      v_wallet_amt,
      v_wallet.balance_inr,
      v_new_wallet_balance,
      'WALLET',
      'POS_BILL',
      v_bill_id::text,
      'POS Bill ' || v_bill_number,
      v_actor,
      coalesce(v_ref_note, 'Settled via member digital wallet'),
      v_mutation_id || ':pos_debit',
      v_now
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
  v_lines_raw jsonb;
  v_food_lines_raw jsonb;
  v_has_setup_lines boolean := false;
  v_has_food_lines boolean := false;
  v_pricing jsonb;
  v_food_pricing jsonb;
  v_new_init integer := 0;
  v_new_ext integer := 0;
  v_new_food integer := 0;
  v_new_total integer := 0;
  v_new_cash integer;
  v_new_upi integer;
  v_new_wallet integer;
  v_new_mode text;
  v_delta_cash integer;
  v_delta_upi integer;
  v_delta_wallet integer;
  v_wallet public.member_wallets%rowtype;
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

  v_lines_raw := p_payload->'lines';
  v_food_lines_raw := p_payload->'foodLines';

  if v_lines_raw is not null and jsonb_typeof(v_lines_raw) <> 'null' then
    if jsonb_typeof(v_lines_raw) <> 'array' then
      raise exception 'lines must be a JSON array.';
    end if;
    v_has_setup_lines := jsonb_array_length(v_lines_raw) > 0;
  end if;

  if v_food_lines_raw is not null and jsonb_typeof(v_food_lines_raw) <> 'null' then
    if jsonb_typeof(v_food_lines_raw) <> 'array' then
      raise exception 'foodLines must be a JSON array.';
    end if;
    v_has_food_lines := jsonb_array_length(v_food_lines_raw) > 0;
  end if;

  if not v_has_setup_lines and not v_has_food_lines then
    raise exception 'At least one POS setup or food item must remain on the bill.';
  end if;

  if v_has_setup_lines then
    v_pricing := public.rd_pos_calculate_validated_lines(v_lines_raw);
    v_new_init := (v_pricing->>'initialSubtotalInr')::integer;
    v_new_ext := (v_pricing->>'extensionSubtotalInr')::integer;
  else
    v_pricing := jsonb_build_object('initialSubtotalInr', 0, 'extensionSubtotalInr', 0, 'totalAmountInr', 0, 'lines', '[]'::jsonb);
  end if;

  v_food_pricing := public.rd_pos_calculate_validated_food_lines(v_food_lines_raw);
  v_new_food := (v_food_pricing->>'foodSubtotalInr')::integer;
  v_new_total := v_new_init + v_new_ext + v_new_food;

  v_new_cash := public.rd_pos_parse_json_int(p_payload->'cashAmountInr', 'cashAmountInr');
  v_new_upi := public.rd_pos_parse_json_int(p_payload->'upiAmountInr', 'upiAmountInr');
  v_new_wallet := case
    when p_payload ? 'walletAmountInr' and jsonb_typeof(p_payload->'walletAmountInr') <> 'null'
      then public.rd_pos_parse_json_int(p_payload->'walletAmountInr', 'walletAmountInr')
    else coalesce(v_bill.wallet_paid_total_inr, 0)
  end;

  v_new_mode := public.rd_pos_compute_payment_mode(v_new_cash, v_new_upi, v_new_wallet, v_new_total);

  v_delta_cash := v_new_cash - v_bill.cash_paid_total_inr;
  v_delta_upi := v_new_upi - v_bill.upi_paid_total_inr;
  v_delta_wallet := v_new_wallet - coalesce(v_bill.wallet_paid_total_inr, 0);

  if v_delta_wallet <> 0 then
    if v_bill.member_id is null then
      raise exception 'Wallet split adjustment requires a member-linked POS bill.' using errcode = '22023';
    end if;

    select * into v_wallet
    from public.member_wallets mw
    where mw.member_id = v_bill.member_id
    for update;

    if not found then
      raise exception 'Linked member wallet not found for bill adjustment.' using errcode = 'P0002';
    end if;

    if v_delta_wallet > 0 and v_wallet.balance_inr < v_delta_wallet then
      raise exception 'Insufficient member wallet balance for correction increment.' using errcode = '22023';
    end if;

    update public.member_wallets
    set balance_inr = balance_inr - v_delta_wallet,
        version = version + 1,
        updated_at = v_now
    where id = v_wallet.id;

    insert into public.wallet_transactions (
      member_id, wallet_id, direction, tx_type, status,
      amount_inr, previous_balance_inr, balance_after_inr,
      payment_method, reference_type, reference_id, reference_label,
      staff_actor_uid, notes, idempotency_key, occurred_at
    ) values (
      v_bill.member_id,
      v_wallet.id,
      case when v_delta_wallet > 0 then 'DEBIT' else 'CREDIT' end,
      case when v_delta_wallet > 0 then 'POS_BILL_DEBIT' else 'REFUND_CREDIT' end,
      'COMPLETED',
      abs(v_delta_wallet),
      v_wallet.balance_inr,
      v_wallet.balance_inr - v_delta_wallet,
      'WALLET',
      'POS_BILL',
      v_bill.id::text,
      'Bill Correction ' || v_bill.bill_number,
      v_actor,
      v_reason,
      v_mutation_id || ':corr_wallet',
      v_now
    );
  end if;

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
  delete from public.pos_bill_food_items where bill_id = v_bill.id;

  for v_line in select value from jsonb_array_elements(v_pricing->'lines')
  loop
    insert into public.pos_bill_items (
      bill_id, setup_id, setup_code_snapshot, setup_name_snapshot,
      category_snapshot, category_label_snapshot, platform_snapshot, player_count,
      initial_hours, initial_duration_minutes, extension_count, extended_minutes,
      total_duration_minutes, hourly_rate_snapshot_inr, extension_rate_snapshot_inr,
      base_amount_inr, extension_amount_inr, line_total_inr,
      product_sku, duration_minutes, quantity, unit_price_snapshot_inr,
      sort_order, created_at
    ) values (
      v_bill.id, v_line->>'setupId', v_line->>'setupCodeSnapshot', v_line->>'setupNameSnapshot',
      v_line->>'categorySnapshot', v_line->>'categoryLabelSnapshot', v_line->>'platformSnapshot',
      (v_line->>'playerCount')::smallint, (v_line->>'initialHours')::integer,
      (v_line->>'initialDurationMinutes')::integer, (v_line->>'extensionCount')::integer,
      (v_line->>'extendedMinutes')::integer, (v_line->>'totalDurationMinutes')::integer,
      (v_line->>'hourlyRateSnapshotInr')::integer, (v_line->>'extensionRateSnapshotInr')::integer,
      (v_line->>'baseAmountInr')::integer, (v_line->>'extensionAmountInr')::integer,
      (v_line->>'lineTotalInr')::integer,
      nullif(trim(v_line->>'productSku'), ''),
      nullif(trim(v_line->>'durationMinutes'), '')::integer,
      coalesce(nullif(trim(v_line->>'quantity'), '')::integer, 1),
      nullif(trim(v_line->>'unitPriceSnapshotInr'), '')::integer,
      (v_line->>'sortOrder')::integer, v_now
    );
  end loop;

  for v_line in select value from jsonb_array_elements(v_food_pricing->'foodLines')
  loop
    insert into public.pos_bill_food_items (
      bill_id, food_item_id, food_name_snapshot,
      category_snapshot, category_label_snapshot, category_id_snapshot, item_type_snapshot,
      unit_price_snapshot_inr, quantity, line_total_inr,
      sort_order, created_at
    ) values (
      v_bill.id,
      v_line->>'foodItemId',
      v_line->>'foodNameSnapshot',
      v_line->>'categorySnapshot',
      v_line->>'categoryLabelSnapshot',
      v_line->>'categoryIdSnapshot',
      coalesce(nullif(v_line->>'itemTypeSnapshot', ''), 'FOOD'),
      (v_line->>'unitPriceSnapshotInr')::integer,
      (v_line->>'quantity')::integer,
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
      food_subtotal_inr = v_new_food,
      total_amount_inr = v_new_total,
      cash_paid_total_inr = v_new_cash,
      upi_paid_total_inr = v_new_upi,
      wallet_paid_total_inr = v_new_wallet,
      total_received_inr = v_new_cash + v_new_upi + v_new_wallet,
      payment_mode = v_new_mode,
      payment_status = 'PAID',
      correction_count = correction_count + 1,
      version = version + 1,
      updated_by = v_actor,
      updated_at = v_now
  where id = v_bill.id;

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

  if v_delta_wallet <> 0 then
    insert into public.pos_bill_payments (
      bill_id, payment_group_id, entry_type, method, amount_inr, correction_id,
      reference_note, recorded_at, actor_uid, mutation_id
    ) values (
      v_bill.id, v_pay_group_id, 'CORRECTION_ADJUSTMENT', 'WALLET', v_delta_wallet, v_corr_id,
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
  v_wallet public.member_wallets%rowtype;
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

  if coalesce(v_bill.wallet_paid_total_inr, 0) > 0 and v_bill.member_id is not null then
    select * into v_wallet
    from public.member_wallets mw
    where mw.member_id = v_bill.member_id
    for update;

    if found then
      update public.member_wallets
      set balance_inr = balance_inr + v_bill.wallet_paid_total_inr,
          version = version + 1,
          updated_at = v_now
      where id = v_wallet.id;

      insert into public.wallet_transactions (
        member_id, wallet_id, direction, tx_type, status,
        amount_inr, previous_balance_inr, balance_after_inr,
        payment_method, reference_type, reference_id, reference_label,
        staff_actor_uid, notes, idempotency_key, occurred_at
      ) values (
        v_bill.member_id,
        v_wallet.id,
        'CREDIT',
        'REFUND_CREDIT',
        'COMPLETED',
        v_bill.wallet_paid_total_inr,
        v_wallet.balance_inr,
        v_wallet.balance_inr + v_bill.wallet_paid_total_inr,
        'WALLET',
        'POS_BILL',
        v_bill.id::text,
        'Deleted Bill Refund ' || v_bill.bill_number,
        v_actor,
        v_reason,
        v_mutation_id || ':del_refund',
        v_now
      );
    end if;
  end if;

  insert into public.pos_bill_deletion_audit (
    id, bill_number, business_date, deleted_total_inr,
    cash_amount_inr, upi_amount_inr, wallet_amount_inr, deletion_reason,
    deleted_by, deleted_at
  ) values (
    v_audit_id, v_bill.bill_number, v_bill.business_date, v_bill.total_amount_inr,
    v_bill.cash_paid_total_inr, v_bill.upi_paid_total_inr, coalesce(v_bill.wallet_paid_total_inr, 0), v_reason,
    v_actor, v_now
  );

  perform set_config('rd_pos.allow_permanent_delete', 'on', true);

  delete from public.pos_bill_food_items where bill_id = v_bill.id;
  delete from public.pos_bill_payments where bill_id = v_bill.id;
  delete from public.pos_bill_correction_audit where bill_id = v_bill.id;
  delete from public.pos_bill_items where bill_id = v_bill.id;
  delete from public.pos_bills where id = v_bill.id;
  delete from public.pos_mutation_receipts where entity_id = v_bill.id;

  perform set_config('rd_pos.allow_permanent_delete', 'off', true);

  v_audit_json := jsonb_build_object(
    'id', v_audit_id::text,
    'billNumber', v_bill.bill_number,
    'businessDate', v_bill.business_date::text,
    'deletedTotalInr', v_bill.total_amount_inr,
    'cashAmountInr', v_bill.cash_paid_total_inr,
    'upiAmountInr', v_bill.upi_paid_total_inr,
    'walletAmountInr', coalesce(v_bill.wallet_paid_total_inr, 0),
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

  return v_result;
end;
$$;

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
  v_setup_query text := lower(trim(coalesce(p_filter->>'setupQuery', '')));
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
        v_setup_query = ''
        or exists (
          select 1 from public.pos_bill_items i
          where i.bill_id = b.id
            and (
              lower(i.setup_id) like ('%' || v_setup_query || '%')
              or lower(i.setup_code_snapshot) like ('%' || v_setup_query || '%')
              or lower(i.setup_name_snapshot) like ('%' || v_setup_query || '%')
              or lower(i.category_snapshot) like ('%' || v_setup_query || '%')
              or lower(i.category_label_snapshot) like ('%' || v_setup_query || '%')
              or lower(coalesce(i.product_sku, '')) like ('%' || v_setup_query || '%')
            )
        )
        or exists (
          select 1 from public.pos_bill_food_items f
          where f.bill_id = b.id
            and (
              lower(f.food_item_id) like ('%' || v_setup_query || '%')
              or lower(f.food_name_snapshot) like ('%' || v_setup_query || '%')
              or lower(coalesce(f.category_id_snapshot, f.category_snapshot)) like ('%' || v_setup_query || '%')
              or lower(f.category_snapshot) like ('%' || v_setup_query || '%')
              or lower(f.category_label_snapshot) like ('%' || v_setup_query || '%')
              or lower(coalesce(f.item_type_snapshot, 'FOOD')) like ('%' || v_setup_query || '%')
            )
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
        or lower(coalesce(b.member_code, '')) like ('%' || v_query || '%')
        or lower(b.bill_number) like ('%' || v_query || '%')
        or exists (
          select 1 from public.pos_bill_food_items f
          where f.bill_id = b.id
            and (
              lower(f.food_name_snapshot) like ('%' || v_query || '%')
              or lower(f.category_label_snapshot) like ('%' || v_query || '%')
            )
        )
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
        'totalSetupBilledInr', coalesce(sum(initial_subtotal_inr + extension_subtotal_inr), 0)::integer,
        'totalFoodBilledInr', coalesce(sum(food_subtotal_inr), 0)::integer,
        'totalCashInr', coalesce(sum(cash_paid_total_inr), 0)::integer,
        'totalUpiInr', coalesce(sum(upi_paid_total_inr), 0)::integer,
        'totalWalletInr', coalesce(sum(wallet_paid_total_inr), 0)::integer,
        'totalReceivedInr', coalesce(sum(total_received_inr), 0)::integer,
        'fullCashCount', count(*) filter (where payment_mode = 'FULL_CASH')::integer,
        'fullUpiCount', count(*) filter (where payment_mode = 'FULL_UPI')::integer,
        'fullWalletCount', count(*) filter (where payment_mode = 'FULL_WALLET')::integer,
        'partialSplitCount', count(*) filter (where payment_mode in ('PARTIAL_CASH_UPI', 'PARTIAL_WALLET'))::integer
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
  v_food_revenue jsonb;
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
      coalesce(sum(p.amount_inr) filter (where p.method = 'UPI'), 0)::integer as ledger_upi_inr,
      coalesce(sum(p.amount_inr) filter (where p.method = 'WALLET'), 0)::integer as ledger_wallet_inr
    from public.pos_bill_payments p
    join matched_bills b on b.id = p.bill_id
  )
  select
    jsonb_build_object(
      'billCount', count(*)::integer,
      'totalBilledSalesInr', coalesce(sum(b.total_amount_inr), 0)::integer,
      'totalSetupSalesInr', coalesce(sum(b.initial_subtotal_inr + b.extension_subtotal_inr), 0)::integer,
      'totalFoodSalesInr', coalesce(sum(b.food_subtotal_inr), 0)::integer,
      'totalCashInr', coalesce(sum(b.cash_paid_total_inr), 0)::integer,
      'totalUpiInr', coalesce(sum(b.upi_paid_total_inr), 0)::integer,
      'totalWalletInr', coalesce(sum(b.wallet_paid_total_inr), 0)::integer,
      'totalReceivedInr', coalesce(sum(b.total_received_inr), 0)::integer
    ),
    jsonb_build_object(
      'fullCashCount', count(*) filter (where b.payment_mode = 'FULL_CASH')::integer,
      'fullCashTotalInr', coalesce(sum(b.total_amount_inr) filter (where b.payment_mode = 'FULL_CASH'), 0)::integer,
      'fullUpiCount', count(*) filter (where b.payment_mode = 'FULL_UPI')::integer,
      'fullUpiTotalInr', coalesce(sum(b.total_amount_inr) filter (where b.payment_mode = 'FULL_UPI'), 0)::integer,
      'fullWalletCount', count(*) filter (where b.payment_mode = 'FULL_WALLET')::integer,
      'fullWalletTotalInr', coalesce(sum(b.total_amount_inr) filter (where b.payment_mode = 'FULL_WALLET'), 0)::integer,
      'partialSplitCount', count(*) filter (where b.payment_mode in ('PARTIAL_CASH_UPI', 'PARTIAL_WALLET'))::integer,
      'partialWalletCount', count(*) filter (where b.payment_mode = 'PARTIAL_WALLET')::integer,
      'partialWalletInr', coalesce(sum(b.wallet_paid_total_inr) filter (where b.payment_mode = 'PARTIAL_WALLET'), 0)::integer,
      'partialCashInr', coalesce(sum(b.cash_paid_total_inr) filter (where b.payment_mode in ('PARTIAL_CASH_UPI', 'PARTIAL_WALLET')), 0)::integer,
      'partialUpiInr', coalesce(sum(b.upi_paid_total_inr) filter (where b.payment_mode in ('PARTIAL_CASH_UPI', 'PARTIAL_WALLET')), 0)::integer,
      'partialTotalInr', coalesce(sum(b.total_amount_inr) filter (where b.payment_mode in ('PARTIAL_CASH_UPI', 'PARTIAL_WALLET')), 0)::integer,
      'ledgerCashInr', coalesce((select ledger_cash_inr from ledger_totals), 0),
      'ledgerUpiInr', coalesce((select ledger_upi_inr from ledger_totals), 0),
      'ledgerWalletInr', coalesce((select ledger_wallet_inr from ledger_totals), 0)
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
      coalesce(sum(i.player_count * coalesce(i.quantity, 1)), 0)::integer as total_players,
      coalesce(sum(i.initial_hours * coalesce(i.quantity, 1)), 0)::integer as total_hours,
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
      'foodItemId', f.id,
      'foodName', f.display_name,
      'category', c.id,
      'categoryLabel', c.name,
      'categoryId', c.id,
      'categoryName', c.name,
      'itemType', f.item_type,
      'billCount', coalesce(agg.bill_count, 0),
      'totalQuantity', coalesce(agg.total_quantity, 0),
      'totalRevenueInr', coalesce(agg.total_revenue_inr, 0)
    )
    order by c.sort_order asc, f.sort_order asc, f.display_name asc
  ), '[]'::jsonb)
  into v_food_revenue
  from public.pos_food_items f
  join public.pos_food_categories c on c.id = f.category_id
  left join (
    select
      fi.food_item_id,
      count(distinct fi.bill_id)::integer as bill_count,
      coalesce(sum(fi.quantity), 0)::integer as total_quantity,
      coalesce(sum(fi.line_total_inr), 0)::integer as total_revenue_inr
    from public.pos_bill_food_items fi
    join public.pos_bills b on b.id = fi.bill_id
    where (v_start_date is null or b.business_date >= v_start_date)
      and (v_end_date is null or b.business_date <= v_end_date)
    group by fi.food_item_id
  ) agg on agg.food_item_id = f.id
  where (f.is_active = true and c.is_active = true)
     or coalesce(agg.total_quantity, 0) > 0;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'category', grp.category,
      'categoryLabel', grp.category_label,
      'categorySortOrder', grp.cat_rank,
      'billCount', grp.bill_count,
      'totalRevenueInr', grp.total_revenue_inr
    )
    order by grp.cat_rank asc, grp.category_label asc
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

    union all

    select
      c.id as category,
      c.name as category_label,
      count(distinct agg.bill_id)::integer as bill_count,
      coalesce(sum(agg.line_total_inr), 0)::integer as total_revenue_inr,
      100 + c.sort_order as cat_rank
    from public.pos_food_categories c
    left join (
      select
        coalesce(nullif(fi.category_id_snapshot, ''), f_ref.category_id, fi.category_snapshot) as resolved_cat_id,
        fi.bill_id,
        fi.line_total_inr
      from public.pos_bill_food_items fi
      join public.pos_bills b on b.id = fi.bill_id
      left join public.pos_food_items f_ref on f_ref.id = fi.food_item_id
      where (v_start_date is null or b.business_date >= v_start_date)
        and (v_end_date is null or b.business_date <= v_end_date)
    ) agg on agg.resolved_cat_id = c.id
    where c.is_active = true or agg.resolved_cat_id is not null
    group by c.id, c.name, c.sort_order
  ) grp;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'businessDate', d.business_date::text,
      'billCount', d.bill_count,
      'totalBilledSalesInr', d.total_billed_sales_inr,
      'totalSetupSalesInr', d.total_setup_sales_inr,
      'totalFoodSalesInr', d.total_food_sales_inr,
      'totalCashInr', d.total_cash_inr,
      'totalUpiInr', d.total_upi_inr,
      'totalWalletInr', d.total_wallet_inr,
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
      coalesce(sum(b.initial_subtotal_inr + b.extension_subtotal_inr), 0)::integer as total_setup_sales_inr,
      coalesce(sum(b.food_subtotal_inr), 0)::integer as total_food_sales_inr,
      coalesce(sum(b.cash_paid_total_inr), 0)::integer as total_cash_inr,
      coalesce(sum(b.upi_paid_total_inr), 0)::integer as total_upi_inr,
      coalesce(sum(b.wallet_paid_total_inr), 0)::integer as total_wallet_inr,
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
    'totalSetupSalesInr', (v_totals->>'totalSetupSalesInr')::integer,
    'totalFoodSalesInr', (v_totals->>'totalFoodSalesInr')::integer,
    'totalCashInr', (v_totals->>'totalCashInr')::integer,
    'totalUpiInr', (v_totals->>'totalUpiInr')::integer,
    'totalWalletInr', (v_totals->>'totalWalletInr')::integer,
    'totalReceivedInr', (v_totals->>'totalReceivedInr')::integer,
    'paymentBreakdown', v_payment_breakdown,
    'setupRevenue', v_setup_revenue,
    'foodRevenue', v_food_revenue,
    'categoryRevenue', v_category_revenue,
    'dailyBreakdown', v_daily_breakdown
  );
end;
$$;

revoke all on function public.rd_pos_create_bill(jsonb, text, timestamptz) from public, anon;
grant execute on function public.rd_pos_create_bill(jsonb, text, timestamptz) to authenticated, service_role;

revoke all on function public.rd_pos_correct_bill(jsonb, text, timestamptz) from public, anon;
grant execute on function public.rd_pos_correct_bill(jsonb, text, timestamptz) to authenticated, service_role;

revoke all on function public.rd_pos_delete_bill(jsonb, text, timestamptz) from public, anon;
grant execute on function public.rd_pos_delete_bill(jsonb, text, timestamptz) to authenticated, service_role;

revoke all on function public.rd_pos_list_bills(jsonb) from public, anon;
grant execute on function public.rd_pos_list_bills(jsonb) to authenticated, service_role;

revoke all on function public.rd_pos_get_financials(jsonb) from public, anon;
grant execute on function public.rd_pos_get_financials(jsonb) to authenticated, service_role;

notify pgrst, 'reload schema';

commit;
