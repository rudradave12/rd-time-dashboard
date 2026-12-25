# Phase 8 — Server Dependency Security Remediation & Audit

**Date:** 2026-12-25
**Workspace:** `@rd-dashboard/server` (`server/package.json` + root `package-lock.json`)
**Audit command (before):** `npm audit --workspace=@rd-dashboard/server --omit=dev --json`
**Remediation command:** `npm update --workspace=@rd-dashboard/server express socket.io body-parser proxy-addr qs engine.io socket.io-adapter ws websocket-driver semver --no-audit --no-fund`
**Audit command (after):** `npm audit --workspace=@rd-dashboard/server --omit=dev --audit-level=high`

## 1. Summary

| Metric | Before Phase 8 | After Phase 8 |
|---|---:|---:|
| Critical | 2 | **0** |
| High | 4 | **0** |
| Moderate | 2 | **0** |
| Low | 0 | **0** |
| Info | 0 | **0** |
| **Total vulnerabilities** | **8** | **0** |

- **Overrides / `--force` / major-version bumps used:** **None** (all updates were non-breaking SemVer updates with `fixAvailable: true`).
- **Build & regression verification after lockfile update:**
  - `DATABASE_PATH=/tmp/rd-dashboard-ci-test.db npm test`: **29/29 passed, 0 failed**.
  - `npm run build:legacy`: **Succeeded** (`@rd-dashboard/shared`, `@rd-dashboard/database`, `@rd-dashboard/server`, `@rd-dashboard/client`).
  - `node scripts/security-audit-gate.mjs`: **Passed (88 files audited, 0 violations)**.
  - `compile_applet` & `lint_applet` (`tsc --noEmit`): **Succeeded**.
  - `npm audit --workspace=@rd-dashboard/server --omit=dev --audit-level=high`: **`found 0 vulnerabilities` (exit 0)**.

## 2. Remediated Package Versions (Verified in `package-lock.json`)

| Package | Old Version | New Version | Direct vs Transitive |
|---|---|---|---|
| `express` | `4.22.2` | `4.22.3` | Direct (`@rd-dashboard/server`) |
| `socket.io` | `4.8.3` | `4.8.4` | Direct (`@rd-dashboard/server`) |
| `body-parser` | `1.20.6` | `1.20.9` | Transitive (`express`) |
| `engine.io` | `6.6.9` | `6.6.13` | Transitive (`socket.io`) |
| `proxy-addr` | `2.0.7` | `2.0.8` | Transitive (`express`) |
| `qs` | `6.15.3` | `6.16.3` | Transitive (`express`) |
| `socket.io-adapter` | `2.5.8` | `2.5.9` | Transitive (`socket.io`) |
| `websocket-driver` | `0.7.5` | `0.8.3` | Transitive (`faye-websocket` → `@firebase/database-compat` → `firebase-admin@14.7.0`) |
| `ws` | `8.21.3` | `8.23.4` | Transitive (`engine.io`, `socket.io-adapter`) |
| `node-abi/node_modules/semver` | `7.8.5` | `7.8.6` | Transitive (`prebuild-install` → `better-sqlite3@11.10.0`) |

`jsonwebtoken/node_modules/semver` was already `7.8.6` and `firebase-admin` remains `14.7.0` (`^14.7.0` in `server/package.json`).

## 3. Advisory-by-Advisory Details (All 8 Remediated Advisories)

