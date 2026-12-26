import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isDynamicImportError,
  loadWithRetry,
  type DynamicImportStorage,
} from './lazyWithRetry.ts';

function createMemoryStorage(initial: Record<string, string> = {}): DynamicImportStorage {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem(key) {
      return map.get(key) ?? null;
    },
    setItem(key, value) {
      map.set(key, value);
    },
  };
}

test('isDynamicImportError identifies dynamic module and chunk load failures accurately', () => {
  assert.equal(
    isDynamicImportError(
      new TypeError(
        'Failed to fetch dynamically imported module: https://example.run.app/src/components/views/SettingsView.tsx',
      ),
    ),
    true,
  );
  assert.equal(isDynamicImportError(new Error('Importing a module script failed.')), true);
  assert.equal(isDynamicImportError(new Error('Loading chunk 42 failed.')), true);
  assert.equal(isDynamicImportError(new Error('Cannot read properties of undefined')), false);
  assert.equal(isDynamicImportError(null), false);
});

test('loadWithRetry recovers cleanly after transient dynamic import failures without reloading', async () => {
  let attempts = 0;
  let reloadCalled = false;
  const delays: number[] = [];

  const result = await loadWithRetry(
    async () => {
      attempts += 1;
      if (attempts < 3) {
        throw new TypeError(
          'Failed to fetch dynamically imported module: https://example.run.app/src/components/views/SettingsView.tsx',
        );
      }
      return { default: 'SettingsViewComponent' };
    },
    {
      maxRetries: 2,
      retryDelayMs: 100,
      storage: createMemoryStorage(),
      reloadFn: () => {
        reloadCalled = true;
      },
      sleepFn: async (ms) => {
        delays.push(ms);
      },
    },
  );

  assert.deepEqual(result, { default: 'SettingsViewComponent' });
  assert.equal(attempts, 3);
  assert.deepEqual(delays, [100, 200]);
  assert.equal(reloadCalled, false);
});

test('loadWithRetry does not retry non-chunk runtime errors', async () => {
  let attempts = 0;
  let reloadCalled = false;

  await assert.rejects(
    () =>
      loadWithRetry(
        async () => {
          attempts += 1;
          throw new ReferenceError('Unexpected runtime bug inside module');
        },
        {
          maxRetries: 2,
          storage: createMemoryStorage(),
          reloadFn: () => {
            reloadCalled = true;
          },
          sleepFn: async () => {},
        },
      ),
    /Unexpected runtime bug inside module/,
  );

  assert.equal(attempts, 1);
  assert.equal(reloadCalled, false);
});

test('loadWithRetry triggers a single reload after retries exhaust and prevents reload loops within cooldown', async () => {
  const storage = createMemoryStorage();
  let reloads = 0;
  let now = 1_000_000;

  const failingImporter = async () => {
    throw new TypeError(
      'Failed to fetch dynamically imported module: https://example.run.app/src/components/views/SettingsView.tsx',
    );
  };

  // First exhaustion triggers one reload and records timestamp
  await assert.rejects(() =>
    loadWithRetry(failingImporter, {
      maxRetries: 1,
      retryDelayMs: 10,
      nowFn: () => now,
      storage,
      reloadFn: () => {
        reloads += 1;
      },
      sleepFn: async () => {},
    }),
  );
  assert.equal(reloads, 1);
  assert.equal(storage.getItem('rd_chunk_reload_at'), '1000000');

  // Within 15s cooldown, reload is suppressed cleanly to prevent infinite loops
  now += 5_000;
  await assert.rejects(() =>
    loadWithRetry(failingImporter, {
      maxRetries: 1,
      retryDelayMs: 10,
      nowFn: () => now,
      storage,
      reloadFn: () => {
        reloads += 1;
      },
      sleepFn: async () => {},
    }),
  );
  assert.equal(reloads, 1);

  // After cooldown passes, a fresh reload is allowed again
  now += 20_000;
  await assert.rejects(() =>
    loadWithRetry(failingImporter, {
      maxRetries: 1,
      retryDelayMs: 10,
      nowFn: () => now,
      storage,
      reloadFn: () => {
        reloads += 1;
      },
      sleepFn: async () => {},
    }),
  );
  assert.equal(reloads, 2);
});
