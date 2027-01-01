# RD TIME DASHBOARD — Final Master Acceptance, Authentication Repair & Database-Backed Accounting Report

**Report Updated (IST):** `2027-01-01 11:37 IST`  
**Workspace:** `E:\RD DASHBOARD WEB APP`  
**Repository:** `rudradave12/rd-time-dashboard`  
**Active Branch / HEAD:** `main` @ `9238415` (uncommitted local repair & test files pending review — **nothing pushed, merged, or deployed**)  
**Production Supabase Target:** `rd-time-webapp` (`dlswlqfmxmcbqtdzsfjf`, `ap-south-1`)  
**Production Firebase Project:** `rd-time-management-web` (Display Name: `RD-time-management-web`, Project Number: `158103083115`)  
**Production Cloudflare Pages Host:** `rd-dashboard-web` (`https://rd-dashboard-web.pages.dev`)

---

## 1. Login failure root cause

### Exact observed failure
Staff sign-in rendered:

> `"Could not reach the authentication server. Check your internet connection and try again."`

with `#dashboard-access-email` showing `rudradave@admin.com` (operator-entered or browser-autofilled — not hardcoded anywhere in source code; input `readOnly = false`, `disabled = false`).

### Root cause & failing request path
1. **Misattributed & non-retried Step-2 Supabase Role Verification network/timeout failure (`client/src/services/staffRoleModel.ts`):**
   - The string `"Could not reach the authentication server. Check your internet connection and try again."` existed **only** inside `classifyRoleVerificationError(...)` in `client/src/services/staffRoleModel.ts` when `resolveVerifiedAccountRoleFromRpc(...)` called `POST https://<supabase-url>/rest/v1/rpc/rd_get_current_firebase_role` and encountered `TypeError: Failed to fetch` / `AbortError` (`12s` timeout) / `httpStatus === 0`.
   - When Firebase `signInWithEmailAndPassword(...)` (`Step 1`, `identitytoolkit.googleapis.com`) succeeded for a valid account but the subsequent browser-to-Supabase role check (`Step 2`) failed on the first network attempt (for example, DNS/NAT64 IPv6 instability or network filtering observed on `dlswlqfmxmcbqtdzsfjf.supabase.co`), `resolveVerifiedAccountRoleFromRpc` **did not retry** `NETWORK_ERROR` or `SERVER_UNAVAILABLE` even though `retryable: true` was set, had **no same-origin backend fallback**, signed the user back out of Firebase inside `DashboardAccessGate.tsx`, and displayed a generic `"authentication server"` message that obscured whether Firebase Auth or Supabase role lookup failed.
2. **Cohesive Firebase Web App selection & AI Studio isolation defects (`client/src/services/firebase.ts` & `.github/workflows/deploy-cloudflare-pages.yml`):**
   - `client/src/services/firebase.ts` merged `import.meta.env.VITE_FIREBASE_*` field-by-field with `firebase-applet-config.json` (allowing partial env vars to mix two Web App registrations) and unconditionally passed `appletFirebaseConfig.firestoreDatabaseId` (`ai-studio-rdtimedashboard-...`) into `getFirestore(firebaseApp, firestoreDatabaseId)` even when running the `rd-time-web` app.
   - `.github/workflows/deploy-cloudflare-pages.yml` omitted all `VITE_FIREBASE_*` environment variables, causing CI builds to silently fall back to `firebase-applet-config.json` (`ais-applet-25ed778c-23a3-459a-9c7b-68b917344af2`) instead of `rd-time-web`.

### Relevant source files
- `client/src/services/firebaseConfigModel.ts` (new pure config resolver & validator)
- `client/src/services/firebaseConfigModel.test.ts` (new unit tests)
- `client/src/services/firebase.ts`
- `client/src/services/staffRoleModel.ts`
- `client/src/services/staffRoleService.test.ts`
- `client/src/vite-env.d.ts`
- `functions/_lib/edgeSession.ts`
- `functions/api/auth/role.ts` (new same-origin `/api/auth/role` Cloudflare Pages Function)
- `scripts/test-cloudflare-pages-functions.mjs`
- `.github/workflows/deploy-cloudflare-pages.yml`

