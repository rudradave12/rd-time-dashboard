import type {
  HistoryFilterParams,
  HistoryGroupItem,
  HistoryRecord,
  HistorySummary,
  PaginatedHistoryResponse,
} from '@rd-dashboard/shared';
import { getOperatingBusinessDateStr } from './timeFormat.ts';

export const MAX_HISTORY_CHILD_BATCH_SIZE = 100;
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface HistoryDateWindowIst {
  startDate: string | null;
  endDate: string | null;
  startIso: string | null;
  endExclusiveIso: string | null;
}

export interface HistoryBundleResult extends PaginatedHistoryResponse {
  summary: HistorySummary;
}

/**
 * Splits IDs into bounded batches (at most 100 items) so PostgREST GET `.in(...)`
 * filter URLs stay well below proxy/gateway URI length limits.
 */
export function chunkIds<T>(
  ids: readonly T[],
  batchSize = MAX_HISTORY_CHILD_BATCH_SIZE,
): T[][] {
  const safeSize = Math.max(1, Math.min(MAX_HISTORY_CHILD_BATCH_SIZE, Math.floor(batchSize) || MAX_HISTORY_CHILD_BATCH_SIZE));
  const out: T[][] = [];
  for (let i = 0; i < ids.length; i += safeSize) {
    out.push(ids.slice(i, i + safeSize));
  }
  return out;
}

function addDaysToIsoDate(isoDate: string, deltaDays: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return `${utc.getUTCFullYear()}-${String(utc.getUTCMonth() + 1).padStart(2, '0')}-${String(utc.getUTCDate()).padStart(2, '0')}`;
}

function monthBoundsForIsoDate(isoDate: string): { startDate: string; endDate: string } {
  const [y, m] = isoDate.split('-').map(Number);
  const startUtc = new Date(Date.UTC(y, m - 1, 1));
  const endUtc = new Date(Date.UTC(y, m, 0));
  const startDate = `${startUtc.getUTCFullYear()}-${String(startUtc.getUTCMonth() + 1).padStart(2, '0')}-01`;
  const endDate = `${endUtc.getUTCFullYear()}-${String(endUtc.getUTCMonth() + 1).padStart(2, '0')}-${String(endUtc.getUTCDate()).padStart(2, '0')}`;
  return { startDate, endDate };
}

/**
 * Converts an Asia/Kolkata calendar date (`YYYY-MM-DD`) at 00:00:00 IST into its
 * authoritative UTC ISO instant without depending on device/browser local timezone.
 */
export function istDateStartIso(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const utcMidnightMs = Date.UTC(y, m - 1, d);
  return new Date(utcMidnightMs - IST_OFFSET_MS).toISOString();
}

export function resolveHistoryDateWindowIst(
  params: HistoryFilterParams = {},
  nowMs: number = Date.now(),
): HistoryDateWindowIst {
  const todayStr = getOperatingBusinessDateStr(nowMs);
  const rawStart = params.startDate?.trim() || null;
  const rawEnd = params.endDate?.trim() || null;

  if (rawStart && !ISO_DATE_RE.test(rawStart)) {
    throw new Error('Invalid startDate format. Expected YYYY-MM-DD.');
  }
  if (rawEnd && !ISO_DATE_RE.test(rawEnd)) {
    throw new Error('Invalid endDate format. Expected YYYY-MM-DD.');
  }

  let startDate: string | null = null;
  let endDate: string | null = null;

  if (rawStart || rawEnd) {
    startDate = rawStart;
    endDate = rawEnd;
  } else {
    const range = params.dateRange || 'today';
    if (range === 'today') {
      startDate = todayStr;
      endDate = todayStr;
    } else if (range === 'yesterday') {
      const yest = addDaysToIsoDate(todayStr, -1);
      startDate = yest;
      endDate = yest;
    } else if (range === 'last7days') {
      startDate = addDaysToIsoDate(todayStr, -6);
      endDate = todayStr;
    } else if (range === 'thismonth') {
      const bounds = monthBoundsForIsoDate(todayStr);
      startDate = bounds.startDate;
      endDate = bounds.endDate;
    } else if (range === 'custom') {
      startDate = null;
      endDate = null;
    } else {
      startDate = todayStr;
      endDate = todayStr;
    }
  }

  return {
    startDate,
    endDate,
    startIso: startDate ? istDateStartIso(startDate) : null,
    endExclusiveIso: endDate ? istDateStartIso(addDaysToIsoDate(endDate, 1)) : null,
  };
}

export function getBusinessDateForHistoryRecord(
  record: Pick<HistoryRecord, 'completedAt' | 'finalEndTime' | 'actualStartTime' | 'startTime'>,
): string {
  const dateStr = record.completedAt || record.finalEndTime || record.actualStartTime || record.startTime;
  return getOperatingBusinessDateStr(dateStr);
}

