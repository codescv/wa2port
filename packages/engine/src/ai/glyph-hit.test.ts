import { describe, expect, it } from 'vitest';
import { GlyphHit, type GlyphBox } from './glyph-hit.js';

/** Port of `GlyphHitTest.kt`. size 20, pitch 30, band 10: line 0 glyph tops at 10, line 1 at 40. */
const size = 20;
const pitch = 30;
const box = (index: number, x: number, top: number, advance: number): GlyphBox => ({ index, x, top, advance });
const glyphs = [box(0, 0, 10, 20), box(1, 20, 10, 20), box(2, 40, 10, 10), box(3, 0, 40, 20), box(4, 20, 44, 16)];
const hit = (x: number, y: number, visible = 2147483647) => GlyphHit.glyphIndexAt(glyphs, pitch, size, x, y, visible);

describe('GlyphHit', () => {
  it('inside glyphs', () => {
    expect(hit(5, 15)).toBe(0);
    expect(hit(20, 29)).toBe(1);
    expect(hit(45, 2)).toBe(2);
    expect(hit(1, 30)).toBe(3);
    expect(hit(30, 59)).toBe(4);
  });

  it('edges and misses', () => {
    expect(hit(52, 15)).toBe(2);
    expect(hit(58, 15)).toBe(-1);
    expect(hit(-6, 15)).toBe(0);
    expect(hit(-8, 15)).toBe(-1);
    expect(hit(5, -1)).toBe(-1);
    expect(hit(5, 61)).toBe(-1);
    expect(GlyphHit.glyphIndexAt([], pitch, size, 0, 0)).toBe(-1);
  });

  it('unrevealed glyphs never hit', () => {
    expect(hit(35, 15, 1)).toBe(-1);
    expect(hit(5, 15, 1)).toBe(0);
    expect(hit(5, 45, 3)).toBe(-1);
  });
});
