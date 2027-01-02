export interface SupabaseCapabilitiesProbeOptions {
  readonly supabaseUrl?: string;
  readonly serviceRoleKey?: string;
  readonly walletSplitOperatorEnabled?: boolean;
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
  readonly cacheTtlMs?: number;
  readonly nowFn?: () => number;
}

export interface PersistentDeviceSessionProbeResult {
  readonly configured: boolean;
  readonly ready: boolean;
  readonly status: 'READY' | 'UNCONFIGURED' | 'MIGRATION_MISSING' | 'UNREACHABLE';
  readonly detail: string;
}

export interface WalletSplitReadinessProbeResult {
  readonly operatorFlagEnabled: boolean;
  readonly dbVerified: boolean;
  readonly supported: boolean;
  readonly status: 'DISABLED_BY_FLAG' | 'UNCONFIGURED' | 'READY' | 'MIGRATION_INCOMPLETE' | 'UNREACHABLE';
  readonly detail: string;
  readonly checks: {
    readonly columns: boolean;
    readonly rpcs: boolean;
  };
}

export interface LiveSupabaseCapabilitiesSnapshot {
  readonly checkedAtIso: string;
  readonly deviceSessions: PersistentDeviceSessionProbeResult;
  readonly walletSplit: WalletSplitReadinessProbeResult;
}

export interface DeploymentSessionStateProbeResult {
  readonly configured: boolean;
  readonly generation: number;
  readonly minAuthTimeEpoch: number;
  readonly invalidatedAtIso: string | null;
}

export async function probeDeploymentSessionState(
  options?: SupabaseCapabilitiesProbeOptions,
): Promise<DeploymentSessionStateProbeResult> {
  const { supabaseUrl, serviceRoleKey } = resolveEnvCreds(options);
  if (!supabaseUrl || !serviceRoleKey) {
    return {
      configured: false,
      generation: 0,
      minAuthTimeEpoch: 0,
      invalidatedAtIso: null,
    };
  }

  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? 2500;
  try {
    const res = await fetchJsonWithTimeout(
      fetchImpl,
      `${supabaseUrl}/rest/v1/rpc/rd_get_deployment_session_state`,
      {
        method: 'POST',
        headers: serviceHeaders(serviceRoleKey),
        body: '{}',
      },
      timeoutMs,
    );
    if (res.status >= 200 && res.status < 300 && res.body) {
      const generation = typeof res.body.generation === 'number' && Number.isFinite(res.body.generation)
        ? Math.max(0, Math.floor(res.body.generation))
        : 0;
      const minAuthTimeEpoch = typeof res.body.minAuthTimeEpoch === 'number' && Number.isFinite(res.body.minAuthTimeEpoch)
        ? Math.max(0, Math.floor(res.body.minAuthTimeEpoch))
        : 0;
      return {
        configured: true,
        generation,
        minAuthTimeEpoch,
        invalidatedAtIso: typeof res.body.invalidatedAtIso === 'string' ? res.body.invalidatedAtIso : null,
      };
    }
  } catch {
    // Non-fatal readiness telemetry
  }

  return {
    configured: true,
    generation: 0,
    minAuthTimeEpoch: 0,
    invalidatedAtIso: null,
  };
}

function resolveEnvCreds(options?: SupabaseCapabilitiesProbeOptions) {
  const supabaseUrl = String(options?.supabaseUrl ?? process.env.SUPABASE_URL ?? '')
    .trim()
    .replace(/\/rest\/v1\/?$/i, '')
    .replace(/\/+$/, '');
  const serviceRoleKey = String(
    options?.serviceRoleKey ??
      process.env.SUPABASE_SECRET_KEY ??
      process.env.SUPABASE_SERVICE_ROLE_KEY ??
      '',
  ).trim();
  const operatorFlagRaw = options?.walletSplitOperatorEnabled;
  const envFlag = String(process.env.RD_POS_WALLET_SPLIT_MIGRATION_APPLIED ?? '').trim().toLowerCase();
  const walletSplitOperatorEnabled =
    typeof operatorFlagRaw === 'boolean'
      ? operatorFlagRaw
      : envFlag === '1' || envFlag === 'true';

  return { supabaseUrl, serviceRoleKey, walletSplitOperatorEnabled };
}

async function fetchJsonWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<{ status: number; body: Record<string, unknown> | null }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { ...init, signal: controller.signal });
    const raw = await res.text().catch(() => '');
    let parsed: Record<string, unknown> | null = null;
    if (raw) {
      try {
        const json = JSON.parse(raw);
        if (json && typeof json === 'object' && !Array.isArray(json)) {
          parsed = json as Record<string, unknown>;
        }
      } catch {
        parsed = null;
      }
    }
    return { status: res.status, body: parsed };
  } finally {
    clearTimeout(timer);
  }
}

