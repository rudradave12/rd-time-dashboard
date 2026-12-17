# RD Time Dashboard — Phase 0: Existing-Screen Inventory & Functionality Preservation Map

## 1. Visual Reference-to-RD Translation Strategy

The redesign adopts an **Orange-led Light Glassmorphism** visual language (`#FFF6EE` warm cream canvas, `#F16B36` primary orange, `#FFAA65` warm orange, `#FFD5B6` apricot, `rgba(255,255,255,0.75)` frosted glass cards, and `#24232B` deep ink typography) while faithfully preserving the composition, card proportions, glossy highlights, tabular numerical hierarchy, and navigation mechanics of the supplied references:

| Reference Pattern | Source Reference | RD Time Dashboard Adaptation |
| :--- | :--- | :--- |
| **Welcome & Auth** | `092131`, `091926` | Pre-login welcome carousel with 3D gaming illustration & pill toggle; frosted glass Login with Firebase Auth & role-aware entry. |
| **Main Dashboard** | `084856` (middle), `011752` (left) | Warm orange-to-cream ambient header, greeting + shift summary, 3-column KPI glass tiles (Active Stations, Running Timers, Today's Revenue), system status banner, overlapping dark/frosted "Active Sessions" sheet with live tabular timers (`HH:MM:SS`) & quick controls, floating frosted pill bottom nav + detached quick-start action button. |
| **Live Availability & Calendar** | `084856` (left), `003046` | Warm amber-orange calendar strip, station/zone availability pills, upcoming booking cards with start/finish times & player avatars. |
| **Running Timer & Waveform** | `084856` (right), `012010` (center) | Radial progress clock dial with tick marks & glowing orange ring for Fixed Duration; subtle animated waveform & elapsed counter for Open Timer; lap/extension/pause/stop controls. |
| **Active Sessions & Details** | `011752` (middle & right) | Filterable session list (`All`, `Running`, `Paused`, `Expiring`) with progress bars; Session Detail with 3-tile KPIs, segmented tabs (`Overview`, `Food Orders`, `Billing`), and extension actions. |
| **Food Catalogue, Details & Cart** | `085554` (all 3) | Orange promo/category hero cards, full-bleed item detail sheet with nutrition/prep metadata, Cart with `Table / Station` vs `Counter Pickup` toggle, quantity steppers, and itemized summary. |
| **Billing, POS & Cards** | `013911`, `012541`, `002609` | Numeric keypad for custom amounts/discounts, stacked translucent payment cards, Add Card form, and step-by-step Payment Confirmation timeline. |
| **Analytics & Revenue** | `013911` (right), `001442`, `001424`, `001342` | Gross Volume card with striped progress bars, timeframe pills (`1D`, `1W`, `1M`, `6M`, `All`), area & step-retention charts, dot-matrix peak-day widgets, and glossy Insights card. |
| **Settings** | `002609` (left) | Staff/admin profile header with grouped frosted glass rows for POS, Menu Manager, TV Display, Printer, and Operations. |

---

## 2. Complete 25-Screen Inventory (Mobile-First Order)

| # | Screen Name | Route / Module | Screen Type | Primary Reference | Core Purpose |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | Login & Pre-Login Welcome | `auth/welcome`, `auth/login` | Onboarding / Auth | `092131`, `091926` | Brand welcome & Firebase staff authentication. |
| 2 | **Mobile Main Dashboard** | `dashboard` | Destination | `084856` (mid), `011752` (left) | Shift KPIs, live active sessions sheet, quick session start, bottom nav. |
| 3 | Live Availability | `availability` | Destination | `084856` (left), `003046` | Real-time station occupancy, free/occupied/reserved status by zone. |
| 4 | Active Sessions | `sessions` | Destination | `011752` (mid) | Filterable list of all running/paused sessions with progress & quick actions. |
| 5 | Individual Running Timer | `sessions/:id/timer` | Task Flow | `084856` (right), `012010` | Full-screen radial timer (Fixed) or waveform timer (Open) with extend/pause/stop. |
| 6 | Individual Session Details | `sessions/:id` | Detail | `011752` (right) | Station, players, elapsed/remaining time, attached food orders, billing preview. |
| 7 | Fixed Duration Selection | `sessions/new/fixed` | Task Flow | `084856`, `012541` | Preset/custom duration picker, player count, rate calculation. |
| 8 | Open Timer Selection | `sessions/new/open` | Task Flow | `012010`, `012541` | Open-ended timer configuration, per-hour/minute rate rules. |
| 9 | Advanced Booking | `bookings/new` | Task Flow | `084856` (left) | Future date/time slot reservation, customer details, conflict check. |
| 10 | Availability Booking | `bookings/availability` | Task Flow | `084856` (left), `003046` | Slot-based booking directly from live availability grid. |
| 11 | Gaming Setup Selection | `setups` | Task Flow | `003046` | PS5 / PC / VR / Pool table selection with player capacity & hourly rate. |
| 12 | Food Selection & Item Details | `food`, `food/:id` | Destination / Detail | `085554` (left & mid) | Categorized menu, search, item detail sheet with add-ons & prep time. |
| 13 | Food Cart & Order Summary | `food/cart` | Task Flow | `085554` (right) | Station assignment, qty controls, tax/subtotal, send to kitchen/session. |
| 14 | Session Payment & Billing | `sessions/:id/billing` | Task Flow | `013911`, `012541` | Combined gaming time + food bill, split/discount, payment method & print. |
| 15 | POS Food Catalogue | `pos/catalogue` | Destination | `085554` (left) | Walk-in counter POS food & beverage quick-tap grid. |
| 16 | POS Cart & Checkout | `pos/checkout` | Task Flow | `085554` (right), `012541` | Walk-in POS checkout, numeric tender keypad, receipt print. |
| 17 | Payment Confirmation | `payments/confirm` | Modal / Task Flow | `012541` (mid) | Stepper confirmation, immutable receipt ID, thermal print trigger. |
| 18 | Session History | `history` | Destination | `013911` (left) | Searchable/filterable past sessions & immutable bills. |
| 19 | Individual History Details | `history/:id` | Detail | `013911` (right) | Read-only immutable bill breakdown, timestamps, payment & print audit. |
| 20 | Business Analytics | `analytics` | Destination | `001442`, `001424`, `001342` | Gross volume, retention, peak hours/days, gaming vs F&B split. |
| 21 | Settings | `settings` | Destination | `002609` (left) | Profile, store config, printer setup, links to Menu/TV/Operations. |
| 22 | Add Card | `settings/add-card` | Task Flow | `002609` (right) | Payment card/terminal entry form with validation. |
| 23 | Food Menu Manager | `settings/menu` | Task Flow | `085554`, `011752` | CRUD for menu items, categories, stock availability, pricing. |
| 24 | TV Display Settings | `settings/tv-display` | Task Flow | `003046`, `002609` | Lobby TV board layout, active timer visibility, refresh interval. |
| 25 | Operations Board & Conflict Mgmt | `operations/conflicts` | Detail / Board | `003046`, `011752` | Overlapping booking resolution, station maintenance, offline queue sync. |

---

## 3. Functionality & Business Logic Preservation Map

All existing backend contracts, state machines, and hardware integrations remain **untouched** during the UI/UX redesign:

1. **Authentication & Permissions (Firebase)**: Existing Firebase Auth tokens, role-based access control (Admin / Staff / Cashier), and security restrictions remain intact.
2. **Database & Realtime (Supabase)**: Existing tables, RPCs, row-level security, and realtime subscriptions for station status, active timers, and kitchen orders are preserved verbatim.
3. **Timer Accuracy & Modes**:
   - **Fixed Duration**: Server-anchored `end_time` timestamp; countdown independent of UI frame rate or animation timing; supports session extension RPCs.
   - **Open Timer**: Server-anchored `start_time` timestamp; elapsed calculation independent of animation; live accrued charge calculation.
4. **Booking & Conflict Rules**: Existing availability checks, buffer times, advance booking rules, and conflict detection logic are preserved.
5. **Game Setup & Player Rules**: Station types, min/max player tiers, and dynamic per-player pricing rules remain unchanged.
6. **Food Ordering & POS Reconciliation**: Session-attached F&B orders vs standalone walk-in POS orders, tax/discount calculations, and immutable bill generation are preserved.
7. **Offline Queues & Idempotency**: Pending mutations queued offline and idempotency keys for payments/receipts remain intact; UI surfaces sync status clearly.
8. **Thermal Printer Integrations**: Existing print triggers for session bills, POS receipts, and kitchen tickets are wired to the redesigned action buttons without altering printer internals.
