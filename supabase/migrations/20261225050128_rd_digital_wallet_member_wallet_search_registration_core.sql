-- ==============================================================================
-- Migration: 20261225050128_rd_digital_wallet_member_wallet_search_registration_core.sql
-- STATUS: ALREADY APPLIED REMOTELY ON rd-time-webapp (dlswlqfmxmcbqtdzsfjf).
-- DO NOT REAPPLY TO PRODUCTION.
--
-- Reproducible clean-database migration reconstructing the live Digital Wallet
-- core schema, sequences, private avatar bucket policies, forced RLS, and
-- staff-only RPCs (`rd_get_wallet_home_overview`, `rd_search_wallet_members`,
-- `rd_register_wallet_member`) using Firebase staff verification
-- (`public.rd_pos_require_staff()`).
--
-- Note: Exact live remote DDL could not be dumped from this workspace container
-- (no Supabase CLI / psql / DB credentials). Before pushing any future
-- migration to production, reconcile local vs remote migration history.
-- ==============================================================================

begin;

create extension if not exists pgcrypto;

-- ==============================================================================
-- 1. Sequences (Server-Generated Member ID & Card Theme Rotation)
-- ==============================================================================

create sequence if not exists public.rd_wallet_member_id_seq start with 1 increment by 1 no cycle;
create sequence if not exists public.rd_wallet_card_theme_seq start with 0 minvalue 0 increment by 1 no cycle;

-- ==============================================================================
-- 2. Tables (Immutable UUID Keys, Multi-Card Per Mobile Allowed)
-- ==============================================================================

