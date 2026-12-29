import type { CharSpan, RubyToken, SpanAlignment } from './ai-model.js';
import { JapaneseText } from './japanese-text.js';
import type { ScriptRuby } from './sentence-text.js';
import { SpanAlign } from './span-align.js';
import { isBlank, kotlinTrim } from '../util/kt.js';

/** A chunk or vocabulary span whose reading can normalize jukujikun or backfill missing furigana. */
export interface RubyReadingSpan {
  readonly span: CharSpan;
  readonly reading: string;
  readonly alignment?: SpanAlignment;
}

/** Model-provided ruby unit. */
export interface RawRuby {
  readonly base: string;
  readonly ruby?: string | null;
}

/** Whole-word irregular readings (jukujikun / ateji) annotated as one group (kotori `JUKUJIKUN_READINGS`). */
const JUKUJIKUN_READINGS: ReadonlyMap<string, string> = new Map(
  Object.entries({
    明日: 'あした', 今日: 'きょう', 昨日: 'きのう', 一昨日: 'おととい', 明後日: 'あさって', 今朝: 'けさ', 今年: 'ことし',
    去年: 'きょねん', 一昨年: 'おととし', 今夜: 'こんや', 大人: 'おとな', 一人: 'ひとり', 二人: 'ふたり', 一日: 'ついたち',
    二日: 'ふつか', 二十日: 'はつか', 二十歳: 'はたち', 上手: 'じょうず', 下手: 'へた', 時計: 'とけい', 眼鏡: 'めがね',
    果物: 'くだもの', 部屋: 'へや', 景色: 'けしき', 土産: 'みやげ', 浴衣: 'ゆかた', 素人: 'しろうと', 玄人: 'くろうと',
    仲人: 'なこうど', 若人: 'わこうど', 田舎: 'いなか', 息子: 'むすこ', 真面目: 'まじめ', 為替: 'かわせ', 七夕: 'たなばた',
    梅雨: 'つゆ', 五月雨: 'さみだれ', 時雨: 'しぐれ', 吹雪: 'ふぶき', 雪崩: 'なだれ', 紅葉: 'もみじ', 海老: 'えび',
    河豚: 'ふぐ', 煙草: 'たばこ', 相撲: 'すもう', 竹刀: 'しない', 草履: 'ぞうり', 足袋: 'たび', 木綿: 'もめん', 老舗: 'しにせ',
    八百屋: 'やおや', 八百長: 'やおちょう', 心地: 'ここち', 居士: 'こじ', 為体: 'ていたらく', 所謂: 'いわゆる', 流石: 'さすが',
    一寸: 'ちょっと', 何卒: 'なにとぞ', 寿司: 'すし', 山車: 'だし', 蚊帳: 'かや', 太刀: 'たち', 欠伸: 'あくび', 息吹: 'いぶき',
    乳母: 'うば', 叔父: 'おじ', 伯父: 'おじ', 叔母: 'おば', 伯母: 'おば', 清水: 'しみず', 日和: 'ひより', 白髪: 'しらが',
    三味線: 'しゃみせん', 芝生: 'しばふ', 数珠: 'じゅず', 砂利: 'じゃり', 数寄屋: 'すきや', 師走: 'しわす', 稚児: 'ちご',
    投網: 'とあみ', 名残: 'なごり', 雪洞: 'ぼんぼり', 迷子: 'まいご', 土筆: 'つくし', 百合: 'ゆり', 行方: 'ゆくえ', 寄席: 'よせ',
    若布: 'わかめ', 早乙女: 'さおとめ', 桟敷: 'さじき', 博士: 'はかせ', 波止場: 'はとば', 一言: 'ひとこと',
  }),
);

interface Run {
  readonly text: string;
  readonly start: number;
  readonly kanji: boolean;
}

function seg(base: string, start: number, ruby: string | null = null): RubyToken {
  return { base, ruby, span: { start, end: start + base.length } };
}

function cps(text: string): number[] {
  const out: number[] = [];
  for (const ch of text) out.push(ch.codePointAt(0)!);
  return out;
}

