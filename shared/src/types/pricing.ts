export interface SetupTypeOption {
  id: string;
  title: string;
  platform: 'PS4' | 'PS5' | 'PC';
  displaySize: string;
  allowedPlayerCounts: number[];
}

export interface PricingRule {
  id: string;
  setupTypeId: string;
  playerCount: number;
  hourlyRate: number;
  publicName?: string;
}

export interface DurationOption {
  minutes: number;
  label: string;
}

export interface PhysicalStationInfo {
  id: string;
  setupTypeId: string;
  name: string;
  label: string;
  type: string;
  category: '32_ps4' | '50_ps5' | '50_ps4' | '65_ps5' | 'pc';
  tier?: 'REG' | 'PRO';
  status: 'available' | 'active' | 'maintenance';
  hourlyRate: number;
  setupTitle?: string;
  displaySize?: string;
  platform?: string;
  allowedPlayerCounts?: number[];
}

// Standard duration options (30m to 5h in 30m increments)
export const DURATION_OPTIONS: DurationOption[] = [
  { minutes: 30,  label: '30 MIN' },
  { minutes: 60,  label: '1 HOUR' },
  { minutes: 90,  label: '1 HOUR 30 MIN' },
  { minutes: 120, label: '2 HOURS' },
  { minutes: 150, label: '2 HOURS 30 MIN' },
  { minutes: 180, label: '3 HOURS' },
  { minutes: 210, label: '3 HOURS 30 MIN' },
  { minutes: 240, label: '4 HOURS' },
  { minutes: 270, label: '4 HOURS 30 MIN' },
  { minutes: 300, label: '5 HOURS' },
];

export const INITIAL_DURATION_OPTIONS = DURATION_OPTIONS;
export const ALLOWED_DURATION_MINUTES = [30, 60, 90, 120, 150, 180, 210, 240, 270, 300] as const;

// Separate session extension options
export const EXTENSION_DURATION_OPTIONS: DurationOption[] = [
  { minutes: 30, label: '+30 Min' },
  { minutes: 60, label: '+1 Hour' },
  { minutes: 90, label: '+1.5 Hours' },
];

export const SETUP_TYPES: SetupTypeOption[] = [
  {
    id: 'tv32_ps4',
    title: '32" TV • PS4',
    platform: 'PS4',
    displaySize: '32"',
    allowedPlayerCounts: [1], // STRICTLY 1 PLAYER MAXIMUM
  },
  {
    id: 'tv50_ps5',
    title: '50" TV • PS5',
    platform: 'PS5',
    displaySize: '50"',
    allowedPlayerCounts: [1, 2], // MAXIMUM 2 PLAYERS
  },
  {
    id: 'tv50_ps4',
    title: '50" TV • PS4',
    platform: 'PS4',
    displaySize: '50"',
    allowedPlayerCounts: [1, 2], // MAXIMUM 2 PLAYERS
  },
  {
    id: 'tv65_ps5',
    title: '65" TV • PS5',
    platform: 'PS5',
    displaySize: '65"',
    allowedPlayerCounts: [1, 2, 3, 4], // MAXIMUM 4 PLAYERS
  },
  {
    id: 'pc_reg',
    title: 'Computer • REG',
    platform: 'PC',
    displaySize: 'Monitor',
    allowedPlayerCounts: [1], // MAXIMUM 1 PLAYER
  },
  {
    id: 'pc_pro',
    title: 'Computer • PRO',
    platform: 'PC',
    displaySize: 'Monitor',
    allowedPlayerCounts: [1], // MAXIMUM 1 PLAYER
  },
];

