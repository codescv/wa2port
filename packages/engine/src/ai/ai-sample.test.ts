import { describe, expect, it } from 'vitest';
import { AiSampleExplanation } from './ai-sample.js';
import { OfflineExplainer } from './offline-explainer.js';
import { SpanAlign } from './span-align.js';
import { formalityLevel } from './ai-model.js';

/** Port of `AiSampleExplanationTest.kt`. */
const sub = (s: string, span: { start: number; end: number }) => s.substring(span.start, span.end);

describe('AiSampleExplanation', () => {
  it('every span slices to its surface', () => {
    const e = AiSampleExplanation.build();
    expect(e.ruby.map((r) => r.base).join('')).toBe(AiSampleExplanation.SENTENCE);
    for (const r of e.ruby) expect(sub(e.sentence, r.span)).toBe(r.base);
    expect(e.chunks.length).toBe(5);
    for (const c of e.chunks) {
      expect(c.alignment, c.surface).toBe('EXACT');
      expect(sub(e.sentence, c.span)).toBe(c.surface);
      expect(c.ruby.map((r) => r.base).join('')).toBe(c.surface);
    }
    for (const v of e.vocab) {
      expect(v.alignment, v.surface).toBe('EXACT');
      expect(sub(e.sentence, v.span)).toBe(v.surface);
    }
    expect(SpanAlign.coverage(e.sentence, e.chunks.map((c) => c.span))).toBe(1);
  });

  it('content highlights', () => {
    const e = AiSampleExplanation.build();
    const yuki = e.chunks.find((c) => c.surface === '雪だね')!;
    expect(yuki.textbookForm).toBe('雪ですね');
    expect(yuki.spokenEvolution).not.toBeNull();
    expect(formalityLevel(yuki.spokenEvolution!)).toBe(3); // 0.4 → 1 + round(1.6) = 3
    expect(SpanAlign.findVocabForChunk(yuki, e.vocab).map((v) => v.surface)).toEqual(['雪', 'だ', 'ね']);
    expect(e.ruby.find((r) => r.base === '雪')!.ruby).toBe('ゆき');
    expect(e.register).toBe('CASUAL');
    expect(e.officialCnTranslation).toBe(AiSampleExplanation.OFFICIAL_CN);
    expect(e.officialTranslationNote).toContain('きっと');
    expect(e.grammar[0]!.chunkIds).toEqual(['c4']);
    expect(e.grammar[1]!.chunkIds).toEqual(['c1', 'c4']);
    expect(SpanAlign.findChunkAtChar(e.chunks, e.sentence.indexOf('寒'))?.surface).toBe('寒くなるね');
    expect(SpanAlign.findChunkAtChar(e.chunks, 0)?.surface).toBe('あ');
    const samuku = e.vocab.find((v) => v.surface === '寒く')!;
    expect(samuku.lemma).toBe('寒い');
    expect(samuku.lemmaRuby.map((r) => r.base).join('')).toBe('寒い');
  });

  it('offline fallback splits phrases and keeps script ruby', () => {
    const s = '「本気で、言ってる？」';
    const e = OfflineExplainer.build({
      sentence: s,
      officialCnTranslation: '你是认真的？',
      scriptRuby: [{ span: { start: 1, end: 3 }, reading: 'マジ' }],
    });
    expect(e.chunks.map((c) => c.surface)).toEqual(['本気で', '言ってる']);
    for (const c of e.chunks) expect(sub(s, c.span)).toBe(c.surface);
    expect(e.ruby.map((r) => r.base).join('')).toBe(s);
    expect(e.ruby.find((r) => r.base === '本気')!.ruby).toBe('マジ');
    expect(e.chunks[0]!.reading).toBe('マジで');
    expect(e.translation).toBe('你是认真的？');
    expect(e.model).toBe(OfflineExplainer.MODEL);
    expect(OfflineExplainer.build({ sentence: '……' }).chunks).toEqual([]);
  });
});
