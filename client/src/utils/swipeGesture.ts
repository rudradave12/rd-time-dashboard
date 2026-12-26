export interface SwipeGestureConfig {
  /** Minimum fraction of usable track width required to commit (0..1). */
  commitThreshold: number;
  /** Minimum horizontal displacement (px) required before gesture engages. */
  activationDistancePx: number;
  /** Maximum ratio of |dy| / |dx| allowed before treating movement as vertical scroll. */
  maxVerticalRatio: number;
  /** Hard minimum horizontal distance (px) required to commit even on narrow tracks. */
  minCommitDistancePx: number;
}

export const DEFAULT_SWIPE_GESTURE_CONFIG: SwipeGestureConfig = {
  commitThreshold: 0.78,
  activationDistancePx: 8,
  maxVerticalRatio: 0.85,
  minCommitDistancePx: 48,
};

export interface SwipeGestureState {
  pointerId: number | null;
  active: boolean;
  engaged: boolean;
  cancelledByScroll: boolean;
  startX: number;
  startY: number;
  currentX: number;
  currentY: number;
  maxTravelPx: number;
  offsetPx: number;
  progress: number;
  committed: boolean;
}

export function createIdleSwipeState(): SwipeGestureState {
  return {
    pointerId: null,
    active: false,
    engaged: false,
    cancelledByScroll: false,
    startX: 0,
    startY: 0,
    currentX: 0,
    currentY: 0,
    maxTravelPx: 0,
    offsetPx: 0,
    progress: 0,
    committed: false,
  };
}

export function startSwipeGesture(
  pointerId: number,
  clientX: number,
  clientY: number,
  maxTravelPx: number
): SwipeGestureState {
  const safeMax = Number.isFinite(maxTravelPx) && maxTravelPx > 0 ? maxTravelPx : 0;
  return {
    pointerId,
    active: true,
    engaged: false,
    cancelledByScroll: false,
    startX: clientX,
    startY: clientY,
    currentX: clientX,
    currentY: clientY,
    maxTravelPx: safeMax,
    offsetPx: 0,
    progress: 0,
    committed: false,
  };
}

export interface SwipeGestureUpdateResult {
  state: SwipeGestureState;
  shouldCommit: boolean;
}

export function updateSwipeGesture(
  state: SwipeGestureState,
  pointerId: number,
  clientX: number,
  clientY: number,
  config: SwipeGestureConfig = DEFAULT_SWIPE_GESTURE_CONFIG
): SwipeGestureUpdateResult {
  if (!state.active || state.committed || state.cancelledByScroll) {
    return { state, shouldCommit: false };
  }
  if (state.pointerId !== null && pointerId !== state.pointerId) {
    return { state, shouldCommit: false };
  }

  const dx = clientX - state.startX;
  const dy = clientY - state.startY;
  const absDx = Math.abs(dx);
  const absDy = Math.abs(dy);

  let engaged = state.engaged;
  if (!engaged) {
    if (absDx < config.activationDistancePx && absDy < config.activationDistancePx) {
      return {
        state: {
          ...state,
          currentX: clientX,
          currentY: clientY,
        },
        shouldCommit: false,
      };
    }

    // If movement is primarily vertical or leftward (reverse), cancel without triggering.
    if (absDy > absDx * config.maxVerticalRatio && absDy >= config.activationDistancePx) {
      return {
        state: {
          ...state,
          currentX: clientX,
          currentY: clientY,
          offsetPx: 0,
          progress: 0,
          cancelledByScroll: true,
          active: false,
        },
        shouldCommit: false,
      };
    }

    if (dx <= 0) {
      return {
        state: {
          ...state,
          currentX: clientX,
          currentY: clientY,
          offsetPx: 0,
          progress: 0,
        },
        shouldCommit: false,
      };
    }

    engaged = true;
  }

  const maxTravel = Math.max(0, state.maxTravelPx);
  const clampedOffset = Math.max(0, Math.min(dx, maxTravel));
  const progress = maxTravel > 0 ? clampedOffset / maxTravel : 0;

  return {
    state: {
      ...state,
      engaged,
      currentX: clientX,
      currentY: clientY,
      offsetPx: clampedOffset,
      progress,
    },
    shouldCommit: false,
  };
}

export function endSwipeGesture(
  state: SwipeGestureState,
  pointerId: number,
  config: SwipeGestureConfig = DEFAULT_SWIPE_GESTURE_CONFIG
): SwipeGestureUpdateResult {
  if (!state.active || state.committed) {
    return { state, shouldCommit: false };
  }
  if (state.pointerId !== null && pointerId !== state.pointerId) {
    return { state, shouldCommit: false };
  }

  const dx = state.currentX - state.startX;
  const maxTravel = Math.max(0, state.maxTravelPx);
  const commitPx = Math.max(
    config.minCommitDistancePx,
    maxTravel * config.commitThreshold
  );
  const meetsThreshold =
    state.engaged &&
    !state.cancelledByScroll &&
    dx > 0 &&
    maxTravel > 0 &&
    state.offsetPx >= Math.min(commitPx, maxTravel) &&
    state.progress >= config.commitThreshold;

  if (meetsThreshold) {
    return {
      state: {
        ...state,
        active: false,
        committed: true,
        offsetPx: maxTravel,
        progress: 1,
      },
      shouldCommit: true,
    };
  }

  return {
    state: createIdleSwipeState(),
    shouldCommit: false,
  };
}
