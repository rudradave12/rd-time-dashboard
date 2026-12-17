export interface TimerRingMetrics {
  readonly circumference: number;
  readonly strokeDashoffset: number;
  readonly percent: number;
  readonly strokeColor: string;
  readonly statusLabel: string;
}

export function computeTimerRingMetrics(params: {
  radius: number;
  progressPercent: number;
  isPaused: boolean;
  isOverdue: boolean;
  isOpenTimer: boolean;
}): TimerRingMetrics {
  const clampedPercent = Math.max(0, Math.min(100, Number.isFinite(params.progressPercent) ? params.progressPercent : 0));
  const circumference = 2 * Math.PI * params.radius;
  const strokeDashoffset = circumference * (1 - clampedPercent / 100);

  if (params.isOverdue) {
    return {
      circumference,
      strokeDashoffset: 0,
      percent: 100,
      strokeColor: '#F87171',
      statusLabel: 'Time Over',
    };
  }

  if (params.isPaused) {
    return {
      circumference,
      strokeDashoffset,
      percent: clampedPercent,
      strokeColor: '#FFAA65',
      statusLabel: 'Paused',
    };
  }

  if (params.isOpenTimer) {
    return {
      circumference,
      strokeDashoffset,
      percent: clampedPercent,
      strokeColor: '#38BDF8',
      statusLabel: 'Open Timer',
    };
  }

  return {
    circumference,
    strokeDashoffset,
    percent: clampedPercent,
    strokeColor: '#F16B36',
    statusLabel: 'Running',
  };
}
