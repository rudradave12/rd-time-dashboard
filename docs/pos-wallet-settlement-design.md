# Technical Design — Atomic Wallet-to-POS Bill Settlement

**Status:** DESIGN ONLY — DO NOT APPLY until full compatibility against live production DDL is verified.

## 1. Current Production Schema Constraints (Verified from Local Schema `20261211161500_rd_pos_billing_schema.sql`)

### `public.pos_bills`
- `id uuid PRIMARY KEY`
- `bill_number text NOT NULL UNIQUE CHECK (bill_number ~ '^RD-[0-9]{5,}$')`
- `cash_paid_total_inr integer NOT NULL DEFAULT 0 CHECK (>= 0)`
- `upi_paid_total_inr integer NOT NULL DEFAULT 0 CHECK (>= 0)`
- `total_received_inr integer NOT NULL CHECK (> 0)`
- `payment_mode text NOT NULL CHECK (payment_mode IN ('FULL_CASH', 'FULL_UPI', 'PARTIAL_CASH_UPI'))`
- `CHECK (total_received_inr = cash_paid_total_inr + upi_paid_total_inr)`
- `CHECK (total_received_inr = total_amount_inr)`
- `mutation_id text UNIQUE`

### `public.pos_bill_payments`
- `method text NOT NULL CHECK (method IN ('CASH', 'UPI'))`
- `amount_inr integer NOT NULL CHECK (amount_inr <> 0)`
- `entry_type text NOT NULL DEFAULT 'INITIAL' CHECK (entry_type IN ('INITIAL', 'CORRECTION_ADJUSTMENT'))`
- `UNIQUE (mutation_id, method)`

## 2. Proposed Additive Migration Plan (Zero Destruction, Preserves Existing Bill Identity)

1. **Extend `public.pos_bills`:**
   - Add `wallet_member_uuid uuid NULL REFERENCES public.wallet_members(id) ON DELETE RESTRICT`
   - Add `wallet_paid_total_inr bigint NOT NULL DEFAULT 0 CHECK (wallet_paid_total_inr >= 0)`
   - Replace `payment_mode` CHECK constraint with:
     `IN ('FULL_CASH', 'FULL_UPI', 'PARTIAL_CASH_UPI', 'FULL_WALLET', 'PARTIAL_WALLET')`
   - Replace `total_received_inr` CHECK constraint with:
     `total_received_inr = cash_paid_total_inr + upi_paid_total_inr + wallet_paid_total_inr`
   - Add consistency CHECK:
     - `FULL_WALLET`: `wallet_paid_total_inr = total_amount_inr`, `cash = 0`, `upi = 0`, `wallet_member_uuid IS NOT NULL`
     - `PARTIAL_WALLET`: `wallet_paid_total_inr > 0`, `cash + upi > 0`, `wallet + cash + upi = total_amount_inr`, `wallet_member_uuid IS NOT NULL`
     - Existing Cash/UPI modes continue unchanged with `wallet_paid_total_inr = 0`

2. **Extend `public.pos_bill_payments`:**
   - Replace `method` CHECK constraint with `IN ('CASH', 'UPI', 'WALLET')`
   - Add `wallet_transaction_id uuid NULL REFERENCES public.wallet_transactions(id) ON DELETE RESTRICT`
   - Keep `UNIQUE (mutation_id, method)` so no bill mutation can emit two `WALLET` rows.

3. **Add `wallet_transactions` uniqueness guard:**
   - Enforce `UNIQUE (pos_bill_id)` partial index on `tx_type = 'POS_BILL_DEBIT' AND status = 'COMPLETED'` (or unique idempotency key `'pos_bill:' || mutation_id`) so one POS bill can never debit a wallet twice.

## 3. Atomic RPC Execution Flow (`rd_pos_create_bill_with_wallet` or extended `rd_pos_create_bill`)

Inside a single PostgreSQL transaction:
1. Call `public.rd_pos_require_staff()`.
2. Check `pos_bills.mutation_id` (and `pos_mutation_receipts`) for exact idempotent replay — return original bill & wallet tx without debiting again; reject conflicting payload fingerprint with `23505`.
3. Validate pricing server-side from catalog (never trust client subtotal).
4. If `wallet_paid_total_inr > 0`:
   - Validate `wallet_member_uuid` exists, status is `ACTIVE` (not `BLOCKED`, `EXPIRED`, `ARCHIVED`).
   - Lock `public.member_wallets` row **`FOR UPDATE`**.
   - Assert `balance_inr >= wallet_paid_total_inr` (strictly non-negative).
   - Decrement `member_wallets.balance_inr`.
   - Insert one `public.wallet_transactions` row (`direction='DEBIT'`, `tx_type='POS_BILL_DEBIT'`, `idempotency_key='pos_bill:' || p_mutation_id`).
