import { useState, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { X, Clock, AlertCircle, Layers } from 'lucide-react';
import {
  BookingRecord,
  PhysicalStationInfo,
  DURATION_OPTIONS,
  type BookingFoodItemId,
  type BookingFoodMenuItem,
  type BookingFoodSelection,
  type BookingPaymentStatus,
} from '@rd-dashboard/shared';
import {
  updateBookingApi,
  updateBookingGroupDetailsApi,
  fetchSetupsList,
  fetchBookingFoodCatalog,
  subscribeBookingFoodCatalogChanges,
  type BookingFoodCatalogCategory,
} from '../../services/api.ts';
import { BookingFoodSelector } from './BookingFoodSelector.tsx';
import { BookingPaymentFields } from './BookingPaymentFields.tsx';
import {
  normalizeBookingFoodSelections,
  validateBookingFoodSelections,
  validateBookingPaymentInput,
} from '../../utils/bookingEnhancements.ts';
import { formatBookingDurationReadable } from '../../utils/bookingTimeEditorModel.ts';

interface EditBookingModalProps {
  booking: BookingRecord | null;
  /** When editing a multi-setup reservation from BookingsView, pass movable group items here. */
  relatedBookings?: BookingRecord[];
  onClose: () => void;
  onSuccess: () => void;
}

export function EditBookingModal({
  booking,
  relatedBookings,
  onClose,
  onSuccess,
}: EditBookingModalProps) {
  const [customerName, setCustomerName] = useState<string>('');
  const [customerPhone, setCustomerPhone] = useState<string>('');
  const [stationId, setStationId] = useState<string>('');
  const [playerCount, setPlayerCount] = useState<number>(1);
  const [startTimeStr, setStartTimeStr] = useState<string>('');
  const [durationMinutes, setDurationMinutes] = useState<number>(60);
  const [foodItems, setFoodItems] = useState<BookingFoodSelection[]>([]);
  const [bookingFoodMenu, setBookingFoodMenu] = useState<Array<BookingFoodMenuItem & { priceConfigured: boolean }>>([]);
  const [bookingFoodCategories, setBookingFoodCategories] = useState<BookingFoodCatalogCategory[]>([]);
  const [loadingFoodCatalog, setLoadingFoodCatalog] = useState<boolean>(true);
  const [foodCatalogError, setFoodCatalogError] = useState<string | null>(null);
  const [configuredFoodIds, setConfiguredFoodIds] = useState<ReadonlySet<BookingFoodItemId>>(
    () => new Set<BookingFoodItemId>(),
  );
  const [paymentStatus, setPaymentStatus] = useState<BookingPaymentStatus | null>('UNPAID');
  const [paymentAmountInput, setPaymentAmountInput] = useState<string>('');
  const [stations, setStations] = useState<PhysicalStationInfo[]>([]);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const isGroupEdit = Boolean(relatedBookings && relatedBookings.length > 1);

  useEffect(() => {
    if (!booking) return;
    setError(null);
    setCustomerName(booking.customerName);
    setCustomerPhone(booking.customerPhone || '');
    setStationId(booking.stationId);
    setPlayerCount(booking.playerCount);
    setDurationMinutes(booking.durationMinutes);
    setFoodItems(normalizeBookingFoodSelections(booking.foodItems));
    setPaymentStatus(booking.paymentStatus === 'PAID' ? 'PAID' : 'UNPAID');
    setPaymentAmountInput(
      booking.paidAmountInr !== null && booking.paidAmountInr !== undefined
        ? String(booking.paidAmountInr)
        : '',
    );

    // Convert ISO to datetime-local format
    const d = new Date(booking.scheduledStartTime);
    const pad = (n: number) => String(n).padStart(2, '0');
    const localIso = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
    setStartTimeStr(localIso);

    const loadCatalog = async () => {
      setLoadingFoodCatalog(true);
      setFoodCatalogError(null);
      try {
        const catalog = await fetchBookingFoodCatalog();
        setBookingFoodCategories(catalog.categories);
        setBookingFoodMenu(catalog.items);
        setConfiguredFoodIds(
          new Set(
            catalog.items
              .filter((item) => item.priceConfigured)
              .map((item) => item.id),
          ),
        );
      } catch (err: any) {
        setFoodCatalogError(err?.message || 'Unable to load food menu.');
      } finally {
        setLoadingFoodCatalog(false);
      }
    };

    void Promise.all([
      fetchSetupsList().then((data) => setStations(data)).catch(console.error),
      loadCatalog(),
    ]);

    return subscribeBookingFoodCatalogChanges(() => {
      void loadCatalog();
    });
  }, [booking]);

  const initialLockedFoodQuantities = useMemo(() => {
    const map = new Map<BookingFoodItemId, number>();
    for (const item of normalizeBookingFoodSelections(booking?.foodItems)) {
      map.set(item.itemId, item.quantity);
    }
    return map;
  }, [booking?.foodItems]);

  const allowedValidationCatalog = useMemo(() => {
    const merged = new Map<string, BookingFoodMenuItem>();
    for (const item of bookingFoodMenu) {
      merged.set(item.id.trim().toLowerCase(), item);
    }
    for (const existing of normalizeBookingFoodSelections(booking?.foodItems)) {
      const id = existing.itemId.trim().toLowerCase();
      if (!merged.has(id)) {
        merged.set(id, { id: existing.itemId, name: existing.name });
      }
    }
    return Array.from(merged.values());
  }, [bookingFoodMenu, booking?.foodItems]);

  if (!booking) return null;

  const selectedStation = stations.find((s) => s.id === stationId);
  const allowedCounts = selectedStation?.allowedPlayerCounts?.length
    ? selectedStation.allowedPlayerCounts
    : [playerCount];

  const handleStationChange = (nextStationId: string) => {
    setStationId(nextStationId);
    const nextStation = stations.find((s) => s.id === nextStationId);
    const nextAllowed = nextStation?.allowedPlayerCounts || [];
    if (nextAllowed.length > 0 && !nextAllowed.includes(playerCount)) {
      setPlayerCount(nextAllowed[nextAllowed.length - 1]);
    }
  };

  const handleUpdate = async () => {
    const foodValidation = validateBookingFoodSelections(foodItems, allowedValidationCatalog);
    if (!foodValidation.valid) {
      setError(foodValidation.error);
      return;
    }
    for (const entry of foodValidation.items) {
      const prevQty = initialLockedFoodQuantities.get(entry.itemId) ?? 0;
      if (!configuredFoodIds.has(entry.itemId) && entry.quantity > prevQty) {
        setError(`Cannot add or increase "${entry.name}" until an approved price is configured.`);
        return;
      }
    }

    const paymentValidation = validateBookingPaymentInput({
      paymentStatus,
      amountInput: paymentAmountInput,
    });
    if (!paymentValidation.valid) {
      setError(paymentValidation.error);
      return;
    }

    setIsSubmitting(true);
    setError(null);
    try {
      if (isGroupEdit && relatedBookings) {
        await updateBookingGroupDetailsApi(
          relatedBookings.map((item) => item.id),
          {
            customerName: customerName.trim() || 'Customer',
            customerPhone: customerPhone.trim(),
            foodItems: foodValidation.items,
            paymentStatus: paymentValidation.paymentStatus,
            paidAmountInr: paymentValidation.paidAmountInr,
          },
        );
      } else {
        const scheduledStartTime = new Date(startTimeStr).toISOString();
        await updateBookingApi(booking.id, {
          customerName: customerName.trim() || 'Customer',
          customerPhone: customerPhone.trim(),
          stationId,
          playerCount,
          scheduledStartTime,
          durationMinutes,
          foodItems: foodValidation.items,
          paymentStatus: paymentValidation.paymentStatus,
          paidAmountInr: paymentValidation.paidAmountInr,
        });
      }
      onSuccess();
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Failed to update booking');
    } finally {
      setIsSubmitting(false);
    }
  };

  return createPortal(
    <div className="apple-sheet-backdrop" onClick={onClose}>
      <div
        className="apple-sheet booking-edit-sheet"
        style={{ maxWidth: '600px', maxHeight: '92vh', display: 'flex', flexDirection: 'column' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="apple-sheet-header" style={{ flexShrink: 0 }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <span className="apple-sheet-eyebrow">EDIT RESERVATION</span>
              {booking.tokenDisplay && (
                <span className="booking-token-chip">
                  {booking.tokenDisplay}
                </span>
              )}
              {isGroupEdit && relatedBookings && (
                <span className="booking-group-chip">
                  <Layers size={12} /> {relatedBookings.length} linked setups
                </span>
              )}
            </div>
            <h2 className="apple-sheet-title">Update Scheduled Booking</h2>
          </div>
          <button type="button" className="apple-close-btn" onClick={onClose} aria-label="Close edit booking modal">
            <X size={18} />
          </button>
        </div>

        <div className="apple-sheet-body" style={{ overflowY: 'auto', flex: 1 }}>
          {error && (
            <div className="apple-error-banner" role="alert">
              <AlertCircle size={16} />
              <span>{error}</span>
            </div>
          )}

          {/* Section 1: Booking Information */}
          <div className="booking-edit-section">
            <div className="booking-edit-section-title">1. BOOKING INFORMATION</div>

            <div className="booking-edit-two-col">
              <div className="booking-field-group">
                <label className="booking-field-label">CUSTOMER NAME</label>
                <input
                  type="text"
                  className="apple-input"
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                />
              </div>

              <div className="booking-field-group">
                <label className="booking-field-label">PHONE NUMBER (OPTIONAL)</label>
                <input
                  type="tel"
                  className="apple-input"
                  value={customerPhone}
                  onChange={(e) => setCustomerPhone(e.target.value)}
                  placeholder="Optional phone number"
                />
              </div>
            </div>

            {!isGroupEdit ? (
              <>
                <div className="booking-field-group">
                  <label className="booking-field-label">SCHEDULED START TIME</label>
                  <input
                    type="datetime-local"
                    className="apple-input"
                    value={startTimeStr}
                    onChange={(e) => setStartTimeStr(e.target.value)}
                  />
                </div>

                <div className="booking-edit-two-col">
                  <div className="booking-field-group">
                    <label className="booking-field-label">STATION</label>
                    <select
                      className="apple-input"
                      value={stationId}
                      onChange={(e) => handleStationChange(e.target.value)}
                    >
                      {stations.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name} ({s.type})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="booking-field-group">
                    <label className="booking-field-label">PLAYERS</label>
                    <select
                      className="apple-input"
                      value={playerCount}
                      onChange={(e) => setPlayerCount(Number(e.target.value))}
                    >
                      {allowedCounts.map((count) => (
                        <option key={count} value={count}>
                          {count} {count === 1 ? 'Player' : 'Players'}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="booking-field-group">
                  <label className="booking-field-label">DURATION</label>
                  <div className="duration-chips-grid">
                    {!DURATION_OPTIONS.some((opt) => opt.minutes === durationMinutes) && (
                      <button
                        type="button"
                        className="duration-chip selected"
                        onClick={() => setDurationMinutes(durationMinutes)}
                      >
                        <Clock size={14} />
                        <span>{formatBookingDurationReadable(durationMinutes)} (Prep Gap)</span>
                      </button>
                    )}
                    {DURATION_OPTIONS.map((opt) => (
                      <button
                        key={opt.minutes}
                        type="button"
                        className={`duration-chip ${durationMinutes === opt.minutes ? 'selected' : ''}`}
                        onClick={() => setDurationMinutes(opt.minutes)}
                      >
                        <Clock size={14} />
                        <span>{opt.label}</span>
                      </button>
                    ))}
                  </div>
                </div>
              </>
            ) : (
              <p className="booking-payment-hint">
                Use <strong>Reschedule Group</strong> to change slot time or setups for this linked group.
              </p>
            )}
          </div>

          {/* Section 2: Food Selection */}
          <div className="booking-edit-section">
            <div className="booking-edit-section-title">2. FOOD SELECTION (QUANTITY ONLY)</div>
            <BookingFoodSelector
              value={foodItems}
              onChange={setFoodItems}
              disabled={isSubmitting}
              menuItems={bookingFoodMenu}
              categories={bookingFoodCategories}
              loading={loadingFoodCatalog}
              catalogError={foodCatalogError}
              enabledItemIds={configuredFoodIds}
              initialLockedQuantities={initialLockedFoodQuantities}
              compact
            />
          </div>

          {/* Section 3: Payment Information */}
          <div className="booking-edit-section">
            <div className="booking-edit-section-title">3. PAYMENT INFORMATION</div>
            <BookingPaymentFields
              paymentStatus={paymentStatus}
              onPaymentStatusChange={setPaymentStatus}
              amountInput={paymentAmountInput}
              onAmountInputChange={setPaymentAmountInput}
              disabled={isSubmitting}
              idPrefix="edit-booking"
            />
          </div>

          <div className="apple-sheet-actions">
            <button
              type="button"
              className="btn btn-secondary"
              style={{ flex: 1 }}
              onClick={onClose}
              disabled={isSubmitting}
            >
              Cancel
            </button>
            <button
              type="button"
              id="btn-save-edit-booking"
              className="btn btn-action-primary"
              style={{ flex: 2 }}
              onClick={handleUpdate}
              disabled={isSubmitting}
            >
              {isSubmitting ? 'Saving...' : 'Save Changes'}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
