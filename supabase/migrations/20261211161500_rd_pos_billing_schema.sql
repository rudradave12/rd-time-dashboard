-- ==============================================================================
-- Migration: 20261211161500_rd_pos_billing_schema.sql
-- RD TIME DASHBOARD — PHASE 2: Independent POS Billing & Financial Schema
--
-- Pure billing and financial accounting schema:
--   - Zero dependency on `stations`, `setup_types`, `sessions`, or `bookings`.
--   - Zero session timers, bonus periods, auto-close, or booking fields.
--   - Short global RD Bill IDs (`RD-00001`, ...) via monotonic `pos_rd_bill_seq`.
--   - Atomic Cash/UPI settlement (`Cash + UPI = Bill Total`).
--   - Full correction audit trail + minimal non-restorable deletion audit.
-- ==============================================================================

begin;

create extension if not exists pgcrypto;

-- ==============================================================================
-- 1. pos_rd_bill_seq — Global Monotonic Non-Reusable Sequence (`RD-00001`, ...)
-- ==============================================================================

create sequence if not exists public.pos_rd_bill_seq
  as bigint
  increment by 1
  minvalue 1
  start with 1
  no cycle;

-- ==============================================================================
-- 2. pos_setups — Authoritative POS Setup Catalog (16 setups, 6 categories)
-- ==============================================================================

