import React, { useMemo, useState } from 'react';
import {
  ArrowLeft,
  Calendar,
  CreditCard,
  Eye,
  EyeOff,
  Info,
  Lock,
  Receipt,
  ShieldCheck,
  User,
} from 'lucide-react';
import {
  detectCardBrand,
  formatCardNumberDisplay,
  formatExpiryInput,
  maskCardNumberForPreview,
  stripDigits,
  validateCardForm,
  type CardBrandId,
  type CardFormErrors,
} from '../../utils/cardFormValidation.ts';
import type { FullAppRoute } from '../../utils/navigationModel.ts';

interface AddCardViewProps {
  onNavigate: (view: FullAppRoute) => void;
  defaultHolderName?: string;
}

function CardBrandEmblem({ brandId }: { brandId: CardBrandId }) {
  if (brandId === 'mastercard') {
    return (
      <svg width="42" height="28" viewBox="0 0 42 28" fill="none" aria-hidden="true">
        <circle cx="15" cy="14" r="10.5" fill="#EB001B" />
        <circle cx="27" cy="14" r="10.5" fill="#F79E1B" fillOpacity="0.92" />
        <path
          d="M21 6.08A10.47 10.47 0 0 1 25.06 14 10.47 10.47 0 0 1 21 21.92 10.47 10.47 0 0 1 16.94 14 10.47 10.47 0 0 1 21 6.08Z"
          fill="#FF5F00"
        />
      </svg>
    );
  }
  if (brandId === 'visa') {
    return (
      <span className="rd-ac-emblem-wordmark is-visa" aria-hidden="true">
        VISA
      </span>
    );
  }
  if (brandId === 'rupay') {
    return (
      <span className="rd-ac-emblem-wordmark is-rupay" aria-hidden="true">
        RuPay
      </span>
    );
  }
  if (brandId === 'amex') {
    return (
      <span className="rd-ac-emblem-wordmark is-amex" aria-hidden="true">
        AMEX
      </span>
    );
  }
  return <CreditCard size={26} color="#F16B36" strokeWidth={2.1} aria-hidden="true" />;
}

