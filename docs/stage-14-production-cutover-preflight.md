# RD TIME DASHBOARD — Stage 14A Controlled Production Cutover Preflight

**Prepared At (UTC / IST):** `2027-01-01T19:46Z` (`2027-01-02 01:16 IST`)  
**Repository:** `https://github.com/rudradave12/rd-time-dashboard`  
**Release Branch:** `fix/tv-display-settings-and-login-release`  
**Current Verified Branch Commit:** `5d6ee46ddba4b19c96083d5fe6537c218786b783ebd97be0c34d2f0bea70f48b` *(includes Stage 12 commit `783739f7d925571c9510d40cbbdcc40f01ef26e3408461110513adadf034c339` plus Stage 13 readiness, PKCS#8 SA validation, PR `#3` 6-migration sync, and post-midnight E2E stabilization)*  
**Target Production Branch:** `main` (`dcf8bfd10e26a417b120b91bc3bd3eed2cffdac9410e3f0f49c7b7ac3909adec`)  
**Pull Request:** `#3` (`OPEN`, `merged: false`, `mergeable: true`, `mergeable_state: clean`)  
**Target Supabase Project:** `rd-time-webapp` (`dlswlqfmxmcbqtdzsfjf`, `ap-south-1`, PostgreSQL `17.6.1.166`, **Free plan**)  
**Target Firebase Project:** `rd-time-management-web` (`158103083115`, Web App `1:158103083115:web:6c3d11245833952654392e`)  
**Target Cloudflare Pages Project:** `rd-dashboard-web` (`https://rd-dashboard-web.pages.dev`, Git `source: null`, previous deploy `a0c70052`, `uses_functions: false`)  
**Decepticon Policy:** Explicitly **deferred** by operator; Docker installation is **not** required and is **not** a release blocker.

> ## Preflight Verdict: `READY FOR PRODUCTION CUTOVER APPROVAL`
>
> **Strict Approval Gate:** This Stage 14A document is **preflight only**. PR `#3` has **NOT** been merged, production SQL migrations have **NOT** been applied, Supabase Edge Functions have **NOT** been deployed, Cloudflare Pages has **NOT** been published, GitHub CI/CD has **NOT** been enabled, and live data/UI remain untouched. Execution proceeds **only** after explicit operator authorization: **`APPROVE PRODUCTION CUTOVER`**.

---

## 1. Git, Branch & Pull Request Verification

- **Current Branch:** `fix/tv-display-settings-and-login-release`
- **Verified HEAD Commit:** `5d6ee46ddba4b19c96083d5fe6537c218786b783ebd97be0c34d2f0bea70f48b`
- **Working Tree Before Preflight Report Creation:** `0` dirty/untracked files (`clean`). *(Note: [docs/stage-14-production-cutover-preflight.md](./stage-14-production-cutover-preflight.md) was created in this preflight stage; Step A commits it or reviews before merge.)*
- **PR `#3` Live Status:**
  - `state`: `open` | `merged`: `false` | `mergeable`: `true` | `mergeable_state`: `clean`
  - `head.sha`: `5d6ee46ddba4b19c96083d5fe6537c218786b783ebd97be0c34d2f0bea70f48b`
  - `base`: `main` (`dcf8bfd10e26a417b120b91bc3bd3eed2cffdac9410e3f0f49c7b7ac3909adec`)
  - All `6` ordered pending migrations (`20261227120000`–`20270101180000`) are explicitly listed in the PR `#3` description.
- **CI/CD Policy Verification:** `.github` directory does **not** exist (`False`); `scripts/test-ci-workflow-and-functions-bundle.mjs` passed **`4/4`**, confirming manual local build + Wrangler deployment only.

---

## 2. Firebase & Cloudflare Prerequisite Verification (Stage 13A/13B + Live Read-Only Checks)

### A. Firebase (`rd-time-management-web`, `#158103083115`)

- **Firebase CLI Authentication:** **PASS** (`firebase-tools@15.24.0`, `chintudave12345@gmail.com`).
- **Service Account (`firebase-adminsdk-fbsvc@rd-time-management-web.iam.gserviceaccount.com`):** **PASS** (Stage 13B verified valid JSON, matching `project_id` & `client_email`, valid RSA PKCS#8 `private_key`, `POST https://oauth2.googleapis.com/token` RS256 exchange **`HTTP 200`**, `POST .../accounts:lookup` synthetic non-existent UID **`HTTP 200`**, IAM roles `roles/firebase.sdkAdminServiceAgent`, `roles/firebaseauth.admin`, `roles/iam.serviceAccountTokenCreator`).
- **Live Project Auth & API Config (`HTTP 200`):**
  - Email/Password Sign-In: **Enabled** (`email.enabled: true`, `passwordRequired: true`).
  - Anonymous Sign-In: **Disabled** (`anonymousEnabled: false`).
  - Identity Toolkit API: **Enabled** (`serviceusage` `state=ENABLED`).
  - Authorized Domains: **Verified** (`rd-dashboard-web.pages.dev` confirmed present in live `authorizedDomains`).

### B. Cloudflare Pages (`rd-dashboard-web`, `production`)

*(Checked read-only via `wrangler pages secret list` and Cloudflare API; secret values were NOT retrieved.)*

- **Disconnected Git Integration Preserved:** `source: null`, `production_branch: main`.
- **Previous Live Deploy (Unchanged):** `a0c70052` (`2026-12-19T06:02:21Z`, `uses_functions: false`).
- **Encrypted Production Secrets (`secret_text`):**
  - `GOOGLE_SERVICE_ACCOUNT_JSON` — **Present (`secret_text`)**
  - `SUPABASE_SECRET_KEY` — **Present (`secret_text`)**
- **Plain-Text Production Bindings (`plain_text`):**
  - `FIREBASE_PROJECT_ID`: `rd-time-management-web`
  - `FIREBASE_ADMIN_REVOCATION_ENABLED`: `true`
  - `DEVICE_SESSION_TTL_HOURS`: `12`
  - `RD_POS_WALLET_SPLIT_MIGRATION_APPLIED`: `true`
  - `SUPABASE_URL`: `https://dlswlqfmxmcbqtdzsfjf.supabase.co`
  - `SUPABASE_PUBLISHABLE_KEY`: `sb_publishable_yJXt6Ge2X2TieVEH8IVCqg_phq2NUgc`
  - All `9` `VITE_*` browser variables match `rd-time-management-web` (`1:158103083115:web:6c3d11245833952654392e`) and `dlswlqfmxmcbqtdzsfjf`.
- **Functions Compatibility:** [functions/_lib/edgeSession.ts](../functions/_lib/edgeSession.ts) (`resolveServiceAccountCredentials()`, Web Crypto PKCS#8 import, Identity Toolkit lookup/revoke) & [functions/api/ready.ts](../functions/api/ready.ts) (`22/22` local runtime tests PASS). **Live runtime `/api/ready` (`200`, `ready: true`) MUST be verified immediately after Cloudflare Pages deployment (Step K).**

---

## 3. Supabase Cutover Stack, Live Drift Check & Backup Plan (`dlswlqfmxmcbqtdzsfjf`)

### A. Live Database Baseline & Drift Check

- **Live Migration Count & Head:** **`81`** applied migrations in `supabase_migrations.schema_migrations`, latest `20261226172557` (`rd_wallet_manual_debit`). Zero unexpected post-Dec-26 migrations or live drift beyond the documented `20261223*`–`20261224*` local superseded drafts (`0` changes applied since Stage 13).
- **Live Business Row Baseline:** `sessions=1423`, `bookings=171`, `pos_bills=5`, `session_bills=13`, `wallet_members=1`, `wallet_transactions=2`, `allowlist=3`.
- **Never Run `--include-all`:** The `7` superseded draft files (`20261223100000`, `20261223120000`, `20261223140000`, `20261223160000`, `20261224100000`, `20261224120000`, `20261224140000`) remain explicitly excluded by [scripts/production-cutover-migrations.mjs](../scripts/production-cutover-migrations.mjs).

### B. Exact Approved 6-Migration Cutover Order & SHA-256 Digests (`--verify` PASS)

| Order | Migration File | Exact SHA-256 Digest | Bytes |
|---|---|---|---|
| `1` | `20261227120000_rd_device_session_postgrest_enforcement.sql` | `f8e1dedb383a8010b6bacba3efca2d4c688387e0978a202b074d21b9adf755ad` | `12721` |
| `2` | `20261227150000_rd_member_activity_ledger_and_void_integrity.sql` | `3848c5811a9151d7522e295d7b6f9823279cf7cbacb28750c17ccca23e868a07` | `190374` |
| `3` | `20270101120000_rd_security_gate_hardening.sql` | `89e05948b35f19724b2948f4587dffdca4304e7a11104d5d2120fefded0e9ffd` | `31460` |
| `4` | `20270101140000_rd_production_security_remediation.sql` | `3726fdc1c12efb329fa4b5e49d58dc255f4cb999dd9238cc09a8fc1c581c66d4` | `18838` |
| `5` | `20270101160000_rd_rbac_display_and_role_enforcement.sql` | `a900c6d59d9a19cd4d62da2a1c34a6f9374a0d483b06e65a2a1ff54ed78acef1` | `53805` |
| `6` | `20270101180000_rd_conflict_override_and_storage_rbac.sql` | `52d269ee0d58e67fa659365906c59e73507eaddb59227695e1e355d305aff9c2` | `112484` |

### C. Fresh Encrypted Backup & Isolated Restore Verification Commands

Existing offline backup `rd-time-webapp-20270101.enc` (`16,789,089` bytes, SHA-256 `06631519a9e9a2d9d2e63e3ddefe5274ddd7414f066c4c10cef7dfb1ee4ab88f`) passed `--verify` strictly outside Git (`plaintextRepoExportsCount: 0`). Before running any migration SQL during cutover, capture and validate a **fresh** timestamped backup:

```powershell
# 1. Capture fresh AES-256-GCM + DPAPI backup strictly outside repo (%LOCALAPPDATA%\rd-time-webapp-backups\)
node scripts/free-plan-backup-restore.mjs --backup --ref=dlswlqfmxmcbqtdzsfjf --label=rd-time-webapp-precutover-<YYYYMMDD-HHMMIST>

# 2. Verify archive integrity, DPAPI decryption, and zero plaintext exports inside repository
node scripts/free-plan-backup-restore.mjs --verify --archive="$env:LOCALAPPDATA\rd-time-webapp-backups\rd-time-webapp-precutover-<YYYYMMDD-HHMMIST>.enc"

# 3. Boot ephemeral PostgreSQL 17, run ON_ERROR_STOP=1 restore, verify 81 migrations, business row counts & anon deny
node scripts/free-plan-backup-restore.mjs --restore-drill --archive="$env:LOCALAPPDATA\rd-time-webapp-backups\rd-time-webapp-precutover-<YYYYMMDD-HHMMIST>.enc"

# 4. Dry-run deterministic 6-migration replay against the fresh snapshot before touching live DB
node scripts/production-cutover-migrations.mjs --replay-isolated --archive="$env:LOCALAPPDATA\rd-time-webapp-backups\rd-time-webapp-precutover-<YYYYMMDD-HHMMIST>.enc"
```

---

## 4. Supabase Edge Functions Verification & Deploy Commands

Inspected both [supabase/functions/auto-start-bookings/index.ts](../supabase/functions/auto-start-bookings/index.ts) (live **`v5`**, `ezbr_sha256: 044a72...`) and [supabase/functions/google-sheets-backup/index.ts](../supabase/functions/google-sheets-backup/index.ts) (live **`v7`**, `ezbr_sha256: e8e152...`) alongside [supabase/config.toml](../supabase/config.toml):

- **Security Controls Verified (`scripts/test-edge-functions-security.mjs` `4/4 PASS`):**
  - Both enforce `constantTimeEquals(provided, expected)` against `EDGE_JOB_SECRET`.
  - Both accept `x-rd-job-secret` or `Authorization: Bearer <secret>` (`pg_cron` job `#1` `rd-dashboard-edge-jobs` calls `public.rd_trigger_scheduled_edge_jobs()`, which reads `vault.decrypted_secrets` `rd_dashboard_edge_job_secret` and posts `x-rd-job-secret` — preserved cleanly).
  - Non-`POST` requests return `405 Method not allowed.`; missing/invalid secrets return `401 Unauthorized scheduler request.` (`verify_jwt = false` in `supabase/config.toml` intentionally delegates auth to `EDGE_JOB_SECRET`).
  - Zero `console.*` secret logs or sensitive payload leakage.
- **Exact Deployment Commands:**
  ```powershell
  npx supabase functions deploy auto-start-bookings --project-ref dlswlqfmxmcbqtdzsfjf
  npx supabase functions deploy google-sheets-backup --project-ref dlswlqfmxmcbqtdzsfjf
  ```

---

## 5. Cloudflare Pages Build, Wrangler Config & Deployment Commands

- **Wrangler Config ([wrangler.toml](../wrangler.toml)):** `name = "rd-dashboard-web"`, `pages_build_output_dir = "client/dist"`, `compatibility_date = "2026-09-15"`.
- **Verified Preflight Build Output:** `npm run lint` (`0`), `npm run build` (`@rd-dashboard/shared` + `@rd-dashboard/client`, `clientDistFiles=94`, `2139` modules, `0`), `npx tsc -p functions/tsconfig.json --noEmit` (`0`), `npx wrangler pages functions build functions` (`Compiled Worker successfully`, `67,053` bytes), `test-ci-workflow-and-functions-bundle.mjs` (`4/4` PASS).
- **Manual Deployment Commands (After DB Migrations & Edge Deploy):**
  ```powershell
  npm ci
  npm run lint
  npm run build
  npx tsc -p functions/tsconfig.json --noEmit
  npx wrangler pages deploy client/dist --project-name=rd-dashboard-web --branch=main
  ```

---

## 6. Approved Cutover Execution Sequence (`A` -> `N`) & Per-Step Rollback Plan

> **Important Database vs Code Rollback Rule:** Rolling back Cloudflare Pages (`npx wrangler pages deployments ...`) reverts frontend/Functions code **only** — it does **not** roll back committed PostgreSQL schema or operational rows. Use forward corrective SQL (or restore from the verified encrypted pre-cutover logical backup into a recovery instance/clean target before re-syncing) if any post-migration financial or operational writes have occurred.

| Step | Action | Exact Execution & Verification | Rollback Condition & Recovery Action |
|---|---|---|---|
| **A** | Commit any pending preflight doc & merge PR `#3` (`fix/tv-display-settings-and-login-release` -> `main`) after **`APPROVE PRODUCTION CUTOVER`** | Verify `.github` absent; merge PR `#3` without modifying UI/UX or CI/CD. | If wrong PR/diff detected before Step C: `git revert` merge on `main` only (zero live DB/CF impact yet). |
| **B** | Verify local `main` contains approved commit | `git checkout main && git pull origin main`, confirm exact `HEAD` matches PR merge SHA and working tree is clean (`0` dirty files). | Re-sync `main` cleanly before taking pre-cutover backup (`0` live side effects). |
| **C** | Capture fresh encrypted production backup | Run `node scripts/free-plan-backup-restore.mjs --backup --ref=dlswlqfmxmcbqtdzsfjf --label=rd-time-webapp-precutover-<tag>` and record exact `sha256` & size outside Git. | If backup fails or SHA-256 check fails: **ABORT CUTOVER IMMEDIATELY** (live DB remains untouched at `81` migrations). |
| **D** | Restore-test fresh backup in isolated PG17 & run cutover replay | Run `--verify`, `--restore-drill`, and `production-cutover-migrations.mjs --replay-isolated` against the fresh `.enc` archive (`ON_ERROR_STOP=1`, exact business row counts + `25/25` SECDEF + `42501` checks PASS). | If restore or replay reports any SQL/count mismatch: **ABORT CUTOVER** before running remote DDL. |
| **E** | Apply the `6` migrations in exact order (`1` -> `6`, **never** `--include-all`) | Apply `20261227120000` -> `20261227150000` -> `20270101120000` -> `20270101140000` -> `20270101160000` -> `20270101180000` via `supabase_mcp` `apply_migration` or `production-cutover-migrations.mjs --apply-remote --confirm-production=dlswlqfmxmcbqtdzsfjf --backup-archive=<path> --backup-sha256=<hex>`. | On error in `1..6`: transactions roll back automatically per migration file; stop immediately, diagnose in isolated PG17 replay, apply forward fix or restore from Step C `.enc` archive if partial cross-migration state exists. If `#6` emits an owner notice on `storage.objects`, create `rd_wallet_avatar_staff_draft_delete` + `rd_wallet_avatar_admin_delete` and drop `rd_wallet_avatar_staff_delete` via Supabase Dashboard Storage Policies (`supabase_storage_admin`). |
| **F** | Verify DB schema, roles, RLS & authorization live | Read-only SQL checks: `87` migrations (`head=20270101180000`), `rls_no_policy=0`, `secdef_mutable_auth_or_anon=0`, `rd_internal.firebase_staff_allowlist` intact, `storage.objects` DELETE split verified, `anon` `get_public_display()` `200` (`0` PII), `sessions=1423` preserved. | If any security invariant or function check fails: do **NOT** publish frontend; diagnose and apply forward corrective SQL migration tested against PG17 backup clone first. |
| **G** | Deploy both updated Edge Functions | Run `npx supabase functions deploy auto-start-bookings --project-ref dlswlqfmxmcbqtdzsfjf` and `npx supabase functions deploy google-sheets-backup --project-ref dlswlqfmxmcbqtdzsfjf`; confirm `ACTIVE` new versions & `12` Edge secrets intact. | Re-deploy previous known-good source or rollback Edge code forward if runtime invocation breaks; check `cron.job_run_details` immediately. |
| **H** | Verify Edge scheduler auth & cron preservation | Probe `GET` -> `405` and unauthenticated `POST` -> `401` on both endpoints; confirm `cron.job` `#1` (`rd-dashboard-edge-jobs`) and `#2` (`rd_wallet_expiry_sweep`) remain `active=true` and `vault.secrets` (`rd_dashboard_edge_job_secret`) intact with succeeding runs. | If `401` on valid `pg_cron`: verify `EDGE_JOB_SECRET` matches `vault.decrypted_secrets`; fix secret parity without exposing secret values. |
| **I** | Build the latest application cleanly from `main` | Run `npm ci && npm run lint && npm run build && npx tsc -p functions/tsconfig.json --noEmit`. | Stop before deploy if any build/type error occurs; fix on repo before publishing. |
| **J** | Deploy Cloudflare Pages manually via Wrangler | Run `npx wrangler pages deploy client/dist --project-name=rd-dashboard-web --branch=main`; confirm new deploy has `uses_functions: true` and Git `source` remains `null`. | If Pages Functions route broken or asset corrupt: roll back live frontend deployment in Cloudflare Dashboard / Wrangler to previous deploy `a0c70052` (paired with forward DB fix if backend incompatible). |
| **K** | Verify `/api/ready` (`HTTP 200`, `ready: true`) | `GET https://rd-dashboard-web.pages.dev/api/ready` returns `HTTP 200` JSON with `ready: true`, `firebaseAdminInitialization.reason: "READY"`, `walletSplitSupported: true`, `0` missing/mismatch warnings. | If `503`: inspect returned safe `warnings`/`reason` JSON (never guessing secrets), remediate Cloudflare binding or re-deploy Functions; rollback Pages deploy if frontend is impacted. |
| **L** | Verify `/api/health` | `GET https://rd-dashboard-web.pages.dev/api/health` returns `HTTP 200` JSON (`uses_functions: true` active instead of SPA HTML). | Same as Step K (`functions/` routing diagnostics). |
| **M** | Run live authentication & application smoke tests | Run read-only browser smoke via [scripts/smoke-live-auth-browser.mjs](../scripts/smoke-live-auth-browser.mjs) (plus Admin vs Staff route RBAC, single-device session claim/release, and POS/Wallet/Bookings visibility — zero test writes left behind). | If staff login / RBAC / device-session check fails in live UI: roll back Pages deploy only if frontend regression, or issue forward SQL/Edge fix immediately using Step C backup reference. |
| **N** | Verify public display privacy & PII protection | Open `https://rd-dashboard-web.pages.dev/display` unauthenticated and query `POST /rest/v1/rpc/get_public_display` (`anon`), confirming `HTTP 200` and **zero** phone numbers, customer emails, wallet balances, bill amounts, or staff UIDs, plus `401`/`42501` on protected RPCs/tables. | If any PII or protected table leaks: immediately revoke anon/remediate policy via forward SQL migration and pause cutover traffic until verified clean. |

---

## 7. Known Warnings & Deferred Scope (Honest Accounting)

- **Remote CodeQL (`NOT TESTED`):** GitHub Actions workflows are removed per manual Wrangler deployment policy and local `codeql` CLI is absent; all `32` `main` + `4` PR `#3` CodeQL alert locations were remediated in source on `fix/tv-display-settings-and-login-release`, while remote GitHub CodeQL re-scan remains **`NOT TESTED`**.
- **Decepticon `v2.2.2` (`DEFERRED`):** Containerized stack (`Docker` absent) is explicitly deferred per operator instruction and is **not** a blocker for this cutover.
- **Dev-Only `npm audit` Advisories (`ACCEPTED RISK`):** `npm audit --omit=dev` = `0` runtime vulnerabilities; `3` dev-only high advisories on local `wrangler`/`miniflare`/`ws` CLI dependencies remain `ACCEPTED RISK`.
- **Legacy ESLint Script (`scripts/patch-operations-board.js:104`):** Targeted ESLint on `firestore.rules` + all modified Stage 12/13 files passes (`0` errors); unfiltered `npx eslint .` fails only on pre-existing untouched `scripts/patch-operations-board.js:104:25`.
- **Database Extension `pg_net` in `public` (`ACCEPTED RISK`):** `extrelocatable=false`, actively used by `cron.job #1` (`rd-dashboard-edge-jobs`).
- **`storage.objects` `DELETE` Policy Caveat:** Hosted Postgres may not own `storage.objects`; Migration `#6` catches `insufficient_privilege` safely so cutover checks Step F explicitly via `pg_policies` and completes the two Storage `DELETE` policies in Dashboard if `rd_wallet_avatar_staff_delete` remains present.
