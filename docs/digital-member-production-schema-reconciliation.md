# Digital Members Production Schema Reconciliation (`20261225180000`)

**Target Project:** `rd-time-webapp` (`dlswlqfmxmcbqtdzsfjf`, PostgreSQL `17.6.1.166`)  
**Target Migration:** `supabase/migrations/20261225180000_rd_wallet_status_expiry_deduct_and_opening.sql`  
**Original Checksum (Deprecated):** `9ef326dc95ee34a82298601cb42fc6a7f463948ce01a63b25ee8b2b35ed2befb`  
**Prior Reconciled Baseline:** `2fe43c9ef1703089e3e052335e236549651138dddfde969dd1c4db774fa55f28`  
**Current Checksum:** `a7ea45f99de13beb5d7e8b37b4ba3ac5756ad969d2df7a9fb99327673798a868`  
**Status:** Local validation PASSED against PostgreSQL `17.12`; **NOT applied or deployed to production** (`dlswlqfmxmcbqtdzsfjf`).

---

## 1. Column-by-Column Diff & Schema Reconciliation

### `public.wallet_transactions`

| Area | Original Draft (`9ef326dc`) | Live Production Schema | Reconciled `20261225180000` |
|---|---|---|---|
| Type column | `tx_type` | `transaction_type` | Uses `transaction_type` exclusively |
| Resulting balance | `balance_after_inr` | `resulting_balance_inr` | Uses `resulting_balance_inr` exclusively |
| Status column | `status` | *(Does not exist)* | Removed; API JSON serializer emits `'COMPLETED'` for frontend compatibility without adding redundant column |
| Fingerprint column | `request_fingerprint` | *(Does not exist)* | Removed from `wallet_transactions` (uses immutable `wallet_members.registration_fingerprint` for registration + canonical column equality for tx idempotency) |
| Source provenance | *(Ignored)* | `source_type`, `source_id` | Explicitly populated (`REGISTRATION`, `MANUAL_TOP_UP`, `SESSION`, `POS_BILL`, `FOOD_ORDER`, `MEMBERSHIP_EXPIRY`) |
| `transaction_type` CHECK | Inserted incompatible values (`TOPUP_CASH`, `TOPUP_UPI`, `POS_BILL_DEBIT`, `SESSION_OPEN_DEBIT`) | `('OPENING_CREDIT', 'TOP_UP', 'BILL_DEBIT', 'REFUND', 'REVERSAL', 'MANUAL_ADJUSTMENT')` | Pre-validates all existing rows, preserves all 6 historical types, and extends CHECK only with `'EXPIRY_FORFEITURE'` |
| Manual UPI ref uniqueness | Redundant `wallet_transactions_unique_upi_topup_ref_idx` referencing `tx_type`/`status` | `uq_wallet_manual_upi_reference` (`payment_method = 'UPI' AND source_type = 'MANUAL_TOP_UP' AND payment_reference IS NOT NULL AND btrim(payment_reference) <> ''`) | Enforces `uq_wallet_manual_upi_reference` directly and catches SQLSTATE `23505` inside `rd_wallet_record_topup` |

### `public.wallet_member_audit`

| Area | Original Draft (`9ef326dc`) | Live Production Schema | Reconciled `20261225180000` |
|---|---|---|---|
| Event key | `action_type` | `event_type` | Writes `event_type` (`MEMBER_CREATED`, `WALLET_TOPUP`, `WALLET_DEDUCTION`, `MEMBER_STATUS_CHANGED`, `CARD_REPLACED`, `BALANCE_EXPIRED_LOCKED`, `MEMBERSHIP_EXPIRED`, `MEMBER_REACTIVATED`, `MEMBER_PROFILE_UPDATED`, `MEMBER_AVATAR_UPDATED`) |
| State snapshots | `previous_status`, `new_status`, `validity_months`, `metadata` | `before_state` (`jsonb`), `after_state` (`jsonb`), `reason` (`text`) | Stores structured `before_state` and `after_state` JSONB snapshots |
| Renewal idempotency | Inspected `metadata->>'idempotencyKey'` without DB unique constraint | No `idempotency_key` column | Adds nullable `idempotency_key text` + partial unique index `wallet_member_audit_idempotency_key_idx` |

