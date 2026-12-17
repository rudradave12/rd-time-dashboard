import test from 'node:test';
import assert from 'node:assert/strict';
import {
  detectCardBrand,
  formatCardNumberDisplay,
  formatExpiryInput,
  maskCardNumberForPreview,
  passesLuhnCheck,
  validateCardForm,
} from './cardFormValidation';

test('detectCardBrand and formatting recognize Mastercard, Visa, RuPay, and Amex', () => {
  assert.equal(detectCardBrand('5425 2334').id, 'mastercard');
  assert.equal(detectCardBrand('4111 1111').id, 'visa');
  assert.equal(detectCardBrand('6074 1234').id, 'rupay');
  assert.equal(detectCardBrand('3782 8224').id, 'amex');

  assert.equal(formatCardNumberDisplay('5425233430109903'), '5425 2334 3010 9903');
  assert.equal(formatCardNumberDisplay('378282246310005'), '3782 822463 10005');
  assert.equal(formatExpiryInput('0829'), '08/29');
  assert.equal(maskCardNumberForPreview('5425'), '5425 •••• •••• ••••');
});

test('passesLuhnCheck and validateCardForm reject invalid cards, expired dates, and wrong CVV lengths', () => {
  assert.equal(passesLuhnCheck('5425233430109903'), true);
  assert.equal(passesLuhnCheck('5425233430109904'), false);

  const fixedNow = new Date('2026-12-13T10:00:00Z');
  const invalid = validateCardForm(
    {
      cardHolder: '',
      cardNumber: '5425 2334 3010 9904',
      expiryDate: '10/25',
      cvv: '12',
    },
    fixedNow,
  );
  assert.ok(invalid.cardHolder);
  assert.ok(invalid.cardNumber);
  assert.ok(invalid.expiryDate);
  assert.ok(invalid.cvv);

  const valid = validateCardForm(
    {
      cardHolder: 'Aarav Sharma',
      cardNumber: '5425 2334 3010 9903',
      expiryDate: '08/29',
      cvv: '842',
    },
    fixedNow,
  );
  assert.deepEqual(valid, {});
});
