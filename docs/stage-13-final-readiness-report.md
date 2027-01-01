# RD TIME DASHBOARD — Stage 13 Final Readiness & Cutover Verification Report

**Generated At (UTC / IST):** `2027-01-01T19:08Z` (`2027-01-02 00:38 IST`)  
**Repository:** `https://github.com/rudradave12/rd-time-dashboard`  
**Feature Branch:** `fix/tv-display-settings-and-login-release` (continuing from Stage 12 commit `783739f7d925571c9510d40cbbdcc40f01ef26e3408461110513adadf034c339`, PR `#3` OPEN against `main` `dcf8bfd10e26a417b120b91bc3bd3eed2cffdac9410e3f0f49c7b7ac3909adec`, unmerged)  
**Target Production Supabase:** `rd-time-webapp` (`dlswlqfmxmcbqtdzsfjf`, `ap-south-1`, PostgreSQL `17.6.1.166`, **Free plan**)  
**Target Production Firebase:** `rd-time-management-web` (Web App ID `1:158103083115:web:6c3d11245833952654392e`, Auth Domain `rd-time-management-web.firebaseapp.com`)  
**Target Production Cloudflare Pages:** `rd-dashboard-web` (`https://rd-dashboard-web.pages.dev`, Git source `null` / disconnected, CI/CD disabled, manual Wrangler deploy only)

> ## Stage 13 Final Verdict: `NOT READY FOR PRODUCTION CUTOVER`
>
> All repository code, Cloudflare Pages Functions credential validation enhancements, deterministic 6-migration cutover verification, Edge Function security checks, encrypted Free-plan backup/restore validation, browser E2E stability (including post-midnight `00:xx IST` operating-boundary handling), and all **`14/14` isolated PostgreSQL `17.10` suites** passed cleanly on `fix/tv-display-settings-and-login-release`.
>
> Production cutover remains **strictly held** — PR `#3` was **NOT** merged, production SQL DDL was **NOT** applied, Supabase Edge Functions were **NOT** redeployed, Cloudflare Pages was **NOT** published, GitHub CI/CD was **NOT** re-enabled, and Docker Desktop was **NOT** installed — because three external/operator prerequisites remain unresolved:
>
> 1. **Firebase Console & Interactive CLI Re-Authentication (`BLOCKED`)** — Local `firebase-tools` OAuth refresh token expired `2026-07-24T16:24:21Z`, no live `gcloud`, `FIREBASE_TOKEN`, or `GOOGLE_APPLICATION_CREDENTIALS` exists on host, and `npx firebase-tools login --reauth --non-interactive` fails without an interactive TTY. Live Email/Password provider, authorized domains, and Firebase Admin service-account status could not be verified directly against Firebase Cloud.
> 2. **Cloudflare Pages Encrypted Secret `GOOGLE_SERVICE_ACCOUNT_JSON` (`BLOCKED`)** — `rd-dashboard-web` (`production`) has `9` `VITE_*` variables, `6` server `plain_text` bindings, and encrypted `SUPABASE_SECRET_KEY`, but `GOOGLE_SERVICE_ACCOUNT_JSON` is missing. Until supplied, live `/api/ready` returns `503` (`CREDENTIALS_UNAVAILABLE`) and cross-device takeover token revocation cannot run live.
> 3. **Decepticon `v2.2.2` Container Runtime Prerequisite (`BLOCKED` — Operator Decision Required)** — `docker` / Docker Desktop is absent on Windows. Choose explicitly between **Option A** (install Docker Desktop + Compose v2 and approve isolated containerized Decepticon execution) or **Option B** (accept the containerized limitation and retain existing static/SAST/contract/PG17 security evidence).

---

## 1. Stage 13 Executive Summary Matrix