### What was changed & why it fixes the issue
- **Pure cohesive Firebase config resolution (`firebaseConfigModel.ts` + `firebase.ts`):** When any `VITE_FIREBASE_*` core variable is configured (`env` mode), config resolution never mixes in fields from `firebase-applet-config.json`, fails closed on incomplete env sets, validates that numeric Project Number (`158103083115`) is not passed as `projectId`, decouples `rd-time-web` from AI Studio's named `firestoreDatabaseId`, and strictly isolates `connectAuthEmulator(...)` to `DEV && !PROD` loopback hosts (`127.0.0.1`, `localhost`, `[::1]`) — stripped from production builds.
- **Transient retry + same-origin Cloudflare Pages `/api/auth/role` fallback (`staffRoleModel.ts` + `functions/_lib/edgeSession.ts` + `functions/api/auth/role.ts`):** `resolveVerifiedAccountRoleFromRpc` now performs bounded exponential-backoff retries (`maxTransientRetries: 2`) on transient `NETWORK_ERROR` / `SERVER_UNAVAILABLE` failures in browser runtimes, falls back cleanly to same-origin `POST /api/auth/role` (which forwards the caller's Firebase ID token to Supabase `rd_get_current_firebase_role` / `42501` `is_rd_firebase_*` checks while failing closed on missing/unapproved tokens), and replaces the ambiguous `"authentication server"` wording with clear non-sensitive role-verification error messages.
- **CI build parity (`.github/workflows/deploy-cloudflare-pages.yml` + `client/src/vite-env.d.ts`):** Configures explicit public `rd-time-web` variables and references `${{ secrets.VITE_FIREBASE_API_KEY || vars.VITE_FIREBASE_API_KEY }}` (no raw API key committed) plus strict Vite env typings.

---

## 2. Firebase project and Web App identification

| Field | Verified value | Evidence |
|---|---|---|
| Firebase project display name | `RD-time-management-web` | Owner Firebase Console screenshot & project metadata consistency |
| Firebase Project ID | `rd-time-management-web` | `.env`, `firebase-applet-config.json`, `supabase/config.toml`, Cloudflare Pages & live bundle `index-Do9nJ_c9.js` |
| Firebase Project Number | `158103083115` | `messagingSenderId` & `appId` prefix `1:158103083115:...` in `.env`, `firebase-applet-config.json`, & live bundle |
| Web App nickname | `rd-time-web` *(Production Web App)* vs `ais-applet-25ed778c-23a3-459a-9c7b-68b917344af2` *(AI Studio fallback JSON)* | `.env` / live site vs `firebase-applet-config.json` & Console app selector |
| Web App ID | `1:158103083115:web:6c3d11245833952654392e` *(`rd-time-web`)*; fallback JSON holds `1:158103083115:web:29976e590fc07c6e54392e` *(`ais-applet-...`)* | `.env`, Cloudflare Pages production/preview config, live bundle `index-Do9nJ_c9.js`, & rebuilt `client/dist/assets/index-DAT_OUzX.js` |
| Auth domain | `rd-time-management-web.firebaseapp.com` | `.env`, `firebase-applet-config.json`, live & local builds |
| Source-code configuration | Prefers `VITE_FIREBASE_*` (`rd-time-web`) without AI Studio `firestoreDatabaseId`; `firebase-applet-config.json` used only when zero `VITE_FIREBASE_*` env keys exist | `client/src/services/firebaseConfigModel.ts` & `client/src/services/firebase.ts` |
| Cloudflare build configuration | Cloudflare Pages `rd-dashboard-web` production & preview environments target `rd-time-web` (`web:6c3d11245833952654392e`, `measurementId: G-2Q25Y4WSQD`); GitHub workflow `.github/workflows/deploy-cloudflare-pages.yml` updated for `rd-time-web` parity (API key via repo secret/var) | Wrangler Pages env inspection & `.github/workflows/deploy-cloudflare-pages.yml` |
| Actual running app configuration | **`rd-time-web`** (`projectId: rd-time-management-web`, `appId: 1:158103083115:web:6c3d11245833952654392e`, `measurementId: G-2Q25Y4WSQD`, API key masked `AIzaSy***43oE`, `sha12: 770129744b4c`) | Verified directly inside both live `https://rd-dashboard-web.pages.dev` (`index-Do9nJ_c9.js`) and local `client/dist` (`index-DAT_OUzX.js`) |

**Definitive Identification:** The running application uses the **`rd-time-web`** Web App registration (`1:158103083115:web:6c3d11245833952654392e`) under Firebase Project ID `rd-time-management-web` (Project Number `158103083115`), **not** the hidden Google AI Studio applet registration (`ais-applet-25ed778c-23a3-459a-9c7b-68b917344af2`).

---

## 3. Google AI Studio verification

- **Is Google AI Studio / Gemini used?** **No.** Repository-wide inspection across `client/`, `server/`, `shared/`, `functions/`, `supabase/`, `scripts/`, and `.env` found zero runtime calls to Gemini (`@google/genai`, `generativelanguage.googleapis.com`) and zero `GEMINI_API_KEY` usage.
- **Which feature depends on it?** None. Only static metadata file `firebase-applet-config.json` (plus named Firestore database ID `ai-studio-rdtimedashboard-25ed778c-23a3-459a-9c7b-68b917344af2` inside it) came from the original Google AI Studio applet container.
- **Google Cloud project association:** `firebase-applet-config.json` belongs to the same Firebase project `rd-time-management-web` (`158103083115`), registered as a separate Web App (`1:158103083115:web:29976e590fc07c6e54392e`).
- **Separation from Firebase Authentication:** With `firebaseConfigModel.ts` updated, `rd-time-web` resolves strictly from `VITE_FIREBASE_*` and uses default Firestore (`(default)`) rather than binding to the AI Studio named Firestore database or mixing Web App fields. No Gemini API key is configured or used in Firebase Auth.
- **Did an AI Studio dependency cause the login failure?** Not directly for Cloudflare/`.env` deployments (where `rd-time-web` env vars were present, though GitHub Actions CI omitted them and `db` unconditionally bound the AI Studio Firestore DB). However, the fix removes both cross-app field mixing and any CI fallback mismatch cleanly.

---

## 4. Staff identity verification

Authoritative staff/admin allowlist verified via read-only `supabase_mcp` `execute_sql` on production `dlswlqfmxmcbqtdzsfjf` (`rd_internal.firebase_staff_allowlist`), and end-to-end authentication + RBAC verified in isolated Firebase Auth Emulator (`projectId: rd-time-management-web`) + PostgreSQL `17.10`:

| Identity | Supplied UID | Production Supabase Allowlist (`dlswlqfmxmcbqtdzsfjf`) | Emulator + PG17 E2E & RBAC Verification | Unverified Production Firebase Auth Console Details |
|---|---|---|---|---|
| **Admin 1** | `2fLjhPl6w4fFrma1g5pSIH3xepD3` | Present, `account_role = 'admin'`, `active = true` | **Verified** (`E04`, `E05`, `S09`, `S29–S35`): UI login, transient retry, `/api/auth/role` fallback, POS `Void & Reverse`, Session Bill Void, Unbilled Delete, Conflict Resolution, Logout | **`BLOCKED`**: Live Firebase Auth user email, `disabled` flag & claims could not be read from Firebase Console (`firebase` CLI returned `401 Unauthenticated`) |
| **Admin 2** | `6ZLSMy8YlkOLRXQUeXMKpS458Q13` | Present, `account_role = 'admin'`, `active = true` | **Verified** (`E06`, `I01`, `I03`): UI login as `'admin'`, clean signout, concurrent void & independent profile reconciliation | **`BLOCKED`** (same live Firebase Console OAuth limitation) |
| **Staff 1** | `WzebEkJzcSWHjTqi1nk48Q7uPN02` | Present, `account_role = 'staff'`, `active = true` | **Verified** (`E06`, `S01–S28`, `S35`): UI login as `'staff'`, read/write operational & billing RPCs allowed, admin-only PG17 RPCs (`rd_delete_unbilled_session`, `rd_void_session_bill`, `rd_pos_delete_bill`, `rd_pos_get_financials`, `rd_resolve_member_link_conflict`) strictly denied with SQLSTATE `42501`, clean signout | **`BLOCKED`** (same live Firebase Console OAuth limitation) |

- **No email-based role inference:** Checked client & database role resolvers (`staffRoleModel.ts`, `rd_internal.current_firebase_account_role()`); roles come strictly from Firebase UID match in `rd_internal.firebase_staff_allowlist`, never email text or client state.

---

## 5. Login test evidence

### A. Local Firebase Auth Emulator tests
- **`node scripts/test-firebase-auth-emulator.mjs`** (`firebase@13.5.1` + `firebase-admin@14.7.0` + Java `21` Auth Emulator): **`5 passed, 0 failed`** — invalid password (`auth/invalid-credential`/`auth/wrong-password`), valid token claims (`role: 'authenticated'`, `session_ver: '1'`), claim rotation (`1 -> 2`) & token revocation (`auth/id-token-revoked`), fail-closed rejection of unsigned emulator JWTs by production `verifyFirebaseJwtEdge`, and unclaimed rejection / `signOut` cleanup.
- **`node tests/pg17/test-real-db-35-scenarios-and-browser-e2e.mjs` (`Section A`, `E01–E06`):** **`6 passed, 0 failed`** using isolated accounts for the 3 exact supplied UIDs + unlisted/disabled/unclaimed accounts against live Firebase Auth Emulator + live PostgreSQL `17.10`.

### B. Real browser tests (Chromium CDP against live `<App />`)
- **Unauthenticated protected routes (`/pos/bills`, `/settings/digital-wallet`) (`E01`):** Redirected/gated cleanly to Sign In; `#dashboard-access-email` verified editable (`value=""`, `readOnly=false`, `disabled=false`).
- **Invalid credentials & disabled user (`E02`):** Wrong password rendered `"Incorrect email or password."`; disabled user rendered `INACTIVE_ACCOUNT_MESSAGE`.
- **Unclaimed & unlisted accounts (`E03`):** Fail-closed rejection (`"dashboard access enabled"` / `"not approved"`) with automatic Firebase sign-out and zero dashboard render.
- **Transient network failure resilience (`E04`):** Injected `2` TCP socket drops on `/rest/v1/rpc/rd_get_current_firebase_role`; `staffRoleModel.ts` automatically retried and signed in `Admin 1` cleanly.
- **Persistent direct Supabase `503` outage recovery (`E05`):** Injected persistent `503` on `/rest/v1/rpc/rd_get_current_firebase_role`; `staffRoleModel.ts` seamlessly fell back to same-origin `POST /api/auth/role` backed by PostgreSQL `17.10` and signed in `Admin 1` cleanly.
- **Role separation & logout (`E06`):** Signed in `Admin 2` (`Admin`), signed out via `#settings-row-signout` back to login screen, signed in `Staff 1` (`Staff`), verified PG17 `42501` enforcement (`S35`), signed out cleanly.
- **Cloudflare Pages Functions runtime QA (`node scripts/test-cloudflare-pages-functions.mjs` on `wrangler pages dev client/dist`):** **`16 passed, 0 failed`**, including Test 16 covering `/api/auth/role` (`401`, `200 admin`, `200 staff`, `403 ACCOUNT_NOT_AUTHORIZED`).

### C. Local preview / build tests
- **`npm run lint` (`tsc --noEmit`):** `0` errors.
- **`npx tsc --noEmit -p functions/tsconfig.json`:** `0` errors.
- **`npm --workspace=@rd-dashboard/server run build`:** `0` errors.
- **`npm run build` (`shared` + `client` `vite v6.4.6`):** Built cleanly in `9.83s`; bundle inspection confirms `rd-time-web` `appId` (`1:158103083115:web:6c3d11245833952654392e`), `measurementId: G-2Q25Y4WSQD`, `/api/auth/role`, updated role-verification messaging, and zero emulator host / `connectAuthEmulator` references (`has_connectAuthEmulator_or_127: false`).
- **`node scripts/security-audit-gate.mjs`:** `94` files in `client/dist`, `0` `.map`, `0` violations.
- **`npm --workspace=@rd-dashboard/client run preview` + Chromium CDP:** `PREVIEW_SERVER_UP: true`, `PREVIEW_EMAIL_INPUT_READY: true`, `PREVIEW_PAGE_ERRORS: 0`, renders clean `RD GAME ZONE · STAFF SIGN-IN` form.

### D. Real production Firebase sign-in tests
- **`BLOCKED` (not executed):** Authentic live sign-in against `https://rd-dashboard-web.pages.dev` and production `rd-time-management-web` could not run in this environment because owner passwords / service-account credentials were intentionally excluded per safety rules (`node scripts/smoke-live-auth-browser.mjs` remains ready for operator verification with live credentials).

---

## 6. Member accounting scenario matrix (`35/35 PASS`)

All 35 scenarios ran against **isolated PostgreSQL `17.10`** (`createIsolatedProdCloneDb('rd_m35')`, replaying all 9 post-baseline migrations through `20261227150000`) through a real PostgREST-wire SQL & Phoenix Realtime bridge (`tests/pg17/lib/pg17-postgrest-bridge.mjs`), using `@supabase/supabase-js`, live **Firebase Auth Emulator** JWTs (`2fLjhPl6w4fFrma1g5pSIH3xepD3`, `6ZLSMy8YlkOLRXQUeXMKpS458Q13`, `WzebEkJzcSWHjTqi1nk48Q7uPN02`), and live **React `<App />` across two Chromium tabs + `Page.reload()`** (`tests/pg17/test-real-db-35-scenarios-and-browser-e2e.mjs`), complemented by standalone PG17 suite `tests/pg17/test-member-activity-accounting-integrity.mjs` (`5/5 PASS`). *(Note: standalone `postgrest.exe`/Docker was unavailable on Windows, so HTTP REST/RPC execution ran via the schema-introspecting `pg17-postgrest-bridge.mjs` executing genuine PG17 transactions with `SET LOCAL ROLE` and `request.jwt.claims` — zero mocked RPC responses or in-memory state.)*

| # | Scenario | Test Case (`test-real-db-35-scenarios-and-browser-e2e.mjs`) | DB Setup & Operation | Verified Result |
|---|---|---|---|---|
| **1** | Member with no linked activity | `S01` | Fresh `RD-770002` (`rd_register_wallet_member`) -> `rd_get_wallet_member_profile` | **`PASS`** (`sessionsCount=0`, `bookingsCount=0`, `posBillsCount=0`, `actualPlaySecondsTotal=0`) |
| **2** | Member with one standalone booking | `S02` | Scheduled `bk-m35-s02` + `maggi x1` (`RD-770002`) -> `rd_get_wallet_member_profile` | **`PASS`** (`bookingsCount=1`, `pendingFoodAmountInr=80`, `actualPlaySecondsTotal=0`) |
| **3** | Member with one linked session | `S03` | Completed `ses-m35-s03` (`35m` span - `10m` pause = `1500s`) on `RD-770001` | **`PASS`** (`sessionsCount=1`, `actualPlaySecondsTotal=1500`) |
| **4** | Booking converted into session without duplicate history | `S04` | `bk-m35-s04` linked `ACTIVE` to `ses-m35-s04` -> `rd_get_wallet_member_history` | **`PASS`** (`matches.length === 1`, zero duplicate rows) |
| **5** | Unlinked / other member session excluded | `S05` | `ses-m35-other` on `RD-770003` -> query `RD-770001` history | **`PASS`** (excluded completely) |
| **6** | Multiple sessions displayed in order | `S06` | `ses-m35-s03` + `ses-m35-s04` -> `rd_get_wallet_member_history('SESSION')` | **`PASS`** (`ses-m35-s04` before `ses-m35-s03`) |
| **7** | Historical member associations preserved | `S07` | Baseline `RD-000001` check + historical links | **`PASS`** (`RD-000001` `₹1,000`, `0` test pollution) |
| **8** | Member-link conflict rejected | `S08` | Link `ses-m35-cl-c` (child of `RD-770001`) to `RD-770003` (`rd_link_record_wallet_member`) | **`PASS`** (rejected SQLSTATE `23505`) |
| **9** | Authorized conflict resolution audited | `S09` | Staff denied `42501`; Admin invokes `rd_resolve_member_link_conflict` | **`PASS`** (`LINK_CONFLICT_RESOLVED` audit written) |
| **10** | Actual gaming duration differs from planned booking duration | `S10` | `ses-m35-s03` (`planned=60m`, `actual=25m`) + `ses-m35-s04` (`planned=60m`, `actual=45m`) | **`PASS`** (`4200s` actual vs `7200s` planned) |
| **11** | Overlapping sessions counted once | `S11` | `ses-m35-ovB` overlaps `ses-m35-s04` by `25m` -> `tstzmultirange` union | **`PASS`** (`5100s` exact coalesced total, not `6600s`) |
| **12** | Split parent/child session intervals counted cleanly | `S12 & S13` | `ses-m35-split` (`parent_session_id='ses-m35-ovB'`, `segment_start_time`) | **`PASS`** (interval merged once without duplicating parent pre-split span) |
| **13** | Transferred child session includes only valid interval | `S12 & S13` | `rd_get_wallet_member_history` on `ses-m35-split` | **`PASS`** (`activityKind='SPLIT_TRANSFER_SEGMENT'`, `segmentPlayedSeconds=600`) |
| **14** | Session crossing midnight calculated accurately | `S14 & S15` | Active `ses-m35-midnight` started yesterday `22:00 IST` (`RD-770003`) | **`PASS`** (capped cleanly at `23:30 IST` = `5400s`) |
| **15** | Today's gaming time uses local timezone (`Asia/Kolkata`) | `S14 & S15` | Prior-day session + today IST session on `RD-770003` | **`PASS`** (`actualPlaySecondsTotal=7500`, `todayActualPlaySeconds=2100`) |
| **16** | Deleted/invalid session excluded from active totals | `S16` | Admin runs `rd_delete_unbilled_session('ses-m35-deltime')` | **`PASS`** (total reverts cleanly from `>8395s` to `7500s`) |
| **17** | Booking food shown before conversion | `S17 & S18` | `bk-m35-s18` (`maggi x2`) + `bk-m35-s02` before session start | **`PASS`** (`pendingFoodAmountInr` shows `₹160` booking food) |
| **18** | Booking food transferred into session once | `S17 & S18` | Convert `bk-m35-s18` -> active `ses-m35-s18` | **`PASS`** (`320` pending total = `160 + 160`, never `480`) |
| **19** | Session food shown as pending until finalized | `S19 & S22` | `rd_save_session_food_orders` (`SET butter x1`, `ADD maggi x1`) | **`PASS`** (`pendingFoodAmountInr=430`, `billedFoodAmountInr=0`) |
| **20** | Finalized food removed from pending totals | `S20 & S21` | `rd_finalize_session_bill('ses-m35-s18', gameplay=250)` | **`PASS`** (`billedFoodAmountInr=270`, `pendingFoodAmountInr=160`) |
| **21** | Food quantities & item prices match bill snapshots | `S20 & S21` | Mutate `pos_food_items` (`maggi=999`), re-query `rd_get_wallet_member_profile` | **`PASS`** (finalized `billedFoodAmountInr=270`, `sessionBilledRevenueInr=520` preserved) |
| **22** | Food mutation events do not double-charge | `S19 & S22` | `session_food_order_events` (`CREATED` & `ADDED`) on `ses-m35-s18` | **`PASS`** (`foodOrderEvents.length=2`, zero duplicate charge) |
| **23** | Cancelled booking food excluded from pending | `S23` | `rd_apply_mutation('cancel_booking', 'bk-m35-s02', refundCash=100)` | **`PASS`** (`pendingFoodAmountInr=0`, `pendingFoodUnitsTotal=0`) |
| **24** | Cash payment reconciliation | `S24..S28` | `rd_pos_create_bill_with_wallet` (`FULL_CASH ₹150`) | **`PASS`** (cash total matches SQL) |
| **25** | UPI payment reconciliation | `S24..S28` | `rd_pos_create_bill_with_wallet` (`FULL_UPI ₹120`) | **`PASS`** (UPI total matches SQL) |
| **26** | Wallet payment reconciliation | `S24..S28` | `rd_pos_create_bill_with_wallet` (`FULL_WALLET ₹100`) | **`PASS`** (`2000 -> 1900`, `BILL_DEBIT` logged) |
| **27** | Split payment reconciliation | `S24..S28` | `PARTIAL_WALLET` split (`Cash 100 + UPI 40 + Wallet 250 = 390` incl. food `190`) | **`PASS`** (`totalCashPaidInr=250`, `totalUpiPaidInr=160`, `totalWalletPaidOnBillsInr=350`) |
| **28** | Wallet debit & balance reconciliation | `S24..S28` | Top-up `+600 UPI`, manual debit `-50`, split `-250` | **`PASS`** (`balance=2200` pre-void, ledger matches SQL) |
| **29** | POS void and wallet reversal | `S29 & S30 & S34` | Real Chromium UI click on POS Detail `Void & Reverse` | **`PASS`** (Wallet `2200 -> 2450`, `VOID_REVERSAL`, Cash `100` + UPI `40` + Wallet `250` refunds stored) |
| **30** | Repeated void/reversal idempotent | `S29 & S30 & S34` | Exact replay with `void_mutation_id` + mismatch payload + new `mutationId` | **`PASS`** (exact replay idempotent; mismatch & 2nd void fail `23505`; `REVERSAL` tx count `= 1`) |
| **31** | Session bill void & refund reconciliation | `S31 & S34` | Real Chromium UI click `Void Session Bill` on `/history/sessions/ses-m35-s18` | **`PASS`** (`is_voided=t`, `booking_food_claimed=false`, `was_booking_food_claimed=true`, `SESSION_BILL_VOIDED` audited) |
| **32** | Unbilled session deletion removes across active DB views | `S32` | Real Chromium UI click `Delete Unbilled Session` on `/sessions/ses-m35-unbilled` | **`PASS`** (`sessions` row count `= 0`, `session_deletion_audit` count `= 1`, removed from Member Profile/Ledger) |
| **33** | Refresh and second browser tab show corrected state | `S33` | `Page.reload()` Tab 1 + independent CDP Tab 2 on `/settings/digital-wallet` + mobile `390x844` | **`PASS`** (both tabs show `₹2,450`, voided `RD-*` & `SB-*` in Voided Audit, zero `#710`, mobile overflow `<= 1px`, `0` pageErrors) |
| **34** | Finalized bill void preserves snapshots & audits | `S29 & S31 & S34` | Checked `pos_bills`, `pos_bill_deletion_audit`, `session_bills`, & UI Voided Audit tab | **`PASS`** (all snapshots & audits intact; physical delete blocked) |
| **35** | Unauthorized user denied admin-only delete/void/refund/conflict/financials | `S35` & `S09` | Direct PostgREST calls from `anon` (`publishableKey`) & `Staff 1` (`WzebEkJzcSWHjTqi1nk48Q7uPN02`) | **`PASS`** (all 5 admin RPCs fail with PG17 SQLSTATE `42501`) |

---

## 7. Independent reconciliation & regression results

### Independent SQL vs `rd_get_wallet_member_profile` Reconciliation (`I01` on `RD-770001`)

| Metric | Independent PG17 SQL Query | Application RPC (`rd_get_wallet_member_profile`) | Variance |
|---|---|---|---|
| Linked Session Count | `5` | `5` | `0` |
| Linked Booking Count | `2` | `2` | `0` |
| Active POS Bill Count | `3` | `3` | `0` |
| Voided POS Bill Count | `1` | `1` | `0` |
| Active Session Bill Count | `0` | `0` | `0` |
| Voided Session Bill Count | `1` | `1` | `0` |
| Active Billed Revenue (POS + Session) | `₹370` (`370 + 0`) | `₹370` | `0` |
| Voided Totals (POS + Session) | `₹390` POS + `₹520` Session (`₹910`) | `₹390` + `₹520` | `0` |
| Active POS Cash / UPI / Wallet Totals | `₹150` Cash / `₹120` UPI / `₹100` Wallet | `₹150` Cash / `₹120` UPI / `₹100` Wallet | `0` |
| Pending Food Amount (`INR`) | `₹430` | `₹430` | `0` |
| Billed Food Amount (`INR`) | `₹0` *(both billed docs voided)* | `₹0` | `0` |
| Total Actual Gaming Seconds | `6,306s` | `6,306s` | `0` |
| Today's Actual Gaming Seconds (`Asia/Kolkata`) | `6,306s` | `6,306s` | `0` |
| Wallet Credits (`OPENING + TOP_UP`) | `₹2,600` | `₹2,600` | `0` |
| Wallet Debits (`BILL_DEBIT + MANUAL_ADJUSTMENT`) | `₹400` | `₹400` | `0` |
| Wallet Reversals (`REVERSAL + REFUND`) | `₹250` | `₹250` | `0` |
| Wallet Closing Balance (`member_wallets` vs Ledger Net) | `₹2,450` (`2600 - 400 + 250 = 2450`) | `₹2,450` | `0` |

### Concurrency, Idempotency & Rollback Tests (`I02–I07`)
- **`I02` Concurrent duplicate `mutation_id` POS bill:** Parallel `Promise.all` created strictly `1` bill row and `1` `₹100` debit (`2450 -> 2350`).
- **`I03` Concurrent POS void / reversal race (`Admin 1` vs `Admin 2`):** Exactly `1` void won; loser rejected; strictly `1` `REVERSAL` transaction (`2350 -> 2450`).
- **`I04` Concurrent member linking:** Parallel `rd_link_record_wallet_member` wrote strictly `1` `RECORD_LINKED` audit entry.
- **`I05–I07` Partial failure rollback, append-only audit immutability & baseline preservation:** Underpaid `allow_partial_due=false` split bill rolled back cleanly (`0` rows committed); `DELETE` on `session_deletion_audit` (`42501`) and `pos_bill_deletion_audit` (`P0001`) rejected; `RD-000001` remained `ACTIVE` at `₹1,000`.

### Post-Final-Edit Regression Suite Matrix

| Check / Suite | Result | Observed Output |
|---|---|---|
| `npm run lint` (`@rd-dashboard/client` `tsc --noEmit`) | **`PASS`** (`exit 0`) | `0` TypeScript errors |
| `npx tsc --noEmit -p functions/tsconfig.json` | **`PASS`** (`exit 0`) | `0` TypeScript errors |
| `npm --workspace=@rd-dashboard/server run build` | **`PASS`** (`exit 0`) | `0` TypeScript errors |
| `npm run build` (`@rd-dashboard/shared` + `@rd-dashboard/client` `vite v6.4.6`) | **`PASS`** (`exit 0`) | Built in `9.83s`; `94` files in `client/dist` |
| `node scripts/security-audit-gate.mjs` | **`PASS`** (`exit 0`) | `94` files checked, `0` `.map`, `0` violations |
| `npm audit --omit=dev` (Production deps) | **`PASS`** (`exit 0`) | `found 0 vulnerabilities` |
| `npm audit` (Full incl. devDependencies) | **`INFO / DEV-ONLY FINDINGS`** (`exit 1`) | `5 vulnerabilities` (`2 moderate` `minimatch`/`@isaacs/nonrecursive-glob-match` under `eslint`; `3 high` `ws` under `miniflare`/`wrangler`) — dev-only CLI tooling, not shipped in `client/dist`; left untouched to avoid breaking `wrangler` |
| `node scripts/run-ts-unit-tests.mjs` | **`PASS`** (`exit 0`) | `48` files: `tests 297, pass 297, fail 0` (includes new `firebaseConfigModel.test.ts` & `/api/auth/role` unit tests) |
| Server unit tests (`tsx --test ...roleAccess.test.ts` etc.) | **`PASS`** (`exit 0`) | `4` files: `tests 30, pass 30, fail 0` |
| Domain & API regression scripts (`14` scripts + `test-availability-and-responsive-fixes.mjs`) | **`PASS`** (`exit 0`) | `production-readiness 59/59`, `time-presentation 46/46`, `midnight 48/48`, `session-availability 38/38`, `pos-billing 10/10`, `pos-exports 5/5`, `pos-db-migrations 7/7`, `digital-wallet-migration PASS`, `booking-food-payment 10/10`, `backend-reconciliation 4/4`, `history-integrity 10/10`, `next-available --unit-only 15/15`, `upgrade-regressions 10/10`, `availability-and-responsive PASS` |
| `node scripts/test-cloudflare-pages-functions.mjs` | **`PASS`** (`exit 0`) | `16 passed, 0 failed` (`wrangler pages dev client/dist`, incl. `/api/auth/role`) |
| `node scripts/test-firebase-auth-emulator.mjs` | **`PASS`** (`exit 0`) | `5 passed, 0 failed` |
| `node tests/pg17/test-real-db-35-scenarios-and-browser-e2e.mjs` | **`PASS`** (`exit 0`) | `35 passed, 0 failed` (PG `17.10` + Firebase Auth Emulator + 2-tab Chromium `<App />` + Part I SQL Recon) |
| `tests/pg17/*` & `scripts/*pg17*` / `test-postgres17-*` (`9` suites on PG `17.10`) | **`PASS`** (`exit 0`) | `member-activity 5/5`, `postgrest-privacy 4/4`, `phase2-3 5/5`, `phase-e 4/4`, `phase5to7 6/6`, `wallet-repair-pg17 12/12`, `postgres17-validation 16/16`, `full-replay 10/10` baseline, `rd-internal-schema-usage 21/21` |
| Browser E2E regression suites (`4` Chromium suites) | **`PASS`** (`exit 0`) | `pos-browser-responsive 11/11`, `mobile-responsive-hardening 222/222`, `digital-wallet-browser-e2e 11/11`, `member-ledger-crosspage-e2e 4/4` |
| Temporary PG `17.10` cleanup (`pg_ctl stop` -> `pg_isready.exe -h 127.0.0.1 -p 55439`) | **`PASS`** (`exit 2`) | `127.0.0.1:55439 - no response` (cluster stopped & temp dir removed) |

---

## 8. Production safety

Live read-only verification executed via `supabase_mcp` `execute_sql` on `dlswlqfmxmcbqtdzsfjf` both **before** and **after** all local work:

- **Were production settings changed (Cloudflare / Firebase / Supabase)?** **No.**
- **Were production Firebase users or custom claims modified?** **No.**
- **Was production database data modified (including `RD-000001`)?** **No.** (`sessions = 1423`, `bookings = 171`, `pos_bills = 5`, `session_bills = 13`, `wallet_members = 1`, `wallet_transactions = 2`, `wallet_member_audit = 3`, `RD-000001 = ACTIVE / ₹1,000` unchanged before and after tests.)
- **Were migrations applied to production?** **No.** (`schema_migrations` count remained `81`, head `20261226172557`, `new20261227Functions = 0`.)
- **Was anything deployed to Cloudflare Pages or pushed/merged to GitHub?** **No.** (`main` remained at commit `9238415`, Cloudflare Pages remained at `af29c49`.)

---

## 9. Modified files

- `client/src/services/firebaseConfigModel.ts` *(added)* — Cohesive Firebase runtime configuration resolver preventing Web App field mixing, isolating AI Studio `firestoreDatabaseId`, validating Project ID vs Project Number, and locking Auth Emulator strictly to local `DEV` loopback hosts.
- `client/src/services/firebaseConfigModel.test.ts` *(added)* — Unit tests covering `rd-time-web` selection, partial env fail-closed behavior, Project Number rejection, applet fallback boundaries, emulator isolation, and non-secret diagnostics.
- `client/src/services/firebase.ts` *(modified)* — Adopted `resolveFirebaseRuntimeConfig(...)`, safe diagnostics (`getFirebaseClientDiagnostics`), and `DEV`-only loopback emulator hookup.
- `client/src/services/staffRoleModel.ts` *(modified)* — Replaced misleading `"authentication server"` wording on role verification failures with accurate Supabase permission-verification error copy, added bounded transient retries on `NETWORK_ERROR` / `SERVER_UNAVAILABLE`, and added fail-closed same-origin `/api/auth/role` fallback.
- `client/src/services/staffRoleService.test.ts` *(modified)* — Added unit tests covering transient retry recovery, same-origin `/api/auth/role` fallback success, and fail-closed `ACCOUNT_NOT_AUTHORIZED` denial.
- `client/src/vite-env.d.ts` *(modified)* — Added strict TypeScript `ImportMetaEnv` declarations for all `VITE_*` configuration keys.
- `functions/_lib/edgeSession.ts` *(modified)* — Added `callSupabaseRpcWithCallerToken(...)` helper forwarding caller Firebase JWTs without service-role privilege elevation.
- `functions/api/auth/role.ts` *(added)* — Added Cloudflare Pages Function `POST /api/auth/role` relay enabling same-origin role verification if direct browser-to-`supabase.co` access encounters network issues.
- `scripts/test-cloudflare-pages-functions.mjs` *(modified)* — Added live `wrangler pages dev` runtime verification Case 16 covering `/api/auth/role` (`401`, `admin`, `staff`, `403`).
- `.github/workflows/deploy-cloudflare-pages.yml` *(modified)* — Added explicit `rd-time-web` `VITE_FIREBASE_*` build variables (`vars.*` / defaults + secret reference for API key) so CI builds do not fall back to the AI Studio applet registration.
- `tests/pg17/lib/pg17-postgrest-bridge.mjs` *(added)* — Schema-introspecting PostgreSQL `17.10` PostgREST-wire SQL & Phoenix Realtime bridge running real Postgres transactions under `SET LOCAL ROLE` and `request.jwt.claims`.
- `tests/pg17/test-real-db-35-scenarios-and-browser-e2e.mjs` *(added)* — Full DB-backed test suite executing Firebase Auth Emulator + real `<App />` in 2-tab Chromium + PG17 across all 35 scenarios, 3 supplied UIDs, and Part I SQL reconciliation & concurrency races.
- `docs/antigravity-production-release-report.md` *(modified)* — Updated with this complete 10-section evidence-based report.

---

## 10. Remaining blockers and final acceptance

### Major Workstream Statuses
- **Login repair & same-origin/retry hardening (local code, build, unit, Functions & Emulator browser):** **`PASS`**
- **Firebase project & Web App (`rd-time-web`) identification & Google AI Studio separation:** **`PASS`**
- **Staff allowlist mapping & Emulator/PG17 RBAC enforcement (3 UIDs):** **`PASS`** *(local & production Supabase allowlist)* / **`BLOCKED`** *(live Firebase Auth Console account emails/disabled state inspection due to `401 Unauthenticated` CLI session)*
- **Live production Firebase + Cloudflare sign-in smoke:** **`BLOCKED`** *(no live Firebase user passwords or Console admin credentials in local environment)*
- **Member activity, food/gaming time, payments/voids & cross-page deletion/consistency in isolated PG17 (`35/35` + `I01–I07`):** **`PASS`** *(executed via PG17 PostgREST-wire SQL bridge `pg17-postgrest-bridge.mjs`; standalone Docker / PostgREST binary unavailable on host)*
- **Production cutover readiness (pending operator approval):** **`PARTIAL`** *(local migrations `20261227120000` & `20261227150000` and Cloudflare Pages deployment with `VITE_FIREBASE_*` & required Pages Functions secrets remain intentionally unapplied/undeployed)*

### Final Acceptance Checklist
1. **Firebase login repaired and verified:** **`PARTIAL`** — Root cause fixed and verified locally across unit tests (`297/297`), Cloudflare Pages Functions (`16/16`), Firebase Auth Emulator (`5/5`), real Chromium E2E (`E01–E06`), and `vite preview` (`0` errors); genuine live production Firebase sign-in remains **`BLOCKED`** without operator credentials.
2. **Correct Firebase project and Web App confirmed:** **`PASS`** — Confirmed `rd-time-management-web` (`158103083115`) and Web App `rd-time-web` (`1:158103083115:web:6c3d11245833952654392e`), cleanly separated from `ais-applet-25ed778c-23a3-459a-9c7b-68b917344af2` and Gemini/AI Studio.
3. **Admin/staff identity and authorization verified:** **`PARTIAL`** — All 3 UIDs (`2fLjhPl6w4fFrma1g5pSIH3xepD3`, `6ZLSMy8YlkOLRXQUeXMKpS458Q13`, `WzebEkJzcSWHjTqi1nk48Q7uPN02`) verified active in production Supabase allowlist and strictly enforced in Emulator + PG17 E2E (`S09`, `S35`, `E06`); live Firebase Auth Console user metadata remains **`BLOCKED`** (`401` CLI session).
4. **Member activity database-backed integration passed:** **`PASS`** — `35/35` scenarios passed against isolated PG17 (`pg17-postgrest-bridge.mjs`) + Firebase Auth Emulator + live `<App />` in 2-tab Chromium (`RD-770001`).
5. **Food and gaming time reconciliation passed:** **`PASS`** — `tstzmultirange` overlap coalescing, split transfer segment timing, `23:30 IST` cap, `Asia/Kolkata` today filter, anti-double-count booking/session food, audit-only `foodOrderEvents`, catalog price snapshot preservation, and cancelled booking exclusion all matched independent SQL reconciliation cleanly (`6,306s`, `₹430` pending, `₹0` billed after void).
6. **Wallet, payments, refunds, and voids reconciled:** **`PASS`** — Cash, UPI, Wallet, Split POS bills, Manual Debit, POS `Void & Reverse`, Session Bill Void, idempotent/concurrent voids, and `I01` 16-metric SQL reconciliation (`₹2,450` closing balance) passed with `0` variance.
7. **Cross-page deletion and state consistency passed:** **`PASS`** — Real Chromium UI POS void, History session bill void, and active unbilled session delete updated PG17, Member Profile/Ledger, `Page.reload()`, and a second independent Chromium tab identically with `0` uncaught errors.
8. **Production remained untouched:** **`PASS`** — Pre- and post-work read-only `supabase_mcp` verification confirmed `dlswlqfmxmcbqtdzsfjf` unchanged (`81` migrations @ `20261226172557`, `RD-000001` `ACTIVE` at `₹1,000`), Git not pushed/merged, Cloudflare Pages not deployed, and Firebase/Cloudflare settings untouched.


---

# FINAL SECURITY AND PIPELINE RELEASE GATE

**Date:** `2027-01-01` (IST)  
**Repository:** `rudradave12/rd-time-dashboard`  
**Branch / Local BASE Commit:** `main` @ `9238415c0ea64230eb4c6ae6de2730c69980dfddc20f3757ff0261e80d467ab7` (+ uncommitted local hardening/fix tree)  
**Production Targets Verified Read-Only (Unchanged):** Supabase `rd-time-webapp` (`dlswlqfmxmcbqtdzsfjf`, `ap-south-1`, migration head `20261226172557`) | Cloudflare Pages `rd-dashboard-web` (`https://rd-dashboard-web.pages.dev`, live deploy `a0c70052-164b-436e-b11d-2b058250dae0` @ dirty `af29c494`) | Firebase `rd-time-management-web` (`rd-time-web`, App ID `1:158103083115:web:6c3d11245833952654392e`)

---

## A. Authentication

- **Firebase Project & Web App Registration:**
  - Expected & verified project: `RD-time-management-web` (Project ID `rd-time-management-web`, Project Number `158103083115`).
  - Expected & verified running Web App: `rd-time-web` (`appId = 1:158103083115:web:6c3d11245833952654392e`, `authDomain = rd-time-management-web.firebaseapp.com`).
  - Isolated AI Studio applet registration (`firebase-applet-config.json` / `ais-applet-25ed778c-23a3-459a-9c7b-68b917344af2`) is cleanly decoupled by `client/src/services/firebaseConfigModel.ts` and never binds to named AI Studio Firestore in production `rd-time-web` mode.
- **Actual Source Configuration & Production Build Parity:**
  - Local `.env`, `client/src/services/firebase.ts`, `client/src/services/firebaseConfigModel.ts`, `.github/workflows/deploy-cloudflare-pages.yml`, and live Cloudflare Pages `rd-dashboard-web` env keys all align on `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_APP_ID`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_STORAGE_BUCKET`, `VITE_FIREBASE_MESSAGING_SENDER_ID`, `VITE_FIREBASE_MEASUREMENT_ID`, and `VITE_FIREBASE_API_KEY`.
  - Asset scan of rebuilt `client/dist/assets/*.js` confirmed `has_prod_app_id=true`, `has_prod_proj_id=true`, `has_supa_url=true`, `has_supa_pub_prefix=true`, `has_emu_url=false`, and `has_service_role=false`.
- **Real Login Root Cause & Repair Verification:**
  - Root cause confirmed fixed in `client/src/services/staffRoleModel.ts`: Supabase role verification failures after Firebase sign-in no longer report misleading `"authentication server"` wording; transient `NETWORK_ERROR`/`SERVER_UNAVAILABLE` responses retry cleanly with bounded backoff and fall back fail-closed to same-origin `POST /api/auth/role` (`functions/api/auth/role.ts`).
  - `firebaseConfigModel.ts` rejects incomplete `VITE_FIREBASE_*` mixes (`incomplete-env`) and numeric Project IDs, blocks Auth Emulator URLs outside `DEV && !PROD` loopback hosts, and preserves fail-closed gating during role checks.
- **Local Emulator Status:** **PASS** — `node scripts/test-firebase-auth-emulator.mjs` (`5/5`), `node scripts/run-ts-unit-tests.mjs` (`297/297`), `node scripts/test-cloudflare-pages-functions.mjs` (`16/16`, incl. `/api/auth/role`), and PG17 + Emulator Chromium E01–E06 in `test-real-db-35-scenarios-and-browser-e2e.mjs` (`35/35`) all passed.
- **Admin / Admin / Staff Identity Verification:**
  - Live Supabase `rd_internal.firebase_staff_allowlist` verified read-only (pre and post work):
    - `2fLjhPl6w4fFrma1g5pSIH3xepD3` -> `admin` (`active = true`)
    - `6ZLSMy8YlkOLRXQUeXMKpS458Q13` -> `admin` (`active = true`)
    - `WzebEkJzcSWHjTqi1nk48Q7uPN02` -> `staff` (`active = true`)
  - Local Emulator + PG17 E2E verified `6ZLSMy8YlkOLRXQUeXMKpS458Q13` (Admin 2) and `WzebEkJzcSWHjTqi1nk48Q7uPN02` (Staff 1) role separation (`E06`, `S09`, `S35`, and `test-security-gate-negative.mjs` `6/6`).
- **Preview Sign-In Status:** **BLOCKED** — Cloudflare Pages `preview_deployment_setting` is `"none"`, repaired local code has not been pushed or deployed to a preview environment, and deploying/modifying Cloudflare settings was forbidden in this audit phase.
- **Production Sign-In Status:** **BLOCKED** — Live `https://rd-dashboard-web.pages.dev` still serves commit `af29c494` (`commit_dirty=true`), local Firebase CLI session is `401 Unauthenticated`, and operator account passwords are not held locally.
  - **Operator Runbook When Preview/Prod Is Deployed:** Supply `RD_SMOKE_EMAIL` and `RD_SMOKE_PASSWORD` via environment variables and run `node scripts/smoke-live-auth-browser.mjs` (never log credentials) across both an admin UID and staff UID (`WzebEkJzcSWHjTqi1nk48Q7uPN02`) to clear Preview and Production Sign-In gates.

---

## B. Supabase Security

- **Live Advisor Baseline (`dlswlqfmxmcbqtdzsfjf` at head `20261226172557`):**
  - `67` `SECURITY DEFINER` functions executable by `authenticated` (plus `3` `rd_internal` helpers = `70` cluster-wide `secdef + authExec`).
  - `1` `SECURITY DEFINER` function executable by `anon`: `public.get_public_display()`.
  - `16` RLS-enabled tables without policies (intentional fail-closed internal/RPC-only tables across `public` and `rd_internal`).
  - `1` extension in `public`: `pg_net` v`0.20.4` (`relocatable = false`).
  - `19` unindexed foreign keys and `30` zero-scan unused indexes.

### Complete Inventory of All 67 `authenticated`-Executable `SECURITY DEFINER` Functions (Live Production `dlswlqfmxmcbqtdzsfjf`)

*(Note: Plus 3 private `rd_internal` `SECURITY DEFINER` helpers — `rd_internal.current_firebase_account_role()`, `rd_internal.is_rd_firebase_admin()`, and `rd_internal.is_rd_firebase_staff()` — which have `authenticated` execute because `rd_internal` wrappers and RLS policies delegate to them, totaling 70 `secdef + authExec` functions cluster-wide.)*

| # | Function Name and Signature | Schema | SECURITY DEFINER | Owner | Search Path | PUBLIC | anon | authenticated | Authorization Guard | Staff Access | Admin Access | Service-role | Sensitive Data | Recommended Action |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | `public.get_public_display()` | `public` | Yes | `postgres` | `search_path=""` | No | Yes | Yes | Public anonymized projection (hardcodes `"Customer"`/`"Booking"`, strips phone/wallet/bills) | N/A | N/A | Allowed | No | Keep (public anonymous TV display; strictly anonymized, 0 PII) |
| 2 | `public.rd_apply_mutation(p_operation text, p_payload jsonb, p_mutation_id text, p_client_timestamp timestamp with time zone)` | `public` | Yes | `postgres` | `search_path=public` | No | No | Yes | `public.is_rd_firebase_staff()` | Required | N/A | Allowed | Yes | Keep (guarded; future pass: pin `search_path=""`) |
| 3 | `public.rd_auto_end_midnight_sessions()` | `public` | Yes | `postgres` | `search_path=public` | No | No | Yes | `public.is_rd_firebase_staff()` | Required | N/A | Allowed | Yes | Keep (guarded; future pass: pin `search_path=""`) |
| 4 | `public.rd_backup_status()` | `public` | Yes | `postgres` | `search_path=public` | No | No | Yes | `public.is_rd_firebase_staff()` | Required | N/A | Allowed | Yes | Keep (pinned `search_path=""` in `20270101120000`) |
| 5 | `public.rd_booking_json(p_booking_id text)` | `public` | Yes | `postgres` | `search_path=""` | No | No | Yes | `public.is_rd_firebase_staff()` | Required | N/A | Allowed | Yes | Keep (direct Realtime refresh in `api.ts`; checks `is_rd_firebase_staff()`) |
| 6 | `public.rd_can_override_session_conflict()` | `public` | Yes | `postgres` | `search_path=""` | No | No | Yes | `rd_internal.is_rd_firebase_admin()` / `service_role` | N/A | Required (returns boolean) | Allowed | No | Keep (checks `rd_internal.is_rd_firebase_admin()`) |
| 7 | `public.rd_check_or_claim_staff_session(p_session_id text, p_device_id text, p_device_label text, p_ttl_hours integer)` | `public` | Yes | `postgres` | `search_path=""` | No | No | Yes | `public.is_rd_firebase_staff()` + `rd_internal.current_verified_firebase_uid()` | Required | N/A | Allowed | Yes | Keep for parity (frontend uses Pages `/api/auth/session/*`; checks `current_verified_firebase_uid()`) |
| 8 | `public.rd_close_session_pending_food_pricing(p_payload jsonb, p_mutation_id text, p_client_timestamp timestamp with time zone)` | `public` | Yes | `postgres` | `search_path=public` | No | No | Yes | `public.rd_session_billing_require_staff()` | Required | N/A | Allowed | Yes | Keep (guarded; future pass: pin `search_path=""`) |
| 9 | `public.rd_deduct_wallet_member(p_member_id text, p_amount_inr bigint, p_reason text, p_bill_total_inr bigint, p_idempotency_key text, p_notes text)` | `public` | Yes | `postgres` | `search_path=""` | No | No | Yes | `public.rd_pos_require_staff()` | Required | N/A | Allowed | Yes | Keep (guarded + `search_path=""`) |
| 10 | `public.rd_edit_session_start_time(p_payload jsonb, p_mutation_id text, p_client_timestamp timestamp with time zone)` | `public` | Yes | `postgres` | `search_path=""` | No | No | Yes | `public.is_rd_firebase_staff()` (`rd_internal.is_rd_firebase_admin()` for override) | Required | Required if `overrideConflict=true` | Allowed | Yes | Keep (checks `is_rd_firebase_staff()`, admin for `overrideConflict`, and `mutation_receipts`) |
| 11 | `public.rd_finalize_session_bill(p_payload jsonb, p_mutation_id text, p_client_timestamp timestamp with time zone)` | `public` | Yes | `postgres` | `search_path=public` | No | No | Yes | `public.rd_session_billing_require_staff()` | Required | N/A | Allowed | Yes | Keep (guarded; future pass: pin `search_path=""`) |
| 12 | `public.rd_food_menu_archive_category(p_payload jsonb)` | `public` | Yes | `postgres` | `search_path=public` | No | No | Yes | `public.rd_require_food_menu_firebase_account()` + table trigger `rd_internal.guard_food_menu_admin_write()` | N/A | Required (via trigger in prod; upfront in `20270101120000`) | Allowed | Yes | Refactored in `20270101120000` (upfront admin check + `search_path=""`) |
| 13 | `public.rd_food_menu_archive_item(p_payload jsonb)` | `public` | Yes | `postgres` | `search_path=public` | No | No | Yes | `public.rd_require_food_menu_firebase_account()` + table trigger `rd_internal.guard_food_menu_admin_write()` | N/A | Required (via trigger in prod; upfront in `20270101120000`) | Allowed | Yes | Refactored in `20270101120000` (upfront admin check + `search_path=""`) |
| 14 | `public.rd_food_menu_list_catalog(p_include_inactive boolean)` | `public` | Yes | `postgres` | `search_path=""` | No | No | Yes | `public.rd_require_food_menu_firebase_account()` + table trigger `rd_internal.guard_food_menu_admin_write()` | Required | N/A | Allowed | Yes | Keep (guarded + `search_path=""`) |
| 15 | `public.rd_food_menu_save_category(p_payload jsonb)` | `public` | Yes | `postgres` | `search_path=public` | No | No | Yes | `public.rd_require_food_menu_firebase_account()` + table trigger `rd_internal.guard_food_menu_admin_write()` | N/A | Required (via trigger in prod; upfront in `20270101120000`) | Allowed | Yes | Refactored in `20270101120000` (upfront admin check + `search_path=""`) |
| 16 | `public.rd_food_menu_save_item(p_payload jsonb)` | `public` | Yes | `postgres` | `search_path=public` | No | No | Yes | `public.rd_require_food_menu_firebase_account()` + table trigger `rd_internal.guard_food_menu_admin_write()` | N/A | Required (via trigger in prod; upfront in `20270101120000`) | Allowed | Yes | Refactored in `20270101120000` (upfront admin check + `search_path=""`) |
| 17 | `public.rd_get_booking_food_catalog()` | `public` | Yes | `postgres` | `search_path=public` | No | No | Yes | `public.rd_session_billing_require_staff()` | Required | N/A | Allowed | Yes | Keep (guarded; future pass: pin `search_path=""`) |
| 18 | `public.rd_get_configured_booking_food_ids()` | `public` | Yes | `postgres` | `search_path=public` | No | No | Yes | `public.rd_session_billing_require_staff()` | Required | N/A | Allowed | Yes | Keep (guarded; future pass: pin `search_path=""`) |
| 19 | `public.rd_get_food_menu_access()` | `public` | Yes | `postgres` | `search_path=""` | No | No | Yes | `public.is_rd_firebase_staff()` + `rd_get_current_firebase_role()` | Required (fails closed) | N/A | Allowed | No | Keep (guarded + `search_path=""`) |
| 20 | `public.rd_get_food_menu_role()` | `public` | Yes | `postgres` | `search_path=""` | No | No | Yes | `public.is_rd_firebase_staff()` + `rd_internal.is_rd_firebase_admin()` | Required (returns NULL if unauth) | N/A | Allowed | No | Keep (guarded + `search_path=""`) |
| 21 | `public.rd_get_history_data(p_params jsonb)` | `public` | Yes | `postgres` | `search_path=public` | No | No | Yes | `public.is_rd_firebase_staff()` | Required | N/A | Allowed | Yes | Keep (guarded; future pass: pin `search_path=""`) |
| 22 | `public.rd_get_history_detail(p_id text)` | `public` | Yes | `postgres` | `search_path=public` | No | No | Yes | `public.is_rd_firebase_staff()` | Required | N/A | Allowed | Yes | Keep (guarded; future pass: pin `search_path=""`) |
| 23 | `public.rd_get_session_bill(p_session_id text)` | `public` | Yes | `postgres` | `search_path=public` | No | No | Yes | `public.rd_session_billing_require_staff()` | Required | N/A | Allowed | Yes | Keep (guarded; future pass: pin `search_path=""`) |
| 24 | `public.rd_get_session_consolidated_food(p_session_id text)` | `public` | Yes | `postgres` | `search_path=public` | No | No | Yes | `public.rd_session_billing_require_staff()` | Required | N/A | Allowed | Yes | Keep (guarded; future pass: pin `search_path=""`) |
| 25 | `public.rd_get_session_food_menu()` | `public` | Yes | `postgres` | `search_path=public` | No | No | Yes | `public.rd_session_billing_require_staff()` | Required | N/A | Allowed | Yes | Keep (guarded; future pass: pin `search_path=""`) |
| 26 | `public.rd_get_wallet_expiry_queue(p_limit integer, p_offset integer)` | `public` | Yes | `postgres` | `search_path=""` | No | No | Yes | `public.rd_pos_require_staff()` | Required | N/A | Allowed | Yes | Keep (guarded + `search_path=""`) |
| 27 | `public.rd_get_wallet_home_overview(p_member_limit integer, p_transaction_limit integer, p_expiring_days integer)` | `public` | Yes | `postgres` | `search_path=""` | No | No | Yes | `public.rd_pos_require_staff()` | Required | N/A | Allowed | Yes | Keep (guarded + `search_path=""`) |
| 28 | `public.rd_get_wallet_member_history(p_member_id text, p_limit integer, p_offset integer)` | `public` | Yes | `postgres` | `search_path=""` | No | No | Yes | `public.rd_pos_require_staff()` | Required | N/A | Allowed | Yes | Keep (guarded + `search_path=""`) |
| 29 | `public.rd_get_wallet_member_profile(p_member_id text)` | `public` | Yes | `postgres` | `search_path=""` | No | No | Yes | `public.rd_pos_require_staff()` | Required | N/A | Allowed | Yes | Keep (guarded + `search_path=""`) |
| 30 | `public.rd_link_record_wallet_member(p_record_type text, p_record_id text, p_member_id text)` | `public` | Yes | `postgres` | `search_path=""` | No | No | Yes | `public.rd_pos_require_staff()` | Required | N/A | Allowed | Yes | Keep (guarded + `search_path=""`) |
| 31 | `public.rd_list_pending_food_bills(p_session_ids text[])` | `public` | Yes | `postgres` | `search_path=public` | No | No | Yes | `public.rd_session_billing_require_staff()` | Required | N/A | Allowed | Yes | Keep (guarded; future pass: pin `search_path=""`) |
| 32 | `public.rd_list_session_bills(p_session_ids text[])` | `public` | Yes | `postgres` | `search_path=public` | No | No | Yes | `public.rd_session_billing_require_staff()` | Required | N/A | Allowed | Yes | Keep (guarded; future pass: pin `search_path=""`) |
| 33 | `public.rd_list_unbilled_food_session_ids(p_session_ids text[])` | `public` | Yes | `postgres` | `search_path=public` | No | No | Yes | `public.rd_session_billing_require_staff()` | Required | N/A | Allowed | Yes | Keep (guarded; future pass: pin `search_path=""`) |
| 34 | `public.rd_list_wallet_members(p_search text, p_status text, p_limit integer, p_offset integer)` | `public` | Yes | `postgres` | `search_path=""` | No | No | Yes | `public.rd_pos_require_staff()` | Required | N/A | Allowed | Yes | Keep (guarded + `search_path=""`) |
| 35 | `public.rd_lookup_wallet_phone_matches(p_phone text)` | `public` | Yes | `postgres` | `search_path=""` | No | No | Yes | `public.rd_pos_require_staff()` | Required | N/A | Allowed | Yes | Keep (guarded + `search_path=""`) |
| 36 | `public.rd_mark_due_bookings_ready()` | `public` | Yes | `postgres` | `search_path=public` | No | No | Yes | `public.is_rd_firebase_staff()` | Required | N/A | Allowed | Yes | Keep (guarded; future pass: pin `search_path=""`) |
| 37 | `public.rd_pos_bill_json(p_bill_id uuid)` | `public` | Yes | `postgres` | `search_path=""` | No | No | Yes | `public.is_rd_firebase_staff()` | Required | N/A | Allowed | Yes | Keep (explicit `is_rd_firebase_staff()`; tested directly in PG17 suites) |
| 38 | `public.rd_pos_correct_bill(p_payload jsonb, p_mutation_id text, p_client_timestamp timestamp with time zone)` | `public` | Yes | `postgres` | `search_path=""` | No | No | Yes | `public.rd_pos_require_admin()` | N/A | Required | Allowed | Yes | Keep (guarded + `search_path=""`) |
| 39 | `public.rd_pos_create_bill_with_wallet(p_business_date date, p_customer_name text, p_customer_phone text, p_initial_subtotal_inr integer, p_extension_subtotal_inr integer, p_cash_amount_inr integer, p_upi_amount_inr integer, p_wallet_amount_inr bigint, p_wallet_member_uuid uuid, p_payment_mode text, p_mutation_id text, p_allow_partial_due boolean, p_note text, p_food_subtotal_inr integer)` | `public` | Yes | `postgres` | `search_path=""` | No | No | Yes | `public.rd_pos_require_staff()` | Required | N/A | Allowed | Yes | Keep (guarded + `search_path=""`) |
| 40 | `public.rd_pos_create_bill(p_payload jsonb, p_mutation_id text, p_client_timestamp timestamp with time zone)` | `public` | Yes | `postgres` | `search_path=""` | No | No | Yes | `public.rd_pos_require_staff()` | Required | N/A | Allowed | Yes | Keep (guarded + `search_path=""`) |
| 41 | `public.rd_pos_delete_bill(p_payload jsonb, p_mutation_id text, p_client_timestamp timestamp with time zone)` | `public` | Yes | `postgres` | `search_path=""` | No | No | Yes | `public.rd_pos_require_admin()` | N/A | Required | Allowed | Yes | Keep (guarded + `search_path=""`) |
| 42 | `public.rd_pos_delete_pricing_tier(p_category text, p_setup_id text, p_player_count integer)` | `public` | Yes | `postgres` | `search_path=""` | No | No | Yes | `public.rd_pos_require_admin()` | N/A | Required | Allowed | Yes | Keep (guarded + `search_path=""`) |
| 43 | `public.rd_pos_get_bill(p_bill_id text)` | `public` | Yes | `postgres` | `search_path=""` | No | No | Yes | `public.rd_pos_require_staff()` | Required | N/A | Allowed | Yes | Keep (guarded + `search_path=""`) |
| 44 | `public.rd_pos_get_financial_reconciliation(p_start_date date, p_end_date date)` | `public` | Yes | `postgres` | `search_path=""` | No | No | Yes | `rd_internal.require_rd_admin()` | N/A | Required | Allowed | Yes | Refactored in `20270101120000` (restored `rd_internal.require_rd_admin()` after `20261227150000` regression) |
| 45 | `public.rd_pos_get_financials(p_filter jsonb)` | `public` | Yes | `postgres` | `search_path=""` | No | No | Yes | `public.rd_pos_require_admin()` | N/A | Required | Allowed | Yes | Keep (guarded + `search_path=""`) |
| 46 | `public.rd_pos_get_pricing_rules()` | `public` | Yes | `postgres` | `search_path=""` | No | No | Yes | `public.rd_pos_require_staff()` | Required | N/A | Allowed | Yes | Keep (guarded + `search_path=""`) |
| 47 | `public.rd_pos_list_bills(p_filter jsonb)` | `public` | Yes | `postgres` | `search_path=""` | No | No | Yes | `public.rd_pos_require_staff()` | Required | N/A | Allowed | Yes | Keep (guarded + `search_path=""`) |
| 48 | `public.rd_pos_resolve_payment_split(p_bill_id uuid, p_cash_amount_inr integer, p_upi_amount_inr integer, p_wallet_amount_inr bigint, p_mutation_id text, p_note text)` | `public` | Yes | `postgres` | `search_path=""` | No | No | Yes | `public.rd_pos_require_staff()` | Required | N/A | Allowed | Yes | Keep (guarded + `search_path=""`) |
| 49 | `public.rd_pos_update_pricing_rule(p_category text, p_player_count integer, p_hourly_rate_inr integer, p_extension_rate_inr integer, p_two_hour_rate_inr integer, p_setup_id text, p_is_active boolean, p_duration_options jsonb)` | `public` | Yes | `postgres` | `search_path=""` | No | No | Yes | `public.rd_pos_require_admin()` | N/A | Required | Allowed | Yes | Keep (guarded + `search_path=""`) |
| 50 | `public.rd_pos_upsert_pricing_tier(p_category text, p_setup_id text, p_previous_player_count integer, p_player_count integer, p_duration_options jsonb, p_is_active boolean)` | `public` | Yes | `postgres` | `search_path=""` | No | No | Yes | `public.rd_pos_require_admin()` | N/A | Required | Allowed | Yes | Keep (guarded + `search_path=""`) |
| 51 | `public.rd_reactivate_wallet_member(p_member_id text, p_validity_months integer, p_idempotency_key text, p_reason text)` | `public` | Yes | `postgres` | `search_path=""` | No | No | Yes | `public.rd_pos_require_staff()` | Required | N/A | Allowed | Yes | Keep (guarded + `search_path=""`) |
| 52 | `public.rd_record_session_bill_print_result(p_payload jsonb)` | `public` | Yes | `postgres` | `search_path=public` | No | No | Yes | `public.rd_session_billing_require_staff()` | Required | N/A | Allowed | Yes | Keep (guarded; future pass: pin `search_path=""`) |
| 53 | `public.rd_register_wallet_member(p_payload jsonb, p_idempotency_key text)` | `public` | Yes | `postgres` | `search_path=""` | No | No | Yes | `public.rd_pos_require_staff()` | Required | N/A | Allowed | Yes | Keep (guarded + `search_path=""`) |
| 54 | `public.rd_release_staff_session(p_session_id text)` | `public` | Yes | `postgres` | `search_path=""` | No | No | Yes | `public.is_rd_firebase_staff()` + `rd_internal.current_verified_firebase_uid()` | Required | N/A | Allowed | Yes | Keep for parity (hardened in `20261227120000` watermark update) |
| 55 | `public.rd_reschedule_booking_group(p_payload jsonb, p_mutation_id text, p_client_timestamp timestamp with time zone)` | `public` | Yes | `postgres` | `search_path=public` | No | No | Yes | `public.is_rd_firebase_staff()` | Required | N/A | Allowed | Yes | Keep (checks `is_rd_firebase_staff()`; future pass: pin `search_path=""`) |
| 56 | `public.rd_save_session_billing_draft(p_payload jsonb, p_mutation_id text, p_client_timestamp timestamp with time zone)` | `public` | Yes | `postgres` | `search_path=public` | No | No | Yes | `public.rd_session_billing_require_staff()` | Required | N/A | Allowed | Yes | Keep (guarded; future pass: pin `search_path=""`) |
| 57 | `public.rd_save_session_food_orders(p_payload jsonb, p_mutation_id text, p_client_timestamp timestamp with time zone)` | `public` | Yes | `postgres` | `search_path=public` | No | No | Yes | `public.rd_session_billing_require_staff()` | Required | N/A | Allowed | Yes | Keep (guarded; future pass: pin `search_path=""`) |
| 58 | `public.rd_search_wallet_members(p_query text, p_limit integer, p_offset integer)` | `public` | Yes | `postgres` | `search_path=""` | No | No | Yes | `public.rd_pos_require_staff()` | Required | N/A | Allowed | Yes | Keep (guarded + `search_path=""`) |
| 59 | `public.rd_session_json(p_session_id text)` | `public` | Yes | `postgres` | `search_path=""` | No | No | Yes | `public.is_rd_firebase_staff()` | Required | N/A | Allowed | Yes | Keep (direct Realtime refresh in `api.ts`; checks `is_rd_firebase_staff()`) |
| 60 | `public.rd_staff_dashboard_snapshot()` | `public` | Yes | `postgres` | `search_path=public` | No | No | Yes | `public.is_rd_firebase_staff()` | Required | N/A | Allowed | Yes | Keep (guarded; future pass: pin `search_path=""`) |
| 61 | `public.rd_takeover_staff_session(p_session_id text, p_device_id text, p_device_label text, p_idempotency_key text, p_ttl_hours integer)` | `public` | Yes | `postgres` | `search_path=""` | No | No | Yes | `public.is_rd_firebase_staff()` + `rd_internal.current_verified_firebase_uid()` | Required | N/A | Allowed | Yes | Keep for parity (note: production takeover uses Pages `/api/auth/session/takeover` + Admin revocation) |
| 62 | `public.rd_update_wallet_member_avatar(p_member_id text, p_avatar_url text)` | `public` | Yes | `postgres` | `search_path=""` | No | No | Yes | `public.rd_pos_require_staff()` | Required | N/A | Allowed | Yes | Keep (guarded + `search_path=""`) |
| 63 | `public.rd_update_wallet_member_profile(p_member_id text, p_payload jsonb)` | `public` | Yes | `postgres` | `search_path=""` | No | No | Yes | `public.rd_pos_require_staff()` | Required | N/A | Allowed | Yes | Keep (guarded + `search_path=""`) |
| 64 | `public.rd_update_wallet_member_status(p_member_id text, p_action text, p_reason text)` | `public` | Yes | `postgres` | `search_path=""` | No | No | Yes | `public.rd_pos_require_staff()` | Required | N/A | Allowed | Yes | Keep (guarded + `search_path=""`) |
| 65 | `public.rd_verify_staff_session(p_session_id text, p_session_version bigint, p_ttl_hours integer)` | `public` | Yes | `postgres` | `search_path=""` | No | No | Yes | `public.is_rd_firebase_staff()` + `rd_internal.current_verified_firebase_uid()` | Required | N/A | Allowed | Yes | Keep for parity (checks `current_verified_firebase_uid()`) |
| 66 | `public.rd_wallet_manual_debit(p_member_id text, p_amount_inr bigint, p_reason text, p_idempotency_key text, p_notes text)` | `public` | Yes | `postgres` | `search_path=""` | No | No | Yes | `public.rd_pos_require_staff()` | Required | N/A | Allowed | Yes | Keep (guarded + `search_path=""`) |
| 67 | `public.rd_wallet_record_topup(p_member_uuid uuid, p_amount_inr bigint, p_payment_method text, p_payment_reference text, p_idempotency_key text, p_notes text)` | `public` | Yes | `postgres` | `search_path=""` | No | No | Yes | `public.rd_pos_require_staff()` | Required | N/A | Allowed | Yes | Keep (guarded + `search_path=""`) |

### All 16 RLS-Enabled Tables Without Policies (Fail-Closed Inventory)

| Schema | Table | Live Tuple Est | FORCE RLS | Policies | anon Grants | authenticated Grants | service_role Grants | Assessment |
|---|---|---|---|---|---|---|---|---|
| `public` | `backup_events` | 2748 | No | 0 | NONE | NONE | SELECT,INSERT,UPDATE,DELETE | Intentional fail-closed (RPC / internal only) |
| `public` | `backup_sync_state` | 1 | No | 0 | NONE | NONE | SELECT,INSERT,UPDATE,DELETE | Intentional fail-closed (RPC / internal only) |
| `public` | `member_wallets` | 1 | Yes | 0 | NONE | NONE | SELECT,INSERT,UPDATE,DELETE | Intentional fail-closed (RPC / internal only) |
| `public` | `mutation_receipts` | 2993 | No | 0 | NONE | NONE | SELECT,INSERT,UPDATE,DELETE | Intentional fail-closed (RPC / internal only) |
| `public` | `operational_events` | 2746 | No | 0 | NONE | NONE | SELECT,INSERT,UPDATE,DELETE | Intentional fail-closed (RPC / internal only) |
| `public` | `pos_mutation_receipts` | 9 | No | 0 | NONE | NONE | SELECT,INSERT,UPDATE,DELETE | Intentional fail-closed (RPC / internal only) |
| `public` | `pos_pricing_rule_audit` | 0 | Yes | 0 | NONE | NONE | SELECT,INSERT,UPDATE,DELETE | Intentional fail-closed (RPC / internal only) |
| `public` | `rd_food_menu_audit` | 2 | No | 0 | NONE | NONE | SELECT,INSERT,UPDATE,DELETE | Intentional fail-closed (RPC / internal only) |
| `public` | `wallet_expiry_job_runs` | 1626 | Yes | 0 | NONE | NONE | SELECT,INSERT,UPDATE,DELETE | Intentional fail-closed (RPC / internal only) |
| `public` | `wallet_member_audit` | 3 | Yes | 0 | NONE | NONE | SELECT,INSERT,UPDATE,DELETE | Intentional fail-closed (RPC / internal only) |
| `public` | `wallet_members` | 1 | Yes | 0 | NONE | NONE | SELECT,INSERT,UPDATE,DELETE | Intentional fail-closed (RPC / internal only) |
| `public` | `wallet_transactions` | 2 | Yes | 0 | NONE | NONE | SELECT,INSERT,UPDATE,DELETE | Intentional fail-closed (RPC / internal only) |
| `rd_internal` | `firebase_staff_allowlist` | 3 | No | 0 | NONE | NONE | NONE | Intentional fail-closed (RPC / internal only) |
| `rd_internal` | `staff_device_session_audit` | 0 | Yes | 0 | NONE | NONE | SELECT,INSERT | Intentional fail-closed (RPC / internal only) |
| `rd_internal` | `staff_device_sessions` | 0 | Yes | 0 | NONE | NONE | SELECT,INSERT,UPDATE,DELETE | Intentional fail-closed (RPC / internal only) |
| `rd_internal` | `staff_device_takeover_receipts` | 0 | Yes | 0 | NONE | NONE | SELECT,INSERT | Intentional fail-closed (RPC / internal only) |

### Performance Advisor Summary (Live Table & Index Metrics)

#### Unindexed Foreign Keys (19 Live Advisor Findings Ranked by Table Size / Sequential Scans)

| Table | Foreign Key Constraint | Live Tuples | Seq Scans | Idx Scans | Table Bytes | Priority Recommendation |
|---|---|---|---|---|---|---|
| `public.sessions` | `sessions_parent_session_id_fkey` | 1423 | 58590 | 4445667 | 1114112 | Medium (index if delete/join query plan shows seq scan on FK column) |
| `public.sessions` | `sessions_setup_type_id_fkey` | 1423 | 58590 | 4445667 | 1114112 | Medium (index if delete/join query plan shows seq scan on FK column) |
| `public.bookings` | `bookings_session_id_fkey` | 171 | 60248 | 846768 | 262144 | Medium (index if delete/join query plan shows seq scan on FK column) |
| `public.bookings` | `bookings_setup_type_id_fkey` | 171 | 60248 | 846768 | 262144 | Medium (index if delete/join query plan shows seq scan on FK column) |
| `public.session_food_orders` | `session_food_orders_food_item_id_fkey` | 40 | 42997 | 64199 | 98304 | Medium (index if delete/join query plan shows seq scan on FK column) |
| `public.session_bill_items` | `session_bill_items_source_booking_id_fkey` | 32 | 14 | 115 | 65536 | Low (small table / negligible cost) |
| `public.session_transfers` | `session_transfers_from_station_id_fkey` | 18 | 358 | 257178 | 65536 | Low (small table / negligible cost) |
| `public.session_transfers` | `session_transfers_to_station_id_fkey` | 18 | 358 | 257178 | 65536 | Low (small table / negligible cost) |
| `public.stations` | `stations_setup_type_id_fkey` | 16 | 856278 | 1562721 | 114688 | Medium (index if delete/join query plan shows seq scan on FK column) |
| `public.session_bills` | `session_bills_booking_id_fkey` | 13 | 66 | 122084 | 131072 | Low (small table / negligible cost) |
| `public.sync_conflicts` | `sync_conflicts_mutation_id_fkey` | 13 | 12 | 13 | 81920 | Low (small table / negligible cost) |
| `public.pos_bill_payments` | `pos_bill_payments_correction_id_fkey` | 5 | 25 | 390 | 81920 | Low (small table / negligible cost) |
| `public.pos_bill_payments` | `pos_bill_payments_wallet_transaction_id_fkey` | 5 | 25 | 390 | 81920 | Low (small table / negligible cost) |
| `public.session_pending_food_bills` | `session_pending_food_bills_booking_group_id_fkey` | 0 | 32 | 40124 | 40960 | Low (small table / negligible cost) |
| `public.session_pending_food_bills` | `session_pending_food_bills_booking_id_fkey` | 0 | 32 | 40124 | 40960 | Low (small table / negligible cost) |
| `public.session_pending_food_bills` | `session_pending_food_bills_finalized_bill_id_fkey` | 0 | 32 | 40124 | 40960 | Low (small table / negligible cost) |
| `public.session_pricing_segments` | `session_pricing_segments_origin_session_id_fkey` | 0 | 3 | 1 | 24576 | Low (small table / negligible cost) |
| `public.session_pricing_segments` | `session_pricing_segments_station_id_fkey` | 0 | 3 | 1 | 24576 | Low (small table / negligible cost) |
| `public.session_pricing_segments` | `session_pricing_segments_transfer_id_fkey` | 0 | 3 | 1 | 24576 | Low (small table / negligible cost) |


#### Unused Indexes Ranked by Index Bytes / Table Size (30 Live Advisor Findings — Retain Unless Proven Redundant)

| Table | Index Name | Index Bytes | Idx Scans | Table Rows | Recommendation |
|---|---|---|---|---|---|
| `public.wallet_expiry_job_runs` | `idx_wallet_expiry_job_runs_started` | 81920 | 0 | 1626 | Retain (supports filtered/report/audit/conflict paths; zero scans due to low historical volume) |
| `public.sessions` | `idx_sessions_group_id` | 16384 | 0 | 1423 | Retain (supports filtered/report/audit/conflict paths; zero scans due to low historical volume) |
| `public.bookings` | `idx_bookings_history_cancelled_date` | 16384 | 0 | 171 | Retain (supports filtered/report/audit/conflict paths; zero scans due to low historical volume) |
| `public.booking_groups` | `idx_booking_groups_date_token` | 16384 | 0 | 56 | Retain (supports filtered/report/audit/conflict paths; zero scans due to low historical volume) |
| `public.pos_food_items` | `pos_food_items_category_active_sort_idx` | 16384 | 0 | 24 | Retain (supports filtered/report/audit/conflict paths; zero scans due to low historical volume) |
| `public.pos_food_items` | `pos_food_items_type_active_sort_idx` | 16384 | 0 | 24 | Retain (supports filtered/report/audit/conflict paths; zero scans due to low historical volume) |
| `public.pos_bill_items` | `pos_bill_items_setup_id_idx` | 16384 | 0 | 23 | Retain (supports filtered/report/audit/conflict paths; zero scans due to low historical volume) |
| `public.session_food_order_events` | `session_food_order_events_session_idx` | 16384 | 0 | 22 | Retain (supports filtered/report/audit/conflict paths; zero scans due to low historical volume) |
| `public.session_billing_drafts` | `session_billing_drafts_updated_idx` | 16384 | 0 | 14 | Retain (supports filtered/report/audit/conflict paths; zero scans due to low historical volume) |
| `public.session_bills` | `session_bills_business_date_idx` | 16384 | 0 | 13 | Retain (supports filtered/report/audit/conflict paths; zero scans due to low historical volume) |
| `public.session_bills` | `session_bills_bill_number_idx` | 16384 | 0 | 13 | Retain (supports filtered/report/audit/conflict paths; zero scans due to low historical volume) |
| `public.pos_bill_food_items` | `pos_bill_food_items_food_item_idx` | 16384 | 0 | 11 | Retain (supports filtered/report/audit/conflict paths; zero scans due to low historical volume) |
| `public.pos_bill_deletion_audit` | `pos_bill_deletion_audit_date_idx` | 16384 | 0 | 4 | Retain (supports filtered/report/audit/conflict paths; zero scans due to low historical volume) |
| `public.rd_food_menu_audit` | `idx_rd_food_menu_audit_created` | 16384 | 0 | 2 | Retain (supports filtered/report/audit/conflict paths; zero scans due to low historical volume) |
| `public.wallet_transactions` | `idx_wallet_transactions_wallet_created` | 16384 | 0 | 2 | Retain (supports filtered/report/audit/conflict paths; zero scans due to low historical volume) |
| `public.wallet_transactions` | `idx_wallet_transactions_source` | 16384 | 0 | 2 | Retain (supports filtered/report/audit/conflict paths; zero scans due to low historical volume) |
| `public.wallet_members` | `idx_wallet_members_normalized_name` | 16384 | 0 | 1 | Retain (supports filtered/report/audit/conflict paths; zero scans due to low historical volume) |
| `public.wallet_members` | `idx_wallet_members_normalized_gamer_tag` | 16384 | 0 | 1 | Retain (supports filtered/report/audit/conflict paths; zero scans due to low historical volume) |
| `public.wallet_members` | `idx_wallet_members_member_id_lower` | 16384 | 0 | 1 | Retain (supports filtered/report/audit/conflict paths; zero scans due to low historical volume) |
| `public.wallet_members` | `idx_wallet_members_expiry` | 16384 | 0 | 1 | Retain (supports filtered/report/audit/conflict paths; zero scans due to low historical volume) |
| `public.member_wallets` | `idx_member_wallets_status` | 16384 | 0 | 1 | Retain (supports filtered/report/audit/conflict paths; zero scans due to low historical volume) |
| `public.sessions` | `idx_sessions_origin_session` | 8192 | 0 | 1423 | Retain (supports filtered/report/audit/conflict paths; zero scans due to low historical volume) |
| `public.session_transfers` | `idx_session_transfers_source_session` | 8192 | 0 | 18 | Retain (supports filtered/report/audit/conflict paths; zero scans due to low historical volume) |
| `public.session_transfers` | `idx_session_transfers_target_session` | 8192 | 0 | 18 | Retain (supports filtered/report/audit/conflict paths; zero scans due to low historical volume) |
| `public.pos_bills` | `pos_bills_wallet_member_idx` | 8192 | 0 | 5 | Retain (supports filtered/report/audit/conflict paths; zero scans due to low historical volume) |
| `public.pos_bills` | `pos_bills_receivables_idx` | 8192 | 0 | 5 | Retain (supports filtered/report/audit/conflict paths; zero scans due to low historical volume) |
| `rd_internal.manager_authorization_audit` | `idx_rd_internal_manager_audit_created` | 8192 | 0 | 0 | Retain (supports filtered/report/audit/conflict paths; zero scans due to low historical volume) |
| `public.session_pricing_segments` | `idx_session_pricing_segments_session` | 8192 | 0 | 0 | Retain (supports filtered/report/audit/conflict paths; zero scans due to low historical volume) |
| `public.pos_pricing_rule_audit` | `pos_pricing_rule_audit_created_idx` | 8192 | 0 | 0 | Retain (supports filtered/report/audit/conflict paths; zero scans due to low historical volume) |
| `rd_internal.staff_device_session_audit` | `staff_device_session_audit_uid_idx` | 8192 | 0 | 0 | Retain (supports filtered/report/audit/conflict paths; zero scans due to low historical volume) |


- **Anonymous Public Display Audit (`public.get_public_display()`):**
  - Inspected live SQL body: selects `display_profiles` (`id, name, selectedStationIds, showUpcoming, layoutMode, updatedAt`), active/paused `sessions`, and scheduled/ready `bookings`, explicitly hardcoding `customerName = 'Customer'` / `'Booking'` and omitting phones, emails, member IDs, wallet IDs, billing/payment totals, food items, and staff UIDs.
  - Verified clean in both live anon REST checks and PG17 populated display suite (`test-postgrest-session-and-display-privacy.mjs` `4/4` & `test-security-gate-negative.mjs` `6/6`). **Keep as-is.**
- **Device-Session Enforcement Audit & Critical Bug Caught Locally:**
  - In live production (`20261226172557`), `rd_internal.current_device_session_version_valid()` is not wired into `is_rd_firebase_staff()` / `is_rd_firebase_admin()`, `rd_internal.staff_device_sessions` has `0` rows, and Cloudflare Pages Functions lack backend service secrets, so single-device revocation is inactive on live PostgREST today.
  - Pending local `20261227120000_rd_device_session_postgrest_enforcement.sql` wires `rd_internal.is_caller_device_session_authorized(base.uid)` into `rd_internal.current_verified_firebase_uid()`, protecting `is_rd_firebase_staff()`, `is_rd_firebase_admin()`, POS/Wallet/Session RPCs, and RLS policies once applied and enforced (`require_session_ver = true` watermark). Before custom-claim minting activates, callers omitting `session_ver` are still permitted unless `auth_time` predates takeover/signout — a deliberate backward-compatibility trade-off documented in the migration.
  - **Regression Caught & Repaired:** `20261227120000` inadvertently ran `REVOKE ALL ... FROM authenticated` on `rd_internal.is_rd_firebase_staff()` and `rd_internal.is_rd_firebase_admin()`, which broke `SECURITY INVOKER` public wrappers and RLS policies (`42501 permission denied for function is_rd_firebase_admin`). Fixed forward in `supabase/migrations/20270101120000_rd_security_gate_hardening.sql`.
- **`auth.role()` Usage Review (`27` functions, `0` RLS policies):**
  - `0` of `32` RLS policies use `auth.role()` (all `30` `public` policies use `is_rd_firebase_staff()`; `2` `rd_internal` deny policies use `false`).
  - `27` live `SECURITY DEFINER` functions contain `auth.role()` solely for `service_role` vs Firebase `authenticated` branching (plus `current_verified_firebase_uid()` already refactored by `pg_get_functiondef` semantics in `20261227120000` / kept compatible in Supabase PostgREST). All newly modified/refactored functions in `20270101120000` replace `auth.role()` with explicit `coalesce(nullif(auth.jwt() ->> 'role', ''), nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '')` checks.
- **Extension Review (`pg_net` in `public`):**
  - Installed version `0.20.4` with `relocatable = false`. Active `pg_cron` jobs `rd-dashboard-edge-jobs` (`* * * * *`, calls `rd_trigger_scheduled_edge_jobs()` with `search_path=public, vault, net`) and `rd_wallet_expiry_sweep` (`*/5 * * * *`) depend on it. **Retain in `public` — do not drop or relocate.**
- **Local Security Remediations Applied in `supabase/migrations/20270101120000_rd_security_gate_hardening.sql`:**
  1. **Closed unguarded `authenticated` execute gap on `public.rd_session_has_unbilled_food(text)`** introduced in `20261227150000`: added fail-closed staff/`service_role` check inside the body, pinned `SET search_path = ''`, and revoked `authenticated` execute (internal callers invoke via `SECURITY DEFINER`).
  2. **Fixed Admin -> Staff RBAC regression on `public.rd_pos_get_financial_reconciliation(date, date)`** introduced in `20261227150000`: restored `rd_internal.require_rd_admin()` while retaining all voided/wallet reconciliation fields and `SET search_path = ''`.
  3. **Restored `authenticated` execute on `rd_internal.is_rd_firebase_staff()` and `rd_internal.is_rd_firebase_admin()`** broken by `20261227120000`, keeping `PUBLIC` and `anon` revoked.
  4. **Enforced upfront `rd_internal.require_rd_admin()`** before row locking/probing and pinned `SET search_path = ''` across `rd_food_menu_save_category`, `rd_food_menu_save_item`, `rd_food_menu_archive_category`, and `rd_food_menu_archive_item`.
  5. **Pinned `SET search_path = ''`** cleanly on `rd_food_catalog_version()`, `rd_backup_status()`, and `rd_session_billing_require_staff()`.
- **Remaining Security Risks Until Cutover:**
  - Production remains on `20261226172557` until the 3 pending migrations (`20261227120000`, `20261227150000`, `20270101120000`) are applied cleanly in order.
  - `24` remaining live `authExec=true` functions (e.g., `rd_auto_end_midnight_sessions`, `rd_get_history_data`, `rd_reschedule_booking_group`, `rd_staff_dashboard_snapshot`, session billing RPCs) still carry `SET search_path = 'public'` in production and `rd_pos_bill_json(uuid)` / `rd_session_bill_json(uuid)` retain guarded `authenticated` execute for PG17 test compatibility; schedule search-path cleanup only after verified baseline cutover.

---

## C. CI/CD Pipeline

- **GitHub Repository & Actions Execution Status:**
  - Repo: `rudradave12/rd-time-dashboard`, branch `main` @ `9238415` (+ local uncommitted changes; not pushed).
  - Latest remote workflow run `52939615367` (`Deploy RD Time Dashboard to Cloudflare Pages`, push `main` @ `9238415`, `2026-12-31T09:27:25Z`): Steps 1–10 succeeded, **Step 11 (`Deploy to the existing Cloudflare Pages project`) failed** (`conclusion = failure`). CodeQL run `52939614817` succeeded.
  - Repository secrets, repository variables, and `main` branch protection rules could not be inspected remotely (`gh` CLI not installed and unauthenticated GitHub REST API lacks admin metadata scope -> **BLOCKED**).
- **Cloudflare Pages Live Config (`rd-dashboard-web`):**
  - Connected GitHub repo `rudradave12/rd-time-dashboard`, `production_branch = "main"`, `deployments_enabled = true`, `production_deployments_enabled = true`, `preview_deployment_setting = "none"`.
  - Build command: `npm --workspace=@rd-dashboard/shared run build && npm --workspace=@rd-dashboard/client run build`; output: `client/dist`.
  - Live deployment `a0c70052-164b-436e-b11d-2b058250dae0` (`2026-12-19T06:02:21Z`, trigger `ad_hoc`, commit `af29c494`, **`commit_dirty = true`** — stale vs `9238415` and not traceable to a clean CI commit).
  - Environment variable inventory (names only): BOTH `production` and `preview` define all `9` client `VITE_*` keys (`VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_APP_ID`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_MEASUREMENT_ID`, `VITE_FIREBASE_MESSAGING_SENDER_ID`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_STORAGE_BUCKET`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_SUPABASE_URL`). **Server-side Pages Functions variables/secrets (`SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`/`SUPABASE_SERVICE_ROLE_KEY`, `FIREBASE_PROJECT_ID`, `FIREBASE_ADMIN_REVOCATION_ENABLED`, Google service account credentials) are absent from Cloudflare.**
