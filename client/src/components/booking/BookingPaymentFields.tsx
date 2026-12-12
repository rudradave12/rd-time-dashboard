import React from 'react';
import { Check, AlertCircle } from 'lucide-react';
import type { BookingPaymentStatus } from '@rd-dashboard/shared';
import {
  formatBookingAmountDisplay,
  formatBookingPaymentStatusLabel,
  parseAndValidateBookingAmountInput,
} from '../../utils/bookingEnhancements.ts';

export interface BookingPaymentFieldsProps {
  paymentStatus: BookingPaymentStatus | null;
  onPaymentStatusChange: (status: BookingPaymentStatus) => void;
  amountInput: string;
  onAmountInputChange: (value: string) => void;
  disabled?: boolean;
  idPrefix?: string;
}

export const BookingPaymentFields: React.FC<BookingPaymentFieldsProps> = ({
  paymentStatus,
  onPaymentStatusChange,
  amountInput,
  onAmountInputChange,
  disabled = false,
  idPrefix = 'booking',
}) => {
  const amountValidation = parseAndValidateBookingAmountInput(amountInput);
  const amountInputId = `${idPrefix}-manual-amount-input`;

  return (
    <div className="booking-payment-section">
      <div className="booking-payment-row">
        <div className="booking-payment-status-group">
          <span className="booking-payment-label">
            Payment Status <span className="booking-required-star">*</span>
          </span>
          <div className="booking-payment-toggle-pair" role="group" aria-label="Payment status">
            <button
              type="button"
              id={`${idPrefix}-status-paid`}
              disabled={disabled}
              aria-pressed={paymentStatus === 'PAID'}
              className={`booking-payment-toggle-btn is-paid ${paymentStatus === 'PAID' ? 'is-selected' : ''}`}
              onClick={() => onPaymentStatusChange('PAID')}
            >
              <span>Paid</span>
              {paymentStatus === 'PAID' && <Check size={15} />}
            </button>

            <button
              type="button"
              id={`${idPrefix}-status-unpaid`}
              disabled={disabled}
              aria-pressed={paymentStatus === 'UNPAID'}
              className={`booking-payment-toggle-btn is-unpaid ${paymentStatus === 'UNPAID' ? 'is-selected' : ''}`}
              onClick={() => onPaymentStatusChange('UNPAID')}
            >
              <span>Unpaid</span>
              {paymentStatus === 'UNPAID' && <Check size={15} />}
            </button>
          </div>
          {!paymentStatus && (
            <span className="booking-payment-hint">
              Select Paid or Unpaid explicitly before confirming.
            </span>
          )}
        </div>

        <div className="booking-payment-amount-group">
          <label htmlFor={amountInputId} className="booking-payment-label">
            Amount Received (INR) — Manual Entry
          </label>
          <div className="booking-payment-input-wrap">
            <span className="booking-payment-currency" aria-hidden="true">₹</span>
            <input
              id={amountInputId}
              type="text"
              inputMode="numeric"
              value={amountInput}
              disabled={disabled}
              onChange={(e) => onAmountInputChange(e.target.value)}
              placeholder="Leave empty or enter whole INR amount"
              className={`input-field booking-payment-amount-input ${!amountValidation.valid ? 'has-error' : ''}`}
              aria-invalid={!amountValidation.valid}
            />
          </div>
          {!amountValidation.valid ? (
            <span className="booking-payment-error" role="alert">
              <AlertCircle size={13} />
              <span>{amountValidation.error}</span>
            </span>
          ) : (
            <span className="booking-payment-hint">
              Informational amount entered by staff. Not linked to food items or POS billing.
            </span>
          )}
        </div>
      </div>

      <div className="booking-payment-preview">
        <span>
          Status: <strong>{paymentStatus ? formatBookingPaymentStatusLabel(paymentStatus) : 'Not selected'}</strong>
        </span>
        <span>
          Amount Received:{' '}
          <strong>
            {amountValidation.valid ? formatBookingAmountDisplay(amountValidation.amountInr) : 'Invalid input'}
          </strong>
        </span>
      </div>
    </div>
  );
};
