# Offline synchronization

The browser uses IndexedDB database `rd-dashboard-cloud-cache` to store the
latest safe operational snapshot and a durable `mutation_queue`.

## Cached records

- stations/setup metadata
- active sessions
- bookings
- conflicts
- history data
- display profile and the public TV's last safe payload
- sync metadata and queued mutations

The cache is scoped to the browser/device. It is not a second shop database.

## Mutation queue

When a safe staff mutation cannot reach Supabase, the client:

1. assigns a stable mutation ID;
2. applies an immediate optimistic local result;
3. saves the mutation and its payload in IndexedDB;
4. marks it pending until connectivity returns;
5. sends the same mutation ID to `rd_apply_mutation` when it retries.

The database stores a mutation receipt. A retry returns the original result
instead of duplicating a booking, session, pause, extension, or player change.

## Reconnect and conflict handling

The queue sync runs on browser reconnection and after the authenticated
Supabase Realtime subscription becomes available. A successful mutation is
removed only after the authoritative result is received. A conflict stays in
the local queue and the server-backed Conflicts page receives the recorded
conflict; a transient network failure stays queued rather than being dropped.

Bookings are validated by the database for station capacity, overlap, shop
hours, midnight, active-session conflicts, and supported extensions. This
means an offline optimistic result may later become a conflict, but it is never
silently overwritten or discarded.

## Important limitation

While several staff devices are all offline, each can only see its own cache.
They cannot safely share real-time state without internet because production
has no shop-hosted server. Reconnect as soon as possible; Supabase then becomes
authoritative and flags any incompatible queued operation for staff action.
