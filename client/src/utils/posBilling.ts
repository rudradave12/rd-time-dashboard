export interface PosRate {
  stationId: string;
  label: string;
  category: string;
  maxPlayers: number;
  hourlyRates: Record<number, number>;
  extensionRates: Record<number, number>;
}

export const POS_RATES: PosRate[] = [
  ...['A', 'B', 'C'].map((label) => ({ stationId: `32-${label}`, label: `32-inch PS4 ${label}`, category: '32-inch PS4', maxPlayers: 1, hourlyRates: { 1: 100 }, extensionRates: { 1: 50 } })),
  ...['A', 'B'].map((label) => ({ stationId: `50-PS5-${label}`, label: `50-inch PS5 ${label}`, category: '50-inch PS5', maxPlayers: 2, hourlyRates: { 1: 130, 2: 220 }, extensionRates: { 1: 70, 2: 120 } })),
  { stationId: '50-PS4-C', label: '50-inch PS4 C', category: '50-inch PS4', maxPlayers: 2, hourlyRates: { 1: 120, 2: 200 }, extensionRates: { 1: 60, 2: 100 } },
  ...['A', 'B'].map((label) => ({ stationId: `65-PS5-${label}`, label: `65-inch PS5 ${label}`, category: '65-inch PS5', maxPlayers: 4, hourlyRates: { 1: 200, 2: 250, 3: 300, 4: 400 }, extensionRates: { 1: 100, 2: 130, 3: 150, 4: 200 } })),
  ...['01', '02'].map((label) => ({ stationId: `PRO-PC-${label}`, label: `Pro PC ${label}`, category: 'Pro PC', maxPlayers: 1, hourlyRates: { 1: 130 }, extensionRates: { 1: 70 } })),
  ...['01', '02', '03', '04', '05', '06'].map((label) => ({ stationId: `PC-${label}`, label: `Regular PC ${label}`, category: 'Regular PC', maxPlayers: 1, hourlyRates: { 1: 100 }, extensionRates: { 1: 50 } })),
];

export interface PosPaymentSplit {
  cash: number;
  upi: number;
  total: number;
  isSettled: boolean;
}

export function calculatePosPayment(total: number, cashInput: number): PosPaymentSplit {
  const safeTotal = Math.max(0, Math.round(total));
  const cash = Math.min(safeTotal, Math.max(0, Math.round(cashInput || 0)));
  return { cash, upi: safeTotal - cash, total: safeTotal, isSettled: cash <= safeTotal };
}

export function calculatePosTimes(startIso: string, bookedMinutes: number, bonusMinutes = 10) {
  const start = new Date(startIso);
  if (!Number.isFinite(start.getTime())) throw new Error('Invalid session start time');
  const bookedEnd = new Date(start.getTime() + Math.max(0, bookedMinutes) * 60_000);
  const bonusWarning = new Date(bookedEnd.getTime() + Math.max(0, bonusMinutes - 5) * 60_000);
  const hardClose = new Date(bookedEnd.getTime() + Math.max(0, bonusMinutes) * 60_000);
  return { bookedEndIso: bookedEnd.toISOString(), bonusWarningIso: bonusWarning.toISOString(), hardCloseIso: hardClose.toISOString() };
}

export function calculatePosLineAmount(hourlyRate: number, extensionRate: number, initialHours: number, extensions: number) {
  return Math.max(0, hourlyRate) * Math.max(0, initialHours) + Math.max(0, extensionRate) * Math.max(0, extensions);
}
