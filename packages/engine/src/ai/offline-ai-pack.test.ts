import { describe, expect, it } from 'vitest';
import {
  OfflineAiPack,
  OfflineAiPackWriter,
  PackCodec,
  PackEntries,
  READING_HIRAGANA,
  memoryPackSource,
  zlibDeflate,
  type PackChunk,
  type PackEntry,
  type TokenRef,
} from './offline-ai-pack.js';
import { ExplainJsonCodec, type RawExplanation } from './explain-json-codec.js';
import { JapaneseText } from './japanese-text.js';
import { RubyBuilder } from './ruby-builder.js';
import type { ExplainRequest } from './ai-model.js';
import { utf8Decode } from '../util/kt.js';
import { aiPackMeta, packEntry } from './__tests__/pack-fixtures.js';

/** Port of `OfflineAiPackTest.kt` (files → in-memory byte sources). */
const sentence = '「本気で言ってるのか？　春希くん」';
const cn = '「你是认真的吗？春希君」';
const req: ExplainRequest = {
  sentence,
  speakerJp: 'かずさ',
  speakerCn: '和纱',
  officialCnTranslation: cn,
  scriptRuby: [{ span: { start: 1, end: 3 }, reading: 'マジ' }],
};
const rv = (surface: string, lemma: string, lemmaReading: string, partOfSpeech: string, meaning: string, conjugation: string | null, jlpt: string | null) => ({
  surface,
  lemma,
  lemmaReading,
  lemmaRuby: [],
  partOfSpeech,
  meaning,
  conjugation,
  jlpt,
  pitchAccent: null,
  notes: null,
});
const raw: RawExplanation = {
  translation: '「你是说真的吗？春希君」',
  literalTranslation: '你是认真地在说吗？春希君',
  officialTranslationNote: '官方译文语气更平；原文更口语、更冲。',
  register: 'CASUAL',
  tone: '惊讶、质问',
  ruby: [
    { base: '本気', ruby: 'ほんき' },
    { base: '言', ruby: 'い' },
    { base: '春希', ruby: 'はるき' },
  ],
  chunks: [
    { surface: '本気で', reading: 'まじで', textbookForm: '本気で', spokenEvolution: null, role: '状语', meaning: '认真地', nuance: null, vocab: [rv('本気', '本気', 'ほんき', 'na-adjective', '认真', null, 'N3')] },
    {
      surface: '言ってるのか',
      reading: 'いってるのか',
      textbookForm: '言っているのか',
      spokenEvolution: { kind: '縮約', derivation: 'ている → てる', formality: Math.fround(0.4) },
      role: '谓语',
      meaning: '在说吗',
      nuance: '带质问',
      vocab: [rv('言ってる', '言う', 'いう', 'verb', '说', 'て形+いる', 'N5')],
    },
    { surface: '春希くん', reading: 'はるきくん', textbookForm: '春希くん', spokenEvolution: null, role: '称呼', meaning: '春希君', nuance: null, vocab: [rv('春希', '春希', 'はるき', 'proper-noun', '人名', null, null)] },
  ],
  grammar: [{ pattern: '〜のか', chunkSurfaces: ['言ってるのか'], explanation: '表示追问、确认。', jlpt: 'N4' }],
} as RawExplanation;

const full = (r: ExplainRequest = req) => ExplainJsonCodec.toSentenceExplanation(raw, r, { id: 'x', model: 'm', now: 1 });
const entryFor = (r: ExplainRequest = req, noteCnHash = 0): PackEntry => {
  const noRuby = { ...r, scriptRuby: [] };
  return PackEntries.fromExplanation(full(noRuby), noRuby, noteCnHash);
};
const writePack = (entries: PackEntry[], tokens: TokenRef[]) => OfflineAiPackWriter.write(aiPackMeta('v1', 'wa2-pack-v1', 'gemini-flash', 1000, 1, entries.length, entries.length), entries, tokens);
const open = (bytes: Uint8Array) => OfflineAiPack.open(memoryPackSource(bytes));
const chunk = (start: number, end: number, role: string, meaning: string, readingMode = 1): PackChunk => ({
  start,
  end,
  alignment: 'EXACT',
  unalignedSurface: '',
  readingMode,
  reading: '',
  textbookDiff: '',
  spokenEvolution: null,
  role,
  meaning,
  nuance: null,
  vocab: [],
});
const withoutFormality = (e: PackEntry) => ({ ...e, chunks: e.chunks.map((c) => ({ ...c, spokenEvolution: c.spokenEvolution ? { ...c.spokenEvolution, formality: null } : null })) });
const rubyPairs = (t: ReadonlyArray<{ span: { start: number; end: number }; ruby?: string | null }>) => t.filter((x) => x.ruby != null).map((x) => [x.span, x.ruby]);

