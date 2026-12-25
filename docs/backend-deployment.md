# RD TIME DASHBOARD — Backend & Frontend Deployment Guide

## 1. Architecture Summary

- **Frontend**: Vite + React (`client/dist`), deployed to **Cloudflare Pages** (`rd-dashboard-web`).
- **Database & Realtime**: **Supabase PostgreSQL 17.6** (`dlswlqfmxmcbqtdzsfjf`, region `ap-south-1`).
- **Authentication**: **Firebase Authentication** (`rd-time-management-web`) + PostgreSQL allowlist `rd_internal.firebase_staff_allowlist` with application role mapping (`admin` | `staff`).
- **Trusted Express Backend (`server/dist`)**: Enforces fail-closed role verification, single-active-device registration/heartbeat/takeover (`/api/auth/session/*`), live Supabase capability & readiness probes (`/api/health`, `/api/ready`), HTTP & Socket.IO session validation, and optional Google Sheets backup mirroring.

---

## 2. Environment Variables

### Cloudflare Pages (Frontend Build — Public Only)
Set in Cloudflare Pages → Settings → Environment Variables:
- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_PUBLISHABLE_KEY`
- `VITE_FIREBASE_API_KEY`
- `VITE_FIREBASE_AUTH_DOMAIN`
- `VITE_FIREBASE_PROJECT_ID=rd-time-management-web`
- `VITE_FIREBASE_STORAGE_BUCKET`
- `VITE_FIREBASE_MESSAGING_SENDER_ID`
- `VITE_FIREBASE_APP_ID`
- `VITE_FIREBASE_MEASUREMENT_ID`

**Never** place `SUPABASE_SECRET_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, or Firebase Admin service-account credentials in Cloudflare Pages or any `VITE_*` variable.

### Express Backend (`server/Dockerfile` or container host)
- `PORT=3001`
- `HOST=0.0.0.0`
- `TZ=Asia/Kolkata`
- `CORS_ORIGINS=https://<your-pages-domain>`
- `TRUST_PROXY=true` (when fronted by Cloudflare Tunnel / reverse proxy; keep `false` on direct LAN)
- `FIREBASE_AUTH_ENABLED=true`
- `FIREBASE_PROJECT_ID=rd-time-management-web`
- `SUPABASE_URL=https://dlswlqfmxmcbqtdzsfjf.supabase.co`
- `SUPABASE_PUBLISHABLE_KEY=<supabase-anon-publishable-key>`
- `SUPABASE_SECRET_KEY=<supabase-service-role-secret>` (enables `SupabaseDeviceSessionStore` persistence across restarts via `rd_backend_*` RPCs and powers live capability probes)
- `DEVICE_SESSION_TTL_HOURS=12`
- `ALLOW_IN_MEMORY_DEVICE_SESSIONS=false` (keeps production fail-closed with HTTP `503 DEVICE_SESSION_DB_UNAVAILABLE` if Supabase persistent device-session store is unconfigured or unavailable)
- `RD_POS_WALLET_SPLIT_MIGRATION_APPLIED=false` (keep `false` until `20261226020000_rd_pos_wallet_split_receivables.sql` is explicitly reviewed, approved, and applied to production PostgreSQL)
- `FIREBASE_ADMIN_REVOCATION_ENABLED=true` (requires `firebase-admin` installed and `GOOGLE_APPLICATION_CREDENTIALS` pointing to an external ADC file on the host with `roles/firebaseauth.admin`; otherwise takeover fails closed with HTTP `503 TAKEOVER_UNAVAILABLE`).

---

## 3. Container Build & Health / Readiness Contract

```bash
# Build all workspaces locally
npm run build

# Build Docker image from repository root
docker build -f server/Dockerfile -t rd-dashboard-server .

# Start container (pass host env file safely outside Git)
docker run -d --name rd-dashboard-server \
  --env-file /etc/rd-dashboard/server.env \
  -p 3001:3001 \
  --restart unless-stopped \
  rd-dashboard-server
```

### Live Readiness Probes (`server/src/services/supabaseCapabilitiesProbe.ts`)
- **`GET /api/health`** returns `200 OK` when local SQLite is healthy, reporting verified `capabilities`:
  - `walletSplitSupported` uses a **dual gate**: it is `true` **ONLY** when `RD_POS_WALLET_SPLIT_MIGRATION_APPLIED=true` **AND** a non-mutating live Supabase probe verifies all required additive columns (`pos_bills.wallet_member_uuid`, `pos_bills.wallet_paid_total_inr`, `pos_bills.amount_due_inr`, `pos_bill_payments.wallet_transaction_id`, `wallet_transactions.pos_bill_id`) and callable RPCs (`rd_pos_create_bill_with_wallet`, `rd_pos_resolve_payment_split`, `rd_pos_get_financial_reconciliation`).
  - `deviceSessionsPersistentReady` verifies `rd_backend_verify_staff_session` is applied and reachable in live Supabase when persistent sessions are enabled.
- **`GET /api/ready`** returns `200 OK` only when SQLite is healthy and (in `NODE_ENV=production`) `FIREBASE_AUTH_ENABLED=true`, persistent device sessions are available, **and** the live Supabase probe confirms `20261226010000` (`rd_backend_verify_staff_session`) is actually applied. Note: leaving optional Wallet + Split disabled (`walletSplitSupported: false`) still keeps base `/api/ready` at `200 OK`.

Rate limits:
- `/api/auth/*`: 60 requests/min per client IP (`429 AUTH_RATE_LIMITED`).
- Protected operational `/api/*`: 300 requests/min per client IP (`429 API_RATE_LIMITED`).

Graceful shutdown:
- Server handles `SIGTERM` and `SIGINT` by clearing the background worker interval and closing active listeners cleanly.

---

## 4. Direct Supabase Single-Device Enforcement Status

- Standard Firebase ID tokens carry `sub` and technical claim `role: 'authenticated'`.
- Express routes (`/api/auth/session/*`, protected routes via `x-rd-device-session-id` / `x-rd-device-session-version`) and Socket.IO connections enforce the active device session server-side.
- Migration `20261226010000_rd_persistent_device_sessions.sql` adds `rd_internal.staff_device_sessions` and `rd_internal.current_device_session_version_valid()` so that once Firebase Admin `session_ver` custom claims + `revokeRefreshTokens(uid)` are provisioned, direct browser PostgREST calls also block superseded devices immediately prior to token expiration.