- **Local Pipeline Hardening & Duplicate Deployment Prevention:**
  - Updated `.github/workflows/deploy-cloudflare-pages.yml` cleanly to:
    1. Trigger `pull_request` on `main` in addition to `push` and `workflow_dispatch`, using deterministic `npm ci --no-audit --no-fund` and PR concurrency cancellation.
    2. Split into gated `verify` -> `deploy` (`needs: verify`) jobs adding `npm audit --omit=dev`, `npx tsc --noEmit -p functions/tsconfig.json`, and `node scripts/test-cloudflare-pages-functions.mjs` before deploy.
    3. Fail fast in `deploy` before building if any required `VITE_FIREBASE_*`, `VITE_SUPABASE_*`, `CLOUDFLARE_API_TOKEN`, or `CLOUDFLARE_ACCOUNT_ID` value is empty (never printing secrets), verify `rd-time-web` App ID presence inside `client/dist/assets`, and deploy cleanly with `--commit-dirty=false`.
  - Updated `scripts/security-audit-gate.mjs` to block leaked `SUPABASE_SECRET_KEY`, `GOOGLE_SERVICE_ACCOUNT_JSON`, and loopback Auth Emulator URLs (`127.0.0.1:9099` / `localhost:9099`) in production bundles.
  - **Duplicate Deployment Resolution (Action Required):** Both Cloudflare Pages automatic Git deploys (`deployments_enabled = true`) and GitHub Actions `deploy-cloudflare-pages.yml` currently target `push: main`. Choose one canonical deployer: recommended is keeping GitHub Actions as canonical (disable automatic Git production builds in Cloudflare Dashboard after setting `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, and `VITE_FIREBASE_API_KEY` in GitHub Secrets), or set GitHub variable `DISABLE_ACTIONS_CLOUDFLARE_DEPLOY=true` with branch protection requiring `verify` if using Cloudflare Git Integration.
  - **Preview Pipeline:** `impl/backend-prod-readiness-20261226` or any PR branch requires changing Cloudflare `preview_deployment_setting` (currently `"none"`) with explicit owner approval before automated preview deploys can run.
- **Local CI / Pipeline Verification Results (Post Final Local Edits):**
  - `npm run lint` (`@rd-dashboard/client` `tsc --noEmit`): **PASS** (`exit 0`)
  - `npx tsc --noEmit -p functions/tsconfig.json`: **PASS** (`exit 0`)
  - `npm run build:database`, `npm run build:server`, `npm --workspace=@rd-dashboard/shared run build`, `npm --workspace=@rd-dashboard/client run build`: **PASS** (`exit 0`, `8.79s`, `94` files)
  - `node scripts/security-audit-gate.mjs`: **PASS** (`exit 0`, `94` files, `0` `.map`, `0` violations)
  - `npm audit --omit=dev`: **PASS** (`exit 0`, `0` production vulnerabilities)
  - `node scripts/prepare-ci-db.mjs`: **PASS** (`16` stations, `6` setup types)
  - `npm test` wrapper note: On Windows, `npm test` failed to spawn `sh` (`package.json` uses `sh -c ...`, which targets Linux GitHub Actions); running every constituent script directly under `TZ=Asia/Kolkata` achieved **0 failures** across all 16 checks: `test-production-readiness` (`59/59`), `test-time-presentation` (`46/46`), `test-midnight-and-operations-boundary` (`48/48`), `test-session-availability-and-state` (`38/38`), `run-ts-unit-tests` (`297/297`), `test-pos-billing` (`10/10`), `test-pos-exports` (`5/5`), `test-pos-db-migrations` (`7/7`), `test-digital-wallet-migration` (`PASS`), `test-booking-food-and-payment` (`10/10`), `test-backend-integration-reconciliation` (`4/4`), `test-history-integrity` (`10/10`), `test-next-available-mode --unit-only` (`15/15`), `test-upgrade-regressions` (`10/10`), `security-audit-gate` (`PASS`), and server `tsx --test` (`30/30`), plus `test-availability-and-responsive-fixes` (`PASS`).
  - `node scripts/test-cloudflare-pages-functions.mjs` (`wrangler pages dev client/dist`): **PASS** (`16/16`)

---

## D. Database Readiness

- **Migration State:**
  - Production head: `20261226172557` (`81` applied migrations; zero unapproved changes).
  - Pending local forward-only migrations (`3` files, apply strictly in version order):
    1. `20261227120000_rd_device_session_postgrest_enforcement.sql`
    2. `20261227150000_rd_member_activity_ledger_and_void_integrity.sql`
    3. `20270101120000_rd_security_gate_hardening.sql`
- **Local Baseline Replay & Runtime Limitation:**
  - `node scripts/test-postgres17-full-replay.mjs` on PostgreSQL `17.10`: **Complete production-baseline replay `11/11 PASS`** (`live-prod-schema-complete-baseline.sql` -> all 7 `20261226*` -> `20261227120000` -> `20261227150000` -> `20270101120000`), read-only inspection SQL `PASS`. (Empty-DB replay `65/81` reflects historical remote-applied migration ordering drift before snapshot.)
  - **PostgREST Runtime Distinction (`PARTIAL`):** Local host lacks `docker`, `supabase` CLI, and standalone `postgrest` binary. Multi-table, RPC, JWT claim, role, and Realtime checks in `test-real-db-35-scenarios-and-browser-e2e.mjs` used the custom SQL bridge `tests/pg17/lib/pg17-postgrest-bridge.mjs` against real PostgreSQL `17.10` transactions (`SET LOCAL ROLE`), not a live standalone PostgREST daemon.
- **Security Gate & Accounting Regression Results (Isolated PostgreSQL `17.10`):**
  - `node tests/pg17/test-security-gate-negative.mjs`: **`6/6 PASS`** (post final migration & negative-test edit — anon, staff-on-admin across all 13 admin RPCs incl. restored `rd_pos_get_financial_reconciliation` and early food-menu writes, forged UID / wrong `iss` / wrong `aud` / anonymous provider / spoofed role claim, stale/wrong `session_ver`, revoked internal helpers & direct private tables `42501`, duplicate `mutation_id` & duplicate wallet `REVERSAL` block).
  - `node scripts/test-postgres17-validation.mjs`: **`16/16 PASS`**
  - `node tests/pg17/test-member-activity-accounting-integrity.mjs`: **`5/5 PASS`**
  - `node tests/pg17/test-postgrest-session-and-display-privacy.mjs`: **`4/4 PASS`**
  - `node tests/pg17/test-real-db-35-scenarios-and-browser-e2e.mjs`: **`35/35 PASS`** (`E01–E06`, `S01–S35`, `I01–I07`, `RD-000001` untouched)
  - `node scripts/test-rd-internal-schema-usage.mjs`: **`21/21 PASS`** *(ran on PG17 prior to appending `20270101120000` migration check)*
  - `node tests/pg17/test-phase2-3-rbac-pricing.mjs` (`5/5`), `test-phase-e-manual-debit.mjs` (`4/4`), `test-phase5to7-linking-history-audit.mjs` (`6/6`), `node scripts/test-digital-wallet-repair-pg17.mjs` (`12/12`): **PASS** *(pre-`20270101120000` baseline stacks)*
  - Browser E2E suites: `test-pos-browser-responsive` (`11/11`), `test-mobile-responsive-hardening` (`222/222`), `test-digital-wallet-browser-e2e` (`11/11`), `test-member-ledger-crosspage-e2e` (`4/4`): **PASS**
  - Temporary PG `17.10` cluster cleanly shut down and deleted (`pg_isready 127.0.0.1:55439 -> exit 2`).
- **Production Safety Verification (Pre & Post Work Read-Only Audit):**
  - Supabase `dlswlqfmxmcbqtdzsfjf`: `81` migrations @ `20261226172557`, `newLocalMigrationsInProd=0`, `sessions=1423`, `bookings=171`, `pos_bills=5`, `session_bills=13`, `wallet_members=1`, `wallet_transactions=2`, `wallet_member_audit=3`, `RD-000001 = ACTIVE / ₹1,000` unchanged.
  - Cloudflare `rd-dashboard-web`, Firebase Auth/Console, and GitHub `main` remote remained completely untouched.
- **Production Cutover Backup & Rollback Strategy (When Approved):**
  1. Take/confirm a fresh physical Supabase backup/PITR checkpoint on `dlswlqfmxmcbqtdzsfjf` and record pre-cutover row counts + `RD-000001` state.
  2. Do **not** apply `20261227120000` and `20261227150000` without `20270101120000_rd_security_gate_hardening.sql` immediately behind them in the same maintenance window (prevents the temporary `rd_internal` grant revocation and `rd_pos_get_financial_reconciliation` RBAC regression).
  3. Keep `rd_internal.staff_device_auth_watermarks.require_session_ver = false` initially until Cloudflare Pages Functions runtime secrets (`SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `GOOGLE_SERVICE_ACCOUNT_JSON`, `FIREBASE_ADMIN_REVOCATION_ENABLED`) are configured and custom-claim `session_ver` minting is verified in preview.
  4. Rollback plan: restore pre-cutover Supabase backup/PITR snapshot if schema/data rollback is required, or run forward-only hotfix migration; never edit historical `<= 20261226172557` files.

