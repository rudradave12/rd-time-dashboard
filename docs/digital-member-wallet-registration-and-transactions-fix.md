# Digital Member Wallet, Registration, Membership Status & Transactions Repair & Recheck Report

**Initial Repair Date:** 2026-12-25  
**Full Recheck Date:** 2026-12-26  
**Scope:** Digital Members module only (`client/src/components/wallet/*`, `client/src/components/views/DigitalWalletHomeView.tsx`, `client/src/hooks/useDigitalWalletHome.ts`, `client/src/services/walletApi.ts`, `client/src/utils/*`, `client/src/styles/digital-wallet-home.css`, `shared/src/types/wallet.ts`, and forward-only migration `supabase/migrations/20261225180000_rd_wallet_status_expiry_deduct_and_opening.sql`).  
**Production Safety:** **NO** changes were applied to production Supabase (`dlswlqfmxmcbqtdzsfjf`), Firebase production data, or existing `20261225153010*` / `20261226*` migrations.

---

## Summary Status Matrix (Verified After Final Edits)

| # | Area | Status | Notes |
|---|------|--------|-------|
| 1 | Prior Repair Disk Integrity Recheck | **PASS** | Verified `swipeGesture.ts`, `walletReceiptFormatter.ts`, `WalletDedicatedNumpadScreen.tsx`, `DigitalWalletMemberTransactionsView.tsx`, `DigitalWalletMemberBillsView.tsx`, `DigitalWalletExpiryTab.tsx`, `walletApi.ts`, `shared/src/types/wallet.ts`, and CSS fixes all remained intact on disk. |
| 2 | Live Production Schema & Missing RPC Gap Discovery | **PASS** | Probed live PostgREST (`dlswlqfmxmcbqtdzsfjf`) read-only: only 4 wallet RPCs exist in production (`rd_get_wallet_home_overview`, `rd_search_wallet_members`, `rd_register_wallet_member`, `rd_wallet_record_topup`). Expanded `20261225180000` to define all remaining 9 RPCs (`404 PGRST202` prevented post-apply). |
| 3 | Member Registration Keypad, Optional Opening Balance & Double-Click Guard | **PASS** | Enabled custom numeric keypad + quick INR chips + Cash/UPI selector in both live and preview modes while keeping ₹0 default optional; added synchronous `submitInFlightRef` guard in `DigitalWalletRegistrationTab.tsx` to stop double-click duplicate submissions before React commits `submitting`. |
| 4 | Add Amount & Deduct Amount Result Screen Cleanup & Optimistic State | **PASS** | Removed standalone `step === 'receipt'` (`Money Added`) full-screen result page; committing returns cleanly to Member Profile with updated balance and compact toast (`dw-profile-feedback`). Added immediate optimistic state updates (`setMemberProfile` + `setLiveOverview`) in `useDigitalWalletHome.ts` for `deductMember`, `reactivateMember`, `updateMemberAvatar`, `updateMemberProfile`, and `updateMemberStatus`. |
| 5 | Swipe Control Drag-Only Gesture Repair | **PASS** | Extracted pure `swipeGesture.ts` (`>= 78%` travel, `>= 48px`, `|dy| <= 0.85 * |dx|`), removed click-triggered `onClick` on `#swipeTrack`, added explicit accessible review button (`dw-numpad-continue-btn`). |
| 6 | Wallet Balance Masking Bug Fix | **PASS** | Replaced broken `'₹••••.••'` string with clean `'₹ ••••'`, hid numeric value from `aria-label` when masked, aligned with eye toggle. |
| 7 | Confirmation Modal Headings, Overlay Z-Index & Expiry Status Controls | **PASS** | Added `.rd-dw-modal-card` and `.rd-dw-modal-title` CSS rules, raised `.rd-dw-modal-backdrop` `z-index` to `1300`, standardized explicit headings (`Confirm Wallet Top-up`, `Confirm Wallet Deduction`, `Confirm Membership Expiration`, `Confirm Membership Block`). Wired `Expired` profile status tab & renamed Settings action to `Expire Membership` -> confirmation modal. |
| 8 | Complete Wallet RPC Alignment (`20261225180000`) & PG SQL Bug Fix | **PASS** | Added `rd_wallet_resolve_avatar_ref`, `rd_get_wallet_member_profile` (with safe `information_schema.columns` probing for optional POS/session links), `rd_update_wallet_member_profile`, `rd_update_wallet_member_avatar`, `rd_lookup_wallet_phone_matches`, `rd_list_wallet_members`, `rd_get_wallet_expiry_queue`, least-privilege `anon`/`public` revokes, and `NOTIFY pgrst, 'reload schema'`. Caught and fixed PostgreSQL window-in-aggregate error (`count(*) over ()` inside `jsonb_agg`) in `rd_lookup_wallet_phone_matches` using a pre-counted CTE. |
| 9 | Permanent Expired-Balance Locking Policy | **PASS** | Added `expired_locked_amount_inr`, `expired_locked_at`, `expired_at`, idempotent `rd_wallet_apply_expiry_if_due` (`EXPIRY_FORFEITURE`), excluded expired/blocked funds from spendable pool, prevented renewal from restoring expired locked funds, kept `BLOCKED` separate from `EXPIRED`. |
| 10 | Optional Transaction & Bill Receipt Printing & Notes Display | **PASS** | Zero auto-printing anywhere; explicit Print icon & Transaction Detail Receipt modal on `DigitalWalletMemberTransactionsView` + `DigitalWalletMemberBillsView`. Updated `normalizeWalletTxEntry` `referenceLabel` fallback (`paymentReference -> referenceLabel -> notes -> null`) so transaction/counter notes render cleanly in details and receipts. |
| 11 | Client Unit Tests (`npx --yes tsx --test`) | **PASS** | 38/38 Digital Wallet unit assertions passed (`swipeGesture.test.ts`, `walletReceiptFormatter.test.ts`, `digitalWalletModel.test.ts`, `walletNumpadModel.test.ts`, `walletPendingFlows.test.ts`). |
| 12 | Isolated PostgreSQL 17.12 Migration Verification | **PASS** | 14/14 SQL RPC/RLS/concurrency/idempotency/expiry-lock/profile/edit/avatar/phone-lookup/directory/expiry-queue tests passed via `scripts/test-digital-wallet-repair-pg17.mjs`. |
| 13 | Full Repo Build, Test Suite, Security Gate, Compile & Lint | **PASS** | `npm run build:legacy`, `DATABASE_PATH=/tmp/rd-dw-test.db npm test` (30/30 server tests), `node scripts/security-audit-gate.mjs` (0 violations across 94 dist files), `compile_applet`, and `lint_applet` (`tsc --noEmit`) all passed. |
| 14 | Headless Browser Shell Check & Live Authenticated Staff UI Verification | **PASS (Shell) / BLOCKED (Live Auth)** | `http://localhost:3000` verified cleanly via Chromium (`0` console errors, `0` warnings; fail-closed Firebase Staff Sign-In gate confirmed active). Authenticated Digital Wallet production smoke tests remain **BLOCKED** pending operator applying `20261225180000` to `dlswlqfmxmcbqtdzsfjf` and signing in with authorized staff credentials. |

