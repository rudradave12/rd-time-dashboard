# Digital Members Migration Validation Report (`20261225180000`)

**Validated Engine:** PostgreSQL `17.12` (local isolated instance on Unix socket `/tmp/pg17/sock:55432`, production host blocklist verified)  
**Harness:** `scripts/test-digital-wallet-repair-pg17.mjs`

---

## 1. Faithful Production-Schema Baseline Construction

Before applying `20261225180000_rd_wallet_status_expiry_deduct_and_opening.sql`, the disposable database instantiated:
- POS & operational schema (`20260914170000` through `20261219100000`) + RBAC & schema usage hardening (`20261225060001` through `20261225153010`).
- Exact live Digital Wallet tables and constraints prior to `20261225180000`:
  - `wallet_members`: `membership_status CHECK (membership_status IN ('ACTIVE', 'BLOCKED', 'ARCHIVED'))`, no `expired_at`.
  - `member_wallets`: no `expired_locked_amount_inr` / `expired_locked_at`.
  - `wallet_transactions`: canonical columns (`transaction_type`, `resulting_balance_inr`, `source_type`, `source_id`, no `tx_type`/`balance_after_inr`/`status`/`request_fingerprint`), CHECK (`OPENING_CREDIT`, `TOP_UP`, `BILL_DEBIT`, `REFUND`, `REVERSAL`, `MANUAL_ADJUSTMENT`), and `uq_wallet_manual_upi_reference`.
  - `wallet_member_audit`: canonical columns (`event_type`, `before_state`, `after_state`, `reason`, no `action_type`/`metadata`/`idempotency_key`).
- Pre-seeded historical rows covering `ACTIVE`, `BLOCKED`, `ARCHIVED` members, all 6 live `transaction_type` values, historical `'HIST-UTR-001'` UPI reference, and historical `wallet_member_audit` records.

---

## 2. Executed Checks & Observed Results

**Scope Distinction:** All checks below reflect **local validation** after the final edit to `20261225180000_rd_wallet_status_expiry_deduct_and_opening.sql` (`SHA-256: a7ea45f99de13beb5d7e8b37b4ba3ac5756ad969d2df7a9fb99327673798a868`); **zero DDL/DML changes were applied to production**.

### A. PostgreSQL `17.12` Faithful Schema & Concurrency Suite (`12/12` PASSED)

| # | Test Scenario | Result |
|---|---|---|
| 1 | Reconciled schema preserves all historical `wallet_transactions` (all 6 types) & `wallet_member_audit` rows verbatim; zero `tx_type`/`balance_after_inr` columns | PASS |
| 2 | `anon` denied (`42501`) on all 13 wallet RPCs; `authenticated` denied (`42501`) on `rd_process_due_wallet_expiries` | PASS |
| 3 | Zero-balance registration (0 tx rows) & ₹500 opening-balance registration (`OPENING_CREDIT` / `REGISTRATION`); full 8-input SHA-256 `registration_fingerprint` validated across whitespace/case-equivalent replay, replay invariance after later profile/avatar edits, `avatarUrl`-only registration, and explicit `23505` conflict rejection on each of all 8 individual normalized inputs | PASS |
| 4 | Cash & UPI `TOP_UP` / `MANUAL_TOP_UP`, repeated `NULL` UPI references allowed, case/whitespace collision with historical `'HIST-UTR-001'` blocked (`23505` via `uq_wallet_manual_upi_reference`) | PASS |
| 5 | `BILL_DEBIT` across `SESSION`, `POS_BILL`, `FOOD_ORDER`; over-deduction rejected (`22023`, zero negative balance) | PASS |
| 6 | `BLOCK` before expiry preserves ₹400 & restores cleanly; `BLOCK` past expiry exposes ₹0 spendable, batch sweeps ₹400 into `EXPIRY_FORFEITURE` while keeping `BLOCKED` status separation, blocks direct renewal (`42501`), and `RESTORE` transitions to `EXPIRED` at ₹0 | PASS |
| 7 | `rd_reactivate_wallet_member` enforces DB-level `idempotency_key` replay (single `expires_at` extension & 1 audit row), rejects missing key (`22023`) & mismatched key reuse (`23505`), and preserves `expired_locked_amount_inr` at ₹0 spendable | PASS |
| 8 | Bounded `rd_process_due_wallet_expiries(2)` sweeps 4 due accounts cleanly in 2+2 batches (preserving unexpired #5 & expiring ₹0 member without creating a forfeiture transaction), and repeat sweep returns `0` processed | PASS |
| 9 | **True async multi-connection concurrency (5 barrier-synchronized PG races):** parallel ₹400+₹400 debit vs ₹500 balance (1 wins, 1 fails `22023`, balance ₹100); parallel +₹300 top-up & −₹50 deduction (exact ₹350, 0 lost updates); parallel distinct-idempotency UPI top-ups with identical UTR (1 wins, 1 fails `23505`); concurrent expiry batch worker vs late overdue deduction (0 deadlocks, deduction blocked `42501`, ₹550 locked once); parallel renewal retries with same idempotency key (single extension & audit) | PASS |
| 10 | Profile, overview, search (`rd_search_wallet_members`), phone lookup (`rd_lookup_wallet_phone_matches`), and archive/restore JSON payloads verified across historical + new rows | PASS |
| 11 | Forward replay of staged `20261226010000`, `20261226020000`, and `20261226030000` succeeds (`ON_ERROR_STOP=1`); `rd_pos_create_bill_with_wallet` (`PARTIAL_WALLET`) + `rd_get_wallet_member_profile` interoperate cleanly across linked POS bills | PASS |
| 12 | Simulated `pg_cron` schema (`cron.job`, `cron.schedule`, `cron.unschedule`) removes pre-existing duplicate `'rd_wallet_expiry_sweep'` rows, creates exactly 1 named job (`'*/5 * * * *'`, `SELECT public.rd_process_due_wallet_expiries(100);`) idempotently across repeat runs, executes cleanly as `postgres` with empty JWT claims to lock overdue ₹250 balance, and rejects spoofed `authenticated` JWT claims (`42501`) and `anon` (`42501`) | PASS |

### B. Application, Migration Static Checks & Build Verification

- `node scripts/run-ts-unit-tests.mjs`: **283 / 283 passed** across 5 suites.
- `DATABASE_PATH=/tmp/rd-dw-test.db npm test`: **30 / 30 passed**.
- `node scripts/test-pos-db-migrations.mjs`: **7 / 7 passed**.
- `node scripts/test-digital-wallet-migration.mjs`: **PASS** across all 6 Digital Wallet migrations.
- `npm run build:legacy`, `npm run build`, and `node scripts/security-audit-gate.mjs` (`94` files in `client/dist`): **PASS (0 violations)**.
