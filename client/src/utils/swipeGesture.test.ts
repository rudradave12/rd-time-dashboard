import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_SWIPE_GESTURE_CONFIG,
  createIdleSwipeState,
  endSwipeGesture,
  startSwipeGesture,
  updateSwipeGesture,
} from './swipeGesture.ts';

test('simple click/tap at any position does not trigger swipe commit', () => {
  let state = startSwipeGesture(1, 180, 30, 220);
  const end = endSwipeGesture(state, 1);
  assert.equal(end.shouldCommit, false);
  assert.equal(end.state.committed, false);
  assert.equal(end.state.offsetPx, 0);
});

test('tiny jitter/short horizontal move snaps back without committing', () => {
  let state = startSwipeGesture(1, 20, 30, 220);
  state = updateSwipeGesture(state, 1, 90, 32).state; // 70px / 220px = 31.8%
  assert.equal(state.engaged, true);
  assert.equal(state.offsetPx, 70);
  const end = endSwipeGesture(state, 1);
  assert.equal(end.shouldCommit, false);
  assert.equal(end.state.offsetPx, 0);
});

test('deliberate horizontal swipe past threshold commits exactly once', () => {
  const maxTravel = 220;
  let state = startSwipeGesture(7, 16, 40, maxTravel);
  state = updateSwipeGesture(state, 7, 120, 42).state;
  assert.ok(state.progress < DEFAULT_SWIPE_GESTURE_CONFIG.commitThreshold);

  state = updateSwipeGesture(state, 7, 205, 44).state; // dx=189 / 220 = 85.9%
  assert.ok(state.progress >= DEFAULT_SWIPE_GESTURE_CONFIG.commitThreshold);

  const firstEnd = endSwipeGesture(state, 7);
  assert.equal(firstEnd.shouldCommit, true);
  assert.equal(firstEnd.state.committed, true);

  // Subsequent pointerup / move must never double-commit
  const secondMove = updateSwipeGesture(firstEnd.state, 7, 250, 44);
  assert.equal(secondMove.shouldCommit, false);
  const secondEnd = endSwipeGesture(firstEnd.state, 7);
  assert.equal(secondEnd.shouldCommit, false);
});

test('reverse (leftward) swipe does not advance or commit', () => {
  let state = startSwipeGesture(2, 200, 30, 220);
  state = updateSwipeGesture(state, 2, 20, 30).state;
  assert.equal(state.offsetPx, 0);
  assert.equal(state.engaged, false);
  const end = endSwipeGesture(state, 2);
  assert.equal(end.shouldCommit, false);
});

test('vertical scroll gesture cancels swipe and never commits', () => {
  let state = startSwipeGesture(3, 40, 20, 220);
  state = updateSwipeGesture(state, 3, 48, 80).state;
  assert.equal(state.cancelledByScroll, true);
  assert.equal(state.active, false);

  // Even if user later drifts rightward in the same cancelled gesture
  state = updateSwipeGesture(state, 3, 260, 80).state;
  const end = endSwipeGesture(state, 3);
  assert.equal(end.shouldCommit, false);
});

test('ignores unrelated pointer ids', () => {
  let state = startSwipeGesture(1, 10, 10, 200);
  state = updateSwipeGesture(state, 99, 250, 10).state;
  assert.equal(state.offsetPx, 0);
  const end = endSwipeGesture(state, 99);
  assert.equal(end.shouldCommit, false);
  assert.equal(state.active, true);
  assert.deepEqual(createIdleSwipeState().offsetPx, 0);
});
