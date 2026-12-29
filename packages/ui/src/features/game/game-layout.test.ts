import { describe, expect, it } from 'vitest';
import {
  AdvPillsLogic,
  DeckLayout,
  GameLayout,
  QuickBarLayout,
  ScreenClass,
  TextScale,
  clampPanOffset,
  rectHeight,
} from './game-layout.js';
import {
  GESTURE_CONSTANTS,
  PullDismissLogic,
  isNearScreenEdge,
  isPullDownGesture,
  isSwipeUpGesture,
  isTwoFingerTap,
} from './gestures.js';
import { MovieSkipGate } from './movie-skip-gate.js';

describe('GameLayout, DeckLayout, TextScale, QuickBarLayout, ClampPan', () => {
  it('computes Portrait Split-Stage Theater geometry with 16:9 top stage, reading deck, and 48dp bottom bar', () => {
    const g = GameLayout.compute(412, 915, 8, 16, 1.0, 'BOTH', false, true);
    expect(g.portrait).toBe(true);
    expect(g.placement).toBe('PORTRAIT_BAR');
    expect(g.stageWidth).toBeCloseTo(412, 1);
    expect(g.stageHeight).toBeCloseTo((412 * 9) / 16, 1);
    expect(g.bothMode).toBe('STACKED');
    expect(g.hudHeight).toBe(48);
    expect(g.deck).not.toBeNull();
    expect(g.advFrame).toEqual(g.deck);
    expect(g.choiceRect).toBeNull();
  });

  it('splits portrait reading deck into prompt + choice cards when choices and prompt line coexist', () => {
    const g = GameLayout.compute(412, 915, 8, 16, 1.0, 'BOTH', true, true);
    expect(g.deck).not.toBeNull();
    expect(g.advFrame).not.toBeNull();
    expect(g.choiceRect).not.toBeNull();
    expect(rectHeight(g.advFrame!)).toBeLessThan(rectHeight(g.deck!));
    expect(g.choiceRect!.top).toBeGreaterThan(g.advFrame!.bottom);
  });

  it('prevents prompt text clipping and QuickBar overlap in portrait at textScale 130% and 145% with Android nav insets (M-U4)', () => {
    // 412x915 portrait with Android status bar (28px) and gesture-nav QuickBar (84px -> insetBottom 40px)
    for (const scale of [1.3, 1.45]) {
      for (const lang of ['JP', 'BOTH'] as const) {
        const g = GameLayout.compute(412, 915, 28, 40, scale, lang, true, true);
        expect(g.advFrame).not.toBeNull();
        expect(g.choiceRect).not.toBeNull();
        // Prompt box must leave room for >= 3 ruby-safe JP lines above the 33px CSS padding/border chrome
        const innerPromptH = rectHeight(g.advFrame!) - 33;
        expect(innerPromptH).toBeGreaterThanOrEqual(115);
        // Choice container sits strictly below advFrame and strictly above the bottom HUD bar
        expect(g.choiceRect!.top).toBeGreaterThan(g.advFrame!.bottom);
        const choiceScreenBottom = g.content.top + g.choiceRect!.bottom;
        expect(choiceScreenBottom).toBeLessThanOrEqual(g.hudTop - DeckLayout.DECK_BOTTOM_DP);
        // Adequate vertical budget remains for choice cards (or scroll list)
        expect(rectHeight(g.choiceRect!)).toBeGreaterThanOrEqual(240);
      }
    }
  });

  it('computes Landscape SIDE, TOP, and OVERLAY QuickBar placements accurately', () => {
    const wide = GameLayout.compute(915, 412, 0, 0, 1.0, 'BOTH', false, true);
    expect(wide.portrait).toBe(false);
    expect(wide.placement).toBe('SIDE');
    expect(wide.side).toBeGreaterThanOrEqual(60);

    const tallLandscape = GameLayout.compute(800, 620, 0, 0, 1.0, 'BOTH', false, true);
    expect(tallLandscape.placement).toBe('TOP');
    expect(tallLandscape.topBox).toBeGreaterThanOrEqual(56);

    const exact16x9 = GameLayout.compute(1280, 720, 0, 0, 1.0, 'BOTH', false, true);
    expect(exact16x9.placement).toBe('OVERLAY');
  });

  it('enforces TextScale 70..150% clamping, ±5 steps, and 85/100/115/130/145 presets', () => {
    expect(TextScale.PRESETS).toEqual([85, 100, 115, 130, 145]);
    expect(TextScale.clamp(50)).toBe(70);
    expect(TextScale.clamp(200)).toBe(150);
    expect(TextScale.step(100, true)).toBe(105);
    expect(TextScale.step(100, false)).toBe(95);
    expect(TextScale.nextPreset(100)).toBe(115);
    expect(TextScale.nextPreset(145)).toBe(85);
  });

  it('matches Android QuickBar portrait order and >=48dp touch width on 360dp phones', () => {
    expect(QuickBarLayout.touchWidth(360, 7)).toBeGreaterThanOrEqual(48);
    expect(QuickBarLayout.showsAiKey(false, true)).toBe(true);
    expect(QuickBarLayout.showsAiKey(false, false)).toBe(false);
    expect(QuickBarLayout.showsVoiceKey(true, true, true)).toBe(false);
    expect(QuickBarLayout.showsVoiceKey(true, true, false)).toBe(true);
    expect(AdvPillsLogic.showsRimAi(false, false)).toBe(true);
    expect(AdvPillsLogic.showsRimAi(false, true)).toBe(false);

    const log = 'LOG';
    const ordered = QuickBarLayout.portraitOrder(['AUTO', 'SKIP', log], ['AI', 'LANG', 'QSAVE', 'MENU'], log);
    expect(ordered).toEqual(['LOG', 'AUTO', 'SKIP', 'AI', 'LANG', 'QSAVE', 'MENU']);
  });

  it('clamps CG viewer pan to the fitted 16:9 rect in both landscape and portrait', () => {
    // Portrait 412x915 at 2x: fitted 16:9 image is 412x231.75 -> scaled 824x463.5 (still shorter than 915 -> maxY == 0!)
    const clampedPortrait = clampPanOffset({ x: 999, y: 999 }, 2, 412, 915);
    expect(clampedPortrait.x).toBeCloseTo(206, 1);
    expect(clampedPortrait.y).toBe(0);

    // At 1x zoom, pan is always zero
    expect(clampPanOffset({ x: 50, y: 50 }, 1, 1280, 720)).toEqual({ x: 0, y: 0 });
  });

  it('identifies compact screen class and DeckLayout two-column tablet threshold', () => {
    expect(ScreenClass.isCompact(true, 800)).toBe(true);
    expect(ScreenClass.isCompact(false, 599)).toBe(true);
    expect(ScreenClass.isCompact(false, 640)).toBe(false);
    expect(DeckLayout.bothMode(380, 1.0)).toBe('STACKED');
    expect(DeckLayout.bothMode(900, 1.0)).toBe('TWO_COL');
  });
});

