import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { getFirebaseIdToken } from './firebase.ts';

/**
 * Accept either the normal project root URL or a legacy REST endpoint copied
 * from Supabase's API settings.  The SDK always needs the project root.
 */
export function normalizeSupabaseUrl(value: string): string {
  return value
    .trim()
    .replace(/\/rest\/v1\/?$/i, '')
    .replace(/\/+$/, '');
}

const rawUrl = String(import.meta.env.VITE_SUPABASE_URL || '');
const supabaseUrl = normalizeSupabaseUrl(rawUrl);
const supabasePublishableKey = String(import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || '').trim();
const configured = Boolean(supabaseUrl && supabasePublishableKey);

function createUnconfiguredSupabaseFallback(): SupabaseClient {
  const unconfiguredError = {
    message: 'Supabase browser configuration is missing. Set VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY.',
    code: 'SUPABASE_NOT_CONFIGURED',
    details: '',
    hint: '',
  };

  const makeQueryBuilder = (rpcName?: string, rpcParams?: unknown) => {
    const result = (async () => {
      if (import.meta.env.DEV && rpcName) {
        const { getActiveDevAuthFixture } = await import('./devAuthFixture.ts');
        if (getActiveDevAuthFixture()) {
          try {
            const response = await fetch(`/__rd_dev_rpc/${encodeURIComponent(rpcName)}`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(rpcParams ?? {}),
            });
            const payload = await response.json().catch(() => null);
            if (!response.ok) {
              const errObj =
                payload && typeof payload === 'object'
                  ? (payload as Record<string, unknown>)
                  : { message: `DEV RPC failed (${response.status})` };
              return { data: null, error: errObj, count: null, status: response.status, statusText: response.statusText };
            }
            return { data: payload, error: null, count: null, status: 200, statusText: 'OK' };
          } catch (err) {
            return {
              data: null,
              error: { message: err instanceof Error ? err.message : 'DEV RPC fetch failed', code: 'NETWORK_ERROR' },
              count: null,
              status: 503,
              statusText: 'Service Unavailable',
            };
          }
        }
      }
      return { data: null, error: unconfiguredError, count: null, status: 503, statusText: 'Service Unavailable' };
    })();
    const builder: Record<string, unknown> = {
      then: result.then.bind(result),
      catch: result.catch.bind(result),
      finally: result.finally.bind(result),
      maybeSingle: () => result,
      single: () => result,
    };
    return new Proxy(builder, {
      get(target, prop) {
        if (prop in target) return target[prop as string];
        return () => makeQueryBuilder();
      },
    });
  };

  const makeChannel = () => {
    const channel: Record<string, unknown> = {
      on: () => channel,
      subscribe: (cb?: (status: string) => void) => {
        cb?.('CLOSED');
        return channel;
      },
      unsubscribe: async () => 'ok',
    };
    return channel;
  };

  return {
    rpc: (fnName: string, params?: unknown) => makeQueryBuilder(fnName, params),
    from: () => makeQueryBuilder(),
    channel: () => makeChannel(),
    removeChannel: async () => 'ok',
    realtime: {
      setAuth: async () => undefined,
    },
  } as unknown as SupabaseClient;
}

if (!configured) {
  console.warn(
    '[Supabase] Browser configuration is missing. Set VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY to enable cloud sync.'
  );
}

/**
 * Firebase owns the browser sign-in state. Supabase receives the current
 * Firebase ID token for RLS and RPC authorization; it does not create a
 * second Supabase Auth session in this browser.
 */
export const supabase: SupabaseClient = configured
  ? createClient(supabaseUrl, supabasePublishableKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
      accessToken: async () => (await getFirebaseIdToken()) || null,
    })
  : createUnconfiguredSupabaseFallback();

export function isSupabaseConfigured(): boolean {
  return configured;
}

export function getSupabaseUrl(): string {
  return supabaseUrl;
}

export function getSupabasePublishableKey(): string {
  return supabasePublishableKey;
}
