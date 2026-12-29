import { beforeAll, describe, expect, it } from 'vitest';
import { AiPackCorpus, occurrenceRequest, type CorpusOccurrence, type CorpusUnit } from './ai-pack-corpus.js';
import { OfflineAiPack, OfflineAiPackWriter, PackEntries, READING_SURFACE, memoryPackSource, type PackEntry } from './offline-ai-pack.js';
import { OfflineExplainer } from './offline-explainer.js';
import { ExplainJsonCodec, type RawExplanation } from './explain-json-codec.js';
import type { ScriptRuby } from './sentence-text.js';
import { JsonObject, parseJson } from '../util/json.js';
import { isBlank, utf8Decode } from '../util/kt.js';
import type { Wa2Assets } from '../archive/wa2-assets.js';
import { TestAssets } from '../__tests__/test-assets.js';
import { aiPackMeta } from './__tests__/pack-fixtures.js';

/**
 * Port of `AiPackCorpusTest.kt`. The authoring CLI (`AiPackTool.kt`) is intentionally not ported;
 * its `verifyPackFull` / `leakAudit` checks are re-implemented below as test helpers.
 */
const unit = (jp: string, cn: string | null = null, cnv = 1, srb: ScriptRuby[] = []): CorpusUnit => ({
  id: 'u00001',
  jp,
  cn,
  speakerJp: null,
  scriptRuby: srb,
  context: [],
  occurrences: 1,
  cnVariants: cnv,
  lexical: AiPackCorpus.isLexical(jp),
});
const obj = (json: string) => parseJson(json, true) as JsonObject;

const good =
  '{"i":"u00001","tr":"终于还是下起来了。","lt":"终于，（雪）落下来了。","rg":"plain","tn":"无奈","rb":[["降","ふ"]],"ch":[["とうとう","とうとう",null,"副词","终于",[["とうとう","","とうとう","adverb","终于","","N3"]]],["降ってきた","ふってきた",null,"谓语","下起来了",[["降って","降る","ふる","verb","下（雨雪）","て形","N5"],["きた","来る","くる","auxiliary","开始…起来","过去式","N4"]]]],"gr":[["〜てくる",["降ってきた"],"表示变化开始。","N4"]]}';

describe('AiPackCorpus (pure)', () => {
  it('compact item validates and round-trips', () => {
    const r = AiPackCorpus.validateItem(unit('とうとう、降ってきた。', '终于，还是下起来了。'), obj(good));
    expect(r.errors).toEqual([]);
    const e = PackEntries.toExplanation(r.entry!, { sentence: 'とうとう、降ってきた。' }, 'id', 'm', 'p', 0)!;
    expect(e.chunks.map((c) => c.surface)).toEqual(['とうとう', '降ってきた']);
    expect(e.ruby.find((x) => x.base === '降')!.ruby).toBe('ふ');
    expect(e.vocab.map((v) => v.lemma)).toEqual(['とうとう', '降る', '来る']);
    expect(e.chunks[1]!.reading).toBe('ふってきた');
  });

  it('full RawExplanation schema is accepted', () => {
    const full =
      '{"i":"u00001","translation":"嗯。","ruby":[],"chunks":[{"surface":"うん","reading":"うん","textbookForm":"うん","role":"应答","meaning":"嗯","vocab":[{"surface":"うん","lemma":"うん","lemmaReading":"うん","partOfSpeech":"interjection","meaning":"嗯"}]}],"grammar":[]}';
    const r = AiPackCorpus.validateItem(unit('「うん」'), obj(full));
    expect(r.errors).toEqual([]);
    expect(r.entry!.chunks[0]!.readingMode).toBe(READING_SURFACE);
  });

  it('bad items report actionable errors', () => {
    const u = unit('耳をつんざくジェットエンジンの音が、ゆっくりと遠ざかっていく。', '那震耳欲聋的飞机引擎声， 也渐渐地远去了。');
    const r = AiPackCorpus.validateItem(u, obj('{"i":"u00001","tr":"TODO","ch":[["耳をつんざく","みみをつんざく",null,"定语","震耳欲聋的",[]],["ジェット音","じぇっと",null,"x","y",[]]]}'));
    const text = r.errors.join('\n');
    for (const needle of ['placeholder', 'not a verbatim substring', 'cover only', 'kanji without reading']) expect(text).toContain(needle);
    const leak = AiPackCorpus.validateItem(u, obj('{"i":"u00001","tr":"那震耳欲聋的飞机引擎声， 也渐渐地远去了。","ch":[]}'));
    expect(leak.errors.some((e) => e.includes('clean-room'))).toBe(true);
    const blank = AiPackCorpus.validateItem(u, obj('{"i":"u00001","tr":"   "}'));
    expect(blank.errors.some((e) => e.includes('tr is blank'))).toBe(true);
    const japanese = AiPackCorpus.validateItem(unit('「うん」'), obj('{"i":"u00001","tr":"うんうんうん","ch":[["うん","うん",null,"应答","嗯",[]]]}'));
    expect(japanese.errors.some((e) => e.includes('Japanese') || e.includes('Chinese'))).toBe(true);
  });

  it('silent entries for punctuation-only lines', () => {
    for (const jp of ['「……」', '「……！」', '――', '「？」', '………']) {
      expect(AiPackCorpus.isLexical(jp), jp).toBe(false);
      const e = PackEntries.toExplanation(AiPackCorpus.silentEntry(jp), { sentence: jp }, 'id', 'm', 'p', 0);
      expect(e, jp).not.toBeNull();
      expect(!isBlank(e!.translation) && e!.chunks.length === 1).toBe(true);
    }
    expect(AiPackCorpus.isLexical('「ＯＫ」')).toBe(true);
    expect(AiPackCorpus.isLexical('「あ…」')).toBe(true);
  });
});

