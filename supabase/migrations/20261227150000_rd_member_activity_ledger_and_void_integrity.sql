-- ==============================================================================
-- MIGRATION: 20261227150000_rd_member_activity_ledger_and_void_integrity.sql
--
-- Purpose:
--   Transforms Digital Members -> Member Details into a canonical, reconciled
--   activity & accounting ledger without duplicate food/session/bill counting:
--     1. Additive soft-void & explicit refund tracking on `pos_bills`,
--        `pos_bill_deletion_audit`, and `session_bills`, plus cancellation &
--        advance refund tracking on `bookings` and `session_deletion_audit`.
--     2. Hardened mutation guards preventing physical deletion of settled or
--        wallet-linked POS bills and permitting controlled single-transition
--        admin voids while locking monetary & identity fields.
--     3. Safe POS deletion/voiding (`rd_pos_delete_bill`):
--          - Hard-delete ONLY strictly unpaid, zero-received, unlinked bills.
--          - Soft-void + idempotent single wallet reversal (`REVERSAL` CREDIT)
--            and/or explicit Cash/UPI refund tracking for paid/wallet bills.
--          - Excludes `is_voided = true` from active POS lists & financials.
--     4. Safe unbilled session deletion (`rd_delete_unbilled_session`) and
--        admin-only billed session void (`rd_void_session_bill`), plus
--        cancellation metadata on `rd_apply_mutation('cancel_booking', ...)`.
--     5. Strict cluster-wide wallet member link conflict prevention
--        (`rd_link_record_wallet_member`) + idempotent no-duplicate audit logs
--        + admin conflict resolution (`rd_resolve_member_link_conflict`).
--     6. Accurate overlap-free actual gaming duration via PG17 multirange
--        coalescing (`actual_start_time`, `segment_start_time`, pauses, IST
--        operating close cap, and `session_bills.actual_played_seconds`),
--        canonical food line provenance (zero double-counting), food change log
--        (`session_food_order_events`), and reconciled financial summaries in
--        `rd_get_wallet_member_profile` & `rd_get_wallet_member_history`.
-- ==============================================================================

begin;

-- ------------------------------------------------------------------------------
-- 1. Additive Schema Extensions (Forward-Only, Zero History Loss)
-- ------------------------------------------------------------------------------

alter table public.pos_bills
  add column if not exists is_voided boolean not null default false,
  add column if not exists voided_at timestamptz,
  add column if not exists voided_by text,
  add column if not exists void_reason text,
  add column if not exists refund_method text,
  add column if not exists refund_cash_inr integer not null default 0,
  add column if not exists refund_upi_inr integer not null default 0,
  add column if not exists refund_wallet_inr integer not null default 0,
  add column if not exists wallet_reversal_transaction_id uuid references public.wallet_transactions(id) on update restrict on delete restrict,
  add column if not exists void_mutation_id text;

alter table public.pos_bills
  drop constraint if exists pos_bills_refund_method_chk,
  drop constraint if exists pos_bills_refund_cash_nonneg_chk,
  drop constraint if exists pos_bills_refund_upi_nonneg_chk,
  drop constraint if exists pos_bills_refund_wallet_nonneg_chk,
  drop constraint if exists pos_bills_void_consistency_chk;

alter table public.pos_bills
  add constraint pos_bills_refund_method_chk
    check (
      refund_method is null
      or refund_method in (
        'NONE',
        'WALLET_REVERSAL',
        'CASH',
        'UPI',
        'CASH_UPI',
        'WALLET_AND_CASH',
        'WALLET_AND_UPI',
        'WALLET_AND_CASH_UPI'
      )
    ),
  add constraint pos_bills_refund_cash_nonneg_chk check (refund_cash_inr >= 0),
  add constraint pos_bills_refund_upi_nonneg_chk check (refund_upi_inr >= 0),
  add constraint pos_bills_refund_wallet_nonneg_chk check (refund_wallet_inr >= 0),
  add constraint pos_bills_void_consistency_chk
    check (
      (not is_voided)
      or (
        voided_at is not null
        and char_length(btrim(coalesce(void_reason, ''))) >= 3
        and refund_method is not null
        and (refund_cash_inr + refund_upi_inr + refund_wallet_inr) = total_received_inr
      )
    );

create index if not exists pos_bills_active_business_date_idx
  on public.pos_bills (business_date desc, created_at desc)
  where (is_voided = false);

create index if not exists pos_bills_member_created_idx
  on public.pos_bills (wallet_member_uuid, created_at desc)
  where (wallet_member_uuid is not null);

alter table public.pos_bill_deletion_audit
  add column if not exists delete_mode text not null default 'HARD_DELETE',
  add column if not exists wallet_amount_inr integer not null default 0,
  add column if not exists refund_method text,
  add column if not exists refund_cash_inr integer not null default 0,
  add column if not exists refund_upi_inr integer not null default 0,
  add column if not exists refund_wallet_inr integer not null default 0,
  add column if not exists wallet_reversal_transaction_id uuid,
  add column if not exists void_mutation_id text,
  add column if not exists before_snapshot jsonb;

alter table public.pos_bill_deletion_audit
  drop constraint if exists pos_bill_deletion_audit_delete_mode_chk;
alter table public.pos_bill_deletion_audit
  add constraint pos_bill_deletion_audit_delete_mode_chk
    check (delete_mode in ('HARD_DELETE', 'VOID_REVERSAL'));

alter table public.session_bills
  add column if not exists is_voided boolean not null default false,
  add column if not exists voided_at timestamptz,
  add column if not exists voided_by text,
  add column if not exists void_reason text,
  add column if not exists refund_method text,
  add column if not exists refund_cash_inr integer not null default 0,
  add column if not exists refund_upi_inr integer not null default 0,
  add column if not exists refund_wallet_inr integer not null default 0,
  add column if not exists was_booking_food_claimed boolean not null default false,
  add column if not exists void_mutation_id text;

alter table public.session_bills
  drop constraint if exists session_bills_refund_method_chk,
  drop constraint if exists session_bills_refund_cash_nonneg_chk,
  drop constraint if exists session_bills_refund_upi_nonneg_chk,
  drop constraint if exists session_bills_refund_wallet_nonneg_chk,
  drop constraint if exists session_bills_void_consistency_chk;

alter table public.session_bills
  add constraint session_bills_refund_method_chk
    check (
      refund_method is null
      or refund_method in (
        'NONE',
        'WALLET_REVERSAL',
        'CASH',
        'UPI',
        'CASH_UPI'
      )
    ),
  add constraint session_bills_refund_cash_nonneg_chk check (refund_cash_inr >= 0),
  add constraint session_bills_refund_upi_nonneg_chk check (refund_upi_inr >= 0),
  add constraint session_bills_refund_wallet_nonneg_chk check (refund_wallet_inr >= 0),
  add constraint session_bills_void_consistency_chk
    check (
      (not is_voided)
      or (
        voided_at is not null
        and char_length(btrim(coalesce(void_reason, ''))) >= 3
        and refund_method is not null
      )
    );

-- Ensure voided group session bills do not block another sibling session in the group
drop index if exists public.session_bills_group_booking_food_uniq;
create unique index if not exists session_bills_group_booking_food_uniq
  on public.session_bills (booking_group_id)
  where ((booking_food_claimed = true) and (booking_group_id is not null) and (is_voided = false));

create index if not exists session_bills_active_session_idx
  on public.session_bills (session_id)
  where (is_voided = false);

create index if not exists sessions_member_created_idx
  on public.sessions (wallet_member_uuid, created_at desc)
  where (wallet_member_uuid is not null);

alter table public.bookings
  add column if not exists cancellation_reason text,
  add column if not exists advance_refund_status text,
  add column if not exists refunded_cash_inr integer not null default 0,
  add column if not exists refunded_upi_inr integer not null default 0,
  add column if not exists refunded_at timestamptz,
  add column if not exists refunded_by text,
  add column if not exists refund_reference_note text;

alter table public.bookings
  drop constraint if exists bookings_advance_refund_status_chk,
  drop constraint if exists bookings_refunded_cash_nonneg_chk,
  drop constraint if exists bookings_refunded_upi_nonneg_chk;

alter table public.bookings
  add constraint bookings_advance_refund_status_chk
    check (
      advance_refund_status is null
      or advance_refund_status in (
        'NOT_APPLICABLE',
        'PENDING_REFUND',
        'REFUNDED_CASH',
        'REFUNDED_UPI',
        'REFUNDED_SPLIT',
        'RETAINED'
      )
    ),
  add constraint bookings_refunded_cash_nonneg_chk check (refunded_cash_inr >= 0),
  add constraint bookings_refunded_upi_nonneg_chk check (refunded_upi_inr >= 0);

create table if not exists public.session_deletion_audit (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  session_id text not null unique,
  booking_id text,
  booking_group_id text,
  wallet_member_uuid uuid,
  station_id text not null,
  business_date date,
  token_number integer,
  token_display text,
  customer_name text not null,
  customer_phone text,
  deletion_reason text not null check (char_length(btrim(deletion_reason)) >= 3),
  before_snapshot jsonb not null,
  mutation_id text,
  deleted_by text not null,
  deleted_at timestamptz not null default pg_catalog.now()
);

create index if not exists session_deletion_audit_date_idx
  on public.session_deletion_audit (deleted_at desc, business_date desc);

alter table public.session_deletion_audit enable row level security;
alter table public.session_deletion_audit force row level security;
revoke all on table public.session_deletion_audit from public, anon;
grant select on table public.session_deletion_audit to authenticated;
grant all on table public.session_deletion_audit to service_role;

drop policy if exists rd_session_deletion_audit_staff_read on public.session_deletion_audit;
create policy rd_session_deletion_audit_staff_read
  on public.session_deletion_audit
  for select
  to authenticated
  using ((select public.is_rd_firebase_staff()) is true);

create or replace function public.rd_guard_session_deletion_audit_mutation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'session_deletion_audit records are append-only and cannot be %.', lower(tg_op)
    using errcode = '42501';
end;
$$;

revoke all on function public.rd_guard_session_deletion_audit_mutation() from public, anon, authenticated;

drop trigger if exists session_deletion_audit_immutable on public.session_deletion_audit;
create trigger session_deletion_audit_immutable
  before update or delete on public.session_deletion_audit
  for each row execute function public.rd_guard_session_deletion_audit_mutation();

-- Strict database-level uniqueness: at most ONE wallet REVERSAL CREDIT per pos_bill_id
create unique index if not exists wallet_transactions_unique_pos_bill_reversal_idx
  on public.wallet_transactions (pos_bill_id)
  where (pos_bill_id is not null and transaction_type = 'REVERSAL' and direction = 'CREDIT');

-- Safely expand wallet_member_audit.event_type constraint if present
do $$
declare
  v_con record;
  v_bad integer := 0;
begin
  select count(*) into v_bad
  from public.wallet_member_audit
  where event_type is null
     or event_type not in (
       'MEMBER_CREATED', 'MEMBER_REACTIVATED', 'MEMBER_STATUS_CHANGED',
       'MEMBER_AVATAR_UPDATED', 'MEMBER_PROFILE_UPDATED', 'CARD_REPLACED',
       'MEMBERSHIP_EXPIRED', 'BALANCE_EXPIRED_LOCKED', 'WALLET_TOPUP',
       'WALLET_DEDUCTION', 'IDEMPOTENT_REPLAY', 'RECORD_LINKED',
       'LINK_CONFLICT_RESOLVED', 'POS_BILL_VOIDED', 'SESSION_BILL_VOIDED',
       'SESSION_DELETED', 'BOOKING_CANCELLED', 'BILL_DEBIT'
     );

  if v_bad = 0 then
    for v_con in
      select c.conname
      from pg_catalog.pg_constraint c
      join pg_catalog.pg_class t on t.oid = c.conrelid
      join pg_catalog.pg_namespace n on n.oid = t.relnamespace
      where n.nspname = 'public'
        and t.relname = 'wallet_member_audit'
        and c.contype = 'c'
        and pg_catalog.pg_get_constraintdef(c.oid) ~* '\yevent_type\y'
    loop
      execute format('alter table public.wallet_member_audit drop constraint %I', v_con.conname);
    end loop;

    alter table public.wallet_member_audit
      add constraint wallet_member_audit_event_type_check
      check (event_type in (
        'MEMBER_CREATED', 'MEMBER_REACTIVATED', 'MEMBER_STATUS_CHANGED',
        'MEMBER_AVATAR_UPDATED', 'MEMBER_PROFILE_UPDATED', 'CARD_REPLACED',
        'MEMBERSHIP_EXPIRED', 'BALANCE_EXPIRED_LOCKED', 'WALLET_TOPUP',
        'WALLET_DEDUCTION', 'IDEMPOTENT_REPLAY', 'RECORD_LINKED',
        'LINK_CONFLICT_RESOLVED', 'POS_BILL_VOIDED', 'SESSION_BILL_VOIDED',
        'SESSION_DELETED', 'BOOKING_CANCELLED', 'BILL_DEBIT'
      ));
  end if;
end $$;

-- Ensure realtime publication covers POS bills, payments, wallet ledger, members, food events, session bills
do $$
declare
  v_tbl text;
  v_tables text[] := array[
    'pos_bills',
    'pos_bill_payments',
    'wallet_transactions',
    'wallet_members',
    'member_wallets',
    'session_food_order_events',
    'session_bills'
  ];
begin
  if exists (select 1 from pg_catalog.pg_publication where pubname = 'supabase_realtime') then
    foreach v_tbl in array v_tables
    loop
      if exists (
        select 1 from information_schema.tables
        where table_schema = 'public' and table_name = v_tbl
      ) and not exists (
        select 1 from pg_catalog.pg_publication_tables
        where pubname = 'supabase_realtime'
          and schemaname = 'public'
          and tablename = v_tbl
      ) then
        execute format('alter publication supabase_realtime add table public.%I', v_tbl);
      end if;
    end loop;
  end if;
end $$;

-- ------------------------------------------------------------------------------
-- 2. Trigger Guards for Void & Delete Integrity
-- ------------------------------------------------------------------------------

create or replace function public.rd_pos_guard_bill_mutation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if pg_catalog.current_setting('rd_pos.allow_permanent_delete', true) <> 'on' then
      raise exception 'POS bills can only be deleted or voided via rd_pos_delete_bill().'
        using errcode = '42501';
    end if;
    if old.is_voided
       or old.total_received_inr <> 0
       or old.wallet_paid_total_inr <> 0
       or exists (
         select 1 from public.wallet_transactions wt
         where wt.pos_bill_id = old.id
            or (wt.source_type in ('POS_BILL', 'POS_DUE_SETTLEMENT') and wt.source_id = old.id::text)
       ) then
      raise exception 'Paid, partially settled, wallet-linked, or voided POS bill "%" cannot be physically deleted.', old.bill_number
        using errcode = '42501';
    end if;
    return old;
  end if;

  if tg_op = 'UPDATE' then
    if old.is_voided then
      raise exception 'Voided POS bill "%" is permanently immutable.', old.bill_number
        using errcode = '42501';
    end if;

    if pg_catalog.current_setting('rd_pos.allow_void_update', true) = 'on' then
      if not (old.is_voided = false and new.is_voided = true) then
        raise exception 'Void update must transition is_voided from false to true.'
          using errcode = '42501';
      end if;

      if new.id is distinct from old.id
         or new.bill_number is distinct from old.bill_number
         or new.business_date is distinct from old.business_date
         or new.customer_name is distinct from old.customer_name
         or new.customer_phone is distinct from old.customer_phone
         or new.initial_subtotal_inr is distinct from old.initial_subtotal_inr
         or new.extension_subtotal_inr is distinct from old.extension_subtotal_inr
         or new.food_subtotal_inr is distinct from old.food_subtotal_inr
         or new.total_amount_inr is distinct from old.total_amount_inr
         or new.cash_paid_total_inr is distinct from old.cash_paid_total_inr
         or new.upi_paid_total_inr is distinct from old.upi_paid_total_inr
         or new.wallet_paid_total_inr is distinct from old.wallet_paid_total_inr
         or new.total_received_inr is distinct from old.total_received_inr
         or new.amount_due_inr is distinct from old.amount_due_inr
         or new.payment_mode is distinct from old.payment_mode
         or new.payment_status is distinct from old.payment_status
         or new.wallet_member_uuid is distinct from old.wallet_member_uuid
         or new.pricing_snapshot_at is distinct from old.pricing_snapshot_at
         or new.pricing_version is distinct from old.pricing_version
         or new.created_at is distinct from old.created_at
         or new.created_by is distinct from old.created_by then
        raise exception 'Voiding a POS bill cannot alter historical financial totals or identity columns.'
          using errcode = '42501';
      end if;
      return new;
    end if;

    if pg_catalog.current_setting('rd_pos.allow_correction_update', true) <> 'on' then
      raise exception 'POS bills can only be updated via authorised RPCs.'
        using errcode = '42501';
    end if;

    if new.is_voided is distinct from old.is_voided
       or new.voided_at is distinct from old.voided_at
       or new.voided_by is distinct from old.voided_by
       or new.void_reason is distinct from old.void_reason
       or new.refund_method is distinct from old.refund_method
       or new.refund_cash_inr is distinct from old.refund_cash_inr
       or new.refund_upi_inr is distinct from old.refund_upi_inr
       or new.refund_wallet_inr is distinct from old.refund_wallet_inr
       or new.wallet_reversal_transaction_id is distinct from old.wallet_reversal_transaction_id
       or new.void_mutation_id is distinct from old.void_mutation_id then
      raise exception 'Correction updates cannot modify void/refund metadata.'
        using errcode = '42501';
    end if;

    if new.id is distinct from old.id
       or new.bill_number is distinct from old.bill_number
       or new.business_date is distinct from old.business_date
       or new.pricing_snapshot_at is distinct from old.pricing_snapshot_at
       or new.pricing_version is distinct from old.pricing_version
       or new.created_at is distinct from old.created_at
       or new.created_by is distinct from old.created_by then
      raise exception 'POS bill identity/pricing snapshot columns are immutable.'
        using errcode = '42501';
    end if;

    return new;
  end if;

  return new;
end;
$$;

revoke all on function public.rd_pos_guard_bill_mutation() from public, anon, authenticated;

create or replace function public.rd_guard_session_bill_mutation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'session_bills rows cannot be deleted directly; void via rd_void_session_bill().'
      using errcode = '42501';
  end if;

  if tg_op = 'UPDATE' then
    if old.is_voided then
      raise exception 'Voided session bill "%" is permanently immutable.', old.bill_number
        using errcode = '42501';
    end if;

    if pg_catalog.current_setting('rd_session_bill.allow_void_update', true) = 'on' then
      if not (old.is_voided = false and new.is_voided = true) then
        raise exception 'Session bill void update must transition is_voided from false to true.'
          using errcode = '42501';
      end if;

      if new.id is distinct from old.id
         or new.bill_number is distinct from old.bill_number
         or new.session_id is distinct from old.session_id
         or new.booking_id is distinct from old.booking_id
         or new.booking_group_id is distinct from old.booking_group_id
         or new.business_date is distinct from old.business_date
         or new.token_number is distinct from old.token_number
         or new.token_display is distinct from old.token_display
         or new.station_id is distinct from old.station_id
         or new.setup_name_snapshot is distinct from old.setup_name_snapshot
         or new.setup_title_snapshot is distinct from old.setup_title_snapshot
         or new.platform_snapshot is distinct from old.platform_snapshot
         or new.player_count_snapshot is distinct from old.player_count_snapshot
         or new.customer_name_snapshot is distinct from old.customer_name_snapshot
         or new.customer_phone_snapshot is distinct from old.customer_phone_snapshot
         or new.actual_played_seconds is distinct from old.actual_played_seconds
         or new.actual_duration_display is distinct from old.actual_duration_display
         or new.total_pause_seconds_snapshot is distinct from old.total_pause_seconds_snapshot
         or new.food_subtotal_inr is distinct from old.food_subtotal_inr
         or new.gameplay_amount_inr is distinct from old.gameplay_amount_inr
         or new.final_total_inr is distinct from old.final_total_inr
         or new.created_by is distinct from old.created_by
         or new.created_at is distinct from old.created_at then
        raise exception 'Voiding a session bill cannot mutate immutable bill amounts or identity snapshots.'
          using errcode = '42501';
      end if;
      return new;
    end if;

    if pg_catalog.current_setting('rd_session_bill.allow_print_status_update', true) <> 'on' then
      raise exception 'Session bills are financially immutable; only authorised print updates or admin voids are allowed.'
        using errcode = '42501';
    end if;

    if new.id is distinct from old.id
       or new.bill_number is distinct from old.bill_number
       or new.session_id is distinct from old.session_id
       or new.booking_id is distinct from old.booking_id
       or new.booking_group_id is distinct from old.booking_group_id
       or new.booking_food_claimed is distinct from old.booking_food_claimed
       or new.business_date is distinct from old.business_date
       or new.token_number is distinct from old.token_number
       or new.token_display is distinct from old.token_display
       or new.station_id is distinct from old.station_id
       or new.setup_name_snapshot is distinct from old.setup_name_snapshot
       or new.setup_title_snapshot is distinct from old.setup_title_snapshot
       or new.platform_snapshot is distinct from old.platform_snapshot
       or new.player_count_snapshot is distinct from old.player_count_snapshot
       or new.customer_name_snapshot is distinct from old.customer_name_snapshot
       or new.customer_phone_snapshot is distinct from old.customer_phone_snapshot
       or new.actual_played_seconds is distinct from old.actual_played_seconds
       or new.actual_duration_display is distinct from old.actual_duration_display
       or new.total_pause_seconds_snapshot is distinct from old.total_pause_seconds_snapshot
       or new.food_subtotal_inr is distinct from old.food_subtotal_inr
       or new.gameplay_amount_inr is distinct from old.gameplay_amount_inr
       or new.final_total_inr is distinct from old.final_total_inr
       or new.mutation_id is distinct from old.mutation_id
       or new.is_voided is distinct from old.is_voided
       or new.voided_at is distinct from old.voided_at
       or new.voided_by is distinct from old.voided_by
       or new.void_reason is distinct from old.void_reason
       or new.refund_method is distinct from old.refund_method
       or new.refund_cash_inr is distinct from old.refund_cash_inr
       or new.refund_upi_inr is distinct from old.refund_upi_inr
       or new.refund_wallet_inr is distinct from old.refund_wallet_inr
       or new.was_booking_food_claimed is distinct from old.was_booking_food_claimed
       or new.created_by is distinct from old.created_by
       or new.created_at is distinct from old.created_at then
      raise exception 'Session bill financial and identity columns cannot be modified during print updates.'
        using errcode = '42501';
    end if;

    return new;
  end if;

  return new;
