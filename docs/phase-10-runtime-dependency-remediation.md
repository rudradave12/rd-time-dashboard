# Phase 10 — Runtime Client/Root Dependency Remediation

**Executed At (UTC):** `2026-12-25T13:10:31Z`
**Remediation Rules Followed:** No major upgrades, no `--force`, no `exceljs` downgrade (`4.4.0` → `1.7.0`), no package removals, no unverified overrides.

---

## 1. All 8 Phase 9 Runtime Client/Root Advisories

| # | Package | Installed (Before → After) | Severity | Advisory / GHSA | Dependency Path | In Deployed Bundle? | Fixed Version & Compatibility | Application Exposure | Disposition |
|---:|---|---|---|---|---|---|---|---|---|
| 1 | `re2js` | `package-lock.json`: `2.8.6` → **`2.13.0`** (`bun.lock`: already **`2.11.0`**) | **High** | `GHSA-gg6h-894w-4m9c` (`>=2.2.0 <2.8.7`, quadratic lookbehind DoS) | `client` → `firebase@12.19.0` → `@firebase/firestore@4.17.2` (`^2.8.3`) → `re2js` | **Yes** (`vendor-firebase-*.js`) | `>=2.8.7` (100% SemVer-compatible minor update within `^2.8.3`) | Low–moderate in Firestore SDK regex evaluation | **RESOLVED** (`2.13.0` lockfile / `2.11.0` disk) |
| 2 | `@grpc/grpc-js` | `1.9.16` (unchanged in client tree; server tree uses **`1.14.7`**) | **High** (+1 Low) | `GHSA-m9gg-hp2v-232j` (high, `<1.13.6`, `getAuthContext` cert auth), `GHSA-f596-whhp-79r4` (low, `<1.13.6`, server error msg leak) | `client` → `firebase@12.19.0` → `@firebase/firestore@4.17.2` (`~1.9.0`) → `@grpc/grpc-js` | **NO** (`grpc-js: 0`, `getAuthContext: 0`) | `>=1.13.6` (requires `@firebase/firestore@4.21.0` / **major** `firebase@13.5.1`) | **None in browser bundle.** Node.js server path (`firebase-admin`) already resolves `@grpc/grpc-js@1.14.7` | **DEFERRED (Major `firebase@13`) — Low/No Runtime Exposure** |
| 3 | `@firebase/firestore` | `4.17.2` (unchanged) | **High** (propagated) | Propagated from `@grpc/grpc-js` (#2) | `client` → `firebase@12.19.0` → `@firebase/firestore` | Web SDK only (no gRPC) | `firebase@13.5.1` (major) | None for gRPC advisories in browser | **DEFERRED with #2** |
| 4 | `@firebase/firestore-compat` | `0.4.14` (unchanged) | **High** (propagated) | Propagated from `@firebase/firestore` (#3) | `client` → `firebase@12.19.0` → `@firebase/firestore-compat` | Unused directly (tree-shaken/no gRPC) | `firebase@13.5.1` (major) | None in browser | **DEFERRED with #2** |
| 5 | `firebase` | `12.19.0` (unchanged — latest `12.x`) | **High** (propagated) | Propagated from #3/#4 | Direct in `@rd-dashboard/client` | Auth & Firestore Web SDK | `13.5.1` (major upgrade) | None for gRPC advisories in browser | **DEFERRED — plan dedicated `firebase@13` upgrade cycle** |
| 6 | `unzipper` | `0.10.14` (unchanged) | **High** | `GHSA-2756-j7rr-9464` (`<=0.12.4`, Zip Slip arbitrary file write) | `client` → `exceljs@4.4.0` → `unzipper` | **NO** (`unzipper: 0`, `ParseStream: 0`, `Extract: 0`, `xlsx.load: 0`) | npm suggests destructive downgrade `exceljs@1.7.0` | **None** — `posReportExporter.ts` only writes XLSX buffers (`writeBuffer()`), never extracts ZIP files | **ACCEPTED / DEFERRED — do NOT downgrade `exceljs` to `1.7.0`** |
| 7 | `uuid` | `8.3.2` (unchanged) | **Moderate** | `GHSA-w5hq-g745-h8pq` (`<11.1.1`, missing bounds check in `v3`/`v5`/`v6` when `buf` is provided) | `client` → `exceljs@4.4.0` → `uuid` | Internal `v35` helper inside `vendor-excel-*.js` | npm suggests destructive downgrade `exceljs@1.7.0` | **Negligible** — app never calls `uuid.v3`/`v5`/`v6` with untrusted buffers | **ACCEPTED / DEFERRED — do NOT downgrade `exceljs` to `1.7.0`** |
| 8 | `exceljs` | `4.4.0` (unchanged — latest `4.x`) | **High** (propagated) | Propagated from #6/#7 | Direct in `@rd-dashboard/client` (`posReportExporter.ts:644`) | Export-only (`writeBuffer()`) | npm suggests destructive downgrade `exceljs@1.7.0` | Export-only spreadsheet generation | **ACCEPTED / DEFERRED — evaluate maintained fork or future `exceljs` release** |

---

## 2. Verification of No Regression in Affected Features

- **Firebase Auth & Admin suite:** Included in `npm test` — **29/29 passed, 0 failed**.
- **POS Excel/PDF/CSV Export regression (`node scripts/test-pos-exports.mjs`):** **5 passed, 0 failed**.
- **POS Billing regression (`node scripts/test-pos-billing.mjs`):** **10 passed, 0 failed**.
- **Production bundle check after rebuild:** `grpc-js: 0`, `getAuthContext: 0`, `unzipper: 0` in `client/dist/assets/*.js`.
- **Note on lockfile alignment:** Both `bun.lock` (`re2js@2.11.0`) and `package-lock.json` (`re2js@2.13.0`) now resolve patched `re2js >=2.8.7`.

## 3. Recommended Follow-Up (Post-Rollout Roadmap)

1. Plan a dedicated, isolated **`firebase@13.x`** upgrade branch with full Auth/Firestore browser + staging regression testing to clear `@grpc/grpc-js@1.9.16` from lockfiles.
2. Monitor upstream `exceljs` (or evaluate a maintained XLSX writer) for `unzipper`/`uuid` updates without ever accepting `npm audit fix --force`'s downgrade to `exceljs@1.7.0`.
