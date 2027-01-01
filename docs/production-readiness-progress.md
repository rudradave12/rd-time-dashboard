# RD TIME DASHBOARD — Production Readiness Progress Tracker

**Branch:** `fix/tv-display-settings-and-login-release`  
**PR:** `https://github.com/rudradave12/rd-time-dashboard/pull/3` (OPEN, unmerged)  
**Target Supabase:** `rd-time-webapp` (`dlswlqfmxmcbqtdzsfjf`, `ap-south-1`, PostgreSQL `17.6.1.166`, Free plan)  
**Target Firebase:** `rd-time-management-web`  
**Target Cloudflare Pages:** `rd-dashboard-web` (`https://rd-dashboard-web.pages.dev`)

---

## Overall Sequential Status

| Part | Scope | Overall Status | Notes |
|---|---|---|---|
| Part 0 | Live environment & connection inventory | **COMPLETED (Mixed: `PASS` / `FAIL` / `BLOCKED` items recorded)** | Created [supabase-live-configuration-audit.md](./supabase-live-configuration-audit.md). Confirmed stale Cloudflare Pages deploy (`uses_functions: false`), missing Cloudflare server secrets, stale Edge Functions (`===` vs `constantTimeEquals`), live `DELETE` storage policy gap, and `13` unapplied local migrations (`7` superseded drafts + `6` pending). |
| Part 1 | Supabase schema, tables, roles & auth audit | **COMPLETED (`PASS` on core DB model; `FAIL` on live RBAC drift; `BLOCKED` on Firebase Console API)** | Audited `11` non-system schemas, all `48` live tables, PostgREST schema exposure (`public` & `graphql_public` only), `rd_internal.firebase_staff_allowlist` (`2` admin, `1` staff, `0` duplicates), RBAC matrix, and Firebase identity architecture (`auth.users = 0`). |
| Part 2 | Supabase Free-plan security settings audit | **COMPLETED (`PASS`)** | Classified all settings into `AVAILABLE AND ENABLED` (SSL enforcement `true`, RLS `on`, PostgREST isolation), `AVAILABLE BUT DISABLED/PERMISSIVE` (Network Restrictions `0.0.0.0/0`), `PAID-PLAN ONLY` (backups, PITR, leaked password, org MFA), and `NOT APPLICABLE` (Supabase GoTrue end-user Auth). |
| Part 3 | Confirmed Supabase security remediation | **COMPLETED (Verified locally + pending migrations; live deploy held)** | Audited all `117` `SECURITY DEFINER` fns, `get_public_display()` PII check (`PASS`), `16/17` deny-all RLS tables (`PASS`), `storage.objects` DELETE fix (`20270101180000`, note hosted `supabase_storage_admin` caveat), `pg_net` (`ACCEPTED RISK`), and live Edge Function `401`/`405` rejection + `constantTimeEquals` repo parity. |
| Part 4 | Manual Free-plan backup & restore validation | **COMPLETED (`PASS`)** | Native PostgreSQL `17.10` `pg_dumpall`/`pg_dump` + AES-256-GCM encrypted backup outside repo + full isolated PG `17.10` restore (`48` tables, `153` fns, `81` migrations, `1423` sessions, exact parity). See [free-plan-backup-restore-validation.md](./free-plan-backup-restore-validation.md). |
| Part 5 | Decepticon (`BitterSecurity/Decepticon`) assessment | **COMPLETED (`BLOCKED` on Docker runtime; Static & Supply-Chain `PASS`)** | Verified `v2.2.2` Docker requirement (`install.ps1` exits without `docker`), reported Docker prerequisite honestly (`BLOCKED`), and executed static/dependency/CSP/dist/contract audits in [decepticon-security-assessment.md](./decepticon-security-assessment.md). |
| Part 6 | Reconcile & test 6 pending migrations | **COMPLETED (`PASS`)** | Replayed all 6 ordered migrations over encrypted live prod snapshot (`1,423` sessions) in `486ms`: `0` errors, `rls_no_policy=0`, `secdef_mutable_auth=0`. See [pending-migrations-validation-20270101.md](./pending-migrations-validation-20270101.md). |
| Part 7 | CodeQL, dependencies & regression testing | **COMPLETED (`PASS` across all suites)** | Resolved PR #3 + open CodeQL findings, eliminated moderate advisories (`npm audit --omit=dev` = `0` prod vulns; `3` dev-only on `wrangler/miniflare/ws` `ACCEPTED RISK`), repaired portrait (`10/10`) & `rd_internal` (`21/21`) tests, passed lint/all TS builds/unit/Pages Functions (`18/18`)/Emulator (`5/5`)/responsive (`222/222`)/cross-page (`4/4`) & all `14/14` isolated PG `17.10` suites. |
| Part 8 | Verify production connection configuration | **COMPLETED (`PASS` spec verified / `FAIL` live deploy readiness)** | Verified `rd-dashboard-web` Pages API (`sourceType: null`, `a0c70052` stale `uses_functions: false`, `0` server secrets configured live), compiled `functions/` worker (`64,129 B`), verified Supabase secrets (`12` Edge secrets) vs missing Pages runtime secrets (`SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `FIREBASE_PROJECT_ID`, `FIREBASE_ADMIN_REVOCATION_ENABLED`, `GOOGLE_SERVICE_ACCOUNT_JSON`, `DEVICE_SESSION_TTL_HOURS`). |
| Part 9 | Final release gate report | **COMPLETED (`HOLD` live deploy until approved cutover; `GO` for PR #3 branch handoff)** | Published [final-release-gate-report-20270101.md](./final-release-gate-report-20270101.md) covering all 12 gate items (`PASS`/`FAIL`/`BLOCKED`/`NOT TESTED`/`ACCEPTED RISK`), exact manual cutover order, and rollback playbook. Production & `main` remain untouched. |

---

## Detailed Checkpoints

### Part 0 — Live Environment & Connection Inventory
- **Changed Files:** Created `docs/supabase-live-configuration-audit.md`, `docs/production-readiness-progress.md`.
- **Database Effects:** Read-only inspection only (`0` writes).
- **Commands / Probes Run:** `supabase_mcp` SQL/Advisors (`steps/15805`, `steps/15807`, `steps/15814`, `steps/15846`, `steps/15872`, `steps/15898`), Cloudflare MCP inspection (`rd-dashboard-web`), HTTP probes (`get_public_display`, `rd_pos_list_bills`, `rd_get_current_firebase_role`, `/api/health`, `/api/auth/role`), GitHub REST API check (`code-scanning`, `pulls/3`).
- **Status Breakdown:**
  - GitHub repo/branch/CI-disabled state: **PASS**
  - Supabase connectivity & baseline project identity: **PASS**
  - Live `get_public_display()` anon read-only check & table Fail-Closed (`401 42501`): **PASS**
  - Cloudflare Pages deployment freshness: **FAIL** (`a0c70052`, `2026-12-19`, `uses_functions: false`, missing 7+ runtime backend vars/secrets)
  - Cloudflare Pages Functions (`/api/*`): **FAIL** (`/api/health` & `/api/auth/role` return SPA HTML)
  - Supabase Edge Functions sync (`auto-start-bookings` v5, `google-sheets-backup` v7): **FAIL** (lack `constantTimeEquals()` committed locally)
  - Storage RBAC policy (`rd_wallet_avatar_staff_delete`): **FAIL** (allows any staff to delete permanent `members/` avatars live)
  - Firebase live Console API (`firebase-tools`): **BLOCKED** (`401 Unauthenticated`)

### Part 1 — Supabase Schema, Tables, Roles & Authentication
- **Changed Files:** Updated `docs/supabase-live-configuration-audit.md`.
- **Database Effects:** Read-only inspection only (`0` writes).
- **Unresolved Live Items (Fixed in Pending Branch):**
  - `save_display_profile` callable by `staff` inside live `rd_apply_mutation_core` (**FAIL** live -> fixed in pending `20270101160000`)
  - Conflict override flags not restricted to Admin live (**FAIL** live -> fixed in pending `20270101180000`)
  - `rd_void_session_bill`, `rd_delete_unbilled_session`, `rd_resolve_member_link_conflict` missing live (**FAIL** live -> added in pending `20261227150000`)
  - Legacy client device-session RPCs still `authenticated`-callable live (**FAIL** live -> revoked in pending `20270101140000`)
- **Status:** Schemas & tables **PASS** (`48/48` RLS enabled, `0` anon writes); PostgREST `rd_internal` isolation **PASS** (`406 PGRST106`); Allowlist role model **PASS** (`2` admin, `1` staff, `0` duplicates); Firebase auth identity config (`auth.users = 0`) **PASS** locally / **BLOCKED** for live Firebase Console inspection.

### Part 2 — Supabase Free-Plan Security Settings
- **Changed Files:** Updated `docs/supabase-live-configuration-audit.md`.
- **Database Effects:** Read-only CLI/SQL inspection (`ssl-enforcement get`, `network-restrictions get`, `backups list`, `network-bans get`, `config diff`, `pg_settings`).
- **Status Breakdown:**
  - Database SSL enforcement (`true`, `TLSv1.2+`): **PASS (`AVAILABLE AND ENABLED`)**
  - Network restrictions (`0.0.0.0/0`, `::/0`): **ACCEPTED RISK (`AVAILABLE BUT PERMISSIVE`)** — Cloudflare dynamic egress & maintainer ISPs prevent static lock without breaking tooling; SSL + SCRAM + JWT + RLS remain active.
  - Pooler & statement timeouts (`15` pool size, `8s`/`3s` timeouts): **PASS (`AVAILABLE AND ENABLED`)**
  - Automatic Backups / PITR / Leaked-Password / Auth Single-Session / Org MFA / Audit Log Retention: **NOT TESTED / N/A (`PAID-PLAN ONLY` on Free tier)**
  - Supabase Dashboard personal TOTP MFA: **NOT TESTED / OPERATOR ACTION** (cannot inspect org admin personal MFA via CLI).

### Part 3 — Confirmed Supabase Security Remediation
- **Changed Files:** Updated `docs/supabase-live-configuration-audit.md`, `docs/production-readiness-progress.md`.
- **Database Effects:** Read-only inspection + live HTTP checks only (`0` writes; pending migrations & Edge Functions intentionally held until Release Gate approval).
- **Commands / Probes Run:** Full catalog query across `153` non-extension functions, `rd_apply_mutation` verification (`search_path = ''` recreated cleanly in `20261227150000:2815`), HTTP `GET`/`POST` unauthenticated probes against `auto-start-bookings` (`405`/`401`) and `google-sheets-backup` (`405`/`401`).
- **Status Breakdown:**
  - `get_public_display()` read-only anonymous TV display (`3B`): **PASS**
  - `16/17` RLS-enabled no-policy internal tables (`3C`): **PASS** (default-deny live; explicit `USING (false)` in pending `20270101140000`)
  - `SECURITY DEFINER` `search_path` + RBAC hardening (`3A`): **FAIL live / PASS in pending stack (`20261227150000`–`20270101180000`)**
  - `storage.objects` `rd-member-avatars` DELETE restriction (`3D`): **FAIL live / PASS in `20270101180000` (with hosted Dashboard/`supabase_storage_admin` requirement if `postgres` lacks `storage.objects` ownership)**
  - `pg_net` extension in `public` (`3E`): **ACCEPTED RISK** (`extrelocatable=false`, required by cron `#1`)
  - Edge Function `GET`/`POST` fail-closed auth (`3F`/`3G`): **PASS** live on `401`/`405` rejection and secret inventory; **FAIL live on timing-safe compare** (`===` live v5/v7 vs `constantTimeEquals` in repo, pending deploy).

### Part 4 — Manual Free-Plan Backup & Restore Validation
- **Changed Files:** Created `docs/free-plan-backup-restore-validation.md`; updated `docs/production-readiness-progress.md`.
- **Database Effects:** Live prod read-only dump only (`pg_dumpall`/`pg_dump` via ephemeral CLI role); full restore executed inside disposable isolated PG `17.10` (`127.0.0.1:55439`), then stopped and deleted.
- **Encrypted Backup Outside Repo:** `%LOCALAPPDATA%\rd-time-webapp-backups\rd-time-webapp-20270101.enc` (`16.79 MB`) + DPAPI key `%LOCALAPPDATA%\rd-time-webapp-backups\rd-time-webapp-20270101.key.dpapi`. Plaintext `.sql` files deleted.
- **Status Breakdown:**
  - `npx supabase db dump` (containerized): **BLOCKED** (`Docker` not installed)
  - Native PG `17.10` dump (`roles` + `schema` + `data`) + AES-256-GCM outside repo: **PASS**
  - Isolated PG `17.10` full restore parity (`48` tables, `275` constraints, `150` indexes, `153` functions, `57` triggers, `32` policies, `81` migrations, all row counts, `anon` deny + `get_public_display()`): **PASS**

### Part 5 — Decepticon (`BitterSecurity/Decepticon`) Security Assessment
- **Changed Files:** Created `docs/decepticon-security-assessment.md`; updated `docs/production-readiness-progress.md`.
- **Database / External Effects:** None (zero target scans against live production URLs; zero unapproved installation of Docker Desktop).
- **Commands / Inspections Run:** GitHub `v2.2.2` release/tree/installer/agents inspection (`install.ps1`, `docs/agents.md`, `pyproject.toml`, `.semgrep/decepticon-rules.yml`), static codebase/dist secret scan (`51` JS bundles in `client/dist/assets`), `client/public/_headers` CSP check, `npm audit --json` dependency inspection, `dangerouslySetInnerHTML` receipt XSS review.
- **Status Breakdown:**
  - Containerized Decepticon agents (`v2.2.2` Compose stack): **BLOCKED** (`Docker Desktop` prerequisite absent on Windows host)
  - Destructive/exploitation modules (`exploit`, `postexploit`, `c2`, `phisher`): **NOT TESTED** (strictly prohibited by engagement rules)
  - Static SAST / Secret / Dist / CSP / Supply-Chain / RBAC Contract Assessment: **PASS (`EXECUTED`)** — surfaced `DEC-01`..`DEC-06` cleanly for Part 7 & Release Gate.

### Part 6 — Reconcile & Validate the 6 Pending Database Migrations
- **Changed Files:** Created `docs/pending-migrations-validation-20270101.md`; updated `docs/production-readiness-progress.md`.
- **Database Effects:** Live prod NOT modified (`81` migrations untouched); replayed `20261227120000`–`20270101180000` against Part 4 prod clone in isolated PG `17.10` (`127.0.0.1:55441`), then destroyed clone.
- **Status Breakdown:**
  - Static safety / TX / lock / SHA-256 verification across all 6 files: **PASS**
  - Ordered replay on live production clone + full row preservation (`1,423` sessions, `171` bookings, `5` pos_bills, `13` session_bills, `1` wallet_member): **PASS** (`486ms`, `0` errors)
  - Post-migration security invariants (`50` tables, `0` no-policy RLS tables, `0` mutable `SECURITY DEFINER` auth/anon fns, only `get_public_display` anon): **PASS**

---

### Part 7 — Dependency Security, CodeQL Remediation & Full Regression Verification
- **Changed Files:**
  - Client CSPRNG & sanitization (zero visual/UI changes): `client/src/utils/cryptoRandom.ts`, `client/src/utils/profileMedia.ts` (looped comment stripping + residual `<!--`/`-->`/`<?` check), replaced `Math.random()` across `deviceSessionApi.ts`, `api.ts`, `posApi.ts`, `walletAvatarStorage.ts`, `walletApi.ts`, `sessionBillingApi.ts`, `walletLocalStore.ts`, `useTVAlerts.ts`, `PosBillBuilder.tsx`, `PosBillCorrectionModal.tsx`, `PosBillDeleteModal.tsx`, `EndConfirmModal.tsx`, `NewSessionView.tsx`, `SessionFoodView.tsx`, `SettingsSubPages.tsx`, `WalletDedicatedNumpadScreen.tsx`, `LiveWorkspacePreview.tsx`, `database/src/index.ts`.
  - Express legacy server hardening: `server/package.json` (`express-rate-limit`), `package-lock.json`, `server/src/app.ts` (`authRateLimiter`, `apiRateLimiter`, `staticRateLimiter`), `server/src/routes/history.ts` (separate log arguments).
  - Test & CodeQL hardening: `scripts/test-digital-wallet-migration.mjs` (full regex metacharacter escaping), CDP `Runtime.callFunctionOn` structured arguments + loopback origin checks + error sanitization across `tests/pg17/test-login-role-paths-wrangler-e2e.mjs`, `tests/pg17/test-staff-admin-rbac-e2e.mjs`, `tests/pg17/test-real-db-35-scenarios-and-browser-e2e.mjs`, `tests/e2e/test-member-ledger-crosspage-e2e.mjs`, `scripts/test-mobile-responsive-hardening.mjs`, `scripts/smoke-live-auth-browser.mjs`; updated `scripts/test-firebase-auth-emulator.mjs`, `tests/pg17/test-security-remediation-complete.mjs` (fixture seeding without `SET LOCAL ROLE service_role` due to local PG17 harness missing `BYPASSRLS`), `scripts/test-mobile-portrait-single-column.mjs` (`10/10`), and `scripts/test-rd-internal-schema-usage.mjs` (`21/21`).
- **Database Effects:** Live prod NOT modified; all PG17 tests ran on disposable isolated PG `17.10` (`127.0.0.1:55439`), then stopped and removed cleanly.
- **Commands & Observed Results (Final Pass):**
  - `npm audit --omit=dev --json`: **`0` advisories** across runtime dependencies (`total=0`).
  - `npm audit --json`: **`0` critical, `0` moderate, `3` high dev-only** (`wrangler`/`miniflare`/`ws` -> `ACCEPTED RISK`, downgrade to `wrangler@3` avoided).
  - `npm run lint` + `npm run build` + `npm run build:legacy` + `npx tsc -p functions/tsconfig.json --noEmit` + `npx wrangler pages functions build functions`: all **exit `0`** (`94` dist files, Functions worker `64,129` bytes).
  - `npm test`: exit **`0`** across all sub-suites (`59/59` prod readiness, `46/46` time presentation, `48/48` midnight boundary, `38/38` session availability, `14/14` ts unit tests, `10/10` pos billing, `5/5` pos exports, `7/7` pos migrations, wallet migration PASS, `10/10` booking food/payment, `4/4` backend recon, `10/10` history integrity, `15/15` next-available `--unit-only`, `10/10` upgrade regressions, security audit gate `0` violations, server `tsx --test` `12/12`).
  - `test-routing-and-auth-architecture.mjs`: **`17/17`**, `test-cloudflare-pages-functions.mjs`: **`18/18`**, `test-pos-ui-integration.mjs`: **`9/9`**, `test-security-performance-remediation.mjs`: **`7/7`**, `test-firebase-auth-emulator.mjs`: **`5/5`**.
  - Chromium Suites: `test-mobile-portrait-single-column.mjs`: **`10/10`**, `test-mobile-responsive-hardening.mjs`: **`222/222`**, `test-member-ledger-crosspage-e2e.mjs`: **`4/4`**.
  - Isolated PG `17.10` (`14/14` scripts exit `0`): `test-rd-internal-schema-usage` **`21/21`**, `test-postgres17-validation` **`16/16`**, `test-postgres17-full-replay` **PASS (`0`)**, `test-digital-wallet-repair-pg17` **`12/12`**, `test-security-remediation-complete` **`6/6`**, `test-security-gate-negative` **`7/7`**, `test-member-activity-accounting-integrity` **`5/5`**, `test-phase2-3-rbac-pricing` **`5/5`**, `test-phase5to7-linking-history-audit` **`6/6`**, `test-phase-e-manual-debit` **`4/4`**, `test-postgrest-session-and-display-privacy` **`4/4`**, `test-staff-admin-rbac-e2e` **`6/6`**, `test-login-role-paths-wrangler-e2e` **`5/5`**, `test-real-db-35-scenarios-and-browser-e2e` **`35/35`**.

---

### Part 8 — Production Connection Configuration Verification
- **Changed Files:** Updated `docs/production-readiness-progress.md`.
- **Database / Deployment Effects:** Read-only API/CLI inspection + local dry-run Wrangler Functions worker bundle only (`0` prod writes/deploys).
- **Verified Findings:**
  - Cloudflare `rd-dashboard-web` confirmed disconnected from Git (`sourceType: null`), currently serving stale deploy `a0c70052` (`uses_functions: false`) with `9` plain-text `VITE_*` variables and **`0` server secrets**.
  - Confirmed required runtime variables/secrets for `/api/ready` (`200`) + full persistent single-device enforcement + Firebase revocation (`functions/_lib/edgeSession.ts`, `functions/api/ready.ts`): `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `FIREBASE_PROJECT_ID`, `FIREBASE_ADMIN_REVOCATION_ENABLED`, `GOOGLE_SERVICE_ACCOUNT_JSON` (or `FIREBASE_SERVICE_ACCOUNT_CLIENT_EMAIL` + `FIREBASE_SERVICE_ACCOUNT_PRIVATE_KEY`), `DEVICE_SESSION_TTL_HOURS`.
  - Confirmed Supabase `dlswlqfmxmcbqtdzsfjf` has `12` Edge secrets configured (`EDGE_JOB_SECRET`, `GOOGLE_SHEETS_*`, `SUPABASE_*`), while Edge Functions `auto-start-bookings` & `google-sheets-backup` and the `6` migrations still await approved cutover deploy.

---

### Part 9 — Final Release Gate Report & PR #3 Handoff
- **Changed Files:** Created `docs/final-release-gate-report-20270101.md`; finalized `docs/production-readiness-progress.md`.
- **Release Gate Outcome:** Feature branch code, database migrations, security remediations, and test suites are **READY FOR PR #3 REVIEW & CONTROLLED CUTOVER** (`0` test failures across all runnable suites). **LIVE PRODUCTION DEPLOY REMAINS ON HOLD** until explicit user approval executes the Part 9 Step 12 manual release sequence (pre-cutover encrypted dump -> 6 ordered migrations + `storage.objects` DELETE check -> 2 Edge Functions -> Cloudflare Pages server secrets -> manual `wrangler pages deploy client/dist --project-name=rd-dashboard-web` -> live `smoke-live-auth-browser.mjs` verification).