export function AddCardView({ onNavigate, defaultHolderName = '' }: AddCardViewProps) {
  const [cardHolder, setCardHolder] = useState(defaultHolderName);
  const [cardNumber, setCardNumber] = useState('');
  const [expiryDate, setExpiryDate] = useState('');
  const [cvv, setCvv] = useState('');
  const [showCvv, setShowCvv] = useState(false);
  const [errors, setErrors] = useState<CardFormErrors>({});
  const [gatewayNotice, setGatewayNotice] = useState<string | null>(null);

  const brand = useMemo(() => detectCardBrand(cardNumber), [cardNumber]);
  const maskedPreviewNumber = useMemo(() => maskCardNumberForPreview(cardNumber), [cardNumber]);

  const handleCardNumberChange = (raw: string) => {
    setCardNumber(formatCardNumberDisplay(raw));
    setGatewayNotice(null);
    if (errors.cardNumber) {
      setErrors((prev) => ({ ...prev, cardNumber: undefined }));
    }
  };

  const handleExpiryChange = (raw: string) => {
    setExpiryDate(formatExpiryInput(raw));
    setGatewayNotice(null);
    if (errors.expiryDate) {
      setErrors((prev) => ({ ...prev, expiryDate: undefined }));
    }
  };

  const handleCvvChange = (raw: string) => {
    const digits = stripDigits(raw).slice(0, brand.cvvLength);
    setCvv(digits);
    setGatewayNotice(null);
    if (errors.cvv) {
      setErrors((prev) => ({ ...prev, cvv: undefined }));
    }
  };

  const handleSaveCard = (event: React.FormEvent) => {
    event.preventDefault();
    setGatewayNotice(null);

    const validationErrors = validateCardForm({
      cardHolder,
      cardNumber,
      expiryDate,
      cvv,
    });
    setErrors(validationErrors);
    if (Object.keys(validationErrors).length > 0) {
      return;
    }

    // Security invariant: Never persist raw PAN or CVV in localStorage, Firestore, or Supabase.
    // Clear sensitive CVV immediately after client-side validation check.
    setCvv('');
    setGatewayNotice(
      `${brand.label} details passed format validation, but were not saved because a tokenized payment gateway is not connected to this lounge workspace yet. Use Cash or UPI / QR in POS Bills for live counter settlement.`,
    );
  };

  return (
    <div className="rd-ac-page view-container" data-testid="add-card-view">
      {/* Reference B Header: Circular white back button + Add Card title */}
      <header className="rd-ac-topbar">
        <button
          type="button"
          id="add-card-back-btn"
          className="rd-ac-circle-back"
          onClick={() => onNavigate('settings-payments')}
          aria-label="Back to Payment Methods"
        >
          <ArrowLeft size={18} />
        </button>
        <h1 className="rd-ac-title">Add Card</h1>
        <span className="rd-ac-topbar-spacer" aria-hidden="true" />
      </header>

      <div className="rd-ac-layout">
        {/* Card Brand Emblem + Live RD Orange-Glass Card Visual */}
        <section className="rd-ac-visual-col" aria-label="Payment card preview">
          <div className="rd-ac-brand-hero">
            <div className="rd-ac-brand-circle">
              <CardBrandEmblem brandId={brand.id} />
            </div>
            <h2 className="rd-ac-brand-name" data-testid="add-card-brand-label">
              {brand.label}
            </h2>
          </div>

          <div className="rd-ac-glass-card" aria-label="Live card preview">
            <div className="rd-ac-glass-card-top">
              <span className="rd-ac-chip" aria-hidden="true" />
              <span className="rd-ac-card-brand-tag">{brand.label}</span>
            </div>

            <div className="rd-ac-card-number-preview tabular-nums" data-testid="add-card-number-preview">
              {maskedPreviewNumber}
            </div>

            <div className="rd-ac-glass-card-bottom">
              <div className="rd-ac-card-meta">
                <span>CARD HOLDER</span>
                <strong>{cardHolder.trim() || 'STAFF / LOUNGE CARD'}</strong>
              </div>
              <div className="rd-ac-card-meta is-right">
                <span>EXPIRES</span>
                <strong className="tabular-nums">{expiryDate || 'MM/YY'}</strong>
              </div>
            </div>
          </div>

          <div className="rd-ac-security-note">
            <ShieldCheck size={16} className="rd-ac-security-icon" aria-hidden="true" />
            <div>
              <strong>Protected Counter Privacy</strong>
              <p>
                Raw card numbers and CVV codes are never stored in browser storage or cloud databases. Connect a tokenized payment processor before vaulting cards.
              </p>
            </div>
          </div>
        </section>

        {/* Reference B Form Panel */}
        <form className="rd-ac-form-panel" onSubmit={handleSaveCard} noValidate>
          <div className="rd-ac-form-fields">
            <div className="rd-ac-field">
              <label htmlFor="add-card-holder" className="rd-ac-label">
                Card Holder <span className="rd-ac-req">*</span>
              </label>
              <div className={`rd-ac-input-wrap ${errors.cardHolder ? 'is-error' : ''}`}>
                <User size={17} className="rd-ac-input-icon" aria-hidden="true" />
                <input
                  id="add-card-holder"
                  type="text"
                  value={cardHolder}
                  onChange={(e) => {
                    setCardHolder(e.target.value);
                    setGatewayNotice(null);
                    if (errors.cardHolder) {
                      setErrors((prev) => ({ ...prev, cardHolder: undefined }));
                    }
                  }}
                  placeholder="Full name on card"
                  autoComplete="cc-name"
                />
              </div>
              {errors.cardHolder ? (
                <span className="rd-ac-error" role="alert">{errors.cardHolder}</span>
              ) : null}
            </div>

            <div className="rd-ac-field">
              <label htmlFor="add-card-number" className="rd-ac-label">
                Card Number
              </label>
              <div className={`rd-ac-input-wrap ${errors.cardNumber ? 'is-error' : ''}`}>
                <CreditCard size={17} className="rd-ac-input-icon" aria-hidden="true" />
                <input
                  id="add-card-number"
                  type="text"
                  inputMode="numeric"
                  value={cardNumber}
                  onChange={(e) => handleCardNumberChange(e.target.value)}
                  placeholder="0000 0000 0000 0000"
                  autoComplete="cc-number"
                  className="tabular-nums"
                />
              </div>
              {errors.cardNumber ? (
                <span className="rd-ac-error" role="alert">{errors.cardNumber}</span>
              ) : null}
            </div>

            <div className="rd-ac-split-fields">
              <div className="rd-ac-field">
                <label htmlFor="add-card-expiry" className="rd-ac-label">
                  Expiry Date
                </label>
                <div className={`rd-ac-input-wrap ${errors.expiryDate ? 'is-error' : ''}`}>
                  <Calendar size={17} className="rd-ac-input-icon" aria-hidden="true" />
                  <input
                    id="add-card-expiry"
                    type="text"
                    inputMode="numeric"
                    maxLength={5}
                    value={expiryDate}
                    onChange={(e) => handleExpiryChange(e.target.value)}
                    placeholder="MM/YY"
                    autoComplete="cc-exp"
                    className="tabular-nums"
                  />
                </div>
                {errors.expiryDate ? (
                  <span className="rd-ac-error" role="alert">{errors.expiryDate}</span>
                ) : null}
              </div>

              <div className="rd-ac-field">
                <label htmlFor="add-card-cvv" className="rd-ac-label">
                  CVV Number
                </label>
                <div className={`rd-ac-input-wrap ${errors.cvv ? 'is-error' : ''}`}>
                  <Lock size={17} className="rd-ac-input-icon" aria-hidden="true" />
                  <input
                    id="add-card-cvv"
                    type={showCvv ? 'text' : 'password'}
                    inputMode="numeric"
                    maxLength={brand.cvvLength}
                    value={cvv}
                    onChange={(e) => handleCvvChange(e.target.value)}
                    placeholder={brand.cvvLength === 4 ? '••••' : '•••'}
                    autoComplete="cc-csc"
                    className="tabular-nums"
                  />
                  <button
                    type="button"
                    className="rd-ac-eye-btn"
                    onClick={() => setShowCvv((prev) => !prev)}
                    aria-label={showCvv ? 'Hide CVV' : 'Show CVV'}
                  >
                    {showCvv ? <EyeOff size={15} /> : <Eye size={15} />}
                  </button>
                </div>
                {errors.cvv ? (
                  <span className="rd-ac-error" role="alert">{errors.cvv}</span>
                ) : null}
              </div>
            </div>
          </div>

          {gatewayNotice && (
            <div className="rd-ac-gateway-notice" role="status" data-testid="add-card-gateway-notice">
              <Info size={17} className="rd-ac-notice-icon" aria-hidden="true" />
              <div className="rd-ac-notice-copy">
                <p>{gatewayNotice}</p>
                <button
                  type="button"
                  className="rd-ac-pos-shortcut"
                  onClick={() => onNavigate('pos-bills')}
                >
                  <Receipt size={14} />
                  <span>Open POS Bills (Cash &amp; UPI)</span>
                </button>
              </div>
            </div>
          )}

          {/* Reference B Bottom Actions: Close & Save Card */}
          <div className="rd-ac-actions">
            <button
              type="button"
              id="add-card-close-btn"
              className="rd-ac-close-btn"
              onClick={() => onNavigate('settings-payments')}
            >
              Close
            </button>
            <button
              type="submit"
              id="add-card-save-btn"
              className="rd-ac-save-btn"
            >
              Save Card
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
