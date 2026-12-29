import { describe, expect, it } from 'vitest';
import { MessageLayout, Reflow, TextScale } from './message-layout.js';

/** Font size setting (port of `FontScaleTest.kt`). All arithmetic mirrors Kotlin binary32. */
const f = Math.fround;
const { ADV_MIN_LINES, ADV_TWO_COL_LINES, LINE_PITCH, MAIN_PX, SINGLE_MAX_CHARS, TWO_COL_MAX_CHARS, TWO_COL_PX } =
  MessageLayout;
const presets = [85, 100, 115, 130, 145];
const allScales: number[] = [];
for (let p = TextScale.MIN; p <= TextScale.MAX; p++) allScales.push(f(p / 100));

/** The pre-fix balancer: `min(cap, ceil(n / ceil(n / cap)) + 1)`. */
function oldBalancedCap(n: number, cap: number): number {
  return n <= cap ? cap : Math.min(cap, Math.ceil(f(n / Math.ceil(f(n / cap)))) + 1);
}

/** Mirrors `GlyphAtlasText.layout` for one paragraph of [n] full-width characters. */
function wrap(
  n: number,
  cap: number,
  fit: number,
  balance: (n: number, cap: number) => number = MessageLayout.balancedCap,
): number[] {
  const seg = balance(n, cap);
  const lines: number[] = [];
  let cur = 0;
  for (let i = 0; i < n; i++) {
    if (cur > 0 && (cur + 1 > f(seg + f(0.01)) || cur + 1 > fit)) {
      lines.push(cur);
      cur = 0;
    }
    cur++;
  }
  if (cur > 0) lines.push(cur);
  return lines;
}

