import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Clock,
  CreditCard,
  Gamepad2,
  Minus,
  Phone,
  Plus,
  Printer,
  User,
  Users,
  UtensilsCrossed,
} from 'lucide-react';
import {
  GamingSetupIcon,
  resolveGamingPlatformKind,
} from '../gaming/GamingPlatformIcons.tsx';
import { useLiveGamingRates } from '../../services/gamingRatesStore.ts';
import {
  DURATION_OPTIONS,
  INITIAL_STATIONS,
  getPublicSetupName,
  type BookingFoodItemId,
  type BookingFoodSelection,
  type BookingPaymentStatus,
  type BookingRecord,
  type GameSession,
  type PhysicalStationInfo,
} from '@rd-dashboard/shared';
import {
  createBookingBatchApi,
  fetchActiveSessions,
  fetchAllBookings,
  fetchSetupsList,
  updateBookingApi,
  updateBookingGroupDetailsApi,
} from '../../services/api.ts';
import {
  SETUP_CAPACITY_REGISTRY,
  SETUP_GROUPS,
  type SetupCapacityRule,
} from '../../utils/availabilityEngine.ts';
import {
  formatClockTime12,
} from '../../utils/timeFormat.ts';
import {
  formatBookingAmountDisplay,
  formatBookingPaymentStatusLabel,
  normalizeBookingFoodSelections,
  parseAndValidateBookingAmountInput,
  validateBookingFoodSelections,
  validateBookingPaymentInput,
} from '../../utils/bookingEnhancements.ts';
import {
  BOOKING_SETUP_CATEGORY_TABS,
  buildBookingFoodSummary,
  calculateSetupGamingChargeInr,
  computeAutomaticTodayBookingSchedule,
  findEarliestAvailableStartTodayForSetup,
  formatInrAmount,
  matchesBookingSetupCategory,
  resolveBookingCustomerName,
  resolveSetupHourlyRateInr,
  type BookingSetupCategoryFilter,
} from '../../utils/bookingsModel.ts';
import {
  useBookingFoodCatalogWithPrices,
  type PreviewFoodCatalogData,
} from '../../hooks/useBookingFoodCatalogWithPrices.ts';
import { BookingFoodPicker } from '../booking/BookingFoodPicker.tsx';
import { printerService } from '../../services/printerService.ts';

export interface NewBookingPreviewData {
  readonly bookings: readonly BookingRecord[];
  readonly sessions: readonly GameSession[];
  readonly stations?: readonly PhysicalStationInfo[];
  readonly foodCatalog?: PreviewFoodCatalogData;
  readonly nowMs?: number;
  readonly onPreviewCreateBooking?: (created: BookingRecord[]) => void;
  readonly onPreviewUpdateBooking?: (updated: BookingRecord[]) => void;
}

export interface NewBookingViewProps {
  onNavigate?: (view: string, entityId?: string) => void;
  initialStationId?: string;
  initialDate?: string;
  initialStartIso?: string;
  initialDuration?: number;
  initialPlayers?: number;
  initialSelectedSetups?: Record<string, number>;
  editBookingId?: string;
  onBookingCreated?: () => void;
  onPrintBooking?: (booking: BookingRecord) => void;
  previewData?: NewBookingPreviewData;
}

/** Strictly TWO stages: Step 1 (Setups & Food) -> Step 2 (Bill Summary & Confirm). */
type BookingStage = 'SELECT' | 'SUMMARY';

const ALLOWED_DURATIONS = DURATION_OPTIONS.filter((opt) => opt.minutes >= 60 && opt.minutes <= 300);

