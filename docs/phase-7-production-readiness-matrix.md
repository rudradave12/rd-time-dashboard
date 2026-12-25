# RD TIME DASHBOARD — Phase 7 Production Readiness Matrix

**Date:** 2026-12-25  
**Supabase Target:** `rd-time-webapp` (`dlswlqfmxmcbqtdzsfjf`, `ap-south-1`, PostgreSQL `17.6.1.166`)  
**Firebase Target:** `rd-time-management-web`  
**Flags Preserved:** `RD_POS_WALLET_SPLIT_MIGRATION_APPLIED=false`, `ALLOW_IN_MEMORY_DEVICE_SESSIONS=false`, `FIREBASE_ADMIN_REVOCATION_ENABLED=false`  
**Status Legend:** `PASS` · `FAIL` · `NOT RUN` · `BLOCKED`

---

## 1. Consolidated Evidence Matrix

| # | Workstream | Check | Status | Evidence / Exact Notes |
| --- | --- | --- | --- | --- |
| 1 | A — Firebase | `firebase-admin` installed in `server/package.json` & lockfile | `PASS` | `firebase-admin@^14.7.0` (`package-lock.json` `14.7.0`) |
| 2 | A — Firebase | Backend-only ADC/workload-identity init + `project_id` check | `PASS` | `server/src/services/firebaseAdminService.ts`; `firebaseAdminService.test.ts` #15–20 |
| 3 | A — Firebase | Revocation check (`checkRevoked=true`) enforced when enabled | `PASS` | `verifyFirebaseIdTokenDetailed` in `dashboardAccess.ts`; returns `401`/`503` fail-closed |
| 4 | A — Firebase | Safe takeover + reauthentication sequence (old & pre-takeover tokens revoked, `rd_device_session_id` preserved) | `PASS` | `deviceSessionService.ts`, `deviceSessionApi.ts`, `DashboardAccessGate.tsx`; unit test #22 |
| 5 | A — Firebase | Real `npm audit` on `@rd-dashboard/server` production deps | `FAIL` | 8 pre-existing transitive advisories (`body-parser`, `engine.io`, `proxy-addr`, `qs`, `semver`, `websocket-driver`, `ws`, `socket.io-adapter`); `0` directly on `firebase-admin` |
| 6 | B — Postgres | Local migration inventory uniqueness & checksum verification | `PASS` | 83 files, 83 unique prefixes, 0 duplicates; `20261226*` hashes unchanged |
| 7 | B — Postgres | Raw chronological replay of all 80 pre-`20261226` migrations on PG `17.12` | `FAIL` | `64/80 PASS`, `16/80 FAIL` (`rls_auto_enable()`, param default conflict, food-menu timestamp inversion cascade) |
| 8 | B — Postgres | Production-schema-matched PG `17.12` suite (`npm run test:postgres17`) | `PASS` | `16/16 PASS` incl. true parallel concurrency & byte-for-byte historical preservation |
| 9 | B — Postgres | Exact PG `17.6` runtime validation | `BLOCKED` | Debian 12 `bookworm-pgdg` exposes `17.10–17.12` only |
| 10 | C — Prod Schema | Line-by-line audit of `scripts/inspect-production-schema-readonly.sql` | `PASS` | `begin read only;` → `rollback;`, `0` write statements, `0` direct PII refs, dry-run `PASS` on PG `17.12` |
| 11 | C — Prod Schema | Live read-only execution against `rd-time-webapp` | `NOT RUN` | No read-only production DB connection in environment |
| 12 | D — Staging Auth | Firebase Auth Emulator verification | `BLOCKED` | `java` / `javac` not installed (`firebase` CLI `15.39.0` present) |
| 13 | D — Staging Auth | Real staging admin/staff/inactive sign-in, takeover, revocation & reauth | `NOT RUN` | No staging Firebase test accounts or ADC credentials in environment |
| 14 | E — Regression | Full unit, regression, security gate & server tests (`npm test`) | `PASS` | All suites passed + `27/27` server tests + `88` dist files / `0` security violations |
| 15 | E — Build | Full workspace build (`npm run build:legacy`) | `PASS` | `shared`, `database`, `server`, `client` built cleanly |
| 16 | E — Compile/Lint | `compile_applet` & `lint_applet` (`tsc --noEmit`) | `PASS` | Verified after Phase 7 code edits |
| 17 | E — Browser | Responsive browser tests (`npm run test:browser`) | `BLOCKED` | No Chromium/Chrome binary installed |