describe('Gestures, Edge Shields, PullDismissLogic & MovieSkipGate', () => {
  it('enforces exact 24/32/56dp edge shields and 64dp |dy|>1.5|dx| swipe-up threshold', () => {
    expect(GESTURE_CONSTANTS.LONG_PRESS_MS).toBe(350);
    expect(GESTURE_CONSTANTS.TWO_FINGER_TAP_MS).toBe(450);

    // Edge shields
    expect(isNearScreenEdge(23, 200, 412, 915, 1)).toBe(true);
    expect(isNearScreenEdge(389, 200, 412, 915, 1)).toBe(true);
    expect(isNearScreenEdge(200, 31, 412, 915, 1)).toBe(true);
    expect(isNearScreenEdge(200, 860, 412, 915, 1)).toBe(true);
    expect(isNearScreenEdge(200, 400, 412, 915, 1)).toBe(false);

    // Swipe-up dominance
    expect(isSwipeUpGesture(10, -70, 1)).toBe(true);
    expect(isSwipeUpGesture(50, -70, 1)).toBe(false); // |dy| <= 1.5|dx|
    expect(isSwipeUpGesture(0, -60, 1)).toBe(false); // < 64dp

    // Pull-down dominance
    expect(isPullDownGesture(10, 70, 1)).toBe(true);
    expect(isPullDownGesture(60, 70, 1)).toBe(false);

    // Two-finger tap
    expect(isTwoFingerTap(2, 300)).toBe(true);
    expect(isTwoFingerTap(2, 500)).toBe(false);
    expect(isTwoFingerTap(1, 200)).toBe(false);
  });

  it('enforces PullDismissLogic distance, velocity, vertical ratio, and scrim fade', () => {
    expect(PullDismissLogic.shouldDismiss(130, 0, 500, 1, 10)).toBe(true);
    expect(PullDismissLogic.shouldDismiss(130, 0, 500, 1, 100)).toBe(false); // diagonal rejected
    expect(PullDismissLogic.shouldDismiss(30, 1200, 500, 1, 5)).toBe(true); // fast flick >= 1000dp/s
    expect(PullDismissLogic.shouldDismiss(30, 200, 500, 1, 0)).toBe(false);
    expect(PullDismissLogic.scrimAlpha(0, 500)).toBe(1);
    expect(PullDismissLogic.scrimAlpha(250, 500)).toBeCloseTo(0.5);
    expect(PullDismissLogic.scrimAlpha(500, 500)).toBe(0);
  });

  it('implements 2200ms tap-again MovieSkipGate on first view and immediate skip when already watched', () => {
    expect(MovieSkipGate.HINT_MS).toBe(2200);
    const first = new MovieSkipGate(true);
    expect(first.hintVisible).toBe(false);
    expect(first.requestSkip()).toBe(false);
    expect(first.hintVisible).toBe(true);
    const tok = first.hintToken;
    // Second tap while hint visible skips immediately
    expect(first.requestSkip()).toBe(true);
    // Expiring hint clears visibility
    first.expireHint(tok);
    expect(first.hintVisible).toBe(false);

    // Already-watched movie skips on first tap
    const watched = new MovieSkipGate(false);
    expect(watched.requestSkip()).toBe(true);
  });
});
