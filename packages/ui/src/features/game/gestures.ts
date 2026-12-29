/**
 * Pure stage gesture & pull-dismiss math matching Android baseline:
 * - Gestures.kt:33, 75-79, 93-101
 * - GameScreen.kt:282-284 (edge shields: 24dp side, 32dp top, 56dp bottom)
 * - PullDismiss.kt (120dp / 22% sheet height / 1000dp/s / 64dp vertical-dominant pull)
 */
export const GESTURE_CONSTANTS = {
  LONG_PRESS_MS: 350,
  TWO_FINGER_TAP_MS: 450,
  SWIPE_UP_DP: 64,
  VERTICAL_DOMINANCE_RATIO: 1.5,
  TOUCH_SLOP_DP: 8,
  EDGE_SIDE_DP: 24,
  EDGE_TOP_DP: 32,
  EDGE_BOTTOM_DP: 56,
} as const;

export function isNearScreenEdge(
  x: number,
  y: number,
  screenWidth: number,
  screenHeight: number,
  density = 1,
): boolean {
  const side = GESTURE_CONSTANTS.EDGE_SIDE_DP * density;
  const top = GESTURE_CONSTANTS.EDGE_TOP_DP * density;
  const bottom = GESTURE_CONSTANTS.EDGE_BOTTOM_DP * density;
  return x < side || x > screenWidth - side || y < top || y > screenHeight - bottom;
}

export function isSwipeUpGesture(dx: number, dy: number, density = 1): boolean {
  const threshold = GESTURE_CONSTANTS.SWIPE_UP_DP * density;
  return -dy > threshold && Math.abs(dy) > Math.abs(dx) * GESTURE_CONSTANTS.VERTICAL_DOMINANCE_RATIO;
}

export function isPullDownGesture(dx: number, dy: number, density = 1): boolean {
  const threshold = GESTURE_CONSTANTS.SWIPE_UP_DP * density;
  return dy > threshold && Math.abs(dy) > Math.abs(dx) * GESTURE_CONSTANTS.VERTICAL_DOMINANCE_RATIO;
}

export function isTwoFingerTap(maxPointers: number, durationMs: number): boolean {
  return maxPointers >= 2 && durationMs < GESTURE_CONSTANTS.TWO_FINGER_TAP_MS;
}

export const PullDismissLogic = {
  MAX_DISTANCE_DP: 120,
  MIN_PULL_DP: 64,
  DISTANCE_FRAC: 0.22,
  VELOCITY_DP_S: 1000,
  MIN_TRAVEL_FOR_VELOCITY_DP: 24,
  VERTICAL_RATIO: 1.5,

  distanceThresholdPx(sheetHeightPx: number, density = 1): number {
    if (sheetHeightPx <= 0) return this.MAX_DISTANCE_DP * density;
    return Math.min(this.MAX_DISTANCE_DP * density, Math.max(this.MIN_PULL_DP * density, this.DISTANCE_FRAC * sheetHeightPx));
  },

  isVerticalDominant(dx: number, dy: number): boolean {
    return dy > 0 && Math.abs(dy) > Math.abs(dx) * this.VERTICAL_RATIO;
  },

  shouldDismiss(
    offsetPx: number,
    velocityPxS: number,
    sheetHeightPx: number,
    density = 1,
    dxPx = 0,
  ): boolean {
    if (offsetPx <= 0) return false;
    if (Math.abs(dxPx) > 0 && Math.abs(offsetPx) <= Math.abs(dxPx) * this.VERTICAL_RATIO) return false;
    const dist = this.distanceThresholdPx(sheetHeightPx, density);
    return (
      offsetPx >= dist ||
      (offsetPx >= this.MIN_TRAVEL_FOR_VELOCITY_DP * density && velocityPxS >= this.VELOCITY_DP_S * density)
    );
  },

  scrimAlpha(offsetPx: number, sheetHeightPx: number): number {
    if (sheetHeightPx <= 0) return 1;
    return Math.max(0, Math.min(1, 1 - offsetPx / sheetHeightPx));
  },
} as const;
