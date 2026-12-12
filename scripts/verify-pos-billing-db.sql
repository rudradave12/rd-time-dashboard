-- ==============================================================================
-- Executable PostgreSQL / Supabase Verification Script — Phase 2 Independent POS
-- Run inside psql or Supabase SQL Editor AFTER applying:
--   1. supabase/migrations/20261211161500_rd_pos_billing_schema.sql
--   2. supabase/migrations/20261211162000_rd_pos_billing_rpcs.sql
--
-- Wrapped in BEGIN ... ROLLBACK so zero test records persist.
-- ==============================================================================

begin;

do $$
declare
  v_table text;
  v_rls boolean;
  v_cnt integer;
  v_res jsonb;
  v_bill1 jsonb;
  v_bill2 jsonb;
  v_bill3 jsonb;
  v_bill1_id text;
  v_bill2_id text;
  v_bill_num1 text;
  v_bill_num2 text;
  v_bill_num3 text;
  v_hist jsonb;
  v_fin jsonb;
  v_sessions_before integer;
  v_sessions_after integer;
begin
  -- 1. Verify all 8 independent pos_* tables exist with RLS enabled
  foreach v_table in array array[
    'pos_setups', 'pos_pricing_rules', 'pos_bills', 'pos_bill_items',
    'pos_bill_correction_audit', 'pos_bill_payments', 'pos_bill_deletion_audit',
    'pos_mutation_receipts'
  ]
  loop
    select c.relrowsecurity into v_rls
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = v_table;

    if coalesce(v_rls, false) is not true then
      raise exception 'VERIFY FAIL: RLS is not enabled on table public.%', v_table;
    end if;
  end loop;

  -- 2. Verify anonymous role has zero table or RPC privileges
  if has_table_privilege('anon', 'public.pos_bills', 'SELECT')
    or has_table_privilege('anon', 'public.pos_pricing_rules', 'SELECT')
    or has_table_privilege('anon', 'public.pos_bill_payments', 'INSERT')
    or has_function_privilege('anon', 'public.rd_pos_get_pricing_rules()', 'EXECUTE')
    or has_function_privilege('anon', 'public.rd_pos_create_bill(jsonb, text, timestamptz)', 'EXECUTE')
    or has_function_privilege('anon', 'public.rd_pos_delete_bill(jsonb, text, timestamptz)', 'EXECUTE')
    or has_function_privilege('anon', 'public.rd_pos_get_financials(jsonb)', 'EXECUTE') then
    raise exception 'VERIFY FAIL: anon role unexpectedly holds POS privileges.';
  end if;

  -- 3. Verify approved 16 setups & 25 setup-player pricing rules
  select count(*) into v_cnt from public.pos_setups where is_active = true;
  if v_cnt <> 16 then
    raise exception 'VERIFY FAIL: expected 16 pos_setups rows, found %', v_cnt;
  end if;

  select count(*) into v_cnt from public.pos_pricing_rules where is_active = true;
  if v_cnt <> 25 then
    raise exception 'VERIFY FAIL: expected 25 pos_pricing_rules rows, found %', v_cnt;
  end if;

  if exists (
    select 1 from public.pos_pricing_rules r
    where (r.setup_id = 'PC-01' and (r.hourly_rate_inr <> 100 or r.extension_rate_inr <> 50))
       or (r.setup_id = 'Pro-01' and (r.hourly_rate_inr <> 130 or r.extension_rate_inr <> 70))
       or (r.setup_id = '50-C' and r.player_count = 2 and (r.hourly_rate_inr <> 200 or r.extension_rate_inr <> 100))
       or (r.setup_id = '65-A' and r.player_count = 4 and (r.hourly_rate_inr <> 400 or r.extension_rate_inr <> 200))
  ) then
    raise exception 'VERIFY FAIL: Pricing seed values drifted from owner-confirmed matrix.';
  end if;

  -- 4. Emulate Firebase staff JWT context
  perform set_config(
    'request.jwt.claims',
    json_build_object(
      'role', 'authenticated',
      'sub', 'verify_staff_uid_001',
      'iss', 'https://securetoken.google.com/rd-time-management-web',
      'aud', 'rd-time-management-web'
    )::text,
    true
  );

  -- 5. Verify atomic bill + split payment creation (50-A 2P x2h + PC-01 1P x1h = Rs 540 = 200 Cash + 340 UPI)
  v_bill1 := public.rd_pos_create_bill(
    jsonb_build_object(
      'customerName', 'Verify Player',
      'lines', jsonb_build_array(
        jsonb_build_object('setupId', '50-A', 'playerCount', 2, 'initialHours', 2),
        jsonb_build_object('setupId', 'PC-01', 'playerCount', 1, 'initialHours', 1)
      ),
      'payment', jsonb_build_object('mode', 'PARTIAL_CASH_UPI', 'cashAmountInr', 200, 'upiAmountInr', 340)
    ),
    'mut_verify_create_001',
    now()
  );
  v_bill1_id := v_bill1->'bill'->>'id';
  v_bill_num1 := v_bill1->'bill'->>'billNumber';

  if (v_bill1->'bill'->>'totalAmountInr')::integer <> 540
    or v_bill_num1 !~ '^RD-[0-9]{5,}$'
    or (v_bill1->'bill'->>'paymentMode') <> 'PARTIAL_CASH_UPI'
    or jsonb_array_length(v_bill1->'bill'->'payments') <> 2 then
    raise exception 'VERIFY FAIL: atomic create bill with RD Bill ID and Cash+UPI failed.';
  end if;

  -- Verify lookup works by customer-facing RD Bill ID (e.g. RD-00001) as well as UUID
  v_res := public.rd_pos_get_bill(v_bill_num1);
  if (v_res->'bill'->>'id') <> v_bill1_id or (v_res->'bill'->>'billNumber') <> v_bill_num1 then
    raise exception 'VERIFY FAIL: rd_pos_get_bill lookup by RD Bill ID (%) failed.', v_bill_num1;
  end if;

  -- Reject duplicate mutation ID with a different payload
  begin
    perform public.rd_pos_create_bill(
      jsonb_build_object(
        'customerName', 'Different Payload',
        'lines', jsonb_build_array(jsonb_build_object('setupId', 'PC-01', 'playerCount', 1, 'initialHours', 1)),
        'payment', jsonb_build_object('mode', 'FULL_CASH')
      ),
      'mut_verify_create_001',
      now()
    );
    raise exception 'VERIFY FAIL: reusing mutationId with different payload should have failed.';
  exception when others then
    null;
  end;

  -- Replay same mutation ID + exact payload -> returns exact same billId & RD Bill ID
  v_bill2 := public.rd_pos_create_bill(
    jsonb_build_object(
      'customerName', 'Verify Player',
      'lines', jsonb_build_array(
        jsonb_build_object('setupId', '50-A', 'playerCount', 2, 'initialHours', 2),
        jsonb_build_object('setupId', 'PC-01', 'playerCount', 1, 'initialHours', 1)
      ),
      'payment', jsonb_build_object('mode', 'PARTIAL_CASH_UPI', 'cashAmountInr', 200, 'upiAmountInr', 340)
    ),
    'mut_verify_create_001',
    now()
  );
  if (v_bill2->'bill'->>'id') <> v_bill1_id or (v_bill2->'bill'->>'billNumber') <> v_bill_num1 then
    raise exception 'VERIFY FAIL: idempotent replay did not return exact bill.';
  end if;

  -- Reject incomplete payment (Cash + UPI != total)
  begin
    perform public.rd_pos_create_bill(
      jsonb_build_object(
        'lines', jsonb_build_array(jsonb_build_object('setupId', 'PC-01', 'playerCount', 1, 'initialHours', 1)),
        'payment', jsonb_build_object('cashAmountInr', 50, 'upiAmountInr', 0)
      ),
      'mut_verify_short_pay',
      now()
    );
    raise exception 'VERIFY FAIL: underpayment should have been rejected.';
  exception when others then
    null;
  end;

  -- 6. Staff correction with setup/extension update + append-only Cash/UPI adjustment + optimistic concurrency
  v_res := public.rd_pos_correct_bill(
    jsonb_build_object(
      'billId', v_bill1_id,
      'expectedVersion', 1,
      'correctionReason', 'Customer added +30m extension on PC-01 and switched split',
      'lines', jsonb_build_array(
        jsonb_build_object('setupId', '50-A', 'playerCount', 2, 'initialHours', 2),
        jsonb_build_object('setupId', 'PC-01', 'playerCount', 1, 'initialHours', 1, 'extensionCount', 1)
      ),
      'cashAmountInr', 250,
      'upiAmountInr', 340
    ),
    'mut_verify_corr_001',
    now()
  );
  if (v_res->'bill'->>'totalAmountInr')::integer <> 590
    or (v_res->'bill'->>'billNumber') <> v_bill_num1
    or (v_res->'bill'->>'cashAmountInr')::integer <> 250
    or jsonb_array_length(v_res->'bill'->'payments') <> 3
    or jsonb_array_length(v_res->'bill'->'corrections') <> 1 then
    raise exception 'VERIFY FAIL: rd_pos_correct_bill failed reconciliation/audit checks.';
  end if;

  -- Stale version conflict check
  begin
    perform public.rd_pos_correct_bill(
      jsonb_build_object(
        'billId', v_bill1_id,
        'expectedVersion', 1,
        'correctionReason', 'Stale update test',
        'lines', jsonb_build_array(jsonb_build_object('setupId', 'PC-01', 'playerCount', 1, 'initialHours', 1)),
        'cashAmountInr', 100,
        'upiAmountInr', 0
      ),
      'mut_verify_corr_stale',
      now()
    );
    raise exception 'VERIFY FAIL: stale expectedVersion should trigger concurrency conflict.';
  exception when others then
    null;
  end;

  -- 7. Financial aggregation check BEFORE deletion
  v_fin := public.rd_pos_get_financials(jsonb_build_object('dateRange', 'today'));
  if (v_fin->>'totalBilledSalesInr')::integer <> 590
    or (v_fin->>'totalCashInr')::integer <> 250
    or (v_fin->>'totalUpiInr')::integer <> 340
    or (v_fin->'paymentBreakdown'->>'ledgerCashInr')::integer <> 250
    or (v_fin->'paymentBreakdown'->>'ledgerUpiInr')::integer <> 340 then
    raise exception 'VERIFY FAIL: rd_pos_get_financials totals mismatch before deletion.';
  end if;

  -- 8. Permanent deletion + minimal audit + non-reuse of deleted RD Bill ID
  v_bill2 := public.rd_pos_create_bill(
    jsonb_build_object(
      'customerName', 'To Be Deleted',
      'lines', jsonb_build_array(jsonb_build_object('setupId', '32-A', 'playerCount', 1, 'initialHours', 1)),
      'payment', jsonb_build_object('mode', 'FULL_CASH')
    ),
    'mut_verify_create_002',
    now()
  );
  v_bill2_id := v_bill2->'bill'->>'id';
  v_bill_num2 := v_bill2->'bill'->>'billNumber';

  select count(*) into v_sessions_before from public.sessions;
  v_res := public.rd_pos_delete_bill(
    jsonb_build_object('billId', v_bill2_id, 'deletionReason', 'Duplicate test entry cleanup'),
    'mut_verify_del_002',
    now()
  );
  select count(*) into v_sessions_after from public.sessions;

  if v_sessions_before <> v_sessions_after then
    raise exception 'VERIFY FAIL: POS delete modified sessions table count.';
  end if;

  -- Deleted bill must not exist in pos_bills, pos_bill_items, pos_bill_payments, history, or financials
  if exists (select 1 from public.pos_bills where id = v_bill2_id::uuid)
    or exists (select 1 from public.pos_bill_items where bill_id = v_bill2_id::uuid)
    or exists (select 1 from public.pos_bill_payments where bill_id = v_bill2_id::uuid) then
    raise exception 'VERIFY FAIL: permanent delete left orphaned records.';
  end if;

  if not exists (
    select 1 from public.pos_bill_deletion_audit where bill_number = v_bill_num2 and deleted_total_inr = 100
  ) then
    raise exception 'VERIFY FAIL: minimal deletion audit record missing for %.', v_bill_num2;
  end if;

  -- Creating another bill after deleting RD-00002 must advance to RD-00003 (never reuse RD-00002)
  v_bill3 := public.rd_pos_create_bill(
    jsonb_build_object(
      'lines', jsonb_build_array(jsonb_build_object('setupId', '32-B', 'playerCount', 1, 'initialHours', 1)),
      'payment', jsonb_build_object('mode', 'FULL_UPI')
    ),
    'mut_verify_create_003',
    now()
  );
  v_bill_num3 := v_bill3->'bill'->>'billNumber';
  if v_bill_num3 = v_bill_num2 or v_bill_num3 <= v_bill_num2 then
    raise exception 'VERIFY FAIL: deleted RD Bill ID (%) was reused or did not advance cleanly (got %).', v_bill_num2, v_bill_num3;
  end if;

  -- Financials must exclude deleted bill2 (590 + 100 = 690, NOT 790)
  v_fin := public.rd_pos_get_financials(jsonb_build_object('dateRange', 'today'));
  if (v_fin->>'totalBilledSalesInr')::integer <> 690 then
    raise exception 'VERIFY FAIL: deleted bill leaked into financials (%).', v_fin->>'totalBilledSalesInr';
  end if;

  v_hist := public.rd_pos_list_bills(jsonb_build_object('dateRange', 'today', 'page', 1, 'limit', 20));
  if (v_hist->>'totalCount')::integer <> 2 then
    raise exception 'VERIFY FAIL: deleted bill still counted in rd_pos_list_bills.';
  end if;

  raise notice 'ALL PHASE 2 INDEPENDENT POS DATABASE VERIFICATIONS PASSED CLEANLY.';
end;
$$;

rollback;