describe('OfflineAiPack', () => {
  it('codec round trip is lossless', () => {
    const e = entryFor();
    const back = PackCodec.decode(PackCodec.encode(e));
    expect(withoutFormality(back)).toEqual(withoutFormality(e));
    expect(Math.abs(back.chunks[1]!.spokenEvolution!.formality! - 0.4)).toBeLessThan(0.001);
  });

  it('clean-room entry stores no script text', () => {
    const e = entryFor();
    const bytes = utf8Decode(PackCodec.encode(e));
    for (const s of [sentence, cn, 'かずさ', '和纱', '言ってるのか', 'マジ']) expect(bytes.includes(s), s).toBe(false);
    expect(e.chunks.every((c) => c.unalignedSurface.length === 0)).toBe(true);
    expect(e.chunks[0]!.textbookDiff).toBe('');
    expect(e.chunks[1]!.textbookDiff).toBe('言っているのか');
    expect(e.chunks[2]!.vocab[0]!.lemma).toBe('');
    expect(e.ruby.every((r) => JapaneseText.hasKanji(sentence.substring(r.start, r.end)))).toBe(true);
  });

  it('lookup rehydrates full explanation over request', async () => {
    const pack = await open(writePack([entryFor()], [{ scene: '1001', token: 42, entry: 0 }]));
    try {
      const expected = full();
      const e = (await pack.lookup('1001', 42, req))!;
      expect(e.fromCache).toBe(true);
      expect(OfflineAiPack.isPackExplanation(e)).toBe(true);
      expect(e.sentence).toBe(sentence);
      expect(e.ruby.map((x) => x.base).join('')).toBe(sentence);
      expect(rubyPairs(e.ruby)).toEqual(rubyPairs(expected.ruby));
      expect(e.ruby.find((x) => x.span.start === 1 && x.span.end === 3)!.ruby).toBe('マジ');
      expect(e.chunks.map((c) => c.surface)).toEqual(expected.chunks.map((c) => c.surface));
      expect(e.chunks.map((c) => c.textbookForm)).toEqual(expected.chunks.map((c) => c.textbookForm));
      expect(e.chunks.map((c) => c.reading)).toEqual(expected.chunks.map((c) => c.reading));
      expect(e.chunks.map((c) => rubyPairs(c.ruby))).toEqual(expected.chunks.map((c) => rubyPairs(c.ruby)));
      const vk = (v: { surface: string; lemma: string; lemmaReading: string; partOfSpeech: string; meaning: string }) => [v.surface, v.lemma, v.lemmaReading, v.partOfSpeech, v.meaning];
      expect(e.vocab.map(vk)).toEqual(expected.vocab.map(vk));
      expect(e.vocab[1]!.lemmaRuby).toEqual(RubyBuilder.computeWordRuby('言う', 'いう'));
      expect(e.grammar[0]!.chunkIds).toEqual(['c1']);
      expect(e.officialCnTranslation).toBe(cn);
      expect(e.speakerJp).toBe('かずさ');
      expect(e.speakerCn).toBe('和纱');
      expect(e.officialTranslationNote).toBe(raw.officialTranslationNote);
      expect(e.register).toBe('CASUAL');
      expect(e.id).toBe(pack.idFor(req));
      expect(await pack.lookup(null, null, req)).not.toBeNull();
      expect(await pack.lookup('1001'.toLowerCase(), 42, req)).not.toBeNull();
      expect(pack.contains('1001', 42, sentence)).toBe(true);
      expect(pack.contains(null, null, sentence)).toBe(true);
      expect(pack.contains('1001', 42, sentence + 'x')).toBe(false);
      expect(await pack.lookup('1001', 42, { ...req, sentence: '別の文' })).toBeNull();
    } finally {
      pack.close();
    }
  });

  it('token pointing to other sentence falls back to hash index', async () => {
    const other: ExplainRequest = { sentence: '「うん」' };
    const otherEntry = packEntry({ sentenceHash: OfflineAiPack.hash64(other.sentence), sentenceLength: other.sentence.length, translation: '嗯。', chunks: [chunk(1, 3, '感叹', '嗯')] });
    const pack = await open(writePack([entryFor(), otherEntry], [{ scene: '1001', token: 1, entry: 1 }]));
    const e = await pack.lookup('1001', 1, req);
    expect(e).not.toBeNull();
    expect(e!.sentence).toBe(sentence);
    expect((await pack.lookup('1001', 1, other))!.chunks[0]!.surface).toBe('うん');
    pack.close();
  });

  it('scoped note only shown for matching official line', async () => {
    const pack = await open(writePack([entryFor(req, OfflineAiPack.noteScopeHash(cn))], []));
    expect((await pack.lookup(null, null, req))!.officialTranslationNote).not.toBeNull();
    expect((await pack.lookup(null, null, { ...req, officialCnTranslation: '「你是认真的吗？ 春希君」' }))!.officialTranslationNote).not.toBeNull();
    expect((await pack.lookup(null, null, { ...req, officialCnTranslation: '完全不同的译文' }))!.officialTranslationNote).toBeNull();
    pack.close();
  });

  it('out-of-bounds spans are rejected', () => {
    const base = entryFor();
    const bad = { ...base, chunks: [...base.chunks, { ...chunk(5, 99, 'x', 'y'), readingMode: 1 }] };
    expect(PackEntries.spansValidFor(bad, sentence.length)).toBe(false);
    expect(PackEntries.toExplanation(bad, req, 'id', 'm', 'p', 0)).toBeNull();
    const badGrammar = { ...base, grammar: [{ pattern: 'p', chunkIndices: [7], explanation: 'e', jlpt: null }] };
    expect(PackEntries.toExplanation(badGrammar, req, 'id', 'm', 'p', 0)).toBeNull();
  });

  it('many entries across blocks with LRU and concurrency', async () => {
    const n = 64 * 7 + 5;
    const sentences = Array.from({ length: n }, (_, i) => `「テスト${i}番目の文です」`);
    const entries = sentences.map((s) =>
      packEntry({ sentenceHash: OfflineAiPack.hash64(s), sentenceLength: s.length, translation: `测试${s}`.slice(-6), chunks: [chunk(1, s.length - 1, '整句', '测试', READING_HIRAGANA)] }),
    );
    const tokens = sentences.map((_, i) => ({ scene: i % 2 === 0 ? '1001' : '2001', token: i, entry: i }));
    const pack = await open(writePack(entries, tokens));
    try {
      expect(pack.entryCount).toBe(n);
      expect(pack.occurrenceCount).toBe(n);
      expect(pack.scenes).toEqual(['1001', '2001']);
      let ok = 0;
      await Promise.all(
        Array.from({ length: 8 }, async (_, t) => {
          for (let k = 0; k < 600; k++) {
            const i = (k * 31 + t * 17) % n;
            const e = await pack.lookup(i % 2 === 0 ? '1001' : '2001', i, { sentence: sentences[i]! });
            if (e !== null && e.chunks[0]!.surface === sentences[i]!.substring(1, sentences[i]!.length - 1)) ok++;
          }
        }),
      );
      expect(ok).toBe(8 * 600);
      const t0 = performance.now();
      let count = 0;
      for (let i = 0; i < n; i += 13, count++) await pack.lookup(null, null, { sentence: sentences[i]! });
      expect((performance.now() - t0) / count).toBeLessThan(5);
    } finally {
      pack.close();
    }
  });

  it('closed pack returns null', async () => {
    const pack = await open(writePack([entryFor()], []));
    pack.close();
    expect(pack.isClosed).toBe(true);
    expect(await pack.lookup(null, null, req)).toBeNull();
    expect(pack.contains(null, null, sentence)).toBe(false);
  });

  it('corrupt files are rejected by open', async () => {
    const f = writePack([entryFor()], []);
    const badMagic = f.slice();
    badMagic[0] = 'X'.charCodeAt(0);
    await expect(open(badMagic)).rejects.toThrow();
    await expect(open(f.slice(0, f.length - 10))).rejects.toThrow();
    await expect(open(Uint8Array.from({ length: 4096 }, (_, i) => (i * 7) & 0xff))).rejects.toThrow();
    const flipped = f.slice();
    flipped[flipped.length - 4] = flipped[flipped.length - 4]! ^ 0xff;
    const p = await open(flipped);
    try {
      await p.lookup(null, null, req);
    } catch {
      /* decoding failure is acceptable; no crash */
    }
    p.close();
    expect((await OfflineAiPack.readMeta(memoryPackSource(f))).packVersion).toBe('v1');
  });

  it('oversized per-block rawLen is rejected before allocation', async () => {
    const f = writePack([entryFor()], []);
    const dv = new DataView(f.buffer, f.byteOffset, f.byteLength);
    const idxPos = 16 + dv.getInt32(12);
    const rawLen = dv.getInt32(idxPos);
    const compLen = dv.getInt32(idxPos + 4);
    const rawIndex = PackCodec.inflate(f.subarray(idxPos + 8, idxPos + 8 + compLen), rawLen).slice();
    // Last int32 of the index = decompressed size of the (single) block.
    new DataView(rawIndex.buffer).setInt32(rawIndex.length - 4, OfflineAiPack.MAX_BLOCK_RAW_BYTES + 1);
    const comp = zlibDeflate(rawIndex);
    const out = new Uint8Array(idxPos + 8 + comp.length + (f.length - (idxPos + 8 + compLen)));
    out.set(f.subarray(0, idxPos));
    const odv = new DataView(out.buffer);
    odv.setInt32(idxPos, rawIndex.length);
    odv.setInt32(idxPos + 4, comp.length);
    out.set(comp, idxPos + 8);
    out.set(f.subarray(idxPos + 8 + compLen), idxPos + 8 + comp.length);
    await expect(open(out)).rejects.toThrow();
    expect(OfflineAiPack.MAX_BLOCK_RAW_BYTES).toBe(16 * 1024 * 1024);
  });

  it('duplicate hashes are rejected by writer', () => {
    const e = entryFor();
    expect(() => writePack([e, e], [])).toThrow();
  });
});