create table if not exists public.pos_setups (
  id text primary key,
  setup_code text not null unique,
  display_name text not null,
  category text not null
    check (category in ('32_ps4', '50_ps5', '50_ps4', '65_ps5', 'pro_pc', 'regular_pc')),
  category_label text not null,
  platform text not null check (platform in ('PS4', 'PS5', 'PC')),
  max_players smallint not null check (max_players > 0),
  sort_order smallint not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ==============================================================================
-- 3. pos_pricing_rules — Authoritative POS Rates per Setup & Player Count
-- ==============================================================================

create table if not exists public.pos_pricing_rules (
  id text primary key,
  setup_id text not null references public.pos_setups(id) on update restrict on delete restrict,
  player_count smallint not null check (player_count > 0),
  hourly_rate_inr integer not null check (hourly_rate_inr > 0),
  extension_rate_inr integer not null check (extension_rate_inr > 0),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (setup_id, player_count)
);

create index if not exists pos_pricing_rules_setup_active_idx
  on public.pos_pricing_rules(setup_id, player_count)
  where is_active = true;

create or replace function public.rd_pos_validate_pricing_rule()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_max smallint;
begin
  select s.max_players into v_max
  from public.pos_setups s
  where s.id = new.setup_id;

  if not found then
    raise exception 'POS setup % does not exist.', new.setup_id;
  end if;

  if new.player_count > v_max then
    raise exception 'Pricing player_count (%) exceeds max_players (%) for setup %.',
      new.player_count, v_max, new.setup_id;
  end if;

  return new;
end;
$$;

drop trigger if exists pos_pricing_rules_validate_capacity on public.pos_pricing_rules;
create trigger pos_pricing_rules_validate_capacity
before insert or update on public.pos_pricing_rules
for each row execute function public.rd_pos_validate_pricing_rule();

-- ==============================================================================
-- 4. pos_bills — Independent Bill Headers & Atomic Payment Totals
-- ==============================================================================

create table if not exists public.pos_bills (
  id uuid primary key default gen_random_uuid(),
  bill_number text not null unique check (bill_number ~ '^RD-[0-9]{5,}$'),
  business_date date not null,
  customer_name text not null default 'Walk-in Customer',
  customer_phone text,
  initial_subtotal_inr integer not null check (initial_subtotal_inr > 0),
  extension_subtotal_inr integer not null default 0 check (extension_subtotal_inr >= 0),
  total_amount_inr integer not null check (total_amount_inr > 0),
  cash_paid_total_inr integer not null default 0 check (cash_paid_total_inr >= 0),
  upi_paid_total_inr integer not null default 0 check (upi_paid_total_inr >= 0),
  total_received_inr integer not null check (total_received_inr > 0),
  payment_mode text not null check (payment_mode in ('FULL_CASH', 'FULL_UPI', 'PARTIAL_CASH_UPI')),
  payment_status text not null default 'PAID' check (payment_status = 'PAID'),
  correction_count integer not null default 0 check (correction_count >= 0),
  pricing_snapshot_at timestamptz not null default now(),
  pricing_version text not null default '2026-pos-v1',
  mutation_id text unique,
  version bigint not null default 1 check (version >= 1),
  created_by text not null,
  created_at timestamptz not null default now(),
  updated_by text not null,
  updated_at timestamptz not null default now(),
  check (total_amount_inr = initial_subtotal_inr + extension_subtotal_inr),
  check (total_received_inr = cash_paid_total_inr + upi_paid_total_inr),
  check (total_received_inr = total_amount_inr),
  check (
    (payment_mode = 'FULL_CASH' and cash_paid_total_inr = total_amount_inr and upi_paid_total_inr = 0)
    or (payment_mode = 'FULL_UPI' and cash_paid_total_inr = 0 and upi_paid_total_inr = total_amount_inr)
    or (
      payment_mode = 'PARTIAL_CASH_UPI'
      and cash_paid_total_inr > 0
      and upi_paid_total_inr > 0
      and cash_paid_total_inr + upi_paid_total_inr = total_amount_inr
    )
  )
);

create index if not exists pos_bills_business_date_created_idx
  on public.pos_bills(business_date desc, created_at desc);
create index if not exists pos_bills_payment_mode_idx
  on public.pos_bills(payment_mode, business_date desc);
create index if not exists pos_bills_bill_number_idx
  on public.pos_bills(bill_number);

-- ==============================================================================
-- 5. pos_bill_items — Rate-Snapshotted Billing Line Items
-- ==============================================================================

create table if not exists public.pos_bill_items (
  id uuid primary key default gen_random_uuid(),
  bill_id uuid not null references public.pos_bills(id) on update restrict on delete restrict,
  setup_id text not null references public.pos_setups(id) on update restrict on delete restrict,
  setup_code_snapshot text not null,
  setup_name_snapshot text not null,
  category_snapshot text not null,
  category_label_snapshot text not null,
  platform_snapshot text not null,
  player_count smallint not null check (player_count > 0),
  initial_hours integer not null check (initial_hours >= 1),
  initial_duration_minutes integer not null
    check (initial_duration_minutes = initial_hours * 60),
  extension_count integer not null default 0 check (extension_count >= 0),
  extended_minutes integer not null default 0
    check (extended_minutes = extension_count * 30),
  total_duration_minutes integer not null
    check (total_duration_minutes = initial_duration_minutes + extended_minutes),
  hourly_rate_snapshot_inr integer not null check (hourly_rate_snapshot_inr > 0),
  extension_rate_snapshot_inr integer not null check (extension_rate_snapshot_inr > 0),
  base_amount_inr integer not null
    check (base_amount_inr = hourly_rate_snapshot_inr * initial_hours),
  extension_amount_inr integer not null default 0
    check (extension_amount_inr = extension_rate_snapshot_inr * extension_count),
  line_total_inr integer not null
    check (line_total_inr = base_amount_inr + extension_amount_inr),
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  unique (bill_id, setup_id)
);

create index if not exists pos_bill_items_bill_id_idx
  on public.pos_bill_items(bill_id, sort_order);
create index if not exists pos_bill_items_setup_id_idx
  on public.pos_bill_items(setup_id, created_at desc);

-- ==============================================================================
-- 6. pos_bill_correction_audit — Immutable Before/After Staff Correction Log
-- ==============================================================================

create table if not exists public.pos_bill_correction_audit (
  id uuid primary key default gen_random_uuid(),
  bill_id uuid not null references public.pos_bills(id) on update restrict on delete restrict,
  bill_number text not null,
  correction_reason text not null check (length(trim(correction_reason)) >= 2),
  before_snapshot jsonb not null,
  after_snapshot jsonb not null,
  corrected_by text not null,
  corrected_at timestamptz not null default now()
);

create index if not exists pos_bill_correction_audit_bill_idx
  on public.pos_bill_correction_audit(bill_id, corrected_at desc);

-- ==============================================================================
-- 7. pos_bill_payments — Append-Only Method-Separated Payment Ledger
-- Supports signed adjustment rows during bill corrections without discarding history.
-- ==============================================================================

create table if not exists public.pos_bill_payments (
  id uuid primary key default gen_random_uuid(),
  bill_id uuid not null references public.pos_bills(id) on update restrict on delete restrict,
  payment_group_id uuid not null default gen_random_uuid(),
  entry_type text not null default 'INITIAL'
    check (entry_type in ('INITIAL', 'CORRECTION_ADJUSTMENT')),
  method text not null check (method in ('CASH', 'UPI')),
  amount_inr integer not null check (amount_inr <> 0),
  correction_id uuid references public.pos_bill_correction_audit(id)
    on update restrict on delete restrict deferrable initially deferred,
  reference_note text,
  recorded_at timestamptz not null default now(),
  actor_uid text not null,
  mutation_id text not null,
  unique (mutation_id, method),
  check (
    (entry_type = 'INITIAL' and amount_inr > 0 and correction_id is null)
    or (entry_type = 'CORRECTION_ADJUSTMENT' and amount_inr <> 0 and correction_id is not null)
  )
);

create index if not exists pos_bill_payments_bill_idx
  on public.pos_bill_payments(bill_id, recorded_at asc);
create index if not exists pos_bill_payments_method_date_idx
  on public.pos_bill_payments(method, recorded_at desc);

-- ==============================================================================
-- 8. pos_bill_deletion_audit — Minimal Non-Restorable Deletion Accountability
-- ==============================================================================

create table if not exists public.pos_bill_deletion_audit (
  id uuid primary key default gen_random_uuid(),
  bill_number text not null unique,
  business_date date not null,
  deleted_total_inr integer not null check (deleted_total_inr > 0),
  cash_amount_inr integer not null check (cash_amount_inr >= 0),
  upi_amount_inr integer not null check (upi_amount_inr >= 0),
  deletion_reason text not null check (length(trim(deletion_reason)) >= 2),
  deleted_by text not null,
  deleted_at timestamptz not null default now()
);

create index if not exists pos_bill_deletion_audit_date_idx
  on public.pos_bill_deletion_audit(deleted_at desc, business_date desc);

-- ==============================================================================
-- 9. pos_mutation_receipts — Isolated POS Idempotency Cache
-- ==============================================================================

create table if not exists public.pos_mutation_receipts (
  mutation_id text primary key,
  operation text not null,
  entity_id uuid,
  payload_hash text not null,
  result jsonb not null,
  actor_uid text not null,
  client_timestamp timestamptz,
  applied_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create index if not exists pos_mutation_receipts_entity_idx
  on public.pos_mutation_receipts(entity_id, applied_at desc);

-- ==============================================================================
-- 10. Updated-at Triggers & Controlled Immutability Guards
-- ==============================================================================

drop trigger if exists pos_setups_set_updated_at on public.pos_setups;
create trigger pos_setups_set_updated_at
before update on public.pos_setups
for each row execute function public.set_updated_at();

drop trigger if exists pos_pricing_rules_set_updated_at on public.pos_pricing_rules;
create trigger pos_pricing_rules_set_updated_at
before update on public.pos_pricing_rules
for each row execute function public.set_updated_at();

drop trigger if exists pos_bills_set_updated_at on public.pos_bills;
create trigger pos_bills_set_updated_at
before update on public.pos_bills
for each row execute function public.set_updated_at();

create or replace function public.rd_pos_guard_bill_mutation()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    if current_setting('rd_pos.allow_permanent_delete', true) is distinct from 'on' then
      raise exception 'Direct DELETE on pos_bills is forbidden; use rd_pos_delete_bill().';
    end if;
    return old;
  end if;

  if current_setting('rd_pos.allow_correction_update', true) is distinct from 'on' then
    raise exception 'Direct UPDATE on pos_bills is forbidden; use rd_pos_correct_bill().';
  end if;

  if new.id is distinct from old.id
    or new.bill_number is distinct from old.bill_number
    or new.business_date is distinct from old.business_date
    or new.pricing_snapshot_at is distinct from old.pricing_snapshot_at
    or new.pricing_version is distinct from old.pricing_version
    or new.created_at is distinct from old.created_at
    or new.created_by is distinct from old.created_by then
    raise exception 'Identity fields (UUID, RD Bill ID, business_date, creator metadata) cannot be changed.';
  end if;

  return new;
end;
$$;

drop trigger if exists pos_bills_guard on public.pos_bills;
create trigger pos_bills_guard
before update or delete on public.pos_bills
for each row execute function public.rd_pos_guard_bill_mutation();

create or replace function public.rd_pos_guard_bill_item_mutation()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'UPDATE' then
    raise exception 'pos_bill_items rows cannot be updated directly; use rd_pos_correct_bill().';
  end if;

  if tg_op = 'DELETE'
    and current_setting('rd_pos.allow_correction_update', true) is distinct from 'on'
    and current_setting('rd_pos.allow_permanent_delete', true) is distinct from 'on' then
    raise exception 'Direct DELETE on pos_bill_items is forbidden; use rd_pos_* RPCs.';
  end if;

  return old;
end;
$$;

drop trigger if exists pos_bill_items_guard on public.pos_bill_items;
create trigger pos_bill_items_guard
before update or delete on public.pos_bill_items
for each row execute function public.rd_pos_guard_bill_item_mutation();

create or replace function public.rd_pos_guard_payment_mutation()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'UPDATE' then
    raise exception 'pos_bill_payments ledger entries are append-only and cannot be updated.';
  end if;

  if tg_op = 'DELETE'
    and current_setting('rd_pos.allow_permanent_delete', true) is distinct from 'on' then
    raise exception 'Payment records cannot be deleted individually; use rd_pos_delete_bill() for permanent bill deletion.';
  end if;

  return old;
end;
$$;

drop trigger if exists pos_bill_payments_immutable on public.pos_bill_payments;
create trigger pos_bill_payments_immutable
before update or delete on public.pos_bill_payments
for each row execute function public.rd_pos_guard_payment_mutation();

create or replace function public.rd_pos_guard_correction_audit_mutation()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'UPDATE' then
    raise exception 'pos_bill_correction_audit entries are immutable.';
  end if;

  if tg_op = 'DELETE'
    and current_setting('rd_pos.allow_permanent_delete', true) is distinct from 'on' then
    raise exception 'Direct DELETE on pos_bill_correction_audit is forbidden; use rd_pos_delete_bill().';
  end if;

  return old;
end;
$$;

drop trigger if exists pos_bill_correction_audit_immutable on public.pos_bill_correction_audit;
create trigger pos_bill_correction_audit_immutable
before update or delete on public.pos_bill_correction_audit
for each row execute function public.rd_pos_guard_correction_audit_mutation();

create or replace function public.rd_pos_guard_deletion_audit_mutation()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  raise exception 'pos_bill_deletion_audit records are strictly append-only accountability logs and cannot be %.',
    lower(tg_op);
end;
$$;

drop trigger if exists pos_bill_deletion_audit_immutable on public.pos_bill_deletion_audit;
create trigger pos_bill_deletion_audit_immutable
before update or delete on public.pos_bill_deletion_audit
for each row execute function public.rd_pos_guard_deletion_audit_mutation();

-- ==============================================================================
-- 11. Seed Approved POS Setups (16) & Pricing Rules (25)
-- ==============================================================================

insert into public.pos_setups (
  id, setup_code, display_name, category, category_label, platform, max_players, sort_order
) values
  ('32-A',   '32-A',   '32-A',   '32_ps4',     '32-inch PS4', 'PS4', 1, 1),
  ('32-B',   '32-B',   '32-B',   '32_ps4',     '32-inch PS4', 'PS4', 1, 2),
  ('32-C',   '32-C',   '32-C',   '32_ps4',     '32-inch PS4', 'PS4', 1, 3),
  ('50-A',   '50-A',   '50-A',   '50_ps5',     '50-inch PS5', 'PS5', 2, 4),
  ('50-B',   '50-B',   '50-B',   '50_ps5',     '50-inch PS5', 'PS5', 2, 5),
  ('50-C',   '50-C',   '50-C',   '50_ps4',     '50-inch PS4', 'PS4', 2, 6),
  ('65-A',   '65-A',   '65-A',   '65_ps5',     '65-inch PS5', 'PS5', 4, 7),
  ('65-B',   '65-B',   '65-B',   '65_ps5',     '65-inch PS5', 'PS5', 4, 8),
  ('Pro-01', 'Pro-01', 'Pro-01', 'pro_pc',     'Pro PC',      'PC',  1, 9),
  ('Pro-02', 'Pro-02', 'Pro-02', 'pro_pc',     'Pro PC',      'PC',  1, 10),
  ('PC-01',  'PC-01',  'PC-01',  'regular_pc', 'Regular PC',  'PC',  1, 11),
  ('PC-02',  'PC-02',  'PC-02',  'regular_pc', 'Regular PC',  'PC',  1, 12),
  ('PC-03',  'PC-03',  'PC-03',  'regular_pc', 'Regular PC',  'PC',  1, 13),
  ('PC-04',  'PC-04',  'PC-04',  'regular_pc', 'Regular PC',  'PC',  1, 14),
  ('PC-05',  'PC-05',  'PC-05',  'regular_pc', 'Regular PC',  'PC',  1, 15),
  ('PC-06',  'PC-06',  'PC-06',  'regular_pc', 'Regular PC',  'PC',  1, 16)
on conflict (id) do nothing;

insert into public.pos_pricing_rules (
  id, setup_id, player_count, hourly_rate_inr, extension_rate_inr
) values
  ('pos-rule-32-A-1p',   '32-A',   1, 100, 50),
  ('pos-rule-32-B-1p',   '32-B',   1, 100, 50),
  ('pos-rule-32-C-1p',   '32-C',   1, 100, 50),
  ('pos-rule-50-A-1p',   '50-A',   1, 130, 70),
  ('pos-rule-50-A-2p',   '50-A',   2, 220, 120),
  ('pos-rule-50-B-1p',   '50-B',   1, 130, 70),
  ('pos-rule-50-B-2p',   '50-B',   2, 220, 120),
  ('pos-rule-50-C-1p',   '50-C',   1, 120, 60),
  ('pos-rule-50-C-2p',   '50-C',   2, 200, 100),
  ('pos-rule-65-A-1p',   '65-A',   1, 200, 100),
  ('pos-rule-65-A-2p',   '65-A',   2, 250, 130),
  ('pos-rule-65-A-3p',   '65-A',   3, 300, 150),
  ('pos-rule-65-A-4p',   '65-A',   4, 400, 200),
  ('pos-rule-65-B-1p',   '65-B',   1, 200, 100),
  ('pos-rule-65-B-2p',   '65-B',   2, 250, 130),
  ('pos-rule-65-B-3p',   '65-B',   3, 300, 150),
  ('pos-rule-65-B-4p',   '65-B',   4, 400, 200),
  ('pos-rule-Pro-01-1p', 'Pro-01', 1, 130, 70),
  ('pos-rule-Pro-02-1p', 'Pro-02', 1, 130, 70),
  ('pos-rule-PC-01-1p',  'PC-01',  1, 100, 50),
  ('pos-rule-PC-02-1p',  'PC-02',  1, 100, 50),
  ('pos-rule-PC-03-1p',  'PC-03',  1, 100, 50),
  ('pos-rule-PC-04-1p',  'PC-04',  1, 100, 50),
  ('pos-rule-PC-05-1p',  'PC-05',  1, 100, 50),
  ('pos-rule-PC-06-1p',  'PC-06',  1, 100, 50)
on conflict (id) do nothing;

-- ==============================================================================
-- 12. Security & Row Level Security (Firebase Staff Only; Zero Anon Access)
-- ==============================================================================

revoke all on sequence public.pos_rd_bill_seq from public, anon, authenticated;

revoke all on table
  public.pos_setups,
  public.pos_pricing_rules,
  public.pos_bills,
  public.pos_bill_items,
  public.pos_bill_correction_audit,
  public.pos_bill_payments,
  public.pos_bill_deletion_audit,
  public.pos_mutation_receipts
from public, anon, authenticated;

grant select on table
  public.pos_setups,
  public.pos_pricing_rules,
  public.pos_bills,
  public.pos_bill_items,
  public.pos_bill_correction_audit,
  public.pos_bill_payments,
  public.pos_bill_deletion_audit
to authenticated;

do $$
declare
  pos_table text;
begin
  -- Private idempotency table has RLS enabled with zero browser policies
  alter table public.pos_mutation_receipts enable row level security;
  drop policy if exists rd_pos_firebase_staff_read on public.pos_mutation_receipts;

  foreach pos_table in array array[
    'pos_setups',
    'pos_pricing_rules',
    'pos_bills',
    'pos_bill_items',
    'pos_bill_correction_audit',
    'pos_bill_payments',
    'pos_bill_deletion_audit'
  ]
  loop
    execute format('alter table public.%I enable row level security', pos_table);
    execute format('drop policy if exists rd_pos_firebase_staff_read on public.%I', pos_table);
    execute format(
      'create policy rd_pos_firebase_staff_read on public.%I for select to authenticated using ((select public.is_rd_firebase_staff()) is true)',
      pos_table
    );
  end loop;
end;
$$;

-- ==============================================================================
-- 13. Additive Supabase Realtime Publication (POS Billing Tables Only)
-- ==============================================================================

do $$
declare
  realtime_table text;
begin
  foreach realtime_table in array array[
    'pos_bills',
    'pos_bill_items',
    'pos_bill_payments',
    'pos_bill_correction_audit'
  ]
  loop
    begin
      execute format('alter publication supabase_realtime add table public.%I', realtime_table);
    exception when duplicate_object then
      null;
    when undefined_object then
      null;
    end;
  end loop;
end;
$$;

commit;
