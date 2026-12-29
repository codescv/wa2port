import type { DisplayLang } from '@wa2port/engine';

export type BarPlacement = 'SIDE' | 'TOP' | 'OVERLAY' | 'PORTRAIT_BAR';
export type DeckBothMode = 'TWO_COL' | 'STACKED';

export interface DpRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export function rectWidth(r: DpRect): number {
  return r.right - r.left;
}

export function rectHeight(r: DpRect): number {
  return r.bottom - r.top;
}

export const TextScale = {
  MIN: 70,
  MAX: 150,
  DEFAULT: 100,
  STEP: 5,
  PRESETS: [85, 100, 115, 130, 145] as const,

  clamp(percent: number): number {
    return Math.max(this.MIN, Math.min(this.MAX, Math.round(percent)));
  },

  factor(percent: number): number {
    return this.clamp(percent) / 100;
  },

  nextPreset(percent: number): number {
    for (const p of this.PRESETS) {
      if (p > percent) return p;
    }
    return this.PRESETS[0];
  },

  step(percent: number, up: boolean): number {
    const p = this.clamp(percent);
    const next = up ? (Math.floor(p / this.STEP) + 1) * this.STEP : (Math.floor((p + this.STEP - 1) / this.STEP) - 1) * this.STEP;
    return this.clamp(next);
  },
} as const;

export const TEXT_SPEED_INSTANT = 120;

export const ScreenClass = {
  COMPACT_MAX_WIDTH_DP: 600,
  SINGLE_COL_MAX_WIDTH_DP: 480,

  isPortrait(widthDp: number, heightDp: number): boolean {
    return heightDp > widthDp;
  },

  isCompact(isPortrait: boolean, widthDp: number): boolean {
    return isPortrait || widthDp < this.COMPACT_MAX_WIDTH_DP;
  },
} as const;

export const MessageLayout = {
  STAGE_W: 1280,
  STAGE_H: 720,
  MAIN_PX: 30,
  SECONDARY_PX: 22,
  NAME_PX: 25,
  TWO_COL_PX: 28,
  TWO_COL_MAX_CHARS: 19,
  SINGLE_MAX_CHARS: 34,
  NOVEL_TWO_COL_PX: 26,
  LINE_PITCH: 1.5,
  ADV_LEFT: 0.05,
  ADV_RIGHT: 0.95,
  ADV_TOP: 0.715,
  ADV_BOTTOM: 0.975,
  ADV_PAD: 22,
  ADV_COL_GAP: 30,
  ADV_TOP_MIN: 0.56,
  ADV_MIN_LINES: 3,
  ADV_TWO_COL_LINES: 4,
  ADV_FIT_MARGIN: 1,
  NOVEL_LEFT: 0.08,
  NOVEL_WIDTH: 0.84,
  NOVEL_COL_GAP: 36,
  NOVEL_MIN_CHARS: 8,

  lineCap(availPx: number, sizePx: number, maxChars: number): number {
    if (sizePx <= 0) return maxChars;
    return Math.min(maxChars, Math.max(1, Math.floor(availPx / sizePx)));
  },

  advSingleWidth(): number {
    return (this.ADV_RIGHT - this.ADV_LEFT) * this.STAGE_W - this.ADV_PAD * 2;
  },

  advColumnGapFor(glyphPx: number): number {
    return this.ADV_COL_GAP * Math.max(1, glyphPx / this.TWO_COL_PX);
  },

  advColumnGap(textScale: number): number {
    return this.advColumnGapFor(this.TWO_COL_PX * textScale);
  },

  advColumnWidth(textScale: number): number {
    return (this.advSingleWidth() - this.advColumnGap(textScale)) / 2;
  },

  advTop(textScale: number, twoCol = false): number {
    const lines = twoCol ? this.ADV_TWO_COL_LINES : this.ADV_MIN_LINES;
    const glyphPx = twoCol ? this.TWO_COL_PX : this.MAIN_PX;
    const need = lines * this.LINE_PITCH * glyphPx * textScale + this.ADV_FIT_MARGIN;
    const top = (this.ADV_BOTTOM * this.STAGE_H - this.ADV_PAD * 0.6 - this.ADV_PAD * 1.25 - need) / this.STAGE_H;
    return Math.max(this.ADV_TOP_MIN, Math.min(this.ADV_TOP, top));
  },
} as const;

const DECK_SCALE = 412 / 720;

