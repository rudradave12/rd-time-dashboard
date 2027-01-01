# Stage 14C — Migration Verifier Canonical Line-Ending Repair & Isolated Cutover Verification

**Date:** 2027-01-02 (IST)  
**Repository:** `rudradave12/rd-time-dashboard`  
**Base Commit (`main`):** `c80e8071ac354c586e363c2825c09dd26864d58f6908b44e1f9ccd768c6dda9e` (merged PR `#3`, unmodified)  
**Hotfix Branch:** `fix/cutover-migration-hash-normalization` (`cbe3a6a`, updated with PR metadata)  
**Hotfix PR:** [PR #4](https://github.com/rudradave12/rd-time-dashboard/pull/4) (`open`, targeting `main`, ready to merge after Stage 14C gates)  
**Supabase Target (Read-Only Verified / Untouched):** `dlswlqfmxmcbqtdzsfjf` (`rd-time-webapp`, `ap-south-1`)  

---

## 1. Root Cause

On Windows (`core.autocrlf=true`), checking out `main` converts `\n` (LF) line endings in SQL files to `\r\n` (CRLF) in the working tree.

In [`scripts/production-cutover-migrations.mjs`](../scripts/production-cutover-migrations.mjs):

- `verifyCutoverArtifacts()` previously hashed raw working-tree bytes directly with SHA-256 without line-ending normalization.
- `APPROVED_CUTOVER_MIGRATIONS` mixed line-ending conventions across the six approved cutover files: migrations `#1` and `#2` recorded raw CRLF digests, whereas migrations `#3`–`#6` recorded canonical LF Git-blob digests.
- Independent byte comparison against `git cat-file -p HEAD:<file>` confirmed **all six checked-out migration files have `lf == blob: True`** (100% identical SQL content once `\r\n` is normalized to `\n`), proving the previous Stage 14B failure was purely a line-ending hash mismatch in verification tooling.

---

## 2. Exact Implementation Changes

1. [`scripts/production-cutover-migrations.mjs`](../scripts/production-cutover-migrations.mjs)
   - Exported `normalizeSqlLineEndingsToLf(input)` to convert `\r\n` strictly to `\n` without modifying SQL content.
   - Exported `sha256CanonicalSql(input)` for deterministic cross-platform SHA-256 hashing over LF-normalized SQL content.
   - Exported `verifyMigrationSet(options)` (called by `verifyCutoverArtifacts()`) to validate:
     - All 7 superseded `20261223*`–`20261224*` draft files are present as markers and never appear in the approved cutover list.
     - Exact count (`6`) and strict sequential order (`1..6`) of `APPROVED_CUTOVER_MIGRATIONS`.
     - Exact canonical LF SHA-256 digest match against hardcoded expected values in `APPROVED_CUTOVER_MIGRATIONS`.
     - Zero forbidden `TRUNCATE` / `DROP TABLE` statements and exact match of `tailAfterHead` (`> 20261226172557`) to the 6 approved files.
   - Updated `#1` (`efcc648b...`) and `#2` (`130a3942...`) in `APPROVED_CUTOVER_MIGRATIONS` to their canonical LF Git-blob SHA-256 digests (`#3`–`#6` already matched their canonical LF digests).
   - Zero SQL migration files were modified (`git diff --name-only supabase/migrations/` is empty).

2. [`.gitattributes`](../.gitattributes)
   - Added `supabase/migrations/*.sql text eol=lf` so future Git checkouts preserve LF endings for SQL migrations.

3. [`scripts/test-production-cutover-migrations.mjs`](../scripts/test-production-cutover-migrations.mjs) & [`scripts/run-test-suite.mjs`](../scripts/run-test-suite.mjs)
   - Added focused regression suite covering Cases A–F (LF input PASS, CRLF equivalent PASS, modified SQL FAIL under both LF/CRLF, missing approved migration FAIL, superseded draft / extra draft tail FAIL, exact `1..6` ordering enforcement).
   - Registered `scripts/test-production-cutover-migrations.mjs` in `scripts/run-test-suite.mjs` (`npm test` now executes 17 suite commands).

---

## 3. Canonical SHA-256 Manifest (All 6 Approved Cutover Migrations)

| Order | Migration File | Canonical LF SHA-256 (`git_blob` == `disk_lf`) | Previous Raw Disk CRLF SHA-256 | `lf==blob` | Bytes (Canonical / Raw) |
|---|---|---|---|---|---|
| 1 | `20261227120000_rd_device_session_postgrest_enforcement.sql` | `efcc648b1dd1691494cb258842ffa90fe23f08a9be2a2169f9fa03d9167a2fd7` | `f8e1dedb383a8010b6bacba3efca2d4c688387e0978a202b074d21b9adf755ad` | `True` | `12393` / `12721` |
| 2 | `20261227150000_rd_member_activity_ledger_and_void_integrity.sql` | `130a39427a3c6499cc3cb759446e2a7c271faf94b0d044153e6c0ff49cde4d8d` | `3848c5811a9151d7522e295d7b6f9823279cf7cbacb28750c17ccca23e868a07` | `True` | `185726` / `190374` |
| 3 | `20270101120000_rd_security_gate_hardening.sql` | `89e05948b35f19724b2948f4587dffdca4304e7a11104d5d2120fefded0e9ffd` | `28790a647420320ffbe01749aaf11a96e77c115b9d0929744615254114919553` | `True` | `31460` / `32308` |
| 4 | `20270101140000_rd_production_security_remediation.sql` | `3726fdc1c12efb329fa4b5e49d58dc255f4cb999dd9238cc09a8fc1c581c66d4` | `63a93fd9bde29f532a02c7833796d014b14276b5a22c8ecdf2a6f550a7166fee` | `True` | `18838` / `19186` |
| 5 | `20270101160000_rd_rbac_display_and_role_enforcement.sql` | `a900c6d59d9a19cd4d62da2a1c34a6f9374a0d483b06e65a2a1ff54ed78acef1` | `77f03563f949b9ec73ff27b27f9bac99472ff39155b104482b99d83003fc51b6` | `True` | `53805` / `54748` |
| 6 | `20270101180000_rd_conflict_override_and_storage_rbac.sql` | `52d269ee0d58e67fa659365906c59e73507eaddb59227695e1e355d305aff9c2` | `b39d72bab10da1b0801d4092d6638cd824e59cd90fa729e182dd773ae4c00d23` | `True` | `112484` / `114797` |

---

## 4. LF/CRLF Regression & Tooling Checks

| Check | Result | Summary |
|---|---|---|
| `node scripts/test-production-cutover-migrations.mjs` | **PASS** | `6/6 passed, 0 failed` (Cases A–F verified) |
| `node scripts/production-cutover-migrations.mjs --verify` | **PASS** | `6/6` approved cutover migrations verified (`crlf-to-lf`), `7` superseded drafts excluded |
| `npx eslint scripts/production-cutover-migrations.mjs scripts/test-production-cutover-migrations.mjs scripts/run-test-suite.mjs` | **PASS** | 0 errors/warnings |
| `npm run lint` (`@rd-dashboard/client tsc --noEmit`) | **PASS** | 0 errors |
| `npx tsc -p functions/tsconfig.json --noEmit` | **PASS** | 0 errors |
| `npm test` (`scripts/run-test-suite.mjs`) | **PASS** | `All 17 test suite commands PASSED.` (including `59/59` readiness, `30/30` server tests, `6/6` verifier tests) |

---

## 5. Encrypted Backup Preservation & Verification

- **Preserved Archive:** `C:\Users\RUDRA DAVE\AppData\Local\rd-time-webapp-backups\rd-time-webapp-precutover-20270102.enc`
- **Archive Bytes:** `16,797,896` bytes (`archiveOutsideRepo: true`)
- **DPAPI Key:** `rd-time-webapp-precutover-20270102.key.dpapi` (`262` bytes encrypted DPAPI / `32` bytes decrypted AES key)
- **Archive SHA-256:** `157f522dfc08c092b9c7f13c7d7e072739b0a624001229f4572dc6d1a5e2a0f2` (verified unchanged)
- **`node scripts/free-plan-backup-restore.mjs --verify --archive="..."`:** **PASS** (`componentsPresent: ["roles", "schema", "data", "manifest"]`, `plaintextRepoExportsCount: 0`)

---

## 6. Isolated PostgreSQL 17.10 Restore Drill

- **Command:** `node scripts/free-plan-backup-restore.mjs --restore-drill --archive="C:\Users\RUDRA DAVE\AppData\Local\rd-time-webapp-backups\rd-time-webapp-precutover-20270102.enc"`
- **Result:** **PASS**
- **Restored Structure:** `48` tables, `48` PKs, `275` constraints, `150` indexes, `153` functions, `57` triggers, `32` policies, `81` migrations (`latest_migration: 20261226172557`)
- **Preserved Business Counts:** `sessions_total=1423`, `bookings_total=171`, `pos_bills_total=5`, `session_bills_total=13`, `wallet_members_total=1`, `wallet_transactions_total=2`, `allowlist_total=3`, `daily_token_sequences_total=84`, `operational_events_total=2746`, `backup_events_total=2748`
- **Security Controls Verified:** `anonWalletMembersRejected: true`, `anonPublicDisplayType: "object"`, `plaintextRepoExports: []`

---

## 7. Isolated 6-Migration Cutover Replay

- **Command:** `node scripts/production-cutover-migrations.mjs --replay-isolated --archive="C:\Users\RUDRA DAVE\AppData\Local\rd-time-webapp-backups\rd-time-webapp-precutover-20270102.enc"`
- **Result:** **PASS**
  1. `20261227120000_rd_device_session_postgrest_enforcement.sql` (`130ms`, **PASS**)
  2. `20261227150000_rd_member_activity_ledger_and_void_integrity.sql` (`211ms`, **PASS**)
  3. `20270101120000_rd_security_gate_hardening.sql` (`138ms`, **PASS**)
  4. `20270101140000_rd_production_security_remediation.sql` (`267ms`, **PASS**)
  5. `20270101160000_rd_rbac_display_and_role_enforcement.sql` (`119ms`, **PASS**)
  6. `20270101180000_rd_conflict_override_and_storage_rbac.sql` (`127ms`, **PASS**)
- **Post-Replay Verified Target State:**
  - `migrations_count`: `87`, `migrations_head`: `20270101180000`
  - `tables_count`: `50`
  - `rls_no_policy_count`: `0`
  - `secdef_mutable_auth_or_anon`: `0`, `live_25_secdef_verified_fixed_count`: `25`, `live_25_secdef_remaining_mutable_or_unrevoked`: `0`
  - `secdef_anon`: `["public.get_public_display"]`
  - `storage_delete_policies`: split cleanly (`rd_wallet_avatar_admin_delete`, `rd_wallet_avatar_staff_draft_delete` restricted to `drafts/%`)
  - Staff authorization rejection: `staffDisplaySaveDenied42501: true`
  - Conflict override rejection: `staffConflictOverrideDenied42501: true`
  - Preserved production data counts: `sessions=1423`, `bookings=171`, `pos_bills=5`, `session_bills=13`, `wallet_members=1`

---

## 8. 14 PostgreSQL 17.10 Regression Suites

| # | Suite | Result | Duration |
|---|---|---|---|
| 1 | `scripts/test-rd-internal-schema-usage.mjs` | PASS | `3101ms` |
| 2 | `scripts/test-postgres17-validation.mjs` | PASS | `11076ms` |
| 3 | `scripts/test-postgres17-full-replay.mjs` | PASS | `16844ms` |
| 4 | `scripts/test-digital-wallet-repair-pg17.mjs` | PASS | `12113ms` |
| 5 | `tests/pg17/test-security-remediation-complete.mjs` | PASS | `11623ms` |
| 6 | `tests/pg17/test-security-gate-negative.mjs` | PASS | `9552ms` |
| 7 | `tests/pg17/test-member-activity-accounting-integrity.mjs` | PASS | `8477ms` |
| 8 | `tests/pg17/test-phase2-3-rbac-pricing.mjs` | PASS | `4639ms` |
| 9 | `tests/pg17/test-phase5to7-linking-history-audit.mjs` | PASS | `7186ms` |
| 10 | `tests/pg17/test-phase-e-manual-debit.mjs` | PASS | `4826ms` |
| 11 | `tests/pg17/test-postgrest-session-and-display-privacy.mjs` | PASS | `5427ms` |
| 12 | `tests/pg17/test-staff-admin-rbac-e2e.mjs` | PASS | `117700ms` |
| 13 | `tests/pg17/test-login-role-paths-wrangler-e2e.mjs` | PASS | `87273ms` |
| 14 | `tests/pg17/test-real-db-35-scenarios-and-browser-e2e.mjs` | PASS | `77317ms` |

**Summary:** `14/14 PASS, 0 failed`.

---

## 9. Git Branch, Hotfix PR & Production Non-Modification Confirmation

- **Base Branch (`main`):** `c80e8071ac354c586e363c2825c09dd26864d58f6908b44e1f9ccd768c6dda9e` (merged PR `#3`, untouched)
- **Hotfix Branch:** `fix/cutover-migration-hash-normalization` (pushed to `origin`)
- **Hotfix PR:** [PR #4](https://github.com/rudradave12/rd-time-dashboard/pull/4) (`open`, mergeable after all Stage 14C gates passed; left open pending operator merge/cutover authorization)

Read-only inspection of live Supabase project `dlswlqfmxmcbqtdzsfjf` after isolated verification confirmed:

- `migrations_count = 81`, `migrations_head = 20261226172557`, `tables_count = 48`
- **No** production migrations were applied.
- **No** Supabase Edge Functions were deployed or modified.
- **No** Cloudflare Pages deployments were performed.
- **No** live database records, UI/UX layouts, or application business logic were altered.
- Untracked preflight document `docs/stage-14-production-cutover-preflight.md` and all encrypted backup archives remain preserved untouched.
