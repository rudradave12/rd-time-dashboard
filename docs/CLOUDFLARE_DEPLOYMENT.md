# Cloudflare Pages deployment

Cloudflare Pages hosts the compiled browser app directly. Do **not** deploy a
Cloudflare Tunnel, Express server, Docker image, SQLite volume, or Socket.IO
service for this cloud architecture.

## Pages project settings

Create a Pages project from this repository with these build settings:

| Setting | Value |
| --- | --- |
| Production branch | your chosen production branch |
| Root directory | repository root |
| Build command | `npm ci --workspace=@rd-dashboard/shared --workspace=@rd-dashboard/client && npm run build` |
| Build output directory | `client/dist` |
| Node.js version | 20 or newer |

`wrangler.toml` also declares `client/dist` as the Pages output directory.
The SPA fallback in `client/public/_redirects` keeps browser navigation working
for `/dashboard`, `/bookings`, `/settings`, and `/display`.

## Pages environment variables

Set these public browser build variables for Preview and Production:

```text
VITE_SUPABASE_URL
VITE_SUPABASE_PUBLISHABLE_KEY
VITE_FIREBASE_API_KEY
VITE_FIREBASE_AUTH_DOMAIN
VITE_FIREBASE_PROJECT_ID
VITE_FIREBASE_STORAGE_BUCKET
VITE_FIREBASE_MESSAGING_SENDER_ID
VITE_FIREBASE_APP_ID
VITE_FIREBASE_MEASUREMENT_ID
```

Never put any of the following in Cloudflare Pages variables:

- `SUPABASE_SECRET_KEY` or a service-role key
- Google service-account email or private key
- `EDGE_JOB_SECRET`
- a Firebase Admin credential
- a staff password

Those belong only in the Supabase Edge Function secret store or the trusted
local migration environment.

## Deploy sequence

1. Complete the database and Edge Function steps in
   [Supabase cloud cutover](SUPABASE_CLOUD_CUTOVER.md).
2. Add the public build variables above in Pages.
3. Deploy from the connected Git branch, or use an authenticated Cloudflare
   CLI deployment of `client/dist`.
4. Open the Pages HTTPS URL on a phone/tablet and sign in with the Firebase
   staff account.
5. Open `https://your-domain.example/display` on the TV. It remains public;
   it must never receive staff login credentials.

## Offline behavior

Cloudflare Pages is an internet-hosted application. When a device loses
internet, its installed/app-shell cache and IndexedDB cache allow it to view
the last known data and queue safe staff mutations. The queue synchronizes
when the device reconnects. Separate offline devices cannot see each other's
new changes until they reconnect to Supabase; this is intentional so there is
no hidden local server or split source of truth.

## Deployment readiness

The static production build passes locally. A real deployment is ready once
the required provider-side items are complete: Supabase migrations/functions,
Firebase custom claim, Edge Function secrets, scheduler, and (if required)
Google workbook sharing. Those actions cannot be impersonated from source
code without the operator's provider credentials.
