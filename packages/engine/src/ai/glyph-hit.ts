/** One laid-out base glyph in text-box coordinates; [index] counts `RichText.baseCodes()`. */
export interface GlyphBox {
  readonly index: number;
  readonly x: number;
  readonly top: number;
  readonly advance: number;
}

/**
 * Pure hit-test math for tap-to-analyze (port of `GlyphHit.kt`). Line `n` occupies the band
 * `[n·pitch, (n+1)·pitch)`.
 */
export const GlyphHit = {
  /** Horizontal tolerance beyond a line's first / last glyph, as a multiple of the glyph size. */
  EDGE_TOLERANCE: Math.fround(0.35),

  /** Index of the glyph under ([localX], [localY]) or −1. */
  glyphIndexAt(glyphs: readonly GlyphBox[], pitch: number, sizePx: number, localX: number, localY: number, visibleGlyphs = 2147483647): number {
    if (pitch <= 0 || localY < 0 || glyphs.length === 0) return -1;
    const line = Math.floor(Math.fround(localY / pitch));
    const onLine = glyphs.filter((g) => g.index < visibleGlyphs && Math.floor(Math.fround(g.top / pitch)) === line);
    if (onLine.length === 0) return -1;
    const hit = onLine.find((g) => localX >= g.x && localX < Math.fround(g.x + g.advance));
    if (hit) return hit.index;
    const tol = Math.fround(GlyphHit.EDGE_TOLERANCE * sizePx);
    let first = onLine[0]!;
    let last = onLine[0]!;
    for (const g of onLine) {
      if (g.x < first.x) first = g;
      if (Math.fround(g.x + g.advance) > Math.fround(last.x + last.advance)) last = g;
    }
    if (localX < first.x && localX >= Math.fround(first.x - tol)) return first.index;
    const lastEnd = Math.fround(last.x + last.advance);
    if (localX >= lastEnd && localX < Math.fround(lastEnd + tol)) return last.index;
    return -1;
  },
};
