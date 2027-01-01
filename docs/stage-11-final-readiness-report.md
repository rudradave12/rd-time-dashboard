# RD TIME DASHBOARD — Stage 11 Final Implementation Closure & Production Readiness Report

**Generated At (UTC / IST):** `2027-01-01T16:55Z` (`2027-01-01 22:25 IST`)  
**Repository:** `https://github.com/rudradave12/rd-time-dashboard`  
**Feature Branch:** `fix/tv-display-settings-and-login-release` (merged `origin/main` `dcf8bfd` via `66d51f6`, PR `#3` OPEN and UNMERGED)  
**Target Supabase:** `rd-time-webapp` (`dlswlqfmxmcbqtdzsfjf`, `ap-south-1`, PostgreSQL `17.6.1.166`, **Free plan**)  
**Target Firebase:** `rd-time-management-web` (`Web App: 1:158103083115:web:6c3d11245833952654392e`)  
**Target Cloudflare Pages:** `rd-dashboard-web` (`https://rd-dashboard-web.pages.dev`, GitHub CI/CD **disabled**, manual Wrangler deploy only)

> **FINAL STAGE 11 VERDICT: `NOT READY FOR PRODUCTION DEPLOYMENT`**
>
> All code-level, static, build, security-gate, migration-replay, backup/restore-script, and automated test work on `fix/tv-display-settings-and-login-release` is **complete (`0` failures across all runnable suites)**. Production deployment remains **held cleanly** (no PR `#3` merge, no live Supabase DDL, no Edge Function deploy, and no Cloudflare deploy) because **mandatory external/operator prerequisites remain `BLOCKED`**:
> 1. **Firebase live Console verification (`BLOCKED`):** `npx firebase-tools` OAuth refresh returns `400` / `401 Unauthenticated` on this machine, so interactive verification of providers, authorized domains, Identity Toolkit API, and Firebase Admin IAM permissions on `rd-time-management-web` requires operator action.
> 2. **Cloudflare Pages Firebase Admin SDK secret (`BLOCKED`):** `GOOGLE_SERVICE_ACCOUNT_JSON` (or `FIREBASE_SERVICE_ACCOUNT_CLIENT_EMAIL` + `FIREBASE_SERVICE_ACCOUNT_PRIVATE_KEY` for `rd-time-management-web`) is missing from Cloudflare Pages `rd-dashboard-web` `production`, causing `/api/ready` to return `503`.
> 3. **Containerized Decepticon runtime (`BLOCKED` if required):** Docker Desktop + Compose v2 are absent (`DOCKER_FOUND=False`), blocking containerized `BitterSecurity/Decepticon v2.2.2` agents while static/supply-chain/contract checks are complete.

---

## 1. Mandatory Stage 11 Readiness Matrix

