-- ==============================================================================
-- Migration: 20261225050219_rd_wallet_registration_null_duration_validation.sql
-- STATUS: ALREADY APPLIED REMOTELY ON rd-time-webapp (dlswlqfmxmcbqtdzsfjf).
-- DO NOT REAPPLY TO PRODUCTION.
--
-- Reproducible clean-database patch hardening NULL/non-numeric
-- `membershipDurationMonths` validation in `public.rd_register_wallet_member`
-- while preserving ₹0 opening balance enforcement.
-- ==============================================================================

begin;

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

  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Registration payload must be a JSON object.' using errcode = '22023';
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

  -- Explicit NULL / empty / non-integer duration rejection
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

revoke all on function public.rd_register_wallet_member(jsonb, text) from public, anon;
grant execute on function public.rd_register_wallet_member(jsonb, text) to authenticated, service_role;

commit;
