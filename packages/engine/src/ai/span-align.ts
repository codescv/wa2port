import type { CharSpan, GrammarPoint, SemanticChunk, SpanAlignment, VocabEntry } from './ai-model.js';
import { Spans } from './ai-model.js';
import { JapaneseText, type Normalised } from './japanese-text.js';

export interface AlignResult {
  readonly spans: readonly CharSpan[];
  readonly alignment: readonly SpanAlignment[];
}

/**
 * Deterministic alignment of model-provided `surface` strings back onto the source sentence (port
 * of `SpanAlign.kt`). The model never emits indices; this is the only place spans are created.
 */
export const SpanAlign = {
  /** EXACT (verbatim indexOf) vs FUZZY (normalised) — earlier start wins, exact on ties; else UNALIGNED. */
  alignSpans(sentence: string, surfaces: readonly string[]): AlignResult {
    const spans: CharSpan[] = [];
    const alignment: SpanAlignment[] = [];
    let norm: Normalised | null = null;
    let cursor = 0;
    for (const surface of surfaces) {
      if (surface.length === 0) {
        spans.push({ start: cursor, end: cursor });
        alignment.push('UNALIGNED');
        continue;
      }
      const idx = sentence.indexOf(surface, cursor);
      const n: Normalised = norm ?? (norm = JapaneseText.normaliseWithMap(sentence));
      const needle = JapaneseText.normalise(surface);
      let fuzzy: CharSpan | null = null;
      if (needle.length > 0) {
        let from = 0;
        while (from < n.text.length && n.map[from]! < cursor) from++;
        const nIdx = n.text.indexOf(needle, from);
        if (nIdx >= 0) fuzzy = { start: n.map[nIdx]!, end: n.endMap[nIdx + needle.length - 1]! };
      }
      if (idx >= 0 && (fuzzy === null || idx <= fuzzy.start)) {
        const end = idx + surface.length;
        spans.push({ start: idx, end });
        alignment.push('EXACT');
        cursor = end;
        continue;
      }
      if (fuzzy !== null) {
        spans.push(fuzzy);
        alignment.push('FUZZY');
        cursor = fuzzy.end;
        continue;
      }
      spans.push({ start: cursor, end: cursor });
      alignment.push('UNALIGNED');
    }
    return { spans, alignment };
  },

  /** Clamps spans into `[0, length]`, fixes inverted spans and enforces monotonic order. */
  clampSpans(spans: readonly CharSpan[], length: number): CharSpan[] {
    let prevEnd = 0;
    return spans.map(({ start: s, end: e }) => {
      const cs = Math.min(Math.max(s, 0), length);
      const ce = Math.min(Math.max(e, 0), length);
      const start = Math.max(cs, prevEnd);
      const end = Math.max(start, ce);
      prevEnd = end;
      return { start, end };
    });
  },

  /** Fraction (0..1, binary32) of non-space, non-punctuation UTF-16 units covered by [spans]. */
  coverage(sentence: string, spans: readonly CharSpan[]): number {
    const covered = new Uint8Array(sentence.length);
    for (const { start: s, end: e } of spans) for (let i = Math.max(0, s); i < Math.min(e, sentence.length); i++) covered[i] = 1;
    let total = 0;
    let hit = 0;
    let i = 0;
    while (i < sentence.length) {
      const cp = sentence.codePointAt(i)!;
      const n = cp > 0xffff ? 2 : 1;
      if (!JapaneseText.isPunctuationOrSpace(cp)) {
        total += n;
        for (let k = 0; k < n; k++) if (covered[i + k]) hit++;
      }
      i += n;
    }
    return total === 0 ? 1 : Math.fround(Math.fround(hit) / total);
  },

  /** Chunk for a tap at [charIndex] (inside a span, else nearest to the right, else last). */
  findChunkAtChar(chunks: readonly SemanticChunk[], charIndex: number): SemanticChunk | null {
    const sorted = chunks
      .filter((c) => !Spans.isEmpty(c.span))
      .map((c, i) => ({ c, i }))
      .sort((a, b) => a.c.span.start - b.c.span.start || a.i - b.i)
      .map((x) => x.c);
    if (sorted.length === 0) return null;
    const inside = sorted.find((c) => Spans.contains(c.span, charIndex));
    if (inside) return inside;
    return sorted.find((c) => c.span.start > charIndex) ?? sorted[sorted.length - 1]!;
  },

  findVocabAtChar(vocab: readonly VocabEntry[], charIndex: number): VocabEntry | null {
    return vocab.find((v) => !Spans.isEmpty(v.span) && Spans.contains(v.span, charIndex)) ?? null;
  },

  findVocabForChunk(chunk: SemanticChunk, vocab: readonly VocabEntry[]): VocabEntry[] {
    if (chunk.vocabIds.length > 0) {
      const byId = new Map<string, VocabEntry>();
      for (const v of vocab) byId.set(v.id, v);
      return chunk.vocabIds.map((id) => byId.get(id)).filter((v): v is VocabEntry => v !== undefined);
    }
    if (Spans.isEmpty(chunk.span)) return [];
    return vocab.filter((v) => !Spans.isEmpty(v.span) && v.span.start >= chunk.span.start && v.span.end <= chunk.span.end);
  },

  grammarForChunk(chunk: SemanticChunk, grammar: readonly GrammarPoint[]): GrammarPoint[] {
    return grammar.filter((g) => g.chunkIds.includes(chunk.id));
  },

  isGapCharAt(sentence: string, charIndex: number): boolean {
    if (charIndex < 0 || charIndex >= sentence.length) return true;
    return JapaneseText.isPunctuationOrSpace(sentence.codePointAt(charIndex)!);
  },
};
