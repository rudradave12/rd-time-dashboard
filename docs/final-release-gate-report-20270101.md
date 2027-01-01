# RD TIME DASHBOARD — Final Release Gate Report (Parts 0–9 + Stages 10–13)

**Generated At (UTC / IST):** `2027-01-01T19:08Z` (`2027-01-02 00:38 IST`)  
**Repository:** `https://github.com/rudradave12/rd-time-dashboard`  
**Audited Feature Branch:** `fix/tv-display-settings-and-login-release` (merged `origin/main` `dcf8bfd` via `66d51f6`, PR `#3` OPEN against `main`, UNMERGED)  
**Production Supabase:** `rd-time-webapp` (`dlswlqfmxmcbqtdzsfjf`, `ap-south-1`, PostgreSQL `17.6.1.166`, **Free plan**)  
**Production Firebase:** `rd-time-management-web` (`Web App: 1:158103083115:web:6c3d11245833952654392e`)  
**Production Cloudflare Pages:** `rd-dashboard-web` (`https://rd-dashboard-web.pages.dev`, GitHub CI/CD **disabled**, manual Wrangler deploy only)

> **Stage 13 Release Gate Decision: `NOT READY FOR PRODUCTION CUTOVER`** *(See [stage-13-final-readiness-report.md](./stage-13-final-readiness-report.md) for complete Stage 13 verification evidence.)*
> - **Branch / Codebase / Migration Stack Readiness (`fix/tv-display-settings-and-login-release`):** **PASS** (`0` failing builds, `16/16` `npm test`, `22/22` Cloudflare Functions incl. Web Crypto PKCS#8 SA config validation, `4/4` Edge Functions, `222/222` responsive, `10/10` mobile portrait, `4/4` cross-page E2E, `25/25` live `search_path=public` SECDEF functions verified fixed in `--replay-isolated`, and **`14/14` isolated PG `17.10` suites PASS** after post-midnight clock stabilization; `0` runtime npm advisories; `0` plaintext DB exports inside repo).
> - **Release Cutover Gate (`Part I Step 1` / Stage 13 Criteria):** **BLOCKED — Held before PR #3 merge, production SQL DDL, Edge deploy, and Cloudflare deploy** pending operator completion of: **(1) Live Firebase Console interactive re-auth**, **(2) Missing Firebase Admin SDK secret `GOOGLE_SERVICE_ACCOUNT_JSON` on Cloudflare Pages**, and **(3) Explicit operator choice (Option A Docker Desktop install vs Option B risk acceptance) for containerized Decepticon `v2.2.2`**.
> - **Current Live Production State (`rd-dashboard-web.pages.dev` + `dlswlqfmxmcbqtdzsfjf`):** **FAIL / HELD UNCHANGED** — Live Supabase remains at `81` migrations (`20261226172557`) and Cloudflare `rd-dashboard-web` still serves `a0c70052` (`uses_functions: false`). `main`, live Supabase, and live Cloudflare deployments were **NOT** modified.

---

## 1–11. Evidence-Based Release Gate Matrix

| # | Gate Area | Status (Branch vs Live) | Empirical Verification & Honest Gaps |
|---|---|---|---|
| **1** | **Live Supabase Configuration (`dlswlqfmxmcbqtdzsfjf`)** | **PASS (Connectivity/Isolation)** / **FAIL (Live Lag)** | Confirmed `48` tables (`42 public` + `6 rd_internal`), `100%` PK + RLS enabled, `0` anon writes, `rd_internal` isolated (`406 PGRST106`), `rd_internal.firebase_staff_allowlist` clean (`2` admin, `1` staff, `0` duplicates), `get_public_display()` returns `HTTP 200` with anonymized fields. **Live lag:** `81` live migrations (`head: 20261226172557`) vs `6` pending branch migrations; `rd_void_session_bill`, `rd_delete_unbilled_session`, and `rd_resolve_member_link_conflict` are not live yet. See [supabase-live-configuration-audit.md](./supabase-live-configuration-audit.md). |
| **2** | **Supabase Free-Plan Security Settings** | **PASS (Available)** / **ACCEPTED RISK (IP Allow)** / **NOT TESTED (Paid-Only)** | **Available & Enabled:** DB SSL `true` (`TLSv1.2+`), RLS on all `48` tables, PostgREST schema allowlist (`public`, `graphql_public`), pooler/statement timeouts (`15` pool size, `8s`/`3s`). **Available but Permissive (`ACCEPTED RISK`):** Network Restrictions `0.0.0.0/0`, `::/0` (required for dynamic Cloudflare Pages Functions & maintainer ISPs; mitigated by TLS + SCRAM + Firebase JWT + RLS). **Paid-Plan Only (`NOT TESTED / N/A`):** Scheduled Auto-Backups, PITR, Leaked Password Protection, Org MFA, Audit Log Retention. Personal Supabase Dashboard TOTP MFA requires interactive operator check. |
| **3** | **Supabase Security Remediation** | **PASS (Branch / PG17)** / **FAIL (Live Pending Apply)** | Audited all `153` functions (`117` `SECURITY DEFINER`). Pending `20261227120000`–`20270101180000` resolve mutable `search_path=""`, close legacy bypass RPCs, enforce anonymous provider rejection, restrict `save_display_profile` & conflict overrides to Admin, add explicit deny-all `USING (false)` policies to all `17` Category A internal tables, and split `storage.objects` `DELETE` (`drafts/` vs admin-only `members/`). **`pg_net` in `public` (`ACCEPTED RISK`):** `extrelocatable=false`, needed by `cron.job #1`. Edge Functions `auto-start-bookings` v5 & `google-sheets-backup` v7 reject unauthenticated requests live (`401`/`405`) with all `12` Edge secrets configured, while repo adds `constantTimeEquals()` pending redeploy. |
| **4** | **Free-Plan Manual Backup & Restore Validation** | **PASS (Native PG17)** / **BLOCKED (`supabase db dump` Docker)** | Containerized `npx supabase db dump` **BLOCKED** (Docker absent). Native PG `17.10` archive `%LOCALAPPDATA%\rd-time-webapp-backups\rd-time-webapp-20270101.enc` (`16,789,089 B`, `AES-256-GCM` + DPAPI `.key.dpapi`) plus legacy Dec-26 archive `rd-time-webapp-20261226-historical.enc` (`16,135,549 B`) verified strictly outside repo (`plaintextRepoExportsCount: 0`). Stage 11 deterministic `node scripts/free-plan-backup-restore.mjs --restore-drill` restored into isolated PG `17.10` with `-v ON_ERROR_STOP=1` (`48` tables, `275` constraints, `150` indexes, `153` functions, `57` triggers, `32` policies, `81` migrations, `1,423` sessions, `171` bookings, `5` POS bills, `13` session bills, `1` wallet member, `3` allowlist rows, `anon` isolated). See [free-plan-backup-restore-validation.md](./free-plan-backup-restore-validation.md). |
| **5** | **Decepticon (`v2.2.2`) & Defensive Security Assessment** | **BLOCKED (Docker Stack)** / **PASS (Static & Contract Scans)** | Containerized `BitterSecurity/Decepticon v2.2.2` agents marked **BLOCKED** (Docker Desktop absent; `install.ps1` requires `docker`). Destructive red modules explicitly **NOT TESTED**. Executed local SAST, secret/dist (`94` files in `client/dist`, `0` secret/map leaks), CSP `_headers`, DOM XSS (`escapeHtml` verified), and supply-chain checks (`DEC-01`..`DEC-06`). See [decepticon-security-assessment.md](./decepticon-security-assessment.md). |
| **6** | **Reconciliation & Validation of 6 Pending Migrations** | **PASS** | `node scripts/production-cutover-migrations.mjs --verify` + `--replay-isolated` confirmed exact SHA-256 digests of `20261227120000`–`20270101180000`, excluded the `7` superseded pre-Dec-25 drafts (`20261223*`–`20261224*`; `supabase db push --dry-run` verified why `--include-all` must never run blindly), and replayed cleanly on the PG `17.10` live clone in **`958ms` (`0` errors)**: `50` tables, `87` migrations (`head: 20270101180000`), `rls_no_policy = 0`, `secdef_mutable_auth_or_anon = 0`, `100%` preserved rows, `staffDisplaySaveDenied42501=true`, `staffConflictOverrideDenied42501=true`, and `storage.objects` `DELETE` split cleanly. Hosted `storage.objects` policy swap requires verifying `supabase_storage_admin` / Dashboard SQL execution during cutover. See [pending-migrations-validation-20270101.md](./pending-migrations-validation-20270101.md). |
| **7** | **Application Security, CodeQL & Advisory Remediation** | **PASS (`0` Prod Vulns)** / **ACCEPTED RISK (`3` Dev-Only)** | `npm audit --omit=dev --json` = **`0` advisories** (`3` dev-only high remain on `wrangler/miniflare/ws`, **`ACCEPTED RISK`**). Stage 10 + Stage 11 remediated **all `32` open `main` CodeQL alert locations and `4` PR `#3` comments in branch source**: `cryptoRandom.ts` replaced `Math.random()` (`#1–#4`, `#10–#15`), `profileMedia.ts` loop-strips SVG comments (`#8`), `server/src/routes/history.ts` separates log args (`#9`), `server/src/app.ts` + `server/src/routes/auth.ts` apply `express-rate-limit` (`#6–#7`, `#16–#20`), `test-digital-wallet-migration.mjs` escapes full regex (`#21–#30`), `test-login-role-paths-wrangler-e2e.mjs` + `test-real-db-35-scenarios-and-browser-e2e.mjs` (`#34–#37`), and `scripts/smoke-live-auth-browser.mjs` (`#31`), `scripts/test-mobile-responsive-hardening.mjs` (`#32`), `tests/e2e/test-member-ledger-crosspage-e2e.mjs` (`#33`), plus `tests/pg17/test-staff-admin-rbac-e2e.mjs` use pure `Runtime.callFunctionOn` (`callFn`/`waitForFn`) and static `ALLOWED_EMU_ROUTES` `Map`. `codeql` CLI absent & Actions disabled, so remote re-scan status is **NOT TESTED**. |
| **8** | **Firebase Authentication & Allowlist Model** | **PASS (Emulator / Branch Config)** / **BLOCKED (Live Console API)** | Verified `rd-time-management-web` Web App isolation (`firebaseConfigModel.ts`), fail-closed RS256 JWKS verification in `functions/_lib/edgeSession.ts`, real SDK/Admin Emulator suite (`5/5` PASS), and full Wrangler + PG17 multi-account RBAC & stale-session revocation tests. Live `firebase-tools` Console OAuth API returns `401 Unauthenticated` (`BLOCKED` — requires interactive `npx firebase login --reauth` or operator Console verification of authorized domains / providers / Admin SA). Live UI browser login smoke (`smoke-live-auth-browser.mjs`) **NOT TESTED** against prod (awaits operator prerequisites & release deploy). |
| **9** | **Cloudflare Pages, Functions & Env/Secret Readiness** | **PASS (Bundle / 7 Bindings Set)** / **BLOCKED (`GOOGLE_SERVICE_ACCOUNT_JSON`)** / **FAIL (Live Stale)** | Confirmed CI/CD disabled (`sourceType: null`), `client/dist` (`94` files, `_headers` CSP, `_redirects` SPA, `0` violations), and `functions/` compiles cleanly (`test-ci-workflow-and-functions-bundle.mjs` `4/4`) & passes `18/18` runtime tests (`wrangler pages dev`, incl. mock Firebase Admin `/api/ready` `200` and missing-SA `503`). On Cloudflare `rd-dashboard-web` (`production`), `6` `plain_text` bindings + encrypted secret `SUPABASE_SECRET_KEY` are configured; **`GOOGLE_SERVICE_ACCOUNT_JSON`** remains **BLOCKED**. Live deployment remains stale at `a0c70052` (`uses_functions: false`). |
| **10** | **Automated Test, Build & Browser Regression Coverage** | **PASS (`0` Failures)** | Post-Stage-11 edits: `npm run lint`, `npm run build`, `npm run build:legacy`, `npx tsc -p functions/tsconfig.json --noEmit`, `test-ci-workflow-and-functions-bundle` (`4/4`), `npm test` (`16/16` sub-commands incl. `59/59`, `46/46`, `48/48`, `38/38`, `299/299` TS unit tests, `10/10`, `5/5`, `7/7`, wallet static, `10/10`, `4/4`, `10/10`, `15/15`, `10/10`, security gate, `30/30` server `tsx --test`), `routing` (`17/17`), `CF Functions` (`18/18`), `POS UI` (`9/9`), `sec-perf` (`7/7`), `Firebase Emulator` (`5/5`), `portrait single-column` (`10/10`), `responsive hardening` (`222/222`), `member cross-page E2E` (`4/4`), `free-plan-backup-restore --restore-drill`, `production-cutover-migrations --replay-isolated`, and **all `14/14` PG `17.10` suites**. |
| **11** | **CI/CD Removal & UI/UX Preservation** | **PASS** | `.github/workflows/` absent; Cloudflare `sourceType: null`; zero Supabase Git integration; zero changes to Stitch layouts, typography, colors, icons, responsive rules, or existing Time Management modes (`Fixed`, `Open`, `Advanced`, `Next Available`). |

---

## 12. Production Connection Spec & Approved Manual Cutover Playbook

*(Do NOT execute until operator explicitly approves PR #3 merge and live rollout.)*

### A. Required Cloudflare Pages Bindings (`rd-dashboard-web` -> Production)

Already set (`plain_text` on `rd-dashboard-web` `production`):
- `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_STORAGE_BUCKET`, `VITE_FIREBASE_MESSAGING_SENDER_ID`, `VITE_FIREBASE_APP_ID`, `VITE_FIREBASE_MEASUREMENT_ID`, `VITE_SUPABASE_URL` (`https://dlswlqfmxmcbqtdzsfjf.supabase.co`), `VITE_SUPABASE_PUBLISHABLE_KEY`.

Server-side bindings status on `rd-dashboard-web` (`production`):

| Name | Type | Status on `rd-dashboard-web` | Purpose |
|---|---|---|---|
| `SUPABASE_URL` | Plain text | **PASS (Configured)** | `https://dlswlqfmxmcbqtdzsfjf.supabase.co` |
| `SUPABASE_PUBLISHABLE_KEY` | Plain text | **PASS (Configured)** | Public publishable key (`apikey` header for `/api/auth/role`) |
| `SUPABASE_SECRET_KEY` | **Secret** (`wrangler pages secret`) | **PASS (Configured — Value Encrypted)** | Server secret for `rd_backend_*` device-session RPCs & capability probe |
| `FIREBASE_PROJECT_ID` | Plain text | **PASS (Configured)** | `rd-time-management-web` |
| `FIREBASE_ADMIN_REVOCATION_ENABLED` | Plain text | **PASS (Configured)** | `true` (enables token revocation on multi-device takeover) |
| `DEVICE_SESSION_TTL_HOURS` | Plain text | **PASS (Configured)** | `12` |
| `RD_POS_WALLET_SPLIT_MIGRATION_APPLIED` | Plain text | **PASS (Configured)** | `true` (paired with live migration `20261226162237`) |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | **Secret** (`wrangler pages secret`) | **BLOCKED — Operator Secret Required** | Firebase Admin SDK service-account JSON for `rd-time-management-web` (or `FIREBASE_SERVICE_ACCOUNT_CLIENT_EMAIL` + `FIREBASE_SERVICE_ACCOUNT_PRIVATE_KEY`; do NOT substitute Sheets SA unless Firebase Auth Admin IAM role is verified) |
| *(Optional)* `VITE_REQUIRE_PERSISTENT_DEVICE_SESSIONS` | Build-time Env | **NOT TESTED** | Enable only after `/api/ready` returns `200` cleanly |

### B. Operator Actions Required Before Part I Cutover Can Proceed

1. **Firebase Console & CLI Re-Authentication (`Part F`):**
   - Run `npx firebase login --reauth` interactively (or inspect Firebase Console for `rd-time-management-web`) and verify Web App (`1:158103083115:web:6c3d11245833952654392e`), Email/Password provider enabled, Anonymous provider disabled, Authorized domains include `rd-dashboard-web.pages.dev`, and Firebase Admin SDK service account + Identity Toolkit API active.
2. **Upload Firebase Admin SDK Credential to Cloudflare Pages (`Part G`):**
   - Set `GOOGLE_SERVICE_ACCOUNT_JSON` in Cloudflare Dashboard -> Workers & Pages -> `rd-dashboard-web` -> Settings -> Environment variables -> Production (Encrypted), OR via `npx wrangler pages secret put GOOGLE_SERVICE_ACCOUNT_JSON --project-name=rd-dashboard-web`.
3. **Optional Containerized Decepticon Prerequisite (`Part B`):**
   - Install Docker Desktop + Compose v2 if containerized Decepticon `v2.2.2` agents must run before cutover; otherwise confirm explicit operator acceptance of the `BLOCKED` container gate alongside the executed static/SAST/contract scans.

### C. Exact Approved Release Sequence (Blocked at Preflight Step 1 Until Actions 1–3 Complete)

1. **GitHub PR #3 & Code Merge (Operator Approved):**
   - Review PR #3 on `fix/tv-display-settings-and-login-release` (note CodeQL checks once pushed), merge to `main`, sync local `main`.
2. **Fresh Pre-Cutover Free-Plan Backup:**
   - Capture and verify a fresh encrypted `pg_dumpall`/`pg_dump` backup (`%LOCALAPPDATA%\rd-time-webapp-backups\`) right before touching production `dlswlqfmxmcbqtdzsfjf` via:
     `node scripts/free-plan-backup-restore.mjs --backup --ref=dlswlqfmxmcbqtdzsfjf --label=rd-time-webapp-precutover`
3. **Apply the 6 Pending Supabase Migrations in Strict Order (`1` -> `6`):**
   - Use `supabase_mcp` `apply_migration` or `node scripts/production-cutover-migrations.mjs --apply-remote --confirm-production=dlswlqfmxmcbqtdzsfjf --backup-archive=<path> --backup-sha256=<hex>` (`RD_CUTOVER_PG_URL` set cleanly in env, NEVER `supabase db push --include-all`):
   - `20261227120000_rd_device_session_postgrest_enforcement.sql`
   - `20261227150000_rd_member_activity_ledger_and_void_integrity.sql`
   - `20270101120000_rd_security_gate_hardening.sql`
   - `20270101140000_rd_production_security_remediation.sql`
   - `20270101160000_rd_rbac_display_and_role_enforcement.sql`
   - `20270101180000_rd_conflict_override_and_storage_rbac.sql`
   - *(Verify in Supabase Dashboard -> Storage -> `rd-member-avatars` Policies that `rd_wallet_avatar_staff_draft_delete` (`drafts/%`) + `rd_wallet_avatar_admin_delete` replaced `rd_wallet_avatar_staff_delete`; if `postgres` hit permission notice on `storage.objects`, apply those two DELETE policies in Dashboard UI / SQL with owner role).*
4. **Deploy Synced Supabase Edge Functions:**
   - `npx supabase functions deploy auto-start-bookings --project-ref dlswlqfmxmcbqtdzsfjf`
   - `npx supabase functions deploy google-sheets-backup --project-ref dlswlqfmxmcbqtdzsfjf`
5. **Configure Cloudflare Pages Secrets & Deploy Manually with Wrangler:**
   - Set `GOOGLE_SERVICE_ACCOUNT_JSON` via `npx wrangler pages secret put GOOGLE_SERVICE_ACCOUNT_JSON --project-name=rd-dashboard-web`.
   - Build locally & deploy manually:
     - `npm ci`
     - `npm run lint && npm run build && npx tsc -p functions/tsconfig.json --noEmit`
     - `npx wrangler pages deploy client/dist --project-name=rd-dashboard-web --branch=main`
6. **Post-Deploy Live Smoke Verification:**
   - Verify `GET https://rd-dashboard-web.pages.dev/api/health` (`200`, `uses_functions: true`) and `GET https://rd-dashboard-web.pages.dev/api/ready` (`200`, `ready: true`, `walletSplitSupported: true`).
   - Run `node scripts/smoke-live-auth-browser.mjs` interactively with staff/admin credentials and verify Admin vs Staff UI/RBAC + `/display` public TV privacy (`0` PII).
   - Keep pre-cutover encrypted logical backup archived offline for forward-fix/restore safety.