5. Insert `public.pos_bills` preserving existing `RD-XXXXX` bill number sequence.
6. Insert `public.pos_bill_items` and `public.pos_bill_payments` (`CASH`, `UPI`, `WALLET` linked to `wallet_transaction_id`).
7. Insert `public.wallet_member_audit` row referencing `bill_id` & `bill_number`.
8. Any failure rolls back the entire transaction — zero orphaned debits or unpaid bills.

## 4. Reversals & Corrections
- Never delete wallet-paid bills without an explicit compensating `REFUND_CREDIT` row in `wallet_transactions` referencing the original `wallet_transaction_id` inside the same locked transaction.
- Bill corrections changing the wallet portion must record signed `CORRECTION_ADJUSTMENT` rows in `pos_bill_payments` paired with matching append-only `wallet_transactions` adjustments.

## 5. Receivables & Partial Settlement Proposal (`PAID` / `PARTIALLY_PAID` / `UNPAID`)
To keep wallet balance and bill outstanding amounts strictly separate (never creating negative wallet balances or hiding unpaid bills):

- Add to `public.pos_bills`:
  - `payment_status text NOT NULL DEFAULT 'PAID' CHECK (payment_status IN ('PAID', 'PARTIALLY_PAID', 'UNPAID'))`
  - `amount_due_inr bigint NOT NULL DEFAULT 0 CHECK (amount_due_inr >= 0)`
  - Invariant: `total_received_inr + amount_due_inr = total_amount_inr`
  - `PAID`: `amount_due_inr = 0 AND total_received_inr = total_amount_inr`
  - `PARTIALLY_PAID`: `total_received_inr > 0 AND amount_due_inr > 0`
  - `UNPAID`: `total_received_inr = 0 AND amount_due_inr = total_amount_inr`
- New additive allocation/collection RPCs:
  - `rd_pos_create_bill`: accepts `p_wallet_amount_inr`, `p_cash_amount_inr`, `p_upi_amount_inr`, `p_mutation_id`. Locks `member_wallets FOR UPDATE`; rejects if `p_wallet_amount_inr > balance_inr`. Returns exact shortfall when insufficient (`"Wallet balance is insufficient. ₹X available; ₹Y remaining. Collect the balance using Cash or UPI."`).
  - `rd_pos_correct_bill`: records signed `CORRECTION_ADJUSTMENT` entries in `pos_bill_payments` and paired append-only `REFUND_CREDIT` / `ADJUSTMENT_DEBIT` rows in `wallet_transactions` without mutating historical ledger rows.
  - `rd_pos_resolve_payment_split`: atomically collects an outstanding `amount_due_inr` using `CASH`, `UPI`, or bounded `WALLET` (`<= locked balance_inr`), inserts allocation rows, appends `pos_bill_audit`, and transitions `payment_status` to `PARTIALLY_PAID` or `PAID`.
- Accounting & collection report separation:
  - **Cash/UPI Collections**: only actual `CASH` and `UPI` received (including Cash/UPI wallet top-ups reported separately under `Wallet Top-ups Collected`, never double-counted as gaming sales).
  - **Gaming / Food Sales**: `pos_bills.total_amount_inr` regardless of tender; wallet debits are tender settlements, never new revenue.
  - **Receivables**: sum of `pos_bills.amount_due_inr` for `PARTIALLY_PAID` / `UNPAID` bills.
- Duplicate protection: `UNIQUE (mutation_id, method)` on `pos_bill_payments`, partial unique index on `wallet_transactions(pos_bill_id)` for completed `POS_BILL_DEBIT`, and idempotency keys `'pos_bill:' || mutation_id` / `'pos_resolve:' || mutation_id`.

## 6. Rollout Gate
- Keep `Wallet + Split` visibly disabled on live POS (`walletEnabled={isWalletPaymentEnabled}` in `PosBillBuilder.tsx`) until this migration is reviewed against live production DDL, tested with concurrent race-condition tests, and applied.
- Do NOT bypass existing `pos_bills` constraints (`payment_status = 'PAID'`, `total_received_inr = total_amount_inr`, `CASH`/`UPI` only) before migration approval.