export const INITIAL_PRICING_RULES: PricingRule[] = [
  { id: 'p_32_ps4_1', setupTypeId: 'tv32_ps4', playerCount: 1, hourlyRate: 100 },
  { id: 'p_50_ps5_1', setupTypeId: 'tv50_ps5', playerCount: 1, hourlyRate: 130 },
  { id: 'p_50_ps5_2', setupTypeId: 'tv50_ps5', playerCount: 2, hourlyRate: 220 },
  { id: 'p_50_ps4_1', setupTypeId: 'tv50_ps4', playerCount: 1, hourlyRate: 120 },
  { id: 'p_50_ps4_2', setupTypeId: 'tv50_ps4', playerCount: 2, hourlyRate: 200 },
  { id: 'p_65_ps5_1', setupTypeId: 'tv65_ps5', playerCount: 1, hourlyRate: 200 },
  { id: 'p_65_ps5_2', setupTypeId: 'tv65_ps5', playerCount: 2, hourlyRate: 250 },
  { id: 'p_65_ps5_3', setupTypeId: 'tv65_ps5', playerCount: 3, hourlyRate: 300 },
  { id: 'p_65_ps5_4', setupTypeId: 'tv65_ps5', playerCount: 4, hourlyRate: 400 },
  { id: 'p_pc_reg_1', setupTypeId: 'pc_reg', playerCount: 1, hourlyRate: 100 },
  { id: 'p_pc_pro_1', setupTypeId: 'pc_pro', playerCount: 1, hourlyRate: 130 },
];

export const INITIAL_STATIONS: PhysicalStationInfo[] = [
  { id: '32-ps4-a', setupTypeId: 'tv32_ps4', name: '32 A PS4', label: 'A', type: '32" TV • PS4', category: '32_ps4', status: 'available', hourlyRate: 100, allowedPlayerCounts: [1] },
  { id: '32-ps4-b', setupTypeId: 'tv32_ps4', name: '32 B PS4', label: 'B', type: '32" TV • PS4', category: '32_ps4', status: 'available', hourlyRate: 100, allowedPlayerCounts: [1] },
  { id: '32-ps4-c', setupTypeId: 'tv32_ps4', name: '32 C PS4', label: 'C', type: '32" TV • PS4', category: '32_ps4', status: 'available', hourlyRate: 100, allowedPlayerCounts: [1] },
  { id: '50-ps5-a', setupTypeId: 'tv50_ps5', name: '50 A PS5', label: 'A', type: '50" TV • PS5', category: '50_ps5', status: 'available', hourlyRate: 130, allowedPlayerCounts: [1, 2] },
  { id: '50-ps5-b', setupTypeId: 'tv50_ps5', name: '50 B PS5', label: 'B', type: '50" TV • PS5', category: '50_ps5', status: 'available', hourlyRate: 130, allowedPlayerCounts: [1, 2] },
  { id: '32-ps4-d', setupTypeId: 'tv50_ps4', name: '50 C PS4', label: 'C', type: '50" TV • PS4', category: '50_ps4', status: 'available', hourlyRate: 120, allowedPlayerCounts: [1, 2] },
  { id: '65-ps5-a', setupTypeId: 'tv65_ps5', name: '65 A PS5', label: 'A', type: '65" TV • PS5', category: '65_ps5', status: 'available', hourlyRate: 200, allowedPlayerCounts: [1, 2, 3, 4] },
  { id: '65-ps5-b', setupTypeId: 'tv65_ps5', name: '65 B PS5', label: 'B', type: '65" TV • PS5', category: '65_ps5', status: 'available', hourlyRate: 200, allowedPlayerCounts: [1, 2, 3, 4] },
  { id: 'pc-01', setupTypeId: 'pc_pro', name: 'PRO PC 01', label: '01', type: 'Computer • PRO', category: 'pc', tier: 'PRO', status: 'available', hourlyRate: 130, allowedPlayerCounts: [1] },
  { id: 'pc-02', setupTypeId: 'pc_pro', name: 'PRO PC 02', label: '02', type: 'Computer • PRO', category: 'pc', tier: 'PRO', status: 'available', hourlyRate: 130, allowedPlayerCounts: [1] },
  { id: 'pc-03', setupTypeId: 'pc_reg', name: 'PC 03', label: '03', type: 'Computer • REG', category: 'pc', tier: 'REG', status: 'available', hourlyRate: 100, allowedPlayerCounts: [1] },
  { id: 'pc-04', setupTypeId: 'pc_reg', name: 'PC 04', label: '04', type: 'Computer • REG', category: 'pc', tier: 'REG', status: 'available', hourlyRate: 100, allowedPlayerCounts: [1] },
  { id: 'pc-05', setupTypeId: 'pc_reg', name: 'PC 05', label: '05', type: 'Computer • REG', category: 'pc', tier: 'REG', status: 'available', hourlyRate: 100, allowedPlayerCounts: [1] },
  { id: 'pc-06', setupTypeId: 'pc_reg', name: 'PC 06', label: '06', type: 'Computer • REG', category: 'pc', tier: 'REG', status: 'available', hourlyRate: 100, allowedPlayerCounts: [1] },
  { id: 'pc-07', setupTypeId: 'pc_reg', name: 'PC 07', label: '07', type: 'Computer • REG', category: 'pc', tier: 'REG', status: 'available', hourlyRate: 100, allowedPlayerCounts: [1] },
  { id: 'pc-08', setupTypeId: 'pc_reg', name: 'PC 08', label: '08', type: 'Computer • REG', category: 'pc', tier: 'REG', status: 'available', hourlyRate: 100, allowedPlayerCounts: [1] },
];

