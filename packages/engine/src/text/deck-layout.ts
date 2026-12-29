import { MessageLayout } from './message-layout.js';

const f = Math.fround;
const DECK_SCALE = f(412 / 720);

/** 双语 deck layout: side-by-side columns (wide decks) or CN block above JP block (phones). */
export type BothMode = 'TWO_COL' | 'STACKED';

/**
 * Pure geometry of the portrait reading deck (port of `DeckLayout.kt`): every [MessageLayout]
 * stage-px constant rendered at [DECK_SCALE] dp per stage px. `s` = output units per stage px.
 */
export const DeckLayout = {
  DECK_SCALE,
  STACKED_GAP_DP: 18,
  DECK_GAP_DP: 20,
  DECK_SIDE_DP: 16,
  DECK_BOTTOM_DP: 8,
  CHOICE_GAP_DP: 8,
  PROMPT_MAX_FRAC: f(0.45),
  DECK_LINES: 3,
  PROMPT_LINES: 2,
  NOVEL_MIN_PARAGRAPH_LINES: 3,

  em(stagePx: number, textScale: number, s: number = DECK_SCALE): number {
    return f(f(stagePx * s) * textScale);
  },

  pad(s: number = DECK_SCALE): number {
    return f(MessageLayout.ADV_PAD * s);
  },

  textWidth(frameWidth: number, s: number = DECK_SCALE): number {
    return f(frameWidth - f(2 * DeckLayout.pad(s)));
  },

  capWidth(textWidth: number, em: number, s: number = DECK_SCALE): number {
    return f(textWidth - Math.max(0, f(em - DeckLayout.pad(s))));
  },

  lineCap(textWidth: number, em: number, s: number = DECK_SCALE): number {
    return MessageLayout.lineCap(DeckLayout.capWidth(textWidth, em, s), em, MessageLayout.SINGLE_MAX_CHARS);
  },

  columnGap(textScale: number, s: number = DECK_SCALE): number {
    return f(MessageLayout.advColumnGap(textScale) * s);
  },

  bothMode(textWidth: number, textScale: number, s: number = DECK_SCALE): BothMode {
    const em = DeckLayout.em(MessageLayout.TWO_COL_PX, textScale, s);
    const colW = f(f(textWidth - DeckLayout.columnGap(textScale, s)) / 2);
    return colW >= f(MessageLayout.TWO_COL_MAX_CHARS * em) ? 'TWO_COL' : 'STACKED';
  },

  /** Smallest deck height (dp) holding [DECK_LINES] lines per block without scrolling. */
  minDeckDp(textScale: number, stacked: boolean): number {
    const s = DECK_SCALE;
    const em = blockEm(textScale, stacked, s);
    const nameOverhang = f(f(f(f(f(0.55) * MessageLayout.NAME_PX) * 1.5) * s) * textScale);
    const chrome = f(f(f(1.25) + f(0.6)) * DeckLayout.pad(s));
    const second = stacked ? f(18 + blockHeight(3, em)) : 0;
    return f(f(f(f(f(20 + nameOverhang) + chrome) + blockHeight(3, em)) + second) + 8);
  },

  promptDeckDp(textScale: number, stacked: boolean): number {
    const s = DECK_SCALE;
    const em = blockEm(textScale, stacked, s);
    const chrome = f(f(f(1.25) + f(0.6)) * DeckLayout.pad(s));
    const second = stacked ? f(18 + blockHeight(2, em)) : 0;
    return f(f(chrome + blockHeight(2, em)) + second);
  },

  promptHeight(deckHeight: number, textScale: number, stacked: boolean): number {
    return Math.min(f(f(0.45) * deckHeight), DeckLayout.promptDeckDp(textScale, stacked));
  },

  textAvail(frameHeight: number, s: number = DECK_SCALE): number {
    return f(frameHeight - f(f(f(1.25) + f(0.6)) * DeckLayout.pad(s)));
  },

  novelCapacityLines(frameHeight: number, textScale: number): number {
    const pitch = f(MessageLayout.LINE_PITCH * DeckLayout.em(MessageLayout.NOVEL_TWO_COL_PX, textScale));
    if (pitch <= 0) return 0;
    return Math.max(Math.floor(f(DeckLayout.textAvail(frameHeight) / pitch)), 0);
  },

  novelParagraphCapacity(frameHeight: number, textScale: number): number {
    return Math.trunc(DeckLayout.novelCapacityLines(frameHeight, textScale) / 3);
  },
};

function blockHeight(lines: number, em: number): number {
  return f(f(lines * 1.5) * em);
}

function blockEm(textScale: number, stacked: boolean, s: number): number {
  return DeckLayout.em(stacked ? MessageLayout.TWO_COL_PX : MessageLayout.MAIN_PX, textScale, s);
}
