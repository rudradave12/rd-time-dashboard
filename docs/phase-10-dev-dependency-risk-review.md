# Phase 10 — Development Dependency Risk Review

**Executed At (UTC):** `2026-12-25T13:10:31Z`
**Result:** **All 10 dev-only advisories remediated to patched versions in `package-lock.json` AND already patched in `bun.lock` (`node_modules/.bun/`).**
**Remaining dev-only advisories:** **`0`** (both `package-lock.json` and `bun.lock`).

---

## 1. Exact Classification & Remediation Table (All 10 Dev-Only Advisories)

None of these packages are shipped in the deployed browser bundle (`client/dist`) or backend runtime (`@rd-dashboard/server`). All fixes were non-breaking SemVer updates (`fixAvailable: true`).

| # | Package | `package-lock.json` (Before → After) | Active `bun.lock` / `.bun` | Severity | Advisory / GHSA | Exposure Class | Affects Production Artifacts? | Status |
|---:|---|---|---|---|---|---|---|---|
| 1 | `vite` | `6.4.3` → **`6.4.6`** | `6.4.6` | **Critical** | `GHSA-p4f5-76q4-ffq7` (`<6.4.6`, network-exposed dev server RCE) + `GHSA-587h-7wmj-h5pm`, `GHSA-698v-4r3x-3vcv`, `GHSA-r825-w8mm-5pxw`, `GHSA-9jrq-w75r-8gcw`, `GHSA-rq7h-c2jc-7f22` | Dev-only / Build-time | **No** (dev server & bundler only) | **RESOLVED** |
| 2 | `concurrently` | `9.2.4` → **`9.2.5`** | `9.2.5` | **Critical** (via `shell-quote`) | Propagated from `shell-quote` (#3) | Dev-only (`npm run dev:legacy`) | **No** | **RESOLVED** |
| 3 | `shell-quote` | `1.9.0` → **`1.12.0`** | `1.12.0` | **Critical** | `GHSA-pqg4-j6r4-53mv` (`>=1.8.4 <1.11.0`, `quote()` command injection) | Dev-only (`concurrently`) | **No** | **RESOLVED** |
| 4 | `cross-spawn` | `7.0.6` → **`7.1.2`** | `7.1.2` | **Critical** | `GHSA-ghv9-86vm-4v8m` (Windows batch cmd injection, `<7.1.0`), `GHSA-m6qr-m48x-3xhh` (`<7.1.0`), `GHSA-w3gc-668g-rf8f` (`<7.1.1`) | Dev-only / CI/CD (`cross-env`, `eslint`) | **No** | **RESOLVED** |
| 5 | `source-map-js` | `1.2.1` → **`1.3.0`** | `1.3.0` | **High** | `GHSA-68fv-2mgg-jv7q` (`>=1.0.0 <1.2.2`, indexed source-map DoS) | Build-time (`postcss`) | **No** (`client/dist` has **0 `.map` files**) | **RESOLVED** |
| 6 | `wrangler` | `4.131.2` → **`4.177.0`** | `4.173.1` | **High** (via `miniflare`) | Propagated from `miniflare` (#7) | Dev-only / CI/CD deploy CLI | **No** | **RESOLVED** |
| 7 | `miniflare` | `5.20260911.1-alpha` → **`5.20261217.1`** | `5.20261208.1` | **High** (via #8–#10) | Propagated from `sharp`, `undici`, `ws` | Dev-only (`wrangler` local simulator) | **No** | **RESOLVED** |
| 8 | `sharp` | `0.35.4` → **`0.35.5`** | `0.35.5` | **High** | `GHSA-wq5f-xc86-pv6w` (`<0.35.5`, `librsvg` CVE-2026-96889) | Dev-only (`miniflare`) | **No** | **RESOLVED** |
| 9 | `undici` | `7.29.0` → **`8.13.1`** | `8.13.1` | **High** | Multiple HTTP/WS/TLS advisories fixed `<7.30.1` (e.g., `GHSA-4w7w-5xrc-9h26`, `GHSA-2m5v-pch6-74hx`, `GHSA-xjj6-f33q-929c`, `GHSA-qrxm-fqhp-jwvm`) | Dev-only (`miniflare`) | **No** | **RESOLVED** |
| 10 | `ws` (`miniflare/node_modules/ws`) | `8.21.0` → **`8.23.1`** | `8.23.1` | **High** | `GHSA-37g9-w4hg-h9qr` (`>=8.0.0 <8.23.0`, automatic pong memory DoS) | Dev-only (`miniflare`) | **No** | **RESOLVED** |

---

## 2. CI/CD Hygiene Mitigation

- **Always standardize CI on one lockfile** (`bun install --frozen-lockfile` for `bun.lock`, or `npm ci` for `package-lock.json`) and keep both synchronized whenever packages are upgraded, since prior drift left `package-lock.json` behind `bun.lock`.
- Do not expose Vite dev servers (`--host 0.0.0.0`) on untrusted public networks.
- Keep `node scripts/security-audit-gate.mjs` as a required CI gate so `.map` files and dev credentials never enter `client/dist`.
