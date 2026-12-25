export type PosPrintJobStatus = 'PRINTED' | 'PRINT_PENDING' | 'PRINT_FAILED';

export interface PosPrintJobRecord {
  readonly billId: string;
  readonly billNumber: string;
  readonly mutationId?: string;
  readonly status: PosPrintJobStatus;
  readonly autoPrintAttempted: boolean;
  readonly attempts: number;
  readonly printedDirect: boolean;
  readonly lastAttemptAtIso: string;
  readonly lastPrintedAtIso: string | null;
  readonly lastError: string | null;
}

export interface KeyValueStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const STORAGE_KEY = 'rd_pos_print_jobs_v1';
const MAX_STORED_JOBS = 250;

const inMemoryMap = new Map<string, string>();
const fallbackStorage: KeyValueStorageLike = {
  getItem: (key) => inMemoryMap.get(key) ?? null,
  setItem: (key, value) => {
    inMemoryMap.set(key, value);
  },
};

function resolveStorage(override?: KeyValueStorageLike): KeyValueStorageLike {
  if (override) return override;
  if (typeof window !== 'undefined' && window.localStorage) {
    return window.localStorage;
  }
  return fallbackStorage;
}

function readAllJobs(storage?: KeyValueStorageLike): Record<string, PosPrintJobRecord> {
  const store = resolveStorage(storage);
  try {
    const raw = store.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Record<string, PosPrintJobRecord>;
  } catch {
    return {};
  }
}

function writeAllJobs(
  jobs: Record<string, PosPrintJobRecord>,
  storage?: KeyValueStorageLike,
): void {
  const store = resolveStorage(storage);
  const entries = Object.entries(jobs);
  let trimmed = jobs;
  if (entries.length > MAX_STORED_JOBS) {
    entries.sort((a, b) => b[1].lastAttemptAtIso.localeCompare(a[1].lastAttemptAtIso));
    trimmed = Object.fromEntries(entries.slice(0, MAX_STORED_JOBS));
  }
  try {
    store.setItem(STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // Ignore storage quota issues safely
  }
}

export function getPosPrintJobRecord(
  billId: string,
  mutationId?: string,
  storage?: KeyValueStorageLike,
): PosPrintJobRecord | null {
  const jobs = readAllJobs(storage);
  if (jobs[billId]) return jobs[billId];
  if (mutationId) {
    for (const job of Object.values(jobs)) {
      if (job.mutationId && job.mutationId === mutationId) {
        return job;
      }
    }
  }
  return null;
}

export function getAllPosPrintJobs(
  storage?: KeyValueStorageLike,
): Record<string, PosPrintJobRecord> {
  return readAllJobs(storage);
}

/**
 * Returns true ONLY if automatic printing has never been attempted/completed for
 * this billId or its originating offline mutationId. Prevents duplicate prints on
 * refresh, repeated clicks, or background offline-sync reconciliation.
 */
export function shouldAutoPrintPosBill(
  billId: string,
  mutationId?: string,
  storage?: KeyValueStorageLike,
): boolean {
  const existing = getPosPrintJobRecord(billId, mutationId, storage);
  if (!existing) return true;
  if (existing.status === 'PRINTED' || existing.autoPrintAttempted) {
    return false;
  }
  return true;
}

export function recordPosPrintAttempt(
  params: {
    readonly billId: string;
    readonly billNumber: string;
    readonly mutationId?: string;
    readonly status: PosPrintJobStatus;
    readonly printedDirect: boolean;
    readonly isAutoPrint: boolean;
    readonly errorMessage?: string | null;
    readonly nowIso?: string;
  },
  storage?: KeyValueStorageLike,
): PosPrintJobRecord {
  const jobs = readAllJobs(storage);
  const prev = getPosPrintJobRecord(params.billId, params.mutationId, storage);
  const nowIso = params.nowIso ?? new Date().toISOString();

  const next: PosPrintJobRecord = {
    billId: params.billId,
    billNumber: params.billNumber,
    mutationId: params.mutationId ?? prev?.mutationId,
    status: params.status,
    autoPrintAttempted: Boolean(prev?.autoPrintAttempted || params.isAutoPrint),
    attempts: (prev?.attempts ?? 0) + 1,
    printedDirect: params.printedDirect || Boolean(prev?.printedDirect && params.status === 'PRINTED'),
    lastAttemptAtIso: nowIso,
    lastPrintedAtIso:
      params.status === 'PRINTED' ? nowIso : (prev?.lastPrintedAtIso ?? null),
    lastError: params.status === 'PRINTED' ? null : (params.errorMessage ?? null),
  };

  jobs[params.billId] = next;
  writeAllJobs(jobs, storage);
  return next;
}

/**
 * When a locally saved offline bill reconciles with the server and receives its
 * confirmed UUID and RD-xxxxx bill number, migrate its print-job record so the
 * bill is never auto-printed a second time and its PRINTED/PRINT_PENDING badge persists.
 */
export function migratePosPrintJobAfterSync(
  offlineBillId: string,
  confirmedBillId: string,
  confirmedBillNumber: string,
  mutationId?: string,
  storage?: KeyValueStorageLike,
): PosPrintJobRecord | null {
  const jobs = readAllJobs(storage);
  const source = jobs[offlineBillId] ?? getPosPrintJobRecord(offlineBillId, mutationId, storage);
  if (!source) return null;

  const migrated: PosPrintJobRecord = {
    ...source,
    billId: confirmedBillId,
    billNumber: confirmedBillNumber,
    mutationId: mutationId ?? source.mutationId,
  };

  delete jobs[offlineBillId];
  jobs[confirmedBillId] = migrated;
  writeAllJobs(jobs, storage);
  return migrated;
}

/**
 * Removes any pending/recorded print job associated with a permanently deleted POS bill
 * (matching by billId, originating mutationId, or billNumber) so no stale receipt job remains.
 */
export function removePosPrintJob(
  billId: string,
  mutationId?: string,
  billNumber?: string,
  storage?: KeyValueStorageLike,
): boolean {
  const jobs = readAllJobs(storage);
  let removed = false;
  const normalizedNumber = billNumber?.trim().toUpperCase();

  for (const [key, job] of Object.entries(jobs)) {
    const matchesId = key === billId || job.billId === billId;
    const matchesMutation = Boolean(mutationId && job.mutationId === mutationId);
    const matchesNumber = Boolean(
      normalizedNumber && job.billNumber.trim().toUpperCase() === normalizedNumber,
    );
    if (matchesId || matchesMutation || matchesNumber) {
      delete jobs[key];
      removed = true;
    }
  }

  if (removed) {
    writeAllJobs(jobs, storage);
  }
  return removed;
}