export const DeckLayout = {
  DECK_SCALE,
  STACKED_GAP_DP: 18,
  DECK_GAP_DP: 20,
  DECK_SIDE_DP: 16,
  DECK_BOTTOM_DP: 8,
  CHOICE_GAP_DP: 8,
  PROMPT_MAX_FRAC: 0.45,
  DECK_LINES: 3,
  PROMPT_LINES: 2,

  em(stagePx: number, textScale: number, s = DECK_SCALE): number {
    return stagePx * s * textScale;
  },

  pad(s = DECK_SCALE): number {
    return MessageLayout.ADV_PAD * s;
  },

  textWidth(frameWidth: number, s = DECK_SCALE): number {
    return frameWidth - 2 * this.pad(s);
  },

  columnGap(textScale: number, s = DECK_SCALE): number {
    return MessageLayout.advColumnGap(textScale) * s;
  },

  bothMode(textWidth: number, textScale: number, s = DECK_SCALE): DeckBothMode {
    const em = this.em(MessageLayout.TWO_COL_PX, textScale, s);
    const colW = (textWidth - this.columnGap(textScale, s)) / 2;
    return colW >= MessageLayout.TWO_COL_MAX_CHARS * em ? 'TWO_COL' : 'STACKED';
  },

  minDeckDp(textScale: number, stacked: boolean): number {
    const s = this.DECK_SCALE;
    const em = this.em(stacked ? MessageLayout.TWO_COL_PX : MessageLayout.MAIN_PX, textScale, s);
    const nameOverhang = 0.55 * MessageLayout.NAME_PX * 1.5 * s * textScale;
    const chrome = (1.25 + 0.6) * this.pad(s);
    const blockH = this.DECK_LINES * MessageLayout.LINE_PITCH * em;
    const second = stacked ? this.STACKED_GAP_DP + blockH : 0;
    return this.DECK_GAP_DP + nameOverhang + chrome + blockH + second + this.DECK_BOTTOM_DP;
  },

  promptDeckDp(textScale: number, stacked: boolean): number {
    const s = this.DECK_SCALE;
    const em = this.em(stacked ? MessageLayout.TWO_COL_PX : MessageLayout.MAIN_PX, textScale, s);
    // Match actual `.wa2-msg-window` padding (18 + 12px) + 3px border, scaling up on wider decks.
    const chrome = Math.max(34, (1.25 + 0.6) * this.pad(s));
    // Reserve ruby-safe pitch (1.85em from `.wa2-rich-block--ruby`) for 3 JP lines so prompt
    // text never clips to a single line at textScale >= 130%.
    const jpBlockH = this.DECK_LINES * 1.85 * em;
    const cnBlockH = this.PROMPT_LINES * MessageLayout.LINE_PITCH * em;
    const second = stacked ? this.STACKED_GAP_DP + cnBlockH : 0;
    return chrome + jpBlockH + second;
  },

  promptHeight(deckHeight: number, textScale: number, stacked: boolean): number {
    return Math.min(this.PROMPT_MAX_FRAC * deckHeight, this.promptDeckDp(textScale, stacked));
  },
} as const;

export interface GameGeometry {
  readonly portrait: boolean;
  readonly placement: BarPlacement;
  readonly content: DpRect;
  readonly stage: DpRect;
  readonly side: number;
  readonly topBox: number;
  readonly hudTop: number;
  readonly hudHeight: number;
  readonly deck: DpRect | null;
  readonly advFrame: DpRect | null;
  readonly choiceRect: DpRect | null;
  readonly bothMode: DeckBothMode;
  readonly stageWidth: number;
  readonly stageHeight: number;
}

export const GameLayout = {
  HUD_HEIGHT_DP: 48,
  SIDE_MIN_DP: 60,
  TOP_MIN_DP: 56,

  compute(
    wDp: number,
    hDp: number,
    insetTopDp: number,
    insetBottomDp: number,
    textScale: number,
    lang: DisplayLang,
    hasChoices: boolean,
    hasLine: boolean,
  ): GameGeometry {
    if (hDp > wDp) {
      return this.portrait(wDp, hDp, insetTopDp, insetBottomDp, textScale, lang, hasChoices, hasLine);
    }
    return this.landscape(wDp, hDp);
  },

  landscape(w: number, h: number): GameGeometry {
    const stageW = Math.min(w, (h * 16) / 9);
    const stageH = (stageW * 9) / 16;
    const side = (w - stageW) / 2;
    const topBox = (h - stageH) / 2;
    const placement: BarPlacement =
      side >= this.SIDE_MIN_DP ? 'SIDE' : topBox >= this.TOP_MIN_DP ? 'TOP' : 'OVERLAY';
    return {
      portrait: false,
      placement,
      content: { left: side, top: topBox, right: side + stageW, bottom: topBox + stageH },
      stage: { left: 0, top: 0, right: stageW, bottom: stageH },
      side,
      topBox,
      hudTop: 0,
      hudHeight: 0,
      deck: null,
      advFrame: null,
      choiceRect: null,
      bothMode: 'TWO_COL',
      stageWidth: stageW,
      stageHeight: stageH,
    };
  },

  portrait(
    w: number,
    h: number,
    insetTop: number,
    insetBottom: number,
    textScale: number,
    lang: DisplayLang,
    hasChoices: boolean,
    hasLine: boolean,
  ): GameGeometry {
    const stageTop = insetTop;
    const hudTop = h - insetBottom - this.HUD_HEIGHT_DP;
    const availH = hudTop - stageTop;
    const deckW = w - 2 * DeckLayout.DECK_SIDE_DP;
    const bothMode = DeckLayout.bothMode(DeckLayout.textWidth(deckW), textScale);
    const stacked = lang === 'BOTH' && bothMode === 'STACKED';
    const deckMin = DeckLayout.minDeckDp(textScale, stacked);
    const stageW = Math.min(w, (Math.max(0, availH - deckMin) * 16) / 9);
    const stageH = (stageW * 9) / 16;
    const stageLeft = (w - stageW) / 2;
    const contentH = hudTop - stageTop;
    const deckTop = stageH + DeckLayout.DECK_GAP_DP;
    const deckBottom = Math.max(deckTop, contentH - DeckLayout.DECK_BOTTOM_DP);
    const deck: DpRect = {
      left: DeckLayout.DECK_SIDE_DP,
      top: deckTop,
      right: w - DeckLayout.DECK_SIDE_DP,
      bottom: deckBottom,
    };
    const hasPromptChoices = hasChoices && hasLine;
    let advFrame: DpRect;
    let choiceRect: DpRect | null;
    if (!hasPromptChoices) {
      advFrame = deck;
      choiceRect = hasChoices ? deck : null;
    } else {
      const promptH = DeckLayout.promptHeight(rectHeight(deck), textScale, stacked);
      advFrame = { ...deck, bottom: deck.top + promptH };
      const cTop = advFrame.bottom + DeckLayout.CHOICE_GAP_DP;
      choiceRect = {
        left: deck.left,
        top: cTop,
        right: deck.right,
        bottom: Math.max(cTop, deck.bottom),
      };
    }
    return {
      portrait: true,
      placement: 'PORTRAIT_BAR',
      content: { left: 0, top: stageTop, right: w, bottom: Math.max(stageTop, hudTop) },
      stage: { left: stageLeft, top: 0, right: stageLeft + stageW, bottom: stageH },
      side: 0,
      topBox: 0,
      hudTop,
      hudHeight: this.HUD_HEIGHT_DP,
      deck,
      advFrame,
      choiceRect,
      bothMode,
      stageWidth: stageW,
      stageHeight: stageH,
    };
  },
} as const;