const hasNonKanji = (t: string) => cps(t).some((c) => !JapaneseText.isKanji(c));
const isPureKanji = (t: string) => t.length > 0 && cps(t).every((c) => JapaneseText.isKanji(c));
const allKana = (t: string) => t.length > 0 && cps(t).every((c) => JapaneseText.isKana(c));

function stripWhitespace(text: string): string {
  let sb = '';
  for (const ch of text) if (!JapaneseText.isWhitespace(ch.codePointAt(0)!)) sb += ch;
  return sb;
}

function nonWhitespaceCodePointCount(text: string): number {
  let n = 0;
  for (const ch of text) if (!JapaneseText.isWhitespace(ch.codePointAt(0)!)) n++;
  return n;
}

/** Comparable reading: katakana → hiragana, punctuation / whitespace removed. */
function readingKey(text: string): string {
  let sb = '';
  for (const ch of JapaneseText.katakanaToHiragana(text)) if (!JapaneseText.isPunctuationOrSpace(ch.codePointAt(0)!)) sb += ch;
  return sb;
}

function runs(text: string): Run[] {
  const out: Run[] = [];
  let runStart = 0;
  let runKanji: boolean | null = null;
  let i = 0;
  while (i < text.length) {
    const cp = text.codePointAt(i)!;
    const k = JapaneseText.isKanji(cp);
    if (runKanji !== null && k !== runKanji) {
      out.push({ text: text.substring(runStart, i), start: runStart, kanji: runKanji });
      runStart = i;
    }
    runKanji = k;
    i += cp > 0xffff ? 2 : 1;
  }
  if (i > runStart && runKanji !== null) out.push({ text: text.substring(runStart, i), start: runStart, kanji: runKanji });
  return out;
}

/** Escapes a literal for a `u`-mode RegExp (Java `Regex.escape` equivalent). */
function reEscape(s: string): string {
  return s.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
}

function alignRuns(parts: readonly Run[], reading: string): string[] | null {
  let pattern = '^';
  for (let idx = 0; idx < parts.length; idx++) {
    const p = parts[idx]!;
    if (p.kanji) {
      pattern += '(.+?)';
      continue;
    }
    const pc = cps(p.text);
    const hasNonPunct = pc.some((c) => !JapaneseText.isPunctuationOrSpace(c));
    const isBoundary = idx === 0 || idx === parts.length - 1;
    if (!hasNonPunct && !isBoundary && pc.every((c) => JapaneseText.isWhitespace(c))) return null;
    for (const c of pc) {
      const ch = String.fromCodePoint(c);
      if (JapaneseText.isWhitespace(c)) continue;
      if (JapaneseText.isPunctuationOrSpace(c)) {
        const esc = reEscape(ch);
        pattern += hasNonPunct || isBoundary ? `(?:${esc})?` : esc;
      } else pattern += reEscape(JapaneseText.katakanaToHiragana(ch));
    }
  }
  pattern += '$';
  const m = new RegExp(pattern, 'u').exec(reading);
  if (!m) return null;
  return m.slice(1).map((g) => g ?? '');
}

function codePointSlices(s: string): [string[], number[]] {
  const chars: string[] = [];
  const starts: number[] = [];
  let i = 0;
  while (i < s.length) {
    starts.push(i);
    const cp = s.codePointAt(i)!;
    const n = cp > 0xffff ? 2 : 1;
    chars.push(s.substring(i, i + n));
    i += n;
  }
  starts.push(s.length);
  return [chars, starts];
}