function isMissingObjectError(status: number, body: Record<string, unknown> | null): boolean {
  if (status === 404) return true;
  const code = String(body?.code || '').toUpperCase();
  const msg = String(body?.message || '');
  return (
    code === 'PGRST202' ||
    code === 'PGRST204' ||
    code === 'PGRST205' ||
    code === '42883' ||
    code === '42703' ||
    code === '42P01' ||
    /could not find the function|does not exist|schema cache/i.test(msg)
  );
}

function serviceHeaders(serviceRoleKey: string): Record<string, string> {
  return {
    apikey: serviceRoleKey,
    Authorization: `Bearer ${serviceRoleKey}`,
    'Content-Type': 'application/json',
  };
}

/**
 * Non-mutating readiness probe for `20261226010000_rd_persistent_device_sessions.sql`.
 * Calls `rd_backend_verify_staff_session` with a synthetic `__rd_probe__` UID so
 * PostgreSQL rejects before modifying any table (`42501` = RPC exists & guarded),
 * whereas `404`/`PGRST202`/`42883` indicates the migration is not applied yet.
 */
export async function probePersistentDeviceSessionReadiness(
  options?: SupabaseCapabilitiesProbeOptions,
): Promise<PersistentDeviceSessionProbeResult> {
  const { supabaseUrl, serviceRoleKey } = resolveEnvCreds(options);
  if (!supabaseUrl || !serviceRoleKey) {
    return {
      configured: false,
      ready: false,
      status: 'UNCONFIGURED',
      detail: 'SUPABASE_URL or SUPABASE_SECRET_KEY is not configured.',
    };
  }

  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? 2500;

  try {
    const res = await fetchJsonWithTimeout(
      fetchImpl,
      `${supabaseUrl}/rest/v1/rpc/rd_backend_verify_staff_session`,
      {
        method: 'POST',
        headers: serviceHeaders(serviceRoleKey),
        body: JSON.stringify({
          p_firebase_uid: '__rd_health_probe__',
          p_session_id: '00000000-0000-0000-0000-000000000000',
        }),
      },
      timeoutMs,
    );

    if (isMissingObjectError(res.status, res.body)) {
      return {
        configured: true,
        ready: false,
        status: 'MIGRATION_MISSING',
        detail: 'rd_backend_verify_staff_session RPC is not applied in live Supabase.',
      };
    }

    const code = String(res.body?.code || '').toUpperCase();
    if (res.status >= 200 && res.status < 300) {
      return {
        configured: true,
        ready: true,
        status: 'READY',
        detail: 'Persistent device-session RPC verified in Supabase.',
      };
    }
    if (code === '42501' || (res.status >= 400 && res.status < 404)) {
      return {
        configured: true,
        ready: true,
        status: 'READY',
        detail: 'Persistent device-session RPC is present and enforcing allowlist guard.',
      };
    }

    return {
      configured: true,
      ready: false,
      status: 'UNREACHABLE',
      detail: `Unexpected Supabase readiness response (HTTP ${res.status}).`,
    };
  } catch (err) {
    return {
      configured: true,
      ready: false,
      status: 'UNREACHABLE',
      detail: err instanceof Error ? err.message : 'Supabase probe timed out or failed.',
    };
  }
}

/**
 * Dual-gated readiness probe for `20261226020000_rd_pos_wallet_split_receivables.sql`.
 * Returns `supported: true` ONLY when BOTH:
 *   1. `RD_POS_WALLET_SPLIT_MIGRATION_APPLIED=true` is explicitly enabled, AND
 *   2. Non-mutating live schema + RPC probes verify every additive column & RPC exists.
 */
