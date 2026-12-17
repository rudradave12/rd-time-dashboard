import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getPosPrintJobRecord,
  migratePosPrintJobAfterSync,
  recordPosPrintAttempt,
  shouldAutoPrintPosBill,
  type KeyValueStorageLike,
} from './posPrintJobStore.ts';

function makeMemoryStorage(): KeyValueStorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
  };
}

test('allows auto-print once per unique POS bill and blocks duplicate auto-prints', () => {
  const store = makeMemoryStorage();

  assert.equal(shouldAutoPrintPosBill('bill-1', 'mut-1', store), true);

  const rec = recordPosPrintAttempt(
    {
      billId: 'bill-1',
      billNumber: 'RD-00201',
      mutationId: 'mut-1',
      status: 'PRINTED',
      printedDirect: true,
      isAutoPrint: true,
    },
    store,
  );
  assert.equal(rec.status, 'PRINTED');
  assert.equal(rec.attempts, 1);

  // Subsequent refresh or duplicate submission must NOT auto-print again
  assert.equal(shouldAutoPrintPosBill('bill-1', 'mut-1', store), false);
});

test('records PRINT_PENDING on printer failure and updates to PRINTED on manual retry', () => {
  const store = makeMemoryStorage();

  const failed = recordPosPrintAttempt(
    {
      billId: 'bill-2',
      billNumber: 'RD-00202',
      status: 'PRINT_PENDING',
      printedDirect: false,
      isAutoPrint: true,
      errorMessage: 'Bluetooth printer disconnected',
    },
    store,
  );

  assert.equal(failed.status, 'PRINT_PENDING');
  assert.equal(failed.lastError, 'Bluetooth printer disconnected');
  // Auto-print already attempted so page reload won't spam print popups
  assert.equal(shouldAutoPrintPosBill('bill-2', undefined, store), false);

  const retried = recordPosPrintAttempt(
    {
      billId: 'bill-2',
      billNumber: 'RD-00202',
      status: 'PRINTED',
      printedDirect: true,
      isAutoPrint: false,
    },
    store,
  );
  assert.equal(retried.status, 'PRINTED');
  assert.equal(retried.attempts, 2);
  assert.equal(retried.lastError, null);
});

test('migrating offline print job to confirmed server RD bill prevents duplicate auto-print after sync', () => {
  const store = makeMemoryStorage();

  recordPosPrintAttempt(
    {
      billId: 'offline_mut-99',
      billNumber: 'OFF-MUT99',
      mutationId: 'mut-99',
      status: 'PRINTED',
      printedDirect: true,
      isAutoPrint: true,
    },
    store,
  );

  const migrated = migratePosPrintJobAfterSync(
    'offline_mut-99',
    'uuid-server-99',
    'RD-00999',
    'mut-99',
    store,
  );

  assert.ok(migrated);
  assert.equal(migrated.billId, 'uuid-server-99');
  assert.equal(migrated.billNumber, 'RD-00999');
  assert.equal(getPosPrintJobRecord('uuid-server-99', undefined, store)?.status, 'PRINTED');
  assert.equal(shouldAutoPrintPosBill('uuid-server-99', 'mut-99', store), false);
});