### `public.wallet_members` & `public.member_wallets`

| Table | Live Production Schema | Reconciled Additive Changes |
|---|---|---|
| `public.wallet_members` | `membership_status CHECK (membership_status IN ('ACTIVE', 'BLOCKED', 'ARCHIVED'))`; no `expired_at` or `registration_fingerprint` | Adds `expired_at timestamptz` and immutable `registration_fingerprint text`; validates all rows and extends CHECK to `('ACTIVE', 'EXPIRED', 'BLOCKED', 'ARCHIVED')` |
| `public.member_wallets` | `balance_inr >= 0`, `wallet_status IN ('ACTIVE', 'FROZEN', 'CLOSED')` | Adds `expired_locked_amount_inr bigint NOT NULL DEFAULT 0` (`>= 0`) and `expired_locked_at timestamptz`; preserves all live balances |

---

## 2. RPC Fixes, Scheduler Hardening & Dynamic Schema Safety

1. **`public.rd_wallet_tx_to_json(public.wallet_transactions, public.wallet_members)`**:
   Serializes canonical DB fields (`transactionType`, `resultingBalanceInr`, `sourceType`, `sourceId`) alongside UI-compatible derived labels/codes (`txType`, `txLabel`, `balanceAfterInr`, `status`) so both existing TypeScript normalizers and strict production SQL agree without parallel tables or columns.
2. **`public.rd_register_wallet_member(jsonb, text)`**:
   Computes a deterministic SHA-256 fingerprint across all 8 normalized registration inputs (`fullName`, `mobileNumber`, `gamerTag`, `email`, `membershipDurationMonths`, canonical avatar tuple `(avatarSource, avatarPath, avatarLibraryKey)` including `avatarUrl` resolution, `openingBalanceInr`, and `openingPaymentMethod`), stores it immutably on `wallet_members.registration_fingerprint` (and `MEMBER_CREATED` audit), and enforces replay vs `23505` conflict on key reuse.
3. **`public.rd_get_wallet_member_profile(text)`**:
   Reads `wallet_member_audit.event_type`, `before_state`, and `after_state` cleanly and fixes the dynamic `public.sessions` probe to derive Asia/Kolkata activity date from `coalesce(actual_start_time, start_time)` instead of assuming a `business_date` column on `public.sessions`.
4. **Zero Unrequested Privilege Expansion & `pg_cron` Scheduling**:
   Helper functions (`rd_wallet_member_to_json`, `rd_wallet_tx_to_json`, `rd_wallet_resolve_avatar_ref`, `rd_wallet_apply_expiry_if_due`) are revoked from `public`, `anon`, and `authenticated`. Staff RPCs grant `EXECUTE` strictly to `authenticated, service_role` and require `public.rd_pos_require_staff()`. `rd_process_due_wallet_expiries(integer)` is granted strictly to `service_role` (never `anon` or `authenticated`), verifies `request.jwt.claims->>'role' = 'service_role'` OR an empty-JWT database scheduler session (`session_user IN ('postgres', 'supabase_admin', 'supabase_auth_admin')`), and is scheduled idempotently under `pg_cron` as `'rd_wallet_expiry_sweep'` (`*/5 * * * *`, batch `100`, unscheduling any duplicates first).

---

## 3. Client-Side Alignment

Updated `client/src/utils/digitalWalletModel.ts`:
- `parseTxType`: maps canonical `OPENING_CREDIT`, `TOP_UP`, `BILL_DEBIT` (+ `sourceType` and `paymentMethod`), `REFUND`, `REVERSAL`, `MANUAL_ADJUSTMENT`, and `EXPIRY_FORFEITURE` without defaulting `OPENING_CREDIT`/`TOP_UP`/`BILL_DEBIT` to `POS_BILL_DEBIT`.
- `normalizeWalletTxEntry` & `normalizeLiveWalletTopupResult`: accept both `transactionType`/`resultingBalanceInr` and `txType`/`balanceAfterInr`.
- `normalizeWalletMemberProfileResponse`: normalizes `eventType`, `beforeState`, and `afterState` from `wallet_member_audit` entries seamlessly alongside legacy shapes.