create table if not exists public.wallet_members (
  id uuid primary key default gen_random_uuid(),
  member_id text not null unique check (length(btrim(member_id)) between 3 and 32),
  full_name text not null check (length(btrim(full_name)) between 2 and 120),
  normalized_full_name text not null,
  gamer_tag text check (gamer_tag is null or length(btrim(gamer_tag)) <= 64),
  normalized_gamer_tag text,
  mobile_number text not null check (length(regexp_replace(mobile_number, '[^0-9]', '', 'g')) between 10 and 15),
  normalized_mobile_number text not null,
  email text check (email is null or length(btrim(email)) <= 160),
  avatar_source text not null default 'INITIALS'
    check (avatar_source in ('UPLOAD', 'LIBRARY', 'INITIALS')),
  avatar_storage_path text
    check (avatar_storage_path is null or avatar_storage_path !~ '\.\.' and avatar_storage_path !~ '^(blob|data|javascript|vbscript):'),
  avatar_library_key text,
  card_theme text not null default 'lavender'
    check (card_theme in ('lavender', 'sage', 'soft_rose', 'powder_blue', 'warm_pearl', 'muted_apricot', 'deep_plum', 'soft_mint')),
  membership_status text not null default 'ACTIVE'
    check (membership_status in ('ACTIVE', 'EXPIRED', 'BLOCKED', 'ARCHIVED')),
  membership_start_at timestamptz not null default now(),
  expires_at timestamptz not null,
  registration_idempotency_key text unique,
  created_by text not null,
  updated_by text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists wallet_members_norm_name_idx
  on public.wallet_members (normalized_full_name text_pattern_ops);
create index if not exists wallet_members_norm_gamer_idx
  on public.wallet_members (normalized_gamer_tag text_pattern_ops)
  where normalized_gamer_tag is not null;
create index if not exists wallet_members_norm_mobile_idx
  on public.wallet_members (normalized_mobile_number);
create index if not exists wallet_members_status_expiry_idx
  on public.wallet_members (membership_status, expires_at asc);

create table if not exists public.member_wallets (
  id uuid primary key default gen_random_uuid(),
  member_uuid uuid not null unique references public.wallet_members(id) on delete restrict,
  balance_inr bigint not null default 0 check (balance_inr >= 0),
  wallet_status text not null default 'ACTIVE'
    check (wallet_status in ('ACTIVE', 'FROZEN', 'CLOSED')),
  currency text not null default 'INR' check (currency = 'INR'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.wallet_transactions (
  id uuid primary key default gen_random_uuid(),
  wallet_id uuid not null references public.member_wallets(id) on delete restrict,
  member_uuid uuid not null references public.wallet_members(id) on delete restrict,
  direction text not null check (direction in ('CREDIT', 'DEBIT')),
  tx_type text not null check (length(btrim(tx_type)) between 2 and 48),
  status text not null default 'COMPLETED' check (status in ('COMPLETED', 'PENDING', 'FAILED', 'REVERSED')),
  amount_inr bigint not null check (amount_inr > 0),
  previous_balance_inr bigint not null check (previous_balance_inr >= 0),
  balance_after_inr bigint not null check (balance_after_inr >= 0),
  payment_method text check (payment_method is null or payment_method in ('CASH', 'UPI', 'WALLET', 'ADJUSTMENT')),
  payment_reference text,
  idempotency_key text not null unique,
  notes text,
  actor_uid text not null,
  created_at timestamptz not null default now()
);

create index if not exists wallet_transactions_member_created_idx
  on public.wallet_transactions (member_uuid, created_at desc);
create index if not exists wallet_transactions_created_idx
  on public.wallet_transactions (created_at desc);

create table if not exists public.wallet_member_audit (
  id uuid primary key default gen_random_uuid(),
  member_uuid uuid not null references public.wallet_members(id) on delete restrict,
  action_type text not null,
  previous_status text,
  new_status text,
  validity_months integer,
  reason text,
  metadata jsonb not null default '{}'::jsonb,
  actor_uid text not null,
  created_at timestamptz not null default now()
);

create index if not exists wallet_member_audit_member_idx
  on public.wallet_member_audit (member_uuid, created_at desc);

-- ==============================================================================
-- 3. Forced RLS & Zero Direct Client Table Access
-- ==============================================================================

alter table public.wallet_members enable row level security;
alter table public.wallet_members force row level security;
alter table public.member_wallets enable row level security;
alter table public.member_wallets force row level security;
alter table public.wallet_transactions enable row level security;
alter table public.wallet_transactions force row level security;
alter table public.wallet_member_audit enable row level security;
alter table public.wallet_member_audit force row level security;

revoke all on public.wallet_members from public, anon, authenticated;
revoke all on public.member_wallets from public, anon, authenticated;
revoke all on public.wallet_transactions from public, anon, authenticated;
revoke all on public.wallet_member_audit from public, anon, authenticated;

revoke all on sequence public.rd_wallet_member_id_seq from public, anon, authenticated;
revoke all on sequence public.rd_wallet_card_theme_seq from public, anon, authenticated;

-- ==============================================================================
-- 4. Private Storage Bucket `rd-member-avatars` (5 MB max, JPEG/PNG/WebP)
-- ==============================================================================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'rd-member-avatars',
  'rd-member-avatars',
  false,
  5242880,
  array['image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do update
set
  public = false,
  file_size_limit = 5242880,
  allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp'];

drop policy if exists rd_member_avatars_staff_select on storage.objects;
create policy rd_member_avatars_staff_select
  on storage.objects for select to authenticated
  using (bucket_id = 'rd-member-avatars' and public.is_rd_firebase_staff());

drop policy if exists rd_member_avatars_staff_insert on storage.objects;
create policy rd_member_avatars_staff_insert
  on storage.objects for insert to authenticated
  with check (bucket_id = 'rd-member-avatars' and public.is_rd_firebase_staff());

drop policy if exists rd_member_avatars_staff_update on storage.objects;
create policy rd_member_avatars_staff_update
  on storage.objects for update to authenticated
  using (bucket_id = 'rd-member-avatars' and public.is_rd_firebase_staff())
  with check (bucket_id = 'rd-member-avatars' and public.is_rd_firebase_staff());

drop policy if exists rd_member_avatars_staff_delete on storage.objects;
create policy rd_member_avatars_staff_delete
  on storage.objects for delete to authenticated
  using (bucket_id = 'rd-member-avatars' and public.is_rd_firebase_staff());

-- ==============================================================================
-- 5. Internal Helper: Serialize Member JSON Card Consistently
-- ==============================================================================

create or replace function public.rd_wallet_member_to_json(
  p_member public.wallet_members,
  p_wallet public.member_wallets,
  p_expiring_days integer default 7
)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
    'id', p_member.id,
    'memberUuid', p_member.id,
    'memberId', p_member.member_id,
    'fullName', p_member.full_name,
    'gamerTag', p_member.gamer_tag,
    'mobileNumber', p_member.mobile_number,
    'email', p_member.email,
    'avatarSource', p_member.avatar_source,
    'avatarPath', p_member.avatar_storage_path,
    'avatarLibraryKey', p_member.avatar_library_key,
    'cardTheme', p_member.card_theme,
    'membershipStatus',
      case
        when p_member.membership_status in ('BLOCKED', 'ARCHIVED') then p_member.membership_status
        when p_member.expires_at < now() then 'EXPIRED'
        when p_member.expires_at <= now() + make_interval(days => greatest(1, least(60, coalesce(p_expiring_days, 7)))) then 'EXPIRING_SOON'
        else 'ACTIVE'
      end,
    'storedStatus', p_member.membership_status,
    'walletBalanceInr', coalesce(p_wallet.balance_inr, 0),
    'walletStatus', coalesce(p_wallet.wallet_status, 'ACTIVE'),
    'membershipStartAt', p_member.membership_start_at,
    'expiresAt', p_member.expires_at,
    'createdAt', p_member.created_at,
    'updatedAt', greatest(p_member.updated_at, coalesce(p_wallet.updated_at, p_member.updated_at))
  );
$$;

revoke all on function public.rd_wallet_member_to_json(public.wallet_members, public.member_wallets, integer) from public, anon, authenticated;

-- ==============================================================================
-- 6. RPC: rd_get_wallet_home_overview(integer, integer, integer)
-- ==============================================================================

create or replace function public.rd_get_wallet_home_overview(
  p_member_limit integer default 8,
  p_transaction_limit integer default 8,
  p_expiring_days integer default 7
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_member_limit integer := greatest(1, least(100, coalesce(p_member_limit, 8)));
  v_tx_limit integer := greatest(1, least(100, coalesce(p_transaction_limit, 8)));
  v_expiring_days integer := greatest(1, least(60, coalesce(p_expiring_days, 7)));
  v_summary jsonb;
  v_members jsonb;
  v_transactions jsonb;
begin
  perform public.rd_pos_require_staff();

  select jsonb_build_object(
    'walletPoolInr', coalesce(sum(w.balance_inr) filter (
      where w.wallet_status = 'ACTIVE' and m.membership_status in ('ACTIVE', 'EXPIRED')
    ), 0),
    'registeredCount', count(*),
    'activeCount', count(*) filter (
      where m.membership_status = 'ACTIVE' and m.expires_at > now() + make_interval(days => v_expiring_days)
    ),
    'expiringSoonCount', count(*) filter (
      where m.membership_status = 'ACTIVE' and m.expires_at >= now() and m.expires_at <= now() + make_interval(days => v_expiring_days)
    ),
    'expiredCount', count(*) filter (
      where m.membership_status = 'EXPIRED' or (m.membership_status = 'ACTIVE' and m.expires_at < now())
    ),
    'archivedCount', count(*) filter (where m.membership_status = 'ARCHIVED'),
    'blockedCount', count(*) filter (where m.membership_status = 'BLOCKED')
  )
  into v_summary
  from public.wallet_members m
  join public.member_wallets w on w.member_uuid = m.id;

  select coalesce(jsonb_agg(card order by sort_ts desc), '[]'::jsonb)
  into v_members
  from (
    select
      public.rd_wallet_member_to_json(m, w, v_expiring_days) as card,
      m.created_at as sort_ts
    from public.wallet_members m
    join public.member_wallets w on w.member_uuid = m.id
    order by m.created_at desc
    limit v_member_limit
  ) sub;

  select coalesce(jsonb_agg(tx_row order by tx_ts desc), '[]'::jsonb)
  into v_transactions
  from (
    select
      jsonb_build_object(
        'id', t.id,
        'memberUuid', t.member_uuid,
        'memberId', m.member_id,
        'memberName', m.full_name,
        'avatarSource', m.avatar_source,
        'avatarPath', m.avatar_storage_path,
        'avatarLibraryKey', m.avatar_library_key,
        'direction', t.direction,
        'txType', t.tx_type,
        'status', t.status,
        'amountInr', t.amount_inr,
        'previousBalanceInr', t.previous_balance_inr,
        'balanceAfterInr', t.balance_after_inr,
        'paymentMethod', t.payment_method,
        'paymentReference', t.payment_reference,
        'notes', t.notes,
        'createdAt', t.created_at
      ) as tx_row,
      t.created_at as tx_ts
    from public.wallet_transactions t
    join public.wallet_members m on m.id = t.member_uuid
    order by t.created_at desc
    limit v_tx_limit
  ) tx_sub;

  return jsonb_build_object(
    'ok', true,
    'summary', v_summary,
    'members', v_members,
    'transactions', v_transactions,
    'generatedAt', now()
  );
end;
$$;

-- ==============================================================================
-- 7. RPC: rd_search_wallet_members(text, integer, integer)
-- ==============================================================================

create or replace function public.rd_search_wallet_members(
  p_query text default '',
  p_limit integer default 20,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_raw text := btrim(coalesce(p_query, ''));
  v_norm_text text := lower(regexp_replace(v_raw, '^@+', ''));
  v_norm_digits text := regexp_replace(v_raw, '[^0-9]', '', 'g');
  v_limit integer := greatest(1, least(100, coalesce(p_limit, 20)));
  v_offset integer := greatest(0, coalesce(p_offset, 0));
  v_total bigint;
  v_results jsonb;
begin
  perform public.rd_pos_require_staff();

  with matched as (
    select
      m,
      w,
      (select count(*)::integer from public.wallet_members sib where sib.normalized_mobile_number = m.normalized_mobile_number) as shared_count
    from public.wallet_members m
    join public.member_wallets w on w.member_uuid = m.id
    where v_norm_text = ''
       or m.normalized_full_name like '%' || v_norm_text || '%'
       or coalesce(m.normalized_gamer_tag, '') like '%' || v_norm_text || '%'
       or lower(m.member_id) like '%' || v_norm_text || '%'
       or (v_norm_digits <> '' and m.normalized_mobile_number like '%' || v_norm_digits || '%')
  )
  select count(*) into v_total from matched;

  with matched as (
    select
      m,
      w,
      (select count(*)::integer from public.wallet_members sib where sib.normalized_mobile_number = m.normalized_mobile_number) as shared_count
    from public.wallet_members m
    join public.member_wallets w on w.member_uuid = m.id
    where v_norm_text = ''
       or m.normalized_full_name like '%' || v_norm_text || '%'
       or coalesce(m.normalized_gamer_tag, '') like '%' || v_norm_text || '%'
       or lower(m.member_id) like '%' || v_norm_text || '%'
       or (v_norm_digits <> '' and m.normalized_mobile_number like '%' || v_norm_digits || '%')
    order by m.created_at desc, m.member_id asc
    limit v_limit
    offset v_offset
  )
  select coalesce(
    jsonb_agg(
      public.rd_wallet_member_to_json(m, w, 7)
      || jsonb_build_object('sharedPhoneCardCount', shared_count)
    ),
    '[]'::jsonb
  )
  into v_results
  from matched;

  return jsonb_build_object(
    'ok', true,
    'query', v_raw,
    'total', v_total,
    'limit', v_limit,
    'offset', v_offset,
    'results', v_results
  );
end;
$$;

-- ==============================================================================
-- 8. RPC: rd_register_wallet_member(jsonb, text)
-- Always initializes wallet balance at INR 0 (no unverified opening balance).
-- ==============================================================================

create or replace function public.rd_register_wallet_member(
  p_payload jsonb,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor text := public.rd_pos_require_staff();
  v_idem text := btrim(coalesce(p_idempotency_key, ''));
  v_full_name text := btrim(coalesce(p_payload->>'fullName', ''));
  v_mobile text := regexp_replace(coalesce(p_payload->>'mobileNumber', ''), '[^0-9]', '', 'g');
  v_gamer_tag text := nullif(btrim(regexp_replace(coalesce(p_payload->>'gamerTag', ''), '^@+', '')), '');
  v_email text := nullif(btrim(coalesce(p_payload->>'email', '')), '');
  v_duration_text text := nullif(btrim(coalesce(p_payload->>'membershipDurationMonths', '')), '');
  v_duration integer;
  v_avatar_source text := upper(coalesce(nullif(btrim(p_payload->>'avatarSource'), ''), 'INITIALS'));
  v_avatar_path text := nullif(btrim(coalesce(p_payload->>'avatarPath', '')), '');
  v_avatar_lib_key text := nullif(btrim(coalesce(p_payload->>'avatarLibraryKey', '')), '');
  v_themes text[] := array['lavender','sage','soft_rose','powder_blue','warm_pearl','muted_apricot','deep_plum','soft_mint'];
  v_theme text;
  v_member_code text;
  v_member public.wallet_members;
  v_wallet public.member_wallets;
begin
  if v_idem = '' then
    raise exception 'Idempotency key is required.' using errcode = '22023';
  end if;

  select * into v_member
  from public.wallet_members
  where registration_idempotency_key = v_idem;

  if found then
    select * into v_wallet from public.member_wallets where member_uuid = v_member.id;
    return jsonb_build_object(
      'ok', true,
      'replayed', true,
      'member', public.rd_wallet_member_to_json(v_member, v_wallet, 7),
      'walletId', v_wallet.id
    );
  end if;

  if length(v_full_name) < 2 then
    raise exception 'Full name must be at least 2 characters.' using errcode = '22023';
  end if;
  if length(v_mobile) < 10 or length(v_mobile) > 15 then
    raise exception 'A valid mobile number (10-15 digits) is required.' using errcode = '22023';
  end if;
  if v_duration_text is null or v_duration_text !~ '^[0-9]+$' then
    raise exception 'Membership duration must be 1, 3, 6, or 12 months.' using errcode = '22023';
  end if;
  v_duration := v_duration_text::integer;
  if v_duration not in (1, 3, 6, 12) then
    raise exception 'Membership duration must be 1, 3, 6, or 12 months.' using errcode = '22023';
  end if;
  if v_avatar_source not in ('UPLOAD', 'LIBRARY', 'INITIALS') then
    raise exception 'Invalid avatar source.' using errcode = '22023';
  end if;
  if v_avatar_path is not null and (v_avatar_path ~ '\.\.' or v_avatar_path ~ '^(blob|data|javascript|vbscript):') then
    raise exception 'Invalid avatar storage path.' using errcode = '22023';
  end if;

  v_member_code := 'RD-' || lpad(nextval('public.rd_wallet_member_id_seq')::text, 6, '0');
  v_theme := v_themes[(nextval('public.rd_wallet_card_theme_seq') % array_length(v_themes, 1)) + 1];

  insert into public.wallet_members (
    member_id, full_name, normalized_full_name,
    gamer_tag, normalized_gamer_tag,
    mobile_number, normalized_mobile_number,
    email, avatar_source, avatar_storage_path, avatar_library_key,
    card_theme, membership_status, membership_start_at, expires_at,
    registration_idempotency_key, created_by, updated_by
  )
  values (
    v_member_code, v_full_name, lower(v_full_name),
    v_gamer_tag, case when v_gamer_tag is null then null else lower(v_gamer_tag) end,
    v_mobile, v_mobile,
    v_email, v_avatar_source,
    case when v_avatar_source = 'UPLOAD' then v_avatar_path else null end,
    case when v_avatar_source = 'LIBRARY' then v_avatar_lib_key else null end,
    v_theme, 'ACTIVE', now(), now() + make_interval(months => v_duration),
    v_idem, v_actor, v_actor
  )
  returning * into v_member;

  insert into public.member_wallets (member_uuid, balance_inr, wallet_status)
  values (v_member.id, 0, 'ACTIVE')
  returning * into v_wallet;

  insert into public.wallet_member_audit (
    member_uuid, action_type, new_status, validity_months, reason, actor_uid
  )
  values (
    v_member.id, 'MEMBER_CREATED', 'ACTIVE', v_duration, 'Staff registration (₹0 initial balance)', v_actor
  );

  return jsonb_build_object(
    'ok', true,
    'replayed', false,
    'member', public.rd_wallet_member_to_json(v_member, v_wallet, 7),
    'walletId', v_wallet.id
  );
end;
$$;

-- Least-privilege RPC grants
revoke all on function public.rd_get_wallet_home_overview(integer, integer, integer) from public, anon;
grant execute on function public.rd_get_wallet_home_overview(integer, integer, integer) to authenticated, service_role;

revoke all on function public.rd_search_wallet_members(text, integer, integer) from public, anon;
grant execute on function public.rd_search_wallet_members(text, integer, integer) to authenticated, service_role;

revoke all on function public.rd_register_wallet_member(jsonb, text) from public, anon;
grant execute on function public.rd_register_wallet_member(jsonb, text) to authenticated, service_role;

commit;
