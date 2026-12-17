export type CardBrandId = 'mastercard' | 'visa' | 'rupay' | 'amex' | 'generic';

export interface CardBrandInfo {
  id: CardBrandId;
  label: string;
  cvvLength: number;
  maxDigits: number;
}

export interface CardFormInput {
  cardHolder: string;
  cardNumber: string;
  expiryDate: string;
  cvv: string;
}

export interface CardFormErrors {
  cardHolder?: string;
  cardNumber?: string;
  expiryDate?: string;
  cvv?: string;
}

export function stripDigits(value: string): string {
  return String(value || '').replace(/\D+/g, '');
}

export function detectCardBrand(rawNumber: string): CardBrandInfo {
  const digits = stripDigits(rawNumber);
  if (/^3[47]/.test(digits)) {
    return { id: 'amex', label: 'American Express', cvvLength: 4, maxDigits: 15 };
  }
  if (/^(5[1-5]|222[1-9]|22[3-9]\d|2[3-6]\d{2}|27[01]\d|2720)/.test(digits)) {
    return { id: 'mastercard', label: 'Mastercard', cvvLength: 3, maxDigits: 16 };
  }
  if (/^(60|6521|6522|81|82|508)/.test(digits)) {
    return { id: 'rupay', label: 'RuPay', cvvLength: 3, maxDigits: 16 };
  }
  if (/^4/.test(digits)) {
    return { id: 'visa', label: 'Visa', cvvLength: 3, maxDigits: 16 };
  }
  return { id: 'generic', label: 'Payment Card', cvvLength: 3, maxDigits: 16 };
}

export function formatCardNumberDisplay(rawNumber: string): string {
  const brand = detectCardBrand(rawNumber);
  const digits = stripDigits(rawNumber).slice(0, brand.maxDigits);
  if (brand.id === 'amex') {
    const p1 = digits.slice(0, 4);
    const p2 = digits.slice(4, 10);
    const p3 = digits.slice(10, 15);
    return [p1, p2, p3].filter(Boolean).join(' ');
  }
  return digits.replace(/(.{4})/g, '$1 ').trim();
}

export function maskCardNumberForPreview(rawNumber: string): string {
  const brand = detectCardBrand(rawNumber);
  const digits = stripDigits(rawNumber).slice(0, brand.maxDigits);
  if (!digits) {
    return brand.id === 'amex' ? '•••• •••••• •••••' : '•••• •••• •••• ••••';
  }
  const padded = digits.padEnd(brand.maxDigits, '•');
  if (brand.id === 'amex') {
    return `${padded.slice(0, 4)} ${padded.slice(4, 10)} ${padded.slice(10, 15)}`;
  }
  return `${padded.slice(0, 4)} ${padded.slice(4, 8)} ${padded.slice(8, 12)} ${padded.slice(12, 16)}`;
}

export function formatExpiryInput(rawExpiry: string): string {
  const digits = stripDigits(rawExpiry).slice(0, 4);
  if (digits.length <= 2) return digits;
  return `${digits.slice(0, 2)}/${digits.slice(2, 4)}`;
}

/**
 * Standard Luhn checksum validation for client-side typo detection only.
 */
export function passesLuhnCheck(rawNumber: string): boolean {
  const digits = stripDigits(rawNumber);
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let digit = Number(digits[i]);
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

export function validateCardForm(
  input: CardFormInput,
  nowDate: Date = new Date(),
): CardFormErrors {
  const errors: CardFormErrors = {};
  const holder = input.cardHolder.trim();
  const digits = stripDigits(input.cardNumber);
  const brand = detectCardBrand(digits);
  const expiry = input.expiryDate.trim();
  const cvvDigits = stripDigits(input.cvv);

  if (!holder) {
    errors.cardHolder = 'Enter the cardholder name printed on the card.';
  } else if (holder.length < 2 || !/[a-zA-Z]/.test(holder)) {
    errors.cardHolder = 'Enter a valid cardholder full name.';
  }

  if (!digits) {
    errors.cardNumber = 'Card number is required.';
  } else if (digits.length < brand.maxDigits) {
    errors.cardNumber = `Enter a valid ${brand.maxDigits}-digit ${brand.label} number.`;
  } else if (!passesLuhnCheck(digits)) {
    errors.cardNumber = 'Card number failed checksum verification. Please double-check the digits.';
  }

  const expiryMatch = /^(\d{2})\/(\d{2})$/.exec(expiry);
  if (!expiry) {
    errors.expiryDate = 'Expiry date (MM/YY) is required.';
  } else if (!expiryMatch) {
    errors.expiryDate = 'Use MM/YY format (for example, 08/28).';
  } else {
    const month = Number(expiryMatch[1]);
    const yearFull = 2000 + Number(expiryMatch[2]);
    const currentYear = nowDate.getFullYear();
    const currentMonth = nowDate.getMonth() + 1;
    if (month < 1 || month > 12) {
      errors.expiryDate = 'Enter a valid month between 01 and 12.';
    } else if (yearFull < currentYear || (yearFull === currentYear && month < currentMonth)) {
      errors.expiryDate = 'This card expiry date is in the past.';
    }
  }

  if (!cvvDigits) {
    errors.cvv = 'CVV security code is required.';
  } else if (cvvDigits.length !== brand.cvvLength) {
    errors.cvv = `${brand.label} requires a ${brand.cvvLength}-digit CVV code.`;
  }

  return errors;
}
