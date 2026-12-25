# Security Summary

**Reviewed Files**: 11
**Issues Resolved**: 7

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Global Station Lock Ordering & Anonymous Auth | `supabase/migrations/20261221140000_rd_phase1_edit_start_time_release.sql` | 30 | `rd_apply_mutation` did not pre-lock all involved `stations` in deterministic ascending order and only checked `is_rd_firebase_staff()`, leaving multi-station mutations and anonymous Firebase tokens exposed to lock inversion or weak session auth. | High | Fixed | Acquired sorted `stations` `FOR UPDATE` locks across all involved stations in `rd_apply_mutation` prior to dispatch, and explicitly rejected Firebase `anonymous` `sign_in_provider` claims in both `rd_apply_mutation` and `rd_edit_session_start_time`. |
| Server-Authorized Conflict Override & Role Bootstrap | `supabase/migrations/20261221140000_rd_phase1_edit_start_time_release.sql`, `supabase/migrations/20261221150000_rd_phase1_manager_auth_bootstrap.sql` | 158 | Any staff client could send `overrideConflict: true` and UI rendered `"Save Anyway"` on any conflict error, while drifted production lacked `rd_food_menu_admins` and `rd_get_food_menu_role()`. | High | Fixed | Computed `v_can_override_conflict` server-side via `rd_get_food_menu_role()` backed by private `rd_internal.manager_authorizations` (RLS forced, deny-all client policy, operator-only `rd_provision_manager_role`), blocked unauthorized overrides with `42501`, and gated `"Save Anyway"` on `conflictData.allowOverride === true`. |
| Row Locking Order & Concurrency Race | `supabase/migrations/20261221120000_rd_phase1_edit_start_time_hardening.sql` | 53 | `rd_edit_session_start_time` originally locked `sessions` before `stations` and checked version against `integer`, risking deadlocks and type mismatches with `bigint` versions; concurrent station transfers also risked single-pass lock gaps. | High | Fixed | Acquired `stations` lock before `sessions` with a bounded 2-pass sorted-station retry loop in `20261221140000`, and cast `expectedVersion` to `bigint` for strict optimistic concurrency (`40001`). |
| Boolean Input Validation | `supabase/migrations/20261221120000_rd_phase1_edit_start_time_hardening.sql` | 150 | Casting `overrideConflict` directly to `boolean` could raise raw SQL cast failures on invalid JSON values. | Medium | Fixed | Added type-checked parsing accepting JSON booleans or `'true'`/`'false'` strings and rejecting malformed values with domain code `22023`. |
| Advance Auto-End & Duration Parity | `client/src/utils/sessionTiming.ts` | 70 | Early-start timing and preview checked `durationMinutes` before `plannedDurationMinutes`, risking mismatch with PostgreSQL `planned_duration_minutes` auto-end calculations. | Medium | Fixed | Prioritized `plannedDurationMinutes` over `durationMinutes` in both `sessionTiming.ts` and `editStartTime.ts`, matching PostgreSQL `rd_auto_end_midnight_sessions`. |
| Duplicate Submit & Stale Modal State | `client/src/components/session/EditStartTimeModal.tsx` | 172 | Asynchronous saving could allow rapid double clicks or retain previous session state for one render frame upon reopening. | Medium | Fixed | Keyed inner modal content by `session.id`, captured `openedVersion` on open, and enforced a synchronous `savingRef` lock across submissions. |
| Realtime Version Monotonicity & Conflict Classification | `client/src/utils/sessionTiming.ts` | 231 | Realtime updates compared timestamps without strict numeric `version` precedence, and API errors defaulted to `conflict: true`. | Medium | Fixed | Added `mergeRealtimeSessionUpdate` enforcing numeric `version` and `billingDraft.draftVersion` precedence before timestamp checks, and scoped `conflict` flags in `api.ts` strictly to conflict payloads. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| RPC Access Control | `supabase/migrations/20261221140000_rd_phase1_edit_start_time_release.sql` | Revokes execute privileges on `rd_edit_session_start_time` from `public`, `anon`, and `authenticated` (`service_role` only), and restricts `rd_apply_mutation` to non-anonymous verified Firebase staff (`authenticated`, `service_role`). |
| Offline Replay Prevention | `client/src/services/api.ts` | Disables offline queueing for `edit_session_start_time` so start-time corrections always run atomically against live database state. |
| Public Display Privacy | `client/src/components/display/CustomerDisplay.tsx` | Uses `get_public_display` anonymized projections with zero customer PII and uses unified `getSessionTiming` calculations. |

## PoC Verification

### Unauthorized Conflict Override & Concurrent Station Lock Inversion

#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Role Authorization on Conflict Override & Multi-Station Lock Ordering |
| Impact | High |
| Affected File | `supabase/migrations/20261221140000_rd_phase1_edit_start_time_release.sql` |
| Test Scenario | Sending `edit_session_start_time` with `overrideConflict: true` as a standard non-admin staff account or anonymous Firebase token, or concurrently transferring a session while editing start time. |

#### How It Was Fixed
`rd_apply_mutation` rejects anonymous Firebase JWTs and acquires `FOR UPDATE` row locks across all involved `stations` in ascending `station_id` order before dispatching. `rd_edit_session_start_time` uses a 2-pass sorted station lock loop, computes `v_can_override_conflict` server-side from `rd_get_food_menu_role()`, raises SQLSTATE `42501` if a non-admin sends `overrideConflict: true`, and includes `allowOverride` in `conflictData` so `EditStartTimeModal` only shows `"Save Anyway"` when authorized.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Caller invokes `rd_apply_mutation('edit_session_start_time', ...)` (`20261221140000`: lines 295–345) | Anonymous Firebase JWTs blocked with `42501`; involved `stations` locked in ascending `id` order |
| 2 | `rd_edit_session_start_time` checks `v_can_override_conflict` (`20261221140000`: line 158) before applying changes or returning conflict | Unauthorized `overrideConflict: true` raises `42501`; returned conflicts carry server `allowOverride` |
| 3 | `EditStartTimeModal.tsx` checks `conflictRecord?.allowOverride === true` (`line 326`) and enforces `openedVersion` + `savingRef` | **Handled Safely** |

#### Conclusion
**Fix Verified** - Concurrent edits, station-transfer races, anonymous tokens, and unauthorized booking conflict overrides are rejected deterministically at both UI and database layers.
