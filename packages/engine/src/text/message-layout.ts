import { Wa2I18n, type Wa2Strings } from '../i18n/strings.js';

const f = Math.fround;

/**
 * Pure geometry of the message window (ADV) and NOVEL page in 1280×720 stage pixels plus the
 * font-size ([TextScale]) rules (port of `MessageLayout.kt`). All math is binary32 like Kotlin.
 */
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
  ADV_LEFT: f(0.05),
  ADV_RIGHT: f(0.95),
  ADV_TOP: f(0.715),
  ADV_BOTTOM: f(0.975),
  ADV_PAD: 22,
  ADV_COL_GAP: 30,
  ADV_TOP_MIN: f(0.56),
  ADV_MIN_LINES: 3,
  ADV_TWO_COL_LINES: 4,
  ADV_FIT_MARGIN: 1,
  NOVEL_LEFT: f(0.08),
  NOVEL_WIDTH: f(0.84),
  NOVEL_COL_GAP: 36,
  NOVEL_MIN_CHARS: 8,

  /** Per-line cap for a column [availPx] wide at glyph size [sizePx]: `min(maxChars, max(1, floor(avail/size)))`. */
  lineCap(availPx: number, sizePx: number, maxChars: number): number {
    if (sizePx <= 0) return maxChars;
    return Math.min(maxChars, Math.max(Math.floor(f(availPx / sizePx)), 1));
  },

  /** Balanced per-line cap for a paragraph of [chars] full-width characters under [maxChars]. */
  balancedCap(chars: number, maxChars: number): number {
    if (maxChars <= 0 || chars <= maxChars) return maxChars;
    const lines = Math.ceil(f(chars / maxChars));
    const even = Math.ceil(f(chars / lines));
    const lastWithSlack = f(chars - f(f(lines - 1) * f(even + 1)));
    const slack = lastWithSlack >= Math.max(4, f(even / 2)) ? 1 : 0;
    return Math.min(maxChars, f(even + slack));
  },

  /** Text area height of the ADV window for a window top at [topFrac]. */
  advTextAvail(topFrac: number): number {
    const top = f(topFrac * 720);
    const bottom = f(MessageLayout.ADV_BOTTOM * 720);
    const textTop = f(top + f(22 * 1.25));
    return f(f(bottom - f(22 * f(0.6))) - textTop);
  },

  /** ADV window top fraction for [textScale] (3 main lines, or 4 two-column lines), clamped. */
  advTop(textScale: number, twoCol = false): number {
    const lines = twoCol ? 4 : 3;
    const glyphPx = twoCol ? 28 : 30;
    const need = f(f(f(f(lines * 1.5) * glyphPx) * textScale) + 1);
    const top = f(f(f(f(f(MessageLayout.ADV_BOTTOM * 720) - f(22 * f(0.6))) - f(22 * 1.25)) - need) / 720);
    return Math.min(Math.max(top, MessageLayout.ADV_TOP_MIN), MessageLayout.ADV_TOP);
  },

  advColumnGapFor(glyphPx: number): number {
    return f(30 * Math.max(1, f(glyphPx / 28)));
  },

  advColumnWidthFor(glyphPx: number): number {
    return f(f(MessageLayout.advSingleWidth() - MessageLayout.advColumnGapFor(glyphPx)) / 2);
  },

  advColumnGap(textScale: number): number {
    return MessageLayout.advColumnGapFor(f(28 * textScale));
  },

  advColumnWidth(textScale: number): number {
    return MessageLayout.advColumnWidthFor(f(28 * textScale));
  },

  advSingleWidth(): number {
    return f(f(f(MessageLayout.ADV_RIGHT - MessageLayout.ADV_LEFT) * 1280) - 44);
  },

  novelColumnWidth(width: number, scale: number): number {
    return f(f(width - f(36 * Math.max(scale, f(0.01)))) / 2);
  },

  novelLineCap(width: number, scale: number): number {
    const size = f(26 * scale);
    if (size <= 0) return 19;
    return Math.max(Math.floor(f(MessageLayout.novelColumnWidth(width, scale) / size)), 8);
  },
};

/** Policy for script `\n` breaks when wrapping. */
export type Reflow = 'KEEP_ALL' | 'SENTENCE' | 'JOIN_ALL';

/** `Reflow.entries` in declaration order. */
export const Reflow = {
  entries: ['KEEP_ALL', 'SENTENCE', 'JOIN_ALL'] as const satisfies readonly Reflow[],
};

const PRESETS: ReadonlyArray<readonly [number, string]> = [
  [85, '小'],
  [100, '标准'],
  [115, '大'],
  [130, '特大'],
  [145, '超大'],
];

/** Font size setting (`Settings.textScale` percent): range, presets, ± steps, quick-bar cycle. */
export const TextScale = {
  MIN: 70,
  MAX: 150,
  DEFAULT: 100,
  STEP: 5,
  PRESETS,

  clamp(percent: number): number {
    return Math.min(Math.max(percent, 70), 150);
  },

  factor(percent: number): number {
    return f(TextScale.clamp(percent) / 100);
  },

  localizedPresets(strings: Wa2Strings = Wa2I18n.s): Array<[number, string]> {
    return [
      [85, strings.textScaleSmall],
      [100, strings.textScaleNormal],
      [115, strings.textScaleLarge],
      [130, strings.textScaleXLarge],
      [145, strings.textScaleXXLarge],
    ];
  },

  presetLabel(percent: number, strings?: Wa2Strings): string | null {
    if (strings) return strings.textScalePresetLabel(percent);
    return PRESETS.find((p) => p[0] === percent)?.[1] ?? null;
  },

  /** Next preset above [percent], wrapping to the smallest (100 → 115 → 130 → 145 → 85). */
  nextPreset(percent: number): number {
    return PRESETS.find((p) => p[0] > percent)?.[0] ?? PRESETS[0]![0];
  },

  /** One `+`/`−` step to the next multiple of [STEP] in that direction, clamped. */
  step(percent: number, up: boolean): number {
    const p = TextScale.clamp(percent);
    const next = up ? (Math.trunc(p / 5) + 1) * 5 : (Math.trunc((p + 5 - 1) / 5) - 1) * 5;
    return TextScale.clamp(next);
  },
};
