# Digital Member Expiry State Machine, Batch Worker & Ledger Taxonomy Design

**Migration:** `supabase/migrations/20261225180000_rd_wallet_status_expiry_deduct_and_opening.sql`

---

## 1. Canonical Wallet Transaction Taxonomy

All writes use canonical columns (`transaction_type`, `direction`, `amount_inr`, `previous_balance_inr`, `resulting_balance_inr`, `source_type`, `source_id`, `payment_method`, `payment_reference`, `idempotency_key`, `actor_uid`, `notes`).

| Flow | `transaction_type` | `direction` | `source_type` | `source_id` | `payment_method` | Notes |
|---|---|---|---|---|---|---|
| Registration with opening balance | `OPENING_CREDIT` | `CREDIT` | `REGISTRATION` | `<member_uuid>` | `CASH` \| `UPI` | Zero row inserted when opening balance = ₹0 |
| Manual cash top-up | `TOP_UP` | `CREDIT` | `MANUAL_TOP_UP` | `NULL` | `CASH` | Refreshed balance > 0 required |
| Manual UPI top-up | `TOP_UP` | `CREDIT` | `MANUAL_TOP_UP` | `NULL` | `UPI` | Enforces `uq_wallet_manual_upi_reference` when `payment_reference` is non-empty |
| Session bill deduction | `BILL_DEBIT` | `DEBIT` | `SESSION` | `NULL` (or session ref) | `WALLET` | UI/JSON maps to `SESSION_OPEN_DEBIT` / `Session Bill Payment` |
| POS bill deduction (direct / split) | `BILL_DEBIT` | `DEBIT` | `POS_BILL` \| `POS_DUE_SETTLEMENT` | `<bill_uuid>` \| `NULL` | `WALLET` | UI/JSON maps to `POS_BILL_DEBIT` / `POS Bill Payment` |
| Food / cafe deduction | `BILL_DEBIT` | `DEBIT` | `FOOD_ORDER` | `NULL` | `WALLET` | UI/JSON maps to `POS_BILL_DEBIT` / `POS Bill Payment` |
| Membership expiry forfeiture | `EXPIRY_FORFEITURE` | `DEBIT` | `MEMBERSHIP_EXPIRY` | `<member_uuid>` | `ADJUSTMENT` | Inserted once per expiry cycle when `balance_inr > 0`; idempotency key includes member UUID + UTC `expires_at` microsecond stamp |
| Historical rows preserved | `REFUND`, `REVERSAL`, `MANUAL_ADJUSTMENT` | `CREDIT` \| `DEBIT` | Preserved verbatim | Preserved verbatim | Preserved verbatim | Untouched by migration |

Extending the live `transaction_type` CHECK constraint only with `'EXPIRY_FORFEITURE'` keeps existing reporting/POS split queries (`20261226020000`) intact while preventing expiry balance zero-outs from looking like spent purchases (`BILL_DEBIT`).

---

## 2. Membership Lifecycle & Blocked-After-Expiry Loophole Closure

```
ACTIVE (expires_at > now)
  ├── BLOCK   ──▶ BLOCKED (unexpired: balance retained in member_wallets, wallet_status='FROZEN', excluded from spendable pool)
  │                 ├── RESTORE (before expires_at) ──▶ ACTIVE (original balance intact)
  │                 └── expires_at passes ────────────▶ BLOCKED + expired_locked (serializer shows walletBalanceInr=0 immediately;
  │                                                      worker posts EXPIRY_FORFEITURE -> balance_inr=0 while keeping BLOCKED hold)
  │                                                       └── RESTORE ──▶ EXPIRED (balance remains ₹0)
  ├── EXPIRE / expires_at passes ──▶ EXPIRED (worker/staff locks balance_inr -> 0 via EXPIRY_FORFEITURE, wallet_status='FROZEN')
  │                                     └── Renew (`rd_reactivate_wallet_member`) ──▶ ACTIVE at ₹0 (`expired_locked_amount_inr` preserved)
  └── ARCHIVE ──▶ ARCHIVED (wallet_status='CLOSED'; if past expires_at & balance > 0, remaining balance locked via EXPIRY_FORFEITURE)
```

**Why Blocked-After-Expiry Cannot Recover Funds:**
1. `rd_wallet_member_to_json` returns `walletBalanceInr = 0` and rolls any un-swept `balance_inr` into `expiredLockedAmountInr` whenever `membership_status = 'EXPIRED'` OR `expires_at <= now()` — closing the window even before the batch expiry sweep executes.
2. `rd_wallet_apply_expiry_if_due` locks `wallet_members` -> `member_wallets`, sweeps `BLOCKED` and `ARCHIVED` rows past `expires_at` with `EXPIRY_FORFEITURE`, keeps `BLOCKED` status separation intact until staff clears the hold, and forces subsequent `RESTORE` past `expires_at` into `EXPIRED` at ₹0.
3. Direct renewal of a `BLOCKED` member is rejected (`42501`); renewing after clearing to `EXPIRED` activates a fresh period at ₹0 without restoring `expired_locked_amount_inr`.