---

## E. Final Acceptance Matrix

| # | Release Gate | Status | Evidence & Remaining Gap |
|---|---|---|---|
| 1 | Firebase application identity verified | **`PASS`** | `rd-time-management-web` (`158103083115`) and `rd-time-web` (`1:158103083115:web:6c3d11245833952654392e`) confirmed across source, CI workflow, Cloudflare env keys, and rebuilt `client/dist/assets/*.js`. |
| 2 | Firebase production sign-in verified | **`BLOCKED`** | Local Emulator + Chromium login passed (`5/5`, `E01–E06`), but repaired build is not deployed and operator credentials/CLI session (`401`) are unavailable for live sign-in. |
| 3 | Admin/staff authorization verified | **`PARTIAL`** | All 3 UIDs active in live Supabase allowlist & enforced across PG17/Emulator/negative suite (`6/6`, `E06`, `S09`, `S35`); live Firebase Console account metadata `BLOCKED` (`401`). |
| 4 | Supabase `SECURITY DEFINER` audit completed | **`PASS`** | Full 67+3+1 SQL body, owner, search-path, grant & guard audit completed; 3 verified local regressions fixed in `20270101120000`. |
| 5 | RLS and direct grants verified | **`PASS`** | All 48 RLS tables, 32 policies, and 16 fail-closed no-policy tables audited live & negative-tested in PG17 (`6/6`, `21/21`). |
| 6 | Device-session enforcement verified | **`PARTIAL`** | Verified in PG17 (`4/4`, `6/6`) and mocked Pages Functions (`16/16`); pending production migration cutover & unconfigured live Cloudflare Pages Functions runtime secrets. |
| 7 | Private data access verified | **`PASS`** | `public.get_public_display()` verified PII-free in live DB & PG17 (`4/4`); private financial/audit/wallet/internal tables verified `42501` fail-closed. |
| 8 | Member accounting and wallet consistency verified | **`PARTIAL`** | `35/35` E2E + `5/5` accounting + `12/12` wallet + `4/4` cross-page passed on real PG `17.10`, using custom `pg17-postgrest-bridge.mjs` due to missing local `docker`/`postgrest`. |
| 9 | GitHub Actions workflow verified | **`PARTIAL`** | `deploy-cloudflare-pages.yml` audited and hardened locally and constituent checks passed (`lint`, `functions` tsc, builds, `security-audit-gate`, unit/domain/Pages Functions tests); remote Actions Secrets/branch protection uncheckable and fixed workflow unexecuted remotely without push. |
| 10 | Cloudflare Pages source/build/deployment integration verified | **`PARTIAL`** | GitHub repo, `client/dist`, build command & 9 `VITE_*` keys confirmed read-only; live deploy `af29c494` is `commit_dirty=true` & stale, duplicate Git+Actions deploy conflict needs operator choice, and backend Pages secrets are absent. |
| 11 | Preview pipeline verified | **`BLOCKED`** | Cloudflare `preview_deployment_setting` is `"none"`; creating/updating preview settings or deploying unauthorized preview prohibited in this phase. |
| 12 | Production migration readiness verified | **`PARTIAL`** | Clean `11/11` baseline replay & `6/6` negative gate passed locally on PG `17.10`; `20261227120000`, `20261227150000`, and `20270101120000` intentionally await controlled operator cutover. |
| 13 | Production remains unchanged | **`PASS`** | Pre/post read-only checks confirm Supabase (`81` migrations @ `20261226172557`, `RD-000001 = ₹1,000`), Cloudflare `rd-dashboard-web`, Firebase, and remote `main` untouched. |