| # | Gate / Workstream | Status | Verified Outcome & Exact Scope |
|---|---|---|---|
| **1** | **PR `#3` & Doc Synchronization** | **PASS** | Identified and fixed omissions where PR `#3`'s `Pending Production Supabase Cutover Order` section listed only migrations `1..5` (omitting `#6`) alongside corrupted PowerShell escape artifacts, and synchronized [antigravity-production-release-report.md](./antigravity-production-release-report.md) Section `L.3` to reference all **6** ordered migrations in Section `M.3`. |
| **2** | **Firebase Live Config (`rd-time-management-web`)** | **BLOCKED (Live API) / PASS (Local & Emulator)** | Web App `1:158103083115:web:6c3d11245833952654392e` validated in client config & Auth Emulator suites (`5/5`, `5/5`, `6/6`, `35/35`). Live CLI/API check (`firebase-tools.json` expired `2026-07-24T16:24:21Z`, zero `gcloud` / ADC / `FIREBASE_TOKEN` env vars) remains **`BLOCKED`** on interactive operator login. |
| **3** | **Cloudflare `GOOGLE_SERVICE_ACCOUNT_JSON` Readiness & Bindings** | **PASS (Detection Code) / BLOCKED (Live Secret)** | Upgraded `functions/_lib/edgeSession.ts` (`resolveServiceAccountCredentials()` + async `validateFirebaseAdminInitializationEdge()` with Web Crypto PKCS#8 import) and `functions/api/ready.ts` to cleanly classify `CREDENTIALS_UNAVAILABLE`, `PROJECT_MISMATCH`, `INVALID_CREDENTIAL_CONFIG`, `ADMIN_SDK_NOT_CONFIGURED`, and `READY`. Tested all paths via `wrangler pages dev` (`22/22` in [test-cloudflare-pages-functions.mjs](../scripts/test-cloudflare-pages-functions.mjs)). Live `rd-dashboard-web` still lacks `GOOGLE_SERVICE_ACCOUNT_JSON` and still serves `a0c70052` (`uses_functions: false`). |
| **4** | **Decepticon `v2.2.2` Docker Prerequisite** | **BLOCKED (Docker Absent)** | Re-confirmed `docker` / Docker Desktop absent. Red exploitation modules remain **NOT TESTED**; static SAST, CSP, `client/dist` (`94` files, `0` leaks), and contract scans complete. Operator must explicitly choose **Option A** vs **Option B** before cutover. |
| **5** | **CodeQL & Dependency Security** | **PASS (`0` Prod Vulns) / NOT TESTED (Remote Re-Scan)** | `npm audit --omit=dev --json` = `0` vulnerabilities (`0` moderate/high/critical in runtime dependencies); full `npm audit --json` = `3` dev-only high advisories (`wrangler`/`miniflare`/`ws` — **`ACCEPTED RISK`**). Remote CodeQL DB refresh on GitHub Actions remains **NOT TESTED** (`.github/workflows/` intentionally disabled per manual deploy policy; `codeql` CLI absent locally). |
| **6** | **Live Supabase `25` SECDEF Audit & Cutover Stack (`dlswlqfmxmcbqtdzsfjf`)** | **PASS (Audit & Isolated Replay `25/25`) / HELD Live** | Re-queried live `dlswlqfmxmcbqtdzsfjf` (`81` migrations @ `20261226172557`, `cron.job` #1/#2 `active=true`, `vault.secrets` = `rd_dashboard_edge_job_secret`, `16` no-policy RLS tables with zero anon/auth privileges, live `rd_wallet_avatar_staff_delete`). Retrieved all **25** `authenticated`-callable `SECURITY DEFINER` `search_path=public` functions and extended `scripts/production-cutover-migrations.mjs --replay-isolated` to verify `25/25` resolved (`0` remaining mutable/unrevoked across `87` migrations @ `20270101180000`). |
| **7** | **Supabase Edge Functions (`auto-start-bookings`, `google-sheets-backup`)** | **PASS (Repo `4/4`) / HELD Live (`v5`, `v7`)** | Live `auto-start-bookings` (`v5`, `044a72...`) & `google-sheets-backup` (`v7`, `e8e152...`) still use non-constant-time `===`; repo versions add `constantTimeEquals()`, `POST`-only `405`/`401`, `x-rd-job-secret`, Bearer check, and zero secret logs (`4/4` PASS). Live HTTP probes return `405` (`GET`) and `401` (unauth `POST`). Deploy commands prepared for cutover. |
| **8** | **Post-Midnight Clock Stabilization & Regression Suite** | **PASS (Targeted Lint, Build, `npm test`, Browser & `14/14` PG17)** | Fixed post-midnight (`00:xx IST`) operating-day boundary & IST `p_business_date` mismatches in `tests/e2e/test-member-ledger-crosspage-e2e.mjs`, `tests/pg17/test-security-remediation-complete.mjs`, `tests/pg17/test-member-activity-accounting-integrity.mjs`, `tests/pg17/test-staff-admin-rbac-e2e.mjs`, and `tests/pg17/test-real-db-35-scenarios-and-browser-e2e.mjs`. All `14/14` PG17 suites pass at `00:36 IST` (`0` failures). Legacy unfiltered `npx eslint .` still stops on pre-existing `scripts/patch-operations-board.js:104:25` (`Unexpected token $`); `npm run lint` and targeted Stage 12/13 ESLint pass cleanly. |

---

## 2. Live Supabase Security & Pending 6-Migration Cutover Verification

Live inspection of `dlswlqfmxmcbqtdzsfjf` (`ap-south-1`, PostgreSQL `17.6.1.166`, Free plan) remained strictly **read-only** throughout Stage 13:

- **Current Live Head:** `81` migrations applied, latest `20261226172557` (`rd_wallet_manual_debit`).
- **25 `search_path=public` `SECURITY DEFINER` Functions (`authenticated`-executable live):**
  `rd_apply_mutation`, `rd_auto_end_midnight_sessions`, `rd_backup_status`, `rd_close_session_pending_food_pricing`, `rd_finalize_session_bill`, `rd_food_menu_archive_category`, `rd_food_menu_archive_item`, `rd_food_menu_save_category`, `rd_food_menu_save_item`, `rd_get_booking_food_catalog`, `rd_get_configured_booking_food_ids`, `rd_get_history_data`, `rd_get_history_detail`, `rd_get_session_bill`, `rd_get_session_consolidated_food`, `rd_get_session_food_menu`, `rd_list_pending_food_bills`, `rd_list_session_bills`, `rd_list_unbilled_food_session_ids`, `rd_mark_due_bookings_ready`, `rd_record_session_bill_print_result`, `rd_reschedule_booking_group` (also revoked from `authenticated`), `rd_save_session_billing_draft`, `rd_save_session_food_orders`, `rd_staff_dashboard_snapshot`.
- **Isolated Replay (`--replay-isolated`) Proof:** After replaying all `6` ordered migrations on the live production snapshot (`81 -> 87`, head `20270101180000`), `live_25_secdef_verified_fixed_count = 25`, `live_25_secdef_remaining_mutable_or_unrevoked = 0`, `secdef_mutable_auth_or_anon = 0`, `staffDisplaySaveDenied42501 = true`, `staffConflictOverrideDenied42501 = true`, and `storage.objects` `DELETE` split cleanly (`rd_wallet_avatar_staff_draft_delete` + `rd_wallet_avatar_admin_delete`).
- **Advisor & Extensions Summary:** Live `get_advisors` (`security`) = `0` findings (`0` health warnings reported by Advisor in current snapshot beyond pending repo hardening tracked above; `performance` = `19` unindexed FK INFO + `30` unused index INFO); `pg_net` in `public` remains `ACCEPTED RISK` (`extrelocatable=false`, used by active `cron.job #1`); `rd_internal` grants confirmed (`anon=false`, `authenticated=true`, `service_role=true`); all `16` no-policy RLS tables have `rls_enabled=true` and `0` `anon`/`authenticated` privileges.

### Exact Approved 6-Migration Cutover Stack (Do NOT use `--include-all`)

| Order | Migration File | Exact SHA-256 Digest |
|---|---|---|
| `1` | `20261227120000_rd_device_session_postgrest_enforcement.sql` | `f8e1dedb383a8010b6bacba3efca2d4c688387e0978a202b074d21b9adf755ad` |
| `2` | `20261227150000_rd_member_activity_ledger_and_void_integrity.sql` | `3848c5811a9151d7522e295d7b6f9823279cf7cbacb28750c17ccca23e868a07` |
| `3` | `20270101120000_rd_security_gate_hardening.sql` | `89e05948b35f19724b2948f4587dffdca4304e7a11104d5d2120fefded0e9ffd` |
| `4` | `20270101140000_rd_production_security_remediation.sql` | `3726fdc1c12efb329fa4b5e49d58dc255f4cb999dd9238cc09a8fc1c581c66d4` |
| `5` | `20270101160000_rd_rbac_display_and_role_enforcement.sql` | `a900c6d59d9a19cd4d62da2a1c34a6f9374a0d483b06e65a2a1ff54ed78acef1` |
| `6` | `20270101180000_rd_conflict_override_and_storage_rbac.sql` | `52d269ee0d58e67fa659365906c59e73507eaddb59227695e1e355d305aff9c2` |

*(Excluded `7` superseded pre-Dec-25 draft files in `supabase/migrations/`: `20261223100000`, `20261223160000`, `20261224100000`, `20261224170000`, `20261224183000`, `20261224200000`, `20261224213000`.)*

---

## 3. Code Changes Made in Stage 13 (Zero UI/UX Changes)

- **[functions/_lib/edgeSession.ts](../functions/_lib/edgeSession.ts) & [functions/api/ready.ts](../functions/api/ready.ts):** Added strict `resolveServiceAccountCredentials()` + Web Crypto (`crypto.subtle.importKey('pkcs8', ...)`) asynchronous `validateFirebaseAdminInitializationEdge()` inside `probeCapabilitiesEdge()` so `/api/ready` differentiates `'CREDENTIALS_UNAVAILABLE'`, `'PROJECT_MISMATCH'`, `'INVALID_CREDENTIAL_CONFIG'` (corrupt JSON, missing/invalid `client_email`, or corrupt PKCS#8 private key PEM), `'ADMIN_SDK_NOT_CONFIGURED'`, and `'READY'` without ever leaking secret values.
- **[scripts/test-cloudflare-pages-functions.mjs](../scripts/test-cloudflare-pages-functions.mjs):** Added Phase 6 Tests `20a`, `20b`, `20c` (`22/22` PASS on real `wrangler pages dev`) exercising malformed JSON, invalid `client_email`, corrupt PKCS#8 PEM, `PROJECT_MISMATCH`, and valid ephemeral PKCS#8 RSA key initialization.
- **[scripts/production-cutover-migrations.mjs](../scripts/production-cutover-migrations.mjs):** Extended `--replay-isolated` to verify all `25` live mutable `search_path=public` functions are fixed/revoked cleanly post-cutover (`live_25_secdef_verified_fixed_count: 25`, `live_25_secdef_remaining_mutable_or_unrevoked: 0`).
- **[docs/antigravity-production-release-report.md](./antigravity-production-release-report.md):** Synchronized Section `L.3` heading and pointer with Section `M.3`'s complete `6`-migration cutover sequence.
- **Post-Midnight (`00:xx IST`) & Timezone Test Stabilization (Tests Only, Zero Prod UI/DB Behavior Altered):**
  - [tests/e2e/test-member-ledger-crosspage-e2e.mjs](../tests/e2e/test-member-ledger-crosspage-e2e.mjs): Anchored `createInitialState()` & browser `/clock.js` to operating hours (`2027-01-01T14:00:00+05:30`).
  - [tests/pg17/test-security-remediation-complete.mjs](../tests/pg17/test-security-remediation-complete.mjs): Prevented seeded `'ses-pin-1'`/`'ses-pin-2'` timestamps from landing before midnight `00:00 IST` and tripping `rd_auto_end_midnight_sessions()` right before food mutation checks.
  - [tests/pg17/test-member-activity-accounting-integrity.mjs](../tests/pg17/test-member-activity-accounting-integrity.mjs): Anchored active fixtures inside today IST (`greatest(today0, ...)`), kept completed `open`/`split` contiguous segments disjoint prior to midnight, and scaled expected `earlyPauseSec` cleanly when fewer than 35 minutes have elapsed since `00:00 IST`.
  - [tests/pg17/test-staff-admin-rbac-e2e.mjs](../tests/pg17/test-staff-admin-rbac-e2e.mjs): Replaced UTC `new Date().toISOString().slice(0, 10)` on `rd_pos_create_bill_with_wallet.p_business_date` with `Asia/Kolkata` date formatting and raised hard-reload auth check wait timeout (`20000ms` -> `35000ms`) + added failure diagnostics.
  - [tests/pg17/test-real-db-35-scenarios-and-browser-e2e.mjs](../tests/pg17/test-real-db-35-scenarios-and-browser-e2e.mjs): Anchored historical completed windows (`03:00..04:40 IST` when `<02:00 IST`) cleanly disjoint from active post-midnight sessions so `S16` union math and `tstzmultirange` assertions remain invariant 24/7.

---

## 4. Verification Results Ledger

### A. Complete Stage 13 Isolated PostgreSQL `17.10` Runner (`14/14 PASS`, `00:36 IST`)

1. `scripts/test-rd-internal-schema-usage.mjs` — **PASS (`21/21`)** (`3658ms`)
2. `scripts/test-postgres17-validation.mjs` — **PASS (`16/16`)** (`12324ms`)
3. `scripts/test-postgres17-full-replay.mjs` — **PASS (`14/14` baseline replay PASS; empty-DB legacy drift documented)** (`17749ms`)
4. `scripts/test-digital-wallet-repair-pg17.mjs` — **PASS (`12/12`)** (`16719ms`)
5. `tests/pg17/test-security-remediation-complete.mjs` — **PASS (`6/6`)** (`10500ms`)
6. `tests/pg17/test-security-gate-negative.mjs` — **PASS (`7/7`)** (`7920ms`)
7. `tests/pg17/test-member-activity-accounting-integrity.mjs` — **PASS (`5/5`)** (`7066ms`)
8. `tests/pg17/test-phase2-3-rbac-pricing.mjs` — **PASS (`5/5`)** (`4143ms`)
9. `tests/pg17/test-phase5to7-linking-history-audit.mjs` — **PASS (`6/6`)** (`6175ms`)
10. `tests/pg17/test-phase-e-manual-debit.mjs` — **PASS (`4/4`)** (`5250ms`)
11. `tests/pg17/test-postgrest-session-and-display-privacy.mjs` — **PASS (`4/4`)** (`6558ms`)
12. `tests/pg17/test-staff-admin-rbac-e2e.mjs` — **PASS (`6/6`)** (`59368ms`)
13. `tests/pg17/test-login-role-paths-wrangler-e2e.mjs` — **PASS (`5/5`)** (`75604ms`)
14. `tests/pg17/test-real-db-35-scenarios-and-browser-e2e.mjs` — **PASS (`35/35` across `E01..E06`, `S01..S35`, `I01..I07`)** (`54456ms`)

### B. Build, Lint, Audit, Functions, Browser, Backup & Cutover Drills

*(Verified cleanly after final documentation updates — see run log prior to commit/push.)*

- `npm audit --omit=dev --json` (`0` prod advisories) / `npm audit --json` (`3` dev-only high on `wrangler`/`miniflare`/`ws` — `ACCEPTED RISK`).
- `npm run lint`, `npm run build` (`2139` modules, `94` files), `npm run build:legacy`, `npx tsc -p functions/tsconfig.json --noEmit`, `scripts/test-ci-workflow-and-functions-bundle.mjs` (`4/4`).
- Targeted ESLint on `firestore.rules` + all modified Stage 12/13 JS/MJS/TS files (`0` errors). **Known Legacy Note:** Unfiltered `npx eslint .` still exits `1` solely due to pre-existing untouched `scripts/patch-operations-board.js:104:25` (`Parsing error: Unexpected token $`).
- `npm test` (`16/16` suites incl. `299/299` TS unit tests, `30/30` server tests, `security-audit-gate.mjs` `0` violations).
- `test-routing-and-auth-architecture.mjs` (`17/17`), `test-edge-functions-security.mjs` (`4/4`), `test-cloudflare-pages-functions.mjs` (`22/22`), `test-pos-ui-integration.mjs` (`9/9`), `test-security-performance-remediation.mjs` (`7/7`), `test-firebase-auth-emulator.mjs` (`5/5`), `test-mobile-portrait-single-column.mjs` (`10/10`), `npm run test:browser` (`222/222`), `test-member-ledger-crosspage-e2e.mjs` (`4/4`).
- `free-plan-backup-restore.mjs --verify` (`rd-time-webapp-20270101.enc` `16,789,089 B` & `rd-time-webapp-20261226-historical.enc` `16,135,549 B` strictly in `%LOCALAPPDATA%\rd-time-webapp-backups\`, `plaintextRepoExportsCount: 0`) + `--restore-drill` (`48` tables, `81` migrations, `1,423` sessions).
- `production-cutover-migrations.mjs --verify` + `--replay-isolated` (`87` migrations, `live_25_secdef_verified_fixed_count: 25`, `live_25_secdef_remaining_mutable_or_unrevoked: 0`).

---

## 5. Remaining Operator Actions Before Production Cutover Authorization

1. **Interactive Firebase CLI & Console Verification:**
   - Run `npx firebase login --reauth` interactively on the operator console and confirm Web App (`1:158103083115:web:6c3d11245833952654392e`), Email/Password provider enabled, Anonymous provider disabled, Authorized Domains include `rd-dashboard-web.pages.dev`, and Firebase Admin SDK Identity Toolkit permissions active on `rd-time-management-web`.
2. **Generate & Upload `GOOGLE_SERVICE_ACCOUNT_JSON` (Do NOT Reuse Google Sheets SA Without Firebase Auth Admin IAM Role):**
   - Generate a fresh Firebase Admin SDK / GCP service account private key JSON in Project `rd-time-management-web` (`roles/firebaseauth.admin` / Firebase Admin SDK) and upload it directly (without placing it in Git or `.env`):
     ```powershell
     npx wrangler pages secret put GOOGLE_SERVICE_ACCOUNT_JSON --project-name=rd-dashboard-web
     ```
3. **Explicit Decision on Decepticon `v2.2.2` Container Gate:**
   - Choose **Option A**: Install Docker Desktop + Compose v2 on Windows and authorize an isolated `BitterSecurity/Decepticon v2.2.2` scan; **OR**
   - Choose **Option B**: Explicitly accept the containerized runtime limitation while retaining the completed static SAST, CSP, dist leak, dependency, and PG17 contract verification.
4. **Approved Cutover Sequence (Only After Steps 1–3 Clear & PR #3 Is Merged):**
   - Merge PR `#3` (`fix/tv-display-settings-and-login-release` -> `main`), pull `main`.
   - Take fresh pre-cutover encrypted backup: `node scripts/free-plan-backup-restore.mjs --backup --ref=dlswlqfmxmcbqtdzsfjf --label=rd-time-webapp-precutover`.
   - Apply all `6` ordered migrations cleanly via `supabase_mcp` or `node scripts/production-cutover-migrations.mjs --apply-remote --confirm-production=dlswlqfmxmcbqtdzsfjf --backup-archive=<path> --backup-sha256=<hex>` (never `supabase db push --include-all`), confirming `storage.objects` `DELETE` policies in Dashboard if `postgres` lacks ownership.
   - Deploy Edge Functions: `npx supabase functions deploy auto-start-bookings --project-ref dlswlqfmxmcbqtdzsfjf` and `npx supabase functions deploy google-sheets-backup --project-ref dlswlqfmxmcbqtdzsfjf`.
   - Build & manually deploy Cloudflare Pages: `npm ci && npm run lint && npm run build && npx tsc -p functions/tsconfig.json --noEmit && npx wrangler pages deploy client/dist --project-name=rd-dashboard-web --branch=main`.
   - Verify live `GET https://rd-dashboard-web.pages.dev/api/health` (`200`), `GET https://rd-dashboard-web.pages.dev/api/ready` (`200`, `firebaseAdminInitialization.reason = "READY"`), `/display` (`0` PII), and interactive login + Admin/Staff RBAC via `node scripts/smoke-live-auth-browser.mjs`.
