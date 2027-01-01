import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Info,
  Minus,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Square,
  Trash2,
  Utensils,
  X,
} from 'lucide-react';
import {
  getPublicSetupName,
  type ConsolidatedSessionFoodSummary,
  type GameSession,
  type SessionBill,
  type SessionFoodCatalogItem,
  type SessionFoodCategory,
  type SessionFoodOrder,
} from '@rd-dashboard/shared';
import {
  attemptAutoPrintSessionBill,
  fetchSessionConsolidatedFood,
  fetchSessionFoodMenu,
  finalizeSessionBill,
  saveSessionBillingDraft,
  saveSessionFoodOrders,
  type SessionBillPrintOutcome,
} from '../../services/sessionBillingApi.ts';
import {
  fetchRealtimeSession,
  subscribeBookingFoodCatalogChanges,
} from '../../services/api.ts';
import {
  calculateAuthoritativePlayedSeconds,
  calculateTotalAmountInr,
  consolidateSessionFoodItems,
  formatSessionPlayedDuration,
  parseGameChargeDraftInput,
  parseSessionGameplayAmountInput,
} from '../../utils/sessionBilling.ts';
import { formatHHMMSS } from '../../utils/timeFormat.js';
import { SessionBillReceiptModal } from '../session/SessionBillReceiptModal.tsx';
import { FoodProductCard } from '../food/FoodProductCard.tsx';
import {
  hydrateFoodItemsWithMedia,
  subscribeFoodCatalogChanged,
} from '../../services/foodMediaStore.ts';
import { cryptoRandomHex } from '../../utils/cryptoRandom.ts';
import '../../styles/session-billing.css';
import '../../styles/food-catalogue.css';

export interface SessionFoodViewProps {
  sessionId: string;
  sessions: readonly GameSession[];
  onBackToSessions: () => void;
  onSessionFoodSaved?: (sessionId: string, updatedOrders: SessionFoodOrder[]) => void;
  onSessionFinalized?: () => void;
}

type CategoryFilter = 'all' | SessionFoodCategory;

