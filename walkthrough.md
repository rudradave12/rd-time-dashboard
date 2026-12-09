# Task 12 Walkthrough — Complete Booking UI/UX Redesign + Remove Short-Gap Logic + Multi-Setup Availability

## Overview
Task 12 is a major booking UI/UX correction and business logic cleanup:
1. **Critical Business Logic Change (Short-Gap Purge)**: Completely removed all short-gap booking logic (`55 MIN LEFT`, `50 MIN GAP`, `46 MIN LEFT`, `SHORT SLOT`, `PLAY XX MIN SLOT`, `USE XX MIN GAP`). When a setup cannot fit the requested regular duration before an upcoming booking, it is marked `UNAVAILABLE` (`UNAVAILABLE · Next booking HH:MM`).
2. **Strict 1-Hour Regular Duration Rule**: Regular booking durations are strictly clean 1-hour increments: `1 HOUR` (60m), `2 HOURS` (120m), `3 HOURS` (180m), `4 HOURS` (240m), `5 HOURS` (300m). No 30m steps (`1H30`, `2H30`, `3H30`, `4H30`), no partial gaps, no arbitrary minutes.
3. **Multi-Setup Selection in Regular Booking**: Walk-in Regular Booking (`NewSessionView.tsx`) now supports selecting multiple setups simultaneously with individual player steppers `[-] N [+]` respecting physical limits (32" PS4: 1P, 50" PS5: 2P, 65" PS5: 4P, PC: 1P).
4. **Clean Live Setup Timing Presentation**: `LiveAvailabilityView.tsx` and `liveSetupCard.ts` now show clean timing (`FREE UNTIL 02:00 PM` or `AVAILABLE NOW`) instead of misleading minute counters (`46 MIN`).
5. **Two Distinct Availability Experiences**:
   - **Experience A (Full Page)**: Dedicated Availability Booking in `NewBookingView.tsx` with capacity spotlight card, multi-setup selection, and 1H–5H presets.
   - **Experience B (Fast Availability Modal)**: Compact fast-booking modal in `NextAvailableModal.tsx` near New Session action / dashboard with clean 1H–5H presets and single-tap workflow.
6. **Mobile Responsive & Safe Boundaries**: All text elements are strictly contained within visual containers (zero outside-the-block overflow), touch targets $\ge 44 \times 44$px, and dedicated portrait/landscape rules.

---

## Changes Summary

### 1. Business Logic & Validation (`client/src/utils/timeFormat.ts` & `shared/src/types/session.ts`)
- Configured `REGULAR_SESSION_DURATION` with `stepMinutes: 60` and `allowedDurations: [60, 120, 180, 240, 300]`.
- Updated `validateRegularDurationMinutes` to strictly validate `[60, 120, 180, 240, 300]`, rejecting all 30m steps, partial gaps, and out-of-range minutes.
- Removed `isShortGap` property from `CreateSessionDTO` in `shared/src/types/session.ts`.

### 2. Availability Engine (`client/src/utils/availabilityEngine.ts`)
- Purged `calculateStationShortGap` and `ShortGapInfo` definitions.
- In `checkSlotAvailability`: removed `isShortGap` parameter, removed 5-minute preparation buffer overlap block, and removed `< 10m` check.
- In `evaluateStationOperationalState`: removed `shortGapInfo` calculations, removed `shortGapInfo` properties from return objects, and replaced conflict branches with clean `UNAVAILABLE` (`windowStatusBadgeText: 'UNAVAILABLE'`, `windowStatusKind: 'BOOKED'`, `windowSecondaryNotice: 'Next booking ' + formatClockTime12(conflictBooking.scheduledStartTime)`).

### 3. API Service (`client/src/services/api.ts`)
- In `createSessionApi`: removed `isShortGap` extraction and handling, updated duration validation to `validateRegularDurationMinutes(duration)`, and removed `isShortGap` from `checkSlotAvailability` and `applyOperation`.

### 4. Components Cleaned & Redesigned
- **`client/src/components/common/SetupCard.tsx`**: Removed `ShortGapInfo`, `onSelectShortGap`, `is-short-gap-badge`, `SHORT SLOT` badge, and short-gap CTA button. Preserved inline player stepper `[-] N [+]` and clear status pills.
- **`client/src/components/common/PhysicalSetupMultiSelect.tsx`**: Removed `ShortGapInfo`, `shortGapInfo` property, and `onSelectShortGap` prop.
- **`client/src/components/common/MobileSetupSelector.tsx`**: Removed `ShortGapInfo`, `onSelectShortGap` prop and destructuring, and short-gap CTA button.
- **`client/src/components/views/NewSessionView.tsx`**: Complete redesign for Regular Booking and Open Timer:
  - Supports multi-setup selection state `selectedSetups: Record<string, number>`.
  - Strict 1H to 5H duration pills (`1 HOUR`, `2 HOURS`, `3 HOURS`, `4 HOURS`, `5 HOURS`).
  - Physical category filter tabs (`All 16`, `50" PS5`, `65" PS5`, `32" PS4`, `PC Arena`).
  - Setup cards grid with individual player steppers `[-] N [+]`.
  - Selected setup mini-chips with quick deselect and clear-all action.
  - Live desk summary card displaying total setups, total players, mode, timeline, and transactional start button.
  - Success modal with daily token issued.
- **`client/src/components/views/NewBookingView.tsx`**: Enforced strictly 1H to 5H presets (`1 HOUR`, `2 HOURS`, `3 HOURS`, `4 HOURS`, `5 HOURS`).
- **`client/src/components/booking/NextAvailableModal.tsx`**: Enforced strictly 1H to 5H presets (`1 HOUR`, `2 HOURS`, `3 HOURS`, `4 HOURS`, `5 HOURS`).
- **`client/src/utils/liveSetupCard.ts`**: Replaced `${freeMins} MIN` with `FREE UNTIL ${startStr}` to prevent confusing short-gap duration labels.

### 5. Stylesheet Polish (`client/src/index.css`)
- Added dedicated mobile portrait (`max-width: 480px and orientation: portrait`) rules with minimum card heights and touch targets $\ge 44 \times 44$px.
- Added dedicated mobile landscape (`max-height: 520px and orientation: landscape`) padding and compact layout rules.
- Guaranteed zero horizontal overflow across all screens.

---

## Verification & Test Results

### Dedicated Test Suite: `scripts/test-task12-booking-redesign.mjs`
```
===============================================================
  TASK 12 VERIFICATION: BOOKING REDESIGN & SHORT-GAP PURGE
===============================================================

--- 1. Strict 1-Hour Regular Duration Rule ---
  [PASS] REGULAR_SESSION_DURATION specifies stepMinutes: 60 and [60, 120, 180, 240, 300]
  [PASS] validateRegularDurationMinutes accepts only clean 1-hour increments (60, 120, 180, 240, 300)
  [PASS] validateRegularDurationMinutes rejects all 30m steps and partial minutes

--- 2. Complete Short-Gap Logic Removal ---
  [PASS] availabilityEngine.ts contains zero ShortGapInfo or calculateStationShortGap exports
  [PASS] When setup has upcoming booking that conflicts with requested 1H, it is marked UNAVAILABLE (never short gap)
  [PASS] Components have zero remaining short-gap imports or handlers

--- 3. Multi-Setup Selection in Regular Booking ---
  [PASS] NewSessionView supports multi-setup selection state Record<string, number>
  [PASS] Physical setup player limits are strictly enforced (32" PS4: 1P, 50" PS5: 2P, 65" PS5: 4P, PC: 1P)

--- 4. Experience A & B Duration Presets ---
  [PASS] NewBookingView enforces clean 1H-5H presets without 30m steps
  [PASS] NextAvailableModal enforces clean 1H-5H presets without 30m steps

--- 5. Live Setup Card Timing Cleanup ---
  [PASS] evaluateLiveSetupCard outputs "FREE UNTIL HH:MM" instead of "XX MIN"

--- 6. Locked Hardware Registry Verification ---
  [PASS] Exactly 16 physical setups with 0 instances of 50" PS4

===============================================================
  TASK 12 RESULTS: 12 PASSED, 0 FAILED
===============================================================
```

### Regression Suites:
- `node scripts/test-task11-booking-redesign.mjs`: **14 PASSED, 0 FAILED**
- `node scripts/test-regular-short-gap.mjs`: **5 PASSED, 0 FAILED**

### Production Builds:
- `npm run build:shared`: **SUCCESS (code 0)**
- `npm run build:client`: **SUCCESS (code 0, Vite production bundle generated)**

### Local Dev Server:
- Active and running: `http://localhost:5173/`