export function matchesHistorySearch(
  record: HistoryRecord,
  rawQuery?: string,
  groupName?: string | null,
): boolean {
  const needle = (rawQuery || '').trim().toLowerCase();
  if (!needle) return true;

  if ((record.customerName || '').toLowerCase().includes(needle)) return true;
  if ((record.customerPhone || '').toLowerCase().includes(needle)) return true;
  if ((record.tokenDisplay || '').toLowerCase().includes(needle)) return true;
  if (record.tokenNumber !== undefined && record.tokenNumber !== null) {
    const numStr = String(record.tokenNumber);
    const padded = numStr.padStart(3, '0');
    if (numStr.includes(needle) || padded.includes(needle) || `#${padded}`.includes(needle)) {
      return true;
    }
  }
  if ((record.groupId || '').toLowerCase().includes(needle)) return true;
  if ((groupName || '').toLowerCase().includes(needle)) return true;

  return false;
}

export function sortHistoryRecordsDeterministic(records: readonly HistoryRecord[]): HistoryRecord[] {
  return [...records].sort((left, right) => {
    const leftMs = Date.parse(left.completedAt || '');
    const rightMs = Date.parse(right.completedAt || '');
    if (!Number.isNaN(rightMs) && !Number.isNaN(leftMs) && rightMs !== leftMs) {
      return rightMs - leftMs;
    }
    const cmp = (right.completedAt || '').localeCompare(left.completedAt || '');
    if (cmp !== 0) return cmp;
    return (right.id || '').localeCompare(left.id || '');
  });
}

export function filterHistoryRecords(
  records: readonly HistoryRecord[],
  params: HistoryFilterParams = {},
  nowMs: number = Date.now(),
): HistoryRecord[] {
  const window = resolveHistoryDateWindowIst(params, nowMs);
  const filtered = records.filter((record) => {
    const recordDateStr = getBusinessDateForHistoryRecord(record);
    if (window.startDate && recordDateStr < window.startDate) return false;
    if (window.endDate && recordDateStr > window.endDate) return false;

    if (params.stationId && params.stationId !== 'ALL' && record.stationId !== params.stationId) return false;
    if (params.mode && params.mode !== 'ALL' && record.mode !== params.mode) return false;
    if (params.status && params.status !== 'ALL' && record.status !== params.status) return false;
    return matchesHistorySearch(record, params.customer);
  });

  return sortHistoryRecordsDeterministic(filtered);
}

export function groupHistoryRecords(records: readonly HistoryRecord[]): HistoryGroupItem[] {
  const ordered = sortHistoryRecordsDeterministic(records);
  const groups = new Map<string, HistoryRecord[]>();

  for (const record of ordered) {
    const key = record.groupId || record.id;
    const list = groups.get(key);
    if (list) {
      list.push(record);
    } else {
      groups.set(key, [record]);
    }
  }

  return Array.from(groups.entries())
    .map(([id, groupRecords]): HistoryGroupItem => {
      const sortedChildren = sortHistoryRecordsDeterministic(groupRecords);
      const first = sortedChildren[0];
      return {
        id,
        groupId: first.groupId,
        groupName: first.customerName,
        customerPhone: first.customerPhone,
        date: getBusinessDateForHistoryRecord(first),
        totalSetups: sortedChildren.length,
        totalPlayers: sortedChildren.reduce((sum, record) => sum + record.playerCount, 0),
        status: sortedChildren.some((record) => record.status === 'COMPLETED') ? 'COMPLETED' : 'CANCELLED',
        tokenNumber: first.tokenNumber,
        tokenDisplay: first.tokenDisplay,
        businessDate: first.businessDate,
        completedAt: first.completedAt,
        records: sortedChildren,
      };
    })
    .sort((left, right) => {
      const leftMs = Date.parse(left.completedAt || '');
      const rightMs = Date.parse(right.completedAt || '');
      if (!Number.isNaN(rightMs) && !Number.isNaN(leftMs) && rightMs !== leftMs) {
        return rightMs - leftMs;
      }
      const cmp = (right.completedAt || '').localeCompare(left.completedAt || '');
      if (cmp !== 0) return cmp;
      return (right.id || '').localeCompare(left.id || '');
    });
}

export function computeHistorySummaryFromRecords(records: readonly HistoryRecord[]): HistorySummary {
  let completedCount = 0;
  let cancelledCount = 0;
  for (const record of records) {
    if (record.status === 'COMPLETED') completedCount += 1;
    else if (record.status === 'CANCELLED') cancelledCount += 1;
  }
  return {
    totalSessions: records.length,
    completedCount,
    cancelledCount,
  };
}

export function paginateHistoryGroups(
  filteredRecords: readonly HistoryRecord[],
  params: HistoryFilterParams = {},
): HistoryBundleResult {
  const allGroups = groupHistoryRecords(filteredRecords);
  const page = Math.max(1, Math.floor(params.page || 1));
  const limit = Math.max(1, Math.min(200, Math.floor(params.limit || 10)));
  const total = allGroups.length;
  const offset = (page - 1) * limit;
  const pagedGroups = allGroups.slice(offset, offset + limit);

  return {
    groups: pagedGroups,
    records: pagedGroups.flatMap((group) => group.records),
    total,
    page,
    limit,
    totalPages: Math.max(1, Math.ceil(total / limit)),
    summary: computeHistorySummaryFromRecords(filteredRecords),
  };
}