### Known Limitations
- Standalone Docker / Supabase CLI / `postgrest` binary was not present on the workstation; PostgREST routing and RPCs were validated locally through PostgreSQL `17.10` transactions (`pg17-postgrest-bridge.mjs`) and live `wrangler pages dev` Functions tests rather than a local PostgREST daemon.
- Firebase Console user disabled/email attributes, GitHub Actions Secrets/Variables/branch-protection settings, and live preview/production browser login could not be verified without external operator sessions/credentials and explicit release authorization.

**UI/UX WORK STATUS: WAITING FOR RELEASE GATE**

Remaining external blockers required before marking `READY`:
1. Commit and push the verified local changes (including `.github/workflows/deploy-cloudflare-pages.yml`, Firebase auth/config hardening, and `20270101120000_rd_security_gate_hardening.sql`) after owner review.
2. Provision GitHub Secrets (`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `VITE_FIREBASE_API_KEY`), resolve the duplicate Cloudflare Git vs Actions deploy path, enable an authorized Cloudflare Preview deployment for verification, and configure Pages Functions runtime secrets (`SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `FIREBASE_PROJECT_ID`, `FIREBASE_ADMIN_REVOCATION_ENABLED`, and Google service account credentials).
3. Take a verified Supabase backup and apply `20261227120000`, `20261227150000`, and `20270101120000` in sequence on `dlswlqfmxmcbqtdzsfjf`.
4. Run human-operated live sign-in smoke (`scripts/smoke-live-auth-browser.mjs`) across Admin and Staff (`WzebEkJzcSWHjTqi1nk48Q7uPN02`) accounts on the repaired preview/production deployment and confirm Firebase Console account status.

---

## F. Urgent Staff Login Role-Verification Incident Repair (Request A/B Capture & Real Pages Runtime Verification)

**Incident Audit Updated (IST):** `2027-01-01 14:58 IST`
**Observed Error Banner:** `"Firebase sign-in succeeded, but the staff permission verification service could not be reached. Check your network connection or try again."`

### 1. Exact Browser Environment
- **Local Vite Dev Server (prior to fix):** `http://localhost:3000/` (`client/vite.config.ts` running Vite `v6.x` reading `.env` with `VITE_FIREBASE_PROJECT_ID=rd-time-management-web`, `VITE_FIREBASE_APP_ID=1:158103083115:web:6c3d11245833952654392e`, `VITE_SUPABASE_URL=https://dlswlqfmxmcbqtdzsfjf.supabase.co/rest/v1/`, `VITE_SUPABASE_PUBLISHABLE_KEY` prefix `sb_publishab...` length 46).
- **Local Cloudflare Pages Functions Runtime (prior to fix & post-fix):** `wrangler pages dev client/dist` bound on `http://127.0.0.1:<ephemeral-port>` with `compatibility_date = "2026-09-15"` (`wrangler.toml`) and static SPA `_redirects` (`/* /index.html 200`).
- **Cloudflare Production (read-only audit via Cloudflare plugin + headless Chromium):** `https://rd-dashboard-web.pages.dev/` (deployment `a0c70052-164b-436e-b11d-2b058250dae0`, `2026-12-19T06:02:21.202573Z`, `commit_hash = af29c494...`, `commit_dirty = true`, `uses_functions = false`, serving older bundle `assets/index-Do9nJ_c9.js`).

### 2. Direct Supabase RPC Result (Request A: `POST /rest/v1/rpc/rd_get_current_firebase_role`)
- **Status:** **`PASS` (CORS + PostgREST reachability on workstation; `PARTIAL` across client browser bug & client-network isolation)**
- **Live Browser & Node Probes against `https://dlswlqfmxmcbqtdzsfjf.supabase.co/rest/v1/rpc/rd_get_current_firebase_role`:**
  - `OPTIONS` preflight (Origins `http://localhost:3000` and `https://rd-dashboard-web.pages.dev`): HTTP `200`, `access-control-allow-origin: *`, `access-control-allow-headers: apikey,authorization,content-type`, `sb-project-ref: dlswlqfmxmcbqtdzsfjf`.
  - `POST` with `apikey` + invalid JWT `Bearer invalid.jwt.token`: HTTP `401`, `access-control-allow-origin: https://rd-dashboard-web.pages.dev`, `proxy-status: PostgREST; error=PGRST301`, body `{"code":"PGRST301","details":null,"hint":null,"message":"JWT cryptographic operation failed"}`.
- **Browser Module Bug Reproduced in Chromium (`diag_illegal_invocation.mjs` on `localhost:3000`):**
  - Calling `resolveVerifiedAccountRoleFromRpc` inside Chromium without a custom `fetchImpl` triggered **3/3 `NETWORK_ERROR` (`httpStatus: 0`)** attempts returning `"Firebase sign-in succeeded, but the staff permission verification service could not be reached. Check your network connection or try again."` even though direct `window.fetch(...)` to the exact same Supabase URL reached PostgREST (`401 PGRST301`)!
  - Root code defect in `client/src/services/staffRoleModel.ts`: `const fetchImpl = args.fetchImpl ?? fetch;` followed by `await args.fetchImpl(...)` invoked Chromium's native `Window.prototype.fetch` as a method on `args` (`this === args !== window`), throwing `TypeError: Failed to execute 'fetch' on 'Window': Illegal invocation`, which `invokeRoleRpcDirect` caught as `NETWORK_ERROR` (`httpStatus: 0`)!

### 3. Cloudflare Fallback Result (Request B: `POST /api/auth/role`)
- **Live Production (`https://rd-dashboard-web.pages.dev/api/auth/role`):** **`FAIL`** — HTTP `405 Method Not Allowed` (`Content-Length: 0`, `uses_functions: false` on stale Dec 19 deploy `a0c70052`; `GET /api/health` returned `200 text/html`). Furthermore, Cloudflare `rd-dashboard-web` (`production` & `preview`) currently defines only the 9 `VITE_*` variables and does NOT set non-prefixed `SUPABASE_URL` / `SUPABASE_PUBLISHABLE_KEY` / `SUPABASE_SECRET_KEY`.
- **Local Vite Dev (`http://localhost:3000/api/auth/role` prior to fix):** **`FAIL`** — HTTP `404 Not Found` (`Content-Length: 0`, because `client/vite.config.ts` served only the SPA without `/api` middleware or proxy).
- **Local `wrangler pages dev client/dist` matching live Cloudflare env vars (`VITE_SUPABASE_*` only, prior to fix):** **`FAIL`** — `POST /api/auth/role` with Bearer token returned HTTP `503` `{"code":"SUPABASE_NOT_CONFIGURED","error":"Supabase role verification backend is not configured."}` because `resolveBackendConfig()` in `functions/_lib/edgeSession.ts` only checked `env.SUPABASE_URL` / `env.SUPABASE_PUBLISHABLE_KEY` and ignored `VITE_SUPABASE_URL` / `VITE_SUPABASE_PUBLISHABLE_KEY`. And `client/src/services/staffRoleModel.ts` previously swallowed non-`AUTH/403` fallback failures (including `404`/`405`/`500`/`503 SERVER_UNAVAILABLE`) back into Request A's `NETWORK_ERROR` message.