export interface PublicSetupDef {
  id: string;
  name: string;
  category: '32_ps4' | '50_ps5' | '50_ps4' | '65_ps5' | 'pc';
  platform: 'PS4' | 'PS5' | 'PC';
  maxPlayers: number;
}

export const EXACT_16_PUBLIC_SETUPS: PublicSetupDef[] = [
  { id: '32-ps4-a', name: '32 A PS4', category: '32_ps4', platform: 'PS4', maxPlayers: 1 },
  { id: '32-ps4-b', name: '32 B PS4', category: '32_ps4', platform: 'PS4', maxPlayers: 1 },
  { id: '32-ps4-c', name: '32 C PS4', category: '32_ps4', platform: 'PS4', maxPlayers: 1 },
  { id: '50-ps5-a', name: '50 A PS5', category: '50_ps5', platform: 'PS5', maxPlayers: 2 },
  { id: '50-ps5-b', name: '50 B PS5', category: '50_ps5', platform: 'PS5', maxPlayers: 2 },
  { id: '32-ps4-d', name: '50 C PS4', category: '50_ps4', platform: 'PS4', maxPlayers: 2 },
  { id: '65-ps5-a', name: '65 A PS5', category: '65_ps5', platform: 'PS5', maxPlayers: 4 },
  { id: '65-ps5-b', name: '65 B PS5', category: '65_ps5', platform: 'PS5', maxPlayers: 4 },
  { id: 'pc-01', name: 'PRO PC 01', category: 'pc', platform: 'PC', maxPlayers: 1 },
  { id: 'pc-02', name: 'PRO PC 02', category: 'pc', platform: 'PC', maxPlayers: 1 },
  { id: 'pc-03', name: 'PC 03', category: 'pc', platform: 'PC', maxPlayers: 1 },
  { id: 'pc-04', name: 'PC 04', category: 'pc', platform: 'PC', maxPlayers: 1 },
  { id: 'pc-05', name: 'PC 05', category: 'pc', platform: 'PC', maxPlayers: 1 },
  { id: 'pc-06', name: 'PC 06', category: 'pc', platform: 'PC', maxPlayers: 1 },
  { id: 'pc-07', name: 'PC 07', category: 'pc', platform: 'PC', maxPlayers: 1 },
  { id: 'pc-08', name: 'PC 08', category: 'pc', platform: 'PC', maxPlayers: 1 },
];

export const PUBLIC_SETUP_NAME_MAP: Record<string, string> = {
  '32-ps4-a': '32 A PS4',
  '32-ps4-b': '32 B PS4',
  '32-ps4-c': '32 C PS4',
  '50-ps5-a': '50 A PS5',
  '50-ps5-b': '50 B PS5',
  '32-ps4-d': '50 C PS4',
  '65-ps5-a': '65 A PS5',
  '65-ps5-b': '65 B PS5',
  'pc-01': 'PRO PC 01',
  'pc-02': 'PRO PC 02',
  'pc-03': 'PC 03',
  'pc-04': 'PC 04',
  'pc-05': 'PC 05',
  'pc-06': 'PC 06',
  'pc-07': 'PC 07',
  'pc-08': 'PC 08',
};

export function getPublicSetupName(stationId: string, fallbackName?: string): string {
  if (PUBLIC_SETUP_NAME_MAP[stationId]) {
    return PUBLIC_SETUP_NAME_MAP[stationId];
  }
  return fallbackName || stationId;
}