describe('FontScale / MessageLayout', () => {
  it('hundred percent is unchanged', () => {
    expect(MessageLayout.advTop(1, false)).toBe(MessageLayout.ADV_TOP);
    expect(Math.abs(MessageLayout.advTop(1, true) - 0.68375)).toBeLessThanOrEqual(1e-5);
    expect(MessageLayout.ADV_TOP_MIN).toBe(f(0.56));
    expect(ADV_MIN_LINES).toBe(3);
    expect(ADV_TWO_COL_LINES).toBe(4);
    expect(LINE_PITCH).toBe(1.5);
    expect(TWO_COL_MAX_CHARS).toBe(19);
    expect(MessageLayout.advColumnGap(1)).toBe(MessageLayout.ADV_COL_GAP);
    expect(MessageLayout.advColumnWidth(1)).toBe(539);
    expect(MessageLayout.advSingleWidth()).toBe(1108);
    expect(MessageLayout.lineCap(MessageLayout.advColumnWidth(1), TWO_COL_PX, TWO_COL_MAX_CHARS)).toBe(19);
    expect(MessageLayout.lineCap(MessageLayout.advSingleWidth(), MAIN_PX, SINGLE_MAX_CHARS)).toBe(34);
    expect(MessageLayout.novelLineCap(f(MessageLayout.NOVEL_WIDTH * MessageLayout.STAGE_W), 1)).toBe(19);
  });

  it('dynamic font shrinking is removed and Reflow enum exists', () => {
    const keys = new Set(Object.keys(MessageLayout));
    expect(keys.has('fitSteps')).toBe(false);
    expect(keys.has('FIT_STEPS')).toBe(false);
    expect(keys.has('FIT_EXTRA_RATIO')).toBe(false);
    expect([...Reflow.entries]).toEqual(['KEEP_ALL', 'SENTENCE', 'JOIN_ALL']);
  });

  it('two-column caps at presets', () => {
    const expected: Array<[number, number]> = [[85, 19], [100, 19], [115, 16], [130, 14], [145, 13], [150, 12]];
    for (const [p, cap] of expected) {
      const t = f(p / 100);
      expect(
        MessageLayout.lineCap(MessageLayout.advColumnWidth(t), f(TWO_COL_PX * t), TWO_COL_MAX_CHARS),
        `two-col ${p}%`,
      ).toBe(cap);
    }
  });

  it('single language caps at presets', () => {
    const expected: Array<[number, number]> = [[85, 34], [100, 34], [115, 32], [130, 28], [145, 25], [150, 24]];
    for (const [p, cap] of expected) {
      const t = f(p / 100);
      expect(MessageLayout.lineCap(MessageLayout.advSingleWidth(), f(MAIN_PX * t), SINGLE_MAX_CHARS), `single ${p}%`).toBe(
        cap,
      );
    }
  });

  it('cap never exceeds column width', () => {
    for (const t of allScales) {
      const two = f(TWO_COL_PX * t);
      const colW = MessageLayout.advColumnWidth(t);
      expect(f(MessageLayout.lineCap(colW, two, TWO_COL_MAX_CHARS) * two) <= colW, `two-col t=${t}`).toBe(true);
      const w = MessageLayout.advSingleWidth();
      const one = f(MAIN_PX * t);
      expect(f(MessageLayout.lineCap(w, one, SINGLE_MAX_CHARS) * one) <= w, `single t=${t}`).toBe(true);
    }
  });

  it('window holds three lines single and four lines two-col at every scale', () => {
    for (const t of allScales) {
      const availSingle = MessageLayout.advTextAvail(MessageLayout.advTop(t, false));
      expect(availSingle >= f(f(f(ADV_MIN_LINES * LINE_PITCH) * MAIN_PX) * t), `single t=${t}`).toBe(true);
      const availTwoCol = MessageLayout.advTextAvail(MessageLayout.advTop(t, true));
      expect(availTwoCol >= f(f(f(ADV_TWO_COL_LINES * LINE_PITCH) * TWO_COL_PX) * t), `two-col t=${t}`).toBe(true);
    }
  });

  it('window holds lines on device heights (float32, AdvWindow op order)', () => {
    const heights = [540, 607.5, 720, 810, 900, 1012.5, 1080, 1170, 1206, 1350, 1440, 1600];
    for (const h of heights) {
      for (let p = TextScale.MIN; p <= TextScale.MAX; p++) {
        const t = f(p / 100);
        const scale = f(f(h / 720) * t);
        const stageScale = f(h / 720);
        const bottom = f(h * MessageLayout.ADV_BOTTOM);
        const pad = f(MessageLayout.ADV_PAD * stageScale);

        const topSingle = f(h * MessageLayout.advTop(t, false));
        const availSingle = f(f(bottom - f(pad * f(0.6))) - f(topSingle + f(pad * 1.25)));
        const needSingle = f(ADV_MIN_LINES * f(f(MAIN_PX * scale) * LINE_PITCH));
        expect(needSingle <= availSingle, `single h=${h} p=${p}`).toBe(true);

        const topTwoCol = f(h * MessageLayout.advTop(t, true));
        const availTwoCol = f(f(bottom - f(pad * f(0.6))) - f(topTwoCol + f(pad * 1.25)));
        const needTwoCol = f(ADV_TWO_COL_LINES * f(f(TWO_COL_PX * scale) * LINE_PITCH));
        expect(needTwoCol <= availTwoCol, `two-col h=${h} p=${p}`).toBe(true);
      }
    }
  });

  it('window grows only upwards and within bounds', () => {
    for (const twoCol of [false, true]) {
      let prev = 1;
      for (const t of allScales) {
        const top = MessageLayout.advTop(t, twoCol);
        expect(top <= prev, `monotone twoCol=${twoCol} t=${t}`).toBe(true);
        expect(top >= MessageLayout.ADV_TOP_MIN && top <= MessageLayout.ADV_TOP).toBe(true);
        if (!twoCol && t <= 1) expect(top).toBe(MessageLayout.ADV_TOP);
        if (twoCol && t <= f(0.85)) expect(top).toBe(MessageLayout.ADV_TOP);
        prev = top;
      }
    }
  });

  it('novel caps use the whole column', () => {
    const width = f(MessageLayout.NOVEL_WIDTH * MessageLayout.STAGE_W);
    expect(MessageLayout.novelLineCap(width, f(0.7))).toBeGreaterThanOrEqual(26);
    expect(MessageLayout.novelLineCap(width, f(0.85))).toBe(23);
    expect(MessageLayout.novelLineCap(width, 1.5)).toBe(13);
    for (const t of allScales) {
      const cap = MessageLayout.novelLineCap(width, t);
      expect(cap).toBeGreaterThanOrEqual(MessageLayout.NOVEL_MIN_CHARS);
      expect(f(f(cap * MessageLayout.NOVEL_TWO_COL_PX) * t) <= MessageLayout.novelColumnWidth(width, t), `novel t=${t}`).toBe(
        true,
      );
    }
  });

  it('no orphan lines at large sizes', () => {
    for (const p of [100, 115, 130, 145, 150]) {
      const t = f(p / 100);
      const colW = MessageLayout.advColumnWidth(t);
      const size = f(TWO_COL_PX * t);
      const fit = Math.trunc(f(colW / size));
      const cap = MessageLayout.lineCap(colW, size, TWO_COL_MAX_CHARS);
      for (let n = 4; n <= cap * 5; n++) {
        const lines = wrap(n, cap, fit);
        expect(lines.reduce((a, b) => a + b, 0)).toBe(n);
        expect(lines.every((l) => l >= 4), `${p}% n=${n}: ${lines}`).toBe(true);
        expect(lines.length).toBeLessThanOrEqual(Math.ceil(f(n / cap)));
      }
    }
    const t = f(1.15);
    const fit115 = Math.trunc(f(MessageLayout.advColumnWidth(t) / f(TWO_COL_PX * t)));
    expect(wrap(34, TWO_COL_MAX_CHARS, fit115, oldBalancedCap)).toEqual([16, 16, 2]);
    expect(wrap(18, TWO_COL_MAX_CHARS, fit115, oldBalancedCap)).toEqual([16, 2]);
    expect(wrap(51, 12, 12, oldBalancedCap)).toEqual([12, 12, 12, 12, 3]);
    expect(wrap(51, 12, 12)).toEqual([11, 11, 11, 11, 7]);
  });

  it('balancer unchanged at hundred percent', () => {
    for (const cap of [18, 19, 34]) {
      for (let n = 1; n <= cap * 5; n++) {
        expect(MessageLayout.balancedCap(n, cap), `cap=${cap} n=${n}`).toBe(oldBalancedCap(n, cap));
      }
    }
  });

  it('three-sentence dialogue fits four lines at constant 28px with JOIN_ALL', () => {
    const avail = MessageLayout.advTextAvail(MessageLayout.advTop(1, true));
    const colW = MessageLayout.advColumnWidth(1);
    const cap = MessageLayout.lineCap(colW, TWO_COL_PX, TWO_COL_MAX_CHARS);
    expect(cap).toBe(19);
    const joinedJpLines = wrap(15 + 25 + 25, cap, Math.trunc(f(colW / TWO_COL_PX)));
    expect(joinedJpLines.length).toBe(4);
    expect(f(f(joinedJpLines.length * LINE_PITCH) * TWO_COL_PX) <= avail).toBe(true);
  });

  it('quick bar cycle', () => {
    let p = 100;
    const seen = [p];
    for (let i = 0; i < 5; i++) {
      p = TextScale.nextPreset(p);
      seen.push(p);
    }
    expect(seen).toEqual([100, 115, 130, 145, 85, 100]);
    expect(TextScale.nextPreset(92)).toBe(100);
    expect(TextScale.nextPreset(148)).toBe(85);
    expect(TextScale.nextPreset(75)).toBe(85);
    expect(TextScale.PRESETS.map((x) => x[0])).toEqual(presets);
  });

  it('steps and clamp', () => {
    expect(TextScale.step(100, true)).toBe(105);
    expect(TextScale.step(100, false)).toBe(95);
    expect(TextScale.step(103, true)).toBe(105);
    expect(TextScale.step(103, false)).toBe(100);
    expect(TextScale.step(150, true)).toBe(150);
    expect(TextScale.step(70, false)).toBe(70);
    expect(TextScale.clamp(999)).toBe(150);
    expect(TextScale.clamp(0)).toBe(70);
    expect(TextScale.factor(999)).toBe(1.5);
    expect(TextScale.presetLabel(130)).toBe('特大');
    expect(TextScale.presetLabel(120)).toBeNull();
  });
});