### 4. Confirmed Root Cause
1. **Request A browser runtime bug (`client/src/services/staffRoleModel.ts`):** `const fetchImpl = args.fetchImpl ?? fetch; await args.fetchImpl(...)` bound `args` as `this` on native `Window.prototype.fetch` in Chromium, causing `TypeError: Illegal invocation` caught as `NETWORK_ERROR` (`httpStatus: 0`), emitting `"Firebase sign-in succeeded, but the staff permission verification service could not be reached. Check your network connection or try again."` across all 3 retry attempts.
2. **Request B unrouted / misbound fallback across all three runtimes:**
   - **Live Cloudflare (`rd-dashboard-web.pages.dev`):** Still on Dec 19 deploy `a0c70052` (`uses_functions: false`, missing `functions/api/auth/role.ts` -> HTTP `405`) and lacks non-`VITE_` `SUPABASE_URL` / `SUPABASE_PUBLISHABLE_KEY`.
   - **`functions/_lib/edgeSession.ts` (`resolveBackendConfig`):** Required `SUPABASE_URL` / `SUPABASE_PUBLISHABLE_KEY` without safe fallback to Cloudflare's configured `VITE_SUPABASE_URL` / `VITE_SUPABASE_PUBLISHABLE_KEY` / `VITE_FIREBASE_PROJECT_ID` (`503 SUPABASE_NOT_CONFIGURED`).
   - **Local Vite (`client/vite.config.ts`):** Served no `/api/auth/role` middleware or proxy (`HTTP 404`).
   - **Fallback & status masking (`staffRoleModel.ts` & `functions/api/auth/role.ts`):** `role.ts` did not validate JSON request bodies, verify Firebase JWT signatures/claims against Google JWKS before forwarding, or guard unexpected exceptions with `500` JSON; and `staffRoleModel.ts` silently fell back to Request A's `NETWORK_ERROR` message when Request B returned `404`, `405`, `500`, or `503 SERVER_UNAVAILABLE`.

### 5. Exact Files Changed
- `client/src/services/staffRoleModel.ts` — Added `resolveFetchImpl(...)` so native `fetch` always runs unbound via `globalThis.fetch(input, init)` without `Illegal invocation`; added accurate HTTP status classifications (`401`, `403`, `404`/`405` missing/not routed, `500` non-retryable server/function error, `502`/`503`/`504`/`429` transient unavailable); ensured Request B (`/api/auth/role`) never silently swallows `404`, `405`, `500`, `503`, or network failures.
- `functions/_lib/edgeSession.ts` — Added safe fallback in `resolveBackendConfig()` to public `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, and `VITE_FIREBASE_PROJECT_ID` when unprefixed vars are absent (while keeping `SUPABASE_SECRET_KEY` / Google SA strictly non-`VITE_`); updated `verifyFirebaseJwtEdge()` to signal `unavailable: true` on JWKS fetch failures separately from invalid/expired JWTs; mapped HTTP `401`/`403`/`404`/`405` cleanly in `callSupabaseRpcWithCallerToken()`.
- `functions/api/auth/role.ts` — Added top-level `try/catch` (`500 INTERNAL_FUNCTION_ERROR`), JSON body validation via `readJsonObjectBody()` (`400 VALIDATION_ERROR`), and `verifyFirebaseJwtEdge()` RS256 + `iss`/`aud`/`sub`/non-anonymous verification (`401`/`503`) before forwarding the verified token to Supabase `rd_get_current_firebase_role()`.
- `client/devAuthRolePlugin.ts` & `client/vite.config.ts` — Added fail-closed local Vite dev middleware for `POST /api/auth/role` (plus optional `RD_DEV_API_PROXY` support when proxying to local `wrangler pages dev`); build output (`apply: 'serve'`) excludes all dev middleware from `client/dist`.
- `client/src/services/staffRoleService.test.ts` — Added regression tests for strict-receiver `Window.fetch`, non-JSON `404` fallback, JSON `500` fallback, `SUPABASE_NOT_CONFIGURED` `503` fallback, and direct `404`/`500` error classifications.
- `scripts/test-cloudflare-pages-functions.mjs` — Added `test 17` verifying `/api/auth/role` under public-only `VITE_SUPABASE_*` bindings without `SUPABASE_SECRET_KEY`, and expanded `test 16` with `400` malformed JSON, `401` wrong-audience, and `401 PGRST303` expired-token assertions.
- `tests/pg17/test-login-role-paths-wrangler-e2e.mjs` — Added end-to-end Chromium + real `wrangler pages dev client/dist` + isolated PG `17.10` + Firebase Auth Emulator RS256 gateway suite exercising BOTH Request A and Request B independently across all 3 supplied UIDs + negative cases + Vite middleware parity.

### 6. Exact Fix Implemented
- Native `fetch` is wrapped via `resolveFetchImpl` (`globalThis.fetch(input, init)`) so browser Request A calls never fail with `Illegal invocation`.
- Request B (`/api/auth/role` Cloudflare Pages Function) validates JSON body (`400`), verifies Firebase JWT RS256 signature & `rd-time-management-web` claims (`401`, or `503` if JWKS unreachable), resolves Supabase URL/publishable key from either `SUPABASE_*` or public `VITE_SUPABASE_*` bindings, queries Supabase `rd_get_current_firebase_role()` with the caller's token (`42501` fallback to `is_rd_firebase_admin`/`is_rd_firebase_staff`), and propagates accurate HTTP `200`/`401`/`403`/`404`/`500`/`503` JSON responses without leaking secrets or silently failing.
- Local Vite dev mirrors `/api/auth/role` via `createDevAuthRolePlugin` (`apply: 'serve'`). Zero UI/UX components, layouts, themes, RLS policies, or existing migrations were weakened or modified.

### 7. Runtime Configuration Requirements
- **Mandatory for `/api/auth/role` Cloudflare Pages Function:** `SUPABASE_URL` (falls back to `VITE_SUPABASE_URL` if unset), `SUPABASE_PUBLISHABLE_KEY` (falls back to `VITE_SUPABASE_PUBLISHABLE_KEY` if unset), and `FIREBASE_PROJECT_ID` (defaults to `rd-time-management-web` or falls back to `VITE_FIREBASE_PROJECT_ID`). Explicitly binding non-`VITE_` `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, and `FIREBASE_PROJECT_ID` on Cloudflare Pages `rd-dashboard-web` is recommended for clarity.
- **Required ONLY for `/api/auth/session/*`, `/api/health` readiness, and device takeover revocation:** `SUPABASE_SECRET_KEY`, `FIREBASE_ADMIN_REVOCATION_ENABLED`, and Google service account credentials (`GOOGLE_SERVICE_ACCOUNT_JSON` or `FIREBASE_SERVICE_ACCOUNT_CLIENT_EMAIL` + `FIREBASE_SERVICE_ACCOUNT_PRIVATE_KEY`).
- **Build-time public `rd-time-web` vars:** `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID=rd-time-management-web`, `VITE_FIREBASE_APP_ID=1:158103083115:web:6c3d11245833952654392e`, `VITE_FIREBASE_MESSAGING_SENDER_ID=158103083115`, `VITE_FIREBASE_STORAGE_BUCKET`, `VITE_FIREBASE_MEASUREMENT_ID`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`.

### 8. Test Evidence and Pass/Fail Counts (Post Final Edits)
| Check | Scope / Runtime | Outcome | Count |
|---|---|---|---|
| `npm run lint` (`client` `tsc --noEmit`) | TypeScript client + `devAuthRolePlugin.ts` | **`PASS`** | Exit `0` |
| `npx tsc --noEmit -p client/tsconfig.node.json` | Vite config + dev plugin | **`PASS`** | Exit `0` |
| `npx tsc --noEmit -p functions/tsconfig.json` | Cloudflare Pages Functions | **`PASS`** | Exit `0` |
| `firebaseConfigModel.test.ts` & `staffRoleService.test.ts` | Firebase config isolation & role error/retry/fallback unit checks | **`PASS`** | `19/19` |
| `node scripts/run-ts-unit-tests.mjs` | Full client TypeScript unit test suite (`48` files) | **`PASS`** | `298/298` (`5` suites) |
| `node scripts/test-production-readiness.mjs` | Production readiness & bundle security invariants | **`PASS`** | `59/59` |
| `npm run build` (`shared` + `client`) | Production bundle (`client/dist`, `94` files) | **`PASS`** | Exit `0` (`9.94s`) |
| `node scripts/security-audit-gate.mjs` | Zero `.map`, zero secrets, zero emulator/dev leaks in `client/dist` | **`PASS`** | `94` files, `0` violations |
| `node scripts/test-cloudflare-pages-functions.mjs` | Real `wrangler pages dev client/dist` runtime (unconfigured, configured, & `VITE_*`-only `/api/auth/role`) | **`PASS`** | `17/17` |
| `node tests/pg17/test-login-role-paths-wrangler-e2e.mjs` | Chromium + `wrangler pages dev client/dist` + isolated PG `17.10` + Auth Emulator RS256 gateway across Path 1 (Direct RPC), Path 2 (`/api/auth/role`), all 3 UIDs, RBAC, logout, negative cases, & Vite middleware | **`PASS`** | `4/4` |
| `node tests/pg17/test-security-gate-negative.mjs` | Isolated PG `17.10` anon/staff/forged/stale-`session_ver` negative checks | **`PASS`** | `6/6` |
| `node scripts/test-firebase-auth-emulator.mjs` | Firebase Auth Emulator (`firebase@13.5.1` + `firebase-admin@14.7.0`) | **`PASS`** | `5/5` |
| `server` `tsx --test` auth/RBAC/capabilities specs | `roleAccess`, `deviceSessionService`, `firebaseAdminService`, `supabaseCapabilitiesProbe` | **`PASS`** | `30/30` |
| Temporary PG `17.10` cluster cleanup | Stopped & removed (`pg_isready 127.0.0.1:55439 -> exit 2`, temp dir deleted) | **`PASS`** | Exit `2` (clean) |

### 9. Confirmation That Admin and Staff Roles Remain Enforced
- **`PASS` (Isolated PG `17.10` + Firebase Auth Emulator + Real `wrangler pages dev` + Browser E2E):** All three allowlisted UIDs (`2fLjhPl6w4fFrma1g5pSIH3xepD3` `admin`, `6ZLSMy8YlkOLRXQUeXMKpS458Q13` `admin`, `WzebEkJzcSWHjTqi1nk48Q7uPN02` `staff`) authenticated cleanly through BOTH Path 1 (direct Supabase `rd_get_current_firebase_role` RPC) and Path 2 (`POST /api/auth/role`), reached `/dashboard` and `/settings` with exact role labels, passed protected `rd_staff_dashboard_snapshot` (`200`), and enforced admin-only RBAC (`rd_pos_get_financials`: `200` for Admin 1/2, `403` for Staff 1). Unlisted, unclaimed, disabled, invalid/missing JWTs, and unconfigured backends failed closed (`401`/`403`/`503`) with zero dashboard render.

### 10. What Remains Necessary for Production Verification
- **Live Cloudflare Production & Firebase Auth Login Verification:** **`BLOCKED`** — Local fixes are uncommitted/unpushed/undeployed per safety rules, so `https://rd-dashboard-web.pages.dev/` still serves Dec 19 deploy `a0c70052` (`uses_functions: false`). After authorized review and release:
  1. Commit and push the verified fixes to GitHub `main` and deploy `client/dist` + `functions/` to Cloudflare Pages `rd-dashboard-web` (ensuring `uses_functions: true` and resolving the duplicate Git vs Actions deploy path).
  2. Configure optional non-`VITE_` `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `FIREBASE_PROJECT_ID` (already auto-covered by `VITE_*` fallback for `/api/auth/role`), and add `SUPABASE_SECRET_KEY`, `FIREBASE_ADMIN_REVOCATION_ENABLED`, and Google service account credentials when enabling persistent multi-device takeover.
  3. Apply the three pending Supabase migrations (`20261227120000`, `20261227150000`, `20270101120000`) in sequence after taking a physical Supabase backup on `dlswlqfmxmcbqtdzsfjf`.
  4. Have an authorized operator sign in directly at `https://rd-dashboard-web.pages.dev/` with Admin (`2fLjhPl6w4fFrma1g5pSIH3xepD3` / `6ZLSMy8YlkOLRXQUeXMKpS458Q13`) and Staff (`WzebEkJzcSWHjTqi1nk48Q7uPN02`) credentials and verify live Network Requests A & B succeed before marking production **`PASS`**.

---

## G. Final Login Release & CI/CD Repair Verification (CI Workflow, Pages Functions, Runtime Config & Production Compatibility)

**Section Updated (IST):** `2027-01-01 15:15 IST`

### 1. Exact Local Code and Workflow Status
- **Git Branch & Commit:** `main` @ `9238415c0ea64230eb4c6ae6de2730c69980dfddc20f3757ff0261e80d467ab7` (exact match with `origin/main`, plus uncommitted verified fixes preserved cleanly in the working tree; nothing pushed, committed, merged, or deployed).
- **Changes Made in This Task:**
  - `.github/workflows/deploy-cloudflare-pages.yml` — Pinned `node-version: "24.16.0"` (satisfying `@firebase/*` `"node": ">=24.12.0"` requirements in `package-lock.json`), enforced `npm ci --no-audit --no-fund`, separated `verify` and `deploy` (`needs: verify`), added `client/tsconfig.node.json` & root `functions/` Worker bundle/route compilation check (`npx wrangler pages functions build functions`), preserved isolated `/tmp/rd-dashboard-ci-test.db` SQLite fixture, ran focused auth suites alongside `npm test` and `test-cloudflare-pages-functions.mjs`, and added a fail-fast read-only Cloudflare API preflight (`GET /accounts/${CLOUDFLARE_ACCOUNT_ID}/pages/projects/rd-dashboard-web`) before installing/building/deploying without echoing secret values.
  - `client/src/App.tsx` & `client/src/services/deviceSessionApi.ts` — Wired `releaseDeviceSession(token)` (with 2.5s abort timeout) into `handleSignOut` before `signOutFromFirebase()` so explicit counter logout calls `POST /api/auth/session/signout` and clears active single-device locks in PostgreSQL when Pages device-session enforcement is enabled (verified by new `Test 5` in Chromium against real `wrangler pages dev`).
  - `scripts/test-ci-workflow-and-functions-bundle.mjs` — Added automated verification for `.github/workflows/deploy-cloudflare-pages.yml` structure and root `functions/` compilation via `wrangler pages functions build`.
  - `tests/pg17/test-login-role-paths-wrangler-e2e.mjs` & `tests/pg17/lib/pg17-postgrest-bridge.mjs` — Added `Test 5` covering the full browser flow (`Firebase sign-in -> UID verification -> Supabase role verification -> POST /api/auth/session/check 200 -> dashboard -> logout -> POST /api/auth/session/signout 200`) under full Wrangler + `SUPABASE_SECRET_KEY` + PG `17.10` runtime.

### 2. GitHub Actions Failure Root Cause and Token Requirement
- **Root Cause (`run 52939615367` on `origin/main` @ `9238415`):**
  1. Remote `.github/workflows/deploy-cloudflare-pages.yml` is the older single-job workflow (`actions/checkout@v7`, `node-version: "22"`, `npm install`), whose final Wrangler deploy step failed with Cloudflare API error `10000` and `9109 Invalid access token`.
  2. In `package-lock.json`, `@firebase/*` subpackages (`firebase@13.5.1`) declare `"engines": { "node": ">=24.12.0" }`; Node `22` triggered engine mismatches whereas `24.16.0` satisfies all package engines cleanly.
- **Status:** Local workflow repair **`PASS`** (cannot verify live GitHub Actions execution until changes are pushed and owner replaces the invalid secret -> **`BLOCKED`** remotely).

### 3. Cloudflare Pages Functions Deployment Readiness
- **Status:** **`PASS` locally (`wrangler pages functions build` & `wrangler pages dev`), `BLOCKED` remotely until deployed.**
- **Directory Layout Verified:** `functions/` sits at the repository root alongside `wrangler.toml` (`name = "rd-dashboard-web"`, `pages_build_output_dir = "client/dist"`, `compatibility_date = "2026-09-15"`), NOT inside `client/dist`.
- **Official Wrangler Model Verified:** Running `npx wrangler pages deploy client/dist --project-name=rd-dashboard-web --branch=main --commit-dirty=false` from repository root uploads `./client/dist` static assets and automatically discovers and bundles `./functions` (`uses_functions = true`).
- **Compiled Worker & Route Check (`wrangler pages functions build functions --build-output-directory=client/dist`):** Produced an `85,390`-byte Worker bundle and registered all 7 required routes in `_routes.json`:
  - `/api/auth/role`
  - `/api/health`
  - `/api/ready`
  - `/api/auth/session/check`
  - `/api/auth/session/takeover`
  - `/api/auth/session/heartbeat`
  - `/api/auth/session/signout`

### 4. Runtime Variable and Secret Requirements (Traced in `functions/_lib/edgeSession.ts`)

| Variable | Required by which endpoint | Secret / Public | Preview (Cloudflare `rd-dashboard-web`) | Production (Cloudflare `rd-dashboard-web`) |
|---|---|---|---|---|
| `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_APP_ID`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_MEASUREMENT_ID`, `VITE_FIREBASE_MESSAGING_SENDER_ID`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_STORAGE_BUCKET` | Build-time client Firebase (`rd-time-web` on `rd-time-management-web`) | Public (`plain_text`) | **Present** (`7/7`) | **Present** (`7/7`) |
| `VITE_SUPABASE_URL` | Client Supabase + fallback for all Functions (`resolveBackendConfig`) | Public (`plain_text`) | **Present** | **Present** |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Client Supabase + fallback for `/api/auth/role` & `/api/auth/session/*` | Public (`plain_text`) | **Present** | **Present** |
| `SUPABASE_URL` | `/api/auth/role`, `/api/health`, `/api/ready`, `/api/auth/session/*` (overrides `VITE_SUPABASE_URL`) | Public URL (`plain_text`) | Missing (auto-falls back to `VITE_SUPABASE_URL`) | Missing (auto-falls back to `VITE_SUPABASE_URL`) |
| `SUPABASE_PUBLISHABLE_KEY` | `/api/auth/role`, `/api/auth/session/*`, `/api/health`, `/api/ready` (overrides `VITE_SUPABASE_PUBLISHABLE_KEY`) | Public key (`plain_text`) | Missing (auto-falls back to `VITE_SUPABASE_PUBLISHABLE_KEY`) | Missing (auto-falls back to `VITE_SUPABASE_PUBLISHABLE_KEY`) |
| `FIREBASE_PROJECT_ID` | `/api/auth/role`, `/api/auth/session/*` (defaults to `rd-time-management-web` or `VITE_FIREBASE_PROJECT_ID`) | Public (`plain_text`) | Missing (auto-falls back / defaults safely) | Missing (auto-falls back / defaults safely) |
| `SUPABASE_SECRET_KEY` *(never `VITE_*`)* | **Mandatory** for `/api/health` (`deviceSessionsPersistent=true`), `/api/ready` (`200`), `/api/auth/session/check`, `takeover`, `heartbeat`, `signout`. **Not required** for `/api/auth/role`. | **Secret** | **Missing** | **Missing** |
| `FIREBASE_ADMIN_REVOCATION_ENABLED` | Optional boolean (`"true"` enables `validSince` revocation & `session_ver` sync in `/api/auth/session/check`, `takeover`, `/api/health`, `/api/ready`; fails closed `503 TAKEOVER_UNAVAILABLE` if true without credentials) | Public/Config (`plain_text`) | **Missing** | **Missing** |
| `GOOGLE_SERVICE_ACCOUNT_JSON` *(or `FIREBASE_SERVICE_ACCOUNT_CLIENT_EMAIL` + `FIREBASE_SERVICE_ACCOUNT_PRIVATE_KEY`)* *(never `VITE_*`)* | Mandatory whenever `FIREBASE_ADMIN_REVOCATION_ENABLED="true"` (used by `authenticateStaffRequestEdge`, `/api/auth/session/check`, `takeover`, `heartbeat`, `signout`, `/api/health`, `/api/ready`). **Not required** for `/api/auth/role`. | **Secret** | **Missing** | **Missing** |
| `DEVICE_SESSION_TTL_HOURS` | Optional (defaults to `12`) for `/api/auth/session/check`, `takeover`, `heartbeat` | Config (`plain_text`) | Optional / unset | Optional / unset |
| `RD_POS_WALLET_SPLIT_MIGRATION_APPLIED` | Optional (`"true"` enables WALLET+SPLIT column/RPC probe in `/api/health` & `/api/ready`) | Config (`plain_text`) | Optional / unset | Optional / unset |

- **Security Boundary Verified:** `/api/auth/role` only needs `SUPABASE_URL` + `SUPABASE_PUBLISHABLE_KEY` + `FIREBASE_PROJECT_ID` (verified in `test 17` of `test-cloudflare-pages-functions.mjs`) because it verifies the caller's RS256 Firebase JWT at the edge (`verifyFirebaseJwtEdge`) and executes `public.rd_get_current_firebase_role()` using the caller's own token against PostgreSQL `rd_internal.firebase_staff_allowlist`. All privileged `rd_backend_*` session RPCs strictly require server-side `SUPABASE_SECRET_KEY`, and device conflict revocation strictly fails closed unless valid Google Service Account credentials are present.