export const NewBookingView: React.FC<NewBookingViewProps> = ({
  onNavigate,
  initialStationId,
  initialDuration,
  initialPlayers,
  initialSelectedSetups,
  editBookingId,
  onBookingCreated,
  onPrintBooking,
  previewData,
}) => {
  const isEditMode = Boolean(editBookingId);
  const liveGamingRates = useLiveGamingRates();
  const [liveNowMs, setLiveNowMs] = useState<number>(() => previewData?.nowMs ?? Date.now());
  const nowMs = previewData?.nowMs ?? liveNowMs;

  const [stage, setStage] = useState<BookingStage>('SELECT');
  const [setupCategoryFilter, setSetupCategoryFilter] = useState<BookingSetupCategoryFilter>('ALL');
  const [customerName, setCustomerName] = useState<string>('');
  const [customerPhone, setCustomerPhone] = useState<string>('');
  const [durationMinutes, setDurationMinutes] = useState<number>(initialDuration || 60);
  const [selectedSetups, setSelectedSetups] = useState<Record<string, number>>(() => {
    if (initialSelectedSetups && Object.keys(initialSelectedSetups).length > 0) {
      return { ...initialSelectedSetups };
    }
    if (initialStationId) {
      return { [initialStationId]: initialPlayers || 1 };
    }
    return {};
  });
  const [foodItems, setFoodItems] = useState<BookingFoodSelection[]>([]);
  const [paymentStatus, setPaymentStatus] = useState<BookingPaymentStatus | null>('UNPAID');
  const [amountInput, setAmountInput] = useState<string>('');
  const [sessions, setSessions] = useState<GameSession[]>(() =>
    previewData ? [...previewData.sessions] : [],
  );
  const [bookings, setBookings] = useState<BookingRecord[]>(() =>
    previewData ? [...previewData.bookings] : [],
  );
  const [stations, setStations] = useState<PhysicalStationInfo[]>(() =>
    previewData?.stations ? [...previewData.stations] : INITIAL_STATIONS,
  );
  const [loadingContext, setLoadingContext] = useState<boolean>(!previewData);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const submittingRef = useRef<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [confirmedBookings, setConfirmedBookings] = useState<BookingRecord[] | null>(null);
  const [editHydrated, setEditHydrated] = useState<boolean>(false);

  const setupsSectionRef = useRef<HTMLElement | null>(null);
  const foodSectionRef = useRef<HTMLElement | null>(null);

  const {
    categories: foodCategories,
    items: foodMenuItems,
    loading: loadingFoodCatalog,
    error: foodCatalogError,
    reload: reloadFoodCatalog,
    configuredFoodIds,
    priceLookup,
  } = useBookingFoodCatalogWithPrices(previewData?.foodCatalog);

  // Keep live IST clock fresh every 30s so automatic today start time stays current
  useEffect(() => {
    if (previewData?.nowMs !== undefined) return;
    const id = window.setInterval(() => setLiveNowMs(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, [previewData?.nowMs]);

  useEffect(() => {
    if (previewData) {
      setSessions([...previewData.sessions]);
      setBookings([...previewData.bookings]);
      if (previewData.stations) setStations([...previewData.stations]);
      setLoadingContext(false);
      return;
    }

    let cancelled = false;
    const loadContext = async () => {
      setLoadingContext(true);
      try {
        const [liveSess, allBook, stationList] = await Promise.all([
          fetchActiveSessions(),
          fetchAllBookings('ALL'),
          fetchSetupsList(),
        ]);
        if (cancelled) return;
        setSessions(liveSess);
        setBookings(allBook);
        if (stationList.length > 0) setStations(stationList);
      } catch (err: any) {
        if (!cancelled) {
          setErrorMessage(err?.message || 'Unable to load current schedule.');
        }
      } finally {
        if (!cancelled) setLoadingContext(false);
      }
    };
    void loadContext();
    return () => {
      cancelled = true;
    };
  }, [previewData]);

  // Edit target booking + any linked group siblings
  const editingPrimary = useMemo(
    () => (editBookingId ? bookings.find((b) => b.id === editBookingId) || null : null),
    [bookings, editBookingId],
  );
  const editingGroupBookings = useMemo(() => {
    if (!editingPrimary) return [];
    if (!editingPrimary.groupId) return [editingPrimary];
    return bookings.filter(
      (b) => b.groupId === editingPrimary.groupId && (b.status === 'SCHEDULED' || b.status === 'READY'),
    );
  }, [bookings, editingPrimary]);
  const isGroupEdit = isEditMode && editingGroupBookings.length > 1;

  useEffect(() => {
    if (!isEditMode || !editingPrimary || editHydrated) return;
    const savedName = typeof editingPrimary.customerName === 'string' ? editingPrimary.customerName.trim() : '';
    setCustomerName(savedName);
    setCustomerPhone(editingPrimary.customerPhone || '');
    setDurationMinutes(editingPrimary.durationMinutes || 60);
    const setupMap: Record<string, number> = {};
    for (const item of editingGroupBookings) {
      setupMap[item.stationId] = item.playerCount;
    }
    setSelectedSetups(setupMap);
    setFoodItems(normalizeBookingFoodSelections(editingPrimary.foodItems));
    setPaymentStatus(editingPrimary.paymentStatus === 'PAID' ? 'PAID' : 'UNPAID');
    setAmountInput(
      editingPrimary.paidAmountInr !== null && editingPrimary.paidAmountInr !== undefined
        ? String(editingPrimary.paidAmountInr)
        : '',
    );
    setEditHydrated(true);
  }, [isEditMode, editingPrimary, editingGroupBookings, editHydrated]);

  const initialLockedFoodQuantities = useMemo(() => {
    const map = new Map<BookingFoodItemId, number>();
    if (!editingPrimary) return map;
    for (const item of normalizeBookingFoodSelections(editingPrimary.foodItems)) {
      map.set(item.itemId.trim().toLowerCase(), item.quantity);
    }
    return map;
  }, [editingPrimary]);

  const resolvedCustomerName = useMemo(
    () => resolveBookingCustomerName(customerName),
    [customerName],
  );
  const resolvedPhoneDisplay = customerPhone.trim() || 'Not provided';

  // Automatic Today-Only IST Schedule (recalculates automatically on setup or duration changes)
  const autoSchedule = useMemo(
    () =>
      computeAutomaticTodayBookingSchedule({
        selectedSetups,
        durationMinutes,
        sessions,
        bookings,
        nowMs,
        ignoreBookingId: editingPrimary?.id,
        anchorStartIso: isEditMode ? editingPrimary?.scheduledStartTime : null,
      }),
    [selectedSetups, durationMinutes, sessions, bookings, nowMs, editingPrimary?.id, editingPrimary?.scheduledStartTime, isEditMode],
  );

  // Per-setup live availability today for Step 1 setup cards
  const setupAvailabilityTodayMap = useMemo(() => {
    const map = new Map<
      string,
      {
        availableToday: boolean;
        isImmediate: boolean;
        statusLabel: string;
        subNote?: string;
        isMaintenance: boolean;
      }
    >();
    const stationInfoById = new Map(stations.map((s) => [s.id, s]));

    for (const rule of Object.values(SETUP_CAPACITY_REGISTRY)) {
      const stationInfo = stationInfoById.get(rule.id);
      if (stationInfo?.status === 'maintenance') {
        map.set(rule.id, {
          availableToday: false,
          isImmediate: false,
          statusLabel: 'Maintenance',
          subNote: 'Setup offline for service',
          isMaintenance: true,
        });
        continue;
      }

      const players = selectedSetups[rule.id] ?? 1;
      const earliest = findEarliestAvailableStartTodayForSetup(
        rule.id,
        durationMinutes,
        players,
        sessions,
        bookings,
        nowMs,
        editingPrimary?.id,
      );

      if (!earliest) {
        map.set(rule.id, {
          availableToday: false,
          isImmediate: false,
          statusLabel: 'Full Today',
          subNote: 'No free slot left before 11:30 PM',
          isMaintenance: false,
        });
      } else if (earliest.isImmediate) {
        map.set(rule.id, {
          availableToday: true,
          isImmediate: true,
          statusLabel: 'Available Now',
          isMaintenance: false,
        });
      } else {
        map.set(rule.id, {
          availableToday: true,
          isImmediate: false,
          statusLabel: `Free ${formatClockTime12(new Date(earliest.startMs).toISOString())}`,
          subNote: 'Auto-scheduled after current slot',
          isMaintenance: false,
        });
      }
    }
    return map;
  }, [stations, selectedSetups, durationMinutes, sessions, bookings, nowMs, editingPrimary?.id]);

  const selectedEntries = useMemo(
    () =>
      Object.entries(selectedSetups)
        .map(([stationId, playerCount]) => ({
          stationId,
          playerCount,
          rule: SETUP_CAPACITY_REGISTRY[stationId],
          name: getPublicSetupName(stationId, SETUP_CAPACITY_REGISTRY[stationId]?.name || stationId),
          chargeInr: calculateSetupGamingChargeInr(stationId, playerCount, durationMinutes, null, liveGamingRates),
          hourlyRate: resolveSetupHourlyRateInr(stationId, playerCount, null, liveGamingRates),
          availability: setupAvailabilityTodayMap.get(stationId),
        }))
        .filter((entry) => Boolean(entry.rule)),
    [selectedSetups, durationMinutes, setupAvailabilityTodayMap, liveGamingRates],
  );

  const totalPlayers = useMemo(
    () => selectedEntries.reduce((sum, entry) => sum + entry.playerCount, 0),
    [selectedEntries],
  );

  const gamingSubtotalInr = useMemo(
    () => selectedEntries.reduce((sum, entry) => sum + entry.chargeInr, 0),
    [selectedEntries],
  );

  const foodSummary = useMemo(
    () => buildBookingFoodSummary(foodItems, priceLookup),
    [foodItems, priceLookup],
  );

  const amountValidation = useMemo(
    () => parseAndValidateBookingAmountInput(amountInput),
    [amountInput],
  );

  const advancePaidInr =
    amountValidation.valid && amountValidation.amountInr !== null ? amountValidation.amountInr : 0;
  const estimatedTotalInr = gamingSubtotalInr + foodSummary.pricedSubtotalInr;
  const remainingBalanceInr = Math.max(0, estimatedTotalInr - advancePaidInr);

  const visibleSetupGroups = useMemo(() => {
    if (setupCategoryFilter === 'ALL') return SETUP_GROUPS;
    if (setupCategoryFilter === 'pc_pro' || setupCategoryFilter === 'pc_reg') {
      const pcGroup = SETUP_GROUPS.find((g) => g.category === 'pc');
      if (!pcGroup) return [];
      const filteredIds = pcGroup.setupIds.filter((id) => {
        const rule = SETUP_CAPACITY_REGISTRY[id];
        return rule ? matchesBookingSetupCategory(rule, setupCategoryFilter) : false;
      });
      if (filteredIds.length === 0) return [];
      return [
        {
          ...pcGroup,
          title: setupCategoryFilter === 'pc_pro' ? 'Pro PC' : 'Regular PC',
          setupIds: filteredIds,
        },
      ];
    }
    return SETUP_GROUPS.filter((g) => g.category === setupCategoryFilter);
  }, [setupCategoryFilter]);

  const setupCountsByCategory = useMemo(() => {
    const allRules = Object.values(SETUP_CAPACITY_REGISTRY);
    const counts: Record<string, number> = {};
    for (const tab of BOOKING_SETUP_CATEGORY_TABS) {
      counts[tab.id] = allRules.filter((rule) => matchesBookingSetupCategory(rule, tab.id)).length;
    }
    return counts;
  }, []);

  const toggleSetup = (rule: SetupCapacityRule) => {
    if (isGroupEdit) return;
    const avail = setupAvailabilityTodayMap.get(rule.id);
    const alreadySelected = selectedSetups[rule.id] !== undefined;
    if (!alreadySelected && avail && !avail.availableToday) return;

    setErrorMessage(null);
    setSelectedSetups((prev) => {
      if (isEditMode) {
        return { [rule.id]: Math.min(prev[rule.id] || editingPrimary?.playerCount || 1, rule.maxPlayers) };
      }
      if (prev[rule.id] !== undefined) {
        const next = { ...prev };
        delete next[rule.id];
        return next;
      }
      return { ...prev, [rule.id]: Math.min(2, rule.maxPlayers) };
    });
  };

  const adjustSetupPlayers = (rule: SetupCapacityRule, delta: number) => {
    if (isGroupEdit) return;
    setSelectedSetups((prev) => {
      const current = prev[rule.id] ?? 1;
      const next = Math.max(1, Math.min(rule.maxPlayers, current + delta));
      return { ...prev, [rule.id]: next };
    });
  };

  const validateStep1 = (): string | null => {
    if (selectedEntries.length === 0) {
      return 'Please select at least one available gaming setup before continuing.';
    }
    if (!autoSchedule.valid) {
      return (
        autoSchedule.errorReason ||
        'No valid booking time remains today within operating hours (10:00 AM – 11:30 PM IST).'
      );
    }
    const foodVal = validateBookingFoodSelections(foodItems);
    if (!foodVal.valid) {
      return foodVal.error;
    }
    return null;
  };

  const goToSummaryStep = () => {
    const issue = validateStep1();
    if (issue) {
      setErrorMessage(issue);
      return;
    }
    setErrorMessage(null);
    setStage('SUMMARY');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const returnToSelectStep = (scrollTarget?: 'SETUPS' | 'FOOD') => {
    setErrorMessage(null);
    setStage('SELECT');
    window.setTimeout(() => {
      if (scrollTarget === 'FOOD' && foodSectionRef.current) {
        foodSectionRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
      } else if (scrollTarget === 'SETUPS' && setupsSectionRef.current) {
        setupsSectionRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
      } else {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    }, 40);
  };

  const handleConfirmBooking = async () => {
    if (submittingRef.current) return;

    // Re-validate automatic today schedule, setups, food, and payment right before saving
    const step1Issue = validateStep1();
    if (step1Issue) {
      setErrorMessage(step1Issue);
      setStage('SELECT');
      return;
    }

    const foodValidation = validateBookingFoodSelections(foodItems);
    if (!foodValidation.valid) {
      setErrorMessage(foodValidation.error);
      setStage('SELECT');
      return;
    }

    const payValidation = validateBookingPaymentInput({ paymentStatus, amountInput });
    if (!payValidation.valid) {
      setErrorMessage(payValidation.error);
      return;
    }

    const finalCustomerName = resolveBookingCustomerName(customerName);
    const finalCustomerPhone = customerPhone.trim();

    submittingRef.current = true;
    setSubmitting(true);
    setErrorMessage(null);

    try {
      if (previewData) {
        const nowIso = new Date(nowMs).toISOString();
        const groupId = selectedEntries.length > 1 ? `grp_preview_${nowMs}` : null;
        if (isEditMode && editingPrimary) {
          const updatedList: BookingRecord[] = editingGroupBookings.map((existing) => {
            const firstAlloc = selectedEntries[0];
            const st = !isGroupEdit && firstAlloc ? firstAlloc : null;
            return {
              ...existing,
              customerName: finalCustomerName,
              customerPhone: finalCustomerPhone || undefined,
              stationId: st ? st.stationId : existing.stationId,
              stationName: st ? st.name : existing.stationName,
              playerCount: st ? st.playerCount : existing.playerCount,
              scheduledDate: !isGroupEdit ? autoSchedule.todayDateStr : existing.scheduledDate,
              scheduledStartTime: !isGroupEdit ? autoSchedule.startIso : existing.scheduledStartTime,
              scheduledEndTime: !isGroupEdit ? autoSchedule.endIso : existing.scheduledEndTime,
              durationMinutes: !isGroupEdit ? durationMinutes : existing.durationMinutes,
              foodItems: foodValidation.items,
              paymentStatus: payValidation.paymentStatus,
              paidAmountInr: payValidation.paidAmountInr,
              updatedAt: nowIso,
            };
          });
          previewData.onPreviewUpdateBooking?.(updatedList);
          setConfirmedBookings(updatedList);
        } else {
          const createdList: BookingRecord[] = selectedEntries.map((entry, idx) => {
            const stInfo = stations.find((s) => s.id === entry.stationId);
            return {
              id: `preview-bk-${nowMs}-${idx + 1}`,
              groupId,
              groupName: groupId ? finalCustomerName : null,
              stationId: entry.stationId,
              stationName: entry.name,
              stationLabel: stInfo?.label || entry.name,
              setupTypeId:
                entry.stationId === '32-ps4-d'
                  ? 'tv50_ps4'
                  : stInfo?.setupTypeId || 'tv50_ps5',
              setupTitle: stInfo?.type || entry.rule.category,
              platform: entry.rule.platform,
              playerCount: entry.playerCount,
              customerName: finalCustomerName,
              customerPhone: finalCustomerPhone || undefined,
              scheduledDate: autoSchedule.todayDateStr,
              scheduledStartTime: autoSchedule.startIso,
              scheduledEndTime: autoSchedule.endIso,
              durationMinutes,
              status: autoSchedule.isImmediate ? 'READY' : 'SCHEDULED',
              tokenDisplay: `B-${String(bookings.length + 10 + idx).padStart(3, '0')}`,
              foodItems: foodValidation.items,
              paymentStatus: payValidation.paymentStatus,
              paidAmountInr: payValidation.paidAmountInr,
              createdAt: nowIso,
              updatedAt: nowIso,
            };
          });
          previewData.onPreviewCreateBooking?.(createdList);
          setConfirmedBookings(createdList);
        }
        onBookingCreated?.();
        return;
      }

      if (isEditMode && editingPrimary) {
        if (isGroupEdit) {
          const updated = await updateBookingGroupDetailsApi(
            editingGroupBookings.map((b) => b.id),
            {
              customerName: finalCustomerName,
              customerPhone: finalCustomerPhone,
              foodItems: foodValidation.items,
              paymentStatus: payValidation.paymentStatus,
              paidAmountInr: payValidation.paidAmountInr,
            },
          );
          setConfirmedBookings(updated);
        } else {
          const alloc = selectedEntries[0];
          const updated = await updateBookingApi(editingPrimary.id, {
            customerName: finalCustomerName,
            customerPhone: finalCustomerPhone,
            stationId: alloc.stationId,
            playerCount: alloc.playerCount,
            scheduledStartTime: autoSchedule.startIso,
            durationMinutes,
            foodItems: foodValidation.items,
            paymentStatus: payValidation.paymentStatus,
            paidAmountInr: payValidation.paidAmountInr,
          });
          setConfirmedBookings([updated]);
        }
      } else {
        const result = await createBookingBatchApi({
          customerName: finalCustomerName,
          customerPhone: finalCustomerPhone,
          scheduledDate: autoSchedule.todayDateStr,
          scheduledStartTime: autoSchedule.startIso,
          durationMinutes,
          stationId: selectedEntries[0].stationId,
          setupTypeId:
            selectedEntries[0].stationId === '32-ps4-d'
              ? 'tv50_ps4'
              : stations.find((s) => s.id === selectedEntries[0].stationId)?.setupTypeId || '',
          playerCount: selectedEntries[0].playerCount,
          stations: selectedEntries.map((entry) => ({
            stationId: entry.stationId,
            playerCount: entry.playerCount,
          })),
          foodItems: foodValidation.items,
          paymentStatus: payValidation.paymentStatus,
          paidAmountInr: payValidation.paidAmountInr,
        });
        setConfirmedBookings(result.bookings);
      }

      onBookingCreated?.();
    } catch (err: any) {
      setErrorMessage(err?.message || 'Unable to save booking. Please try again.');
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  if (confirmedBookings && confirmedBookings.length > 0) {
    const primary = confirmedBookings[0];
    const confirmedCustomer = resolveBookingCustomerName(primary.customerName);
    const confirmedFoodSummary = buildBookingFoodSummary(primary.foodItems, priceLookup);
    const confirmedGamingInr = confirmedBookings.reduce(
      (sum, item) =>
        sum + calculateSetupGamingChargeInr(item.stationId, item.playerCount, item.durationMinutes, item.setupTypeId),
      0,
    );
    const confirmedTotalInr = confirmedGamingInr + confirmedFoodSummary.pricedSubtotalInr;

    return (
      <div className="view-container rd-bk-page rd-bk-wizard-page">
        <section className="rd-bk-confirmed-card" aria-live="polite">
          <div className="rd-bk-confirmed-icon">
            <CheckCircle2 size={32} />
          </div>
          <span className="rd-bk-eyebrow">
            {isEditMode ? 'RESERVATION UPDATED' : 'BOOKING CONFIRMED'}
          </span>
          <h1 className="rd-bk-confirmed-title">
            {isEditMode ? 'Changes Saved Successfully' : `Slot Reserved for ${confirmedCustomer}`}
          </h1>
          <p className="rd-bk-confirmed-sub">
            {primary.tokenDisplay ? `Reference ${primary.tokenDisplay} · ` : ''}
            {confirmedBookings.map((b) => getPublicSetupName(b.stationId, b.stationName)).join(' + ')} ·{' '}
            {formatClockTime12(primary.scheduledStartTime)} – {formatClockTime12(primary.scheduledEndTime)}
          </p>

          <div className="rd-bk-confirmed-summary">
            <div>
              <span>Customer</span>
              <strong>{confirmedCustomer}</strong>
            </div>
            <div>
              <span>Mobile</span>
              <strong className="tabular-nums">{primary.customerPhone?.trim() || 'Not provided'}</strong>
            </div>
            <div>
              <span>Today&apos;s Slot</span>
              <strong className="tabular-nums">
                {formatClockTime12(primary.scheduledStartTime)} → {formatClockTime12(primary.scheduledEndTime)}
              </strong>
            </div>
            <div>
              <span>Gaming + Food Total</span>
              <strong className="tabular-nums">
                {formatInrAmount(confirmedTotalInr)}
                {confirmedFoodSummary.hasUnpricedItems ? '+' : ''}
              </strong>
            </div>
            <div>
              <span>Pre-ordered Food</span>
              <strong>
                {confirmedFoodSummary.itemCount === 0
                  ? 'No food added'
                  : `${confirmedFoodSummary.totalQuantity} qty (${formatInrAmount(confirmedFoodSummary.pricedSubtotalInr)})`}
              </strong>
            </div>
            <div>
              <span>Payment Status</span>
              <strong>
                {formatBookingPaymentStatusLabel(primary.paymentStatus)}
                {primary.paidAmountInr ? ` · ${formatBookingAmountDisplay(primary.paidAmountInr)}` : ''}
              </strong>
            </div>
          </div>

          <div className="rd-bk-confirmed-actions">
            <button
              type="button"
              className="rd-bk-primary-btn"
              onClick={() => onNavigate?.('booking-detail', primary.id)}
            >
              <span>View Booking Details</span>
              <ArrowRight size={15} />
            </button>
            <button
              type="button"
              className="rd-bk-secondary-btn"
              onClick={() => {
                if (onPrintBooking) {
                  onPrintBooking(primary);
                } else {
                  void printerService.printBookingTicket(primary);
                }
              }}
            >
              <Printer size={15} />
              <span>Print Slip</span>
            </button>
            <button
              type="button"
              className="rd-bk-ghost-btn"
              onClick={() => onNavigate?.('bookings')}
            >
              <span>All Bookings</span>
            </button>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="view-container rd-bk-page rd-bk-wizard-page">
      {/* Compact Header */}
      <header className="rd-bk-wizard-header">
        <button
          type="button"
          className="rd-bk-back-btn"
          onClick={() => {
            if (stage === 'SUMMARY') {
              returnToSelectStep();
            } else {
              onNavigate?.(isEditMode && editBookingId ? 'booking-detail' : 'bookings', editBookingId);
            }
          }}
        >
          <ArrowLeft size={16} />
          <span>{stage === 'SUMMARY' ? 'Back to Selection' : isEditMode ? 'Back to Details' : 'Bookings'}</span>
        </button>

        <div className="rd-bk-wizard-title-block">
          <span className="rd-bk-eyebrow">
            {isEditMode
              ? 'EDIT RESERVATION'
              : stage === 'SELECT'
                ? 'STEP 1 OF 2 · SETUPS & FOOD'
                : 'STEP 2 OF 2 · BILL SUMMARY & CONFIRM'}
          </span>
          <h1 className="rd-bk-title">
            {isEditMode
              ? 'Update Booking'
              : stage === 'SELECT'
                ? 'Select Gaming Setups & Food'
                : 'Bill Summary & Confirm'}
          </h1>
        </div>

        <span className="rd-bk-step-counter tabular-nums">
          {stage === 'SELECT' ? 'Step 1 of 2' : 'Step 2 of 2'}
        </span>
      </header>

      {/* Strictly TWO-STEP Progress Bar */}
      <nav className="rd-bk-flow-bar is-two-step" aria-label="Booking progress">
        <button
          type="button"
          className={`rd-bk-flow-node ${stage === 'SELECT' ? 'is-current' : 'is-done'}`}
          aria-current={stage === 'SELECT' ? 'step' : undefined}
          onClick={() => {
            if (stage === 'SUMMARY') returnToSelectStep();
          }}
        >
          <span className="rd-bk-step-dot">
            {stage === 'SUMMARY' ? <Check size={13} strokeWidth={3} /> : '1'}
          </span>
          <span className="rd-bk-flow-copy">
            <strong>Step 1</strong>
            <span>Setups &amp; Food</span>
          </span>
        </button>

        <button
          type="button"
          className={`rd-bk-flow-node ${stage === 'SUMMARY' ? 'is-current' : ''}`}
          aria-current={stage === 'SUMMARY' ? 'step' : undefined}
          onClick={() => {
            if (stage === 'SELECT') goToSummaryStep();
          }}
        >
          <span className="rd-bk-step-dot">2</span>
          <span className="rd-bk-flow-copy">
            <strong>Step 2</strong>
            <span>Bill Summary &amp; Confirm</span>
          </span>
        </button>
      </nav>

      {errorMessage && (
        <div className="rd-bk-inline-alert is-danger" role="alert">
          <div className="rd-bk-inline-alert-copy">
            <AlertCircle size={16} />
            <span>{errorMessage}</span>
          </div>
        </div>
      )}

      {/* Main Content + Desktop Sticky Summary Rail */}
      <div className="rd-bk-wizard-layout">
        <section className="rd-bk-wizard-panel">
          {/* ==============================================================
              STEP 1 — COMBINED GAMING SETUPS + FOOD SELECTION
             ============================================================== */}
          {stage === 'SELECT' && (
            <div className="rd-bk-step-body">
              {/* Customer Details + Automatic Today Schedule + Duration */}
              <div className="rd-bk-setup-info-card">
                <div className="rd-bk-compact-head">
                  <div>
                    <h2>Customer &amp; Today&apos;s Automatic Slot</h2>
                    <p>
                      Bookings apply to today in IST (10:00 AM – 11:30 PM). Start and end times adjust automatically.
                    </p>
                  </div>
                  <span className="rd-bk-today-ist-badge">TODAY · IST</span>
                </div>

                {/* Customer Inputs (never prefilled with staff name) */}
                <div className="rd-bk-form-grid">
                  <div className="rd-bk-field">
                    <label htmlFor="bk-customer-name">Customer Name (Optional)</label>
                    <div className="rd-bk-input-wrap">
                      <User size={16} className="rd-bk-input-icon" />
                      <input
                        id="bk-customer-name"
                        name="bookingCustomerName"
                        type="text"
                        autoComplete="off"
                        value={customerName}
                        onChange={(e) => setCustomerName(e.target.value)}
                        placeholder="Leave blank to save as Customer"
                        maxLength={80}
                      />
                    </div>
                  </div>

                  <div className="rd-bk-field">
                    <label htmlFor="bk-customer-phone">Mobile Number (Optional)</label>
                    <div className="rd-bk-input-wrap">
                      <Phone size={16} className="rd-bk-input-icon" />
                      <input
                        id="bk-customer-phone"
                        name="bookingCustomerPhone"
                        type="tel"
                        inputMode="numeric"
                        autoComplete="off"
                        value={customerPhone}
                        onChange={(e) => setCustomerPhone(e.target.value.replace(/[^\d+\s-]/g, ''))}
                        placeholder="e.g. 98765 43210"
                        maxLength={16}
                      />
                    </div>
                  </div>
                </div>

                {/* Non-editable Automatic Today Schedule Display */}
                <div
                  className={`rd-bk-auto-schedule-card ${!autoSchedule.valid ? 'is-invalid' : ''} ${autoSchedule.shiftedDueToConflict ? 'is-shifted' : ''}`}
                  data-testid="booking-auto-schedule"
                >
                  <div className="rd-bk-auto-schedule-top">
                    <span className="rd-bk-auto-schedule-date">
                      <Clock size={14} />
                      <span>{autoSchedule.dateLabel} · IST</span>
                    </span>
                    <span className="rd-bk-auto-schedule-dur tabular-nums">
                      {autoSchedule.durationLabel}
                    </span>
                  </div>

                  <div className="rd-bk-auto-schedule-times">
                    <div className="rd-bk-auto-time-col">
                      <span>START</span>
                      <strong className="tabular-nums">{autoSchedule.startTimeLabel}</strong>
                    </div>
                    <span className="rd-bk-auto-time-arrow" aria-hidden="true">
                      <ArrowRight size={18} strokeWidth={2.5} />
                    </span>
                    <div className="rd-bk-auto-time-col is-end">
                      <span>END</span>
                      <strong className="tabular-nums">{autoSchedule.endTimeLabel}</strong>
                    </div>
                  </div>

                  <p className="rd-bk-auto-schedule-note">
                    {autoSchedule.valid
                      ? autoSchedule.scheduleNote
                      : autoSchedule.errorReason}
                  </p>
                </div>

                {/* Playing Duration Selector */}
                <div className="rd-bk-field">
                  <label>Playing Duration</label>
                  <div className="rd-bk-duration-grid" role="radiogroup" aria-label="Playing duration">
                    {ALLOWED_DURATIONS.map((opt) => {
                      const active = durationMinutes === opt.minutes;
                      return (
                        <button
                          key={opt.minutes}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          disabled={isGroupEdit}
                          className={`rd-bk-duration-btn ${active ? 'is-selected' : ''}`}
                          onClick={() => {
                            setDurationMinutes(opt.minutes);
                            setErrorMessage(null);
                          }}
                        >
                          <Clock size={13} />
                          <span>{opt.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Gaming Setups Section with Category Filter Tabs */}
              <section ref={setupsSectionRef} className="rd-bk-combined-section" aria-labelledby="bk-setups-heading">
                <div className="rd-bk-section-banner">
                  <div>
                    <h2 id="bk-setups-heading">Choose Gaming Setups</h2>
                    <p>
                      {isEditMode
                        ? 'Adjust the assigned setup or player count for this reservation.'
                        : 'Select one or more open setups. Busy setups automatically schedule to their earliest free time today.'}
                    </p>
                  </div>
                  {selectedEntries.length > 0 && (
                    <span className="rd-bk-section-pill tabular-nums">
                      {selectedEntries.length} selected · {formatInrAmount(gamingSubtotalInr)}
                    </span>
                  )}
                </div>

                {/* Setup Category Filter Chips (strictly preserving 50" PS4 vs 50" PS5) */}
                <div className="rd-bk-filter-strip" role="tablist" aria-label="Gaming setup categories">
                  {BOOKING_SETUP_CATEGORY_TABS.map((tab) => {
                    const active = setupCategoryFilter === tab.id;
                    const count = setupCountsByCategory[tab.id] ?? 0;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        className={`rd-bk-filter-chip ${active ? 'is-active' : ''}`}
                        onClick={() => setSetupCategoryFilter(tab.id)}
                      >
                        <span>{tab.label}</span>
                        <span className="rd-bk-filter-count tabular-nums">{count}</span>
                      </button>
                    );
                  })}
                </div>

                {loadingContext ? (
                  <div className="rd-bk-empty-panel">
                    <Gamepad2 size={24} />
                    <strong>Checking live setup availability...</strong>
                    <p>Inspecting active sessions and today&apos;s reservations.</p>
                  </div>
                ) : (
                  <div className="rd-bk-setup-groups">
                    {visibleSetupGroups.map((group) => {
                      const groupSetups = group.setupIds
                        .map((id: string) => SETUP_CAPACITY_REGISTRY[id])
                        .filter((rule): rule is SetupCapacityRule => Boolean(rule));
                      return (
                        <div key={group.category} className="rd-bk-setup-group">
                          <div className="rd-bk-setup-group-head">
                            <h3>{group.title}</h3>
                            <span>
                              {group.platform} · {groupSetups.length}{' '}
                              {groupSetups.length === 1 ? 'Setup' : 'Setups'} · Up to {group.maxPlayers}P
                            </span>
                          </div>

                          <div className="rd-bk-setup-grid">
                            {groupSetups.map((rule: SetupCapacityRule) => {
                              const isSelected = selectedSetups[rule.id] !== undefined;
                              const players = selectedSetups[rule.id] ?? 1;
                              const avail = setupAvailabilityTodayMap.get(rule.id);
                              const isBlocked = Boolean(avail && !avail.availableToday);
                              const rate = resolveSetupHourlyRateInr(rule.id, players, null, liveGamingRates);
                              const platformKind = resolveGamingPlatformKind({
                                stationId: rule.id,
                                category: rule.category,
                                platform: rule.platform,
                                name: rule.name,
                              });

                              return (
                                <div
                                  key={rule.id}
                                  data-setup-id={rule.id}
                                  data-platform-kind={platformKind}
                                  className={`rd-bk-setup-card ${isSelected ? 'is-selected' : ''} ${isBlocked ? 'is-blocked' : ''}`}
                                >
                                  <button
                                    type="button"
                                    className="rd-bk-setup-select-btn"
                                    disabled={(isBlocked && !isSelected) || isGroupEdit}
                                    aria-pressed={isSelected}
                                    onClick={() => toggleSetup(rule)}
                                  >
                                    <div className="rd-bk-setup-top">
                                      <div className="rd-bk-setup-id-wrap">
                                        <span className="rd-bk-setup-ico" aria-hidden="true">
                                          <GamingSetupIcon kind={platformKind} variant="glyph" size={18} />
                                        </span>
                                        <div>
                                          <strong className="rd-bk-setup-name">{rule.name}</strong>
                                          <span className="rd-bk-setup-platform">
                                            {rule.platform} · Max {rule.maxPlayers}P
                                          </span>
                                        </div>
                                      </div>
                                      <span className={`rd-bk-setup-check ${isSelected ? 'is-selected' : ''}`}>
                                        {isSelected ? <Check size={14} strokeWidth={3} /> : null}
                                      </span>
                                    </div>

                                    <div className="rd-bk-setup-bottom">
                                      <span
                                        className={`rd-bk-setup-status ${
                                          isBlocked
                                            ? 'is-conflict'
                                            : avail?.isImmediate
                                              ? 'is-open'
                                              : 'is-scheduled-next'
                                        }`}
                                      >
                                        {avail?.statusLabel || 'Available Now'}
                                      </span>
                                      <span className="rd-bk-setup-rate tabular-nums">
                                        {formatInrAmount(rate)}/hr
                                      </span>
                                    </div>

                                    {avail?.subNote && (
                                      <span className={isBlocked ? 'rd-bk-setup-conflict-note' : 'rd-bk-setup-next-note'}>
                                        {avail.subNote}
                                      </span>
                                    )}
                                  </button>

                                  {isSelected && rule.maxPlayers > 1 && !isGroupEdit && (
                                    <div className="rd-bk-setup-players">
                                      <span>
                                        <Users size={13} /> Players
                                      </span>
                                      <div className="rd-bk-qty-stepper is-compact">
                                        <button
                                          type="button"
                                          className="rd-bk-qty-btn"
                                          disabled={players <= 1}
                                          aria-label={`Decrease players for ${rule.name}`}
                                          onClick={() => adjustSetupPlayers(rule, -1)}
                                        >
                                          <Minus size={13} />
                                        </button>
                                        <span className="rd-bk-qty-count tabular-nums">{players}</span>
                                        <button
                                          type="button"
                                          className="rd-bk-qty-btn"
                                          disabled={players >= rule.maxPlayers}
                                          aria-label={`Increase players for ${rule.name}`}
                                          onClick={() => adjustSetupPlayers(rule, 1)}
                                        >
                                          <Plus size={13} />
                                        </button>
                                      </div>
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              {/* Divider */}
              <hr className="rd-bk-section-divider" />

              {/* ADD FOOD TO YOUR BOOKING — Inline on SAME Step 1 page */}
              <section ref={foodSectionRef} className="rd-bk-combined-section" aria-labelledby="bk-food-heading">
                <div className="rd-bk-section-banner">
                  <div>
                    <div className="rd-bk-section-kicker-row">
                      <UtensilsCrossed size={15} className="rd-bk-inline-ico" />
                      <span className="rd-bk-eyebrow">OPTIONAL PRE-ORDER</span>
                    </div>
                    <h2 id="bk-food-heading">Add Food to Your Booking</h2>
                    <p>
                      Select snacks, drinks, or add-ons from the RD Food Menu Manager. Leave empty to skip.
                    </p>
                  </div>
                  <span className="rd-bk-section-pill tabular-nums">
                    {foodSummary.itemCount === 0
                      ? 'No food added'
                      : `${foodSummary.totalQuantity} qty · ${formatInrAmount(foodSummary.pricedSubtotalInr)}`}
                  </span>
                </div>

                <BookingFoodPicker
                  value={foodItems}
                  onChange={setFoodItems}
                  menuItems={foodMenuItems}
                  categories={foodCategories}
                  loading={loadingFoodCatalog}
                  catalogError={foodCatalogError}
                  onRetryCatalog={() => void reloadFoodCatalog()}
                  enabledItemIds={configuredFoodIds}
                  initialLockedQuantities={isEditMode ? initialLockedFoodQuantities : null}
                />
              </section>

              {/* Inline Step 1 Selection Summary Strip + Single Primary CTA */}
              <div className="rd-bk-step1-cta-bar">
                <div className="rd-bk-step1-cta-metrics">
                  <div className="rd-bk-step1-metric">
                    <span>Setups</span>
                    <strong className="tabular-nums">
                      {selectedEntries.length === 0
                        ? 'None yet'
                        : `${selectedEntries.length} (${totalPlayers}P) · ${formatInrAmount(gamingSubtotalInr)}`}
                    </strong>
                  </div>
                  <div className="rd-bk-step1-metric">
                    <span>Food</span>
                    <strong className="tabular-nums">
                      {foodSummary.itemCount === 0
                        ? 'None (optional)'
                        : `${foodSummary.totalQuantity} qty · ${formatInrAmount(foodSummary.pricedSubtotalInr)}`}
                    </strong>
                  </div>
                  <div className="rd-bk-step1-metric is-total">
                    <span>Estimated Total</span>
                    <strong className="tabular-nums">
                      {formatInrAmount(estimatedTotalInr)}
                      {foodSummary.hasUnpricedItems ? '+' : ''}
                    </strong>
                  </div>
                </div>

                <button
                  type="button"
                  id="btn-continue-bill-summary"
                  className="rd-bk-primary-btn rd-bk-cta-full"
                  disabled={!autoSchedule.valid || selectedEntries.length === 0}
                  onClick={goToSummaryStep}
                >
                  <span>Continue to Bill Summary</span>
                  <ArrowRight size={16} />
                </button>
              </div>
            </div>
          )}

          {/* ==============================================================
              STEP 2 — SELECTED ITEMS + COMPLETE BILL SUMMARY + CONFIRM
             ============================================================== */}
          {stage === 'SUMMARY' && (
            <div className="rd-bk-step-body">
              {/* Charcoal + RD Orange Reservation Hero */}
              <section className="rd-bk-summary-hero" aria-label="Reservation overview">
                <div className="rd-bk-summary-hero-head">
                  <div>
                    <span className="rd-bk-summary-hero-eyebrow">
                      {autoSchedule.dateLabel} · IST
                    </span>
                    <h2 className="rd-bk-summary-hero-customer">{resolvedCustomerName}</h2>
                    <p className="rd-bk-summary-hero-sub">
                      Mobile: <span className="tabular-nums">{resolvedPhoneDisplay}</span> ·{' '}
                      {selectedEntries.length} {selectedEntries.length === 1 ? 'Setup' : 'Setups'} ·{' '}
                      {totalPlayers} {totalPlayers === 1 ? 'Player' : 'Players'}
                    </p>
                  </div>
                  <span className="rd-bk-summary-hero-dur tabular-nums">
                    {autoSchedule.durationLabel}
                  </span>
                </div>

                <div className="rd-bk-summary-hero-times">
                  <div className="rd-bk-summary-time-block">
                    <span>START TIME</span>
                    <strong className="tabular-nums">{autoSchedule.startTimeLabel}</strong>
                  </div>
                  <span className="rd-bk-summary-time-arrow" aria-hidden="true">
                    <ArrowRight size={20} strokeWidth={2.5} />
                  </span>
                  <div className="rd-bk-summary-time-block is-end">
                    <span>END TIME</span>
                    <strong className="tabular-nums">{autoSchedule.endTimeLabel}</strong>
                  </div>
                </div>
              </section>

              <div className="rd-bk-review-grid">
                {/* Selected Gaming Setups Breakdown */}
                <div className="rd-bk-review-card">
                  <div className="rd-bk-review-card-head">
                    <span>
                      <Gamepad2 size={13} className="rd-bk-inline-ico" /> Selected Gaming Setups ({selectedEntries.length})
                    </span>
                    <button
                      type="button"
                      className="rd-bk-edit-link"
                      onClick={() => returnToSelectStep('SETUPS')}
                    >
                      Edit Setups
                    </button>
                  </div>
                  {selectedEntries.map((entry) => (
                    <div key={entry.stationId} className="rd-bk-review-line">
                      <span>
                        <strong>{entry.name}</strong> · {entry.rule.platform} · {entry.playerCount}P (
                        {autoSchedule.durationLabel})
                      </span>
                      <strong className="tabular-nums">{formatInrAmount(entry.chargeInr)}</strong>
                    </div>
                  ))}
                  <div className="rd-bk-review-line is-total">
                    <span>Gaming Subtotal</span>
                    <strong className="tabular-nums">{formatInrAmount(gamingSubtotalInr)}</strong>
                  </div>
                </div>

                {/* Pre-ordered Food Breakdown */}
                <div className="rd-bk-review-card">
                  <div className="rd-bk-review-card-head">
                    <span>
                      <UtensilsCrossed size={13} className="rd-bk-inline-ico" /> Pre-ordered Food
                    </span>
                    <button
                      type="button"
                      className="rd-bk-edit-link"
                      onClick={() => returnToSelectStep('FOOD')}
                    >
                      {foodSummary.lines.length > 0 ? 'Edit Food' : 'Add Food'}
                    </button>
                  </div>

                  {foodSummary.lines.length === 0 ? (
                    <span className="rd-bk-muted">No food added</span>
                  ) : (
                    <>
                      {foodSummary.lines.map((line) => (
                        <div key={line.itemId} className="rd-bk-review-line">
                          <span className="rd-bk-review-food-item">
                            <strong>{line.name}</strong>
                            {line.itemType === 'ADD_ON' && (
                              <span className="rd-bk-food-addon-tag">Add-on</span>
                            )}
                            <em className="tabular-nums">
                              Qty {line.quantity}
                              {line.unitPriceInr !== null ? ` × ${formatInrAmount(line.unitPriceInr)}` : ''}
                            </em>
                          </span>
                          <strong className="tabular-nums">
                            {line.lineTotalInr !== null ? formatInrAmount(line.lineTotalInr) : 'At billing'}
                          </strong>
                        </div>
                      ))}
                      <div className="rd-bk-review-line is-total">
                        <span>Food Subtotal ({foodSummary.totalQuantity} qty)</span>
                        <strong className="tabular-nums">
                          {foodSummary.pricedSubtotalInr > 0
                            ? `${formatInrAmount(foodSummary.pricedSubtotalInr)}${foodSummary.hasUnpricedItems ? '+' : ''}`
                            : 'At session billing'}
                        </strong>
                      </div>
                    </>
                  )}
                </div>
              </div>

              {/* Complete Bill Summary & Counter Advance Payment */}
              <div className="rd-bk-cost-sheet">
                <div className="rd-bk-cost-group">
                  <span className="rd-bk-cost-heading">Complete Bill Summary</span>
                  <div className="rd-bk-cost-row">
                    <span>
                      Gaming Charges ({selectedEntries.length}{' '}
                      {selectedEntries.length === 1 ? 'setup' : 'setups'} · {autoSchedule.durationLabel})
                    </span>
                    <strong className="tabular-nums">{formatInrAmount(gamingSubtotalInr)}</strong>
                  </div>
                  <div className="rd-bk-cost-row">
                    <span>
                      Food Charges ({foodSummary.totalQuantity}{' '}
                      {foodSummary.totalQuantity === 1 ? 'item' : 'items'})
                    </span>
                    <strong className="tabular-nums">
                      {foodSummary.itemCount === 0
                        ? '₹0'
                        : foodSummary.pricedSubtotalInr > 0
                          ? `${formatInrAmount(foodSummary.pricedSubtotalInr)}${foodSummary.hasUnpricedItems ? '+' : ''}`
                          : 'At session billing'}
                    </strong>
                  </div>
                </div>

                <div className="rd-bk-cost-total-row">
                  <span>Total Booking Amount</span>
                  <strong className="tabular-nums">
                    {formatInrAmount(estimatedTotalInr)}
                    {foodSummary.hasUnpricedItems ? '+' : ''}
                  </strong>
                </div>

                <div className="rd-bk-payment-box">
                  <div className="rd-bk-field">
                    <label>Advance Payment Status</label>
                    <div className="rd-bk-pay-toggle">
                      <button
                        type="button"
                        className={`rd-bk-pay-option is-unpaid ${paymentStatus !== 'PAID' ? 'is-selected' : ''}`}
                        onClick={() => setPaymentStatus('UNPAID')}
                      >
                        <CreditCard size={15} />
                        <span>Unpaid / Pay at Desk</span>
                      </button>
                      <button
                        type="button"
                        className={`rd-bk-pay-option is-paid ${paymentStatus === 'PAID' ? 'is-selected' : ''}`}
                        onClick={() => setPaymentStatus('PAID')}
                      >
                        <CheckCircle2 size={15} />
                        <span>Paid / Advance Collected</span>
                      </button>
                    </div>
                  </div>

                  <div className="rd-bk-field">
                    <label htmlFor="bk-advance-amount">Advance Paid Amount (Optional, INR)</label>
                    <div className="rd-bk-input-wrap">
                      <span className="rd-bk-input-prefix">₹</span>
                      <input
                        id="bk-advance-amount"
                        type="number"
                        inputMode="numeric"
                        min={0}
                        max={1000000}
                        step={1}
                        value={amountInput}
                        onChange={(e) => setAmountInput(e.target.value)}
                        placeholder="0"
                      />
                    </div>
                    {!amountValidation.valid && (
                      <p className="rd-bk-field-error" role="alert">
                        {amountValidation.error}
                      </p>
                    )}
                  </div>

                  <div className="rd-bk-balance-strip">
                    <div>
                      <span>Advance Paid</span>
                      <strong className="tabular-nums">
                        {advancePaidInr > 0 ? formatBookingAmountDisplay(advancePaidInr) : '₹0'}
                      </strong>
                    </div>
                    <div>
                      <span>Remaining Balance</span>
                      <strong className="tabular-nums is-accent">
                        {formatInrAmount(remainingBalanceInr)}
                        {foodSummary.hasUnpricedItems ? '+' : ''}
                      </strong>
                    </div>
                  </div>
                </div>
              </div>

              {/* Final Step 2 Footer Actions */}
              <footer className="rd-bk-wizard-footer">
                <button
                  type="button"
                  className="rd-bk-secondary-btn"
                  disabled={submitting}
                  onClick={() => returnToSelectStep()}
                >
                  <ArrowLeft size={15} />
                  <span>Back to Selection</span>
                </button>
                <button
                  type="button"
                  id="btn-confirm-booking-submit"
                  className="rd-bk-primary-btn"
                  disabled={submitting || !autoSchedule.valid || !amountValidation.valid}
                  onClick={() => void handleConfirmBooking()}
                >
                  <CheckCircle2 size={16} />
                  <span>
                    {submitting
                      ? 'Saving Booking...'
                      : isEditMode
                        ? 'Save Booking Changes'
                        : 'Confirm Booking'}
                  </span>
                </button>
              </footer>
            </div>
          )}
        </section>

        {/* Desktop Sticky Live Summary Rail */}
        <aside className="rd-bk-summary-rail" aria-label="Live booking summary">
          <h3>Booking Summary</h3>
          <div className="rd-bk-rail-rows">
            <div className="rd-bk-rail-row">
              <span>Customer</span>
              <strong>{resolvedCustomerName}</strong>
            </div>
            <div className="rd-bk-rail-row">
              <span>Schedule</span>
              <strong className="tabular-nums">
                {autoSchedule.startTimeLabel} → {autoSchedule.endTimeLabel}
              </strong>
            </div>
            <div className="rd-bk-rail-row">
              <span>Date</span>
              <strong>{autoSchedule.dateLabel} · IST</strong>
            </div>
            <div className="rd-bk-rail-row">
              <span>Duration</span>
              <strong className="tabular-nums">{autoSchedule.durationLabel}</strong>
            </div>
            <div className="rd-bk-rail-row">
              <span>Setups</span>
              <strong>
                {selectedEntries.length === 0
                  ? 'None selected'
                  : selectedEntries.map((e) => `${e.name} (${e.playerCount}P)`).join(', ')}
              </strong>
            </div>
            <div className="rd-bk-rail-row">
              <span>Food</span>
              <strong>
                {foodSummary.itemCount === 0
                  ? 'No food added'
                  : `${foodSummary.totalQuantity} qty (${formatInrAmount(foodSummary.pricedSubtotalInr)})`}
              </strong>
            </div>
          </div>

          <div className="rd-bk-rail-totals">
            <div className="rd-bk-rail-row">
              <span>Gaming Subtotal</span>
              <strong className="tabular-nums">{formatInrAmount(gamingSubtotalInr)}</strong>
            </div>
            <div className="rd-bk-rail-row">
              <span>Food Subtotal</span>
              <strong className="tabular-nums">
                {foodSummary.itemCount === 0
                  ? '₹0'
                  : foodSummary.pricedSubtotalInr > 0
                    ? `${formatInrAmount(foodSummary.pricedSubtotalInr)}${foodSummary.hasUnpricedItems ? '+' : ''}`
                    : 'At billing'}
              </strong>
            </div>
            {advancePaidInr > 0 && (
              <div className="rd-bk-rail-row">
                <span>Advance Paid</span>
                <strong className="tabular-nums">{formatInrAmount(advancePaidInr)}</strong>
              </div>
            )}
            <div className="rd-bk-rail-grand">
              <span>{advancePaidInr > 0 ? 'Remaining Balance' : 'Total Amount'}</span>
              <strong className="tabular-nums">
                {formatInrAmount(advancePaidInr > 0 ? remainingBalanceInr : estimatedTotalInr)}
                {foodSummary.hasUnpricedItems ? '+' : ''}
              </strong>
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
};