function prefixSuffixFallback(surface: string, reading: string, offset: number): RubyToken[] {
  const [sChars, sOffsets] = codePointSlices(surface);
  const [rChars] = codePointSlices(reading);
  let sLeft = 0;
  let sRight = sChars.length;
  let rLeft = 0;
  let rRight = rChars.length;
  while (sLeft < sRight && JapaneseText.isPunctuationOrSpace(sChars[sLeft]!.codePointAt(0)!)) {
    if (rLeft < rRight && rChars[rLeft] === sChars[sLeft]) rLeft++;
    sLeft++;
  }
  while (sRight > sLeft && JapaneseText.isPunctuationOrSpace(sChars[sRight - 1]!.codePointAt(0)!)) {
    if (rRight > rLeft && rChars[rRight - 1] === sChars[sRight - 1]) rRight--;
    sRight--;
  }
  while (sLeft < sRight && rLeft < rRight) {
    const cp = sChars[sLeft]!.codePointAt(0)!;
    if (JapaneseText.isKanji(cp) || !JapaneseText.isKana(cp)) break;
    if (JapaneseText.katakanaToHiragana(sChars[sLeft]!) !== rChars[rLeft]) break;
    sLeft++;
    rLeft++;
  }
  while (sRight > sLeft && rRight > rLeft) {
    const cp = sChars[sRight - 1]!.codePointAt(0)!;
    if (JapaneseText.isKanji(cp) || !JapaneseText.isKana(cp)) break;
    if (JapaneseText.katakanaToHiragana(sChars[sRight - 1]!) !== rChars[rRight - 1]) break;
    sRight--;
    rRight--;
  }
  const midStart = sOffsets[sLeft]!;
  const midEnd = sOffsets[sRight]!;
  const prefix = surface.substring(0, midStart);
  const middle = surface.substring(midStart, midEnd);
  const suffix = surface.substring(midEnd);
  const middleReading = readingKey(rChars.slice(rLeft, rRight).join(''));
  const cleaned = RubyBuilder.cleanReading(middleReading, middle);
  if (middle.length === 0 || cleaned === null) return RubyBuilder.plainRuns(surface, offset);
  const out: RubyToken[] = [];
  if (prefix.length > 0) out.push(...RubyBuilder.plainRuns(prefix, offset));
  out.push(seg(middle, offset + prefix.length, cleaned));
  if (suffix.length > 0) out.push(...RubyBuilder.plainRuns(suffix, offset + prefix.length + middle.length));
  return out;
}

function emitRawSegment(base: string, start: number, rawRuby: string | null | undefined, out: RubyToken[]): void {
  if (base.length === 0) return;
  if (!JapaneseText.hasKanji(base)) {
    out.push(...RubyBuilder.plainRuns(base, start));
    return;
  }
  const reading = RubyBuilder.cleanReading(rawRuby ?? null, base);
  if (reading === null) {
    out.push(...RubyBuilder.plainRuns(base, start));
    return;
  }
  if (hasNonKanji(base)) out.push(...RubyBuilder.computeWordRuby(base, reading, start));
  else out.push(seg(base, start, reading));
}

/**
 * Furigana segmentation that always reproduces the sentence (port of `RubyBuilder.kt`):
 * `buildRuby(s, raw).map(t => t.base).join('') === s` for every input.
 */
