/**
 * RD Time Dashboard — Phase 0: Complete 25-Screen Inventory & Preservation Map
 * Source of truth: `phase_0_screen_inventory_preservation_map.md`
 */

export type ScreenType =
  | 'Onboarding / Auth'
  | 'Destination'
  | 'Task Flow'
  | 'Detail'
  | 'Destination / Detail'
  | 'Modal / Task Flow'
  | 'Detail / Board';

export type PrototypeScreenStatus = 'awaiting-html' | 'in-review' | 'approved';

export interface Phase0ScreenEntry {
  readonly id: number;
  readonly name: string;
  readonly route: string;
  readonly type: ScreenType;
  readonly primaryReference: string;
  readonly purpose: string;
  readonly status: PrototypeScreenStatus;
}

export const PHASE_0_SCREEN_INVENTORY: readonly Phase0ScreenEntry[] = [
  { id: 1, name: 'Login & Pre-Login Welcome', route: 'auth/welcome, auth/login', type: 'Onboarding / Auth', primaryReference: '092131, 091926', purpose: 'Brand welcome & Firebase staff authentication.', status: 'in-review' },
  { id: 2, name: 'Mobile Main Dashboard', route: 'dashboard', type: 'Destination', primaryReference: '084856 (mid), 011752 (left)', purpose: 'Shift KPIs, live active sessions sheet, quick session start, bottom nav.', status: 'awaiting-html' },
  { id: 3, name: 'Live Availability', route: 'availability', type: 'Destination', primaryReference: '084856 (left), 003046', purpose: 'Real-time station occupancy, free/occupied/reserved status by zone.', status: 'awaiting-html' },
  { id: 4, name: 'Active Sessions', route: 'sessions', type: 'Destination', primaryReference: '011752 (mid)', purpose: 'Filterable list of all running/paused sessions with progress & quick actions.', status: 'awaiting-html' },
  { id: 5, name: 'Individual Running Timer', route: 'sessions/:id/timer', type: 'Task Flow', primaryReference: '084856 (right), 012010', purpose: 'Full-screen radial timer (Fixed) or waveform timer (Open) with extend/pause/stop.', status: 'awaiting-html' },
  { id: 6, name: 'Individual Session Details', route: 'sessions/:id', type: 'Detail', primaryReference: '011752 (right)', purpose: 'Station, players, elapsed/remaining time, attached food orders, billing preview.', status: 'awaiting-html' },
  { id: 7, name: 'Fixed Duration Selection', route: 'sessions/new/fixed', type: 'Task Flow', primaryReference: '084856, 012541', purpose: 'Preset/custom duration picker, player count, rate calculation.', status: 'awaiting-html' },
  { id: 8, name: 'Open Timer Selection', route: 'sessions/new/open', type: 'Task Flow', primaryReference: '012010, 012541', purpose: 'Open-ended timer configuration, per-hour/minute rate rules.', status: 'awaiting-html' },
  { id: 9, name: 'Advanced Booking', route: 'bookings/new', type: 'Task Flow', primaryReference: '084856 (left)', purpose: 'Future date/time slot reservation, customer details, conflict check.', status: 'awaiting-html' },
  { id: 10, name: 'Availability Booking', route: 'bookings/availability', type: 'Task Flow', primaryReference: '084856 (left), 003046', purpose: 'Slot-based booking directly from live availability grid.', status: 'awaiting-html' },
  { id: 11, name: 'Gaming Setup Selection', route: 'setups', type: 'Task Flow', primaryReference: '003046', purpose: 'PS5 / PC / VR / Pool table selection with player capacity & hourly rate.', status: 'awaiting-html' },
  { id: 12, name: 'Food Selection & Item Details', route: 'food, food/:id', type: 'Destination / Detail', primaryReference: '085554 (left & mid)', purpose: 'Categorized menu, search, item detail sheet with add-ons & prep time.', status: 'awaiting-html' },
  { id: 13, name: 'Food Cart & Order Summary', route: 'food/cart', type: 'Task Flow', primaryReference: '085554 (right)', purpose: 'Station assignment, qty controls, tax/subtotal, send to kitchen/session.', status: 'awaiting-html' },
  { id: 14, name: 'Session Payment & Billing', route: 'sessions/:id/billing', type: 'Task Flow', primaryReference: '013911, 012541', purpose: 'Combined gaming time + food bill, split/discount, payment method & print.', status: 'awaiting-html' },
  { id: 15, name: 'POS Food Catalogue', route: 'pos/catalogue', type: 'Destination', primaryReference: '085554 (left)', purpose: 'Walk-in counter POS food & beverage quick-tap grid.', status: 'awaiting-html' },
  { id: 16, name: 'POS Cart & Checkout', route: 'pos/checkout', type: 'Task Flow', primaryReference: '085554 (right), 012541', purpose: 'Walk-in POS checkout, numeric tender keypad, receipt print.', status: 'awaiting-html' },
  { id: 17, name: 'Payment Confirmation', route: 'payments/confirm', type: 'Modal / Task Flow', primaryReference: '012541 (mid)', purpose: 'Stepper confirmation, immutable receipt ID, thermal print trigger.', status: 'awaiting-html' },
  { id: 18, name: 'Session History', route: 'history', type: 'Destination', primaryReference: '013911 (left)', purpose: 'Searchable/filterable past sessions & immutable bills.', status: 'awaiting-html' },
  { id: 19, name: 'Individual History Details', route: 'history/:id', type: 'Detail', primaryReference: '013911 (right)', purpose: 'Read-only immutable bill breakdown, timestamps, payment & print audit.', status: 'awaiting-html' },
  { id: 20, name: 'Business Analytics', route: 'analytics', type: 'Destination', primaryReference: '001442, 001424, 001342', purpose: 'Gross volume, retention, peak hours/days, gaming vs F&B split.', status: 'awaiting-html' },
  { id: 21, name: 'Settings', route: 'settings', type: 'Destination', primaryReference: '002609 (left)', purpose: 'Profile, store config, printer setup, links to Menu/TV/Operations.', status: 'awaiting-html' },
  { id: 22, name: 'Add Card', route: 'settings/add-card', type: 'Task Flow', primaryReference: '002609 (right)', purpose: 'Payment card/terminal entry form with validation.', status: 'awaiting-html' },
  { id: 23, name: 'Food Menu Manager', route: 'settings/menu', type: 'Task Flow', primaryReference: '085554, 011752', purpose: 'CRUD for menu items, categories, stock availability, pricing.', status: 'awaiting-html' },
  { id: 24, name: 'TV Display Settings', route: 'settings/tv-display', type: 'Task Flow', primaryReference: '003046, 002609', purpose: 'Lobby TV board layout, active timer visibility, refresh interval.', status: 'awaiting-html' },
  { id: 25, name: 'Operations Board & Conflict Mgmt', route: 'operations/conflicts', type: 'Detail / Board', primaryReference: '003046, 011752', purpose: 'Overlapping booking resolution, station maintenance, offline queue sync.', status: 'awaiting-html' },
] as const;

export const PRESERVED_PRODUCTION_CONTRACTS = [
  'Firebase Authentication, token claims & role restrictions',
  'Supabase tables, RPCs, RLS & realtime subscriptions',
  'Server-anchored Fixed Duration & Open Timer calculations',
  'Availability checks, buffer times & conflict rules',
  'Gaming setup capacities & per-player pricing tiers',
  'Session food orders, walk-in POS & immutable bills',
  'Offline mutation queues & payment idempotency keys',
  'Thermal printer triggers for session bills, POS & kitchen tickets',
] as const;