---

## Recheck Findings & Additional Fixes Applied

1. **Completed Missing Production RPC Coverage in `20261225180000_rd_wallet_status_expiry_deduct_and_opening.sql`**
   - Read-only PostgREST OpenAPI verification against `dlswlqfmxmcbqtdzsfjf` confirmed only 4 wallet RPCs currently exist in live Supabase (`rd_get_wallet_home_overview`, `rd_search_wallet_members`, `rd_register_wallet_member`, `rd_wallet_record_topup`), while 9 other frontend RPC calls would return `404 PGRST202` until deployed.
   - Expanded `20261225180000` from ~1,184 to ~2,070 lines to safely define and grant `rd_wallet_resolve_avatar_ref`, `rd_get_wallet_member_profile`, `rd_update_wallet_member_profile`, `rd_update_wallet_member_avatar`, `rd_lookup_wallet_phone_matches`, `rd_list_wallet_members`, and `rd_get_wallet_expiry_queue` alongside `rd_register_wallet_member`, `rd_wallet_record_topup`, `rd_deduct_wallet_member`, `rd_update_wallet_member_status`, and `rd_reactivate_wallet_member`.
   - `rd_get_wallet_member_profile` dynamically inspects `information_schema.columns` for optional `wallet_member_uuid` / `member_id` columns on `pos_bills`, `sessions`, and `bookings` plus `to_regprocedure('public.rd_pos_bill_json(uuid)')`, preventing runtime `undefined_column` errors regardless of POS split migration state.
   - `rd_get_wallet_expiry_queue` derives recently renewed members from `public.wallet_member_audit` (`action_type = 'MEMBER_REACTIVATED'`) because live `wallet_members` has no `reactivated_at` column.
   - PG 17.12 verification caught `ERROR: aggregate function calls cannot contain window function calls` inside `rd_lookup_wallet_phone_matches` (`jsonb_agg(... count(*) over () ...)`), fixed cleanly with a pre-counted CTE (`counted`).

2. **Optimistic State Consistency & Duplicate-Submit Protection**
   - Updated `client/src/hooks/useDigitalWalletHome.ts` so `deductMember`, `reactivateMember`, `updateMemberAvatar`, `updateMemberProfile`, and `updateMemberStatus` apply immediate optimistic updates (`setMemberProfile` + `setLiveOverview` + prepending `result.transaction` cleanly for deductions) matching `topupMember`.
   - Added synchronous `submitInFlightRef` guard in `client/src/components/wallet/DigitalWalletRegistrationTab.tsx` to prevent rapid double-click duplicate form submits before React commits `submitting`.