end;
$$;

revoke all on function public.rd_guard_session_bill_mutation() from public, anon, authenticated;

-- ------------------------------------------------------------------------------
-- 3. Private Time-Range & Overlap-Free Gaming Duration Helpers (PG17)
-- ------------------------------------------------------------------------------

create or replace function public.rd_internal_session_pause_seconds(
  p_session public.sessions,
  p_win_start timestamptz,
  p_win_end timestamptz
)
returns integer
language plpgsql
stable
set search_path = ''
as $$
declare
  v_mr pg_catalog.tstzmultirange;
  v_secs numeric := 0;
  v_has_intervals boolean := false;
  v_open_pause_end timestamptz;
begin
  if p_win_start is null or p_win_end is null or p_win_end <= p_win_start then
    return 0;
  end if;

  select count(*) > 0
  into v_has_intervals
  from public.session_pause_intervals p
  where p.session_id = p_session.id;

  if v_has_intervals then
    select pg_catalog.range_agg(
      pg_catalog.tstzrange(
        greatest(p.paused_at, p_win_start),
        least(coalesce(p.resumed_at, p_win_end), p_win_end),
        '[)'
      )
    )
    into v_mr
    from public.session_pause_intervals p
    where p.session_id = p_session.id
      and p.paused_at < p_win_end
      and coalesce(p.resumed_at, p_win_end) > p_win_start;

    if p_session.is_paused and p_session.current_pause_start is not null
       and p_session.current_pause_start < p_win_end then
      v_mr := coalesce(v_mr, '{}'::pg_catalog.tstzmultirange)
        + pg_catalog.tstzmultirange(
            pg_catalog.tstzrange(
              greatest(p_session.current_pause_start, p_win_start),
              p_win_end,
              '[)'
            )
          );
    end if;

    if v_mr is not null then
      select coalesce(sum(extract(epoch from (upper(r) - lower(r)))), 0)
      into v_secs
      from pg_catalog.unnest(v_mr) as r
      where upper(r) > lower(r);
      return greatest(0, least(floor(extract(epoch from (p_win_end - p_win_start)))::integer, floor(v_secs)::integer));
    end if;
    return 0;
  end if;

  v_secs := greatest(0, coalesce(p_session.total_pause_seconds, 0));
  if p_session.is_paused and p_session.current_pause_start is not null then
    v_open_pause_end := p_win_end;
    if v_open_pause_end > p_session.current_pause_start then
      v_secs := v_secs + extract(epoch from (v_open_pause_end - greatest(p_session.current_pause_start, p_win_start)));
    end if;
  end if;

  return greatest(0, least(floor(extract(epoch from (p_win_end - p_win_start)))::integer, floor(v_secs)::integer));
end;
$$;

revoke all on function public.rd_internal_session_pause_seconds(public.sessions, timestamptz, timestamptz) from public, anon, authenticated;

create or replace function public.rd_internal_session_time_metrics(
  p_session public.sessions,
  p_ref_now timestamptz default pg_catalog.now()
)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_now timestamptz := coalesce(p_ref_now, pg_catalog.now());
  v_start timestamptz := coalesce(p_session.actual_start_time, p_session.start_time, p_session.created_at);
  v_seg_start timestamptz := coalesce(p_session.segment_start_time, p_session.actual_start_time, p_session.start_time, p_session.created_at);
  v_close_ts timestamptz;
  v_end timestamptz;
  v_planned_end timestamptz;
  v_sb public.session_bills%rowtype;
  v_sp public.session_pending_food_bills%rowtype;
  v_has_sb boolean := false;
  v_has_sp boolean := false;
  v_pause_secs integer := 0;
  v_seg_pause_secs integer := 0;
  v_actual_secs integer := 0;
  v_seg_secs integer := 0;
  v_ext_mins integer := 0;
  v_transfer_cnt integer := 0;
  v_activity_kind text := 'WALK_IN_SESSION';
begin
  if p_session.status = 'cancelled' then
    v_end := coalesce(p_session.final_end_time, p_session.completed_at, p_session.updated_at, v_start);
    return jsonb_build_object(
      'actualPlayedSeconds', 0,
      'segmentPlayedSeconds', 0,
      'totalPauseSeconds', greatest(0, coalesce(p_session.total_pause_seconds, 0)),
      'plannedDurationMinutes', greatest(0, coalesce(p_session.planned_duration_minutes, 0)),
      'extensionMinutes', 0,
      'actualStartTimeIso', v_start,
      'scheduledStartTimeIso', p_session.start_time,
      'segmentStartTimeIso', p_session.segment_start_time,
      'actualEndTimeIso', v_end,
      'plannedEndTimeIso', coalesce(p_session.current_end_time, p_session.end_time),
      'activityKind', 'CANCELLED_SESSION',
      'transferCount', 0
    );
  end if;

  select * into v_sb
  from public.session_bills sb
  where sb.session_id = p_session.id
    and sb.is_voided = false
  limit 1;
  v_has_sb := found;

  if not v_has_sb then
    select * into v_sp
    from public.session_pending_food_bills sp
    where sp.session_id = p_session.id
    limit 1;
    v_has_sp := found;
  end if;

  select coalesce(sum(e.added_minutes), 0)::integer
  into v_ext_mins
  from public.session_extensions e
  where e.session_id = p_session.id;

  select count(*)::integer
  into v_transfer_cnt
  from public.session_transfers t
  where t.session_id = p_session.id
     or t.source_session_id = p_session.id
     or t.target_session_id = p_session.id;

  if p_session.parent_session_id is not null or p_session.origin_session_id is not null then
    v_activity_kind := 'SPLIT_TRANSFER_SEGMENT';
  elsif p_session.booking_id is not null then
    v_activity_kind := 'BOOKING_CONVERTED_SESSION';
  elsif p_session.mode = 'OPEN_TIMER' then
    v_activity_kind := 'OPEN_TIMER_SESSION';
  else
    v_activity_kind := 'WALK_IN_SESSION';
  end if;

  -- Operating close cap in Asia/Kolkata: 23:30 of the session's start business day
  v_close_ts := (((v_start at time zone 'Asia/Kolkata')::date)::timestamp + time '23:30') at time zone 'Asia/Kolkata';
  if v_close_ts <= v_start then
    v_close_ts := v_close_ts + interval '1 day';
  end if;

  if p_session.status = 'completed' then
    v_end := coalesce(p_session.final_end_time, p_session.completed_at, p_session.end_time, p_session.updated_at, v_start);
  else
    v_end := least(v_now, v_close_ts);
  end if;
  if v_end < v_start then
    v_end := v_start;
  end if;

  v_planned_end := case
    when p_session.mode = 'OPEN_TIMER' then null
    else coalesce(
      p_session.current_end_time,
      p_session.end_time,
      case
        when coalesce(p_session.planned_duration_minutes, 0) > 0
          then v_start + pg_catalog.make_interval(mins => p_session.planned_duration_minutes + v_ext_mins)
        else null
      end
    )
  end;

  v_pause_secs := public.rd_internal_session_pause_seconds(p_session, v_start, v_end);
  if v_seg_start > v_start then
    v_seg_pause_secs := public.rd_internal_session_pause_seconds(p_session, v_seg_start, v_end);
  else
    v_seg_pause_secs := v_pause_secs;
  end if;

  if v_has_sb then
    v_actual_secs := greatest(0, v_sb.actual_played_seconds);
    v_pause_secs := greatest(0, coalesce(v_sb.total_pause_seconds_snapshot, v_pause_secs));
  elsif v_has_sp then
    v_actual_secs := greatest(0, v_sp.actual_played_seconds);
    v_pause_secs := greatest(0, coalesce(v_sp.total_pause_seconds_snapshot, v_pause_secs));
  else
    v_actual_secs := greatest(0, floor(extract(epoch from (v_end - v_start)))::integer - v_pause_secs);
  end if;

  if v_seg_start > v_start then
    v_seg_secs := greatest(0, floor(extract(epoch from (greatest(v_end, v_seg_start) - v_seg_start)))::integer - v_seg_pause_secs);
  else
    v_seg_secs := v_actual_secs;
  end if;

  return jsonb_build_object(
    'actualPlayedSeconds', v_actual_secs,
    'segmentPlayedSeconds', v_seg_secs,
    'totalPauseSeconds', v_pause_secs,
    'plannedDurationMinutes', greatest(0, coalesce(p_session.planned_duration_minutes, 0)),
    'extensionMinutes', v_ext_mins,
    'actualStartTimeIso', v_start,
    'scheduledStartTimeIso', p_session.start_time,
    'segmentStartTimeIso', p_session.segment_start_time,
    'actualEndTimeIso', case when p_session.status = 'completed' then v_end else null end,
    'plannedEndTimeIso', v_planned_end,
    'activityKind', v_activity_kind,
    'transferCount', v_transfer_cnt
  );
end;
$$;

revoke all on function public.rd_internal_session_time_metrics(public.sessions, timestamptz) from public, anon, authenticated;

-- Overlap-free interval-merged actual played seconds across all non-cancelled member sessions
create or replace function public.rd_internal_member_merged_play_seconds(
  p_member_uuid uuid,
  p_today_ist date default null,
  p_ref_now timestamptz default pg_catalog.now()
)
returns integer
language plpgsql
stable
set search_path = ''
as $$
declare
  v_now timestamptz := coalesce(p_ref_now, pg_catalog.now());
  v_day_clip pg_catalog.tstzrange := null;
  v_total_mr pg_catalog.tstzmultirange := '{}'::pg_catalog.tstzmultirange;
  v_last_station_label text := null;
  v_summary_json jsonb;
  v_sess public.sessions%rowtype;
  v_sb public.session_bills%rowtype;
  v_sp public.session_pending_food_bills%rowtype;
  v_start timestamptz;
  v_end timestamptz;
  v_close_ts timestamptz;
  v_active_mr pg_catalog.tstzmultirange;
  v_pause_mr pg_catalog.tstzmultirange;
  v_has_intervals boolean;
  v_open_end timestamptz;
  v_secs numeric := 0;
  v_bill_override_mr pg_catalog.tstzmultirange;
begin
  if p_today_ist is not null then
    v_day_clip := pg_catalog.tstzrange(
      (p_today_ist::timestamp at time zone 'Asia/Kolkata'),
      ((p_today_ist + 1)::timestamp at time zone 'Asia/Kolkata'),
      '[)'
    );
  end if;

  for v_sess in
    select s.*
    from public.sessions s
    where s.wallet_member_uuid = p_member_uuid
      and s.status <> 'cancelled'
  loop
    v_start := coalesce(v_sess.segment_start_time, v_sess.actual_start_time, v_sess.start_time, v_sess.created_at);
    if v_start is null then
      continue;
    end if;

    v_close_ts := (((coalesce(v_sess.actual_start_time, v_start) at time zone 'Asia/Kolkata')::date)::timestamp + time '23:30') at time zone 'Asia/Kolkata';
    if v_close_ts <= v_start then
      v_close_ts := v_close_ts + interval '1 day';
    end if;

    if v_sess.status = 'completed' then
      v_end := coalesce(v_sess.final_end_time, v_sess.completed_at, v_sess.end_time, v_sess.updated_at, v_start);
    else
      v_end := least(v_now, v_close_ts);
    end if;
    if v_end <= v_start then
      -- Check if finalized session_bill has explicit actual_played_seconds even without distinct timestamps
      select * into v_sb
      from public.session_bills sb
      where sb.session_id = v_sess.id and sb.is_voided = false
      limit 1;
      if found and v_sb.actual_played_seconds > 0 and v_sess.segment_start_time is null then
        v_end := v_start + pg_catalog.make_interval(secs => v_sb.actual_played_seconds);
      else
        continue;
      end if;
    end if;

    v_active_mr := pg_catalog.tstzmultirange(pg_catalog.tstzrange(v_start, v_end, '[)'));

    select count(*) > 0 into v_has_intervals
    from public.session_pause_intervals p
    where p.session_id = v_sess.id;

    v_pause_mr := '{}'::pg_catalog.tstzmultirange;
    if v_has_intervals then
      select coalesce(
        pg_catalog.range_agg(
          pg_catalog.tstzrange(
            greatest(p.paused_at, v_start),
            least(coalesce(p.resumed_at, v_end), v_end),
            '[)'
          )
        ),
        '{}'::pg_catalog.tstzmultirange
      )
      into v_pause_mr
      from public.session_pause_intervals p
      where p.session_id = v_sess.id
        and p.paused_at < v_end
        and coalesce(p.resumed_at, v_end) > v_start;

      if v_sess.is_paused and v_sess.current_pause_start is not null and v_sess.current_pause_start < v_end then
        v_pause_mr := v_pause_mr + pg_catalog.tstzmultirange(
          pg_catalog.tstzrange(greatest(v_sess.current_pause_start, v_start), v_end, '[)')
        );
      end if;
    else
      -- Fallback if only aggregate total_pause_seconds is present on root session
      if v_sess.segment_start_time is null and coalesce(v_sess.total_pause_seconds, 0) > 0 then
        v_open_end := least(v_end, v_start + pg_catalog.make_interval(secs => v_sess.total_pause_seconds));
        if v_open_end > v_start then
          v_pause_mr := pg_catalog.tstzmultirange(pg_catalog.tstzrange(v_start, v_open_end, '[)'));
        end if;
      end if;
    end if;

    v_active_mr := v_active_mr - v_pause_mr;

    -- Respect canonical finalized session_bill.actual_played_seconds if unsplit & wall-clock matches no-pause adjustment
    if v_sess.segment_start_time is null and not v_has_intervals and coalesce(v_sess.total_pause_seconds, 0) = 0 then
      select * into v_sb
      from public.session_bills sb
      where sb.session_id = v_sess.id and sb.is_voided = false
      limit 1;
      if found and v_sb.actual_played_seconds >= 0 then
        v_bill_override_mr := case
          when v_sb.actual_played_seconds = 0 then '{}'::pg_catalog.tstzmultirange
          else pg_catalog.tstzmultirange(pg_catalog.tstzrange(v_start, v_start + pg_catalog.make_interval(secs => v_sb.actual_played_seconds), '[)'))
        end;
        v_active_mr := v_bill_override_mr;
      else
        select * into v_sp
        from public.session_pending_food_bills sp
        where sp.session_id = v_sess.id
        limit 1;
        if found and v_sp.actual_played_seconds >= 0 then
          v_active_mr := case
            when v_sp.actual_played_seconds = 0 then '{}'::pg_catalog.tstzmultirange
            else pg_catalog.tstzmultirange(pg_catalog.tstzrange(v_start, v_start + pg_catalog.make_interval(secs => v_sp.actual_played_seconds), '[)'))
          end;
        end if;
      end if;
    end if;

    if v_day_clip is not null then
      v_active_mr := v_active_mr * pg_catalog.tstzmultirange(v_day_clip);
    end if;

    v_total_mr := v_total_mr + v_active_mr;
  end loop;

  select coalesce(sum(extract(epoch from (upper(r) - lower(r)))), 0)
  into v_secs
  from pg_catalog.unnest(v_total_mr) as r
  where upper(r) > lower(r);

  return greatest(0, round(v_secs)::integer);
end;
$$;

revoke all on function public.rd_internal_member_merged_play_seconds(uuid, date, timestamptz) from public, anon, authenticated;

-- ------------------------------------------------------------------------------
-- 4. Updated Canonical JSON Serializers (`rd_pos_bill_json`, `rd_session_bill_json`, `rd_booking_json`, `rd_session_has_unbilled_food`)
-- ------------------------------------------------------------------------------