### 5. Duplicate Deployment Strategy
- **Current Conflict:** Cloudflare Pages `rd-dashboard-web` currently has `source.config.production_deployments_enabled = true` (`deployments_enabled = true`) while GitHub Actions also runs `wrangler pages deploy client/dist --project-name=rd-dashboard-web --branch=main`.
- **Canonical Strategy (Preferred):**
  1. Keep `.github/workflows/deploy-cloudflare-pages.yml` (`verify` -> `needs: verify` `deploy`) as the **single production deployer** so `wrangler pages deploy` always uploads `client/dist` **with** root `functions/` after passing all automated checks and the Cloudflare API preflight.
  2. In Cloudflare Dashboard (`Workers & Pages -> rd-dashboard-web -> Settings -> Build & deployments -> Branch control`), disable automatic Git production deployments (or disconnect duplicate auto-deploys once GitHub Actions secrets are active). Do **not** alter this live Cloudflare setting without owner approval.

### 6. Preview Availability
- **Current Live State:** `rd-dashboard-web` has `preview_deployment_setting = "none"` (no preview deployments configured or modified).
- **Safe Preview Plan (Requires Owner Approval):** Either authorize branch-specific preview deployments on `rd-dashboard-web` (e.g., set preview deployments to custom branch allowlist `preview/*` or enable branch preview, with preview env vars including `SUPABASE_SECRET_KEY` and test preview URL verification), **or** deploy an authorized preview via `npx wrangler pages deploy client/dist --project-name=<approved-preview-project-or-branch>` after provisioning `CLOUDFLARE_API_TOKEN`. Because preview settings remain disabled and no deployment was triggered, live owner preview login verification is **`BLOCKED`**.

### 7. Production Migration Compatibility (`dlswlqfmxmcbqtdzsfjf` @ `20261226172557`, `81` migrations)

| Endpoint / Flow | Required Database Objects | Status on Live Production (`20261226172557`) | Pending Migrations Dependency (`20261227120000`, `20261227150000`, `20270101120000`) |
|---|---|---|---|
| Direct RPC (`rd_get_current_firebase_role`) & Pages `POST /api/auth/role` | `public.rd_get_current_firebase_role()`, `public.is_rd_firebase_admin()`, `public.is_rd_firebase_staff()`, `rd_internal.current_firebase_account_role()`, `rd_internal.firebase_staff_allowlist` | **ALL PRESENT** (`authenticated` execute active) | Works immediately against `20261226172557`. When migrating later, **must** apply `20261227120000`, `20261227150000`, and `20270101120000` together in one window (`20270101120000` restores `rd_internal.is_rd_firebase_*` execute grants). |
| Pages `/api/auth/session/{check,takeover,heartbeat,signout}` | `rd_backend_check_or_claim_staff_session`, `rd_backend_verify_staff_session`, `rd_backend_takeover_staff_session`, `rd_backend_release_staff_session`, `rd_internal.staff_device_sessions`, `rd_internal.staff_device_takeover_receipts`, `rd_internal.staff_device_session_audit` | **ALL PRESENT** (`20261226162157` applied) | Functional against `20261226172557` once `SUPABASE_SECRET_KEY` is bound on Cloudflare Pages. Direct PostgREST stale-`session_ver` / watermark enforcement (`rd_internal.staff_device_auth_watermarks` + `rd_internal.is_caller_device_session_authorized`) is **MISSING** from prod until pending `20261227120000` + `20270101120000` are applied. |
| Pages `/api/health` & `/api/ready` | `rd_backend_verify_staff_session`; when `RD_POS_WALLET_SPLIT_MIGRATION_APPLIED=true`: `pos_bills.(wallet_member_uuid,wallet_paid_total_inr,amount_due_inr)`, `pos_bill_payments.wallet_transaction_id`, `wallet_transactions.pos_bill_id`, `rd_pos_create_bill_with_wallet` | **ALL PRESENT** (`20261226162157` & `20261226162237` applied) | Fully compatible with `20261226172557`. |
| Member Activity Ledger, Soft Void & Security Hardening | `pos_bills.(is_voided,void_reason,...)`, `session_bills.(is_voided,...)`, `rd_get_wallet_member_activity_ledger`, `rd_void_session_bill`, `20270101120000` `rd_session_has_unbilled_food` & `search_path=''` fixes | **MISSING FROM PROD** (intentionally pending) | Awaits controlled production cutover of all 3 pending migrations (`20261227120000`, `20261227150000`, `20270101120000`) after backup. |

### 8. Focused Tests Actually Rerun (Post Final Code Edits)
- `npm run lint` (`client` `tsc --noEmit`): **`PASS`** (exit `0`).
- `npx tsc --noEmit -p client/tsconfig.node.json` & `npx tsc --noEmit -p functions/tsconfig.json`: **`PASS`** (exit `0`).
- `npm run build` (`shared` + `client`, `94` files in `client/dist`): **`PASS`** (`9.13s`, exit `0`).
- `node scripts/test-ci-workflow-and-functions-bundle.mjs`: **`PASS` (`4/4`)** — valid YAML without tabs, `verify` -> `deploy` (`needs: verify`), Node `24.16.0 >= 24.12.0`, `npm ci`, API preflight without secret echo, and `wrangler pages functions build` registering all 7 `/api/*` routes.
- `node scripts/security-audit-gate.mjs`: **`PASS`** (`94` files in `client/dist`, `0` `.map`, `0` leaked secrets/emulators).
- `node scripts/test-cloudflare-pages-functions.mjs`: **`PASS` (`17/17`)** — real `wrangler pages dev client/dist` runtime (unconfigured fail-closed `503`, configured `/api/auth/session/*` + `/api/auth/role`, `VITE_*`-only `/api/auth/role` without `SUPABASE_SECRET_KEY`).
- `node tests/pg17/test-login-role-paths-wrangler-e2e.mjs`: **`PASS` (`5/5`)** — real Chromium + `wrangler pages dev client/dist` + isolated PG `17.10` + Firebase Auth Emulator RS256 gateway across Path 1 (Direct RPC), Path 2 (`/api/auth/role`), UIDs `2fLjhPl6w4fFrma1g5pSIH3xepD3` (`admin`), `6ZLSMy8YlkOLRXQUeXMKpS458Q13` (`admin`), `WzebEkJzcSWHjTqi1nk48Q7uPN02` (`staff`), RBAC checks, negative `400`/`401`/`403`/`503` cases, Vite middleware parity, AND `Test 5` full session persistence (`Firebase sign-in -> UID check -> /api/auth/role 200 -> /api/auth/session/check 200 -> dashboard -> logout -> /api/auth/session/signout 200`).
- `npx --no-install tsx --test client/src/services/firebaseConfigModel.test.ts client/src/services/staffRoleService.test.ts`: **`PASS` (`19/19`)**.
- `node scripts/run-ts-unit-tests.mjs`: **`PASS` (`298/298` across `5` suites, `48` files)**.
- `node scripts/test-production-readiness.mjs`: **`PASS` (`59/59`)**.
- *(Reused prior verified session result from same release state; `tests/pg17/test-security-gate-negative.mjs` `6/6`, `scripts/test-firebase-auth-emulator.mjs` `5/5`, and server auth `tsx --test` `30/30` already passed cleanly before adding `releaseDeviceSession` in `App.tsx`, which did not alter migrations, emulator helper, or Express server code; temporary PG `17.10` cluster was stopped and deleted (`pg_isready` exit `2`).)*

### 9. Owner Actions Still Required (External Blockers)
1. **Replace Invalid Cloudflare Token in GitHub Actions Secrets:** Create a new Cloudflare **Account API Token** scoped strictly to the target account with **`Cloudflare Pages — Edit`** permission; save it as GitHub repository secret **`CLOUDFLARE_API_TOKEN`** (never paste into chat, `.env`, or code) and verify **`CLOUDFLARE_ACCOUNT_ID`** matches that account (`72b7e4c93f7708f0f162d0c39b5c16a0` context or current active account in Cloudflare Dashboard). Confirm **`VITE_FIREBASE_API_KEY`** is also populated in GitHub Secrets/Variables for `deploy`.
2. **Disable Duplicate Git Auto-Deploy / Authorize Preview:** In Cloudflare Pages (`rd-dashboard-web`), disable automatic Git production deployments once GitHub Actions `deploy-cloudflare-pages.yml` is pushed to `main`, and configure an approved Preview strategy (either branch preview or a dedicated preview/staging Pages project).
3. **Configure Server-Side Cloudflare Pages Secrets (Preview & Production):** Add **`SUPABASE_SECRET_KEY`** (`Secret`), **`FIREBASE_ADMIN_REVOCATION_ENABLED="true"`** (when enabling token revocation), and **`GOOGLE_SERVICE_ACCOUNT_JSON`** (`Secret`, never `VITE_*`), plus optional explicit plain-text `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `FIREBASE_PROJECT_ID` in both Preview and Production environments on `rd-dashboard-web`.
4. **Controlled Supabase Cutover & Owner Live Smoke Test:** After reviewing and pushing the local commits to `main`, confirm remote GitHub Actions (`verify` + `deploy`) succeeds with `uses_functions = true`, take a physical Supabase backup and apply `20261227120000`, `20261227150000`, and `20270101120000` in sequence on `dlswlqfmxmcbqtdzsfjf`, and sign in directly in a real browser across your authorized Admin/Staff accounts on the deployed preview/production URL.

### 10. Final Status Matrix

| Gate | Status | Notes |
|---|---|---|
| Local login & role-verification code (`Request A`, `/api/auth/role`, `/api/auth/session/signout`) | **`PASS`** | Rebuilt into `client/dist`; all `5/5` Chromium + Wrangler + PG17 + Emulator tests & `17/17` Pages Functions QA pass cleanly. |
| GitHub Actions CI/CD workflow (`deploy-cloudflare-pages.yml`) local readiness | **`PASS`** | Node `24.16.0`, `npm ci`, `verify -> deploy`, compiled Pages Functions check, Cloudflare API preflight validated `4/4` locally. |
| Remote GitHub Actions deploy execution | **`BLOCKED`** | Remote `main` still holds old workflow and invalid/revoked `CLOUDFLARE_API_TOKEN` (`9109 Invalid access token`); requires owner token replacement and push. |
| Cloudflare Pages Functions live deployment (`uses_functions = true`) | **`BLOCKED`** | Live `rd-dashboard-web` still serves `a0c70052` (`2026-12-19`, `uses_functions = false`); awaiting authorized CI deploy with root `/functions`. |
| Cloudflare runtime secrets & preview environment | **`BLOCKED`** | `SUPABASE_SECRET_KEY`, `FIREBASE_ADMIN_REVOCATION_ENABLED`, `GOOGLE_SERVICE_ACCOUNT_JSON` missing and `preview_deployment_setting = "none"`. |
| Supabase production boundary preserved (`81` @ `20261226172557`) | **`PASS`** | Read-only verification confirms zero unintended migrations, schema/data changes (`RD-000001` untouched). |
| Owner live browser sign-in verification on deployed preview/production | **`BLOCKED`** | Cannot be marked fixed in production until owner deploys authorized preview/production with Functions + secrets and signs in with real credentials. |

---

## H. TV Display Settings UI/UX Layout Fix, Verification & Feature-Branch Release Investigation

**Section Updated (IST):** `2027-01-01 16:45 IST`

### 1. TV Display Settings UI/UX Fixes (Scoped Strictly to `/tv-display`)
- **Modified Files:** `client/src/index.css` (`.display-settings-*` & `.display-station-*` block) and `client/src/styles/rd-theme.css` (`TV Display Settings View — Light Warm Glassmorphism Polish` block).
- **Protected Views Confirmed Untouched:** `client/src/components/display/CustomerDisplay.tsx`, `DesktopDisplayRenderer.tsx`, `TVAlertOverlay.tsx`, and `client/src/styles/tv-display.css` have **zero** modifications (`git diff --name-only -- client/src/components/display client/src/styles/tv-display.css` empty).
- **Resolved Defects:**
  1. Added proper glassmorphism card padding (`clamp(1rem, 2.2vw, 1.5rem)`) and flex alignment on `.display-settings-hero` so navigation, headings, and hero CTA buttons no longer hug the rounded card border (`0px -> 16px–24px`).
  2. Normalized kicker typography across both `01 · PRESENTATION` and nested `02 · SETUPS` wrappers (`.display-settings-panel-heading > div:first-child > span`), restored uniform `38px minmax(0, 1fr) 20px` layout card tracks, and replaced washed-out gray icon/checkmark colors with theme tokens (`--rd-primary`, `--rd-ink`, `--rd-ink-muted`).
  3. Replaced dark-gray `#070a0d` `<fieldset>` station group slabs and blue-gray `#9eafbb` legends with warm cream glassmorphism containers (`rgba(255, 248, 242, 0.65)`) and pill legends (`#fffbf7`).
  4. Restored visible, interactive setup checkboxes (`position: static !important; opacity: 1 !important; pointer-events: auto !important; color-scheme: light; accent-color: var(--rd-brand-orange)`) that had been hidden by legacy line-1 CSS (`position: absolute; opacity: 0`).
  5. Adjusted responsive grid breakpoints (`1fr` below `1120px` with 2-column presentation grid at `681px–1120px`, `repeat(auto-fill, minmax(146px, 1fr))` setup chips at desktop/tablet instead of cramped `82px` 4-column chips at `1024px`, 2-column hero/setup layout on `<= 520px`, single-column below `375px`, and preserved `svg { flex: 0 0 auto }`).
  6. Restored readable contrast on `.display-settings-privacy` (`Public display rule`) and spacing on `.display-settings-page .pos-info-banner`.

### 2. Full Verification Suite Executed After Final CSS Edits
- **TypeScript & Workspace Builds:**
  - `npm run lint` (`client tsc --noEmit`): **`PASS`** (exit `0`).
  - `npx tsc --noEmit -p client/tsconfig.node.json` & `npx tsc --noEmit -p functions/tsconfig.json`: **`PASS`** (exit `0`).
  - `npm run build:shared && npm run build:database && npm run build:server && npm run build:client`: **`PASS`** (`client/dist` built in `9.08s`, `94` files).
- **ESLint:**
  - `npx eslint --no-warn-ignored client shared server`: **`FAILS` due to ESLint 10 flat config (`eslint.config.mjs`)** matching only `.js`/`.mjs` via `@firebase/eslint-plugin-security-rules`; running `npx eslint .` passes on all modified files and reports **1 pre-existing error** in untouched legacy utility `scripts/patch-operations-board.js:104` (`Parsing error: Unexpected token $`).
- **Unit, Integration, Auth & Security Gate Suites:**
  - `test-production-readiness.mjs`: **`59/59 PASS`**.
  - `test-time-presentation.cjs`, `test-midnight-and-operations-boundary.mjs`, `test-session-availability-and-state.mjs`, `run-ts-unit-tests.mjs`, `test-pos-billing.mjs`, `test-pos-exports.mjs`, `test-pos-db-migrations.mjs`, `test-digital-wallet-migration.mjs`, `test-booking-food-and-payment.mjs`, `test-backend-integration-reconciliation.mjs`, `test-history-integrity.mjs` (**`10/10`**), `test-next-available-mode.mjs --unit-only` (**`15/15`**), `test-upgrade-regressions.mjs` (**`10/10`**): **ALL `PASS`** (exit `0`).
  - `security-audit-gate.mjs`: **`PASS`** (`94` files in `client/dist`, `0` violations).
  - Server auth / device-session / probe (`tsx --test`): **`30/30 PASS`**.
  - Client Firebase & staff-role (`tsx --test`): **`19/19 PASS`**.
  - `test-ci-workflow-and-functions-bundle.mjs`: **`4/4 PASS`**.
  - `test-cloudflare-pages-functions.mjs` (`wrangler pages dev`): **`17/17 PASS`**.
  - `test-firebase-auth-emulator.mjs`: **`5/5 PASS`**.
  - Isolated PG17 temp cluster (`127.0.0.1:55439`, stopped & deleted after run): `test-security-gate-negative.mjs` (**`6/6 PASS`**) and `test-login-role-paths-wrangler-e2e.mjs` (**`5/5 PASS`**, including `/api/auth/session/check` `200` and `/api/auth/session/signout` `200`).
  - Chromium Browser QA (`test-mobile-responsive-hardening.mjs`): **`222/222 PASS`** (`0` console errors, `0` uncaught exceptions).
  - Chromium TV Display Settings & Public Display QA (`320x700`, `390x844`, `768x1024`, `1024x768`, `1440x900`): **`8/8 PASS`** (`0px` overflow across all viewports, interactive toggles, staff read-only banner, and `/display` clean).
  - *(Note: untouched legacy grep script `scripts/test-routing-and-auth-architecture.mjs` reports `14/17` (`3` stale string checks looking for `/tv-display` & `/food-menu` inside `App.tsx` instead of `navigationModel.ts`, and `rd-dashboard-shell-v8` in `sw.js`).)*

### 3. GitHub Secrets & Live Cloudflare Deployment Investigation
- **GitHub Actions Secrets (`rudradave12/rd-time-dashboard`):** Live GitHub API confirms **`CLOUDFLARE_ACCOUNT_ID`**, **`CLOUDFLARE_API_TOKEN`**, and **`VITE_FIREBASE_API_KEY`** were configured (`2027-01-01`). `DISABLE_ACTIONS_CLOUDFLARE_DEPLOY` variable is unset; `main` branch protection is not enabled (`404 Branch not protected`).
- **Live Cloudflare (`rd-dashboard-web`, verified via Cloudflare MCP):**
  - Authenticated account matches `masterpcrdgamezone@gmail.com` (`user:72b7e4c93f7708f0f162d0c39b5c16a0`).
  - Production remains on `a0c70052` (`2026-12-19`, `uses_functions: false`).
  - Built-in Cloudflare Pages Git auto-deploy is STILL enabled (`source.config.production_deployments_enabled: true`, `preview_deployment_setting: "none"`). Once the PR merges into `main`, both Cloudflare Git Integration and `.github/workflows/deploy-cloudflare-pages.yml` would race to deploy `main` unless Git production auto-deploys are disabled in Cloudflare Pages settings.
  - Only the 9 `VITE_*` variables exist in Cloudflare `rd-dashboard-web` env (`prod_env_keys` & `preview_env_keys`). Server-side `SUPABASE_SECRET_KEY`, `FIREBASE_ADMIN_REVOCATION_ENABLED`, and `GOOGLE_SERVICE_ACCOUNT_JSON` remain absent: `/api/auth/role` (`200 OK` via `VITE_SUPABASE_*`) and fallback `DashboardAccessGate` (`deviceSessionsPersistent: false`) allow standard counter login once deployed, while `/api/ready` and `/api/auth/session/*` remain `503` until `SUPABASE_SECRET_KEY` is bound.
- **Supabase Production (`dlswlqfmxmcbqtdzsfjf`):** Confirmed untouched at `81` applied migrations (`20261226172557`). Pending local migrations `20261227120000`, `20261227150000`, and `20270101120000` remain unapplied per release boundary rules.

---

## K. Supabase Production Security Audit & Forward-Only Remediation (`20270101140000`)

