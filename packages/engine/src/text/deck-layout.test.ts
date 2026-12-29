import { beforeAll, describe, expect, it } from 'vitest';
import { DeckLayout } from './deck-layout.js';
import { MessageLayout, TextScale } from './message-layout.js';
import { richText } from './bilingual-text.js';
import type { RichText } from './types.js';
import { ScenarioStore } from '../script/scenario-store.js';
import { TestAssets } from '../__tests__/test-assets.js';

/** Portrait reading deck geometry (port of `DeckLayoutTest.kt`). */
const f = Math.fround;
const allScales: number[] = [];
for (let p = TextScale.MIN; p <= TextScale.MAX; p++) allScales.push(f(p / 100));

interface Device {
  name: string;
  w: number;
  deckH: number;
  cap100: number;
  cap150: number;
}

const devices: Device[] = [
  { name: 'A 360x780', w: 360, deckH: f(445.5), cap100: 18, cap150: 12 },
  { name: 'B 412x915', w: 412, deckH: f(547.25), cap100: 21, cap150: 14 },
  { name: 'C 600x960', w: 600, deckH: f(498.5), cap100: 33, cap150: 22 },
  { name: 'D 673x841', w: 673, deckH: f(354.44), cap100: 34, cap150: 25 },
];

const textW = (w: number): number => DeckLayout.textWidth(f(w - 2 * DeckLayout.DECK_SIDE_DP));
const near = (expected: number, actual: number, delta: number): void => {
  expect(Math.abs(expected - actual)).toBeLessThanOrEqual(delta);
};

describe('DeckLayout', () => {
  it('em at hundred percent', () => {
    near(16.02, DeckLayout.em(MessageLayout.TWO_COL_PX, 1), 0.01);
    near(17.17, DeckLayout.em(MessageLayout.MAIN_PX, 1), 0.01);
    near(14.31, DeckLayout.em(MessageLayout.NAME_PX, 1), 0.01);
    near(14.88, DeckLayout.em(MessageLayout.NOVEL_TWO_COL_PX, 1), 0.01);
    near(12.59, DeckLayout.pad(), 0.01);
    near(302.82, textW(360), 0.01);
    near(299.39, DeckLayout.capWidth(textW(360), DeckLayout.em(MessageLayout.TWO_COL_PX, 1)), 0.01);
    const density = f(2.625);
    const s = f(DeckLayout.DECK_SCALE * density);
    near(
      f(DeckLayout.em(MessageLayout.TWO_COL_PX, f(1.3)) * density),
      DeckLayout.em(MessageLayout.TWO_COL_PX, f(1.3), s),
      1e-3,
    );
    near(f(DeckLayout.pad() * density), DeckLayout.pad(s), 1e-3);
  });

  it('cap table at 100% and 150%', () => {
    for (const d of devices) {
      const tw = textW(d.w);
      expect(DeckLayout.lineCap(tw, DeckLayout.em(MessageLayout.TWO_COL_PX, 1)), `${d.name} 100%`).toBe(d.cap100);
      expect(DeckLayout.lineCap(tw, DeckLayout.em(MessageLayout.TWO_COL_PX, 1.5)), `${d.name} 150%`).toBe(d.cap150);
    }
  });

  it('hanging closer never crosses the deck edge', () => {
    for (const w of [360, 412, 600, 673]) {
      for (const t of allScales) {
        const left = DeckLayout.DECK_SIDE_DP;
        const right = w - DeckLayout.DECK_SIDE_DP;
        const pad = DeckLayout.pad();
        for (const px of [MessageLayout.TWO_COL_PX, MessageLayout.MAIN_PX, MessageLayout.NOVEL_TWO_COL_PX]) {
          const em = DeckLayout.em(px, t);
          const cap = DeckLayout.lineCap(textW(w), em);
          expect(f(f(left + pad) + f(f(cap + 1) * em)) <= right + 1e-3, `w=${w} t=${t} px=${px}`).toBe(true);
          expect(cap).toBeGreaterThanOrEqual(8);
          expect(cap).toBeLessThanOrEqual(MessageLayout.SINGLE_MAX_CHARS);
        }
      }
    }
  });

  it('both mode stacked on phones, two-col on wide decks', () => {
    for (const d of devices) expect(DeckLayout.bothMode(textW(d.w), 1), d.name).toBe('STACKED');
    expect(DeckLayout.bothMode(textW(800), 1)).toBe('TWO_COL');
    expect(DeckLayout.bothMode(625, 1)).toBe('STACKED');
    expect(DeckLayout.bothMode(627, 1)).toBe('TWO_COL');
  });

  it('deck heights and prompt heights', () => {
    near(225.3, DeckLayout.minDeckDp(1, true), 0.5);
    near(303.3, DeckLayout.minDeckDp(1.5, true), 0.5);
    near(138, DeckLayout.promptDeckDp(1, true), 1);
    near(186, DeckLayout.promptDeckDp(1.5, true), 1);
    for (const stacked of [true, false]) {
      let prevMin = 0;
      let prevPrompt = 0;
      for (const t of allScales) {
        const m = DeckLayout.minDeckDp(t, stacked);
        const p = DeckLayout.promptDeckDp(t, stacked);
        expect(m > prevMin && p > prevPrompt, `monotone stacked=${stacked} t=${t}`).toBe(true);
        prevMin = m;
        prevPrompt = p;
      }
    }
    for (const t of allScales) expect(DeckLayout.minDeckDp(t, false)).toBeLessThan(DeckLayout.minDeckDp(t, true));
  });

  it('devices hold the minimum deck and the choice split', () => {
    for (const d of devices) {
      expect(
        f(f(DeckLayout.minDeckDp(1.5, true) - DeckLayout.DECK_GAP_DP) - DeckLayout.DECK_BOTTOM_DP) <= d.deckH,
        d.name,
      ).toBe(true);
      for (const t of allScales) {
        const prompt = DeckLayout.promptHeight(d.deckH, t, true);
        const choiceH = f(f(d.deckH - prompt) - DeckLayout.CHOICE_GAP_DP);
        expect(choiceH, `${d.name} t=${t}`).toBeGreaterThanOrEqual(186);
        expect(prompt).toBeLessThanOrEqual(f(DeckLayout.PROMPT_MAX_FRAC * d.deckH) + 1e-3);
      }
    }
    expect(f(f(354.44) - DeckLayout.minDeckDp(1.5, true))).toBeGreaterThanOrEqual(51);
  });

  it('novel portrait capacity', () => {
    expect(DeckLayout.novelParagraphCapacity(445.5, 1)).toBeGreaterThanOrEqual(6);
    expect(DeckLayout.novelCapacityLines(547.25, 1)).toBeGreaterThanOrEqual(23);
  });
});

