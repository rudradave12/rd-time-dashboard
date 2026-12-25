import test from 'node:test';
import assert from 'node:assert/strict';
import {
  probePersistentDeviceSessionReadiness,
  probeWalletSplitReadiness,
  SupabaseCapabilitiesProbeService,
} from './supabaseCapabilitiesProbe.js';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

test('probeWalletSplitReadiness enforces dual gate: flag off skips probing and returns false', async () => {
  let called = false;
  const result = await probeWalletSplitReadiness({
    supabaseUrl: 'https://dlswlqfmxmcbqtdzsfjf.supabase.co',
    serviceRoleKey: 'test-service-key',
    walletSplitOperatorEnabled: false,
    fetchImpl: async () => {
      called = true;
      return jsonResponse(200, []);
    },
  });

  assert.equal(called, false);
  assert.equal(result.operatorFlagEnabled, false);
  assert.equal(result.supported, false);
  assert.equal(result.status, 'DISABLED_BY_FLAG');
});

test('probeWalletSplitReadiness fails closed when operator flag is true but columns or RPCs are missing', async () => {
  const missingColumnRes = await probeWalletSplitReadiness({
    supabaseUrl: 'https://dlswlqfmxmcbqtdzsfjf.supabase.co',
    serviceRoleKey: 'test-service-key',
    walletSplitOperatorEnabled: true,
    fetchImpl: async (url) => {
      if (String(url).includes('wallet_member_uuid')) {
        return jsonResponse(400, {
          code: '42703',
          message: 'column pos_bills.wallet_member_uuid does not exist',
        });
      }
      return jsonResponse(200, []);
    },
  });

  assert.equal(missingColumnRes.operatorFlagEnabled, true);
  assert.equal(missingColumnRes.dbVerified, false);
  assert.equal(missingColumnRes.supported, false);
  assert.equal(missingColumnRes.status, 'MIGRATION_INCOMPLETE');
  assert.equal(missingColumnRes.checks.columns, false);

  const missingRpcRes = await probeWalletSplitReadiness({
    supabaseUrl: 'https://dlswlqfmxmcbqtdzsfjf.supabase.co',
    serviceRoleKey: 'test-service-key',
    walletSplitOperatorEnabled: true,
    fetchImpl: async (url) => {
      if (String(url).includes('rd_pos_create_bill_with_wallet')) {
        return jsonResponse(404, {
          code: 'PGRST202',
          message: 'Could not find the function public.rd_pos_create_bill_with_wallet',
        });
      }
      return jsonResponse(200, []);
    },
  });

  assert.equal(missingRpcRes.supported, false);
  assert.equal(missingRpcRes.checks.columns, true);
  assert.equal(missingRpcRes.checks.rpcs, false);
});

test('probeWalletSplitReadiness returns supported=true ONLY when flag=true and all columns & RPCs pass cleanly', async () => {
  const visited: string[] = [];
  const okRes = await probeWalletSplitReadiness({
    supabaseUrl: 'https://dlswlqfmxmcbqtdzsfjf.supabase.co',
    serviceRoleKey: 'test-service-key',
    walletSplitOperatorEnabled: true,
    fetchImpl: async (url) => {
      const target = String(url);
      visited.push(target);
      if (target.includes('/rpc/rd_pos_get_financial_reconciliation')) {
        return jsonResponse(403, { code: '42501', message: 'Admin access required for financial reconciliation.' });
      }
      if (target.includes('/rpc/')) {
        return jsonResponse(400, { code: '22023', message: 'A valid mutation_id is required.' });
      }
      return jsonResponse(200, []);
    },
  });

  assert.equal(visited.length, 6);
  assert.equal(okRes.operatorFlagEnabled, true);
  assert.equal(okRes.dbVerified, true);
  assert.equal(okRes.supported, true);
  assert.equal(okRes.status, 'READY');
  assert.deepEqual(okRes.checks, { columns: true, rpcs: true });
});

test('probePersistentDeviceSessionReadiness handles 42501 probe pass vs PGRST202 missing migration', async () => {
  const present = await probePersistentDeviceSessionReadiness({
    supabaseUrl: 'https://dlswlqfmxmcbqtdzsfjf.supabase.co',
    serviceRoleKey: 'test-service-key',
    fetchImpl: async () => jsonResponse(403, { code: '42501', message: 'Approved staff or admin account required.' }),
  });
  assert.equal(present.ready, true);
  assert.equal(present.status, 'READY');

  const missing = await probePersistentDeviceSessionReadiness({
    supabaseUrl: 'https://dlswlqfmxmcbqtdzsfjf.supabase.co',
    serviceRoleKey: 'test-service-key',
    fetchImpl: async () => jsonResponse(404, { code: 'PGRST202', message: 'Could not find function' }),
  });
  assert.equal(missing.ready, false);
  assert.equal(missing.status, 'MIGRATION_MISSING');

  const offline = await probePersistentDeviceSessionReadiness({
    supabaseUrl: 'https://dlswlqfmxmcbqtdzsfjf.supabase.co',
    serviceRoleKey: 'test-service-key',
    fetchImpl: async () => {
      throw new Error('connect ECONNREFUSED');
    },
  });
  assert.equal(offline.ready, false);
  assert.equal(offline.status, 'UNREACHABLE');
});

test('SupabaseCapabilitiesProbeService caches within TTL and refreshes on expiry or forceRefresh', async () => {
  let now = 1_000_000;
  let calls = 0;
  const service = new SupabaseCapabilitiesProbeService({
    supabaseUrl: 'https://dlswlqfmxmcbqtdzsfjf.supabase.co',
    serviceRoleKey: 'test-service-key',
    walletSplitOperatorEnabled: false,
    cacheTtlMs: 30_000,
    nowFn: () => now,
    fetchImpl: async () => {
      calls++;
      return jsonResponse(403, { code: '42501', message: 'Approved staff or admin account required.' });
    },
  });

  const first = await service.getSnapshot();
  const second = await service.getSnapshot();
  assert.equal(first.deviceSessions.ready, true);
  assert.equal(second.walletSplit.supported, false);
  assert.equal(calls, 1);

  now += 31_000;
  await service.getSnapshot();
  assert.equal(calls, 2);

  await service.getSnapshot({ forceRefresh: true });
  assert.equal(calls, 3);
});