create or replace function public.rd_pos_bill_json(p_bill_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', b.id::text,
    'billNumber', b.bill_number,
    'businessDate', b.business_date::text,
    'customerName', b.customer_name,
    'customerPhone', b.customer_phone,
    'memberId', b.wallet_member_uuid::text,
    'memberCode', wm.member_id,
    'memberName', wm.full_name,
    'walletMemberId', b.wallet_member_uuid::text,
    'walletMemberCode', wm.member_id,
    'walletMemberName', wm.full_name,
    'initialSubtotalInr', b.initial_subtotal_inr,
    'extensionSubtotalInr', b.extension_subtotal_inr,
    'setupSubtotalInr', (b.initial_subtotal_inr + b.extension_subtotal_inr),
    'foodSubtotalInr', b.food_subtotal_inr,
    'totalAmountInr', b.total_amount_inr,
    'paymentMode', b.payment_mode,
    'paymentStatus', b.payment_status,
    'cashAmountInr', b.cash_paid_total_inr,
    'upiAmountInr', b.upi_paid_total_inr,
    'walletAmountInr', coalesce(b.wallet_paid_total_inr, 0),
    'amountDueInr', coalesce(b.amount_due_inr, 0),
    'totalReceivedInr', b.total_received_inr,
    'isVoided', b.is_voided,
    'voidedAtIso', b.voided_at,
    'voidedBy', b.voided_by,
    'voidReason', b.void_reason,
    'refundMethod', b.refund_method,
    'refundCashInr', coalesce(b.refund_cash_inr, 0),
    'refundUpiInr', coalesce(b.refund_upi_inr, 0),
    'refundWalletInr', coalesce(b.refund_wallet_inr, 0),
    'walletReversalTransactionId', b.wallet_reversal_transaction_id::text,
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
          'walletTransactionId', p.wallet_transaction_id::text,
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
  left join public.wallet_members wm on wm.id = b.wallet_member_uuid
  where b.id = p_bill_id
    and (auth.role() = 'service_role' or public.is_rd_firebase_staff());
$$;

revoke all on function public.rd_pos_bill_json(uuid) from public, anon;
grant execute on function public.rd_pos_bill_json(uuid) to authenticated, service_role;

create or replace function public.rd_session_bill_json(p_bill_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when p_bill_id is null then null::jsonb
    when not (auth.role() = 'service_role' or public.is_rd_firebase_staff()) then null::jsonb
    else (
      select jsonb_build_object(
        'id', sb.id::text,
        'billNumber', sb.bill_number,
        'sessionId', sb.session_id,
        'bookingId', sb.booking_id,
        'bookingGroupId', sb.booking_group_id,
        'bookingFoodClaimed', (sb.booking_food_claimed or coalesce(sb.was_booking_food_claimed, false)),
        'businessDate', sb.business_date::text,
        'tokenNumber', sb.token_number,
        'tokenDisplay', sb.token_display,
        'stationId', sb.station_id,
        'setupNameSnapshot', sb.setup_name_snapshot,
        'setupTitleSnapshot', sb.setup_title_snapshot,
        'platformSnapshot', sb.platform_snapshot,
        'playerCountSnapshot', sb.player_count_snapshot,
        'customerNameSnapshot', sb.customer_name_snapshot,
        'customerPhoneSnapshot', sb.customer_phone_snapshot,
        'walletMemberId', s.wallet_member_uuid::text,
        'walletMemberCode', wm.member_id,
        'walletMemberName', wm.full_name,
        'actualPlayedSeconds', sb.actual_played_seconds,
        'actualDurationDisplay', sb.actual_duration_display,
        'totalPauseSecondsSnapshot', sb.total_pause_seconds_snapshot,
        'foodSubtotalInr', sb.food_subtotal_inr,
        'gameplayAmountInr', sb.gameplay_amount_inr,
        'gameChargeInr', sb.gameplay_amount_inr,
        'finalTotalInr', sb.final_total_inr,
        'currency', 'INR',
        'printStatus', sb.print_status,
        'lastPrintJobId', sb.last_print_job_id::text,
        'printAttempts', sb.print_attempts,
        'printedAtIso', sb.printed_at,
        'lastPrintError', sb.last_print_error,
        'isVoided', sb.is_voided,
        'voidedAtIso', sb.voided_at,
        'voidedBy', sb.voided_by,
        'voidReason', sb.void_reason,
        'refundMethod', sb.refund_method,
        'refundCashInr', coalesce(sb.refund_cash_inr, 0),
        'refundUpiInr', coalesce(sb.refund_upi_inr, 0),
        'refundWalletInr', coalesce(sb.refund_wallet_inr, 0),
        'createdBy', sb.created_by,
        'createdAtIso', sb.created_at,
        'items', coalesce((
          select jsonb_agg(
            jsonb_build_object(
              'id', sbi.id::text,
              'billId', sbi.bill_id::text,
              'foodItemId', sbi.food_item_id,
              'foodNameSnapshot', sbi.food_name_snapshot,
              'categorySnapshot', coalesce(nullif(sbi.category_id_snapshot, ''), sbi.category_snapshot),
              'categoryLabelSnapshot', sbi.category_label_snapshot,
              'categoryIdSnapshot', coalesce(nullif(sbi.category_id_snapshot, ''), sbi.category_snapshot),
              'categoryNameSnapshot', sbi.category_label_snapshot,
              'itemTypeSnapshot', sbi.item_type_snapshot,
              'sourceTypeSnapshot', sbi.source_type_snapshot,
              'bookingQuantity', sbi.booking_quantity,
              'sessionQuantity', sbi.session_quantity,
              'quantity', sbi.quantity,
              'unitPriceSnapshotInr', sbi.unit_price_snapshot_inr,
              'lineTotalInr', sbi.line_total_inr,
              'sortOrder', sbi.sort_order,
              'createdAtIso', sbi.created_at
            )
            order by sbi.sort_order asc, sbi.created_at asc
          )
          from public.session_bill_items sbi
          where sbi.bill_id = sb.id
        ), '[]'::jsonb),
        'printJobs', coalesce((
          select jsonb_agg(
            jsonb_build_object(
              'id', spj.id::text,
              'billId', spj.bill_id::text,
              'jobType', spj.job_type,
              'idempotencyKey', spj.idempotency_key,
              'status', spj.status,
              'printerConnectionType', spj.printer_connection_type,
              'printerDeviceName', spj.printer_device_name,
              'errorMessage', spj.error_message,
              'printedAtIst', spj.printed_at_ist,
              'actorUid', spj.actor_uid,
              'createdAtIso', spj.created_at,
              'updatedAtIso', spj.updated_at
            )
            order by spj.created_at desc
          )
          from public.session_bill_print_jobs spj
          where spj.bill_id = sb.id
        ), '[]'::jsonb)
      )
      from public.session_bills sb
      join public.sessions s on s.id = sb.session_id
      left join public.wallet_members wm on wm.id = s.wallet_member_uuid
      where sb.id = p_bill_id
    )
  end;
$$;

revoke all on function public.rd_session_bill_json(uuid) from public, anon;
grant execute on function public.rd_session_bill_json(uuid) to service_role, authenticated;

create or replace function public.rd_booking_json(p_booking_id text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', b.id,
    'groupId', b.group_id,
    'groupName', b.group_name,
    'stationId', b.station_id,
    'stationName', st.name,
    'stationLabel', st.label,
    'setupTypeId', b.setup_type_id,
    'setupTitle', b.setup_title,
    'platform', b.platform,
    'playerCount', b.player_count,
    'customerName', b.customer_name,
    'customerPhone', b.customer_phone,
    'memberId', b.wallet_member_uuid::text,
    'memberCode', wm.member_id,
    'memberName', wm.full_name,
    'walletMemberId', b.wallet_member_uuid::text,
    'walletMemberCode', wm.member_id,
    'walletMemberName', wm.full_name,
    'scheduledDate', b.scheduled_date::text,
    'scheduledStartTime', b.scheduled_start_time,
    'scheduledEndTime', b.scheduled_end_time,
    'durationMinutes', b.duration_minutes,
    'status', b.status,
    'mode', b.mode,
    'actualStartTime', b.actual_start_time,
    'startMethod', b.start_method,
    'sessionId', b.session_id,
    'cancelledAt', b.cancelled_at,
    'cancellationReason', b.cancellation_reason,
    'advanceRefundStatus', b.advance_refund_status,
    'refundedCashInr', coalesce(b.refunded_cash_inr, 0),
    'refundedUpiInr', coalesce(b.refunded_upi_inr, 0),
    'refundedAtIso', b.refunded_at,
    'refundedBy', b.refunded_by,
    'refundReferenceNote', b.refund_reference_note,
    'tier', b.tier,
    'tokenNumber', b.token_number,
    'tokenDisplay', b.token_display,
    'businessDate', b.business_date::text,
    'foodItems', coalesce(b.food_items, '[]'::jsonb),
    'paymentStatus', b.payment_status,
    'paidAmountInr', b.paid_amount_inr,
    'version', b.version,
    'createdAt', b.created_at,
    'updatedAt', b.updated_at
  )
  from public.bookings b
  join public.stations st on st.id = b.station_id
  left join public.wallet_members wm on wm.id = b.wallet_member_uuid
  where b.id = p_booking_id
    and (auth.role() = 'service_role' or public.is_rd_firebase_staff());
$$;

revoke all on function public.rd_booking_json(text) from public, anon;
grant execute on function public.rd_booking_json(text) to service_role, authenticated;

create or replace function public.rd_session_has_unbilled_food(p_session_id text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_session public.sessions%rowtype;
  v_booking public.bookings%rowtype;
  v_overrides jsonb := '{}'::jsonb;
  v_elem jsonb;
  v_qty_text text;
  v_item_id text;
  v_effective_qty integer;
begin
  if nullif(btrim(coalesce(p_session_id, '')), '') is null then
    return false;
  end if;

  select * into v_session from public.sessions where id = btrim(p_session_id);
  if not found or v_session.status = 'cancelled' then
    return false;
  end if;

  if exists (
    select 1 from public.session_bills sb
    where sb.session_id = v_session.id
      and sb.is_voided = false
  ) then
    return false;
  end if;

  if exists (
    select 1
    from public.session_food_orders sfo
    where sfo.session_id = v_session.id
      and sfo.quantity > 0
  ) then
    return true;
  end if;

  if v_session.booking_id is not null then
    if v_session.group_id is not null and exists (
      select 1
      from public.session_bills sb2
      where sb2.booking_group_id = v_session.group_id
        and sb2.booking_food_claimed = true
        and sb2.is_voided = false
        and sb2.session_id <> v_session.id
    ) then
      return false;
    end if;

    select coalesce(d.booking_food_overrides, '{}'::jsonb)
    into v_overrides
    from public.session_billing_drafts d
    where d.session_id = v_session.id;
    v_overrides := coalesce(v_overrides, '{}'::jsonb);

    select * into v_booking from public.bookings where id = v_session.booking_id;
    if found and v_booking.status <> 'CANCELLED'
       and jsonb_typeof(coalesce(v_booking.food_items, '[]'::jsonb)) = 'array' then
      for v_elem in select value from jsonb_array_elements(v_booking.food_items)
      loop
        if jsonb_typeof(v_elem) <> 'object' then
          continue;
        end if;
        v_item_id := lower(btrim(coalesce(v_elem->>'itemId', v_elem->>'item_id', '')));
        if v_item_id = '' then
          continue;
        end if;
        v_qty_text := btrim(coalesce(v_elem->>'quantity', ''));
        if v_qty_text ~ '^[0-9]+$' and length(v_qty_text) <= 4 and v_qty_text::integer > 0 then
          v_effective_qty := v_qty_text::integer;
          if v_overrides ? v_item_id and btrim(coalesce(v_overrides->>v_item_id, '')) ~ '^[0-9]+$' then
            v_effective_qty := (v_overrides->>v_item_id)::integer;
          end if;
          if v_effective_qty > 0 then
            return true;
          end if;
        elsif v_qty_text <> '' and v_qty_text <> '0' then
          return true;
        end if;
      end loop;
    end if;
  end if;

  return false;
end;
$$;

revoke all on function public.rd_session_has_unbilled_food(text) from public, anon;
grant execute on function public.rd_session_has_unbilled_food(text) to authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 5. Safe POS Deletion / Voiding + Wallet Reversal + Exclusion in Active Lists/Financials
-- ------------------------------------------------------------------------------

create or replace function public.rd_pos_list_bills(p_filter jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_today date := (pg_catalog.now() at time zone 'Asia/Kolkata')::date;
  v_date_range text := lower(coalesce(nullif(trim(p_filter->>'dateRange'), ''), 'today'));
  v_explicit_biz_date text := nullif(trim(p_filter->>'businessDate'), '');
  v_start_date date;
  v_end_date date;
  v_payment_mode text := upper(coalesce(nullif(trim(p_filter->>'paymentMode'), ''), 'ALL'));
  v_payment_method text := upper(coalesce(nullif(trim(p_filter->>'paymentMethod'), ''), 'ALL'));
  v_setup_id text := nullif(trim(p_filter->>'setupId'), '');
  v_setup_query text := lower(coalesce(nullif(trim(p_filter->>'setupQuery'), ''), ''));
  v_bill_number text := upper(coalesce(nullif(trim(p_filter->>'billNumber'), ''), ''));
  v_customer_query text := lower(coalesce(nullif(trim(p_filter->>'customerQuery'), ''), ''));
  v_include_voided boolean := coalesce((p_filter->>'includeVoided')::boolean, false);
  v_only_voided boolean := coalesce((p_filter->>'onlyVoided')::boolean, false);
  v_page integer := greatest(1, coalesce((p_filter->>'page')::integer, 1));
  v_limit integer := least(200, greatest(1, coalesce((p_filter->>'limit')::integer, 50)));
  v_offset integer := (v_page - 1) * v_limit;
  v_items jsonb;
  v_total_count integer;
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
    v_start_date := pg_catalog.date_trunc('month', v_today)::date;
    v_end_date := v_today;
  elsif v_date_range = 'thisyear' then
    v_start_date := pg_catalog.date_trunc('year', v_today)::date;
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
    left join public.wallet_members wm on wm.id = b.wallet_member_uuid
    where (
      case
        when v_only_voided then b.is_voided = true
        when v_include_voided then true
        else b.is_voided = false
      end
    )
      and (v_start_date is null or b.business_date >= v_start_date)
      and (v_end_date is null or b.business_date <= v_end_date)
      and (v_payment_mode = 'ALL' or b.payment_mode = v_payment_mode)
      and (
        v_payment_method = 'ALL'
        or (v_payment_method = 'CASH' and b.cash_paid_total_inr > 0)
        or (v_payment_method = 'UPI' and b.upi_paid_total_inr > 0)
        or (v_payment_method = 'WALLET' and coalesce(b.wallet_paid_total_inr, 0) > 0)
        or (v_payment_method = 'DUE' and coalesce(b.amount_due_inr, 0) > 0)
      )
      and (
        v_setup_id is null
        or upper(v_setup_id) = 'ALL'
        or exists (
          select 1 from public.pos_bill_items i
          where i.bill_id = b.id
            and (i.setup_id = v_setup_id or i.category_snapshot = v_setup_id)
        )
      )
      and (
        v_setup_query = ''
        or exists (
          select 1 from public.pos_bill_items i
          where i.bill_id = b.id
            and (
              lower(i.setup_name_snapshot) like '%' || v_setup_query || '%'
              or lower(i.setup_code_snapshot) like '%' || v_setup_query || '%'
              or lower(i.category_label_snapshot) like '%' || v_setup_query || '%'
            )
        )
      )
      and (v_bill_number = '' or upper(b.bill_number) like '%' || v_bill_number || '%')
      and (
        v_customer_query = ''
        or lower(b.customer_name) like '%' || v_customer_query || '%'
        or lower(coalesce(b.customer_phone, '')) like '%' || v_customer_query || '%'
        or lower(coalesce(wm.member_id, '')) like '%' || v_customer_query || '%'
        or lower(coalesce(wm.full_name, '')) like '%' || v_customer_query || '%'
      )
  ),
  paged as (
    select id
    from filtered
    order by created_at desc, bill_number desc
    limit v_limit offset v_offset
  )
  select
    (select count(*)::integer from filtered),
    coalesce((
      select jsonb_agg(public.rd_pos_bill_json(p.id) order by b.created_at desc, b.bill_number desc)
      from paged p
      join public.pos_bills b on b.id = p.id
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
        'totalDueInr', coalesce(sum(amount_due_inr), 0)::integer,
        'totalReceivedInr', coalesce(sum(total_received_inr), 0)::integer,
        'fullCashCount', count(*) filter (where payment_mode = 'FULL_CASH')::integer,
        'fullUpiCount', count(*) filter (where payment_mode = 'FULL_UPI')::integer,
        'partialSplitCount', count(*) filter (where payment_mode like 'PARTIAL%')::integer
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

revoke all on function public.rd_pos_list_bills(jsonb) from public, anon;
grant execute on function public.rd_pos_list_bills(jsonb) to authenticated, service_role;

create or replace function public.rd_pos_get_financials(p_filter jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_today date := (pg_catalog.now() at time zone 'Asia/Kolkata')::date;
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
  perform public.rd_pos_require_admin();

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
    v_start_date := pg_catalog.date_trunc('month', v_today)::date;
    v_end_date := v_today;
  elsif v_date_range = 'thisyear' then
    v_start_date := pg_catalog.date_trunc('year', v_today)::date;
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
    where b.is_voided = false
      and (v_start_date is null or b.business_date >= v_start_date)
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
      'totalDueInr', coalesce(sum(b.amount_due_inr), 0)::integer,
      'totalReceivedInr', coalesce(sum(b.total_received_inr), 0)::integer
    ),
    jsonb_build_object(
      'fullCashCount', count(*) filter (where b.payment_mode = 'FULL_CASH')::integer,
      'fullCashTotalInr', coalesce(sum(b.total_amount_inr) filter (where b.payment_mode = 'FULL_CASH'), 0)::integer,
      'fullUpiCount', count(*) filter (where b.payment_mode = 'FULL_UPI')::integer,
      'fullUpiTotalInr', coalesce(sum(b.total_amount_inr) filter (where b.payment_mode = 'FULL_UPI'), 0)::integer,
      'fullWalletCount', count(*) filter (where b.payment_mode = 'FULL_WALLET')::integer,
      'fullWalletTotalInr', coalesce(sum(b.wallet_paid_total_inr) filter (where b.payment_mode = 'FULL_WALLET'), 0)::integer,
      'partialSplitCount', count(*) filter (where b.payment_mode like 'PARTIAL%')::integer,
      'partialCashInr', coalesce(sum(b.cash_paid_total_inr) filter (where b.payment_mode like 'PARTIAL%'), 0)::integer,
      'partialUpiInr', coalesce(sum(b.upi_paid_total_inr) filter (where b.payment_mode like 'PARTIAL%'), 0)::integer,
      'partialWalletInr', coalesce(sum(b.wallet_paid_total_inr) filter (where b.payment_mode like 'PARTIAL%'), 0)::integer,
      'partialTotalInr', coalesce(sum(b.total_amount_inr) filter (where b.payment_mode like 'PARTIAL%'), 0)::integer,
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
    where b.is_voided = false
      and (v_start_date is null or b.business_date >= v_start_date)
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
    where b.is_voided = false
      and (v_start_date is null or b.business_date >= v_start_date)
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
      where b.is_voided = false
        and (v_start_date is null or b.business_date >= v_start_date)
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
      where b.is_voided = false
        and (v_start_date is null or b.business_date >= v_start_date)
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
      'totalDueInr', d.total_due_inr,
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
      coalesce(sum(b.amount_due_inr), 0)::integer as total_due_inr,
      coalesce(sum(b.total_received_inr), 0)::integer as total_received_inr
    from public.pos_bills b
    where b.is_voided = false
      and (v_start_date is null or b.business_date >= v_start_date)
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
    'totalDueInr', (v_totals->>'totalDueInr')::integer,
    'totalReceivedInr', (v_totals->>'totalReceivedInr')::integer,
    'paymentBreakdown', v_payment_breakdown,
    'setupRevenue', v_setup_revenue,
    'foodRevenue', v_food_revenue,
    'categoryRevenue', v_category_revenue,
    'dailyBreakdown', v_daily_breakdown
  );
end;
$$;

revoke all on function public.rd_pos_get_financials(jsonb) from public, anon;
grant execute on function public.rd_pos_get_financials(jsonb) to authenticated, service_role;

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
  v_cash_inr bigint := 0;
  v_upi_inr bigint := 0;
  v_wallet_applied_inr bigint := 0;
  v_due_inr bigint := 0;
  v_total_billed_inr bigint := 0;
  v_bill_count integer := 0;
  v_open_due_count integer := 0;
  v_voided_count integer := 0;
  v_voided_billed_inr bigint := 0;
  v_voided_cash_refunded_inr bigint := 0;
  v_voided_upi_refunded_inr bigint := 0;
  v_voided_wallet_reversed_inr bigint := 0;
  v_topup_inr bigint := 0;
  v_opening_inr bigint := 0;
  v_reversal_credit_inr bigint := 0;
  v_wallet_liability bigint := 0;
begin
  perform public.rd_pos_require_staff();

  if p_start_date is null or p_end_date is null then
    raise exception 'start and end dates are required.' using errcode = '22023';
  end if;

  select
    count(*)::integer,
    count(*) filter (where b.amount_due_inr > 0)::integer,
    coalesce(sum(b.total_amount_inr), 0),
    coalesce(sum(b.cash_paid_total_inr), 0),
    coalesce(sum(b.upi_paid_total_inr), 0),
    coalesce(sum(b.wallet_paid_total_inr), 0),
    coalesce(sum(b.amount_due_inr), 0)
  into
    v_bill_count,
    v_open_due_count,
    v_total_billed_inr,
    v_cash_inr,
    v_upi_inr,
    v_wallet_applied_inr,
    v_due_inr
  from public.pos_bills b
  where b.is_voided = false
    and b.business_date >= p_start_date
    and b.business_date <= p_end_date;

  select
    count(*)::integer,
    coalesce(sum(b.total_amount_inr), 0),
    coalesce(sum(b.refund_cash_inr), 0),
    coalesce(sum(b.refund_upi_inr), 0),
    coalesce(sum(b.refund_wallet_inr), 0)
  into
    v_voided_count,
    v_voided_billed_inr,
    v_voided_cash_refunded_inr,
    v_voided_upi_refunded_inr,
    v_voided_wallet_reversed_inr
  from public.pos_bills b
  where b.is_voided = true
    and b.business_date >= p_start_date
    and b.business_date <= p_end_date;

  select
    coalesce(sum(amount_inr) filter (where transaction_type = 'TOP_UP'), 0),
    coalesce(sum(amount_inr) filter (where transaction_type = 'OPENING_CREDIT'), 0),
    coalesce(sum(amount_inr) filter (where transaction_type in ('REVERSAL', 'REFUND') and direction = 'CREDIT'), 0)
  into v_topup_inr, v_opening_inr, v_reversal_credit_inr
  from public.wallet_transactions
  where (created_at at time zone 'Asia/Kolkata')::date >= p_start_date
    and (created_at at time zone 'Asia/Kolkata')::date <= p_end_date;

  select coalesce(sum(mw.balance_inr), 0)
  into v_wallet_liability
  from public.member_wallets mw
  join public.wallet_members wm on wm.id = mw.member_uuid
  where wm.membership_status in ('ACTIVE', 'BLOCKED')
    and wm.expires_at > pg_catalog.now();

  return jsonb_build_object(
    'startDate', p_start_date::text,
    'endDate', p_end_date::text,
    'billCount', v_bill_count,
    'openDueBillsCount', v_open_due_count,
    'billedSalesInr', v_total_billed_inr,
    'cashInr', v_cash_inr,
    'upiInr', v_upi_inr,
    'walletAppliedInr', v_wallet_applied_inr,
    'receivableDueInr', v_due_inr,
    'voidedBillsCount', v_voided_count,
    'voidedBilledInr', v_voided_billed_inr,
    'voidedCashRefundedInr', v_voided_cash_refunded_inr,
    'voidedUpiRefundedInr', v_voided_upi_refunded_inr,
    'voidedWalletReversedInr', v_voided_wallet_reversed_inr,
    'walletTopupsInr', v_topup_inr,
    'walletOpeningCreditsInr', v_opening_inr,
    'walletReversalCreditsInr', v_reversal_credit_inr,
    'walletBalanceLiabilityInr', v_wallet_liability
  );
end;
$$;

revoke all on function public.rd_pos_get_financial_reconciliation(date, date) from public, anon;
grant execute on function public.rd_pos_get_financial_reconciliation(date, date) to authenticated, service_role;

-- Safe POS Bill Delete / Void with Wallet Reversal & Explicit Cash/UPI Refund
create or replace function public.rd_pos_delete_bill(
  p_payload jsonb default '{}'::jsonb,
  p_mutation_id text default null::text,
  p_client_timestamp timestamptz default null::timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor text := public.rd_pos_require_admin();
  v_now timestamptz := pg_catalog.now();
  v_payload jsonb := coalesce(p_payload, '{}'::jsonb);
  v_mutation_id text := coalesce(nullif(btrim(p_mutation_id), ''), nullif(btrim(v_payload->>'mutationId'), ''), pg_catalog.gen_random_uuid()::text);
  v_payload_hash text;
  v_existing jsonb;
  v_bill_id uuid;
  v_expected_version bigint;
  v_reason text;
  v_acknowledged boolean;
  v_bill public.pos_bills%rowtype;
  v_before_snapshot jsonb;
  v_delete_mode text;
  v_audit_row public.pos_bill_deletion_audit%rowtype;
  v_audit_json jsonb;
  v_response jsonb;
  v_wallet_net_debit bigint := 0;
  v_rev_tx_id uuid := null;
  v_member public.wallet_members%rowtype;
  v_wallet public.member_wallets%rowtype;
  v_prev_bal bigint;
  v_new_bal bigint;
  v_cash_upi_paid integer := 0;
  v_refund_cash integer := 0;
  v_refund_upi integer := 0;
  v_refund_method text := 'NONE';
  v_req_refund_method text := upper(nullif(btrim(coalesce(v_payload->>'refundMethod', '')), ''));
  v_has_linked_wallet_tx boolean := false;
  v_existing_hash text;
begin
  v_payload_hash := public.rd_pos_payload_hash(v_payload);
  select r.payload_hash, r.result
  into v_existing_hash, v_existing
  from public.pos_mutation_receipts r
  where r.mutation_id = v_mutation_id
    and r.operation = 'pos_delete_bill';
  if found and v_existing is not null then
    if v_existing_hash is distinct from v_payload_hash then
      raise exception 'POS delete mutationId "%" already used with a different payload.', v_mutation_id
        using errcode = '23505';
    end if;
    return v_existing;
  end if;

  if nullif(btrim(v_payload->>'billId'), '') is null then
    raise exception 'billId is required.' using errcode = '22023';
  end if;
  v_bill_id := (v_payload->>'billId')::uuid;
  v_expected_version := nullif(btrim(coalesce(v_payload->>'expectedVersion', '')), '')::bigint;
  v_acknowledged := coalesce((v_payload->>'acknowledged')::boolean, false);
  v_reason := coalesce(nullif(btrim(v_payload->>'deletionReason'), ''), 'Admin deletion from POS History');

  if not v_acknowledged then
    raise exception 'Explicit delete confirmation acknowledgment is required.' using errcode = '22023';
  end if;
  if char_length(v_reason) < 3 or char_length(v_reason) > 240 then
    raise exception 'deletionReason must be between 3 and 240 characters.' using errcode = '22023';
  end if;

  select * into v_bill
  from public.pos_bills
  where id = v_bill_id
  for update;

  if not found then
    raise exception 'POS bill not found.' using errcode = 'P0002';
  end if;

  if v_bill.is_voided then
    raise exception 'POS bill "%" has already been voided.', v_bill.bill_number using errcode = '23505';
  end if;

  if v_expected_version is not null and v_bill.version <> v_expected_version then
    raise exception 'POS bill version mismatch (expected %, actual %).', v_expected_version, v_bill.version
      using errcode = '40001';
  end if;

  v_before_snapshot := public.rd_pos_bill_json(v_bill.id);

  select exists(
    select 1
    from public.wallet_transactions wt
    where wt.pos_bill_id = v_bill.id
       or (wt.source_type in ('POS_BILL', 'POS_DUE_SETTLEMENT') and wt.source_id = v_bill.id::text)
  ) into v_has_linked_wallet_tx;

  -- True unpaid zero-tender draft with zero wallet transactions may be hard deleted
  if v_bill.payment_status = 'UNPAID'
     and v_bill.total_received_inr = 0
     and coalesce(v_bill.wallet_paid_total_inr, 0) = 0
     and not v_has_linked_wallet_tx then
    v_delete_mode := 'HARD_DELETE';
    v_refund_method := 'NONE';

    insert into public.pos_bill_deletion_audit (
      bill_number, business_date, deleted_total_inr,
      cash_amount_inr, upi_amount_inr, wallet_amount_inr,
      delete_mode, refund_method, refund_cash_inr, refund_upi_inr, refund_wallet_inr,
      deletion_reason, before_snapshot, deleted_by, deleted_at
    )
    values (
      v_bill.bill_number, v_bill.business_date, v_bill.total_amount_inr,
      0, 0, 0,
      'HARD_DELETE', 'NONE', 0, 0, 0,
      v_reason, v_before_snapshot, v_actor, v_now
    )
    on conflict (bill_number) do update set
      deleted_at = excluded.deleted_at,
      deleted_by = excluded.deleted_by
    returning * into v_audit_row;

    perform pg_catalog.set_config('rd_pos.allow_permanent_delete', 'on', true);
    delete from public.pos_mutation_receipts where entity_id = v_bill.id;
    delete from public.pos_bill_payments where bill_id = v_bill.id;
    delete from public.pos_bill_correction_audit where bill_id = v_bill.id;
    delete from public.pos_bill_food_items where bill_id = v_bill.id;
    delete from public.pos_bill_items where bill_id = v_bill.id;
    delete from public.pos_bills where id = v_bill.id;
    perform pg_catalog.set_config('rd_pos.allow_permanent_delete', 'off', true);
  else
    -- Paid, partial, or wallet-linked POS bill MUST be preserved via VOID_REVERSAL
    v_delete_mode := 'VOID_REVERSAL';

    -- Compute net wallet debits to reverse (strictly capped against duplicate reversals)
    if v_has_linked_wallet_tx then
      select coalesce(sum(
        case
          when wt.direction = 'DEBIT' then wt.amount_inr
          when wt.direction = 'CREDIT' and wt.transaction_type in ('REVERSAL', 'REFUND') then -wt.amount_inr
          else 0
        end
      ), 0)
      into v_wallet_net_debit
      from public.wallet_transactions wt
      where wt.pos_bill_id = v_bill.id
         or (wt.source_type in ('POS_BILL', 'POS_DUE_SETTLEMENT') and wt.source_id = v_bill.id::text);
    else
      v_wallet_net_debit := 0;
    end if;

    if v_wallet_net_debit < 0 then
      v_wallet_net_debit := 0;
    end if;

    if v_wallet_net_debit > 0 then
      select wm.* into v_member
      from public.wallet_members wm
      where wm.id = (
        coalesce(
          v_bill.wallet_member_uuid,
          (
            select wt.member_uuid
            from public.wallet_transactions wt
            where (wt.pos_bill_id = v_bill.id or (wt.source_type in ('POS_BILL', 'POS_DUE_SETTLEMENT') and wt.source_id = v_bill.id::text))
              and wt.direction = 'DEBIT'
            order by wt.created_at asc
            limit 1
          )
        )
      )
      for update;

      if not found then
        raise exception 'Cannot void wallet-debited bill "%": linked wallet member not found.', v_bill.bill_number using errcode = 'P0002';
      end if;

      select * into v_wallet
      from public.member_wallets
      where member_uuid = v_member.id
      for update;

      if not found then
        raise exception 'Member wallet account not found for reversal.' using errcode = 'P0002';
      end if;

      v_prev_bal := v_wallet.balance_inr;
      v_new_bal := v_prev_bal + v_wallet_net_debit;

      update public.member_wallets
      set balance_inr = v_new_bal, updated_at = v_now
      where id = v_wallet.id
      returning * into v_wallet;

      insert into public.wallet_transactions (
        wallet_id, member_uuid, transaction_type, direction,
        amount_inr, previous_balance_inr, resulting_balance_inr,
        source_type, source_id, pos_bill_id,
        payment_method, payment_reference, idempotency_key,
        actor_uid, notes
      )
      values (
        v_wallet.id, v_member.id, 'REVERSAL', 'CREDIT',
        v_wallet_net_debit, v_prev_bal, v_new_bal,
        'POS_BILL_VOID_REVERSAL', v_bill.id::text, v_bill.id,
        'WALLET', v_bill.bill_number, 'pos_void_rev:' || v_bill.id::text,
        v_actor, 'POS bill ' || v_bill.bill_number || ' voided — wallet reversal: ' || v_reason
      )
      returning id into v_rev_tx_id;
    end if;

    v_cash_upi_paid := coalesce(v_bill.cash_paid_total_inr, 0) + coalesce(v_bill.upi_paid_total_inr, 0);
    if v_cash_upi_paid > 0 then
      if v_payload ? 'refundCashInr' or v_payload ? 'refundUpiInr' then
        v_refund_cash := coalesce((v_payload->>'refundCashInr')::integer, 0);
        v_refund_upi := coalesce((v_payload->>'refundUpiInr')::integer, 0);
      elsif v_req_refund_method = 'CASH' then
        v_refund_cash := v_cash_upi_paid;
        v_refund_upi := 0;
      elsif v_req_refund_method = 'UPI' then
        v_refund_cash := 0;
        v_refund_upi := v_cash_upi_paid;
      else
        v_refund_cash := coalesce(v_bill.cash_paid_total_inr, 0);
        v_refund_upi := coalesce(v_bill.upi_paid_total_inr, 0);
      end if;

      if v_refund_cash < 0 or v_refund_upi < 0 or (v_refund_cash + v_refund_upi) <> v_cash_upi_paid then
        raise exception 'Cash (%) + UPI (%) refund must match paid Cash + UPI total (%).',
          v_refund_cash, v_refund_upi, v_cash_upi_paid
          using errcode = '22023';
      end if;
    else
      v_refund_cash := 0;
      v_refund_upi := 0;
    end if;

    if v_wallet_net_debit > 0 and v_refund_cash > 0 and v_refund_upi > 0 then
      v_refund_method := 'WALLET_AND_CASH_UPI';
    elsif v_wallet_net_debit > 0 and v_refund_cash > 0 then
      v_refund_method := 'WALLET_AND_CASH';
    elsif v_wallet_net_debit > 0 and v_refund_upi > 0 then
      v_refund_method := 'WALLET_AND_UPI';
    elsif v_wallet_net_debit > 0 then
      v_refund_method := 'WALLET_REVERSAL';
    elsif v_refund_cash > 0 and v_refund_upi > 0 then
      v_refund_method := 'CASH_UPI';
    elsif v_refund_cash > 0 then
      v_refund_method := 'CASH';
    elsif v_refund_upi > 0 then
      v_refund_method := 'UPI';
    else
      v_refund_method := 'NONE';
    end if;

    perform pg_catalog.set_config('rd_pos.allow_void_update', 'on', true);
    update public.pos_bills
    set
      is_voided = true,
      voided_at = v_now,
      voided_by = v_actor,
      void_reason = v_reason,
      refund_method = v_refund_method,
      refund_cash_inr = v_refund_cash,
      refund_upi_inr = v_refund_upi,
      refund_wallet_inr = v_wallet_net_debit::integer,
      wallet_reversal_transaction_id = v_rev_tx_id,
      void_mutation_id = v_mutation_id,
      version = version + 1,
      updated_by = v_actor,
      updated_at = v_now
    where id = v_bill.id;
    perform pg_catalog.set_config('rd_pos.allow_void_update', 'off', true);

    insert into public.pos_bill_deletion_audit (
      bill_number, business_date, deleted_total_inr,
      cash_amount_inr, upi_amount_inr, wallet_amount_inr,
      delete_mode, refund_method, refund_cash_inr, refund_upi_inr, refund_wallet_inr,
      wallet_reversal_transaction_id, void_mutation_id,
      deletion_reason, before_snapshot, deleted_by, deleted_at
    )
    values (
      v_bill.bill_number, v_bill.business_date, v_bill.total_amount_inr,
      v_bill.cash_paid_total_inr, v_bill.upi_paid_total_inr, coalesce(v_bill.wallet_paid_total_inr, 0),
      'VOID_REVERSAL', v_refund_method, v_refund_cash, v_refund_upi, v_wallet_net_debit::integer,
      v_rev_tx_id, v_mutation_id,
      v_reason, v_before_snapshot, v_actor, v_now
    )
    returning * into v_audit_row;

    if coalesce(v_bill.wallet_member_uuid, v_member.id) is not null then
      insert into public.wallet_member_audit (
        member_uuid, event_type, actor_uid, before_state, after_state, idempotency_key, reason
      )
      values (
        coalesce(v_bill.wallet_member_uuid, v_member.id),
        'POS_BILL_VOIDED',
        v_actor,
        jsonb_build_object(
          'billId', v_bill.id::text,
          'billNumber', v_bill.bill_number,
          'totalAmountInr', v_bill.total_amount_inr,
          'previousWalletBalanceInr', v_prev_bal
        ),
        jsonb_build_object(
          'billId', v_bill.id::text,
          'billNumber', v_bill.bill_number,
          'isVoided', true,
          'refundMethod', v_refund_method,
          'refundCashInr', v_refund_cash,
          'refundUpiInr', v_refund_upi,
          'refundWalletInr', v_wallet_net_debit,
          'walletReversalTransactionId', v_rev_tx_id,
          'resultingWalletBalanceInr', v_new_bal
        ),
        'pos_bill_void:' || v_bill.id::text,
        v_reason
      )
      on conflict do nothing;
    end if;
  end if;

  v_audit_json := jsonb_build_object(
    'id', v_audit_row.id::text,
    'billNumber', v_audit_row.bill_number,
    'businessDate', v_audit_row.business_date::text,
    'deletedTotalInr', v_audit_row.deleted_total_inr,
    'cashAmountInr', v_audit_row.cash_amount_inr,
    'upiAmountInr', v_audit_row.upi_amount_inr,
    'walletAmountInr', coalesce(v_audit_row.wallet_amount_inr, 0),
    'deleteMode', v_audit_row.delete_mode,
    'refundMethod', v_audit_row.refund_method,
    'refundCashInr', coalesce(v_audit_row.refund_cash_inr, 0),
    'refundUpiInr', coalesce(v_audit_row.refund_upi_inr, 0),
    'refundWalletInr', coalesce(v_audit_row.refund_wallet_inr, 0),
    'walletReversalTransactionId', v_audit_row.wallet_reversal_transaction_id::text,
    'deletionReason', v_audit_row.deletion_reason,
    'deletedBy', v_audit_row.deleted_by,
    'deletedAtIso', v_audit_row.deleted_at
  );

  v_response := jsonb_build_object(
    'ok', true,
    'deletedBillId', v_bill.id::text,
    'billNumber', v_bill.bill_number,
    'deleteMode', v_delete_mode,
    'refundMethod', v_refund_method,
    'refundCashInr', v_refund_cash,
    'refundUpiInr', v_refund_upi,
    'refundWalletInr', v_wallet_net_debit,
    'walletReversalTransactionId', v_rev_tx_id::text,
    'deletionAudit', v_audit_json
  );

  perform public.rd_pos_record_mutation_result(
    v_mutation_id,
    'pos_delete_bill',
    case when v_delete_mode = 'HARD_DELETE' then null::uuid else v_bill.id end,
    v_payload_hash,
    v_response,
    v_actor,
    p_client_timestamp
  );

  return v_response;
exception
  when others then
    perform pg_catalog.set_config('rd_pos.allow_permanent_delete', 'off', true);
    perform pg_catalog.set_config('rd_pos.allow_void_update', 'off', true);
    raise;
end;
$$;

revoke all on function public.rd_pos_delete_bill(jsonb, text, timestamptz) from public, anon;
grant execute on function public.rd_pos_delete_bill(jsonb, text, timestamptz) to authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 6. Session Lifecycle Cleanup: Unbilled Session Delete, Session Bill Void, Booking Cancel Refund
-- ------------------------------------------------------------------------------

create or replace function public.rd_delete_unbilled_session(
  p_session_id text,
  p_reason text,
  p_expected_version bigint default null,
  p_mutation_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor text := public.rd_pos_require_admin();
  v_now timestamptz := pg_catalog.now();
  v_session_id text := nullif(btrim(coalesce(p_session_id, '')), '');
  v_reason text := btrim(regexp_replace(coalesce(p_reason, ''), '\s+', ' ', 'g'));
  v_mutation_id text := coalesce(nullif(btrim(coalesce(p_mutation_id, '')), ''), pg_catalog.gen_random_uuid()::text);
  v_existing jsonb;
  v_session public.sessions%rowtype;
  v_has_bill boolean := false;
  v_snapshot jsonb;
  v_audit public.session_deletion_audit%rowtype;
  v_response jsonb;
begin
  if v_session_id is null then
    raise exception 'sessionId is required.' using errcode = '22023';
  end if;
  if char_length(v_reason) < 3 or char_length(v_reason) > 240 then
    raise exception 'Deletion reason must be between 3 and 240 characters.' using errcode = '22023';
  end if;

  select mr.result into v_existing
  from public.mutation_receipts mr
  where mr.mutation_id = v_mutation_id
    and mr.operation = 'delete_unbilled_session';
  if found and v_existing is not null then
    return v_existing;
  end if;

  select * into v_session
  from public.sessions
  where id = v_session_id
  for update;

  if not found then
    raise exception 'Session "%" not found.', v_session_id using errcode = 'P0002';
  end if;

  if p_expected_version is not null and v_session.version <> p_expected_version then
    raise exception 'Session version mismatch (expected %, actual %).', p_expected_version, v_session.version
      using errcode = '40001';
  end if;

  select exists(
    select 1 from public.session_bills sb where sb.session_id = v_session.id
  ) into v_has_bill;

  if v_has_bill then
    raise exception 'Session "%" already has a finalized session bill and cannot be physically deleted. Use Admin Void Session Bill instead.', v_session.id
      using errcode = '42501';
  end if;

  v_snapshot := jsonb_build_object(
    'session', public.rd_session_json(v_session.id),
    'foodOrderEvents', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', e.id,
        'saveMode', e.save_mode,
        'submittedItems', e.submitted_items,
        'resultingOrders', e.resulting_orders,
        'actorUid', e.actor_uid,
        'createdAt', e.created_at
      ) order by e.created_at asc)
      from public.session_food_order_events e
      where e.session_id = v_session.id
    ), '[]'::jsonb)
  );

  insert into public.session_deletion_audit (
    session_id, booking_id, booking_group_id, wallet_member_uuid,
    station_id, business_date, token_number, token_display,
    customer_name, customer_phone, deletion_reason, before_snapshot,
    mutation_id, deleted_by, deleted_at
  )
  values (
    v_session.id, v_session.booking_id, v_session.group_id, v_session.wallet_member_uuid,
    v_session.station_id, v_session.business_date, v_session.token_number, v_session.token_display,
    v_session.customer_name, v_session.customer_phone, v_reason, v_snapshot,
    v_mutation_id, v_actor, v_now
  )
  returning * into v_audit;

  -- Cleanly release linked booking if it was ACTIVE exclusively for this session
  if v_session.booking_id is not null then
    update public.bookings b
    set
      session_id = null,
      status = case when b.status = 'ACTIVE' then 'CANCELLED' else b.status end,
      cancelled_at = case when b.status = 'ACTIVE' then coalesce(b.cancelled_at, v_now) else b.cancelled_at end,
      cancellation_reason = case
        when b.status = 'ACTIVE' then coalesce(b.cancellation_reason, 'Linked session deleted: ' || v_reason)
        else b.cancellation_reason
      end,
      version = b.version + 1,
      updated_at = v_now
    where b.id = v_session.booking_id
      and b.session_id = v_session.id;
  end if;

  if v_session.wallet_member_uuid is not null then
    insert into public.wallet_member_audit (
      member_uuid, event_type, actor_uid, before_state, after_state, idempotency_key, reason
    )
    values (
      v_session.wallet_member_uuid,
      'SESSION_DELETED',
      v_actor,
      jsonb_build_object(
        'sessionId', v_session.id,
        'stationId', v_session.station_id,
        'tokenDisplay', v_session.token_display,
        'businessDate', v_session.business_date::text
      ),
      jsonb_build_object('deleted', true, 'auditId', v_audit.id::text),
      'session_del:' || v_session.id,
      v_reason
    )
    on conflict do nothing;
  end if;

  delete from public.sessions where id = v_session.id;

  v_response := jsonb_build_object(
    'ok', true,
    'deletedSessionId', v_session.id,
    'stationId', v_session.station_id,
    'auditId', v_audit.id::text,
    'deletionReason', v_reason
  );

  perform public.rd_record_mutation_result(
    v_mutation_id, 'SESSION', v_session.id, 'delete_unbilled_session',
    jsonb_build_object('sessionId', v_session.id, 'reason', v_reason),
    v_response, v_actor, v_now
  );

  insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
  values (
    'evt_' || replace(pg_catalog.gen_random_uuid()::text, '-', ''),
    v_mutation_id, 'SESSION', v_session.id, 'SESSION_DELETED', v_response, v_actor
  )
  on conflict do nothing;

  return v_response;
end;
$$;

revoke all on function public.rd_delete_unbilled_session(text, text, bigint, text) from public, anon;
grant execute on function public.rd_delete_unbilled_session(text, text, bigint, text) to authenticated, service_role;

create or replace function public.rd_void_session_bill(
  p_bill_id uuid,
  p_reason text,
  p_refund_method text default 'NONE',
  p_refund_cash_inr integer default 0,
  p_refund_upi_inr integer default 0,
  p_mutation_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor text := public.rd_pos_require_admin();
  v_now timestamptz := pg_catalog.now();
  v_reason text := btrim(regexp_replace(coalesce(p_reason, ''), '\s+', ' ', 'g'));
  v_method text := upper(coalesce(nullif(btrim(coalesce(p_refund_method, '')), ''), 'NONE'));
  v_mutation_id text := coalesce(nullif(btrim(coalesce(p_mutation_id, '')), ''), pg_catalog.gen_random_uuid()::text);
  v_existing jsonb;
  v_bill public.session_bills%rowtype;
  v_session_member_uuid uuid;
  v_response jsonb;
begin
  if p_bill_id is null then
    raise exception 'billId is required.' using errcode = '22023';
  end if;
  if char_length(v_reason) < 3 or char_length(v_reason) > 240 then
    raise exception 'Void reason must be between 3 and 240 characters.' using errcode = '22023';
  end if;
  if v_method not in ('NONE', 'CASH', 'UPI', 'CASH_UPI', 'WALLET_REVERSAL') then
    raise exception 'Invalid session bill refundMethod "%".', v_method using errcode = '22023';
  end if;
  if coalesce(p_refund_cash_inr, 0) < 0 or coalesce(p_refund_upi_inr, 0) < 0 then
    raise exception 'Refund amounts cannot be negative.' using errcode = '22023';
  end if;
  if (coalesce(p_refund_cash_inr, 0) + coalesce(p_refund_upi_inr, 0)) > 0 and v_method = 'NONE' then
    v_method := case
      when coalesce(p_refund_cash_inr, 0) > 0 and coalesce(p_refund_upi_inr, 0) > 0 then 'CASH_UPI'
      when coalesce(p_refund_cash_inr, 0) > 0 then 'CASH'
      else 'UPI'
    end;
  end if;

  select mr.result into v_existing
  from public.mutation_receipts mr
  where mr.mutation_id = v_mutation_id
    and mr.operation = 'void_session_bill';
  if found and v_existing is not null then
    return v_existing;
  end if;

  select * into v_bill
  from public.session_bills
  where id = p_bill_id
  for update;

  if not found then
    raise exception 'Session bill not found.' using errcode = 'P0002';
  end if;
  if v_bill.is_voided then
    raise exception 'Session bill "%" has already been voided.', v_bill.bill_number using errcode = '23505';
  end if;
  if (coalesce(p_refund_cash_inr, 0) + coalesce(p_refund_upi_inr, 0)) > v_bill.final_total_inr then
    raise exception 'Refund amount cannot exceed billed finalTotalInr (%).', v_bill.final_total_inr
      using errcode = '22023';
  end if;

  perform pg_catalog.set_config('rd_session_bill.allow_void_update', 'on', true);
  update public.session_bills
  set
    is_voided = true,
    voided_at = v_now,
    voided_by = v_actor,
    void_reason = v_reason,
    refund_method = v_method,
    refund_cash_inr = coalesce(p_refund_cash_inr, 0),
    refund_upi_inr = coalesce(p_refund_upi_inr, 0),
    refund_wallet_inr = 0,
    was_booking_food_claimed = booking_food_claimed,
    booking_food_claimed = false,
    void_mutation_id = v_mutation_id,
    version = version + 1
  where id = v_bill.id;
  perform pg_catalog.set_config('rd_session_bill.allow_void_update', 'off', true);

  select s.wallet_member_uuid into v_session_member_uuid
  from public.sessions s
  where s.id = v_bill.session_id;

  if v_session_member_uuid is not null then
    insert into public.wallet_member_audit (
      member_uuid, event_type, actor_uid, before_state, after_state, idempotency_key, reason
    )
    values (
      v_session_member_uuid,
      'SESSION_BILL_VOIDED',
      v_actor,
      jsonb_build_object(
        'billId', v_bill.id::text,
        'billNumber', v_bill.bill_number,
        'sessionId', v_bill.session_id,
        'finalTotalInr', v_bill.final_total_inr
      ),
      jsonb_build_object(
        'billId', v_bill.id::text,
        'billNumber', v_bill.bill_number,
        'isVoided', true,
        'refundMethod', v_method,
        'refundCashInr', coalesce(p_refund_cash_inr, 0),
        'refundUpiInr', coalesce(p_refund_upi_inr, 0)
      ),
      'session_bill_void:' || v_bill.id::text,
      v_reason
    )
    on conflict do nothing;
  end if;

  v_response := jsonb_build_object(
    'ok', true,
    'billId', v_bill.id::text,
    'billNumber', v_bill.bill_number,
    'sessionId', v_bill.session_id,
    'bill', public.rd_session_bill_json(v_bill.id)
  );

  perform public.rd_record_mutation_result(
    v_mutation_id, 'SESSION', v_bill.session_id, 'void_session_bill',
    jsonb_build_object('billId', v_bill.id::text, 'reason', v_reason),
    v_response, v_actor, v_now
  );

  return v_response;
exception
  when others then
    perform pg_catalog.set_config('rd_session_bill.allow_void_update', 'off', true);
    raise;
end;
$$;

revoke all on function public.rd_void_session_bill(uuid, text, text, integer, integer, text) from public, anon;
grant execute on function public.rd_void_session_bill(uuid, text, text, integer, integer, text) to authenticated, service_role;

create or replace function public.rd_cancel_booking_v2(
  p_payload jsonb default '{}'::jsonb,
  p_mutation_id text default null::text,
  p_client_timestamp timestamptz default null::timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor text := public.rd_pos_require_staff();
  v_now timestamptz := pg_catalog.now();
  v_payload jsonb := coalesce(p_payload, '{}'::jsonb);
  v_mutation_id text := coalesce(nullif(btrim(coalesce(p_mutation_id, '')), ''), pg_catalog.gen_random_uuid()::text);
  v_booking_id text := nullif(btrim(coalesce(v_payload->>'bookingId', v_payload->>'id', '')), '');
  v_existing jsonb;
  v_booking public.bookings%rowtype;
  v_reason text := nullif(btrim(coalesce(v_payload->>'cancellationReason', v_payload->>'reason', '')), '');
  v_refund_status text := upper(nullif(btrim(coalesce(v_payload->>'advanceRefundStatus', '')), ''));
  v_refund_cash integer := coalesce((v_payload->>'refundedCashInr')::integer, 0);
  v_refund_upi integer := coalesce((v_payload->>'refundedUpiInr')::integer, 0);
  v_refund_note text := nullif(btrim(coalesce(v_payload->>'refundReferenceNote', '')), '');
  v_paid_amt integer := 0;
  v_response jsonb;
begin
  if v_booking_id is null then
    raise exception 'bookingId is required.' using errcode = '22023';
  end if;

  select mr.result into v_existing
  from public.mutation_receipts mr
  where mr.mutation_id = v_mutation_id
    and mr.operation = 'cancel_booking';
  if found and v_existing is not null then
    return v_existing;
  end if;

  select * into v_booking
  from public.bookings
  where id = v_booking_id
  for update;

  if not found then
    raise exception 'Booking not found.' using errcode = 'P0002';
  end if;

  if v_booking.status = 'COMPLETED' or v_booking.status = 'ACTIVE' then
    raise exception 'Cannot cancel a booking that is already %.', v_booking.status using errcode = '42501';
  end if;

  v_paid_amt := coalesce(v_booking.paid_amount_inr, 0);
  if v_refund_status is null then
    if v_booking.payment_status = 'PAID' and v_paid_amt > 0 then
      v_refund_status := case
        when v_refund_cash > 0 and v_refund_upi > 0 then 'REFUNDED_SPLIT'
        when v_refund_cash > 0 then 'REFUNDED_CASH'
        when v_refund_upi > 0 then 'REFUNDED_UPI'
        else 'PENDING_REFUND'
      end;
    else
      v_refund_status := 'NOT_APPLICABLE';
    end if;
  end if;

  if v_refund_cash < 0 or v_refund_upi < 0 then
    raise exception 'Refunded Cash/UPI amounts cannot be negative.' using errcode = '22023';
  end if;
  if v_paid_amt > 0 and (v_refund_cash + v_refund_upi) > v_paid_amt then
    raise exception 'Refunded amount (%) exceeds advance paid amount (%).', (v_refund_cash + v_refund_upi), v_paid_amt
      using errcode = '22023';
  end if;

  update public.bookings
  set
    status = 'CANCELLED',
    cancelled_at = coalesce(cancelled_at, v_now),
    cancellation_reason = coalesce(v_reason, cancellation_reason),
    advance_refund_status = v_refund_status,
    refunded_cash_inr = v_refund_cash,
    refunded_upi_inr = v_refund_upi,
    refunded_at = case when (v_refund_cash + v_refund_upi) > 0 then coalesce(refunded_at, v_now) else refunded_at end,
    refunded_by = case when (v_refund_cash + v_refund_upi) > 0 then coalesce(refunded_by, v_actor) else refunded_by end,
    refund_reference_note = coalesce(v_refund_note, refund_reference_note),
    version = version + 1,
    updated_at = v_now
  where id = v_booking.id;

  if v_booking.wallet_member_uuid is not null then
    insert into public.wallet_member_audit (
      member_uuid, event_type, actor_uid, before_state, after_state, idempotency_key, reason
    )
    values (
      v_booking.wallet_member_uuid,
      'BOOKING_CANCELLED',
      v_actor,
      jsonb_build_object(
        'bookingId', v_booking.id,
        'previousStatus', v_booking.status,
        'paidAmountInr', v_paid_amt
      ),
      jsonb_build_object(
        'bookingId', v_booking.id,
        'status', 'CANCELLED',
        'advanceRefundStatus', v_refund_status,
        'refundedCashInr', v_refund_cash,
        'refundedUpiInr', v_refund_upi
      ),
      'bk_cancel:' || v_booking.id || ':' || v_mutation_id,
      coalesce(v_reason, 'Booking cancelled')
    )
    on conflict do nothing;
  end if;

  v_response := jsonb_build_object(
    'ok', true,
    'booking', public.rd_booking_json(v_booking.id)
  );

  perform public.rd_record_mutation_result(
    v_mutation_id, 'BOOKING', v_booking.id, 'cancel_booking',
    v_payload, v_response, v_actor, p_client_timestamp
  );

  insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
  values (
    'evt_' || replace(pg_catalog.gen_random_uuid()::text, '-', ''),
    v_mutation_id, 'BOOKING', v_booking.id, 'BOOKING_CANCELLED', v_response, v_actor
  )
  on conflict do nothing;

  return v_response;
end;
$$;

revoke all on function public.rd_cancel_booking_v2(jsonb, text, timestamptz) from public, anon, authenticated;

-- Route cancel_booking through rd_cancel_booking_v2 cleanly inside rd_apply_mutation
create or replace function public.rd_apply_mutation(
  p_operation text,
  p_payload jsonb default '{}'::jsonb,
  p_mutation_id text default null::text,
  p_client_timestamp timestamptz default null::timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := pg_catalog.now();
  v_payload jsonb := coalesce(p_payload, '{}'::jsonb);
  v_sign_in_provider text := coalesce(auth.jwt()->'firebase'->>'sign_in_provider', '');
  v_duration integer;
  v_session public.sessions%rowtype;
  v_session_close timestamptz;
  v_effective_end timestamptz;
  v_hard_end timestamptz;
  v_lock_station_ids text[];
  v_session_id text;
  v_booking_id text;
  v_group_id text;
  v_result jsonb;
begin
  if auth.role() <> 'service_role' and (
    not public.is_rd_firebase_staff()
    or coalesce(nullif(trim(auth.jwt()->>'sub'), ''), '') = ''
    or v_sign_in_provider = 'anonymous'
  ) then
    raise exception 'Authenticated RD Dashboard staff access is required.' using errcode = '42501';
  end if;

  if p_payload is not null and jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Mutation payload must be a JSON object.' using errcode = '22023';
  end if;

  v_session_id := nullif(btrim(coalesce(v_payload->>'sessionId', '')), '');
  v_booking_id := nullif(btrim(coalesce(v_payload->>'bookingId', v_payload->>'id', '')), '');
  v_group_id := nullif(btrim(coalesce(v_payload->>'groupId', '')), '');

  with raw_station_ids as (
    select nullif(btrim(coalesce(v_payload->>'stationId', '')), '') as station_id
    union all
    select nullif(btrim(coalesce(v_payload->>'targetStationId', '')), '') as station_id
    union all
    select nullif(btrim(val), '') as station_id
    from jsonb_array_elements_text(
      case
        when jsonb_typeof(v_payload->'groupStationIds') = 'array' then v_payload->'groupStationIds'
        else '[]'::jsonb
      end
    ) as val
    union all
    select s.station_id
    from public.sessions s
    where v_session_id is not null and s.id = v_session_id
    union all
    select b.station_id
    from public.sessions s
    join public.bookings b on b.id = s.booking_id
    where v_session_id is not null and s.id = v_session_id
    union all
    select b.station_id
    from public.bookings b
    where v_booking_id is not null and b.id = v_booking_id
    union all
    select nullif(btrim(coalesce(elem->>'stationId', '')), '') as station_id
    from jsonb_array_elements(
      case
        when jsonb_typeof(v_payload->'assignments') = 'array' then v_payload->'assignments'
        else '[]'::jsonb
      end
    ) as elem
    union all
    select nullif(btrim(coalesce(elem->>'stationId', '')), '') as station_id
    from jsonb_array_elements(
      case
        when jsonb_typeof(v_payload->'destinations') = 'array' then v_payload->'destinations'
        else '[]'::jsonb
      end
    ) as elem
    union all
    select b.station_id
    from public.bookings b
    where p_operation = 'reschedule_booking_group'
      and v_group_id is not null
      and b.group_id = v_group_id
  )
  select array_agg(distinct station_id order by station_id asc)
  into v_lock_station_ids
  from raw_station_ids
  where station_id is not null;

  if array_length(v_lock_station_ids, 1) is not null then
    perform 1
    from public.stations st
    where st.id = any(v_lock_station_ids)
    order by st.id asc
    for update;
  end if;

  if p_operation = 'edit_session_start_time' then
    return public.rd_edit_session_start_time(v_payload, p_mutation_id, p_client_timestamp);
  end if;
  if p_operation in ('change_player_count', 'change_players') then
    return public.rd_change_session_player_count(v_payload, p_mutation_id, p_client_timestamp);
  end if;
  if p_operation = 'transfer_session_group' then
    return public.rd_transfer_session_group(v_payload, p_mutation_id, p_client_timestamp);
  end if;
  if p_operation = 'start_booking' then
    return public.rd_start_booking_locked_window(v_payload, p_mutation_id, p_client_timestamp);
  end if;
  if p_operation = 'reschedule_booking_group' then
    return public.rd_reschedule_booking_group(v_payload, p_mutation_id, p_client_timestamp);
  end if;
  if p_operation = 'cancel_booking' then
    return public.rd_cancel_booking_v2(v_payload, p_mutation_id, p_client_timestamp);
  end if;

  if p_operation in ('create_booking', 'update_booking', 'reschedule_booking', 'transfer_booking')
    and nullif(v_payload->>'durationMinutes', '') is not null then
    v_duration := (v_payload->>'durationMinutes')::integer;
    if v_duration < 10 or v_duration > 300 then
      raise exception 'Booking duration must be between 10 minutes and 5 hours.';
    end if;
  end if;

  if p_operation in ('create_booking', 'update_booking') then
    perform public.rd_enforce_booking_food_pricing_guard(p_operation, v_payload, p_mutation_id);
  end if;

  if p_operation = 'end_session'
     and coalesce((v_payload->>'allowUnbilledFoodAutoClose')::boolean, false) then
    select * into v_session
    from public.sessions
    where id = v_session_id;

    if found and v_session.status in ('active', 'paused') then
      v_session_close := (((coalesce(v_session.actual_start_time, v_session.start_time) at time zone 'Asia/Kolkata')::date)::timestamp + time '23:30') at time zone 'Asia/Kolkata';
      if v_now >= v_session_close then
        perform pg_catalog.set_config('rd_session_bill.closure_mode', 'AUTO_EXPIRED', true);
      elsif v_session.mode <> 'OPEN_TIMER' then
        if v_session.booking_id is not null and v_session.actual_start_time < v_session.start_time then
          v_effective_end := v_session.actual_start_time + pg_catalog.make_interval(mins => v_session.planned_duration_minutes);
        else
          v_effective_end := coalesce(v_session.current_end_time, v_session.end_time);
        end if;
        if v_effective_end is not null then
          v_hard_end := least(v_effective_end + interval '10 minutes', v_session_close);
          if v_now >= v_hard_end then
            perform pg_catalog.set_config('rd_session_bill.closure_mode', 'AUTO_EXPIRED', true);
          end if;
        end if;
      end if;
    end if;
  end if;

  v_result := public.rd_apply_mutation_core(
    p_operation,
    v_payload,
    p_mutation_id,
    p_client_timestamp
  );
  perform pg_catalog.set_config('rd_session_bill.closure_mode', '', true);
  return v_result;
exception
  when others then
    perform pg_catalog.set_config('rd_session_bill.closure_mode', '', true);
    raise;
end;
$$;

revoke all on function public.rd_apply_mutation(text, jsonb, text, timestamptz) from public, anon;
grant execute on function public.rd_apply_mutation(text, jsonb, text, timestamptz) to authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 7. Strict Cluster-Wide Record Link Conflict Prevention & Admin Resolution
-- ------------------------------------------------------------------------------

create or replace function public.rd_link_record_wallet_member(
  p_record_type text,
  p_record_id text,
  p_member_id text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor text := public.rd_pos_require_staff();
  v_now timestamptz := pg_catalog.now();
  v_rec_type text := upper(btrim(coalesce(p_record_type, '')));
  v_rec_id text := btrim(coalesce(p_record_id, ''));
  v_member_key text := btrim(coalesce(p_member_id, ''));
  v_member public.wallet_members%rowtype;
  v_wallet public.member_wallets%rowtype;
  v_session public.sessions%rowtype;
  v_booking public.bookings%rowtype;
  v_bill public.pos_bills%rowtype;
  v_cluster_session_ids text[] := array[]::text[];
  v_cluster_booking_ids text[] := array[]::text[];
  v_conflict_member_uuid uuid;
  v_conflict_member_code text;
  v_linked_sessions integer := 0;
  v_linked_bookings integer := 0;
  v_linked_session_bills integer := 0;
  v_newly_linked_count integer := 0;
  v_row_count integer := 0;
begin
  if v_rec_type not in ('SESSION', 'BOOKING', 'POS_BILL') then
    raise exception 'Unsupported recordType "%". Expected SESSION, BOOKING, or POS_BILL.', v_rec_type
      using errcode = '22023';
  end if;
  if v_rec_id = '' then
    raise exception 'recordId is required.' using errcode = '22023';
  end if;
  if v_member_key = '' then
    raise exception 'memberId is required.' using errcode = '22023';
  end if;

  select * into v_member
  from public.wallet_members
  where id::text = v_member_key or lower(member_id) = lower(v_member_key)
  limit 1;

  if not found then
    raise exception 'Digital member not found.' using errcode = 'P0002';
  end if;

  if v_member.membership_status in ('BLOCKED', 'ARCHIVED') then
    raise exception 'Cannot link records to a % membership pass.', lower(v_member.membership_status)
      using errcode = '42501';
  end if;
  if v_member.membership_status = 'EXPIRED' or v_member.expires_at <= v_now then
    raise exception 'Cannot link records to an expired membership pass.'
      using errcode = '42501';
  end if;

  select * into v_wallet
  from public.member_wallets
  where member_uuid = v_member.id;

  if v_rec_type = 'POS_BILL' then
    select * into v_bill
    from public.pos_bills
    where id::text = v_rec_id or upper(bill_number) = upper(v_rec_id)
    limit 1
    for update;

    if not found then
      raise exception 'POS bill "%" not found.', v_rec_id using errcode = 'P0002';
    end if;

    if v_bill.wallet_member_uuid is not null and v_bill.wallet_member_uuid <> v_member.id then
      select member_id into v_conflict_member_code from public.wallet_members where id = v_bill.wallet_member_uuid;
      raise exception 'POS bill "%" is already linked to member %.', v_bill.bill_number, coalesce(v_conflict_member_code, v_bill.wallet_member_uuid::text)
        using errcode = '23505';
    end if;

    -- Also reject if bill already has wallet_transactions pointing to another member
    select wt.member_uuid into v_conflict_member_uuid
    from public.wallet_transactions wt
    where wt.pos_bill_id = v_bill.id
      and wt.member_uuid <> v_member.id
    limit 1;
    if found then
      select member_id into v_conflict_member_code from public.wallet_members where id = v_conflict_member_uuid;
      raise exception 'POS bill "%" has wallet ledger entries for another member (%).', v_bill.bill_number, coalesce(v_conflict_member_code, v_conflict_member_uuid::text)
        using errcode = '23505';
    end if;

    if v_bill.wallet_member_uuid is null then
      perform pg_catalog.set_config('rd_pos.allow_correction_update', 'on', true);
      update public.pos_bills
      set wallet_member_uuid = v_member.id, updated_at = v_now
      where id = v_bill.id;
      perform pg_catalog.set_config('rd_pos.allow_correction_update', 'off', true);

      insert into public.wallet_member_audit (
        member_uuid, event_type, actor_uid, before_state, after_state, reason
      )
      values (
        v_member.id,
        'RECORD_LINKED',
        v_actor,
        jsonb_build_object('recordType', 'POS_BILL', 'recordId', v_bill.id::text, 'billNumber', v_bill.bill_number, 'previousMemberUuid', null),
        jsonb_build_object('recordType', 'POS_BILL', 'recordId', v_bill.id::text, 'billNumber', v_bill.bill_number, 'memberId', v_member.id::text, 'memberCode', v_member.member_id),
        'Linked POS bill ' || v_bill.bill_number || ' to ' || v_member.member_id
      );
    end if;

    return jsonb_build_object(
      'ok', true,
      'recordType', 'POS_BILL',
      'recordId', v_bill.id::text,
      'billNumber', v_bill.bill_number,
      'member', public.rd_wallet_member_to_json(v_member, v_wallet, 7),
      'linkedSessionsCount', 0,
      'linkedBookingsCount', 0
    );
  end if;

  -- Build full transitive cluster of related bookings & sessions (root + splits + group siblings)
  if v_rec_type = 'SESSION' then
    select * into v_session from public.sessions where id = v_rec_id;
    if not found then
      raise exception 'Session "%" not found.', v_rec_id using errcode = 'P0002';
    end if;
    v_cluster_session_ids := array[v_session.id];
    if v_session.booking_id is not null then
      v_cluster_booking_ids := array[v_session.booking_id];
    end if;
  else
    select * into v_booking from public.bookings where id = v_rec_id;
    if not found then
      raise exception 'Booking "%" not found.', v_rec_id using errcode = 'P0002';
    end if;
    v_cluster_booking_ids := array[v_booking.id];
    if v_booking.session_id is not null then
      v_cluster_session_ids := array[v_booking.session_id];
    end if;
  end if;

  -- Expand cluster across origin/parent split lineage, shared booking_id, and shared group_id
  with recursive ses_cluster as (
    select s.id, s.origin_session_id, s.parent_session_id, s.booking_id, s.group_id
    from public.sessions s
    where s.id = any(v_cluster_session_ids)
       or s.booking_id = any(v_cluster_booking_ids)
       or (v_session.origin_session_id is not null and (s.id = v_session.origin_session_id or s.origin_session_id = v_session.origin_session_id))
       or (v_session.group_id is not null and s.group_id = v_session.group_id)
       or (v_booking.group_id is not null and s.group_id = v_booking.group_id)
    union
    select s2.id, s2.origin_session_id, s2.parent_session_id, s2.booking_id, s2.group_id
    from public.sessions s2
    join ses_cluster sc
      on s2.origin_session_id = sc.id
      or s2.id = sc.origin_session_id
      or s2.parent_session_id = sc.id
      or s2.id = sc.parent_session_id
      or (sc.group_id is not null and s2.group_id = sc.group_id)
      or (sc.booking_id is not null and s2.booking_id = sc.booking_id)
  )
  select array_agg(distinct id order by id asc)
  into v_cluster_session_ids
  from ses_cluster;

  with all_bk as (
    select b.id
    from public.bookings b
    where b.id = any(coalesce(v_cluster_booking_ids, array[]::text[]))
       or b.session_id = any(coalesce(v_cluster_session_ids, array[]::text[]))
       or (v_booking.group_id is not null and b.group_id = v_booking.group_id)
       or (v_session.group_id is not null and b.group_id = v_session.group_id)
  )
  select array_agg(distinct id order by id asc)
  into v_cluster_booking_ids
  from all_bk;

  -- Re-collect any sessions referenced by bookings in group
  with all_ses as (
    select id from unnest(coalesce(v_cluster_session_ids, array[]::text[])) as id
    union
    select b.session_id from public.bookings b where b.id = any(coalesce(v_cluster_booking_ids, array[]::text[])) and b.session_id is not null
    union
    select s.id from public.sessions s where s.booking_id = any(coalesce(v_cluster_booking_ids, array[]::text[]))
  )
  select array_agg(distinct id order by id asc)
  into v_cluster_session_ids
  from all_ses;

  -- Lock all bookings & sessions in deterministic order before conflict check
  if array_length(v_cluster_booking_ids, 1) is not null then
    perform 1 from public.bookings where id = any(v_cluster_booking_ids) order by id asc for update;
  end if;
  if array_length(v_cluster_session_ids, 1) is not null then
    perform 1 from public.sessions where id = any(v_cluster_session_ids) order by id asc for update;
  end if;

  -- Conflict check across the ENTIRE cluster (sessions, bookings, session_bills)
  select s.wallet_member_uuid into v_conflict_member_uuid
  from public.sessions s
  where s.id = any(coalesce(v_cluster_session_ids, array[]::text[]))
    and s.wallet_member_uuid is not null
    and s.wallet_member_uuid <> v_member.id
  limit 1;
  if found then
    select member_id into v_conflict_member_code from public.wallet_members where id = v_conflict_member_uuid;
    raise exception 'Conflict: a session in this group/transfer chain is already linked to member %.',
      coalesce(v_conflict_member_code, v_conflict_member_uuid::text)
      using errcode = '23505';
  end if;

  select b.wallet_member_uuid into v_conflict_member_uuid
  from public.bookings b
  where b.id = any(coalesce(v_cluster_booking_ids, array[]::text[]))
    and b.wallet_member_uuid is not null
    and b.wallet_member_uuid <> v_member.id
  limit 1;
  if found then
    select member_id into v_conflict_member_code from public.wallet_members where id = v_conflict_member_uuid;
    raise exception 'Conflict: a booking in this group is already linked to member %.',
      coalesce(v_conflict_member_code, v_conflict_member_uuid::text)
      using errcode = '23505';
  end if;

  -- Propagate member link only to NULL rows in cluster (preserve existing timestamps/ids cleanly)
  if array_length(v_cluster_booking_ids, 1) is not null then
    update public.bookings
    set wallet_member_uuid = v_member.id, updated_at = v_now
    where id = any(v_cluster_booking_ids)
      and wallet_member_uuid is null;
    get diagnostics v_row_count = row_count;
    v_newly_linked_count := v_newly_linked_count + v_row_count;

    select count(*)::integer into v_linked_bookings
    from public.bookings
    where id = any(v_cluster_booking_ids)
      and wallet_member_uuid = v_member.id;
  end if;

  if array_length(v_cluster_session_ids, 1) is not null then
    update public.sessions
    set wallet_member_uuid = v_member.id, updated_at = v_now
    where id = any(v_cluster_session_ids)
      and wallet_member_uuid is null;
    get diagnostics v_row_count = row_count;
    v_newly_linked_count := v_newly_linked_count + v_row_count;

    select count(*)::integer into v_linked_sessions
    from public.sessions
    where id = any(v_cluster_session_ids)
      and wallet_member_uuid = v_member.id;

    select count(*)::integer into v_linked_session_bills
    from public.session_bills sb
    join public.sessions s on s.id = sb.session_id
    where sb.session_id = any(v_cluster_session_ids)
      and sb.is_voided = false
      and s.wallet_member_uuid = v_member.id;
  end if;

  -- Log RECORD_LINKED once only when at least one row was newly linked (prevents duplicate audit noise on idempotent re-calls)
  if v_newly_linked_count > 0 then
    insert into public.wallet_member_audit (
      member_uuid, event_type, actor_uid, before_state, after_state, reason
    )
    values (
      v_member.id,
      'RECORD_LINKED',
      v_actor,
      jsonb_build_object('recordType', v_rec_type, 'recordId', v_rec_id, 'previousMemberUuid', null),
      jsonb_build_object(
        'recordType', v_rec_type,
        'recordId', v_rec_id,
        'memberId', v_member.id::text,
        'memberCode', v_member.member_id,
        'linkedSessionsCount', v_linked_sessions,
        'linkedBookingsCount', v_linked_bookings,
        'newlyLinkedCount', v_newly_linked_count
      ),
      'Linked ' || lower(v_rec_type) || ' ' || v_rec_id || ' to ' || v_member.member_id
    );
  end if;

  return jsonb_build_object(
    'ok', true,
    'recordType', v_rec_type,
    'recordId', v_rec_id,
    'member', public.rd_wallet_member_to_json(v_member, v_wallet, 7),
    'linkedSessionsCount', v_linked_sessions,
    'linkedBookingsCount', v_linked_bookings,
    'linkedSessionBillsCount', v_linked_session_bills
  );
exception
  when others then
    perform pg_catalog.set_config('rd_pos.allow_correction_update', 'off', true);
    perform pg_catalog.set_config('rd_session_bill.allow_print_status_update', 'off', true);
    raise;
end;
$$;

revoke all on function public.rd_link_record_wallet_member(text, text, text) from public, anon;
grant execute on function public.rd_link_record_wallet_member(text, text, text) to authenticated, service_role;

create or replace function public.rd_resolve_member_link_conflict(
  p_record_type text,
  p_record_id text,
  p_target_member_id text,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor text := public.rd_pos_require_admin();
  v_now timestamptz := pg_catalog.now();
  v_rec_type text := upper(btrim(coalesce(p_record_type, '')));
  v_rec_id text := btrim(coalesce(p_record_id, ''));
  v_member_key text := btrim(coalesce(p_target_member_id, ''));
  v_reason text := btrim(regexp_replace(coalesce(p_reason, ''), '\s+', ' ', 'g'));
  v_member public.wallet_members%rowtype;
  v_wallet public.member_wallets%rowtype;
  v_bill public.pos_bills%rowtype;
  v_prev_member uuid;
  v_cluster_session_ids text[] := array[]::text[];
  v_cluster_booking_ids text[] := array[]::text[];
begin
  if v_rec_type not in ('SESSION', 'BOOKING', 'POS_BILL') then
    raise exception 'Unsupported recordType "%".', v_rec_type using errcode = '22023';
  end if;
  if v_rec_id = '' or v_member_key = '' then
    raise exception 'recordId and targetMemberId are required.' using errcode = '22023';
  end if;
  if char_length(v_reason) < 3 or char_length(v_reason) > 240 then
    raise exception 'Conflict resolution reason must be between 3 and 240 characters.' using errcode = '22023';
  end if;

  select * into v_member
  from public.wallet_members
  where id::text = v_member_key or lower(member_id) = lower(v_member_key)
  limit 1;
  if not found then
    raise exception 'Target digital member not found.' using errcode = 'P0002';
  end if;
  if v_member.membership_status in ('EXPIRED', 'BLOCKED', 'ARCHIVED') or v_member.expires_at <= v_now then
    raise exception 'Target member card is not active.' using errcode = '42501';
  end if;
  select * into v_wallet from public.member_wallets where member_uuid = v_member.id;

  if v_rec_type = 'POS_BILL' then
    select * into v_bill
    from public.pos_bills
    where id::text = v_rec_id or upper(bill_number) = upper(v_rec_id)
    limit 1
    for update;
    if not found then
      raise exception 'POS bill "%" not found.', v_rec_id using errcode = 'P0002';
    end if;
    if v_bill.is_voided then
      raise exception 'Cannot relink a voided POS bill.' using errcode = '42501';
    end if;
    if coalesce(v_bill.wallet_paid_total_inr, 0) > 0
       or exists (select 1 from public.wallet_transactions wt where wt.pos_bill_id = v_bill.id) then
      raise exception 'POS bill "%" has posted wallet ledger transactions and cannot be reassigned to another member.', v_bill.bill_number
        using errcode = '42501';
    end if;

    v_prev_member := v_bill.wallet_member_uuid;
    perform pg_catalog.set_config('rd_pos.allow_correction_update', 'on', true);
    update public.pos_bills set wallet_member_uuid = v_member.id, updated_at = v_now where id = v_bill.id;
    perform pg_catalog.set_config('rd_pos.allow_correction_update', 'off', true);
  else
    if v_rec_type = 'SESSION' then
      select booking_id into v_rec_id from public.sessions where id = v_rec_id;
      if not found then
        raise exception 'Session "%" not found.', p_record_id using errcode = 'P0002';
      end if;
      v_cluster_session_ids := array[btrim(p_record_id)];
      if v_rec_id is not null then
        v_cluster_booking_ids := array[v_rec_id];
      end if;
    else
      v_cluster_booking_ids := array[v_rec_id];
    end if;

    with recursive ses_cluster as (
      select s.id, s.origin_session_id, s.parent_session_id, s.booking_id, s.group_id
      from public.sessions s
      where s.id = any(v_cluster_session_ids) or s.booking_id = any(v_cluster_booking_ids)
      union
      select s2.id, s2.origin_session_id, s2.parent_session_id, s2.booking_id, s2.group_id
      from public.sessions s2
      join ses_cluster sc
        on s2.origin_session_id = sc.id
        or s2.id = sc.origin_session_id
        or s2.parent_session_id = sc.id
        or s2.id = sc.parent_session_id
        or (sc.group_id is not null and s2.group_id = sc.group_id)
        or (sc.booking_id is not null and s2.booking_id = sc.booking_id)
    )
    select array_agg(distinct id order by id asc) into v_cluster_session_ids from ses_cluster;

    if exists (
      select 1 from public.session_bills sb
      where sb.session_id = any(coalesce(v_cluster_session_ids, array[]::text[]))
        and sb.is_voided = false
    ) then
      raise exception 'Cluster already has a finalized non-voided session bill; void the bill first before reassigning the member link.'
        using errcode = '42501';
    end if;

    with all_bk as (
      select b.id
      from public.bookings b
      where b.id = any(coalesce(v_cluster_booking_ids, array[]::text[]))
         or b.session_id = any(coalesce(v_cluster_session_ids, array[]::text[]))
    )
    select array_agg(distinct id order by id asc) into v_cluster_booking_ids from all_bk;

    select s.wallet_member_uuid into v_prev_member
    from public.sessions s
    where s.id = any(coalesce(v_cluster_session_ids, array[]::text[]))
      and s.wallet_member_uuid is not null
    limit 1;

    if array_length(v_cluster_booking_ids, 1) is not null then
      update public.bookings set wallet_member_uuid = v_member.id, updated_at = v_now
      where id = any(v_cluster_booking_ids);
    end if;
    if array_length(v_cluster_session_ids, 1) is not null then
      update public.sessions set wallet_member_uuid = v_member.id, updated_at = v_now
      where id = any(v_cluster_session_ids);
    end if;
  end if;

  insert into public.wallet_member_audit (
    member_uuid, event_type, actor_uid, before_state, after_state, reason
  )
  values (
    v_member.id,
    'LINK_CONFLICT_RESOLVED',
    v_actor,
    jsonb_build_object('recordType', v_rec_type, 'recordId', btrim(p_record_id), 'previousMemberUuid', v_prev_member),
    jsonb_build_object('recordType', v_rec_type, 'recordId', btrim(p_record_id), 'newMemberUuid', v_member.id::text, 'memberCode', v_member.member_id),
    v_reason
  );

  return jsonb_build_object(
    'ok', true,
    'recordType', v_rec_type,
    'recordId', btrim(p_record_id),
    'member', public.rd_wallet_member_to_json(v_member, v_wallet, 7)
  );
exception
  when others then
    perform pg_catalog.set_config('rd_pos.allow_correction_update', 'off', true);
    raise;
end;
$$;

revoke all on function public.rd_resolve_member_link_conflict(text, text, text, text) from public, anon;
grant execute on function public.rd_resolve_member_link_conflict(text, text, text, text) to authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 8. Unified Member History & Reconciled Profile Ledger
-- ------------------------------------------------------------------------------

create or replace function public.rd_internal_session_food_snapshot(
  p_session public.sessions
)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_active_sb public.session_bills%rowtype;
  v_pending_sp public.session_pending_food_bills%rowtype;
  v_booking public.bookings%rowtype;
  v_overrides jsonb := '{}'::jsonb;
  v_lines jsonb := '[]'::jsonb;
  v_events jsonb := '[]'::jsonb;
  v_units integer := 0;
  v_amount integer := 0;
  v_is_billed boolean := false;
  v_is_pending_price boolean := false;
  v_group_claimed boolean := false;
  v_elem jsonb;
  v_item_id text;
  v_qty integer;
  v_food_rec record;
  v_ev record;
  v_prev_orders jsonb := '[]'::jsonb;
  v_action_kind text;
begin
  -- 1. Authoritative finalized non-voided session_bill_items (NEVER double-count booking food + session orders)
  select * into v_active_sb
  from public.session_bills sb
  where sb.session_id = p_session.id
    and sb.is_voided = false
  limit 1;

  if found then
    v_is_billed := true;
    select coalesce(jsonb_agg(
      jsonb_build_object(
        'sourceKind', 'SESSION_BILL',
        'sourceId', v_active_sb.id::text,
        'sourceLabel', v_active_sb.bill_number,
        'sessionId', p_session.id,
        'bookingId', v_active_sb.booking_id,
        'foodItemId', sbi.food_item_id,
        'foodName', sbi.food_name_snapshot,
        'categoryName', sbi.category_label_snapshot,
        'itemType', sbi.item_type_snapshot,
        'sourceType', sbi.source_type_snapshot,
        'bookingQuantity', sbi.booking_quantity,
        'sessionQuantity', sbi.session_quantity,
        'quantity', sbi.quantity,
        'unitPriceInr', sbi.unit_price_snapshot_inr,
        'lineTotalInr', sbi.line_total_inr,
        'isBilled', true,
        'isPendingPrice', false,
        'timestampIso', v_active_sb.created_at
      )
      order by sbi.sort_order asc, sbi.created_at asc
    ), '[]'::jsonb),
    coalesce(sum(sbi.quantity), 0)::integer,
    coalesce(sum(sbi.line_total_inr), 0)::integer
    into v_lines, v_units, v_amount
    from public.session_bill_items sbi
    where sbi.bill_id = v_active_sb.id;
  elsif p_session.status <> 'cancelled' then
    -- 2. Check session_pending_food_bills (closed with unpriced food waiting pricing approval)
    select * into v_pending_sp
    from public.session_pending_food_bills sp
    where sp.session_id = p_session.id
      and sp.status = 'PENDING_PRICE_APPROVAL'
    limit 1;

    if found then
      v_is_pending_price := true;
    end if;

    -- Check group booking claim (ignoring voided bills)
    if p_session.group_id is not null then
      select exists(
        select 1 from public.session_bills sb2
        where sb2.booking_group_id = p_session.group_id
          and sb2.booking_food_claimed = true
          and sb2.is_voided = false
          and sb2.session_id <> p_session.id
      ) into v_group_claimed;
    end if;

    select coalesce(d.booking_food_overrides, '{}'::jsonb)
    into v_overrides
    from public.session_billing_drafts d
    where d.session_id = p_session.id;
    v_overrides := coalesce(v_overrides, '{}'::jsonb);

    with bk_items as (
      select
        lower(btrim(coalesce(e->>'itemId', e->>'item_id', ''))) as item_id,
        coalesce(nullif(btrim(e->>'name'), ''), nullif(btrim(e->>'foodName'), '')) as item_name,
        case
          when (v_overrides ? lower(btrim(coalesce(e->>'itemId', e->>'item_id', ''))))
               and btrim(coalesce(v_overrides->>lower(btrim(coalesce(e->>'itemId', e->>'item_id', ''))), '')) ~ '^[0-9]+$'
            then (v_overrides->>lower(btrim(coalesce(e->>'itemId', e->>'item_id', ''))))::integer
          when btrim(coalesce(e->>'quantity', '')) ~ '^[0-9]+$'
            then (e->>'quantity')::integer
          else 0
        end as qty
      from public.bookings b
      cross join lateral jsonb_array_elements(
        case when jsonb_typeof(coalesce(b.food_items, '[]'::jsonb)) = 'array' then b.food_items else '[]'::jsonb end
      ) as e
      where b.id = p_session.booking_id
        and b.status <> 'CANCELLED'
        and not v_group_claimed
    ),
    ses_items as (
      select
        sfo.food_item_id as item_id,
        sfo.food_name_snapshot as item_name,
        sfo.category_label_snapshot as cat_name,
        sfo.item_type_snapshot as item_type,
        sfo.quantity as qty,
        sfo.created_at as ts
      from public.session_food_orders sfo
      where sfo.session_id = p_session.id
        and sfo.quantity > 0
    ),
    merged as (
      select
        coalesce(nullif(s.item_id, ''), b.item_id) as item_id,
        coalesce(s.item_name, b.item_name, fi.display_name, coalesce(nullif(s.item_id, ''), b.item_id)) as food_name,
        coalesce(s.cat_name, c.name, 'Food') as category_name,
        coalesce(s.item_type, fi.item_type, 'FOOD') as item_type,
        coalesce(b.qty, 0)::integer as booking_qty,
        coalesce(s.qty, 0)::integer as session_qty,
        (coalesce(b.qty, 0) + coalesce(s.qty, 0))::integer as total_qty,
        fi.price_inr as unit_price_inr,
        coalesce(s.ts, p_session.updated_at, p_session.created_at) as ts
      from bk_items b
      full outer join ses_items s on s.item_id = b.item_id
      left join public.pos_food_items fi
        on lower(fi.id) = lower(coalesce(nullif(s.item_id, ''), b.item_id))
        or lower(fi.code) = lower(coalesce(nullif(s.item_id, ''), b.item_id))
        or lower(fi.display_name) = lower(coalesce(nullif(s.item_name, ''), coalesce(b.item_name, '')))
      left join public.pos_food_categories c on c.id = fi.category_id
      where (coalesce(b.qty, 0) + coalesce(s.qty, 0)) > 0
    )
    select
      coalesce(jsonb_agg(
        jsonb_build_object(
          'sourceKind', case when v_is_pending_price then 'PENDING_PRICE_APPROVAL' else 'PENDING_SESSION' end,
          'sourceId', coalesce(v_pending_sp.id::text, p_session.id),
          'sourceLabel', coalesce(p_session.token_display, p_session.id),
          'sessionId', p_session.id,
          'bookingId', p_session.booking_id,
          'foodItemId', m.item_id,
          'foodName', m.food_name,
          'categoryName', m.category_name,
          'itemType', m.item_type,
          'sourceType', case
            when m.booking_qty > 0 and m.session_qty > 0 then 'CONSOLIDATED'
            when m.booking_qty > 0 then 'ADVANCE_BOOKING'
            else 'RUNNING_SESSION'
          end,
          'bookingQuantity', m.booking_qty,
          'sessionQuantity', m.session_qty,
          'quantity', m.total_qty,
          'unitPriceInr', m.unit_price_inr,
          'lineTotalInr', case when m.unit_price_inr is not null then m.unit_price_inr * m.total_qty else null end,
          'isBilled', false,
          'isPendingPrice', (m.unit_price_inr is null or v_is_pending_price),
          'timestampIso', m.ts
        )
        order by m.food_name asc
      ), '[]'::jsonb),
      coalesce(sum(m.total_qty), 0)::integer,
      coalesce(sum(case when m.unit_price_inr is not null then m.unit_price_inr * m.total_qty else 0 end), 0)::integer
    into v_lines, v_units, v_amount
    from merged m;
  end if;

  -- Food modification timeline (audit only, never summed)
  v_prev_orders := '[]'::jsonb;
  for v_ev in
    select *
    from public.session_food_order_events e
    where e.session_id = p_session.id
    order by e.created_at asc, e.id asc
  loop
    if v_ev.save_mode = 'ADD' then
      v_action_kind := 'ADDED';
    elsif jsonb_array_length(coalesce(v_ev.resulting_orders, '[]'::jsonb)) = 0
          and jsonb_array_length(coalesce(v_prev_orders, '[]'::jsonb)) > 0 then
      v_action_kind := 'REMOVED';
    elsif jsonb_array_length(coalesce(v_prev_orders, '[]'::jsonb)) = 0 then
      v_action_kind := 'CREATED';
    else
      v_action_kind := 'REPLACED';
    end if;

    v_events := v_events || jsonb_build_array(
      jsonb_build_object(
        'id', v_ev.id::text,
        'sessionId', v_ev.session_id,
        'saveMode', v_ev.save_mode,
        'actionKind', v_action_kind,
        'submittedItems', coalesce(v_ev.submitted_items, '[]'::jsonb),
        'resultingOrders', coalesce(v_ev.resulting_orders, '[]'::jsonb),
        'actorUid', v_ev.actor_uid,
        'createdAtIso', v_ev.created_at
      )
    );
    v_prev_orders := coalesce(v_ev.resulting_orders, '[]'::jsonb);
  end loop;

  return jsonb_build_object(
    'foodItems', coalesce(v_lines, '[]'::jsonb),
    'foodOrderEvents', coalesce(v_events, '[]'::jsonb),
    'foodUnitsCount', coalesce(v_units, 0),
    'foodAmountInr', coalesce(v_amount, 0),
    'isBilled', v_is_billed,
    'isPendingPrice', v_is_pending_price
  );
end;
$$;

revoke all on function public.rd_internal_session_food_snapshot(public.sessions) from public, anon, authenticated;

-- Drop 3-arg version so PostgREST sees one clean 5-arg defaulted function
drop function if exists public.rd_get_wallet_member_history(text, integer, integer);

create or replace function public.rd_get_wallet_member_history(
  p_member_id text,
  p_limit integer default 50,
  p_offset integer default 0,
  p_type text default null,
  p_date_range text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor text := public.rd_pos_require_staff();
  v_now timestamptz := pg_catalog.now();
  v_today date := (v_now at time zone 'Asia/Kolkata')::date;
  v_key text := btrim(coalesce(p_member_id, ''));
  v_type text := upper(coalesce(nullif(btrim(coalesce(p_type, '')), ''), 'ALL'));
  v_date_range text := lower(coalesce(nullif(btrim(coalesce(p_date_range, '')), ''), 'all'));
  v_start_date date := null;
  v_limit integer := least(200, greatest(1, coalesce(p_limit, 50)));
  v_offset integer := greatest(0, coalesce(p_offset, 0));
  v_member public.wallet_members%rowtype;
  v_total_count integer := 0;
  v_items jsonb := '[]'::jsonb;
begin
  if v_key = '' then
    raise exception 'memberId is required.' using errcode = '22023';
  end if;

  select * into v_member
  from public.wallet_members
  where id::text = v_key or lower(member_id) = lower(v_key)
  limit 1;

  if not found then
    raise exception 'Digital member not found.' using errcode = 'P0002';
  end if;

  if v_date_range = 'today' then
    v_start_date := v_today;
  elsif v_date_range = 'last7days' then
    v_start_date := v_today - 6;
  elsif v_date_range = 'thismonth' then
    v_start_date := pg_catalog.date_trunc('month', v_today)::date;
  end if;

  with all_items as (
    -- 1. Active or voided POS Bills linked to member
    select
      case when pb.is_voided then 'VOIDED_POS_BILL' else 'POS_BILL' end as record_type,
      pb.id::text as record_id,
      pb.bill_number as bill_number,
      null::text as session_id,
      null::text as booking_id,
      pb.wallet_member_uuid::text as member_uuid,
      pb.business_date::text as business_date,
      coalesce(nullif(pb.customer_name, ''), v_member.full_name) as customer_name,
      coalesce(pb.customer_phone, v_member.mobile_number) as customer_phone,
      case when pb.is_voided then 'VOIDED' else pb.payment_status end as status,
      case when pb.is_voided then 'VOIDED_POS_BILL' else 'POS_BILL' end as activity_kind,
      pb.payment_mode as payment_mode,
      pb.total_amount_inr as total_amount_inr,
      pb.cash_paid_total_inr as cash_amount_inr,
      pb.upi_paid_total_inr as upi_amount_inr,
      coalesce(pb.wallet_paid_total_inr, 0) as wallet_amount_inr,
      coalesce(pb.amount_due_inr, 0) as amount_due_inr,
      pb.food_subtotal_inr as food_amount_inr,
      (pb.initial_subtotal_inr + pb.extension_subtotal_inr) as gameplay_amount_inr,
      (select coalesce(sum(f.quantity), 0)::integer from public.pos_bill_food_items f where f.bill_id = pb.id) as food_items_count,
      (select coalesce(string_agg(i.setup_name_snapshot || ' x' || coalesce(i.quantity, 1)::text, ', ' order by i.sort_order), 'Food Counter') from public.pos_bill_items i where i.bill_id = pb.id) as setup_summary,
      null::text as station_name,
      null::text as token_display,
      null::integer as player_count,
      null::integer as planned_duration_minutes,
      null::integer as actual_played_seconds,
      null::integer as segment_played_seconds,
      null::integer as total_pause_seconds,
      null::integer as extension_minutes,
      null::integer as transfer_count,
      null::text as origin_session_id,
      null::text as parent_session_id,
      null::timestamptz as actual_start_time_iso,
      null::timestamptz as scheduled_start_time_iso,
      null::timestamptz as segment_start_time_iso,
      null::timestamptz as actual_end_time_iso,
      null::timestamptz as planned_end_time_iso,
      pb.is_voided as is_voided,
      pb.void_reason as void_reason,
      pb.voided_at as voided_at_iso,
      pb.refund_method as refund_method,
      pb.refund_cash_inr as refund_cash_inr,
      pb.refund_upi_inr as refund_upi_inr,
      pb.refund_wallet_inr as refund_wallet_inr,
      null::text as advance_refund_status,
      null::integer as advance_paid_inr,
      (select public.rd_pos_bill_json(pb.id)->'foodItems') as food_items_json,
      '[]'::jsonb as food_order_events_json,
      public.rd_pos_bill_json(pb.id) as pos_bill_json,
      null::jsonb as session_bill_json,
      null::jsonb as pending_food_bill_json,
      pb.created_at as occurred_at
    from public.pos_bills pb
    where pb.wallet_member_uuid = v_member.id
      and (
        (v_type = 'VOIDED' and pb.is_voided = true)
        or (v_type = 'ALL_INCLUDING_VOIDED')
        or (v_type not in ('VOIDED', 'ALL_INCLUDING_VOIDED') and pb.is_voided = false)
      )

    union all

    -- 2. Sessions linked to member (including finalized/pending/active/paused/cancelled)
    select
      'SESSION'::text as record_type,
      s.id as record_id,
      sb.bill_number as bill_number,
      s.id as session_id,
      s.booking_id as booking_id,
      s.wallet_member_uuid::text as member_uuid,
      s.business_date::text as business_date,
      coalesce(nullif(s.customer_name, ''), v_member.full_name) as customer_name,
      coalesce(s.customer_phone, v_member.mobile_number) as customer_phone,
      case
        when s.status = 'cancelled' then 'CANCELLED'
        when sb.id is not null and sb.is_voided = true then 'BILL_VOIDED'
        when sb.id is not null then 'BILLED'
        when sp.id is not null and sp.status = 'PENDING_PRICE_APPROVAL' then 'PENDING_FOOD_PRICE'
        else upper(s.status)
      end as status,
      tm->>'activityKind' as activity_kind,
      null::text as payment_mode,
      case when sb.id is not null and sb.is_voided = false then sb.final_total_inr else null end as total_amount_inr,
      null::integer as cash_amount_inr,
      null::integer as upi_amount_inr,
      null::integer as wallet_amount_inr,
      null::integer as amount_due_inr,
      (fs->>'foodAmountInr')::integer as food_amount_inr,
      case when sb.id is not null and sb.is_voided = false then sb.gameplay_amount_inr else sp.gameplay_amount_inr end as gameplay_amount_inr,
      (fs->>'foodUnitsCount')::integer as food_items_count,
      coalesce(st.name, s.station_id) || ' · ' || coalesce(s.setup_title, s.platform) as setup_summary,
      coalesce(st.name, s.station_id) as station_name,
      s.token_display as token_display,
      s.player_count::integer as player_count,
      (tm->>'plannedDurationMinutes')::integer as planned_duration_minutes,
      (tm->>'actualPlayedSeconds')::integer as actual_played_seconds,
      (tm->>'segmentPlayedSeconds')::integer as segment_played_seconds,
      (tm->>'totalPauseSeconds')::integer as total_pause_seconds,
      (tm->>'extensionMinutes')::integer as extension_minutes,
      (tm->>'transferCount')::integer as transfer_count,
      s.origin_session_id as origin_session_id,
      s.parent_session_id as parent_session_id,
      (tm->>'actualStartTimeIso')::timestamptz as actual_start_time_iso,
      (tm->>'scheduledStartTimeIso')::timestamptz as scheduled_start_time_iso,
      (tm->>'segmentStartTimeIso')::timestamptz as segment_start_time_iso,
      (tm->>'actualEndTimeIso')::timestamptz as actual_end_time_iso,
      (tm->>'plannedEndTimeIso')::timestamptz as planned_end_time_iso,
      coalesce(sb.is_voided, false) as is_voided,
      sb.void_reason as void_reason,
      sb.voided_at as voided_at_iso,
      sb.refund_method as refund_method,
      sb.refund_cash_inr as refund_cash_inr,
      sb.refund_upi_inr as refund_upi_inr,
      sb.refund_wallet_inr as refund_wallet_inr,
      null::text as advance_refund_status,
      null::integer as advance_paid_inr,
      fs->'foodItems' as food_items_json,
      fs->'foodOrderEvents' as food_order_events_json,
      null::jsonb as pos_bill_json,
      case when sb.id is not null then public.rd_session_bill_json(sb.id) else null end as session_bill_json,
      case when sp.id is not null then public.rd_session_pending_food_bill_json(sp.id) else null end as pending_food_bill_json,
      coalesce(s.actual_start_time, s.start_time, s.created_at) as occurred_at
    from public.sessions s
    left join public.stations st on st.id = s.station_id
    left join public.session_bills sb on sb.session_id = s.id
    left join public.session_pending_food_bills sp on sp.session_id = s.id
    cross join lateral public.rd_internal_session_time_metrics(s, v_now) as tm
    cross join lateral public.rd_internal_session_food_snapshot(s) as fs
    where s.wallet_member_uuid = v_member.id
      and (
        (v_type = 'VOIDED' and coalesce(sb.is_voided, false) = true)
        or (v_type <> 'VOIDED')
      )

    union all

    -- 3. Standalone bookings (not converted into a live session row)
    select
      'BOOKING'::text as record_type,
      b.id as record_id,
      null::text as bill_number,
      b.session_id as session_id,
      b.id as booking_id,
      b.wallet_member_uuid::text as member_uuid,
      coalesce(b.business_date, b.scheduled_date)::text as business_date,
      coalesce(nullif(b.customer_name, ''), v_member.full_name) as customer_name,
      coalesce(b.customer_phone, v_member.mobile_number) as customer_phone,
      b.status as status,
      case when b.status = 'CANCELLED' then 'CANCELLED_BOOKING' else 'SCHEDULED_BOOKING' end as activity_kind,
      null::text as payment_mode,
      b.paid_amount_inr as total_amount_inr,
      null::integer as cash_amount_inr,
      null::integer as upi_amount_inr,
      null::integer as wallet_amount_inr,
      null::integer as amount_due_inr,
      coalesce((
        select sum(coalesce(fi.price_inr, 0) * case when btrim(coalesce(e->>'quantity', '')) ~ '^[0-9]+$' then (e->>'quantity')::integer else 0 end)::integer
        from jsonb_array_elements(case when jsonb_typeof(coalesce(b.food_items, '[]'::jsonb)) = 'array' then b.food_items else '[]'::jsonb end) e
        left join public.pos_food_items fi
          on lower(fi.id) = lower(btrim(coalesce(e->>'itemId', e->>'item_id', '')))
          or lower(fi.code) = lower(btrim(coalesce(e->>'itemId', e->>'item_id', '')))
      ), 0)::integer as food_amount_inr,
      null::integer as gameplay_amount_inr,
      coalesce((
        select sum(case when btrim(coalesce(e->>'quantity', '')) ~ '^[0-9]+$' then (e->>'quantity')::integer else 0 end)::integer
        from jsonb_array_elements(case when jsonb_typeof(coalesce(b.food_items, '[]'::jsonb)) = 'array' then b.food_items else '[]'::jsonb end) e
      ), 0)::integer as food_items_count,
      coalesce(st.name, b.station_id) || ' · ' || coalesce(b.setup_title, b.platform) as setup_summary,
      coalesce(st.name, b.station_id) as station_name,
      b.token_display as token_display,
      b.player_count::integer as player_count,
      b.duration_minutes as planned_duration_minutes,
      0 as actual_played_seconds,
      0 as segment_played_seconds,
      0 as total_pause_seconds,
      0 as extension_minutes,
      0 as transfer_count,
      null::text as origin_session_id,
      null::text as parent_session_id,
      b.actual_start_time as actual_start_time_iso,
      b.scheduled_start_time as scheduled_start_time_iso,
      null::timestamptz as segment_start_time_iso,
      null::timestamptz as actual_end_time_iso,
      b.scheduled_end_time as planned_end_time_iso,
      false as is_voided,
      b.cancellation_reason as void_reason,
      b.cancelled_at as voided_at_iso,
      null::text as refund_method,
      coalesce(b.refunded_cash_inr, 0) as refund_cash_inr,
      coalesce(b.refunded_upi_inr, 0) as refund_upi_inr,
      0 as refund_wallet_inr,
      b.advance_refund_status as advance_refund_status,
      b.paid_amount_inr as advance_paid_inr,
      coalesce((
        select jsonb_agg(
          jsonb_build_object(
            'sourceKind', case when b.status = 'CANCELLED' then 'BOOKING_CANCELLED' else 'BOOKING_PENDING' end,
            'sourceId', b.id,
            'sourceLabel', coalesce(b.token_display, 'Booking'),
            'bookingId', b.id,
            'foodItemId', coalesce(nullif(e->>'itemId', ''), e->>'item_id'),
            'foodName', coalesce(nullif(e->>'name', ''), fi.display_name, coalesce(e->>'itemId', '')),
            'categoryName', coalesce(c.name, 'Food'),
            'itemType', coalesce(fi.item_type, 'FOOD'),
            'sourceType', 'ADVANCE_BOOKING',
            'bookingQuantity', (e->>'quantity')::integer,
            'sessionQuantity', 0,
            'quantity', (e->>'quantity')::integer,
            'unitPriceInr', fi.price_inr,
            'lineTotalInr', case when fi.price_inr is not null then fi.price_inr * (e->>'quantity')::integer else null end,
            'isBilled', false,
            'isPendingPrice', (fi.price_inr is null),
            'timestampIso', b.created_at
          )
        )
        from jsonb_array_elements(case when jsonb_typeof(coalesce(b.food_items, '[]'::jsonb)) = 'array' then b.food_items else '[]'::jsonb end) e
        left join public.pos_food_items fi
          on lower(fi.id) = lower(btrim(coalesce(e->>'itemId', e->>'item_id', '')))
          or lower(fi.code) = lower(btrim(coalesce(e->>'itemId', e->>'item_id', '')))
        left join public.pos_food_categories c on c.id = fi.category_id
        where btrim(coalesce(e->>'quantity', '')) ~ '^[0-9]+$' and (e->>'quantity')::integer > 0
      ), '[]'::jsonb) as food_items_json,
      '[]'::jsonb as food_order_events_json,
      null::jsonb as pos_bill_json,
      null::jsonb as session_bill_json,
      null::jsonb as pending_food_bill_json,
      coalesce(b.scheduled_start_time, b.created_at) as occurred_at
    from public.bookings b
    left join public.stations st on st.id = b.station_id
    where b.wallet_member_uuid = v_member.id
      and b.session_id is null
      and v_type <> 'VOIDED'
  ),
  filtered_items as (
    select *
    from all_items a
    where (v_start_date is null or (a.business_date is not null and a.business_date::date >= v_start_date))
      and (
        v_type in ('ALL', 'ALL_INCLUDING_VOIDED', 'VOIDED')
        or (v_type = 'POS_BILL' and a.record_type = 'POS_BILL')
        or (v_type = 'SESSION' and a.record_type = 'SESSION')
        or (v_type = 'BOOKING' and a.record_type = 'BOOKING')
        or (v_type = 'SESSION_BILL' and a.session_bill_json is not null)
      )
  ),
  paged as (
    select *
    from filtered_items
    order by occurred_at desc, record_id desc
    limit v_limit offset v_offset
  )
  select
    (select count(*)::integer from filtered_items),
    coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'recordType', p.record_type,
          'recordId', p.record_id,
          'referenceCode', coalesce(nullif(p.bill_number, ''), nullif(p.token_display, ''), p.record_id),
          'billNumber', p.bill_number,
          'sessionId', p.session_id,
          'bookingId', p.booking_id,
          'sessionBillId', case when p.session_bill_json is not null then p.session_bill_json->>'id' else null end,
          'memberId', v_member.id::text,
          'memberCode', v_member.member_id,
          'businessDate', p.business_date,
          'customerName', p.customer_name,
          'customerPhone', p.customer_phone,
          'status', p.status,
          'activityKind', p.activity_kind,
          'paymentMode', p.payment_mode,
          'paymentStatus', case when p.is_voided then 'VOIDED' else coalesce(p.payment_mode, p.status) end,
          'totalAmountInr', p.total_amount_inr,
          'cashAmountInr', p.cash_amount_inr,
          'upiAmountInr', p.upi_amount_inr,
          'walletAmountInr', p.wallet_amount_inr,
          'amountDueInr', p.amount_due_inr,
          'foodAmountInr', p.food_amount_inr,
          'foodSubtotalInr', p.food_amount_inr,
          'gameplayAmountInr', p.gameplay_amount_inr,
          'foodItemsCount', p.food_items_count,
          'setupSummary', p.setup_summary,
          'setupTitle', p.setup_summary
        ) || jsonb_build_object(
          'stationName', p.station_name,
          'stationLabel', coalesce(p.station_name, p.setup_summary),
          'tokenDisplay', p.token_display,
          'playerCount', p.player_count,
          'plannedDurationMinutes', p.planned_duration_minutes,
          'actualPlayedSeconds', p.actual_played_seconds,
          'segmentPlayedSeconds', p.segment_played_seconds,
          'totalPauseSeconds', p.total_pause_seconds,
          'extensionMinutes', p.extension_minutes,
          'transferCount', p.transfer_count,
          'originSessionId', p.origin_session_id,
          'parentSessionId', p.parent_session_id,
          'actualStartTimeIso', p.actual_start_time_iso,
          'scheduledStartTimeIso', p.scheduled_start_time_iso,
          'segmentStartTimeIso', p.segment_start_time_iso,
          'actualEndTimeIso', p.actual_end_time_iso,
          'plannedEndTimeIso', p.planned_end_time_iso,
          'isVoided', p.is_voided,
          'voidReason', p.void_reason,
          'voidedAtIso', p.voided_at_iso,
          'refundMethod', p.refund_method,
          'refundCashInr', p.refund_cash_inr,
          'refundUpiInr', p.refund_upi_inr,
          'refundWalletInr', p.refund_wallet_inr,
          'advanceRefundStatus', p.advance_refund_status,
          'advancePaidInr', p.advance_paid_inr,
          'foodItems', coalesce(p.food_items_json, '[]'::jsonb),
          'foodOrderEvents', coalesce(p.food_order_events_json, '[]'::jsonb),
          'posBill', p.pos_bill_json,
          'sessionBill', p.session_bill_json,
          'pendingFoodBill', p.pending_food_bill_json,
          'occurredAt', p.occurred_at,
          'occurredAtIso', p.occurred_at
        )
        order by p.occurred_at desc, p.record_id desc
      )
      from paged p
    ), '[]'::jsonb)
  into v_total_count, v_items;

  return jsonb_build_object(
    'ok', true,
    'memberId', v_member.id::text,
    'memberCode', v_member.member_id,
    'member', public.rd_wallet_member_to_json(v_member, null, 7),
    'totalCount', v_total_count,
    'limit', v_limit,
    'offset', v_offset,
    'hasMore', (v_offset + jsonb_array_length(v_items) < v_total_count),
    'items', v_items
  );
end;
$$;

revoke all on function public.rd_get_wallet_member_history(text, integer, integer, text, text) from public, anon;
grant execute on function public.rd_get_wallet_member_history(text, integer, integer, text, text) to authenticated, service_role;

create or replace function public.rd_get_wallet_member_profile(
  p_member_id text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor text := public.rd_pos_require_staff();
  v_now timestamptz := pg_catalog.now();
  v_today date := (v_now at time zone 'Asia/Kolkata')::date;
  v_key text := btrim(coalesce(p_member_id, ''));
  v_member public.wallet_members%rowtype;
  v_wallet public.member_wallets%rowtype;
  v_member_json jsonb;
  v_transactions jsonb := '[]'::jsonb;
  v_pos_bills jsonb := '[]'::jsonb;
  v_session_bills jsonb := '[]'::jsonb;
  v_voided_bills jsonb := '[]'::jsonb;
  v_audits jsonb := '[]'::jsonb;
  v_history_res jsonb;
  v_food_items jsonb := '[]'::jsonb;
  v_food_events jsonb := '[]'::jsonb;
  v_topups_inr bigint := 0;
  v_debits_inr bigint := 0;
  v_reversals_inr bigint := 0;
  v_pos_cash_inr bigint := 0;
  v_pos_upi_inr bigint := 0;
  v_pos_wallet_inr bigint := 0;
  v_pos_due_inr bigint := 0;
  v_pos_total_inr bigint := 0;
  v_pos_setup_inr bigint := 0;
  v_pos_food_inr bigint := 0;
  v_pos_bills_cnt integer := 0;
  v_pos_food_bills_cnt integer := 0;
  v_pos_food_units integer := 0;
  v_sb_total_inr bigint := 0;
  v_sb_gameplay_inr bigint := 0;
  v_sb_food_inr bigint := 0;
  v_sb_cnt integer := 0;
  v_sb_food_bills_cnt integer := 0;
  v_sb_food_units integer := 0;
  v_pending_food_inr bigint := 0;
  v_pending_food_units integer := 0;
  v_pending_food_orders_cnt integer := 0;
  v_pending_price_cnt integer := 0;
  v_voided_pos_cnt integer := 0;
  v_voided_pos_inr bigint := 0;
  v_voided_sb_cnt integer := 0;
  v_voided_sb_inr bigint := 0;
  v_sessions_cnt integer := 0;
  v_completed_cnt integer := 0;
  v_active_cnt integer := 0;
  v_bookings_cnt integer := 0;
  v_actual_secs integer := 0;
  v_today_actual_secs integer := 0;
  v_planned_mins integer := 0;
  v_last_station_label text := null;
  v_summary_json jsonb;
  v_sess public.sessions%rowtype;
  v_fs jsonb;
  v_elem jsonb;
  v_prev_orders jsonb;
  v_ev record;
  v_action_kind text;
begin
  if v_key = '' then
    raise exception 'memberId is required.' using errcode = '22023';
  end if;

  select * into v_member
  from public.wallet_members
  where id::text = v_key or lower(member_id) = lower(v_key)
  limit 1;

  if not found then
    raise exception 'Digital member not found.' using errcode = 'P0002';
  end if;

  select * into v_wallet from public.member_wallets where member_uuid = v_member.id;
  v_member_json := public.rd_wallet_member_to_json(v_member, v_wallet, 7);

  -- Wallet ledger aggregates
  select
    coalesce(sum(amount_inr) filter (where direction = 'CREDIT' and transaction_type in ('OPENING_CREDIT', 'TOP_UP')), 0),
    coalesce(sum(amount_inr) filter (where direction = 'DEBIT' and transaction_type in ('BILL_DEBIT', 'MANUAL_ADJUSTMENT')), 0),
    coalesce(sum(amount_inr) filter (where direction = 'CREDIT' and transaction_type in ('REVERSAL', 'REFUND')), 0)
  into v_topups_inr, v_debits_inr, v_reversals_inr
  from public.wallet_transactions
  where member_uuid = v_member.id;

  select coalesce(jsonb_agg(public.rd_wallet_tx_to_json(t, v_member) order by t.created_at desc, t.id desc), '[]'::jsonb)
  into v_transactions
  from (
    select *
    from public.wallet_transactions
    where member_uuid = v_member.id
    order by created_at desc, id desc
    limit 100
  ) t;

  -- Active (non-voided) POS bills + Voided POS bills
  select
    count(*)::integer,
    count(*) filter (where b.food_subtotal_inr > 0)::integer,
    coalesce(sum(b.total_amount_inr), 0),
    coalesce(sum(b.initial_subtotal_inr + b.extension_subtotal_inr), 0),
    coalesce(sum(b.food_subtotal_inr), 0),
    coalesce(sum(b.cash_paid_total_inr), 0),
    coalesce(sum(b.upi_paid_total_inr), 0),
    coalesce(sum(b.wallet_paid_total_inr), 0),
    coalesce(sum(b.amount_due_inr), 0)
  into
    v_pos_bills_cnt, v_pos_food_bills_cnt, v_pos_total_inr,
    v_pos_setup_inr, v_pos_food_inr, v_pos_cash_inr, v_pos_upi_inr, v_pos_wallet_inr, v_pos_due_inr
  from public.pos_bills b
  where b.wallet_member_uuid = v_member.id
    and b.is_voided = false;

  select coalesce(sum(f.quantity), 0)::integer
  into v_pos_food_units
  from public.pos_bill_food_items f
  join public.pos_bills b on b.id = f.bill_id
  where b.wallet_member_uuid = v_member.id
    and b.is_voided = false;

  select count(*)::integer, coalesce(sum(b.total_amount_inr), 0)
  into v_voided_pos_cnt, v_voided_pos_inr
  from public.pos_bills b
  where b.wallet_member_uuid = v_member.id
    and b.is_voided = true;

  select coalesce(jsonb_agg(public.rd_pos_bill_json(b.id) order by b.created_at desc, b.bill_number desc), '[]'::jsonb)
  into v_pos_bills
  from (
    select id, created_at, bill_number
    from public.pos_bills
    where wallet_member_uuid = v_member.id
      and is_voided = false
    order by created_at desc, bill_number desc
    limit 50
  ) b;

  -- Active (non-voided) Session bills linked via sessions.wallet_member_uuid
  select
    count(*)::integer,
    count(*) filter (where sb.food_subtotal_inr > 0)::integer,
    coalesce(sum(sb.final_total_inr), 0),
    coalesce(sum(sb.gameplay_amount_inr), 0),
    coalesce(sum(sb.food_subtotal_inr), 0)
  into v_sb_cnt, v_sb_food_bills_cnt, v_sb_total_inr, v_sb_gameplay_inr, v_sb_food_inr
  from public.session_bills sb
  join public.sessions s on s.id = sb.session_id
  where sb.is_voided = false
    and s.wallet_member_uuid = v_member.id;

  select coalesce(sum(sbi.quantity), 0)::integer
  into v_sb_food_units
  from public.session_bill_items sbi
  join public.session_bills sb on sb.id = sbi.bill_id
  join public.sessions s on s.id = sb.session_id
  where sb.is_voided = false
    and s.wallet_member_uuid = v_member.id;

  select count(*)::integer, coalesce(sum(sb.final_total_inr), 0)
  into v_voided_sb_cnt, v_voided_sb_inr
  from public.session_bills sb
  join public.sessions s on s.id = sb.session_id
  where sb.is_voided = true
    and s.wallet_member_uuid = v_member.id;

  select coalesce(jsonb_agg(public.rd_session_bill_json(sb.id) order by sb.created_at desc, sb.bill_number desc), '[]'::jsonb)
  into v_session_bills
  from (
    select sb.id, sb.created_at, sb.bill_number
    from public.session_bills sb
    join public.sessions s on s.id = sb.session_id
    where sb.is_voided = false
      and s.wallet_member_uuid = v_member.id
    order by sb.created_at desc, sb.bill_number desc
    limit 50
  ) sb;

  -- Combined Voided Bills Audit (POS + Session Bills)
  select coalesce(jsonb_agg(vb.payload order by vb.sort_ts desc), '[]'::jsonb)
  into v_voided_bills
  from (
    select
      coalesce(pb.voided_at, pb.updated_at) as sort_ts,
      jsonb_build_object('billKind', 'POS_BILL') || public.rd_pos_bill_json(pb.id) as payload
    from public.pos_bills pb
    where pb.wallet_member_uuid = v_member.id and pb.is_voided = true
    union all
    select
      coalesce(sb.voided_at, sb.created_at) as sort_ts,
      jsonb_build_object('billKind', 'SESSION_BILL') || public.rd_session_bill_json(sb.id) as payload
    from public.session_bills sb
    join public.sessions s on s.id = sb.session_id
    where sb.is_voided = true
      and s.wallet_member_uuid = v_member.id
    order by sort_ts desc
    limit 50
  ) vb;

  -- Gaming Session counts + actual interval-merged playing seconds
  select
    count(*)::integer,
    count(*) filter (where status = 'completed')::integer,
    count(*) filter (where status in ('active', 'paused'))::integer,
    coalesce(sum(case when status <> 'cancelled' then coalesce(planned_duration_minutes, 0) else 0 end), 0)::integer
  into v_sessions_cnt, v_completed_cnt, v_active_cnt, v_planned_mins
  from public.sessions
  where wallet_member_uuid = v_member.id;

  select count(*)::integer
  into v_bookings_cnt
  from public.bookings
  where wallet_member_uuid = v_member.id;

  v_actual_secs := public.rd_internal_member_merged_play_seconds(v_member.id, null, v_now);
  v_today_actual_secs := public.rd_internal_member_merged_play_seconds(v_member.id, v_today, v_now);

  -- Canonical Itemized Food Ledger (POS bills + Billed session items + Unbilled sessions + Standalone non-cancelled bookings)
  select coalesce(jsonb_agg(item_obj order by ts desc), '[]'::jsonb)
  into v_food_items
  from (
    -- A. Active POS bill food items
    select
      b.created_at as ts,
      jsonb_build_object(
        'sourceKind', 'POS_BILL',
        'sourceId', b.id::text,
        'sourceLabel', b.bill_number,
        'businessDate', b.business_date::text,
        'stationName', null,
        'foodItemId', f.food_item_id,
        'foodName', f.food_name_snapshot,
        'categoryName', f.category_label_snapshot,
        'itemType', f.item_type_snapshot,
        'sourceType', 'POS_COUNTER',
        'bookingQuantity', 0,
        'sessionQuantity', f.quantity,
        'quantity', f.quantity,
        'unitPriceInr', f.unit_price_snapshot_inr,
        'lineTotalInr', f.line_total_inr,
        'isBilled', true,
        'isPendingPrice', false,
        'timestampIso', b.created_at
      ) as item_obj
    from public.pos_bill_food_items f
    join public.pos_bills b on b.id = f.bill_id
    where b.wallet_member_uuid = v_member.id
      and b.is_voided = false

    union all

    -- B. Billed Session food items (non-voided session_bills)
    select
      sb.created_at as ts,
      jsonb_build_object(
        'sourceKind', 'SESSION_BILL',
        'sourceId', sb.id::text,
        'sourceLabel', sb.bill_number,
        'sessionId', sb.session_id,
        'bookingId', sb.booking_id,
        'businessDate', sb.business_date::text,
        'stationName', sb.setup_name_snapshot,
        'foodItemId', sbi.food_item_id,
        'foodName', sbi.food_name_snapshot,
        'categoryName', sbi.category_label_snapshot,
        'itemType', sbi.item_type_snapshot,
        'sourceType', sbi.source_type_snapshot,
        'bookingQuantity', sbi.booking_quantity,
        'sessionQuantity', sbi.session_quantity,
        'quantity', sbi.quantity,
        'unitPriceInr', sbi.unit_price_snapshot_inr,
        'lineTotalInr', sbi.line_total_inr,
        'isBilled', true,
        'isPendingPrice', false,
        'timestampIso', sb.created_at
      ) as item_obj
    from public.session_bill_items sbi
    join public.session_bills sb on sb.id = sbi.bill_id
    join public.sessions s on s.id = sb.session_id
    where sb.is_voided = false
      and s.wallet_member_uuid = v_member.id
  ) billed_rows;

  -- Append unbilled session food (sessions without active session_bill and not cancelled)
  for v_sess in
    select s.*
    from public.sessions s
    where s.wallet_member_uuid = v_member.id
      and s.status <> 'cancelled'
      and not exists (
        select 1 from public.session_bills sb
        where sb.session_id = s.id and sb.is_voided = false
      )
    order by s.created_at desc
  loop
    v_fs := public.rd_internal_session_food_snapshot(v_sess);
    if coalesce((v_fs->>'foodUnitsCount')::integer, 0) > 0 then
      v_pending_food_orders_cnt := v_pending_food_orders_cnt + 1;
      v_pending_food_units := v_pending_food_units + coalesce((v_fs->>'foodUnitsCount')::integer, 0);
      v_pending_food_inr := v_pending_food_inr + coalesce((v_fs->>'foodAmountInr')::integer, 0);
      if coalesce((v_fs->>'isPendingPrice')::boolean, false) then
        v_pending_price_cnt := v_pending_price_cnt + 1;
      end if;

      for v_elem in select value from jsonb_array_elements(coalesce(v_fs->'foodItems', '[]'::jsonb))
      loop
        v_food_items := v_food_items || jsonb_build_array(
          v_elem || jsonb_build_object(
            'businessDate', v_sess.business_date::text,
            'stationName', (select coalesce(st.name, v_sess.station_id) from public.stations st where st.id = v_sess.station_id)
          )
        );
      end loop;
    end if;

    -- Build session food modification timeline across ALL member sessions (billed or unbilled)
  end loop;

  -- Standalone non-cancelled bookings food (never double-counted with sessions or group-claimed bills)
  for v_elem in
    select
      jsonb_build_object(
        'obj', jsonb_build_object(
          'sourceKind', 'BOOKING_PENDING',
          'sourceId', b.id,
          'sourceLabel', coalesce(b.token_display, 'Booking'),
          'bookingId', b.id,
          'businessDate', coalesce(b.business_date, b.scheduled_date)::text,
          'stationName', coalesce(st.name, b.station_id),
          'foodItemId', coalesce(nullif(e->>'itemId', ''), e->>'item_id'),
          'foodName', coalesce(nullif(e->>'name', ''), fi.display_name, coalesce(e->>'itemId', '')),
          'categoryName', coalesce(c.name, 'Food'),
          'itemType', coalesce(fi.item_type, 'FOOD'),
          'sourceType', 'ADVANCE_BOOKING',
          'bookingQuantity', (e->>'quantity')::integer,
          'sessionQuantity', 0,
          'quantity', (e->>'quantity')::integer,
          'unitPriceInr', fi.price_inr,
          'lineTotalInr', case when fi.price_inr is not null then fi.price_inr * (e->>'quantity')::integer else null end,
          'isBilled', false,
          'isPendingPrice', (fi.price_inr is null),
          'timestampIso', b.created_at
        ),
        'qty', (e->>'quantity')::integer,
        'est_inr', coalesce(fi.price_inr * (e->>'quantity')::integer, 0),
        'missing_price', (fi.price_inr is null)
      )
    from public.bookings b
    left join public.stations st on st.id = b.station_id
    cross join lateral jsonb_array_elements(
      case when jsonb_typeof(coalesce(b.food_items, '[]'::jsonb)) = 'array' then b.food_items else '[]'::jsonb end
    ) as e
    left join public.pos_food_items fi
      on lower(fi.id) = lower(btrim(coalesce(e->>'itemId', e->>'item_id', '')))
      or lower(fi.code) = lower(btrim(coalesce(e->>'itemId', e->>'item_id', '')))
    left join public.pos_food_categories c on c.id = fi.category_id
    where b.wallet_member_uuid = v_member.id
      and b.session_id is null
      and b.status <> 'CANCELLED'
      and btrim(coalesce(e->>'quantity', '')) ~ '^[0-9]+$'
      and (e->>'quantity')::integer > 0
      and not (
        b.group_id is not null
        and exists (
          select 1 from public.session_bills sb2
          where sb2.booking_group_id = b.group_id
            and sb2.booking_food_claimed = true
            and sb2.is_voided = false
        )
      )
    order by b.created_at desc
  loop
    v_food_items := v_food_items || jsonb_build_array(v_elem->'obj');
    v_pending_food_units := v_pending_food_units + coalesce((v_elem->>'qty')::integer, 0);
    v_pending_food_inr := v_pending_food_inr + coalesce((v_elem->>'est_inr')::integer, 0);
    if coalesce((v_elem->>'missing_price')::boolean, false) then
      v_pending_price_cnt := v_pending_price_cnt + 1;
    end if;
  end loop;

  select v_pending_food_orders_cnt + count(distinct b.id)::integer
  into v_pending_food_orders_cnt
  from public.bookings b
  where b.wallet_member_uuid = v_member.id
    and b.session_id is null
    and b.status <> 'CANCELLED'
    and jsonb_typeof(coalesce(b.food_items, '[]'::jsonb)) = 'array'
    and jsonb_array_length(b.food_items) > 0
    and not (
      b.group_id is not null
      and exists (
        select 1 from public.session_bills sb2
        where sb2.booking_group_id = b.group_id
          and sb2.booking_food_claimed = true
          and sb2.is_voided = false
      )
    );

  -- Food Order Modification Log across ALL member sessions
  for v_sess in
    select s.*
    from public.sessions s
    where s.wallet_member_uuid = v_member.id
    order by s.created_at asc
  loop
    v_prev_orders := '[]'::jsonb;
    for v_ev in
      select e.*, st.name as station_name
      from public.session_food_order_events e
      left join public.stations st on st.id = v_sess.station_id
      where e.session_id = v_sess.id
      order by e.created_at asc, e.id asc
    loop
      if v_ev.save_mode = 'ADD' then
        v_action_kind := 'ADDED';
      elsif jsonb_array_length(coalesce(v_ev.resulting_orders, '[]'::jsonb)) = 0
            and jsonb_array_length(coalesce(v_prev_orders, '[]'::jsonb)) > 0 then
        v_action_kind := 'REMOVED';
      elsif jsonb_array_length(coalesce(v_prev_orders, '[]'::jsonb)) = 0 then
        v_action_kind := 'CREATED';
      else
        v_action_kind := 'REPLACED';
      end if;

      v_food_events := v_food_events || jsonb_build_array(
        jsonb_build_object(
          'id', v_ev.id::text,
          'sessionId', v_ev.session_id,
          'stationName', coalesce(v_ev.station_name, v_sess.station_id),
          'tokenDisplay', v_sess.token_display,
          'saveMode', v_ev.save_mode,
          'actionKind', v_action_kind,
          'submittedItems', coalesce(v_ev.submitted_items, '[]'::jsonb),
          'resultingOrders', coalesce(v_ev.resulting_orders, '[]'::jsonb),
          'actorUid', v_ev.actor_uid,
          'createdAtIso', v_ev.created_at
        )
      );
      v_prev_orders := coalesce(v_ev.resulting_orders, '[]'::jsonb);
    end loop;
  end loop;

  -- Sort foodItems & foodOrderEvents newest first
  select coalesce(jsonb_agg(e order by (e->>'timestampIso')::timestamptz desc), '[]'::jsonb)
  into v_food_items
  from jsonb_array_elements(v_food_items) e;

  -- Sort foodOrderEvents newest first
  select coalesce(jsonb_agg(e order by (e->>'createdAtIso')::timestamptz desc), '[]'::jsonb)
  into v_food_events
  from jsonb_array_elements(v_food_events) e;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', a.id,
      'actionType', a.event_type,
      'actorUid', a.actor_uid,
      'reason', a.reason,
      'beforeState', a.before_state,
      'afterState', a.after_state,
      'createdAt', a.created_at
    )
    order by a.created_at desc, a.id desc
  ), '[]'::jsonb)
  into v_audits
  from (
    select *
    from public.wallet_member_audit
    where member_uuid = v_member.id
    order by created_at desc, id desc
    limit 50
  ) a;

  select coalesce(st.name, s.station_id)
  into v_last_station_label
  from public.sessions s
  left join public.stations st on st.id = s.station_id
  where s.wallet_member_uuid = v_member.id
  order by coalesce(s.actual_start_time, s.start_time, s.created_at) desc
  limit 1;

  v_history_res := public.rd_get_wallet_member_history(v_member.id::text, 50, 0, 'ALL', 'all');

  v_summary_json := jsonb_build_object(
    'walletBalanceInr', coalesce((v_member_json->>'walletBalanceInr')::bigint, 0),
    'totalTopupsInr', v_topups_inr,
    'totalWalletDebitsInr', v_debits_inr,
    'totalWalletReversalsInr', v_reversals_inr,
    'netWalletDebitsInr', greatest(0, v_debits_inr - v_reversals_inr),
    'totalCashPaidInr', v_pos_cash_inr,
    'totalUpiPaidInr', v_pos_upi_inr,
    'totalWalletPaidOnBillsInr', v_pos_wallet_inr,
    'totalDueOnBillsInr', v_pos_due_inr,
    'posBilledRevenueInr', v_pos_total_inr,
    'posSetupBilledInr', v_pos_setup_inr,
    'posFoodBilledInr', v_pos_food_inr,
    'sessionBilledRevenueInr', v_sb_total_inr,
    'sessionGameplayBilledInr', v_sb_gameplay_inr,
    'sessionGameplayInr', v_sb_gameplay_inr,
    'sessionFoodBilledInr', v_sb_food_inr,
    'totalBilledRevenueInr', (v_pos_total_inr + v_sb_total_inr),
    'billedFoodAmountInr', (v_pos_food_inr + v_sb_food_inr),
    'pendingFoodAmountInr', v_pending_food_inr,
    'foodSpentInr', (v_pos_food_inr + v_sb_food_inr),
    'billedFoodUnitsTotal', (v_pos_food_units + v_sb_food_units),
    'pendingFoodUnitsTotal', v_pending_food_units,
    'pendingFoodOrdersCount', v_pending_food_orders_cnt,
    'pendingFoodPriceCount', v_pending_price_cnt,
    'foodOrdersCount', (v_pos_food_bills_cnt + v_sb_food_bills_cnt + v_pending_food_orders_cnt),
    'posBillsCount', v_pos_bills_cnt,
    'sessionBillsCount', v_sb_cnt,
    'voidedPosBillsCount', v_voided_pos_cnt,
    'voidedPosAmountInr', v_voided_pos_inr,
    'voidedSessionBillsCount', v_voided_sb_cnt,
    'voidedSessionAmountInr', v_voided_sb_inr,
    'sessionsCount', v_sessions_cnt,
    'completedSessionsCount', v_completed_cnt,
    'activeSessionsCount', v_active_cnt,
    'bookingsCount', v_bookings_cnt,
    'lastStationLabel', v_last_station_label,
    'actualPlaySecondsTotal', v_actual_secs,
    'todayActualPlaySeconds', v_today_actual_secs,
    'plannedGameMinutesTotal', v_planned_mins,
    'gameMinutesTotal', round(v_actual_secs::numeric / 60.0)::integer,
    'todayGameMinutes', round(v_today_actual_secs::numeric / 60.0)::integer
  );

  return jsonb_build_object(
    'ok', true,
    'member', v_member_json,
    'summary', v_summary_json,
    'linkedActivity', v_summary_json,
    'bills', v_pos_bills,
    'sessionBills', v_session_bills,
    'voidedBills', v_voided_bills,
    'foodItems', v_food_items,
    'foodOrderEvents', v_food_events,
    'transactions', v_transactions,
    'historyItems', coalesce(v_history_res->'items', '[]'::jsonb),
    'history', coalesce(v_history_res->'items', '[]'::jsonb),
    'audits', v_audits
  );
end;
$$;

revoke all on function public.rd_get_wallet_member_profile(text) from public, anon;
grant execute on function public.rd_get_wallet_member_profile(text) to authenticated, service_role;

notify pgrst, 'reload schema';

commit;