export const RubyBuilder = {
  /** Trim + katakana → hiragana; null when empty, equal to the base, or [base] has no kanji. */
  cleanReading(ruby: string | null, base: string): string | null {
    if (ruby === null || !JapaneseText.hasKanji(base)) return null;
    const r = JapaneseText.katakanaToHiragana(kotlinTrim(ruby));
    if (r.length === 0 || r === JapaneseText.katakanaToHiragana(base)) return null;
    return r;
  },

  /** Splits [text] (at [offset]) into alternating kanji / non-kanji runs without readings. */
  plainRuns(text: string, offset: number): RubyToken[] {
    return runs(text).map((r) => seg(r.text, offset + r.start));
  },

  /** Deterministic word furigana (kotori `computeLemmaRuby`), splitting okurigana from kanji stems. */
  computeWordRuby(surface: string, reading: string, offset = 0): RubyToken[] {
    if (surface.length === 0) return [];
    if (!JapaneseText.hasKanji(surface)) return RubyBuilder.plainRuns(surface, offset);
    const table = JUKUJIKUN_READINGS.get(surface) ?? null;
    const folded = JapaneseText.katakanaToHiragana(kotlinTrim(reading));
    if (folded.length === 0) {
      return table !== null ? [seg(surface, offset, JapaneseText.katakanaToHiragana(table))] : RubyBuilder.plainRuns(surface, offset);
    }
    if (table !== null && JapaneseText.katakanaToHiragana(table) === folded) return [seg(surface, offset, folded)];
    const noWs = stripWhitespace(folded);
    if (noWs.length === 0) return RubyBuilder.plainRuns(surface, offset);
    const parts = runs(surface);
    const kanjiReadings = alignRuns(parts, noWs);
    if (kanjiReadings !== null) {
      const out: RubyToken[] = [];
      let k = 0;
      for (const p of parts) {
        if (p.kanji) out.push(seg(p.text, offset + p.start, RubyBuilder.cleanReading(kanjiReadings[k++] ?? null, p.text)));
        else out.push(seg(p.text, offset + p.start));
      }
      return out;
    }
    return prefixSuffixFallback(surface, noWs, offset);
  },

  /** Builds ruby tokens for [sentence] from the model's [raw] segmentation. */
  buildRuby(sentence: string, raw: readonly RawRuby[]): RubyToken[] {
    if (sentence.length === 0) return [];
    const rawConcat = raw.map((r) => r.base).join('');
    if (rawConcat === sentence) {
      const out: RubyToken[] = [];
      let pos = 0;
      for (const r of raw) {
        if (r.base.length === 0) continue;
        emitRawSegment(r.base, pos, r.ruby, out);
        pos += r.base.length;
      }
      return out;
    }
    const sentenceNoWs = stripWhitespace(sentence);
    if (sentenceNoWs.length > 0 && stripWhitespace(rawConcat) === sentenceNoWs) {
      const out: RubyToken[] = [];
      let sPos = 0;
      for (const r of raw) {
        const needed = nonWhitespaceCodePointCount(r.base);
        if (needed === 0) continue;
        let wsEnd = sPos;
        while (wsEnd < sentence.length && JapaneseText.isWhitespace(sentence.codePointAt(wsEnd)!)) {
          wsEnd += sentence.codePointAt(wsEnd)! > 0xffff ? 2 : 1;
        }
        if (wsEnd > sPos) {
          out.push(...RubyBuilder.plainRuns(sentence.substring(sPos, wsEnd), sPos));
          sPos = wsEnd;
        }
        let segEnd = sPos;
        let seen = 0;
        while (segEnd < sentence.length && seen < needed) {
          const cp = sentence.codePointAt(segEnd)!;
          if (!JapaneseText.isWhitespace(cp)) seen++;
          segEnd += cp > 0xffff ? 2 : 1;
        }
        emitRawSegment(sentence.substring(sPos, segEnd), sPos, r.ruby, out);
        sPos = segEnd;
      }
      if (sPos < sentence.length) out.push(...RubyBuilder.plainRuns(sentence.substring(sPos), sPos));
      return out;
    }
    const candidates = raw.filter((r) => !isBlank(r.ruby ?? null) && JapaneseText.hasKanji(r.base));
    const { spans, alignment } = SpanAlign.alignSpans(sentence, candidates.map((c) => c.base));
    const out: RubyToken[] = [];
    let pos = 0;
    candidates.forEach((r, k) => {
      const span = spans[k]!;
      if (alignment[k] === 'UNALIGNED') return;
      const { start: s, end: e } = span;
      if (e <= s || s < pos) return;
      const base = sentence.substring(s, e);
      if (!JapaneseText.hasKanji(base)) return;
      if (hasNonKanji(base)) {
        const split = RubyBuilder.computeWordRuby(base, r.ruby ?? '', s);
        if (!split.some((t) => t.ruby !== null)) return;
        if (s > pos) out.push(...RubyBuilder.plainRuns(sentence.substring(pos, s), pos));
        out.push(...split);
        pos = e;
      } else {
        const reading = RubyBuilder.cleanReading(r.ruby ?? null, base);
        if (reading === null) return;
        if (s > pos) out.push(...RubyBuilder.plainRuns(sentence.substring(pos, s), pos));
        out.push(seg(base, s, reading));
        pos = e;
      }
    });
    if (pos < sentence.length) out.push(...RubyBuilder.plainRuns(sentence.substring(pos), pos));
    return out;
  },

  /** Repairs jukujikun readings split per kanji (kotori `normalizeJukujikunRuby`). */
  normalizeJukujikunRuby(sentence: string, sentenceRuby: readonly RubyToken[], chunks: readonly RubyReadingSpan[]): RubyToken[] {
    const out = sentenceRuby.slice();
    for (const chunk of chunks) {
      if ((chunk.alignment ?? 'EXACT') === 'UNALIGNED') continue;
      const { start: from, end: to } = chunk.span;
      const reading = readingKey(chunk.reading);
      if (from < 0 || to > sentence.length || to <= from || reading.length === 0) continue;
      const first = out.findIndex((t) => t.span.end > from);
      if (first < 0) continue;
      let end = first;
      while (end < out.length && out[end]!.span.start < to) end++;
      const segs = out.slice(first, end);
      if (segs.length === 0) continue;
      const kanjiIdx = segs.map((_, i) => i).filter((i) => JapaneseText.hasKanji(segs[i]!.base));
      if (kanjiIdx.length < 2) continue;
      const k0 = kanjiIdx[0]!;
      const k1 = kanjiIdx[kanjiIdx.length - 1]!;
      if (k1 - k0 + 1 !== kanjiIdx.length) continue;
      const runStart = segs[k0]!.span.start;
      const runEnd = segs[k1]!.span.end;
      if (runStart < from || runEnd > to) continue;
      if (segs[0]!.span.start < from && segs[0]!.ruby !== null) continue;
      if (segs[segs.length - 1]!.span.end > to && segs[segs.length - 1]!.ruby !== null) continue;
      const prefix = readingKey(sentence.substring(from, runStart));
      const suffix = readingKey(sentence.substring(runEnd, to));
      const currentRunReading = readingKey(segs.slice(k0, k1 + 1).map((t) => t.ruby ?? t.base).join(''));
      if (prefix + currentRunReading + suffix === reading) continue;
      if (!reading.startsWith(prefix) || !reading.endsWith(suffix) || reading.length <= prefix.length + suffix.length) continue;
      const middle = reading.substring(prefix.length, reading.length - suffix.length);
      if (!allKana(middle)) continue;
      const merged = seg(sentence.substring(runStart, runEnd), runStart, middle);
      out.splice(first + k0, k1 - k0 + 1, merged);
    }
    return out;
  },

  /** Overload without the sentence (concatenation of bases). */
  normalizeJukujikunRubyOf(sentenceRuby: readonly RubyToken[], chunks: readonly RubyReadingSpan[]): RubyToken[] {
    return RubyBuilder.normalizeJukujikunRuby(sentenceRuby.map((t) => t.base).join(''), sentenceRuby, chunks);
  },

  /** Backfills missing kanji furigana from aligned [sources] without overwriting readings. */
  backfillMissingRuby(sentence: string, sentenceRuby: readonly RubyToken[], sources: readonly RubyReadingSpan[]): RubyToken[] {
    const out = sentenceRuby.slice();
    for (const src of sources) {
      if ((src.alignment ?? 'EXACT') === 'UNALIGNED') continue;
      const { start: from, end: to } = src.span;
      if (from < 0 || to > sentence.length || to <= from || isBlank(src.reading)) continue;
      const spanText = sentence.substring(from, to);
      if (!JapaneseText.hasKanji(spanText)) continue;
      const hasMissingKanji = out.some((t) => t.span.end > from && t.span.start < to && t.ruby === null && JapaneseText.hasKanji(t.base));
      if (!hasMissingKanji) continue;
      for (const ct of RubyBuilder.computeWordRuby(spanText, src.reading, from)) {
        const ctRuby = ct.ruby;
        if (ctRuby === null) continue;
        if (!isPureKanji(ct.base)) continue;
        const { start: cs, end: ce } = ct.span;
        const i0 = out.findIndex((t) => t.span.end > cs);
        if (i0 < 0) continue;
        let i1 = i0;
        while (i1 < out.length && out[i1]!.span.start < ce) i1++;
        if (i1 <= i0) continue;
        if (out.slice(i0, i1).some((t) => t.ruby !== null)) continue;
        const firstTok = out[i0]!;
        const lastTok = out[i1 - 1]!;
        const rep: RubyToken[] = [];
        if (firstTok.span.start < cs) rep.push(...RubyBuilder.plainRuns(sentence.substring(firstTok.span.start, cs), firstTok.span.start));
        rep.push(seg(sentence.substring(cs, ce), cs, ctRuby));
        if (lastTok.span.end > ce) rep.push(...RubyBuilder.plainRuns(sentence.substring(ce, lastTok.span.end), ce));
        out.splice(i0, i1 - i0, ...rep);
      }
    }
    return out;
  },

  backfillAndNormalizeRuby(
    sentence: string,
    ruby: readonly RubyToken[],
    chunks: readonly RubyReadingSpan[],
    vocab: readonly RubyReadingSpan[],
  ): RubyToken[] {
    const normalized = RubyBuilder.normalizeJukujikunRuby(sentence, ruby, chunks);
    return RubyBuilder.backfillMissingRuby(sentence, normalized, [...chunks, ...vocab]);
  },

  /** Restricts sentence-level ruby to [span] (straddling tokens lose their reading). */
  sliceRuby(ruby: readonly RubyToken[], span: CharSpan): RubyToken[] {
    const out: RubyToken[] = [];
    for (const r of ruby) {
      const { start: s, end: e } = r.span;
      if (e <= span.start || s >= span.end) continue;
      const cs = Math.max(s, span.start);
      const ce = Math.min(e, span.end);
      if (cs === s && ce === e) out.push(r);
      else out.push(...RubyBuilder.plainRuns(r.base.substring(cs - s, ce - s), cs));
    }
    return out;
  },

  /** Overlays authoritative script furigana onto [ruby], preserving the concatenation invariant. */
  overlayScriptRuby(sentence: string, ruby: readonly RubyToken[], script: readonly ScriptRuby[]): RubyToken[] {
    const spans: ScriptRuby[] = [];
    const sorted = script.map((s, i) => ({ s, i })).sort((a, b) => a.s.span.start - b.s.span.start || a.i - b.i).map((x) => x.s);
    for (const sr of sorted) {
      const { start: s, end: e } = sr.span;
      if (s < 0 || e > sentence.length || e <= s || isBlank(sr.reading)) continue;
      if (spans.length > 0 && s < spans[spans.length - 1]!.span.end) continue;
      spans.push(sr);
    }
    if (spans.length === 0) return ruby.slice();
    const out: RubyToken[] = [];
    let si = 0;
    for (const token of ruby) {
      const { start: ts, end: te } = token.span;
      let pos = ts;
      while (pos < te) {
        while (si < spans.length && spans[si]!.span.end <= pos) si++;
        const sp = spans[si];
        if (sp === undefined || sp.span.start >= te) {
          if (pos === ts) out.push(token);
          else out.push(...RubyBuilder.plainRuns(sentence.substring(pos, te), pos));
          pos = te;
        } else if (sp.span.start > pos) {
          out.push(...RubyBuilder.plainRuns(sentence.substring(pos, sp.span.start), pos));
          pos = sp.span.start;
        } else {
          if (pos === sp.span.start) {
            const base = sentence.substring(sp.span.start, sp.span.end);
            const r = kotlinTrim(sp.reading);
            const reading = JapaneseText.katakanaToHiragana(r) !== JapaneseText.katakanaToHiragana(base) ? r : null;
            out.push({ base, ruby: reading, span: sp.span });
          }
          pos = Math.min(te, sp.span.end);
        }
      }
    }
    return out;
  },
};