| Area | Final status | Evidence |
|---|---|---|
| **Branch/PR** | **PASS** | `fix/tv-display-settings-and-login-release` cleanly merged `origin/main` (`dcf8bfd` via `66d51f6`, `0` conflicts); PR `#3` OPEN (`mergeable: true`, `mergeable_state: clean`, `8` commits ahead / `0` behind `main`); `.github/workflows/` absent (`False`); manual Wrangler deployment preserved. |
| **CodeQL** | **PASS** *(branch source remediated)* / **NOT TESTED** *(remote re-scan)* | Remediated all remaining `main` open CodeQL alert patterns (`#31` `scripts/smoke-live-auth-browser.mjs`, `#32` `scripts/test-mobile-responsive-hardening.mjs`, `#33` `tests/e2e/test-member-ledger-crosspage-e2e.mjs`) plus `tests/pg17/test-staff-admin-rbac-e2e.mjs` (removed string `eval`/`evalExpr`/`waitFor` -> `Runtime.callFunctionOn` `callFn`/`waitForFn`, replaced dynamic gateway URLs with static `ALLOWED_EMU_ROUTES` `Map`), adding to Stage 10's fixes (`server/src/app.ts`, `server/src/routes/auth.ts`, `server/src/routes/history.ts`, `client/src/utils/profileMedia.ts`, `cryptoRandom.ts`, `test-digital-wallet-migration.mjs`, `test-login-role-paths-wrangler-e2e.mjs`, `test-real-db-35-scenarios-and-browser-e2e.mjs`). `codeql` CLI is absent (`CODEQL_FOUND=False`) and GitHub Actions CI remains intentionally disabled, so remote GitHub alert state is **NOT TESTED**. |
| **Decepticon** | **BLOCKED** *(containerized stack)* / **PASS** *(static & supply-chain)* / **ACCEPTED RISK** *(`3` dev-only npm advisories)* | Re-verified `docker` / Compose v2 unavailable (`DOCKER_FOUND=False`); containerized `BitterSecurity/Decepticon v2.2.2` agents did not run (**BLOCKED**) and exploitation/red modules remain **NOT TESTED**. Completed static SAST, `client/dist` secret/map scan (`94` files, `0` violations), CSP `_headers`, DOM XSS checks, and `npm audit --omit=dev --json` (**`0` production vulnerabilities**; `3` dev-only high on `wrangler`/`miniflare`/`ws` recorded as **ACCEPTED RISK**). |
| **Backup/restore** | **PASS** | Verified `%LOCALAPPDATA%\rd-time-webapp-backups\rd-time-webapp-20270101.enc` (`16,789,089 B`, `SHA256: 06631519A9E9A2D9D2E63E3DDEFE5274DDD7414F066C4C10CEF7DFB1EE4AB88F`) + DPAPI key (`32 B`) outside Git. Encrypted & moved legacy Dec-26 plaintext dump out of `E:\RD DASHBOARD WEB APP\backups/` to `rd-time-webapp-20261226-historical.enc` (`16,135,549 B`, `SHA256: 10e7955e7a486a274a9ba0d11ba17f598f3e125a939f6576a29d329dc8aa9bae`), achieving `plaintextRepoExportsCount: 0`. Authored & ran `node scripts/free-plan-backup-restore.mjs --restore-drill`: restored cleanly into disposable PG `17.10` (`48` tables, `275` constraints, `150` indexes, `153` functions, `57` triggers, `32` policies, `81` migrations head `20261226172557`, `1,423` sessions, `171` bookings, `5` pos_bills, `13` session_bills, `1` wallet_member, `anon` deny + `get_public_display()` object). |
| **Supabase schema and roles** | **PASS** *(baseline & connectivity)* / **FAIL** *(live lag until cutover)* | Re-verified `dlswlqfmxmcbqtdzsfjf` (`ap-south-1`, PG `17.6.1.166`, Free plan): `81` live migrations (`head: 20261226172557`), `auth.users = 0`, `storage.objects = 0`, `rd_internal.firebase_staff_allowlist` clean (`2` active `admin`, `1` active `staff`, `uid_len = 28`), `12` Edge secret names present, `cron.job` `#1` & `#2` `active = true`. Live DB remains at pre-cutover state (`rd_wallet_avatar_staff_delete` policy, `save_display_profile` staff access, and `25+` mutable/public `search_path` fns fixed in pending migrations). |
| **Migrations** | **PASS** *(branch & isolated replay)* | Verified exact SHA-256 digests of all `6` cutover files (`20261227120000`–`20270101180000`) and excluded `7` superseded `20261223*`–`20261224*` drafts (`npx supabase db push --remote=dlswlqfmxmcbqtdzsfjf --dry-run` confirmed `DbPushMissingRemoteError` targeting those 7 drafts; `--include-all` must NOT be used). Authored & ran `node scripts/production-cutover-migrations.mjs --verify` + `--replay-isolated` over encrypted prod snapshot: `81 -> 87` migrations (`head: 20270101180000`), `50` tables, `rls_no_policy_count = 0`, `secdef_mutable_auth_or_anon = 0`, `secdef_anon = ['public.get_public_display']`, `100%` row preservation, `staffDisplaySaveDenied42501 = true`, `staffConflictOverrideDenied42501 = true`, `storage_delete_policies` split between `drafts/%` and admin-only. Hosted DDL held per Stage 11 rule. |
| **Firebase** | **BLOCKED** *(live Console verification)* / **PASS** *(Auth Emulator)* | `npx firebase-tools projects:list --non-interactive` fails (`401 Unauthenticated` / OAuth refresh `400`), keeping live Console inspection of `rd-time-management-web` (`providers`, `authorized domains`, `Identity Toolkit API`, `Admin SDK IAM`) **BLOCKED**. Runtime Web App config parity (`1:158103083115:web:6c3d11245833952654392e`) and real Firebase Auth Emulator E2E (`5/5`, RBAC `6/6`, login-role-paths `5/5`, 35-scenario PG17 E2E `35/35`) **PASS**. |
| **Edge Functions** | **PASS** *(repo bundle & live unauth 401/405)* / **FAIL** *(live deploy held)* | Verified `supabase/functions/auto-start-bookings/index.ts` and `supabase/functions/google-sheets-backup/index.ts` implement `constantTimeEquals()`, `EDGE_JOB_SECRET`, `x-rd-job-secret`, `POST`-only (`405` GET / `401` unauth), service-role isolation, and no secret logging. Prepared `npx supabase functions deploy` commands; live v5 (`044a72...`) & v7 (`e8e152...`) remain untouched until approved cutover. |
| **Cloudflare runtime** | **BLOCKED** *(`GOOGLE_SERVICE_ACCOUNT_JSON` missing)* / **FAIL** *(live deploy stale)* | `rd-dashboard-web` (`sourceType: null`) has `9` `VITE_*` plain-text vars, `6` server `plain_text` bindings (`SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `FIREBASE_PROJECT_ID`, `FIREBASE_ADMIN_REVOCATION_ENABLED`, `DEVICE_SESSION_TTL_HOURS`, `RD_POS_WALLET_SPLIT_MIGRATION_APPLIED`), and encrypted secret `SUPABASE_SECRET_KEY`. **`GOOGLE_SERVICE_ACCOUNT_JSON`** (or `FIREBASE_SERVICE_ACCOUNT_CLIENT_EMAIL` + `FIREBASE_SERVICE_ACCOUNT_PRIVATE_KEY` for `rd-time-management-web`) is missing, so `/api/ready` fails closed with `503`. Active deploy remains stale `a0c70052` (`uses_functions: false`). |
| **Regression tests** | **PASS** | Post-final-edit Stage 11 run achieved **`0` failures**: `lint`, `build`, `build:legacy`, `tsc -p functions/tsconfig.json --noEmit`, `test-ci-workflow-and-functions-bundle` (`4/4`), `npm test` (`16/16` sub-commands: `59/59`, `46/46`, `48/48`, `38/38`, `299/299`, `10/10`, `5/5`, `7/7`, wallet static, `10/10`, `4/4`, `10/10`, `15/15`, `10/10`, security gate `94` files / `0` violations, server `30/30`), `routing-auth` (`17/17`), `cf-functions` (`18/18` incl. `/api/ready` `200`/`503`), `pos-ui` (`9/9`), `sec-perf` (`7/7`), `firebase-emu` (`5/5`), `mobile-portrait` (`10/10`), `test-browser` (`222/222`), `member-crosspage-e2e` (`4/4`), `free-plan-backup-restore --restore-drill`, `production-cutover-migrations --replay-isolated`, and **all `14/14` isolated PG `17.10` suites**. |
| **Manual Wrangler package** | **PASS** | `npm run build` produces `client/dist` (`94` assets, `0` sourcemaps/leaks); `npx tsc -p functions/tsconfig.json --noEmit` & `test-ci-workflow-and-functions-bundle.mjs` (`4/4`) confirm `functions/` compiles via Wrangler CLI, registers all `7` `/api/*` routes, and stays separate from `client/dist`. Deploy command `npx wrangler pages deploy client/dist --project-name=rd-dashboard-web --branch=main` verified ready. |
| **Production release** | **BLOCKED** | Held cleanly per Stage 11 hold + unfinished Firebase Console (`Task B`), Cloudflare `GOOGLE_SERVICE_ACCOUNT_JSON` (`Task C`), and Decepticon container prerequisite (`Task D`). PR `#3`, `main`, Supabase (`81` migrations), Edge v5/v7, and Cloudflare `rd-dashboard-web` (`a0c70052`) remain completely untouched. |

---

## 2. Task-by-Task Verification Details

### Task A — Feature Branch & GitHub CodeQL
- Re-verified branch `fix/tv-display-settings-and-login-release` merged cleanly with `origin/main` (`dcf8bfd` via `66d51f6`, `0` conflicts), PR `#3` (`mergeable: true`, `clean`), and `.github/workflows/` absent.
- Closed all remaining open `main` CodeQL patterns (`#31`–`#33`) plus `tests/pg17/test-staff-admin-rbac-e2e.mjs` by replacing CDP string `eval`/`evalExpr`/`waitFor` helpers with `Runtime.callFunctionOn` (`callFn`/`waitForFn`) and static `ALLOWED_EMU_ROUTES` `Map` lookup. Source scan confirms `eval/evalExpr/waitFor = 0` across all 6 hardened browser/PG17 E2E files and `Math.random() = 0` in runtime/legacy source (`client/src`, `server/src`, `shared/src`, `database/src`, `functions`, `supabase/functions`).

### Tasks B & C — Firebase Interactive Auth & Cloudflare Firebase Admin Secret
- Inspected `functions/_lib/edgeSession.ts:355-391` (`resolveServiceAccountCredentials`): supports either **`GOOGLE_SERVICE_ACCOUNT_JSON`** (JSON containing `client_email`, `private_key`, and optional `project_id` validated strictly against `rd-time-management-web`) or **`FIREBASE_SERVICE_ACCOUNT_CLIENT_EMAIL` + `FIREBASE_SERVICE_ACCOUNT_PRIVATE_KEY`**.
- `scripts/test-cloudflare-pages-functions.mjs` (`18/18` PASS) verified `/api/ready` returns `200` (`firebaseAdminRevocationConfigured: true`, `deviceSessionsPersistentReady: true`) when configured cleanly with RS256 service-account test credentials and fails closed (`503` / `503 TAKEOVER_UNAVAILABLE`) when omitted, while rejecting unauthorized callers (`401`/`403`/`409`).
- **Remaining operator steps required before cutover:** see Section 5.

### Task D — Decepticon `v2.2.2`
- `docker` / Compose v2 remain absent (`DOCKER_FOUND=False`); Docker Desktop was not installed silently. Containerized agents are recorded **BLOCKED**; static/SAST/supply-chain/contract audits passed (`0` prod vulnerabilities; `3` dev-only high on `wrangler`/`miniflare`/`ws` logged as **ACCEPTED RISK** pending upstream `miniflare` update).

### Task E — Free-Plan Manual Backup & Restore Procedure (Exact Commands)
- Removed legacy plaintext Dec-26 SQL dump from workspace `E:\RD DASHBOARD WEB APP\backups/` after encrypting it outside the repo (`rd-time-webapp-20261226-historical.enc`, `16,135,549 B`). Verified `plaintextRepoExportsCount: 0`.
- Exact commands for the mandatory **pre-cutover** backup (captured immediately before applying live migrations in the later approved cutover stage) and isolated restore verification:
  1. Capture fresh encrypted native PostgreSQL `17` backup outside repo (using short-lived Supabase CLI role over TLS, wiped plaintext immediately):
     ```powershell
     node scripts/free-plan-backup-restore.mjs --backup --ref=dlswlqfmxmcbqtdzsfjf --label=rd-time-webapp-precutover
     ```
  2. Verify archive SHA-256, DPAPI `.key.dpapi` unprotect, AES-256-GCM decryption, and zero plaintext repo files:
     ```powershell
     node scripts/free-plan-backup-restore.mjs --verify "--archive=$env:LOCALAPPDATA\rd-time-webapp-backups\rd-time-webapp-precutover.enc"
     ```
  3. Rehearse restore into disposable local PostgreSQL `17.10` (`ON_ERROR_STOP=1`, schema/data parity + `anon` isolation):
     ```powershell
     node scripts/free-plan-backup-restore.mjs --restore-drill "--archive=$env:LOCALAPPDATA\rd-time-webapp-backups\rd-time-webapp-precutover.enc"
     ```
  *(Note: Logical `pg_dump`/`pg_dumpall` covers Postgres schemas `public`, `rd_internal`, and `supabase_migrations`; `storage.objects` binaries currently = `0` and must be backed up separately via Storage API if non-zero; Firebase users live in `rd-time-management-web`; Edge Functions & Cloudflare secrets remain managed outside PostgreSQL; this is NOT Free-plan PITR or automatic daily snapshots.)*

### Task F & G — Deterministic Cutover Script, Recovery Procedure & Edge Deploy Commands
- Authored & verified `scripts/production-cutover-migrations.mjs` containing the exact SHA-256 digests for the `6` validated migrations and hard-excluding the `7` superseded `20261223*`–`20261224*` drafts (`npx supabase db push --dry-run` verified why `--include-all` must NEVER be used).
- **Exact Cutover Order (ONLY after Stage 11 blockers clear & cutover is approved):**
  1. Merge PR `#3` -> `main` and pull clean `main` locally.
  2. Run `node scripts/free-plan-backup-restore.mjs --backup --ref=dlswlqfmxmcbqtdzsfjf --label=rd-time-webapp-precutover` + `--restore-drill` and record SHA-256.
  3. Apply the `6` verified migrations strictly in order (`1 -> 6`) via `supabase_mcp` `apply_migration` or `node scripts/production-cutover-migrations.mjs --apply-remote --confirm-production=dlswlqfmxmcbqtdzsfjf --backup-archive=<path> --backup-sha256=<hex>` using `RD_CUTOVER_PG_URL` (`postgres` role, never `cli_login_postgres` read-only dump role):
     1. `20261227120000_rd_device_session_postgrest_enforcement.sql` (`f8e1dedb...`)
     2. `20261227150000_rd_member_activity_ledger_and_void_integrity.sql` (`3848c581...`)
     3. `20270101120000_rd_security_gate_hardening.sql` (`89e05948...`)
     4. `20270101140000_rd_production_security_remediation.sql` (`3726fdc1...`)
     5. `20270101160000_rd_rbac_display_and_role_enforcement.sql` (`a900c6d5...`)
     6. `20270101180000_rd_conflict_override_and_storage_rbac.sql` (`52d269ee...`) — verify `storage.objects` `DELETE` policies in Supabase Dashboard (`rd_wallet_avatar_staff_draft_delete` on `drafts/%` + `rd_wallet_avatar_admin_delete`); if hosted `postgres` lacked `supabase_storage_admin` ownership and logged notice, apply via Dashboard -> Storage -> Policies UI / owner role.
  4. Deploy synced Supabase Edge Functions (preserving `verify_jwt=false` & Vault-backed `x-rd-job-secret` cron architecture):
     ```powershell
     npx supabase functions deploy auto-start-bookings --project-ref dlswlqfmxmcbqtdzsfjf
     npx supabase functions deploy google-sheets-backup --project-ref dlswlqfmxmcbqtdzsfjf
     ```
  5. Deploy Cloudflare Pages + Functions manually via Wrangler (CI/CD & Git source remain disabled):
     ```powershell
     npm ci
     npm run lint && npm run build && npx tsc -p functions/tsconfig.json --noEmit
     npx wrangler pages deploy client/dist --project-name=rd-dashboard-web --branch=main
     ```
  6. Run post-deploy checks (`/api/health`, `/api/ready` = `200`, `node scripts/smoke-live-auth-browser.mjs`, Edge Function `405`/`401`/cron verification, `/display` PII check).
- **Rollback / Forward-Recovery Procedure:**
  - Prefer a **forward corrective SQL migration** if an application bug appears post-cutover so existing financial ledger rows (`pos_bills`, `session_bills`, `wallet_transactions`, `sessions`, `bookings`) since cutover are preserved cleanly.
  - Full point-in-time rollback is NOT instant on Supabase Free plan (no PITR). Disaster recovery restores `rd-time-webapp-precutover.enc` (`--restore-drill` / `psql -v ON_ERROR_STOP=1` after decrypting in memory) into a recovery PostgreSQL 17 / replacement Supabase project, re-deploys Edge Functions + Storage policies + Secrets (`SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`), and switches Cloudflare Pages environment bindings to the recovery project URL/keys.

---

## 3. Exact Observed Test Run Ledger (Stage 11 Final State)

| Check / Suite | Result | Observed Output Summary |
|---|---|---|
| `npm audit --omit=dev --json` | **PASS** | `{"info":0,"low":0,"moderate":0,"high":0,"critical":0,"total":0}` |
| `npm audit --json` | **ACCEPTED RISK** | `{"info":0,"low":0,"moderate":0,"high":3,"critical":0,"total":3}` (dev-only `wrangler`/`miniflare`/`ws`) |
| `npm run lint` | **PASS** | `tsc --noEmit` exit `0` |
| `npm run build` | **PASS** | Shared + client (`tsc -b` + `vite build`, `2139` modules) exit `0` |
| `npm run build:legacy` | **PASS** | Shared + database + server + client all built exit `0` |
| `npx tsc -p functions/tsconfig.json --noEmit` | **PASS** | Functions TypeScript check exit `0` |
| `node scripts/test-ci-workflow-and-functions-bundle.mjs` | **PASS** | `4/4` passed (`functions/` compiled via Wrangler CLI, all `7` `/api/*` routes registered) |
| `npm test` (`scripts/run-test-suite.mjs`) | **PASS** | **16/16 sub-commands passed (`0` failed):** `test-production-readiness` `59/59`, `test-time-presentation` `46/46`, `test-midnight-and-operations-boundary` `48/48`, `test-session-availability-and-state` `38/38`, `run-ts-unit-tests` `299/299`, `test-pos-billing` `10/10`, `test-pos-exports` `5/5`, `test-pos-db-migrations` `7/7`, `test-digital-wallet-migration` PASS, `test-booking-food-and-payment` `10/10`, `test-backend-integration-reconciliation` `4/4`, `test-history-integrity` `10/10`, `test-next-available-mode --unit-only` `15/15`, `test-upgrade-regressions` `10/10`, `security-audit-gate` (`94` files / `0` violations), server `tsx --test` `30/30` |
| `node scripts/test-routing-and-auth-architecture.mjs` | **PASS** | `17/17` passed |
| `node scripts/test-cloudflare-pages-functions.mjs` | **PASS** | `18/18` passed (incl. `/api/ready` `200` & `503` unconfigured, RS256 JWKS, `401`/`403`/`409`) |
| `node scripts/test-pos-ui-integration.mjs` | **PASS** | `9/9` passed |
| `node scripts/test-security-performance-remediation.mjs` | **PASS** | `7/7` passed |
| `node scripts/test-firebase-auth-emulator.mjs` | **PASS** | `5/5` passed |
| `node scripts/test-mobile-portrait-single-column.mjs` | **PASS** | `10/10` passed |
| `npm run test:browser` (`test-mobile-responsive-hardening.mjs`) | **PASS** | `222/222` passed |
| `node tests/e2e/test-member-ledger-crosspage-e2e.mjs` | **PASS** | `4/4` passed |
| `node scripts/free-plan-backup-restore.mjs --restore-drill` | **PASS** | `48` tables, `81` migrations, `1,423` sessions, `0` plaintext repo exports, `anon` isolated |
| `node scripts/production-cutover-migrations.mjs --replay-isolated` | **PASS** | `87` migrations, `0` RLS-no-policy, `0` mutable auth/anon SECDEF, `42501` staff display & conflict override denials |
| Isolated PG `17.10` Runner (`run-all-pg17-suites.mjs`) | **PASS** | **14/14 scripts exited `0`:** `test-rd-internal-schema-usage` (`21/21`), `test-postgres17-validation` (`16/16`), `test-postgres17-full-replay` (PASS `0`), `test-digital-wallet-repair-pg17` (`12/12`), `test-security-remediation-complete` (`6/6`), `test-security-gate-negative` (`7/7`), `test-member-activity-accounting-integrity` (`5/5`), `test-phase2-3-rbac-pricing` (`5/5`), `test-phase5to7-linking-history-audit` (`6/6`), `test-phase-e-manual-debit` (`4/4`), `test-postgrest-session-and-display-privacy` (`4/4`), `test-staff-admin-rbac-e2e` (`6/6`), `test-login-role-paths-wrangler-e2e` (`5/5`), `test-real-db-35-scenarios-and-browser-e2e` (`35/35`) |

---

## 4. Exact Remaining Blockers & Operator Actions Required

1. **Verify Live Firebase Project via Interactive CLI / Console (`Task B`):**
   - Run `npx firebase login --reauth` interactively (or inspect project `rd-time-management-web` in Firebase Console).
   - Confirm: Web App `1:158103083115:web:6c3d11245833952654392e`, Email/Password enabled, Anonymous disabled, `rd-dashboard-web.pages.dev` in Authorized Domains, Identity Toolkit API enabled, and Admin SDK service account active.
2. **Provision Firebase Admin SDK Secret on Cloudflare Pages (`Task C`):**
   - In **Cloudflare Dashboard → Workers & Pages → `rd-dashboard-web` → Settings → Environment variables → Production (Encrypted)** (or via `npx wrangler pages secret put GOOGLE_SERVICE_ACCOUNT_JSON --project-name=rd-dashboard-web`), add **`GOOGLE_SERVICE_ACCOUNT_JSON`** (or `FIREBASE_SERVICE_ACCOUNT_CLIENT_EMAIL` + `FIREBASE_SERVICE_ACCOUNT_PRIVATE_KEY`) belonging to `rd-time-management-web` with Firebase Authentication Admin permissions (do NOT reuse Google Sheets SA unless Firebase Admin IAM is verified).
3. **Containerized Decepticon Prerequisite (`Task D`):**
   - Either install **Docker Desktop + Compose v2** on the workstation to execute containerized `BitterSecurity/Decepticon v2.2.2` agents against the isolated local stack, **or** explicitly accept static/SAST/supply-chain coverage with containerized execution marked `BLOCKED`.
