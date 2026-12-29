import { beforeAll, describe, expect, it } from 'vitest';
import { zlibSync, unzlibSync } from 'fflate';
import { FuriganaOverlay, FuriganaPack, SjisKanaEncoder, type FuriganaEntry } from './furigana-pack.js';
import { BilingualTextDecoder, ScenarioTextParser } from './bilingual-text.js';
import { Cp932 } from './cp932.js';
import { Wa2FontMap } from './wa2-font-map.js';
import type { RichText, TextItem } from './types.js';
import { JpSentence } from '../ai/sentence-text.js';
import { OfflineAiPack, OfflineAiPackWriter, memoryPackSource, type PackRuby } from '../ai/offline-ai-pack.js';
import { aiPackMeta, packEntry } from '../ai/__tests__/pack-fixtures.js';
import { ScenarioStore } from '../script/scenario-store.js';
import { TestAssets, installTestEngineData } from '../__tests__/test-assets.js';
import { utf8Decode } from '../util/kt.js';

/** Port of `FuriganaPackTest.kt`. */
const decoder = new BilingualTextDecoder();
const parseJp = (text: string): RichText => ScenarioTextParser.parse(Cp932.encode(text));
const pr = (start: number, end: number, reading: string): PackRuby => ({ start, end, reading });
const jpStr = (codes: Int32Array): string => Array.from(codes, (c) => decoder.jpChar(c)).join('');
const INT_MAX = 0x7fffffff;

class ByteOut {
  private readonly a: number[] = [];
  write(b: number): this {
    this.a.push(b & 0xff);
    return this;
  }
  varint(v: number): this {
    let x = v | 0;
    while ((x & ~0x7f) !== 0) {
      this.write((x & 0x7f) | 0x80);
      x >>>= 7;
    }
    return this.write(x);
  }
  bytes(): Uint8Array {
    return Uint8Array.from(this.a);
  }
}

function wrapRawPayload(raw: Uint8Array, declaredRawLen: number = raw.length): Uint8Array {
  const comp = zlibSync(raw);
  const out = new Uint8Array(20 + comp.length);
  out.set(new TextEncoder().encode('WA2FURI1'), 0);
  const dv = new DataView(out.buffer);
  dv.setInt32(8, 1);
  dv.setInt32(12, declaredRawLen);
  dv.setInt32(16, comp.length);
  out.set(comp, 20);
  return out;
}