### 1. Live Production Read-Only Baseline (`dlswlqfmxmcbqtdzsfjf`)
- **Project & Engine:** `rd-time-webapp` (`dlswlqfmxmcbqtdzsfjf`, `ap-south-1`, `ACTIVE_HEALTHY`, PostgreSQL `17.6.1.166`).
- **Applied Migrations:** `81` migrations verified in `supabase_migrations.schema_migrations` up to head `20261226172557`; live database and data remain 100% unmodified (`pos_bills`: 5, `session_bills`: 13, `wallet_members`: 1, `sessions`: 1,423, `bookings`: 171 — zero orphaned/unbalanced/negative/drift rows).
- **Backup Status Check (`npx supabase backups list --project-ref dlswlqfmxmcbqtdzsfjf`):** Reports `walg_enabled: true`, `pitr_enabled: false`, `backups: []`. Physical/PITR backups are not provisioned via CLI — a manual logical backup (`pg_dump` or verified Supabase Dashboard backup) is an explicit mandatory gate before operator cutover.
- **Supabase Security Advisor BEFORE Baseline:**
  - `anon_security_definer_function_executable`: `1` `WARN` (`public.get_public_display()` — intentional anonymous `/display` TV feed returning anonymized labels `'Customer'` / `'Booking'` and zero PII/wallet/financial fields).
  - `authenticated_security_definer_function_executable`: `67` `WARN` (including direct client session-lifecycle bypasses `rd_check_or_claim_staff_session`, `rd_verify_staff_session`, `rd_takeover_staff_session`, `rd_release_staff_session`, deprecated `rd_get_food_menu_role`, unlocked `rd_reschedule_booking_group`, alongside legitimate Firebase-gated staff/admin POS, session billing, wallet, history, and food-menu RPCs).
  - `extension_in_public`: `1` `WARN` (`pg_net`, `extrelocatable = false`; actively used by `pg_cron` job #1 `rd_trigger_scheduled_edge_jobs()` — retained intentionally).
  - `rls_enabled_no_policy`: `16` `INFO` across Category A service-role/RPC-only tables (`12` in `public` + `4` in `rd_internal`, plus `rd_internal.staff_device_auth_watermarks` introduced by pending `20261227120000` for `17` total).
  - Additional code audit finding: `rd_internal.current_firebase_account_role()` omitted explicit rejection of Firebase anonymous tokens (`sign_in_provider = 'anonymous'`), and `postgres` role default privileges (`pg_default_acl`) lacked global function-execute revocation from `PUBLIC`.

### 2. Pending Cutover Order (4 Forward-Only Migrations)
| Order | Migration File | SHA-256 |
|---|---|---|
| 1 | `20261227120000_rd_device_session_postgrest_enforcement.sql` | `f8e1dedb383a8010b6bacba3efca2d4c688387e0978a202b074d21b9adf755ad` |
| 2 | `20261227150000_rd_member_activity_ledger_and_void_integrity.sql` | `3848c5811a9151d7522e295d7b6f9823279cf7cbacb28750c17ccca23e868a07` |
| 3 | `20270101120000_rd_security_gate_hardening.sql` | `89e05948b35f19724b2948f4587dffdca4304e7a11104d5d2120fefded0e9ffd` |
| 4 | `20270101140000_rd_production_security_remediation.sql` | `3726fdc1c12efb329fa4b5e49d58dc255f4cb999dd9238cc09a8fc1c581c66d4` |

### 3. Remediation Summary (`20270101140000_rd_production_security_remediation.sql`)
1. **Anonymous Firebase Rejection in `rd_internal.current_firebase_account_role()`:** Enforces `coalesce(auth.jwt()->'firebase'->>'sign_in_provider', '') <> 'anonymous'` while keeping step-1 login compatibility before device-session claim.
2. **Closed Direct PostgREST Bypass & Deprecated/Unlocked RPCs (`service_role` only):** Revoked `PUBLIC`, `anon`, and `authenticated` `EXECUTE` from `rd_check_or_claim_staff_session`, `rd_verify_staff_session`, `rd_takeover_staff_session`, `rd_release_staff_session`, `rd_get_food_menu_role`, and `rd_reschedule_booking_group` (runtime callers use `/api/auth/session/*` -> `rd_backend_*` and `rd_apply_mutation('reschedule_booking_group', ...)`).
3. **Immutable Empty `search_path` Pinning:** Pinned `SET search_path TO ''` on all `19` previously mutable `authenticated`-exposed `SECURITY DEFINER` RPCs (including `rd_reschedule_booking_group` above), `26` internal `SECURITY DEFINER` helpers, and `9` `INVOKER`/trigger functions (`54` pinned to `''` plus `rd_trigger_scheduled_edge_jobs()` pinned to `'pg_catalog', 'vault', 'net'`; `55` `ALTER FUNCTION` updates total).
4. **Explicit Deny-All RLS Policies Across All `17` Category A Tables:** Added `FOR ALL USING (false) WITH CHECK (false)` policies alongside `REVOKE ALL ... FROM PUBLIC, anon, authenticated` across all `12` internal/wallet/audit/receipt tables in `public` and all `5` tables in `rd_internal` (`rls_enabled_no_policy` reduced from `16` -> `0`).
5. **Default Function Privilege Hardening:** Added `ALTER DEFAULT PRIVILEGES FOR ROLE postgres REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon, authenticated` globally and per schema (`public`, `rd_internal`), blocking un-granted execution on newly created functions unless explicitly allowed.
6. **Verified Intentional Exceptions Retained:** `public.get_public_display()` remains `anon`-executable (no PII/phone/payment fields); remaining `authenticated` `SECURITY DEFINER` RPCs enforce verified Firebase allowlist, role separation, and active device-session watermarks over a read-restricted table model; `pg_net` remains in `public` because `extrelocatable = false`.

---

## L. Staff Role Access, RBAC UI/Route Gating & Backend Authorization Hardening (`20270101160000`)

### 1. Role-Permission Matrix Enforced (`rd_internal.firebase_staff_allowlist`)
- **Admin-Only Routes (Hidden in Sidebar / Mobile More / Settings + Blocked Synchronously in `App.tsx` for `staff` & unverified accounts):**
  - `/analytics` (`analytics`)
  - `/pos/financials`, `/pos/financials/food-revenue`, `/pos/financials/setup-revenue`, `/pos/financials/exports`
  - `/settings/food-menu`, `/food-menu` (`food-menu`)
  - `/settings/setups` (`settings-setups`)
  - `/tv-display` (`display`)
- **Staff-Permitted Routes:** Home Dashboard `/` (without admin analytics financial summary strip), Active Sessions, Next Available, Live Availability, Advance Bookings, Operations Board, Conflicts, POS Counter (Add Sale, All Bills, Bill Detail — Financials hidden & unfetched), History & Food Order History, Digital Wallet, Profile, Preferences, Notifications, Security (own session sign-out), Payment Methods (without Analytics CTA), Printer & Hardware Pairing, Devices & Sync, Help, About.
- **Public Route:** `/display` remains unauthenticated & read-only via `public.get_public_display()` with zero PII.
- **Redirect & Notification Contract:** Any direct URL, page refresh, internal callback, `popstate`/`hashchange`, or browser history traversal to an admin route while signed in as `staff` resolves synchronously before admin view mount to `/` and displays `"You don't have permission to access this page."`.

### 2. Frontend, Client Store & Database Hardening Applied
- **Navigation & Route Enforcement:** Added `ADMIN_ONLY_ROUTES`, `isAdminOnlyRoute`, `canRoleAccessRoute`, `getPermittedLandingRoute`, `resolveAuthorizedNavigationTarget`, and `UNAUTHORIZED_ROUTE_MESSAGE` in `client/src/utils/navigationModel.ts`; enforced synchronously across initial load, `popstate`/`hashchange`, `navigateTo`, and render guards in `client/src/App.tsx`; role-filtered navigation/actions across `Sidebar.tsx`, `MobileNavigation.tsx`, `MainLayout.tsx`, `SettingsView.tsx`, `DashboardView.tsx`, `PosBillsView.tsx`, `SettingsSubPages.tsx` (`PaymentMethodsView`), `AnalyticsView.tsx`, and `DisplayConfigModal.tsx`.
- **Rate Store Rollback Fix (`client/src/services/gamingRatesStore.ts`):** Captured previous local rule state prior to optimistic updates across all 7 pricing mutation helpers and restored previous rules whenever cloud RPC sync rejects with non-transient authorization/validation errors (`42501`).
- **Forward-Only Migration #5 (`20270101160000_rd_rbac_display_and_role_enforcement.sql`):**
  - Enforced `rd_internal.require_rd_admin()` inside `public.rd_apply_mutation_core` prior to executing `save_display_profile` (rejects `staff` and unauthorized callers with SQLSTATE `42501` while allowing `admin` / `service_role`).
  - Preserved `SET search_path TO ''` and `service_role`-only execution on `public.rd_apply_mutation_core`.
  - Tightened `public.rd_require_food_menu_firebase_account()` to delegate to `rd_internal.require_rd_admin()` under `SECURITY DEFINER SET search_path TO ''` and `service_role`-only execution.
- **Cross-Platform Test Runner & Manual Wrangler Policy Checks:** Added `scripts/run-test-suite.mjs` (`package.json` `"test"`) and updated `scripts/test-ci-workflow-and-functions-bundle.mjs` + `scripts/test-routing-and-auth-architecture.mjs` to enforce the manual Wrangler deployment policy (`.github/workflows` free of CI/CD auto-deploy YAML) and updated routing/cache structure.

### 3. Section L Historical 5-Migration List *(Superseded by Section M.3 — Do Not Omit Migration #6 `20270101180000`)*
Live Supabase `dlswlqfmxmcbqtdzsfjf` remains untouched at **81** applied migrations (`20261226172557`). Note `npx supabase backups list --project-ref dlswlqfmxmcbqtdzsfjf` reports `walg_enabled: true`, `pitr_enabled: false`, `backups: []` — take a verified manual backup before applying the full **6-migration stack in Section M.3** below in exact timestamp order:

| Order | Migration File | SHA-256 |
|---|---|---|
| 1 | `20261227120000_rd_device_session_postgrest_enforcement.sql` | `f8e1dedb383a8010b6bacba3efca2d4c688387e0978a202b074d21b9adf755ad` |
| 2 | `20261227150000_rd_member_activity_ledger_and_void_integrity.sql` | `3848c5811a9151d7522e295d7b6f9823279cf7cbacb28750c17ccca23e868a07` |
| 3 | `20270101120000_rd_security_gate_hardening.sql` | `89e05948b35f19724b2948f4587dffdca4304e7a11104d5d2120fefded0e9ffd` |
| 4 | `20270101140000_rd_production_security_remediation.sql` | `3726fdc1c12efb329fa4b5e49d58dc255f4cb999dd9238cc09a8fc1c581c66d4` |
| 5 | `20270101160000_rd_rbac_display_and_role_enforcement.sql` | `a900c6d59d9a19cd4d62da2a1c34a6f9374a0d483b06e65a2a1ff54ed78acef1` |

### 4. Independent Verification Results (After Final Edits)
- `npm run lint` & `npx tsc --noEmit -p functions/tsconfig.json` & `npx tsc --noEmit -p client/tsconfig.node.json` & `npm run build`: **PASS**.
- `npm test` (all 16 scripts via `scripts/run-test-suite.mjs` including 299 TypeScript unit tests in `run-ts-unit-tests.mjs`, 30 server auth/session tests, and `security-audit-gate.mjs` over `client/dist`): **PASS**.
- `node scripts/test-routing-and-auth-architecture.mjs`: **17/17 PASS**.
- `node scripts/test-ci-workflow-and-functions-bundle.mjs`: **4/4 PASS** (verifies `.github/workflows/` is clean and `wrangler pages functions build` compiles all 7 `/api/*` routes).
- `node scripts/test-cloudflare-pages-functions.mjs` (`wrangler pages dev`): **17/17 PASS**.
- `npm run test:browser` (`scripts/test-mobile-responsive-hardening.mjs`): **222/222 PASS** (`0` console/page errors).
- Isolated PostgreSQL 17.10 (`127.0.0.1:55439`) + Firebase Auth Emulator + `wrangler pages dev` + Headless Browser E2E:
  - `scripts/test-postgres17-validation.mjs`: **PASS**.
  - `scripts/test-postgres17-full-replay.mjs` (prod baseline + 5 pending migrations `13/13`): **PASS**.
  - `tests/pg17/test-security-gate-negative.mjs`: **6/6 PASS**.
  - `tests/pg17/test-security-remediation-complete.mjs`: **6/6 PASS**.
  - `tests/pg17/test-member-activity-accounting-integrity.mjs`: **5/5 PASS**.
  - `tests/pg17/test-phase2-3-rbac-pricing.mjs`: **5/5 PASS**.
  - `tests/pg17/test-phase-e-manual-debit.mjs`: **4/4 PASS**.
  - `tests/pg17/test-phase5to7-linking-history-audit.mjs`: **6/6 PASS**.
  - `tests/pg17/test-postgrest-session-and-display-privacy.mjs`: **4/4 PASS**.
  - `tests/pg17/test-real-db-35-scenarios-and-browser-e2e.mjs`: **35/35 PASS**.
  - `tests/pg17/test-login-role-paths-wrangler-e2e.mjs`: **5/5 PASS**.
  - `tests/pg17/test-staff-admin-rbac-e2e.mjs`: **6/6 PASS** (verifies Admin full UI, Staff hidden UI + zero admin flash + exact toast on direct URL/reload/popstate/back, 403/42501 admin RPC enforcement, Staff operational persistence visible to Admin, and fail-closed negative auth + PII-free `/display`).
- Pre-existing untouched drift noted separately outside `npm test`: `scripts/test-pos-ui-integration.mjs` (`0/9` against older UI labels/styles after `stub-client-auth` export fix) and `scripts/test-mobile-portrait-single-column.mjs` (asserts old chunk name `PosBillsView-*.css`).





---

## M. End-to-End Application Security Audit, Conflict-Override Hardening & Release Gate Verification (`20270101180000`)

**Section Updated (IST):** `2027-01-01 19:45 IST`  
**Feature Branch:** `fix/tv-display-settings-and-login-release` (PR #3 open, unmerged)  
**Manual Release Policy Preserved:** `.github/workflows` absent, GitHub hooks/Actions secrets `0`, Cloudflare Pages Git `source = null`.

### 1. Live Infrastructure & Security Advisor Preflight (`dlswlqfmxmcbqtdzsfjf` & `rd-dashboard-web`)
- **Production Supabase (`rd-time-webapp`, `dlswlqfmxmcbqtdzsfjf`, `ap-south-1`, PostgreSQL `17.6.1.166`, `ACTIVE_HEALTHY`):**
  - Applied migration state verified untouched at **`81`** migrations up to **`20261226172557`** (`supabase_migrations.schema_migrations`).
  - Live Security Advisor pre-cutover counts: `1` `anon_security_definer_function_executable` (`public.get_public_display()`), `67` `authenticated_security_definer_function_executable`, `1` `extension_in_public` (`pg_net` in `public`, depended on by `cron.job` `rd_trigger_scheduled_edge_jobs`), and `16` `rls_enabled_no_policy` (`INFO`).
  - Backup status (`npx supabase backups list --project-ref dlswlqfmxmcbqtdzsfjf`): `walg_enabled: true`, `pitr_enabled: false`, `backups: []` -> **Production migration execution remains `BLOCKED` until an operator-verified backup is taken.**
- **Production Cloudflare Pages (`rd-dashboard-web`):**
  - Latest deployment remains `a0c70052-164b-436e-b11d-2b058250dae0` (`af29c49`, `main`, `uses_functions: false`). Server-side secrets (`SUPABASE_SECRET_KEY`, `FIREBASE_ADMIN_REVOCATION_ENABLED`, `GOOGLE_SERVICE_ACCOUNT_JSON`) are not yet bound in Cloudflare Pages (`9` public `VITE_*` vars only).
- **Decepticon Assessment (`BitterSecurity/Decepticon` release `v2.2.2`, `2026-10-28T05:56:43Z`):**
  - Automated containerized execution (`recon`, `exploit`, `analyst`, `contract_auditor`, `cloud_hunter`, `supply_chain_operator`, `finding_verifier`, `finding_reporter`) is **`BLOCKED`** because Docker Engine / Docker Compose v2 is not installed on the Windows host. Manual static/dynamic equivalents were executed directly across the codebase and isolated PostgreSQL `17.10`.
- **Dependency Audit:** `npm audit --omit=dev` -> **`found 0 vulnerabilities`** (`5` dev-only advisories: `2` moderate `minimatch`/`@isaacs/nonrecursive-glob-match` under `eslint`, `3` high `ws` under `miniflare`/`wrangler`).

### 2. Additional Security & Functional Remediations Implemented
1. **[HIGH] Backend & UI Conflict-Override RBAC (`20270101180000_rd_conflict_override_and_storage_rbac.sql` + Modals):**
   - Closed missing Admin enforcement on `overrideConflict` / `allowConflict` flags across `public.rd_apply_mutation_core`, `public.rd_transfer_session_group`, `public.rd_reschedule_booking_group`, and `public.rd_start_booking_locked_window` via new `rd_internal.parse_optional_boolean_flag` and `rd_internal.assert_can_override_conflict` (`SQLSTATE 42501` for Staff/anonymous/unauthenticated override attempts; `22023` on malformed boolean flags; `SET search_path TO ''` preserved).
   - Gated conflict-override actions to Admins (`useVerifiedAccountRole().isAdmin`) in `client/src/components/booking/LateStartConflictModal.tsx`, `client/src/components/session/TransferModal.tsx`, and `client/src/components/session/EditStartTimeModal.tsx` without redesigning existing screens.
2. **[LOW] Storage Delete Policy Least Privilege (`storage.objects`, `rd-member-avatars`):**
   - Replaced broad `staff` `DELETE` access on `rd-member-avatars` with `rd_wallet_avatar_staff_draft_delete` (`drafts/%` only) and `rd_wallet_avatar_admin_delete` (Admin-only for permanent `members/%` avatars), guarded cleanly with an `insufficient_privilege` handler where hosted Supabase assigns `storage.objects` ownership to `supabase_storage_admin`.
3. **[MEDIUM] Cloudflare Pages `/api/health` Wallet-Split Readiness Probe (`functions/_lib/edgeSession.ts`):**
   - Fixed `probeCapabilitiesEdge` calling `rd_pos_create_bill_with_wallet` with `{ p_payload: {}, p_mutation_id: '' }` to pass all `14` exact SQL parameters matching `server/src/services/supabaseCapabilitiesProbe.ts`, verified by new runtime Test #18 in `scripts/test-cloudflare-pages-functions.mjs`.
4. **[LOW] Edge Function Constant-Time Secret Verification:**
   - Replaced `provided === expected` with UTF-8 XOR `constantTimeEquals()` in `supabase/functions/auto-start-bookings/index.ts` and `supabase/functions/google-sheets-backup/index.ts`.
5. **Test Drift & Regression Coverage Updates:**
   - Updated `scripts/test-pos-ui-integration.mjs` assertions cleanly to Stitch POS labels/routes (**`9/9 PASS`**).
   - Fixed CSS chunk lookup (`PosTodaysCollectionView-*.css`) and `import.meta.env` / role-provider shims in `scripts/test-mobile-portrait-single-column.mjs` (reports `0/10` on superseded pre-Stitch `.setup-selection-card` DOM; live Stitch DOM responsive checks are covered by `npm run test:browser` **`222/222 PASS`**).
   - Added conflict-override `42501` & storage `DELETE` RLS regression coverage to `tests/pg17/test-security-gate-negative.mjs` and updated all 7 PG17 migration stacks.

### 3. Complete Pending Migration Stack (`6` Forward-Only Migrations)
| Order | Migration File | SHA-256 |
|---|---|---|
| 1 | `20261227120000_rd_device_session_postgrest_enforcement.sql` | `f8e1dedb383a8010b6bacba3efca2d4c688387e0978a202b074d21b9adf755ad` |
| 2 | `20261227150000_rd_member_activity_ledger_and_void_integrity.sql` | `3848c5811a9151d7522e295d7b6f9823279cf7cbacb28750c17ccca23e868a07` |
| 3 | `20270101120000_rd_security_gate_hardening.sql` | `89e05948b35f19724b2948f4587dffdca4304e7a11104d5d2120fefded0e9ffd` |
| 4 | `20270101140000_rd_production_security_remediation.sql` | `3726fdc1c12efb329fa4b5e49d58dc255f4cb999dd9238cc09a8fc1c581c66d4` |
| 5 | `20270101160000_rd_rbac_display_and_role_enforcement.sql` | `a900c6d59d9a19cd4d62da2a1c34a6f9374a0d483b06e65a2a1ff54ed78acef1` |
| 6 | `20270101180000_rd_conflict_override_and_storage_rbac.sql` | `52d269ee0d58e67fa659365906c59e73507eaddb59227695e1e355d305aff9c2` |

### 4. Final Post-Edit Verification Results (PostgreSQL `17.10` + Node `24.16.0` + Wrangler `4.177.0` + Chromium)
- `npm run lint` (`client tsc --noEmit`): **PASS**
- `npx tsc --noEmit -p functions/tsconfig.json`: **PASS**
- `npx tsc --noEmit -p client/tsconfig.node.json`: **PASS**
- `npm run build` (`shared` + `client/dist`): **PASS**
- `npm audit --omit=dev`: **PASS** (`found 0 vulnerabilities`)
- `npm test` (`scripts/run-test-suite.mjs`, `16` suites incl. `run-ts-unit-tests` `299/299`, server `tsx --test` `30/30`, `security-audit-gate` `0` violations, `test-production-readiness` `59/59`, `test-time-presentation` `46/46`, `test-session-availability-and-state` `38/38`): **PASS**
- `node scripts/test-routing-and-auth-architecture.mjs`: **PASS** (`17/17`)
- `node scripts/test-ci-workflow-and-functions-bundle.mjs`: **PASS** (`4/4`)
- `node scripts/test-cloudflare-pages-functions.mjs` (`wrangler pages dev`): **PASS** (`18/18`)
- `node scripts/test-pos-ui-integration.mjs`: **PASS** (`9/9`)
- `npm run test:browser` (`scripts/test-mobile-responsive-hardening.mjs`): **PASS** (`222/222`, `0` console/page errors)
- `node scripts/test-firebase-auth-emulator.mjs`: **PASS** (`5/5`)
- Isolated PostgreSQL `17.10` (`127.0.0.1:55439`, stopped & deleted after runs):
  - `scripts/test-postgres17-validation.mjs`: **PASS** (`16/16`)
  - `scripts/test-postgres17-full-replay.mjs` (complete prod-baseline + pending `6` migrations `14/14`): **PASS** *(Note: standalone empty-DB replay without baseline fails `16/81` due to historical remote-applied order drift as expected)*
  - `tests/pg17/test-security-gate-negative.mjs`: **PASS** (`7/7`)
  - `tests/pg17/test-security-remediation-complete.mjs`: **PASS** (`6/6`, `0` `rls_enabled_no_policy`, `0` mutable `search_path` public/internal functions)
  - `tests/pg17/test-member-activity-accounting-integrity.mjs`: **PASS** (`5/5`)
  - `tests/pg17/test-phase2-3-rbac-pricing.mjs`: **PASS** (`5/5`)
  - `tests/pg17/test-phase-e-manual-debit.mjs`: **PASS** (`4/4`)
  - `tests/pg17/test-phase5to7-linking-history-audit.mjs`: **PASS** (`6/6`)
  - `tests/pg17/test-postgrest-session-and-display-privacy.mjs`: **PASS** (`4/4`)
  - `tests/pg17/test-real-db-35-scenarios-and-browser-e2e.mjs`: **PASS** (`35/35`)
  - `tests/pg17/test-login-role-paths-wrangler-e2e.mjs`: **PASS** (`5/5`)
  - `tests/pg17/test-staff-admin-rbac-e2e.mjs`: **PASS** (`6/6`)
- Legacy / Env-Specific Non-Blocking Notes:
  - `node scripts/test-mobile-portrait-single-column.mjs`: **`FAIL` (`0/10`)** — legacy pre-Stitch selector `.setup-selection-card` was removed in the `NewSessionView.tsx` Stitch redesign (`npm run test:browser` `222/222 PASS` supersedes it).
  - `node scripts/test-rd-internal-schema-usage.mjs`: **`BLOCKED` (`pg_isready`/`psql` unix socket `/tmp/pg17/sock` hardcoded by default on Windows)** — all `rd_internal` checks are covered by `PG17 Security Remediation` (`6/6`), `PG17 Security Gate Negative` (`7/7`), and `PG17 Validation` (`16/16`).