| # | Package | Severity | Vulnerable Range | Advisory / GHSA ID(s) | Parent Chain | Direct / Transitive | Reachability in RD Server | Status |
|---:|---|---|---|---|---|---|---|---|
| 1 | `body-parser` | **High** | `<1.20.9` | `GHSA-27r3-jxmh-p828` (DoS via trailing bytes after compressed request body) | `express@4.22.2` → `body-parser` | Transitive | Reachable if compressed POST bodies hit Express | **Resolved (`1.20.9`)** |
| 2 | `engine.io` | **High** | `<=6.6.12` | `GHSA-2gc4-cqfq-p2gv` (`>=6.6.0 <6.6.10`, protocol revision mismatch DoS), `GHSA-v775-f652-7rv6` (`<6.6.12`, unhandled upgrade error DoS), `GHSA-c8pq-854x-25q2` (`<6.6.13`, memory exhaustion DoS); plus transitive `ws` | `socket.io@4.8.3` → `engine.io` | Transitive | Reachable via Socket.IO server endpoint | **Resolved (`6.6.13`)** |
| 3 | `proxy-addr` | **Critical** | `1.1.0 - 2.0.7` (`>=1.1.0 <2.0.8`) | `GHSA-jqcg-44mw-7w3h` (IP spoofing via IPv4-mapped IPv6 trust subnet) | `express@4.22.2` → `proxy-addr` | Transitive | Reachable when `TRUST_PROXY=true` (default `false`) | **Resolved (`2.0.8`)** |
| 4 | `qs` | **Moderate** | `2.2.5 - 6.16.0` | `GHSA-x5fp-wj9c-mxmx` (`>=6.14.2 <=6.15.3`, array-limit bypass), `GHSA-4mjr-xmp4-gh2g` (`>=2.2.5 <6.16.0`, DoS via attacker-controlled `isBuffer`), `GHSA-6pq8-jhm2-2vcw` (`>=6.7.0 <=6.16.0`, `qs.stringify` uncaught `TypeError`) | `express@4.22.2` → `qs` | Transitive | Reachable on Express query/urlencoded parsing | **Resolved (`6.16.3`)** |
| 5 | `semver` (`node-abi/node_modules/semver`) | **Moderate** | `7.0.0 - 7.8.5` (`>=7.0.0 <7.8.6`) | `GHSA-rfgr-cjwv-66j6` (ReDoS in range parsing) | `better-sqlite3@11.10.0` → `prebuild-install` → `node-abi` → `semver` | Transitive | Install/build-time only; not HTTP request-reachable | **Resolved (`7.8.6`)** |
| 6 | `socket.io-adapter` | **High** | `2.5.2 - 2.5.8` | Transitive via `ws` (`GHSA-37g9-w4hg-h9qr`) | `socket.io@4.8.3` → `socket.io-adapter` | Transitive | Reachable indirectly via Socket.IO transport | **Resolved (`2.5.9`)** |
| 7 | `websocket-driver` | **Critical** | `<=0.8.2` | `GHSA-c4gv-fww2-jp3r` (`<0.8.0`, malformed `Sec-WebSocket-Key1`), `GHSA-v36f-rjg3-3v46` (`<0.8.0`, crafted message corruption/DoS, critical), `GHSA-9g4r-f5gq-qjrr` (`<0.8.0`, single pong DoS), `GHSA-7487-9gcw-9w8w` (`<0.8.1`, zero-length fragment buffering), `GHSA-v674-7268-hvqh` (`<0.8.1`, post-close buffering), `GHSA-j7r2-xppq-m353` (`<0.8.2`, small fragment TCP read refs), `GHSA-mxfr-rg9v-vp3c` (`<0.8.3`, headers+data same TCP chunk), `GHSA-pgmr-8h6h-x8vv` (`<0.8.3`, data after Close frame) | `firebase-admin@14.7.0` → `@firebase/database-compat` → `faye-websocket@0.11.4` → `websocket-driver` | Transitive | Not exposed as a server listener unless Firebase RTDB client is used | **Resolved (`0.8.3`)** |
| 8 | `ws` | **High** | `8.0.0 - 8.22.2` (`>=8.0.0 <8.23.0`) | `GHSA-37g9-w4hg-h9qr` (memory exhaustion DoS via unbounded automatic pong responses) | `engine.io` & `socket.io-adapter` → `ws` | Transitive | Reachable via Socket.IO WebSocket transport | **Resolved (`8.23.4`)** |

## 4. Residual Audit Scope Notes

- This remediation covers runtime production dependencies of `@rd-dashboard/server` (`--omit=dev`).
- Before production deployment, run `npm audit --omit=dev --audit-level=high` in CI across all workspaces and keep `package-lock.json` pinned.