describe('FuriganaPack', () => {
  it('WA2FURI1 binary round trip and lookup', () => {
    const s1 = '今日は本当に寒いね。';
    const s2 = '明日の放課後、音楽室で待ってるよ。';
    const s3 = 'ひらがなだけ';
    const entries: FuriganaEntry[] = [
      { sentenceHash: OfflineAiPack.hash64(s1), sentenceUtf16Len: s1.length, spans: [pr(0, 2, 'きょう'), pr(3, 5, 'ほんとう'), pr(6, 7, 'さむ')] },
      {
        sentenceHash: OfflineAiPack.hash64(s2),
        sentenceUtf16Len: s2.length,
        spans: [pr(0, 2, 'あした'), pr(3, 6, 'ほうかご'), pr(7, 10, 'おんがくしつ'), pr(11, 12, 'ま')],
      },
      { sentenceHash: OfflineAiPack.hash64(s3), sentenceUtf16Len: s3.length, spans: [] },
    ];
    const encoded = FuriganaPack.encode(entries);
    expect(String.fromCharCode(...encoded.subarray(0, 8))).toBe('WA2FURI1');
    const decoded = FuriganaPack.decode(encoded);
    expect(decoded.entryCount).toBe(3);
    expect(decoded.readingCount).toBe(7);
    expect(decoded.isEmpty).toBe(false);
    expect(decoded.lookup(s1)).toEqual([pr(0, 2, 'きょう'), pr(3, 5, 'ほんとう'), pr(6, 7, 'さむ')]);
    expect(decoded.lookup(s2)).toEqual([pr(0, 2, 'あした'), pr(3, 6, 'ほうかご'), pr(7, 10, 'おんがくしつ'), pr(11, 12, 'ま')]);
    expect(decoded.lookup(s3)).toEqual([]);
    expect(decoded.lookup('未登録の文章')).toEqual([]);
    expect(decoded.lookup('')).toEqual([]);
  });

  it('rejects malformed binary inputs', () => {
    expect(() => FuriganaPack.decode(new Uint8Array(10))).toThrow();
    const badMagic = FuriganaPack.encode([]);
    badMagic[0] = 'X'.charCodeAt(0);
    expect(() => FuriganaPack.decode(badMagic)).toThrow();
    const badVersion = FuriganaPack.encode([]);
    new DataView(badVersion.buffer, badVersion.byteOffset).setInt32(8, 2);
    expect(() => FuriganaPack.decode(badVersion)).toThrow();
    const full = FuriganaPack.encode([]);
    expect(() => FuriganaPack.decode(full.slice(0, full.length - 2))).toThrow();
  });

  it('missing bundled data degrades to EMPTY (loadFromResource fallback)', async () => {
    const { installEngineData } = await import('../data/engine-data.js');
    installEngineData({});
    expect(FuriganaPack.shared).toBe(FuriganaPack.EMPTY);
    expect(await FuriganaPack.loadShared()).toBe(FuriganaPack.EMPTY);
    installEngineData({ furiganaBin: async () => new Uint8Array(3) });
    expect(await FuriganaPack.loadShared()).toBe(FuriganaPack.EMPTY);
    installTestEngineData();
  });

  it('rejects parser overflows, OOM bombs, varint truncation and trailing zlib', () => {
    const oomReadings = new ByteOut().varint(500_000_000).write(0).bytes();
    expect(() => FuriganaPack.decode(wrapRawPayload(oomReadings))).toThrow();
    const oomEntries = new ByteOut().write(0).varint(INT_MAX).bytes();
    expect(() => FuriganaPack.decode(wrapRawPayload(oomEntries))).toThrow();
    const utf8Overflow = new ByteOut().write(1).varint(INT_MAX).bytes();
    expect(() => FuriganaPack.decode(wrapRawPayload(utf8Overflow))).toThrow();
    for (const fifth of [0x08, 0x10, 0x7f]) {
      const bad = Uint8Array.of(0x80, 0x80, 0x80, 0x80, fifth);
      expect(() => FuriganaPack.decode(wrapRawPayload(bad))).toThrow();
    }
    const so1 = new ByteOut().write(1).write(1).write('あ'.charCodeAt(0) & 0x7f).write(1);
    for (let i = 0; i < 8; i++) so1.write(0);
    so1.varint(100).write(2).write(0).write(5).write(0).varint(INT_MAX).write(1).write(0);
    expect(() => FuriganaPack.decode(wrapRawPayload(so1.bytes()))).toThrow();
    const so2 = new ByteOut().write(1).write(1).write('a'.charCodeAt(0)).write(1);
    for (let i = 0; i < 8; i++) so2.write(0);
    so2.varint(100).write(1).write(1).varint(INT_MAX).write(0);
    expect(() => FuriganaPack.decode(wrapRawPayload(so2.bytes()))).toThrow();
    const extraZlib = wrapRawPayload(Uint8Array.of(0, 0, 1, 2, 3), 2);
    expect(() => FuriganaPack.decode(extraZlib)).toThrow();
  });

  describe('bundled wa2_furigana.bin', () => {
    let pack: FuriganaPack;
    beforeAll(async () => {
      installTestEngineData();
      FuriganaPack.resetShared();
      pack = await FuriganaPack.loadShared();
    });

    it('loads, validates and is clean-room', async () => {
      expect(FuriganaPack.shared).toBe(pack);
      expect(pack.isEmpty).toBe(false);
      expect(pack.entryCount).toBeGreaterThan(50_000);
      expect(pack.readingCount).toBeGreaterThan(10_000);

      const fs = await import('node:fs');
      const path = await import('node:path');
      const { ENGINE_DATA_DIR } = await import('../__tests__/test-assets.js');
      const rawBytes = new Uint8Array(fs.readFileSync(path.join(ENGINE_DATA_DIR, 'wa2_furigana.bin')));
      const dv = new DataView(rawBytes.buffer, rawBytes.byteOffset);
      expect(dv.getInt32(8)).toBe(1);
      const rawLen = dv.getInt32(12);
      const compLen = dv.getInt32(16);
      const raw = unzlibSync(rawBytes.subarray(20, 20 + compLen));
      expect(raw.length).toBe(rawLen);
      let p = 0;
      const varint = (): number => {
        let shift = 0;
        let r = 0;
        for (;;) {
          const x = raw[p++]!;
          r |= (x & 0x7f) << shift;
          if ((x & 0x80) === 0) return r;
          shift += 7;
        }
      };
      const rc = varint();
      expect(rc).toBe(pack.readingCount);
      for (let i = 0; i < rc; i++) {
        const n = varint();
        const s = utf8Decode(raw, p, n);
        p += n;
        for (let k = 0; k < s.length; k++) {
          const ch = s.charCodeAt(k);
          if (ch >= 0x4e00 && ch <= 0x9fff) throw new Error(`Kanji leak in clean-room reading #${i}`);
        }
        if (SjisKanaEncoder.encode(s) === null) throw new Error(`Bundled reading #${i} must encode cleanly`);
      }
    });

    it.skipIf(!TestAssets.available)('covers scene 1001 on the real WA2 install', async () => {
      const store = new ScenarioStore(await TestAssets.require());
      const sc = store.scene('1001');
      expect(sc).not.toBeNull();
      let hits = 0;
      for (let i = 0; i < sc!.jp.size; i++) {
        const tok = sc!.jp.rich(i);
        const sentence = JpSentence.fromRich(tok, decoder).text;
        if (pack.lookup(sentence).length > 0) {
          hits++;
          const overlaid = FuriganaOverlay.apply(tok, pack, decoder, 'ALL');
          expect(Array.from(overlaid.baseCodes())).toEqual(Array.from(tok.baseCodes()));
        }
      }
      expect(hits).toBeGreaterThanOrEqual(40);
    });
  });

  it('offline AI pack fallback supplies spans when primary misses', async () => {
    const sentence = '特別な台詞のテスト';
    const entry = packEntry({
      sentenceHash: OfflineAiPack.hash64(sentence),
      sentenceLength: sentence.length,
      translation: 'test',
      ruby: [pr(0, 2, 'とくべつ'), pr(3, 5, 'せりふ')],
    });
    const bytes = OfflineAiPackWriter.write(aiPackMeta('v1', 'p1', 'test-model', 0, 1, 1, 1), [entry], [
      { scene: '1001', token: 1, entry: 0 },
    ]);
    const aiPack = await OfflineAiPack.open(memoryPackSource(bytes));
    try {
      expect(FuriganaPack.EMPTY.lookup(sentence, aiPack, '1001', 1)).toEqual([pr(0, 2, 'とくべつ'), pr(3, 5, 'せりふ')]);
      const rich = parseJp(sentence);
      const overlaid = FuriganaOverlay.apply(rich, FuriganaPack.EMPTY, decoder, 'ALL', aiPack, '1001', 1);
      const autoRubies = overlaid.items.filter((it) => it.kind === 'ruby' && it.auto);
      expect(autoRubies.length).toBe(2);
      expect(Array.from(overlaid.baseCodes())).toEqual(Array.from(rich.baseCodes()));
    } finally {
      aiPack.close();
    }
  });

  it('SjisKanaEncoder handles all hiragana, katakana, marks and rejects unknown', () => {
    for (let ch = 0x3041; ch <= 0x3093; ch++) {
      const code = SjisKanaEncoder.encodeChar(ch);
      expect(code >= 0 && Wa2FontMap.cellOf(code) >= 0, `Hiragana ${ch}`).toBe(true);
      expect(decoder.jpChar(code)).toBe(String.fromCharCode(ch));
    }
    for (let ch = 0x30a1; ch <= 0x30f6; ch++) {
      const code = SjisKanaEncoder.encodeChar(ch);
      expect(code >= 0 && Wa2FontMap.cellOf(code) >= 0, `Katakana ${ch}`).toBe(true);
      expect(decoder.jpChar(code)).toBe(String.fromCharCode(ch));
    }
    const c = (s: string): number => SjisKanaEncoder.encodeChar(s.charCodeAt(0));
    expect(c('ミ')).toBe(0x837e);
    expect(c('ム')).toBe(0x8380);
    expect(c('ー')).toBe(0x815b);
    expect(c('・')).toBe(0x8145);
    expect(c('ヽ')).toBe(0x8152);
    expect(c('ヾ')).toBe(0x8153);
    expect(c('ゝ')).toBe(0x8154);
    expect(c('ゞ')).toBe(0x8155);

    const encoded = SjisKanaEncoder.encode('ぱーとなー');
    expect(encoded).not.toBeNull();
    expect(jpStr(encoded!)).toBe('ぱーとなー');
    expect(SjisKanaEncoder.encode('')).toBeNull();
    expect(SjisKanaEncoder.encode('   ')).toBeNull();
    expect(SjisKanaEncoder.encode('😀')).toBeNull();
  });

  it('overlay preserves base codes, script ruby, control items, sizes and modes', () => {
    const raw = parseJp('<F14今日>は<R本気|マジ>だ\\n<W10>明日\\k雪');
    const jp = JpSentence.fromRich(raw, decoder);
    expect(jp.text).toBe('今日は本気だ明日雪');
    const pack = FuriganaPack.decode(
      FuriganaPack.encode([
        {
          sentenceHash: OfflineAiPack.hash64(jp.text),
          sentenceUtf16Len: jp.text.length,
          spans: [pr(0, 2, 'きょう'), pr(3, 5, 'ほんき'), pr(6, 8, 'あした'), pr(8, 9, 'ゆき')],
        },
      ]),
    );
    expect(FuriganaOverlay.apply(raw, pack, decoder, 'OFF')).toBe(raw);
    const all = FuriganaOverlay.apply(raw, pack, decoder, 'ALL');
    const tap = FuriganaOverlay.apply(raw, pack, decoder, 'TAP');
    expect(tap.items).toEqual(all.items);
    expect(Array.from(all.baseCodes())).toEqual(Array.from(raw.baseCodes()));
    const jpAfter = JpSentence.fromRich(all, decoder);
    expect(jpAfter.text).toBe(jp.text);
    expect(jpAfter.scriptRuby).toEqual(jp.scriptRuby);
    expect(jpAfter.scriptRuby.length).toBe(1);
    expect(jpAfter.scriptRuby[0]!.reading).toBe('マジ');

    const isCtl = (it: TextItem): boolean => it.kind === 'newline' || it.kind === 'pageBreak' || it.kind === 'wait';
    expect(all.items.filter(isCtl)).toEqual(raw.items.filter(isCtl));

    const rubies = all.items.filter((it): it is Extract<TextItem, { kind: 'ruby' }> => it.kind === 'ruby');
    expect(rubies.length).toBe(4);
    expect([jpStr(rubies[0]!.base), jpStr(rubies[0]!.reading)]).toEqual(['今日', 'きょう']);
    expect(rubies[0]!.size).toBe(14);
    expect(rubies[0]!.auto).toBe(true);
    expect([jpStr(rubies[1]!.base), jpStr(rubies[1]!.reading)]).toEqual(['本気', 'マジ']);
    expect(rubies[1]!.auto).toBe(false);
    expect([jpStr(rubies[2]!.base), jpStr(rubies[2]!.reading)]).toEqual(['明日', 'あした']);
    expect(rubies[2]!.auto).toBe(true);
    expect([jpStr(rubies[3]!.base), jpStr(rubies[3]!.reading)]).toEqual(['雪', 'ゆき']);
    expect(rubies[3]!.auto).toBe(true);
  });

  it('overlay skips span crossing control item without corrupting controls', () => {
    const raw = parseJp('今\\n日と雪');
    const jp = JpSentence.fromRich(raw, decoder);
    expect(jp.text).toBe('今日と雪');
    const overlaid = FuriganaOverlay.applySpans(raw, [pr(0, 2, 'きょう'), pr(3, 4, 'ゆき')], decoder);
    expect(Array.from(overlaid.baseCodes())).toEqual(Array.from(raw.baseCodes()));
    expect(overlaid.items.filter((it) => it.kind === 'newline').length).toBe(1);
    const rubies = overlaid.items.filter((it): it is Extract<TextItem, { kind: 'ruby' }> => it.kind === 'ruby');
    expect(rubies.length).toBe(1);
    expect(jpStr(rubies[0]!.base)).toBe('雪');
    expect(rubies[0]!.auto).toBe(true);
  });
});