export async function probeWalletSplitReadiness(
  options?: SupabaseCapabilitiesProbeOptions,
): Promise<WalletSplitReadinessProbeResult> {
  const { supabaseUrl, serviceRoleKey, walletSplitOperatorEnabled } = resolveEnvCreds(options);

  if (!walletSplitOperatorEnabled) {
    return {
      operatorFlagEnabled: false,
      dbVerified: false,
      supported: false,
      status: 'DISABLED_BY_FLAG',
      detail: 'Wallet + Split POS settlement is disabled by operator rollout flag.',
      checks: { columns: false, rpcs: false },
    };
  }

  if (!supabaseUrl || !serviceRoleKey) {
    return {
      operatorFlagEnabled: true,
      dbVerified: false,
      supported: false,
      status: 'UNCONFIGURED',
      detail: 'SUPABASE_URL and SUPABASE_SECRET_KEY are required to verify Wallet + Split schema readiness.',
      checks: { columns: false, rpcs: false },
    };
  }

  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? 2500;
  const headers = serviceHeaders(serviceRoleKey);

  try {
    // 1. Non-mutating additive column probes (`limit=0`)
    const columnUrls = [
      `${supabaseUrl}/rest/v1/pos_bills?select=id,wallet_member_uuid,wallet_paid_total_inr,amount_due_inr&limit=0`,
      `${supabaseUrl}/rest/v1/pos_bill_payments?select=id,wallet_transaction_id&limit=0`,
      `${supabaseUrl}/rest/v1/wallet_transactions?select=id,pos_bill_id&limit=0`,
    ];

    for (const url of columnUrls) {
      const colRes = await fetchJsonWithTimeout(fetchImpl, url, { method: 'GET', headers }, timeoutMs);
      if (isMissingObjectError(colRes.status, colRes.body) || colRes.status >= 400) {
        return {
          operatorFlagEnabled: true,
          dbVerified: false,
          supported: false,
          status: 'MIGRATION_INCOMPLETE',
          detail: 'Additive Wallet + Split POS columns are missing or unreadable in live Supabase.',
          checks: { columns: false, rpcs: false },
        };
      }
    }

    // 2. Non-mutating callable RPC probes (`p_mutation_id: ''` raises 22023 immediately before writes)
    const rpcProbes = [
      {
        fn: 'rd_pos_create_bill_with_wallet',
        payload: {
          p_business_date: '2026-12-25',
          p_customer_name: 'probe',
          p_customer_phone: null,
          p_initial_subtotal_inr: 0,
          p_extension_subtotal_inr: 0,
          p_cash_amount_inr: 0,
          p_upi_amount_inr: 0,
          p_wallet_amount_inr: 0,
          p_wallet_member_uuid: null,
          p_payment_mode: 'FULL_CASH',
          p_mutation_id: '',
          p_allow_partial_due: false,
          p_note: null,
          p_food_subtotal_inr: 0,
        },
      },
      {
        fn: 'rd_pos_resolve_payment_split',
        payload: {
          p_bill_id: '00000000-0000-0000-0000-000000000000',
          p_cash_amount_inr: 0,
          p_upi_amount_inr: 0,
          p_wallet_amount_inr: 0,
          p_mutation_id: '',
          p_note: null,
        },
      },
      {
        fn: 'rd_pos_get_financial_reconciliation',
        payload: {
          p_start_date: '1900-01-01',
          p_end_date: '1900-01-01',
        },
      },
    ];

    for (const probe of rpcProbes) {
      const rpcRes = await fetchJsonWithTimeout(
        fetchImpl,
        `${supabaseUrl}/rest/v1/rpc/${probe.fn}`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify(probe.payload),
        },
        timeoutMs,
      );
      if (isMissingObjectError(rpcRes.status, rpcRes.body) || rpcRes.status >= 500) {
        return {
          operatorFlagEnabled: true,
          dbVerified: false,
          supported: false,
          status: 'MIGRATION_INCOMPLETE',
          detail: `Wallet + Split RPC ${probe.fn} is missing or unavailable in live Supabase.`,
          checks: { columns: true, rpcs: false },
        };
      }
    }

    return {
      operatorFlagEnabled: true,
      dbVerified: true,
      supported: true,
      status: 'READY',
      detail: 'Wallet + Split columns and RPCs verified in live Supabase.',
      checks: { columns: true, rpcs: true },
    };
  } catch (err) {
    return {
      operatorFlagEnabled: true,
      dbVerified: false,
      supported: false,
      status: 'UNREACHABLE',
      detail: err instanceof Error ? err.message : 'Wallet + Split readiness probe failed.',
      checks: { columns: false, rpcs: false },
    };
  }
}

export class SupabaseCapabilitiesProbeService {
  private cached: { expiresAt: number; key: string; snapshot: LiveSupabaseCapabilitiesSnapshot } | null = null;
  private inflight: Promise<LiveSupabaseCapabilitiesSnapshot> | null = null;

  constructor(private readonly defaults?: SupabaseCapabilitiesProbeOptions) {}

  clearCache(): void {
    this.cached = null;
    this.inflight = null;
  }

  async getSnapshot(
    overrides?: SupabaseCapabilitiesProbeOptions & { forceRefresh?: boolean },
  ): Promise<LiveSupabaseCapabilitiesSnapshot> {
    const opts = { ...this.defaults, ...overrides };
    const nowFn = opts.nowFn ?? Date.now;
    const ttlMs = opts.cacheTtlMs ?? 30_000;
    const creds = resolveEnvCreds(opts);
    const cacheKey = `${creds.supabaseUrl}|${creds.walletSplitOperatorEnabled ? '1' : '0'}|${creds.serviceRoleKey ? 'key' : 'nokey'}`;

    if (!overrides?.forceRefresh && this.cached && this.cached.key === cacheKey && this.cached.expiresAt > nowFn()) {
      return this.cached.snapshot;
    }

    if (!this.inflight || overrides?.forceRefresh) {
      this.inflight = (async () => {
        const [deviceSessions, walletSplit] = await Promise.all([
          probePersistentDeviceSessionReadiness(opts),
          probeWalletSplitReadiness(opts),
        ]);
        const snapshot: LiveSupabaseCapabilitiesSnapshot = {
          checkedAtIso: new Date(nowFn()).toISOString(),
          deviceSessions,
          walletSplit,
        };
        this.cached = {
          key: cacheKey,
          expiresAt: nowFn() + ttlMs,
          snapshot,
        };
        return snapshot;
      })().finally(() => {
        this.inflight = null;
      });
    }

    return this.inflight;
  }
}

export const supabaseCapabilitiesProbe = new SupabaseCapabilitiesProbeService();
