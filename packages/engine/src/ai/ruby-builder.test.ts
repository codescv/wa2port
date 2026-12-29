import { describe, expect, it } from 'vitest';
import { RubyBuilder, type RawRuby } from './ruby-builder.js';
import type { RubyToken } from './ai-model.js';

/** Port of `RubyBuilderTest.kt`. */
const join = (t: readonly RubyToken[]) => t.map((x) => x.base).join('');
const R = (base: string, ruby: string | null = null): RawRuby => ({ base, ruby });
const pairs = (t: readonly RubyToken[]) => t.map((x) => [x.base, x.ruby ?? null]);
const sp = (start: number, end: number) => ({ start, end });

describe('RubyBuilder', () => {
  it('fast path keeps readings only on kanji', () => {
    const s = '食べて行こう';
    const t = RubyBuilder.buildRuby(s, [R('食', 'タ'), R('べて', 'べて'), R('行', 'い'), R('こう')]);
    expect(join(t)).toBe(s);
    expect(t[0]!.ruby).toBe('た');
    expect(t[1]!.ruby ?? null).toBeNull();
    expect(t[2]!.ruby).toBe('い');
    expect(t[2]!.span).toEqual(sp(3, 4));
  });

  it('fallback aligns kanji and fills gaps', () => {
    const s = '今年の冬も寒い';
    const t = RubyBuilder.buildRuby(s, [R('今年', 'ことし'), R('冬', 'ふゆ'), R('寒', 'さむ'), R('XYZ', 'x')]);
    expect(join(t)).toBe(s);
    expect(t.find((x) => x.base === '今年')!.ruby).toBe('ことし');
    expect(t.find((x) => x.base === '冬')!.ruby).toBe('ふゆ');
    expect(t.find((x) => x.base === '寒')!.ruby).toBe('さむ');
  });

  it('invariant holds for garbage', () => {
    const s = '「……あ、雪だね」';
    for (const raw of [[], [R('雪', null)], [R('ゆき', 'ゆき'), R('雪', 'ゆき'), R('雪', 'ゆき')]]) {
      expect(join(RubyBuilder.buildRuby(s, raw))).toBe(s);
    }
    expect(RubyBuilder.buildRuby('', [R('a')])).toEqual([]);
  });

  it('sliceRuby splits straddling tokens', () => {
    const s = '今年の冬';
    const ruby = RubyBuilder.buildRuby(s, [R('今年', 'ことし'), R('の'), R('冬', 'ふゆ')]);
    const slice = RubyBuilder.sliceRuby(ruby, sp(1, 4));
    expect(join(slice)).toBe('年の冬');
    expect(slice[0]!.ruby ?? null).toBeNull();
    expect(slice[slice.length - 1]!.ruby).toBe('ふゆ');
    expect(slice[0]!.span).toEqual(sp(1, 2));
  });

  it('script ruby overrides model', () => {
    const s = '本気で言ってる';
    const model = RubyBuilder.buildRuby(s, [R('本', 'ほん'), R('気', 'き'), R('で'), R('言', 'い'), R('ってる')]);
    const out = RubyBuilder.overlayScriptRuby(s, model, [{ span: sp(0, 2), reading: 'マジ' }]);
    expect(join(out)).toBe(s);
    expect(out[0]!.base).toBe('本気');
    expect(out[0]!.ruby).toBe('マジ');
    expect(out.find((x) => x.base === '言')!.ruby).toBe('い');
    const model2 = RubyBuilder.buildRuby('大事な人', [R('大事な人', null)]);
    const out2 = RubyBuilder.overlayScriptRuby('大事な人', model2, [
      { span: sp(3, 4), reading: 'ひと' },
      { span: sp(3, 9), reading: 'bad' },
    ]);
    expect(join(out2)).toBe('大事な人');
    expect(out2[out2.length - 1]!.ruby).toBe('ひと');
  });

  it('kana-only base never gets ruby', () => {
    const s = 'ドラムを叩く';
    const out = RubyBuilder.buildRuby(s, [R('ドラム', 'どらむ'), R('を', 'を'), R('叩', 'たた'), R('く', 'く')]);
    expect(join(out)).toBe(s);
    expect(out.find((x) => x.base === 'ドラム')!.ruby ?? null).toBeNull();
    expect(out.find((x) => x.base === '叩')!.ruby).toBe('たた');
    expect(RubyBuilder.cleanReading('どらむ', 'ドラム')).toBeNull();
    expect(RubyBuilder.cleanReading('どらむ…', 'ドラム…')).toBeNull();
    expect(RubyBuilder.cleanReading('ちょっと', 'ちょっと')).toBeNull();
    expect(RubyBuilder.cleanReading('マジで', '本気で')).toBe('まじで');
  });

  it('splits mixed kanji and okurigana tokens', () => {
    expect(join(RubyBuilder.computeWordRuby('放り出す', 'ほうりだす'))).toBe('放り出す');
    expect(pairs(RubyBuilder.computeWordRuby('放り出す', 'ほうりだす'))).toEqual([
      ['放', 'ほう'],
      ['り', null],
      ['出', 'だ'],
      ['す', null],
    ]);
    expect(pairs(RubyBuilder.computeWordRuby('他に', 'ほかに'))).toEqual([
      ['他', 'ほか'],
      ['に', null],
    ]);
    expect(pairs(RubyBuilder.computeWordRuby('気かよ？', 'きかよ'))).toEqual([
      ['気', 'き'],
      ['かよ？', null],
    ]);
    const s = '他に放り出す';
    const fast = RubyBuilder.buildRuby(s, [R('他に', 'ほかに'), R('放り出す', 'ほうりだす')]);
    expect(join(fast)).toBe(s);
    expect(pairs(fast)).toEqual([
      ['他', 'ほか'],
      ['に', null],
      ['放', 'ほう'],
      ['り', null],
      ['出', 'だ'],
      ['す', null],
    ]);
    const s2 = '「他にいない。放り出す気かよ？」';
    const fb = RubyBuilder.buildRuby(s2, [R('他に', 'ほかに'), R('放り出す', 'ほうりだす'), R('気かよ', 'きかよ')]);
    expect(join(fb)).toBe(s2);
    expect(fb.find((x) => x.base === '他')!.ruby).toBe('ほか');
    expect(fb.find((x) => x.base === '他に')).toBeUndefined();
    expect(fb.find((x) => x.base === '放')!.ruby).toBe('ほう');
    expect(fb.find((x) => x.base === '出')!.ruby).toBe('だ');
    expect(fb.find((x) => x.base === '気')!.ruby).toBe('き');
  });

  it('whitespace difference in sentence preserves token positions', () => {
    const s = '人　大事な人';
    const out = RubyBuilder.buildRuby(s, [R('人', null), R('大事な', null), R('人', 'ひと')]);
    expect(join(out)).toBe(s);
    expect(out.find((x) => x.span.start === 0 && x.span.end === 1)!.ruby ?? null).toBeNull();
    expect(out.find((x) => x.span.start === 5 && x.span.end === 6)!.ruby).toBe('ひと');
  });

  it('jukujikun normalization and backfill', () => {
    const s = '明日の朝、放り出す';
    const initial = RubyBuilder.buildRuby(s, [R('明', 'あ'), R('日', 'ひ'), R('の'), R('朝', 'あさ'), R('、放り出す', null)]);
    const chunks = [
      { span: sp(0, 3), reading: 'あしたの' },
      { span: sp(3, 4), reading: 'あさ' },
      { span: sp(5, 9), reading: 'ほうりだす' },
    ];
    const fixed = RubyBuilder.backfillAndNormalizeRuby(s, initial, chunks, []);
    expect(join(fixed)).toBe(s);
    expect(fixed.find((x) => x.base === '明日')!.ruby).toBe('あした');
    expect(fixed.find((x) => x.base === '朝')!.ruby).toBe('あさ');
    expect(fixed.find((x) => x.base === '放')!.ruby).toBe('ほう');
    expect(fixed.find((x) => x.base === '出')!.ruby).toBe('だ');
    const s2 = '今日行く';
    const fixed2 = RubyBuilder.backfillAndNormalizeRuby(s2, RubyBuilder.plainRuns(s2, 0), [
      { span: sp(0, 2), reading: 'きょう' },
      { span: sp(2, 4), reading: 'いく' },
    ], []);
    expect(join(fixed2)).toBe(s2);
    expect(pairs(fixed2)).toEqual([
      ['今日', 'きょう'],
      ['行', 'い'],
      ['く', null],
    ]);
  });
});
