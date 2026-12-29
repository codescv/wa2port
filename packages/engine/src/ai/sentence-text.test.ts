import { describe, expect, it } from 'vitest';
import { JpSentence } from './sentence-text.js';
import { BilingualTextDecoder, RICH_EMPTY, TextItems, richText } from '../text/bilingual-text.js';
import { Cp932 } from '../text/cp932.js';

/** Port of `SentenceTextTest.kt`. */
const decoder = new BilingualTextDecoder();

/** CP932 codes of [s] as the engine stores them (double-byte → `lead << 8 | trail`). */
function sjis(s: string): number[] {
  const b = Cp932.encode(s);
  const out: number[] = [];
  for (let i = 0; i < b.length; ) {
    const lead = b[i]!;
    if ((lead >= 0x81 && lead <= 0x9f) || (lead >= 0xe0 && lead <= 0xfc)) {
      out.push((lead << 8) | b[i + 1]!);
      i += 2;
    } else {
      out.push(lead);
      i++;
    }
  }
  return out;
}

describe('JpSentence', () => {
  it('ruby base included, reading excluded', () => {
    const rich = richText([TextItems.run(sjis('「')), TextItems.ruby(sjis('本気'), sjis('マジ')), TextItems.run(sjis('か？」'))]);
    const s = JpSentence.fromRich(rich, decoder);
    expect(s.text).toBe('「本気か？」');
    expect(s.glyphCount).toBe(rich.baseCodes().length);
    expect(s.glyphCharStart.length).toBe(rich.baseCodes().length + 1);
    expect(s.glyphCharStart[s.glyphCharStart.length - 1]).toBe(s.text.length);
    expect(s.scriptRuby).toEqual([{ span: { start: 1, end: 3 }, reading: 'マジ' }]);
    expect(s.charIndexOfGlyph(1)).toBe(1);
    expect(s.charIndexOfGlyph(3)).toBe(3);
  });

  it('newlines, waits and control codes', () => {
    const rich = richText([
      TextItems.run(sjis('雪が')),
      TextItems.NEW_LINE,
      TextItems.wait(10, false),
      TextItems.run([0x0a, ...sjis('降る')]),
      TextItems.PAGE_BREAK,
      TextItems.run(sjis('ね')),
    ]);
    const s = JpSentence.fromRich(rich, decoder);
    expect(s.text).toBe('雪が降るね');
    expect(s.glyphCount).toBe(6);
    expect(Array.from(s.glyphCharStart)).toEqual([0, 1, 2, 2, 3, 4, 5]);
    expect(s.charIndexOfGlyph(2)).toBe(2);
    expect(s.charIndexOfGlyph(5)).toBe(4);
    expect(s.charIndexOfGlyph(99)).toBe(5);
    expect(s.charIndexOfGlyph(-3)).toBe(0);
  });

  it('official CN and speaker', () => {
    expect(JpSentence.officialCn(null, decoder)).toBeNull();
    expect(JpSentence.officialCn(RICH_EMPTY, decoder)).toBeNull();
    const sp = richText([TextItems.run(sjis('雪菜'))]);
    expect(JpSentence.speaker(sp, decoder, 'JP')).toBe('雪菜');
    expect(JpSentence.speaker(RICH_EMPTY, decoder, 'JP')).toBeNull();
    const t = JpSentence.ofText('あいう');
    expect(t.glyphCount).toBe(3);
    expect(t.charIndexOfGlyph(2)).toBe(2);
  });
});