export const AdvPillsLogic = {
  PILL_H: 36,
  VOICE_W: 92,
  AI_W: 108,
  AI_SHORT_W: 86,
  PILL_GAP: 10,
  NAME_GAP: 10,

  showsAi(jpEmpty: boolean): boolean {
    return !jpEmpty;
  },

  showsRimAi(jpEmpty: boolean, portrait: boolean): boolean {
    return !jpEmpty && !portrait;
  },
} as const;

export const QuickBarLayout = {
  SIDE_PAD_DP: 8,
  GAP_DP: 3,
  INNER_PAD_DP: 4,
  SMALL_FONT_BELOW_DP: 52,
  MIN_LABEL_SCALE: 0.6,

  buttonWidth(barWidthDp: number, count: number): number {
    if (count <= 0) return 0;
    return (barWidthDp - 2 * this.SIDE_PAD_DP - this.GAP_DP * (count - 1)) / count;
  },

  touchWidth(barWidthDp: number, count: number): number {
    if (count <= 0) return 0;
    return this.buttonWidth(barWidthDp, count) + this.GAP_DP;
  },

  fontDp(buttonWidthDp: number): number {
    return buttonWidthDp < this.SMALL_FONT_BELOW_DP ? 11 : 12;
  },

  showsVoiceKey(isNovelMode: boolean, hasVoice: boolean, portrait: boolean): boolean {
    return isNovelMode && hasVoice && !portrait;
  },

  showsAiKey(isNovelMode: boolean, portrait: boolean): boolean {
    return isNovelMode || portrait;
  },

  portraitOrder<T>(left: readonly T[], right: readonly T[], logItem: T): T[] {
    if (!left.includes(logItem)) return [...left, ...right];
    return [logItem, ...left.filter((x) => x !== logItem), ...right];
  },

  rowOrder<T>(left: readonly T[], right: readonly T[], voiceItem: T | null, aiItem: T | null): T[] {
    if (!voiceItem || !aiItem || !left.includes(voiceItem) || !right.includes(aiItem)) {
      return [...left, ...right];
    }
    return [
      ...left.filter((x) => x !== voiceItem),
      aiItem,
      voiceItem,
      ...right.filter((x) => x !== aiItem),
    ];
  },
} as const;

export function toggleJpBoth(lang: DisplayLang): DisplayLang {
  return lang === 'BOTH' ? 'JP' : 'BOTH';
}

export function clampPanOffset(
  offset: { x: number; y: number },
  scale: number,
  containerW: number,
  containerH: number,
): { x: number; y: number } {
  if (containerW <= 0 || containerH <= 0 || scale <= 1) return { x: 0, y: 0 };
  const cgAspect = 16 / 9;
  const fittedW = containerW / containerH > cgAspect ? containerH * cgAspect : containerW;
  const fittedH = containerW / containerH > cgAspect ? containerH : containerW / cgAspect;
  const maxX = Math.max(0, (fittedW * scale - containerW) / 2);
  const maxY = Math.max(0, (fittedH * scale - containerH) / 2);
  return {
    x: Math.max(-maxX, Math.min(maxX, offset.x)),
    y: Math.max(-maxY, Math.min(maxY, offset.y)),
  };
}