/** Full-width units of a paragraph (half-width codes count ½). */
function units(r: RichText): number {
  let sum = 0;
  for (const c of r.baseCodes()) sum += c < 0x100 ? 0.5 : 1.0;
  return f(sum);
}

/** Lines of [r] at [cap] under `JOIN_ALL` (script `\n` soft-joined, `\k` page breaks kept). */
function joinedLines(r: RichText, cap: number): number {
  let lines = 0;
  let cur = 0;
  const flush = (): void => {
    if (cur > 0) lines += Math.ceil(f(cur / cap));
    cur = 0;
  };
  for (const item of r.items) {
    if (item.kind === 'pageBreak') flush();
    cur = f(cur + units(richText([item])));
  }
  flush();
  return lines;
}

describe.skipIf(!TestAssets.available)('DeckLayout real corpus (real WA2 install)', () => {
  let store: ScenarioStore;
  beforeAll(async () => {
    store = new ScenarioStore(await TestAssets.require());
  });

  it('real corpus fits the stacked deck', () => {
    const pairs: Array<[RichText, RichText]> = [];
    for (const n of store.sceneNames) {
      const sc = store.scene(n);
      if (!sc || !sc.cn) continue;
      for (let k = 0; k < sc.jp.size; k++) {
        const jp = sc.jp.rich(k);
        if (jp.baseCodes().length === 0) continue;
        pairs.push([sc.cn.rich(k), jp]);
      }
    }
    expect(pairs.length).toBeGreaterThan(60_000);
    for (const t of [1, 1.5]) {
      const twoEm = f(MessageLayout.TWO_COL_PX * t);
      const landCap = MessageLayout.lineCap(MessageLayout.advColumnWidth(t), twoEm, MessageLayout.TWO_COL_MAX_CHARS);
      const landLines = Math.trunc(
        f(MessageLayout.advTextAvail(MessageLayout.advTop(t, true)) / f(MessageLayout.LINE_PITCH * twoEm)),
      );
      const landFit =
        pairs.filter(([cn, jp]) => Math.max(joinedLines(cn, landCap), joinedLines(jp, landCap)) <= landLines).length /
        pairs.length;
      for (const d of devices) {
        const em = DeckLayout.em(MessageLayout.TWO_COL_PX, t);
        const cap = DeckLayout.lineCap(textW(d.w), em);
        const avail = DeckLayout.textAvail(d.deckH);
        let fits = 0;
        for (const [cn, jp] of pairs) {
          const lines = joinedLines(cn, cap) + joinedLines(jp, cap);
          const h = f(f(f(lines * MessageLayout.LINE_PITCH) * em) + DeckLayout.STACKED_GAP_DP);
          if (h <= avail) fits++;
        }
        const ratio = fits / pairs.length;
        expect(ratio, `${d.name} t=${t}`).toBeGreaterThanOrEqual(0.99);
        expect(ratio, `${d.name} t=${t} portrait < landscape`).toBeGreaterThanOrEqual(landFit);
      }
    }
  }, 120_000);
});