---

## 3. Bounded Batch Expiry Worker, `pg_cron` Schedule & Lock Ordering

- **Worker RPC:** `public.rd_process_due_wallet_expiries(p_batch_limit integer DEFAULT 100)` (`SECURITY DEFINER`, `search_path = ''`, execute granted strictly to `service_role`, never `anon` or `authenticated`). Runtime guard accepts either `request.jwt.claims->>'role' = 'service_role'` OR an empty-JWT database scheduler worker session (`coalesce(role, '') = '' AND session_user IN ('postgres', 'supabase_admin', 'supabase_auth_admin')`).
- **Built-In Idempotent `pg_cron` Schedule:** The migration safely enables `pg_cron` when available in `pg_available_extensions`, unschedules any pre-existing `'rd_wallet_expiry_sweep'` rows by `jobid` (or job name) to prevent duplicate jobs, and schedules `'rd_wallet_expiry_sweep'` on cron expression `'*/5 * * * *'` executing `SELECT public.rd_process_due_wallet_expiries(100);` (bounded batch size `100`, every 5 minutes). In minimal test environments lacking `pg_cron` binaries, the block emits a controlled `NOTICE` without aborting migration replay.
- **Batching & Non-Blocking Concurrency:** Scans due rows (`ACTIVE`, `EXPIRED` with residual balance/active wallet, `BLOCKED` past `expires_at`, `ARCHIVED` past `expires_at` with positive balance) ordered by `expires_at ASC, id ASC`, limited to `GREATEST(1, LEAST(500, p_batch_limit))`, locking rows with `FOR UPDATE OF m, w SKIP LOCKED`.
- **Canonical Lock Ordering:** Every mutating RPC (`rd_wallet_record_topup`, `rd_deduct_wallet_member`, `rd_update_wallet_member_status`, `rd_reactivate_wallet_member`, `rd_wallet_apply_expiry_if_due`, `rd_process_due_wallet_expiries`) acquires locks in strict canonical order:
  1. `pg_advisory_xact_lock(...)` on idempotency key (where applicable)
  2. `public.wallet_members` (`FOR UPDATE`)
  3. `public.member_wallets` (`FOR UPDATE`)
  This eliminates AB-BA deadlocks between concurrent top-ups, deductions, status updates, renewals, and expiry sweeps.
- **Database-Enforced Renewal Idempotency:** `rd_reactivate_wallet_member` stores `idempotency_key` on `wallet_member_audit` backed by unique partial index `wallet_member_audit_idempotency_key_idx`, returning `replayed: true` on identical retries (without extending `expires_at` twice) and raising `23505` on key reuse with different `validityMonths` or member.

---

## 4. Deterministic Registration Idempotency Fingerprint

`public.rd_register_wallet_member(p_payload jsonb, p_idempotency_key text)` computes a canonical SHA-256 hex digest (`wallet_members.registration_fingerprint`) across all 8 normalized registration inputs:
1. `fullName`: trimmed, collapsed internal whitespace, lowercased
2. `mobileNumber`: digits-only stripped string
3. `gamerTag`: optional leading `@` stripped, trimmed, lowercased (`''` when absent)
4. `email`: trimmed, lowercased (`''` when absent)
5. `membershipDurationMonths`: integer validity (`1`, `3`, `6`, or `12`)
6. Avatar reference: canonical `(avatarSource, avatarPath, avatarLibraryKey)` tuple resolved from either explicit `avatarSource`/`avatarPath`/`avatarLibraryKey` or `avatarUrl` via `rd_wallet_resolve_avatar_ref`
7. `openingBalanceInr`: whole rupee integer `0..50000`
8. `openingPaymentMethod`: uppercased normalized method (`'CASH'`/`'UPI'`, defaulting to `'CASH'` when `openingBalanceInr > 0` else `'NONE'`)

Because `registration_fingerprint` is stored immutably at creation time (rather than comparing against mutable profile columns), safe retries with the same `idempotency_key` and same payload continue returning `replayed: true` even after subsequent profile/avatar edits or renewals, while reusing the same `idempotency_key` with any differing normalized field raises SQLSTATE `23505`. Atomic creation of `wallet_members`, `member_wallets`, and conditional `OPENING_CREDIT` (`wallet_transactions`) is preserved inside the same transaction.
