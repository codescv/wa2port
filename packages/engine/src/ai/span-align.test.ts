import { describe, expect, it } from 'vitest';
import { SpanAlign } from './span-align.js';
import { JapaneseText } from './japanese-text.js';
import type { GrammarPoint, SemanticChunk, VocabEntry } from './ai-model.js';

/** Port of `SpanAlignTest.kt`. */
const align = (sentence: string, ...surfaces: string[]) => SpanAlign.alignSpans(sentence, surfaces);
const sp = (start: number, end: number) => ({ start, end });

function chunk(id: string, s: number, e: number, vocabIds: string[] = []): SemanticChunk {
  return {
    id,
    span: sp(s, e),
    alignment: e > s ? 'EXACT' : 'UNALIGNED',
    surface: 'x',
    reading: 'x',
    ruby: [],
    textbookForm: 'x',
    spokenEvolution: null,
    role: 'r',
    meaning: 'm',
    nuance: null,
    vocabIds,
  };
}

function vocab(id: string, s: number, e: number): VocabEntry {
  return {
    id,
    span: sp(s, e),
    alignment: 'EXACT',
    surface: 'x',
    lemma: 'x',
    lemmaReading: 'x',
    lemmaRuby: [],
    partOfSpeech: 'noun',
    meaning: 'm',
    conjugation: null,
    jlpt: null,
    pitchAccent: null,
    notes: null,
  };
}

