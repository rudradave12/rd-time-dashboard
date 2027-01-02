export const STAFF_OPERATIONAL_MODE_KEYS = [
  'fixedTimer',
  'openTimer',
  'advancedBooking',
  'nextAvailable',
  'posBills',
] as const;

export type StaffOperationalModeKey = (typeof STAFF_OPERATIONAL_MODE_KEYS)[number];

export const STAFF_OPERATIONAL_PAGE_KEYS = [
  'operationsBoard',
  'livePage',
  'printSettings',
] as const;

export type StaffOperationalPageKey = (typeof STAFF_OPERATIONAL_PAGE_KEYS)[number];

export type StaffAccountRole = 'admin' | 'staff';

export interface StaffAccessPermissions {
  readonly allowedModes: readonly StaffOperationalModeKey[];
  readonly allowedPages: readonly StaffOperationalPageKey[];
}

export const DEFAULT_NEW_STAFF_PERMISSIONS: StaffAccessPermissions = {
  allowedModes: ['fixedTimer'],
  allowedPages: ['livePage'],
};

export const FULL_ADMIN_STAFF_PERMISSIONS: StaffAccessPermissions = {
  allowedModes: [...STAFF_OPERATIONAL_MODE_KEYS],
  allowedPages: [...STAFF_OPERATIONAL_PAGE_KEYS],
};

export const EMPTY_STAFF_PERMISSIONS: StaffAccessPermissions = {
  allowedModes: [],
  allowedPages: [],
};

export interface StaffOperationalModeCatalogItem {
  readonly key: StaffOperationalModeKey;
  readonly label: string;
  readonly codeLabel: string;
  readonly description: string;
}

export interface StaffOperationalPageCatalogItem {
  readonly key: StaffOperationalPageKey;
  readonly label: string;
  readonly description: string;
}

export interface StaffRestrictedAreaCatalogItem {
  readonly label: string;
  readonly description: string;
}

export const STAFF_OPERATIONAL_MODE_CATALOG: readonly StaffOperationalModeCatalogItem[] = [
  {
    key: 'fixedTimer',
    label: 'Fixed Timer',
    codeLabel: 'fixedTimer',
    description: 'Start and manage fixed-duration gaming sessions, pause/resume, transfer, extend, add session food, and end active fixed sessions.',
  },
  {
    key: 'openTimer',
    label: 'Open Timer',
    codeLabel: 'openTimer',
    description: 'Start and manage continuous open-timer gaming sessions until ended at the desk.',
  },
  {
    key: 'advancedBooking',
    label: 'Advanced Booking',
    codeLabel: 'advancedBooking',
    description: 'Create, inspect, modify, start, reschedule, and cancel active or upcoming advance reservations without Admin conflict overrides.',
  },
  {
    key: 'nextAvailable',
    label: 'Next Available Mode',
    codeLabel: 'nextAvailable',
    description: 'Inspect upcoming station release times and match waiting customers to the earliest free setups.',
  },
  {
    key: 'posBills',
    label: 'POS Bills',
    codeLabel: 'posBills',
    description: 'Walk-in counter billing (setup time and food) with Cash or UPI payment only. Excludes POS All Bills, collections, financials, due bills, and Digital Wallet.',
  },
];

export const STAFF_OPERATIONAL_PAGE_CATALOG: readonly StaffOperationalPageCatalogItem[] = [
  {
    key: 'operationsBoard',
    label: 'Operations Board',
    description: 'Full-day visual timeline grid across all setups with live and scheduled floor blocks.',
  },
  {
    key: 'livePage',
    label: 'Live page',
    description: 'Real-time floor readiness matrix showing busy, ready, and available gaming stations.',
  },
  {
    key: 'printSettings',
    label: 'Print Settings',
    description: 'Configure Bluetooth/USB thermal printer connection, paper size, and run test prints.',
  },
];

export const STAFF_RESTRICTED_AREA_CATALOG: readonly StaffRestrictedAreaCatalogItem[] = [
  {
    label: 'POS Total Collections & Financial Accounts',
    description: 'Daily collections, revenue totals, Cash/UPI breakdowns, and financial exports.',
  },
  {
    label: 'POS All Bills & Bill Collections',
    description: 'Historical POS bill register, bill corrections, voids/deletions, and due receivable collections.',
  },
  {
    label: 'Session History & Past Records',
    description: 'Completed or cancelled sessions history, archived customer visits, and past session receipts.',
  },
  {
    label: 'Digital Wallet & Member Accounts',
    description: 'Member directory, wallet balances, top-ups, manual debits, expiries, and member bill linking.',
  },
  {
    label: 'Food Menu, Setup Pricing & Business Analytics',
    description: 'Menu item pricing configuration, setup rate tiers, and cross-venue analytics dashboards.',
  },
  {
    label: 'TV Display, Admin Conflict Overrides & Staff Access',
    description: 'Public reception display settings, Admin conflict dismissal/overrides, and account provisioning.',
  },
];

export interface StaffAccessProfile {
  readonly firebaseUid: string;
  readonly role: StaffAccountRole;
  readonly isAdmin: boolean;
  readonly displayName: string | null;
  readonly email: string | null;
  readonly allowedModes: readonly StaffOperationalModeKey[];
  readonly allowedPages: readonly StaffOperationalPageKey[];
  readonly updatedAtIso?: string | null;
  readonly globalDeploymentGeneration: number;
  readonly globalMinAuthTimeEpoch: number;
}

export interface ManagedStaffAccountRecord {
  readonly firebaseUid: string;
  readonly accountRole: StaffAccountRole;
  readonly active: boolean;
  readonly displayName: string | null;
  readonly email: string | null;
  readonly notes: string | null;
  readonly allowedModes: readonly StaffOperationalModeKey[];
  readonly allowedPages: readonly StaffOperationalPageKey[];
  readonly createdAtIso: string;
  readonly updatedAtIso: string;
  readonly updatedBy: string | null;
  readonly activeSessionDeviceLabel: string | null;
  readonly activeSessionLastActiveAtIso: string | null;
  readonly activeSessionExpiresAtIso: string | null;
}

export interface DeploymentSessionStateSnapshot {
  readonly generation: number;
  readonly minAuthTimeEpoch: number;
  readonly lastReleaseId: string | null;
  readonly invalidatedAtIso: string | null;
}
