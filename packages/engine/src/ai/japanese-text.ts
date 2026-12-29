/** Japanese text helpers (port of `JapaneseText.kt`, itself a port of kotori `util/text.ts`). UTF-16 offsets. */
export const JapaneseText = {
  /** CJK ideograph test (incl. ext. A/B+, compatibility ideographs, 々 〆 ヶ 〇). */
  isKanji(cp: number): boolean {
    return (
      (cp >= 0x4e00 && cp <= 0x9fff) ||
      (cp >= 0x3400 && cp <= 0x4dbf) ||
      (cp >= 0x20000 && cp <= 0x2ebef) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      cp === 0x3005 ||
      cp === 0x3006 ||
      cp === 0x30f6 ||
      cp === 0x3007
    );
  },

  isHiragana(cp: number): boolean {
    return cp >= 0x3041 && cp <= 0x309f;
  },

  /** Katakana incl. phonetic extensions and half-width forms. */
  isKatakana(cp: number): boolean {
    return (cp >= 0x30a0 && cp <= 0x30ff) || (cp >= 0x31f0 && cp <= 0x31ff) || (cp >= 0xff66 && cp <= 0xff9f);
  },

  /** Kana (hiragana or katakana, incl. ー); ヶ counts as kanji-like. */
  isKana(cp: number): boolean {
    return cp !== 0x30f6 && (JapaneseText.isHiragana(cp) || JapaneseText.isKatakana(cp));
  },

  hasKanji(text: string): boolean {
    for (const ch of text) if (JapaneseText.isKanji(ch.codePointAt(0)!)) return true;
    return false;
  },

  /** Full-width katakana (ァ–ヶ, ヽヾ) → hiragana; other characters unchanged. */
  katakanaToHiragana(text: string): string {
    let sb = '';
    for (const ch of text) {
      const cp = ch.codePointAt(0)!;
      sb += (cp >= 0x30a1 && cp <= 0x30f6) || cp === 0x30fd || cp === 0x30fe ? String.fromCodePoint(cp - 0x60) : ch;
    }
    return sb;
  },

  /** Whitespace incl. the ideographic space U+3000 (Java `isWhitespace || isSpaceChar`). */
  isWhitespace(cp: number): boolean {
    return (
      (cp >= 0x09 && cp <= 0x0d) ||
      (cp >= 0x1c && cp <= 0x20) ||
      cp === 0xa0 ||
      cp === 0x1680 ||
      (cp >= 0x2000 && cp <= 0x200a) ||
      cp === 0x2028 ||
      cp === 0x2029 ||
      cp === 0x202f ||
      cp === 0x205f ||
      cp === 0x3000
    );
  },

  /** Unicode punctuation / symbol (`\p{P}` / `\p{S}`) or whitespace. */
  isPunctuationOrSpace(cp: number): boolean {
    if (JapaneseText.isWhitespace(cp)) return true;
    return PUNCT_SYM.test(String.fromCodePoint(cp));
  },

  /** Fuzzy-comparison normal form: NFKC, no whitespace, unified 〜 / ー, katakana → hiragana, lower-case. */
  normalise(text: string): string {
    return JapaneseText.normaliseWithMap(text).text;
  },

  /** [normalise] plus per-unit source offsets ([map] start, [endMap] end; sentinel = source length). */
  normaliseWithMap(source: string): Normalised {
    let sb = '';
    const map: number[] = [];
    const endMap: number[] = [];
    let i = 0;
    while (i < source.length) {
      const cp = source.codePointAt(i)!;
      const start = i;
      i += cp > 0xffff ? 2 : 1;
      const nfkc = String.fromCodePoint(cp).normalize('NFKC');
      let k = 0;
      while (k < nfkc.length) {
        const c = nfkc.codePointAt(k)!;
        k += c > 0xffff ? 2 : 1;
        const folded = foldCodePoint(c);
        // Half-width dakuten (ｶﾞ → カ + U+3099): compose with the preceding kana.
        if ((c === 0x3099 || c === 0x309a) && sb.length > 0 && endMap[endMap.length - 1] === start) {
          const composed = `${sb[sb.length - 1]}${folded}`.normalize('NFC');
          if (composed.length === 1) {
            sb = sb.slice(0, -1) + composed;
            endMap[endMap.length - 1] = i;
            continue;
          }
        }
        for (let r = 0; r < folded.length; r++) {
          map.push(start);
          endMap.push(i);
        }
        sb += folded;
      }
    }
    map.push(source.length);
    endMap.push(source.length);
    return { text: sb, map: Int32Array.from(map), endMap: Int32Array.from(endMap) };
  },
};

/** Normalised text plus per-unit source offsets. */
export interface Normalised {
  readonly text: string;
  readonly map: Int32Array;
  readonly endMap: Int32Array;
}

const PUNCT_SYM = /^[\p{Pc}\p{Pd}\p{Ps}\p{Pe}\p{Pi}\p{Pf}\p{Po}\p{Sm}\p{Sc}\p{Sk}\p{So}]$/u;
const LONG_VOWEL = 'ーｰ―‐−-';
const WAVE = '～〜~';

function foldCodePoint(cp: number): string {
  if (JapaneseText.isWhitespace(cp)) return '';
  const s = String.fromCodePoint(cp);
  if (WAVE.includes(s)) return '〜';
  if (LONG_VOWEL.includes(s)) return 'ー';
  return JapaneseText.katakanaToHiragana(s).toLowerCase();
}