function formatDraftTimestamp(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toLocaleTimeString('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  });
}

function createIdempotencyMutationId(prefix: string, sessionId: string): string {
  return `${prefix}_${sessionId}_${Date.now().toString(36)}_${cryptoRandomHex(4)}`;
}

export function SessionFoodView({
  sessionId,
  sessions,
  onBackToSessions,
  onSessionFoodSaved,
  onSessionFinalized,
}: SessionFoodViewProps) {
  const liveMatch = useMemo(
    () => sessions.find((item) => item.id === sessionId) ?? null,
    [sessions, sessionId],
  );

  const [fetchedSession, setFetchedSession] = useState<GameSession | null>(liveMatch);
  const [catalog, setCatalog] = useState<SessionFoodCatalogItem[]>([]);
  const [menuError, setMenuError] = useState<string | null>(null);
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [initialDbQuantities, setInitialDbQuantities] = useState<Record<string, number>>({});
  const [bookingFoodOverrides, setBookingFoodOverrides] = useState<Record<string, number>>({});
  const [serverSummary, setServerSummary] = useState<ConsolidatedSessionFoodSummary | null>(null);
  const [gameChargeInput, setGameChargeInput] = useState<string>('');
  const [isDirtyDraft, setIsDirtyDraft] = useState<boolean>(false);
  const isDirtyDraftRef = useRef<boolean>(false);
  const [draftSavedAtIso, setDraftSavedAtIso] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  const [finalizing, setFinalizing] = useState<boolean>(false);
  const [hasAttemptedFinalize, setHasAttemptedFinalize] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [pendingSaveMutation, setPendingSaveMutation] = useState<{ signature: string; mutationId: string } | null>(null);
  const [pendingFinalizeMutation, setPendingFinalizeMutation] = useState<{ signature: string; mutationId: string } | null>(null);
  const [finalizedOutcome, setFinalizedOutcome] = useState<{ bill: SessionBill; errorMessage?: string | null } | null>(null);
  const [selectedDetailItem, setSelectedDetailItem] = useState<SessionFoodCatalogItem | null>(null);

  const session = liveMatch ?? fetchedSession;

  const setDirtyFlag = useCallback((dirty: boolean) => {
    isDirtyDraftRef.current = dirty;
    setIsDirtyDraft(dirty);
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const refreshLiveMenuOnly = useCallback(async () => {
    try {
      const menuRes = await fetchSessionFoodMenu();
      setCatalog(hydrateFoodItemsWithMedia(menuRes));
      setMenuError(null);
    } catch (err: any) {
      setMenuError(err?.message || 'Unable to load live food menu.');
    }
  }, []);

  useEffect(() => {
    const unsubServer = subscribeBookingFoodCatalogChanges(() => {
      void refreshLiveMenuOnly();
    });
    const unsubMedia = subscribeFoodCatalogChanged(() => {
      setCatalog((prev) => hydrateFoodItemsWithMedia(prev));
      void refreshLiveMenuOnly();
    });
    return () => {
      unsubServer();
      unsubMedia();
    };
  }, [refreshLiveMenuOnly]);

  const loadInitialSessionBilling = useCallback(async () => {
    setLoading(true);
    setError(null);
    setMenuError(null);
    try {
      const [menuResult, sessionRes, consolidatedRes] = await Promise.all([
        fetchSessionFoodMenu()
          .then((items) => ({ ok: true as const, items }))
          .catch((err: any) => ({
            ok: false as const,
            message: err?.message || 'Unable to load live food menu and prices.',
          })),
        fetchRealtimeSession(sessionId).catch(() => null),
        fetchSessionConsolidatedFood(sessionId).catch(() => null),
      ]);

      if (menuResult.ok) {
        setCatalog(hydrateFoodItemsWithMedia(menuResult.items));
      } else {
        setCatalog([]);
        setMenuError(menuResult.message);
      }

      const resolvedSession = sessionRes ?? liveMatch ?? null;
      if (sessionRes) {
        setFetchedSession(sessionRes);
      }

      if (consolidatedRes) {
        setServerSummary(consolidatedRes);
      }

      if (!isDirtyDraftRef.current) {
        const nextQty: Record<string, number> = {};
        if (resolvedSession?.foodOrders?.length) {
          for (const order of resolvedSession.foodOrders) {
            nextQty[order.foodItemId] = order.quantity;
          }
        }
        if (consolidatedRes) {
          for (const line of consolidatedRes.lines) {
            if (line.sessionQuantity > 0) {
              nextQty[line.foodItemId] = line.sessionQuantity;
            }
          }
        }
        setQuantities(nextQty);
        setInitialDbQuantities(nextQty);

        const nextOverrides =
          consolidatedRes?.bookingFoodOverrides
            ?? resolvedSession?.billingDraft?.bookingFoodOverrides
            ?? {};
        setBookingFoodOverrides({ ...nextOverrides });

        const savedCharge =
          consolidatedRes?.gameChargeInr
          ?? resolvedSession?.billingDraft?.gameChargeInr
          ?? null;
        setGameChargeInput(savedCharge !== null && savedCharge !== undefined ? String(savedCharge) : '');
        setDraftSavedAtIso(
          consolidatedRes?.draftUpdatedAtIso
            ?? resolvedSession?.billingDraft?.updatedAtIso
            ?? null,
        );
      }
    } catch (err: any) {
      setError(err?.message || 'Unable to load session billing data.');
    } finally {
      setLoading(false);
    }
  }, [sessionId]);

  useEffect(() => {
    setDirtyFlag(false);
    setPendingSaveMutation(null);
    setPendingFinalizeMutation(null);
    setHasAttemptedFinalize(false);
    setSaveNotice(null);
    void loadInitialSessionBilling();
  }, [sessionId, loadInitialSessionBilling, setDirtyFlag]);

  // Smoothly reflect remote draft saves only when the staff member has no unsaved edits
  useEffect(() => {
    if (!liveMatch || isDirtyDraftRef.current) return;
    if (liveMatch.billingDraft?.updatedAtIso && liveMatch.billingDraft.updatedAtIso !== draftSavedAtIso) {
      const charge = liveMatch.billingDraft.gameChargeInr;
      setGameChargeInput(charge !== null && charge !== undefined ? String(charge) : '');
      setBookingFoodOverrides({ ...(liveMatch.billingDraft.bookingFoodOverrides ?? {}) });
      setDraftSavedAtIso(liveMatch.billingDraft.updatedAtIso ?? null);
    }
  }, [liveMatch, draftSavedAtIso]);

  const dynamicCategories = useMemo(() => {
    const map = new Map<string, { id: string; label: string; sortOrder: number }>();
    for (const item of catalog) {
      const id = item.categoryId || item.category;
      if (!id || map.has(id)) continue;
      map.set(id, {
        id,
        label: item.categoryName || item.categoryLabel || id,
        sortOrder: item.categorySortOrder ?? 999,
      });
    }
    return Array.from(map.values()).sort(
      (a, b) => a.sortOrder - b.sortOrder || a.label.localeCompare(b.label),
    );
  }, [catalog]);

  useEffect(() => {
    if (
      categoryFilter !== 'all'
      && !dynamicCategories.some((c) => c.id === categoryFilter)
    ) {
      setCategoryFilter('all');
    }
  }, [categoryFilter, dynamicCategories]);

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const filteredCatalog = useMemo(
    () =>
      catalog.filter((item) => {
        const catId = item.categoryId || item.category;
        if (categoryFilter !== 'all' && catId !== categoryFilter) return false;
        if (!normalizedQuery) return true;
        const hay = `${item.name} ${item.categoryName || item.categoryLabel} ${item.itemType === 'ADD_ON' ? 'add-on addon extra' : ''}`.toLowerCase();
        return hay.includes(normalizedQuery);
      }),
    [catalog, categoryFilter, normalizedQuery],
  );

  const regularFilteredItems = useMemo(
    () => filteredCatalog.filter((item) => item.itemType !== 'ADD_ON'),
    [filteredCatalog],
  );

  const addOnFilteredItems = useMemo(
    () => filteredCatalog.filter((item) => item.itemType === 'ADD_ON'),
    [filteredCatalog],
  );

  const currentSessionOrdersDraft = useMemo<SessionFoodOrder[]>(() => {
    const byId = new Map(catalog.map((item) => [item.id, item]));
    const nowIso = new Date().toISOString();
    return Object.entries(quantities)
      .filter(([, qty]) => qty > 0)
      .map(([foodItemId, quantity]) => {
        const meta = byId.get(foodItemId);
        return {
          id: `draft_${foodItemId}`,
          sessionId: session?.id || sessionId,
          foodItemId,
          foodName: meta?.name || foodItemId,
          category: meta?.categoryId || meta?.category || 'uncategorized',
          categoryLabel: meta?.categoryName || meta?.categoryLabel || 'Menu',
          categoryIdSnapshot: meta?.categoryId || meta?.category || 'uncategorized',
          itemTypeSnapshot: meta?.itemType ?? 'FOOD',
          quantity,
          source: 'SESSION',
          createdAt: nowIso,
          updatedAt: nowIso,
        };
      });
  }, [catalog, quantities, session?.id, sessionId]);

  const effectiveBookingFoodItems = useMemo(() => {
    if (!serverSummary) return [];
    const reconstructed: Array<{
      itemId: string;
      name: string;
      quantity: number;
      categoryId: string;
      categoryName: string;
      itemType: 'FOOD' | 'ADD_ON';
    }> = [];
    for (const line of serverSummary.lines) {
      const origQty = line.originalBookingQuantity ?? line.bookingQuantity;
      if (origQty > 0) {
        reconstructed.push({
          itemId: line.foodItemId,
          name: line.foodName,
          quantity: origQty,
          categoryId: line.categoryId,
          categoryName: line.categoryName,
          itemType: line.itemType,
        });
      }
    }
    for (const removed of serverSummary.removedBookingFoodLines ?? []) {
      if (removed.originalBookingQuantity > 0) {
        reconstructed.push({
          itemId: removed.foodItemId,
          name: removed.foodName,
          quantity: removed.originalBookingQuantity,
          categoryId: removed.categoryId,
          categoryName: removed.categoryName,
          itemType: removed.itemType,
        });
      }
    }
    return reconstructed;
  }, [serverSummary]);

  const consolidatedPreview = useMemo<ConsolidatedSessionFoodSummary>(() => {
    return consolidateSessionFoodItems({
      sessionId: session?.id || sessionId,
      bookingId: session?.bookingId ?? serverSummary?.bookingId ?? null,
      bookingGroupId: session?.groupId ?? serverSummary?.bookingGroupId ?? null,
      bookingFoodAlreadyClaimedByBillNumber: serverSummary?.bookingFoodAlreadyClaimedByBillNumber ?? null,
      bookingFoodItems: effectiveBookingFoodItems,
      bookingFoodOverrides,
      sessionFoodOrders: currentSessionOrdersDraft,
      catalog,
    });
  }, [
    session?.id,
    session?.bookingId,
    session?.groupId,
    sessionId,
    serverSummary,
    effectiveBookingFoodItems,
    bookingFoodOverrides,
    currentSessionOrdersDraft,
    catalog,
  ]);

  const setItemQuantity = (foodItemId: string, nextQty: number) => {
    setSaveNotice(null);
    setError(null);
    setPendingSaveMutation(null);
    setPendingFinalizeMutation(null);
    const meta = catalog.find((c) => c.id === foodItemId);
    const hasPrice = Boolean(meta && meta.priceInr !== null && meta.priceInr > 0);
    const maxUnpricedQty = initialDbQuantities[foodItemId] ?? 0;
    const requestedQty = Math.trunc(nextQty);
    if (!hasPrice && requestedQty > maxUnpricedQty) {
      setError(`Cannot order "${meta?.name || foodItemId}" until an approved price is configured.`);
      return;
    }
    setDirtyFlag(true);
    setQuantities((prev) => {
      const updated = { ...prev };
      if (requestedQty <= 0) {
        delete updated[foodItemId];
      } else {
        updated[foodItemId] = Math.min(999, requestedQty);
      }
      return updated;
    });
  };

  const adjustConsolidatedLineQuantity = (
    foodItemId: string,
    delta: number,
  ) => {
    const line = consolidatedPreview.lines.find((item) => item.foodItemId === foodItemId);
    if (!line) return;
    setSaveNotice(null);
    setError(null);
    setPendingSaveMutation(null);
    setPendingFinalizeMutation(null);
    setDirtyFlag(true);

    if (delta > 0) {
      const origBooking = line.originalBookingQuantity ?? line.bookingQuantity;
      if (line.bookingQuantity < origBooking) {
        setBookingFoodOverrides((prev) => {
          const next = { ...prev };
          const updatedBookingQty = Math.min(origBooking, line.bookingQuantity + delta);
          if (updatedBookingQty >= origBooking) {
            delete next[foodItemId];
          } else {
            next[foodItemId] = updatedBookingQty;
          }
          return next;
        });
        return;
      }
      setItemQuantity(foodItemId, (quantities[foodItemId] ?? 0) + delta);
      return;
    }

    // Decrease or remove: reduce Running Session qty first before overriding Advance Booking portion
    const absDelta = Math.abs(delta);
    const currentSessionQty = quantities[foodItemId] ?? 0;
    if (currentSessionQty >= absDelta) {
      setItemQuantity(foodItemId, currentSessionQty - absDelta);
      return;
    }

    const remainderFromBooking = absDelta - currentSessionQty;
    if (currentSessionQty > 0) {
      setQuantities((prev) => {
        const updated = { ...prev };
        delete updated[foodItemId];
        return updated;
      });
    }

    if (line.bookingQuantity > 0) {
      const nextBookingQty = Math.max(0, line.bookingQuantity - remainderFromBooking);
      setBookingFoodOverrides((prev) => ({
        ...prev,
        [foodItemId]: nextBookingQty,
      }));
    }
  };

  const removeConsolidatedLineFromDraft = (foodItemId: string) => {
    const line = consolidatedPreview.lines.find((item) => item.foodItemId === foodItemId);
    if (!line) return;
    setSaveNotice(null);
    setError(null);
    setPendingSaveMutation(null);
    setPendingFinalizeMutation(null);
    setDirtyFlag(true);

    if ((quantities[foodItemId] ?? 0) > 0) {
      setQuantities((prev) => {
        const updated = { ...prev };
        delete updated[foodItemId];
        return updated;
      });
    }
    if ((line.originalBookingQuantity ?? line.bookingQuantity) > 0) {
      setBookingFoodOverrides((prev) => ({
        ...prev,
        [foodItemId]: 0,
      }));
    }
  };

  const restoreRemovedBookingLine = (foodItemId: string) => {
    setSaveNotice(null);
    setError(null);
    setPendingSaveMutation(null);
    setPendingFinalizeMutation(null);
    setDirtyFlag(true);
    setBookingFoodOverrides((prev) => {
      const updated = { ...prev };
      delete updated[foodItemId];
      return updated;
    });
  };

  const parsedDraftCharge = useMemo(
    () => parseGameChargeDraftInput(gameChargeInput),
    [gameChargeInput],
  );
  const parsedFinalGameCharge = useMemo(
    () => parseSessionGameplayAmountInput(gameChargeInput),
    [gameChargeInput],
  );

  const foodSubtotalInr = consolidatedPreview.foodSubtotalInr;
  const liveTotalAmountInr = parsedFinalGameCharge.valid
    ? calculateTotalAmountInr(parsedFinalGameCharge.amountInr, foodSubtotalInr)
    : calculateTotalAmountInr(0, foodSubtotalInr);

  const buildSessionFoodItemsPayload = () =>
    Object.entries(quantities)
      .filter(([, qty]) => qty > 0)
      .map(([foodItemId, quantity]) => ({ foodItemId, quantity }));

  const handleSaveDraft = async () => {
    if (!session || saving || finalizing) return;
    setError(null);
    setSaveNotice(null);

    if (!parsedDraftCharge.valid) {
      setError(parsedDraftCharge.error);
      return;
    }

    const itemsPayload = buildSessionFoodItemsPayload();
    const unpricedNewEntry = consolidatedPreview.lines.find(
      (line) => !line.isPriceConfigured && line.sessionQuantity > (initialDbQuantities[line.foodItemId] ?? 0),
    );
    if (unpricedNewEntry) {
      setError(`Cannot save "${unpricedNewEntry.foodName}" without an approved configured price.`);
      return;
    }

    const signature = JSON.stringify({
      sessionId: session.id,
      version: session.version ?? null,
      gameChargeInr: parsedDraftCharge.amountInr,
      items: itemsPayload,
      overrides: bookingFoodOverrides,
    });
    const mutationId =
      pendingSaveMutation && pendingSaveMutation.signature === signature
        ? pendingSaveMutation.mutationId
        : createIdempotencyMutationId('sbd', session.id);

    if (!pendingSaveMutation || pendingSaveMutation.signature !== signature) {
      setPendingSaveMutation({ signature, mutationId });
    }

    const prevSavedCharge =
      serverSummary?.gameChargeInr
      ?? session.billingDraft?.gameChargeInr
      ?? null;
    const prevSavedOverrides =
      serverSummary?.bookingFoodOverrides
      ?? session.billingDraft?.bookingFoodOverrides
      ?? {};
    const requiresBillingDraftRpc =
      parsedDraftCharge.amountInr !== null
      || prevSavedCharge !== null
      || Object.keys(bookingFoodOverrides).length > 0
      || Object.keys(prevSavedOverrides).length > 0;

    setSaving(true);
    try {
      if (!requiresBillingDraftRpc) {
        const savedOrdersRes = await saveSessionFoodOrders({
          sessionId: session.id,
          mode: 'SET',
          items: itemsPayload,
          mutationId,
        });
        setPendingSaveMutation(null);
        setDirtyFlag(false);
        if (savedOrdersRes.session) {
          setFetchedSession(savedOrdersRes.session);
        }
        const nextInitial: Record<string, number> = {};
        for (const ord of savedOrdersRes.foodOrders) {
          nextInitial[ord.foodItemId] = ord.quantity;
        }
        setInitialDbQuantities(nextInitial);
        setQuantities(nextInitial);
        setDraftSavedAtIso(new Date().toISOString());
        onSessionFoodSaved?.(session.id, [...savedOrdersRes.foodOrders]);

        const setupLabel = session.tokenDisplay || getPublicSetupName(session.stationId, session.stationName);
        setSaveNotice(
          savedOrdersRes.foodOrders.length > 0
            ? `Saved ${savedOrdersRes.foodOrders.length} food ${savedOrdersRes.foodOrders.length === 1 ? 'item' : 'items'} against ${setupLabel}. Session timer continues running.`
            : 'Cleared additional session food items. Session remains running.',
        );
      } else {
        const saved = await saveSessionBillingDraft({
          sessionId: session.id,
          expectedVersion: session.version,
          gameChargeInr: parsedDraftCharge.amountInr,
          sessionFoodItems: itemsPayload,
          bookingFoodOverrides,
          mutationId,
        });

        setPendingSaveMutation(null);
        setDirtyFlag(false);
        if (saved.session) {
          setFetchedSession(saved.session);
        }
        setServerSummary(saved.consolidatedFood);
        const nextInitial: Record<string, number> = {};
        for (const ord of saved.foodOrders) {
          nextInitial[ord.foodItemId] = ord.quantity;
        }
        setInitialDbQuantities(nextInitial);
        setQuantities(nextInitial);
        setBookingFoodOverrides({ ...(saved.draft.bookingFoodOverrides ?? {}) });
        setDraftSavedAtIso(saved.draft.updatedAtIso || new Date().toISOString());
        onSessionFoodSaved?.(session.id, [...saved.foodOrders]);

        const setupLabel = session.tokenDisplay || getPublicSetupName(session.stationId, session.stationName);
        setSaveNotice(
          `Draft saved for ${setupLabel} — Game Charge: ${
            saved.draft.gameChargeInr !== null ? `₹${saved.draft.gameChargeInr}` : 'Not set'
          } • Food Items: ${saved.consolidatedFood.lines.length}. Session timer remains running.`,
        );
      }
    } catch (err: any) {
      setError(err?.message || 'Could not save billing draft. Click Save to retry safely.');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveAndEndSession = async () => {
    if (!session || saving || finalizing) return;
    setHasAttemptedFinalize(true);
    setError(null);
    setSaveNotice(null);

    if (!parsedFinalGameCharge.valid) {
      setError(parsedFinalGameCharge.error);
      return;
    }

    if (!consolidatedPreview.canFinalize) {
      setError(consolidatedPreview.blockingIssues[0] || 'Resolve pending food prices before finalizing.');
      return;
    }

    const itemsPayload = buildSessionFoodItemsPayload();
    const signature = JSON.stringify({
      sessionId: session.id,
      version: session.version ?? null,
      gameChargeInr: parsedFinalGameCharge.amountInr,
      items: itemsPayload,
      overrides: bookingFoodOverrides,
    });
    const mutationId =
      pendingFinalizeMutation && pendingFinalizeMutation.signature === signature
        ? pendingFinalizeMutation.mutationId
        : createIdempotencyMutationId('sbf', session.id);

    if (!pendingFinalizeMutation || pendingFinalizeMutation.signature !== signature) {
      setPendingFinalizeMutation({ signature, mutationId });
    }

    setFinalizing(true);
    try {
      const finalized = await finalizeSessionBill({
        sessionId: session.id,
        expectedVersion: session.version,
        gameChargeInr: parsedFinalGameCharge.amountInr,
        gameplayAmountInr: parsedFinalGameCharge.amountInr,
        sessionFoodItems: itemsPayload,
        bookingFoodOverrides,
        mutationId,
      });

      setPendingFinalizeMutation(null);
      setDirtyFlag(false);
      setFetchedSession(finalized.session);

      let printOutcome: SessionBillPrintOutcome | null = null;
      try {
        printOutcome = await attemptAutoPrintSessionBill(finalized.bill);
      } catch {
        printOutcome = null;
      }

      const finalBill = printOutcome?.bill ?? finalized.bill;
      const notice =
        printOutcome && printOutcome.printStatus !== 'PRINTED'
          ? printOutcome.errorMessage
          : null;

      setFinalizedOutcome({ bill: finalBill, errorMessage: notice });
    } catch (err: any) {
      setError(err?.message || 'Failed to finalize bill and end session. Session remains running.');
    } finally {
      setFinalizing(false);
    }
  };

  if (finalizedOutcome) {
    return (
      <SessionBillReceiptModal
        bill={finalizedOutcome.bill}
        mode="POST_CLOSE"
        initialNotice={finalizedOutcome.errorMessage}
        onClose={() => {
          setFinalizedOutcome(null);
          onSessionFinalized?.();
          onBackToSessions();
        }}
        onBillUpdated={(updated) =>
          setFinalizedOutcome((prev) => (prev ? { ...prev, bill: updated } : null))
        }
      />
    );
  }

  if (!loading && !session) {
    return (
      <div className="session-food-page view-container">
        <div className="session-food-hero">
          <div className="session-food-hero-copy">
            <button
              id="btn-back-to-session"
              type="button"
              className="session-food-back-btn"
              onClick={onBackToSessions}
            >
              <ArrowLeft size={16} />
              <span>Back to Session</span>
            </button>
            <span className="session-food-eyebrow">SESSION BILLING &amp; FOOD</span>
            <div className="session-food-title-row">
              <h1>Session Not Active</h1>
            </div>
            <p style={{ color: 'var(--text-secondary)', fontSize: '0.88rem', margin: 0 }}>
              This running session could not be found or has already been closed.
            </p>
          </div>
        </div>
      </div>
    );
  }

  const playedSeconds = session ? calculateAuthoritativePlayedSeconds(session, nowMs) : 0;
  const setupName = session ? getPublicSetupName(session.stationId, session.stationName) : '—';
  const isPaused = Boolean(session && (session.isPaused || session.status === 'paused'));
  const sessionClosed = Boolean(session && session.status !== 'active' && session.status !== 'paused');
  const savedTimeText = formatDraftTimestamp(draftSavedAtIso);

  return (
    <div className="session-food-page view-container" data-testid="session-food-page">
      <section className="session-food-hero">
        <div className="session-food-hero-copy">
          <button
            id="btn-back-to-session"
            type="button"
            className="session-food-back-btn"
            onClick={onBackToSessions}
          >
            <ArrowLeft size={16} />
            <span>Back to Session</span>
          </button>
          <span className="session-food-eyebrow">RUNNING SESSION BILLING</span>
          <div className="session-food-title-row">
            <Utensils size={20} color="var(--accent-cyan)" />
            <h1>Session Billing &amp; Food Items</h1>
            {session?.tokenDisplay && (
              <span className="session-source-chip" style={{ fontSize: '0.78rem', padding: '2px 8px' }}>
                {session.tokenDisplay}
              </span>
            )}
            <span
              className={`session-bill-print-badge ${
                saving || finalizing
                  ? 'is-not-printed'
                  : isDirtyDraft
                    ? 'is-not-printed'
                    : savedTimeText
                      ? 'is-printed'
                      : 'is-not-printed'
              }`}
            >
              {saving
                ? 'Saving Draft...'
                : finalizing
                  ? 'Finalizing Bill...'
                  : isDirtyDraft
                    ? 'Unsaved Draft Changes'
                    : savedTimeText
                      ? `Draft Saved (${savedTimeText})`
                      : 'No Draft Saved Yet'}
            </span>
          </div>
          <p style={{ color: 'var(--text-secondary)', fontSize: '0.84rem', margin: 0 }}>
            Enter Game Charge, manage Food Items, click <strong>Save</strong> to keep the timer running, or click{' '}
            <strong>Save &amp; End Session</strong> to finalize the single immutable bill and close this setup.
          </p>
        </div>
      </section>

      {session && (
        <section className="session-food-context-strip" aria-label="Session Information">
          <div className="session-food-context-card">
            <span className="session-food-context-label">Token Number</span>
            <strong className="session-food-context-value" style={{ color: 'var(--accent-cyan)' }}>
              {session.tokenDisplay || 'No Token'}
            </strong>
            <span className="session-food-context-sub">{session.customerName || 'Walk-in Guest'}</span>
          </div>

          <div className="session-food-context-card">
            <span className="session-food-context-label">Setup Name</span>
            <strong className="session-food-context-value">{setupName}</strong>
            <span className="session-food-context-sub">
              {session.playerCount} {session.playerCount === 1 ? 'Player' : 'Players'} • {session.mode === 'OPEN_TIMER' ? 'Open Timer' : 'Fixed'}
            </span>
          </div>

          <div className="session-food-context-card">
            <span className="session-food-context-label">Session Status</span>
            <strong className="session-food-context-value" style={{ color: isPaused ? 'var(--accent-amber)' : 'var(--accent-emerald)' }}>
              {sessionClosed ? session.status.toUpperCase() : isPaused ? 'PAUSED' : 'RUNNING'}
            </strong>
            <span className="session-food-context-sub">
              {session.bookingId ? 'Origin: Advance Booking' : 'Direct Walk-in Session'}
            </span>
          </div>

          <div className="session-food-context-card">
            <span className="session-food-context-label">Actual Elapsed Duration</span>
            <strong className="session-food-context-value" style={{ fontFamily: 'var(--font-mono)' }}>
              {formatHHMMSS(playedSeconds)}
            </strong>
            <span className="session-food-context-sub">
              {formatSessionPlayedDuration(playedSeconds)} net active
            </span>
          </div>
        </section>
      )}

      {serverSummary?.bookingFoodAlreadyClaimedByBillNumber && (
        <div className="session-food-notice-banner">
          <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: '2px' }} />
          <div>
            <strong>Group Advance Booking Food Already Billed: </strong>
            <span>
              Original group booking food was already finalized on Session Bill{' '}
              <strong>{serverSummary.bookingFoodAlreadyClaimedByBillNumber}</strong> and will not be double-counted here.
            </span>
          </div>
        </div>
      )}

      {error && (
        <div className="apple-error-banner" role="alert">
          <AlertTriangle size={16} />
          <span>{error}</span>
        </div>
      )}

      {saveNotice && (
        <div className="session-food-success-banner" role="status">
          <CheckCircle2 size={16} />
          <span>{saveNotice}</span>
        </div>
      )}

      <div className="session-food-workspace">
        {/* Left Column: Food Items Selection & Menu */}
        <section className="session-food-catalog-panel" aria-label="Food Items">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
            <h2 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 800 }}>Food Items</h2>
            <span style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>
              {loading ? 'Loading menu...' : `${filteredCatalog.length} catalog items`}
            </span>
          </div>

          {(consolidatedPreview.removedBookingFoodLines?.length ?? 0) > 0 && (
            <div className="session-food-notice-banner" style={{ flexDirection: 'column', gap: '0.45rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontWeight: 700 }}>
                <AlertTriangle size={14} />
                <span>Removed Advance Booking Food (Original booking record preserved):</span>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem' }}>
                {consolidatedPreview.removedBookingFoodLines?.map((rem) => (
                  <button
                    key={rem.foodItemId}
                    type="button"
                    className="btn btn-secondary compact"
                    disabled={loading || sessionClosed || saving || finalizing}
                    onClick={() => restoreRemovedBookingLine(rem.foodItemId)}
                  >
                    <RotateCcw size={12} />
                    <span>Restore {rem.foodName} (Booking x{rem.originalBookingQuantity})</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {menuError && (
            <div className="apple-error-banner" role="alert" style={{ justifyContent: 'space-between' }}>
              <span>{menuError}</span>
              <button
                type="button"
                className="btn btn-secondary compact"
                onClick={() => void refreshLiveMenuOnly()}
              >
                <RefreshCw size={13} />
                <span>Retry Menu</span>
              </button>
            </div>
          )}

          {!loading && !menuError && catalog.some((item) => item.priceInr === null || item.priceInr <= 0) && (
            <div className="session-food-notice-banner" role="note">
              <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: '2px' }} />
              <span>
                Items marked <strong>Price not configured</strong> are disabled for new orders until owner-approved prices are saved.
              </span>
            </div>
          )}

          <div className="session-food-search-bar">
            <Search size={14} className="session-food-search-icon" />
            <input
              type="search"
              className="apple-input session-food-search-input"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search food items, categories, or add-ons..."
              aria-label="Search session food menu"
            />
          </div>

          <div className="session-food-category-tabs" role="tablist" aria-label="Food categories">
            <button
              type="button"
              role="tab"
              aria-selected={categoryFilter === 'all'}
              className={`session-food-cat-tab ${categoryFilter === 'all' ? 'is-active' : ''}`}
              onClick={() => setCategoryFilter('all')}
            >
              All Items ({catalog.length})
            </button>
            {dynamicCategories.map((cat) => (
              <button
                key={cat.id}
                type="button"
                role="tab"
                aria-selected={categoryFilter === cat.id}
                className={`session-food-cat-tab ${categoryFilter === cat.id ? 'is-active' : ''}`}
                onClick={() => setCategoryFilter(cat.id)}
              >
                {cat.label}
              </button>
            ))}
          </div>

          {!loading && catalog.length === 0 && !menuError ? (
            <div className="empty-state-box" style={{ padding: '1.2rem' }}>
              <p className="empty-state-description" style={{ marginBottom: 0 }}>
                No active food or add-on items are currently configured in the menu catalogue.
              </p>
            </div>
          ) : (
            <>
              {regularFilteredItems.length > 0 && (
                <div className="rd-food-catalogue-grid">
                  {regularFilteredItems.map((item) => {
                    const sessionQty = quantities[item.id] ?? 0;
                    const consolidatedLine = consolidatedPreview.lines.find((l) => l.foodItemId === item.id);
                    const bookingQty = consolidatedLine?.bookingQuantity ?? 0;
                    const hasPrice = item.priceInr !== null && item.priceInr > 0;

                    return (
                      <FoodProductCard
                        key={item.id}
                        item={{
                          id: item.id,
                          name: item.name,
                          description: item.description,
                          imageUrl: item.imageUrl,
                          imagePosition: item.imagePosition,
                          imageFit: item.imageFit,
                          categoryName: item.categoryName || item.categoryLabel,
                          itemType: item.itemType,
                          priceInr: item.priceInr,
                          isActive: item.isActive,
                          stockQuantity: item.stockQuantity,
                        }}
                        quantity={sessionQty}
                        disabled={loading || sessionClosed || saving || finalizing}
                        canIncrement={hasPrice && sessionQty < 999}
                        unavailableLabel={!hasPrice ? 'Unpriced' : undefined}
                        priceFallbackLabel="Price not configured"
                        badgeNote={bookingQty > 0 ? `Advance Booking: ${bookingQty}` : null}
                        onAdd={() => setItemQuantity(item.id, 1)}
                        onIncrement={() => setItemQuantity(item.id, sessionQty + 1)}
                        onDecrement={() => setItemQuantity(item.id, sessionQty - 1)}
                        onRemove={() => setItemQuantity(item.id, 0)}
                        testIdAttr={`session-food-card-${item.id}`}
                        actionSlotExtra={
                          <button
                            type="button"
                            className="session-food-qty-btn"
                            style={{ minWidth: '30px', minHeight: '30px' }}
                            aria-label={`View details for ${item.name}`}
                            title="Item details"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedDetailItem(item);
                            }}
                          >
                            <Info size={14} />
                          </button>
                        }
                      />
                    );
                  })}
                </div>
              )}

              {addOnFilteredItems.length > 0 && (
                <div className="session-addons-section" aria-label="Optional extra add-ons">
                  <div className="session-addons-header">
                    <span>Optional Extra Add-ons</span>
                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                      {addOnFilteredItems.length} add-on{addOnFilteredItems.length === 1 ? '' : 's'}
                    </span>
                  </div>
                  <div className="rd-food-catalogue-grid">
                    {addOnFilteredItems.map((item) => {
                      const sessionQty = quantities[item.id] ?? 0;
                      const consolidatedLine = consolidatedPreview.lines.find((l) => l.foodItemId === item.id);
                      const bookingQty = consolidatedLine?.bookingQuantity ?? 0;
                      const hasPrice = item.priceInr !== null && item.priceInr > 0;

                      return (
                        <FoodProductCard
                          key={item.id}
                          item={{
                            id: item.id,
                            name: item.name,
                            description: item.description,
                            imageUrl: item.imageUrl,
                            imagePosition: item.imagePosition,
                            imageFit: item.imageFit,
                            categoryName: item.categoryName || item.categoryLabel,
                            itemType: 'ADD_ON',
                            priceInr: item.priceInr,
                            isActive: item.isActive,
                            stockQuantity: item.stockQuantity,
                          }}
                          quantity={sessionQty}
                          disabled={loading || sessionClosed || saving || finalizing}
                          canIncrement={hasPrice && sessionQty < 999}
                          unavailableLabel={!hasPrice ? 'Unpriced' : undefined}
                          priceFallbackLabel="Price not configured"
                          badgeNote={bookingQty > 0 ? `Advance Booking: ${bookingQty}` : null}
                          onAdd={() => setItemQuantity(item.id, 1)}
                          onIncrement={() => setItemQuantity(item.id, sessionQty + 1)}
                          onDecrement={() => setItemQuantity(item.id, sessionQty - 1)}
                          onRemove={() => setItemQuantity(item.id, 0)}
                          testIdAttr={`session-food-card-${item.id}`}
                          actionSlotExtra={
                            <button
                              type="button"
                              className="session-food-qty-btn"
                              style={{ minWidth: '30px', minHeight: '30px' }}
                              aria-label={`View details for ${item.name}`}
                              title="Item details"
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedDetailItem(item);
                              }}
                            >
                              <Info size={14} />
                            </button>
                          }
                        />
                      );
                    })}
                  </div>
                </div>
              )}

              {regularFilteredItems.length === 0 && addOnFilteredItems.length === 0 && catalog.length > 0 && (
                <div className="empty-state-box" style={{ padding: '1.2rem' }}>
                  <p className="empty-state-description" style={{ marginBottom: 0 }}>
                    No food items match your search or selected category.
                  </p>
                </div>
              )}
            </>
          )}
        </section>

        {/* Right Sticky Panel: Game Charge + Consolidated Food Items + Total Amount + Actions */}
        <aside className="session-food-summary-panel" aria-label="Session Billing Summary">
          {/* A. Game Charge */}
          <section className="session-gameplay-box" aria-label="Game Charge">
            <label
              htmlFor="input-session-food-game-charge"
              className="session-food-context-label"
              style={{ color: 'var(--text-primary)', fontSize: '0.78rem' }}
            >
              Game Charge
            </label>
            <div className="session-gameplay-input-wrap">
              <span>₹</span>
              <input
                id="input-session-food-game-charge"
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                autoComplete="off"
                className="session-gameplay-input"
                placeholder="Enter INR amount"
                value={gameChargeInput}
                disabled={loading || sessionClosed || saving || finalizing}
                onChange={(e) => {
                  setGameChargeInput(e.target.value);
                  setDirtyFlag(true);
                  setError(null);
                  setSaveNotice(null);
                  setPendingSaveMutation(null);
                  setPendingFinalizeMutation(null);
                }}
              />
            </div>
            <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
              Enter manual whole INR charge (0 permitted). Saved with draft without stopping timer.
            </span>
            {((!parsedDraftCharge.valid && gameChargeInput.trim() !== '')
              || (hasAttemptedFinalize && !parsedFinalGameCharge.valid)) && (
              <span style={{ fontSize: '0.74rem', color: 'var(--accent-red)', fontWeight: 700 }}>
                {!parsedDraftCharge.valid
                  ? parsedDraftCharge.error
                  : !parsedFinalGameCharge.valid
                    ? parsedFinalGameCharge.error
                    : ''}
              </span>
            )}
          </section>

          {/* B. Food Items Summary (Advance Booking + Running Session) */}
          <section aria-label="Selected Food Items">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.45rem' }}>
              <h2 style={{ margin: 0, fontSize: '0.96rem', fontWeight: 800 }}>Food Items</h2>
              <span className="session-food-context-sub">
                {consolidatedPreview.lines.length} {consolidatedPreview.lines.length === 1 ? 'item' : 'items'}
              </span>
            </div>

            {!consolidatedPreview.canFinalize && consolidatedPreview.blockingIssues.length > 0 && (
              <div className="session-food-notice-banner" style={{ marginBottom: '0.55rem' }}>
                <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: '2px' }} />
                <span>{consolidatedPreview.blockingIssues.join(' ')}</span>
              </div>
            )}

            {consolidatedPreview.lines.length === 0 ? (
              <div style={{ padding: '0.55rem 0', fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                No food items attached. Add items from the menu or finalize a Game Charge only bill.
              </div>
            ) : (
              <div className="session-food-summary-list">
                {consolidatedPreview.lines.map((line) => (
                  <div key={line.foodItemId} className="session-food-summary-row" style={{ alignItems: 'flex-start' }}>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontWeight: 700, color: 'var(--text-primary)' }}>
                        {line.foodName}
                        {line.itemType === 'ADD_ON' && (
                          <span className="pos-addon-badge" style={{ marginLeft: '0.3rem' }}>Add-on</span>
                        )}
                      </div>
                      <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                        {line.unitPriceInr !== null ? `₹${line.unitPriceInr} x ${line.quantity}` : `Qty ${line.quantity} • Unpriced`}
                      </div>
                      <span className="session-source-chip">
                        {line.bookingQuantity > 0 && line.sessionQuantity > 0
                          ? `Advance Booking: ${line.bookingQuantity} + Running Session: ${line.sessionQuantity}`
                          : line.bookingQuantity > 0
                            ? `Advance Booking: ${line.bookingQuantity}`
                            : `Running Session: ${line.sessionQuantity}`}
                      </span>
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '0.35rem' }}>
                      <strong style={{ fontFamily: 'var(--font-mono)' }}>
                        {line.lineTotalInr !== null ? `₹${line.lineTotalInr}` : '—'}
                      </strong>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}>
                        <button
                          type="button"
                          className="session-food-qty-btn"
                          style={{ minWidth: '28px', minHeight: '28px' }}
                          disabled={loading || sessionClosed || saving || finalizing}
                          aria-label={`Decrease consolidated ${line.foodName}`}
                          onClick={() => adjustConsolidatedLineQuantity(line.foodItemId, -1)}
                        >
                          <Minus size={12} />
                        </button>
                        <button
                          type="button"
                          className="session-food-qty-btn"
                          style={{ minWidth: '28px', minHeight: '28px' }}
                          disabled={loading || sessionClosed || saving || finalizing || !line.isPriceConfigured}
                          aria-label={`Increase consolidated ${line.foodName}`}
                          onClick={() => adjustConsolidatedLineQuantity(line.foodItemId, 1)}
                        >
                          <Plus size={12} />
                        </button>
                        <button
                          type="button"
                          className="session-food-qty-btn"
                          style={{ minWidth: '28px', minHeight: '28px' }}
                          disabled={loading || sessionClosed || saving || finalizing}
                          aria-label={`Remove ${line.foodName} from draft`}
                          onClick={() => removeConsolidatedLineFromDraft(line.foodItemId)}
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* C. Total Amount = Game Charge + Food Subtotal */}
          <section className="session-final-total-card" aria-label="Total Amount">
            <div className="session-final-total-row">
              <span>Game Charge</span>
              <strong style={{ fontFamily: 'var(--font-mono)' }}>
                {parsedFinalGameCharge.valid ? `₹${parsedFinalGameCharge.amountInr}` : 'Not entered'}
              </strong>
            </div>
            <div className="session-final-total-row">
              <span>Food Subtotal</span>
              <strong style={{ fontFamily: 'var(--font-mono)' }}>
                {!consolidatedPreview.canFinalize ? 'Pending Prices' : `₹${foodSubtotalInr}`}
              </strong>
            </div>
            <div className="session-final-total-row is-grand">
              <span>Total Amount</span>
              <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--accent-emerald)' }}>
                {parsedFinalGameCharge.valid && consolidatedPreview.canFinalize
                  ? `₹${liveTotalAmountInr}`
                  : `₹${foodSubtotalInr} + Game`}
              </span>
            </div>
          </section>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.73rem', color: 'var(--text-muted)' }}>
            <Printer size={14} />
            <span>Printing unlocks only after <strong>Save &amp; End Session</strong> succeeds.</span>
          </div>

          <div className="session-food-summary-actions" style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
            <button
              id="btn-save-session-food"
              type="button"
              className="btn btn-action-primary"
              style={{ width: '100%', minHeight: '44px' }}
              disabled={loading || sessionClosed || saving || finalizing}
              onClick={handleSaveDraft}
            >
              <Save size={16} />
              <span>{saving ? 'Saving Draft...' : 'Save'}</span>
            </button>

            <button
              id="btn-save-and-end-session"
              type="button"
              className="btn btn-action-danger"
              style={{ width: '100%', minHeight: '44px' }}
              disabled={
                loading ||
                sessionClosed ||
                saving ||
                finalizing ||
                !parsedFinalGameCharge.valid ||
                !consolidatedPreview.canFinalize
              }
              onClick={handleSaveAndEndSession}
            >
              <Square size={15} />
              <span>{finalizing ? 'Finalizing & Ending...' : 'Save & End Session'}</span>
            </button>

            <button
              id="btn-summary-back-to-session"
              type="button"
              className="btn btn-secondary"
              style={{ width: '100%', minHeight: '44px' }}
              onClick={onBackToSessions}
            >
              <ArrowLeft size={16} />
              <span>Back to Session</span>
            </button>
          </div>
        </aside>
      </div>

      {selectedDetailItem && createPortal((() => {
        const detailSessionQty = quantities[selectedDetailItem.id] ?? 0;
        const detailConsolidated = consolidatedPreview.lines.find((l) => l.foodItemId === selectedDetailItem.id);
        const detailBookingQty = detailConsolidated?.bookingQuantity ?? 0;
        const detailTotalQty = detailBookingQty + detailSessionQty;
        const detailHasPrice = selectedDetailItem.priceInr !== null && selectedDetailItem.priceInr > 0;
        const detailSubtotal = detailHasPrice ? (selectedDetailItem.priceInr ?? 0) * detailTotalQty : null;

        return (
          <div
            className="apple-sheet-backdrop"
            data-scroll-lock-overlay="true"
            onClick={() => setSelectedDetailItem(null)}
          >
            <div
              className="apple-sheet"
              role="dialog"
              aria-modal="true"
              aria-labelledby="food-detail-modal-title"
              style={{ maxWidth: '440px' }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="apple-sheet-header">
                <div>
                  <span className="apple-sheet-eyebrow">
                    {selectedDetailItem.itemType === 'ADD_ON' ? 'OPTIONAL ADD-ON' : 'FOOD MENU ITEM'}
                  </span>
                  <h2 id="food-detail-modal-title" className="apple-sheet-title">
                    {selectedDetailItem.name}
                  </h2>
                </div>
                <button
                  type="button"
                  className="apple-close-btn"
                  aria-label="Close food item details"
                  onClick={() => setSelectedDetailItem(null)}
                >
                  <X size={18} />
                </button>
              </div>
              <div className="apple-sheet-body" style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.65rem' }}>
                  <div className="session-food-context-card">
                    <span className="session-food-context-label">Category</span>
                    <strong className="session-food-context-value" style={{ fontSize: '0.96rem' }}>
                      {selectedDetailItem.categoryName || selectedDetailItem.categoryLabel}
                    </strong>
                  </div>
                  <div className="session-food-context-card">
                    <span className="session-food-context-label">Unit Price</span>
                    <strong className="session-food-context-value" style={{ fontFamily: 'var(--font-mono)', color: 'var(--accent-cyan)' }}>
                      {detailHasPrice ? `₹${selectedDetailItem.priceInr}` : 'Not set'}
                    </strong>
                  </div>
                  <div className="session-food-context-card">
                    <span className="session-food-context-label">Advance Booking Qty</span>
                    <strong className="session-food-context-value" style={{ fontFamily: 'var(--font-mono)' }}>
                      {detailBookingQty}
                    </strong>
                  </div>
                  <div className="session-food-context-card">
                    <span className="session-food-context-label">Running Session Qty</span>
                    <strong className="session-food-context-value" style={{ fontFamily: 'var(--font-mono)' }}>
                      {detailSessionQty}
                    </strong>
                  </div>
                </div>

                <div className="session-final-total-card">
                  <div className="session-final-total-row is-grand">
                    <span>Line Subtotal ({detailTotalQty} qty)</span>
                    <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--accent-emerald)' }}>
                      {detailSubtotal !== null ? `₹${detailSubtotal}` : '—'}
                    </span>
                  </div>
                </div>

                <div className="apple-sheet-actions">
                  <button
                    type="button"
                    className="btn btn-secondary"
                    style={{ flex: 1 }}
                    onClick={() => setSelectedDetailItem(null)}
                  >
                    Close
                  </button>
                  <button
                    type="button"
                    className="btn btn-action-primary"
                    style={{ flex: 2 }}
                    disabled={loading || sessionClosed || saving || finalizing || !detailHasPrice || detailSessionQty >= 999}
                    onClick={() => setItemQuantity(selectedDetailItem.id, detailSessionQty + 1)}
                  >
                    <Plus size={15} />
                    <span>{detailHasPrice ? 'Add +1 to Session' : 'Unpriced Item'}</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })(), document.body)}
    </div>
  );
}