/** Port of `AiPackTool.verifyPackFull` + `leakAudit` (test-only). */
async function verifyPackFull(pack: OfflineAiPack, occurrences: readonly CorpusOccurrence[]) {
  const misses: string[] = [];
  const bad: string[] = [];
  let hits = 0;
  let hashHits = 0;
  for (const o of occurrences) {
    const req = occurrenceRequest(o);
    const e = await pack.lookup(o.scene, o.token, req);
    const where = `${o.scene}/${o.token}`;
    if (e === null) {
      misses.push(where);
      continue;
    }
    hits++;
    if (e.sentence !== o.jp || e.ruby.map((x) => x.base).join('') !== o.jp) bad.push(`${where}: ruby/sentence mismatch`);
    for (const c of e.chunks) {
      if (c.span.start < 0 || c.span.end > o.jp.length || c.span.start > c.span.end) bad.push(`${where}: chunk span`);
      else if (c.alignment !== 'UNALIGNED' && c.surface !== o.jp.substring(c.span.start, c.span.end)) bad.push(`${where}: chunk surface`);
    }
    for (const v of e.vocab) if (v.span.start < 0 || v.span.end > o.jp.length || v.span.start > v.span.end) bad.push(`${where}: vocab span`);
    const cn = o.cn !== null && !isBlank(o.cn) ? o.cn : null;
    if (e.officialCnTranslation !== cn) bad.push(`${where}: official CN not injected`);
    if ((await pack.lookup(o.scene.toLowerCase(), o.token, req)) === null) bad.push(`${where}: scene name case-sensitive`);
    if ((await pack.lookup(null, null, req)) !== null) hashHits++;
    else bad.push(`${where}: hash index miss`);
  }
  // Leak audit: verbatim JP / CN lines ≥ MIN_LEAK_LEN chars inside any decompressed block.
  const n = AiPackCorpus.MIN_LEAK_LEN;
  const byPrefix = new Map<string, string[]>();
  for (const o of occurrences) {
    for (const l of [o.jp, o.cn]) {
      if (l === null || l.length < n) continue;
      const k = l.substring(0, n);
      const list = byPrefix.get(k) ?? [];
      if (!list.includes(l)) list.push(l);
      byPrefix.set(k, list);
    }
  }
  const leaks = new Set<string>();
  for (const raw of await pack.rawBlocks()) {
    const text = utf8Decode(raw);
    for (let i = 0; i + n <= text.length; i++) {
      const cands = byPrefix.get(text.substring(i, i + n));
      if (cands) for (const c of cands) if (text.startsWith(c, i)) leaks.add(c);
    }
  }
  return { lines: occurrences.length, hits, hashHits, misses, bad, leaks: [...leaks] };
}

describe.skipIf(!TestAssets.available)('AiPackCorpus (real WA2 install)', () => {
  let assets: Wa2Assets;
  beforeAll(async () => {
    assets = await TestAssets.require();
  });

  it('real corpus full pack round trip and zero leak', async () => {
    const ex = AiPackCorpus.extract(assets);
    expect(ex.audit.scenes).toBe(187);
    expect(ex.occurrences.length).toBeGreaterThan(70_000);
    expect(ex.audit.nonLiteralMessageCalls).toBe(0);
    expect(ex.audit.unreferencedJapaneseTokens.length).toBe(0);
    expect(new Set(ex.occurrences.map((o) => `${o.scene}\u0000${o.token}`)).size).toBe(ex.occurrences.length);
    const units = ex.units();
    const entries: PackEntry[] = units.map((u) => {
      if (!u.lexical) return AiPackCorpus.silentEntry(u.jp);
      const req = { ...AiPackCorpus.unitRequest(u), scriptRuby: [] };
      const skel = OfflineExplainer.build(req);
      const raw = {
        translation: `（测试译文 ${u.id}）`,
        literalTranslation: null,
        officialTranslationNote: null,
        register: null,
        tone: null,
        ruby: [],
        chunks: skel.chunks.map((c) => ({ surface: c.surface, reading: '', textbookForm: c.surface, spokenEvolution: null, role: '测试', meaning: '测试含义', nuance: null, vocab: [] })),
        grammar: [],
      } as unknown as RawExplanation;
      return PackEntries.fromExplanation(ExplainJsonCodec.toSentenceExplanation(raw, req, { id: 'x', model: 'm', now: 0 }), req);
    });
    const idx = new Map(units.map((u, i) => [u.jp, i] as const));
    const tokens = ex.occurrences.map((o) => ({ scene: o.scene, token: o.token, entry: idx.get(o.jp)! }));
    const bytes = OfflineAiPackWriter.write(
      aiPackMeta('test', 't', 'synthetic', 0, new Set(ex.occurrences.map((o) => o.scene)).size, tokens.length, entries.length),
      entries,
      tokens,
    );
    const pack = await OfflineAiPack.open(memoryPackSource(bytes));
    try {
      const r = await verifyPackFull(pack, ex.occurrences);
      expect(r.lines).toBe(ex.occurrences.length);
      expect(r.hits, `misses: ${r.misses.slice(0, 5)}`).toBe(r.lines);
      expect(r.hashHits).toBe(r.lines);
      expect(r.bad.slice(0, 5)).toEqual([]);
      expect(r.leaks.length, 'clean-room leaks').toBe(0);
    } finally {
      pack.close();
    }
  }, 300_000);
});