3. **Expiry Action Clarity & Transaction Note Rendering**
   - Updated `client/src/components/wallet/DigitalWalletMemberProfileView.tsx` so clicking the `Expired` status tab while active/blocked opens `Confirm Membership Expiration`, and renamed the Settings menu item from `Deactivate Membership` to `Expire Membership` (`action = 'EXPIRE'`, disabled when already expired/archived).
   - Updated `client/src/components/views/DigitalWalletHomeView.tsx` to show confirmation feedback (`setProfileFlash`) after member profile edits and new registrations when navigating to Member Profile.
   - Updated `client/src/utils/digitalWalletModel.ts` so `normalizeWalletTxEntry` preserves `notes` via `paymentReference -> referenceLabel -> notes -> null`, ensuring counter/deduction notes appear in transaction details and printable receipts.

---

## Verification Evidence (Latest Post-Edit Runs)

- **Client Digital Wallet Unit Tests (`npx --yes tsx --test ...`):** **PASS** (38/38 tests passed across `swipeGesture.test.ts`, `walletReceiptFormatter.test.ts`, `digitalWalletModel.test.ts`, `walletNumpadModel.test.ts`, `walletPendingFlows.test.ts`).
- **Isolated PostgreSQL 17.12 Migration Suite (`scripts/test-digital-wallet-repair-pg17.mjs`):** **PASS** (14/14 scenarios passed: `anon` denial `42501` across all 11 RPCs, ₹0 registration, ₹500 opening balance + idempotent replay, null-reference UPI top-up + replay, deduction + negative balance guard, `BLOCK` vs `EXPIRED` distinction, `EXPIRE` idempotent `EXPIRY_FORFEITURE`, renewal does not restore locked balance, expired blocked member locks on restore, `REPLACE_CARD` preserves balance, `rd_get_wallet_member_profile` transactions/audits/safe empty `linkedActivity`, `rd_update_wallet_member_profile` & `rd_update_wallet_member_avatar` persistence + unsafe URL rejection, `rd_lookup_wallet_phone_matches` shared-phone multi-card groups, and `rd_list_wallet_members` + `rd_get_wallet_expiry_queue` filters/counts).
- **Full Repository Build & Test (`npm run build:legacy`, `DATABASE_PATH=/tmp/rd-dw-test.db npm test`, `node scripts/security-audit-gate.mjs`):** **PASS** (0 security gate violations across 94 files; 30/30 server tests passed; all shared/database/server/client workspace builds passed).
- **Applet Build & TypeScript Lint (`compile_applet`, `lint_applet`):** **PASS**.
- **Headless Browser Check (`http://localhost:3000` via Chromium):** **PASS (auth gate)** — rendered RD GAME ZONE onboarding/staff sign-in cleanly with 0 console errors and 0 warnings; authenticated Digital Members tabs remain gated behind live Firebase credentials.
- **Preserved Checksums & `.env.example` Safety Flags:** Verified unchanged:
  - `20261225153010_grant_authenticated_usage_rd_internal.sql`: `9c4f02e513c1cd63bbf46b33f604edc592d3a866f5508c85dc017537d41497c1`
  - `20261226010000_rd_persistent_device_sessions.sql`: `525e4bf5f984c8e8e4b0783c2cd174afe66d054b2dfa0ca548ce6deadae03b15`
  - `20261226020000_rd_pos_wallet_split_receivables.sql`: `7f2f63ffd2f9b0fb2cca9f34fb68b9668c9273a784347feae9fef3e761c003a3`
  - `20261226030000_rd_security_definer_search_path_hardening.sql`: `aeb5c4e47c4fc2f47cbbe097e4d022c1e85ae3e2600a4a4020d4080ce6c7ee39`
  - `.env.example`: `FIREBASE_ADMIN_REVOCATION_ENABLED=false`, `ALLOW_IN_MEMORY_DEVICE_SESSIONS=false`, `RD_POS_WALLET_SPLIT_MIGRATION_APPLIED=false`

## Next External Operator Step (Required for Live Production)

1. Review and apply `supabase/migrations/20261225180000_rd_wallet_status_expiry_deduct_and_opening.sql` to Supabase project `dlswlqfmxmcbqtdzsfjf` (via Supabase SQL Editor or `supabase db push` with authorized operator credentials).
2. Confirm PostgREST schema cache reload (`NOTIFY pgrst, 'reload schema'`).
3. Sign in with an authorized staff/admin account and verify Member Registration (optional opening balance), Add Amount, Deduct Amount, Profile Edit, Avatar Update, Phone Lookup, Block/Restore, Expire, Renewal, and Transaction Print modal end-to-end against production.
