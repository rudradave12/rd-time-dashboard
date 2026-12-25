import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WALLET_NUMPAD_ADD_PRESETS,
  WALLET_NUMPAD_MAX_INR,
  applyWalletNumpadKey,
  applyWalletNumpadPresetDelta,
  digitsToNumpadAmount,
  formatNumpadDisplayInr,
  numpadAmountToDigits,
  sanitizeNumpadAmount,
} from './walletNumpadModel';

test('wallet numpad key transitions build clean whole-rupee integer amounts', () => {
  let state = applyWalletNumpadKey('0', '5');
  assert.equal(state.digits, '5');
  assert.equal(state.amountInr, 5);
  assert.equal(state.capped, false);

  state = applyWalletNumpadKey(state.digits, '00');
  assert.equal(state.digits, '500');
  assert.equal(state.amountInr, 500);

  state = applyWalletNumpadKey(state.digits, 'BACKSPACE');
  assert.equal(state.digits, '50');
  assert.equal(state.amountInr, 50);

  state = applyWalletNumpadKey(state.digits, 'CLEAR');
  assert.equal(state.digits, '0');
  assert.equal(state.amountInr, 0);

  const leadingZero = applyWalletNumpadKey('0', '00');
  assert.equal(leadingZero.digits, '0');
  assert.equal(leadingZero.amountInr, 0);
});

test('wallet numpad enforces configured maximum INR cap and preset increments', () => {
  assert.equal(WALLET_NUMPAD_ADD_PRESETS.length, 4);
  let state = applyWalletNumpadPresetDelta('0', 500);
  assert.equal(state.amountInr, 500);
  assert.equal(state.capped, false);

  state = applyWalletNumpadPresetDelta(state.digits, 1000);
  assert.equal(state.amountInr, 1500);

  const capped = applyWalletNumpadKey('45000', '9', WALLET_NUMPAD_MAX_INR);
  assert.equal(capped.amountInr, WALLET_NUMPAD_MAX_INR);
  assert.equal(capped.capped, true);

  const presetCapped = applyWalletNumpadPresetDelta('49500', 1000, WALLET_NUMPAD_MAX_INR);
  assert.equal(presetCapped.amountInr, WALLET_NUMPAD_MAX_INR);
  assert.equal(presetCapped.capped, true);
});

test('wallet numpad formatting and sanitizers handle edge values safely', () => {
  assert.equal(sanitizeNumpadAmount(-10), 0);
  assert.equal(sanitizeNumpadAmount(75000), 50000);
  assert.equal(sanitizeNumpadAmount(1250.9), 1250);
  assert.equal(numpadAmountToDigits(0), '0');
  assert.equal(numpadAmountToDigits(2500), '2500');
  assert.equal(digitsToNumpadAmount('00125'), 125);
  assert.equal(formatNumpadDisplayInr(12500), '₹12,500');
});