---

## 2. Operator Command for Pending Live Read-Only Inspection

Do **not** paste credentials into chat, source code, or logs. Execute from a trusted operator terminal with a dedicated read-only production PostgreSQL URI:

```bash
psql "$READONLY_PROD_DB_URL" -v ON_ERROR_STOP=1 -f scripts/inspect-production-schema-readonly.sql > /tmp/rd-prod-schema-metadata.txt
```

Verify against `docs/production-staging-schema-diff-20261226.json`:
- `public.rd_pos_get_bill(text)` retains `anon=false, authenticated=true, service_role=true`.
- All 10 recent migrations (`20261225050128`–`20261225102703`) are present in `supabase_migrations.schema_migrations`.
- `rd_internal.firebase_staff_allowlist`, `rd_internal.current_verified_firebase_uid()`, and `rd_internal.require_rd_admin()` exist.
- `public.wallet_transactions.source_id` has type `text`, `public.wallet_members.id` has type `uuid`.
- `pos_bills_guard` trigger and RLS/FORCE RLS policies match documented baseline.
- Exact presence of the 6 pricing mutation RPC signatures and `public.rd_pos_require_admin()` recorded.

---

## 3. Specific Remaining Requirements Before Release Approval

1. **Live read-only production schema inspection (`NOT RUN`):** Execute `scripts/inspect-production-schema-readonly.sql` and reconcile output against `docs/production-staging-schema-diff-20261226.json`.
2. **Firebase Admin IAM & staging revocation test (`NOT RUN`):** Confirm `rd-time-management-web` (or dedicated staging project) is user-owned, provision ADC / workload identity with `roles/firebaseauth.admin` (`roles/firebaseauth.viewer` minimum for revocation checks), enable `FIREBASE_ADMIN_REVOCATION_ENABLED=true` in staging only, and execute full takeover + revocation + reauthentication checks with real staging `admin`, `staff`, and inactive accounts.
3. **Transitive backend dependency review (`FAIL`):** Triage the `8` pre-existing advisories reported by `npm audit --workspace=@rd-dashboard/server --omit=dev --audit-level=high` (`proxy-addr`, `websocket-driver`, `body-parser`, `engine.io`, `ws`, `socket.io-adapter`, `qs`, `semver`) in a dedicated dependency-upgrade change.
4. **Backup, maintenance window & approvals:** Verify fresh Supabase PITR/logical backup, approve `docs/production-rollout-20261226.md`, and keep `RD_POS_WALLET_SPLIT_MIGRATION_APPLIED=false` until a separate post-soak enablement review.

---

## 4. Final Phase 7 Decision

**`BLOCKED — SPECIFIC REQUIREMENTS REMAIN`**

- Code-level Firebase Admin integration, `checkRevoked=true` verification, safe reauthentication takeover flow, read-only SQL dry-run, `27/27` server tests, `npm test`, `npm run build:legacy`, security gate (`88` files, `0` violations), and production-schema-matched PG `17.12` tests (`16/16`) all pass.
- Live read-only production schema inspection, real staging Firebase Auth/Admin revocation execution, exact PG `17.6` runtime (optional minor-delta acceptance), JVM/emulator & browser runtimes, and pre-existing server dependency advisory triage remain open. No migrations were applied to production, no deployment occurred, and all production safety flags remain disabled.
