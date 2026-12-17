import test from 'node:test';
import assert from 'node:assert/strict';
import { computeTimerRingMetrics } from './timerRing';

test('computeTimerRingMetrics clamps progress and computes circumference accurately', () => {
  const half = computeTimerRingMetrics({
    radius: 90,
    progressPercent: 50,
    isPaused: false,
    isOverdue: false,
    isOpenTimer: false,
  });
  assert.equal(Math.round(half.percent), 50);
  assert.ok(Math.abs(half.strokeDashoffset - half.circumference / 2) < 0.001);
  assert.equal(half.strokeColor, '#F16B36');
  assert.equal(half.statusLabel, 'Running');
});

test('computeTimerRingMetrics highlights overdue and paused states clearly', () => {
  const overdue = computeTimerRingMetrics({
    radius: 90,
    progressPercent: 120,
    isPaused: false,
    isOverdue: true,
    isOpenTimer: false,
  });
  assert.equal(overdue.strokeDashoffset, 0);
  assert.equal(overdue.statusLabel, 'Time Over');

  const paused = computeTimerRingMetrics({
    radius: 90,
    progressPercent: 30,
    isPaused: true,
    isOverdue: false,
    isOpenTimer: false,
  });
  assert.equal(paused.statusLabel, 'Paused');
  assert.equal(paused.strokeColor, '#FFAA65');
});
