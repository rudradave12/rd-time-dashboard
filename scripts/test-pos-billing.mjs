import assert from 'node:assert/strict';
import {
  POS_SETUP_CATALOG,
  POS_FOOD_CATALOG,
  calculatePosBill,
  formatPosDuration,
} from '../client/src/utils/posBilling.ts';

assert.equal(POS_SETUP_CATALOG.length, 16, 'catalog must include all 16 physical setups');
assert.equal(POS_FOOD_CATALOG.length, 19, 'catalog must include all 19 food items');

const ps4Single = calculatePosBill({
  setups: [{ stationId: '32-ps4-a', players: 1, initialHours: 1, extensions: 2 }],
  food: [],
});
assert.equal(ps4Single.gamingSubtotal, 200);
assert.equal(ps4Single.lines[0].initialCharge, 100);
assert.equal(ps4Single.lines[0].extensionCharge, 100);
assert.equal(ps4Single.lines[0].durationLabel, '2 hours');

const ps5Duo = calculatePosBill({
  setups: [{ stationId: '50-ps5-a', players: 2, initialHours: 2, extensions: 1 }],
  food: [{ itemId: 'strawberry-shake', quantity: 2 }],
});
assert.equal(ps5Duo.gamingSubtotal, 560);
assert.equal(ps5Duo.foodSubtotal, 160);
assert.equal(ps5Duo.grandTotal, 720);
assert.equal(ps5Duo.lines[0].durationLabel, '2 hours 30 minutes');

assert.throws(() => calculatePosBill({
  setups: [{ stationId: '32-ps4-a', players: 2, initialHours: 1, extensions: 0 }],
  food: [],
}), /capacity/i, '32-inch PS4 must remain single-player');

assert.equal(formatPosDuration(60), '1 hour');
assert.equal(formatPosDuration(90), '1 hour 30 minutes');
assert.equal(formatPosDuration(120), '2 hours');

console.log('POS billing calculation tests passed.');