describe('SpanAlign', () => {
  it('exact alignment', () => {
    const r = align('今日は晴れです', '今日', 'は', '晴れ', 'です');
    expect(r.spans).toEqual([sp(0, 2), sp(2, 3), sp(3, 5), sp(5, 7)]);
    expect(r.alignment).toEqual(['EXACT', 'EXACT', 'EXACT', 'EXACT']);
  });

  it('duplicate particles bind left to right', () => {
    const r = align('私の猫の名前', '私', 'の', '猫', 'の', '名前');
    expect(r.spans[1]).toEqual(sp(1, 2));
    expect(r.spans[3]).toEqual(sp(3, 4));
    expect(r.spans[4]).toEqual(sp(4, 6));
    expect(align('見たけど、見た', '見た', 'けど', '見た').spans).toEqual([sp(0, 2), sp(2, 4), sp(5, 7)]);
  });

  it('kana normalisation', () => {
    const r = align('ハルキくん', 'はるき', 'くん');
    expect(r.spans[0]).toEqual(sp(0, 3));
    expect(r.alignment[0]).toBe('FUZZY');
    expect(r.alignment[1]).toBe('EXACT');
  });

  it('width and wave normalisation', () => {
    expect(align('ｱｲｳだ', 'アイウ').spans[0]).toEqual(sp(0, 3));
    expect(align('ｱｲｳだ', 'アイウ').alignment[0]).toBe('FUZZY');
    expect(align('第１２話', '12').spans[0]).toEqual(sp(1, 3));
    expect(align('あ～あ', '〜').spans[0]).toEqual(sp(1, 2));
    const s = align('春希　くん', '春希くん');
    expect(s.spans[0]).toEqual(sp(0, 5));
    expect(s.alignment[0]).toBe('FUZZY');
  });

  it('half-width dakuten composes', () => {
    const r = align('ｶﾞｯｺｳへ', 'がっこう', 'へ');
    expect(r.spans[0]).toEqual(sp(0, 5));
    expect(r.alignment[0]).toBe('FUZZY');
    expect(r.spans[1]).toEqual(sp(5, 6));
    expect(JapaneseText.normalise('ｶﾞｯｺｳ')).toBe('がっこう');
    const n = JapaneseText.normaliseWithMap('ｶ ﾞ');
    expect(n.text).toBe('か\u3099');
    expect(Array.from(n.map)).toEqual([0, 2, 3]);
    expect(JapaneseText.normalise('ﾊﾞ')).toBe('ば');
  });

  it('ellipsis variants', () => {
    expect(align('……あ', '…').spans[0]).toEqual(sp(0, 1));
    const r = align('……あ', '...', '...', 'あ');
    expect(r.spans).toEqual([sp(0, 1), sp(1, 2), sp(2, 3)]);
    expect(r.alignment).toEqual(['FUZZY', 'FUZZY', 'EXACT']);
  });

  it('earlier fuzzy beats later exact', () => {
    const r = align('はるき、ハルキ', 'ハルキ', '、', 'ハルキ');
    expect(r.spans[0]).toEqual(sp(0, 3));
    expect(r.alignment[0]).toBe('FUZZY');
    expect(r.spans[1]).toEqual(sp(3, 4));
    expect(r.spans[2]).toEqual(sp(4, 7));
    expect(r.alignment[2]).toBe('EXACT');
  });

  it('unaligned fallback keeps cursor', () => {
    const r = align('雪が降る', '雪', '雨', 'が', '', '降る');
    expect(r.alignment).toEqual(['EXACT', 'UNALIGNED', 'EXACT', 'UNALIGNED', 'EXACT']);
    expect(r.spans[1]).toEqual(sp(1, 1));
    expect(r.spans[2]).toEqual(sp(1, 2));
    expect(r.spans[3]).toEqual(sp(2, 2));
    expect(r.spans[4]).toEqual(sp(2, 4));
  });

  it('clamp and coverage', () => {
    expect(SpanAlign.clampSpans([sp(-1, 2), sp(1, 3), sp(3, 9)], 4)).toEqual([sp(0, 2), sp(2, 3), sp(3, 4)]);
    expect(SpanAlign.coverage('「」。', [])).toBe(1);
    expect(Math.abs(SpanAlign.coverage('雪だ。ね', [sp(0, 1), sp(3, 4)]) - 2 / 3)).toBeLessThan(1e-6);
  });

  it('findChunkAtChar', () => {
    const chunks = [chunk('c0', 1, 2), chunk('c1', 3, 6), chunk('cu', 6, 6)];
    expect(SpanAlign.findChunkAtChar(chunks, 1)?.id).toBe('c0');
    expect(SpanAlign.findChunkAtChar(chunks, 4)?.id).toBe('c1');
    expect(SpanAlign.findChunkAtChar(chunks, 0)?.id).toBe('c0');
    expect(SpanAlign.findChunkAtChar(chunks, 2)?.id).toBe('c1');
    expect(SpanAlign.findChunkAtChar(chunks, 7)?.id).toBe('c1');
    expect(SpanAlign.findChunkAtChar([chunk('u', 2, 2)], 2)).toBeNull();
    expect(SpanAlign.isGapCharAt('あ、い', 1)).toBe(true);
  });

  it('findVocabForChunk', () => {
    const v = [vocab('v0', 3, 4), vocab('v1', 4, 5), vocab('v2', 7, 8)];
    expect(SpanAlign.findVocabForChunk(chunk('c', 3, 6, ['v1', 'v0', 'missing']), v).map((x) => x.id)).toEqual(['v1', 'v0']);
    expect(SpanAlign.findVocabForChunk(chunk('c', 3, 6), v).map((x) => x.id)).toEqual(['v0', 'v1']);
    expect(SpanAlign.findVocabForChunk(chunk('c', 3, 3), v)).toEqual([]);
    expect(SpanAlign.findVocabAtChar(v, 4)?.id).toBe('v1');
    expect(SpanAlign.findVocabAtChar(v, 6)).toBeNull();
    const g: GrammarPoint[] = [
      { id: 'g0', pattern: 'p', chunkIds: ['c'], explanation: 'e', jlpt: null },
      { id: 'g1', pattern: 'q', chunkIds: ['d'], explanation: 'e', jlpt: null },
    ];
    expect(SpanAlign.grammarForChunk(chunk('c', 0, 1), g).map((x) => x.id)).toEqual(['g0']);
  });
});
