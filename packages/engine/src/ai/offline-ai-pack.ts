import type {
  CharSpan,
  ExplainRequest,
  GrammarPoint,
  RegisterTag,
  RubyToken,
  SemanticChunk,
  SentenceExplanation,
  SpanAlignment,
  SpokenEvolution,
  VocabEntry,
} from './ai-model.js';
import { REGISTER_TAGS, RegisterTags, Spans } from './ai-model.js';
import { JapaneseText } from './japanese-text.js';
import { RubyBuilder } from './ruby-builder.js';
import { ExplainCache } from './explain-cache.js';
import { Wa2I18n } from '../i18n/strings.js';
import { deflateSync, inflateSync } from 'fflate';
import { J, JsonObject, JsonPrimitive, parseJson, type JsonElement } from '../util/json.js';
import { sha256 } from '../util/sha256.js';
import { isBlank, isKtWhitespace, utf8Decode, utf8Encode } from '../util/kt.js';

/*
 * Method 3A full-game offline AI explanation pack (`.wa2ai`, `WA2AIPK1`) — reader + codec (port of
 * `OfflineAiPack.kt`; the authoring CLI `AiPackTool.kt` is intentionally not ported). STRICTLY
 * CLEAN-ROOM: the pack never stores script text; entries are re-hydrated over the caller's request.
 */

/** JSON header of a `.wa2ai` pack. */
export interface AiPackMeta {
  readonly packVersion: string;
  readonly promptVersion: string;
  readonly model: string;
  readonly createdAt: number;
  readonly sceneCount: number;
  readonly occurrenceCount: number;
  readonly entryCount: number;
  readonly formatVersion: number;
  readonly cleanRoom: boolean;
  readonly description: string | null;
}

export interface AiPackStats {
  readonly packVersion: string;
  readonly sceneCount: number;
  readonly occurrenceCount: number;
  readonly entryCount: number;
  readonly fileBytes: number;
  readonly model: string;
  readonly createdAt: number;
}

/** Kanji-only furigana span over the sentence. */
export interface PackRuby {
  readonly start: number;
  readonly end: number;
  readonly reading: string;
}

export interface PackVocab {
  readonly start: number;
  readonly end: number;
  readonly alignment: SpanAlignment;
  readonly unalignedSurface: string;
  readonly lemma: string;
  readonly lemmaReading: string;
  readonly pos: string;
  readonly meaning: string;
  readonly conjugation: string | null;
  readonly jlpt: string | null;
  readonly pitchAccent: number | null;
  readonly notes: string | null;
}

export const READING_EXPLICIT = 0;
export const READING_SURFACE = 1;
export const READING_HIRAGANA = 2;

export interface PackChunk {
  readonly start: number;
  readonly end: number;
  readonly alignment: SpanAlignment;
  readonly unalignedSurface: string;
  readonly readingMode: number;
  readonly reading: string;
  readonly textbookDiff: string;
  readonly spokenEvolution: SpokenEvolution | null;
  readonly role: string;
  readonly meaning: string;
  readonly nuance: string | null;
  readonly vocab: readonly PackVocab[];
}

export interface PackGrammar {
  readonly pattern: string;
  readonly chunkIndices: readonly number[];
  readonly explanation: string;
  readonly jlpt: string | null;
}

/** One clean-room breakdown, valid for exactly one plain sentence (hash64 + length). */
export interface PackEntry {
  readonly sentenceHash: bigint;
  readonly sentenceLength: number;
  readonly translation: string;
  readonly literalTranslation: string | null;
  readonly officialTranslationNote: string | null;
  readonly noteCnHash: number;
  readonly register: RegisterTag | null;
  readonly tone: string | null;
  readonly ruby: readonly PackRuby[];
  readonly chunks: readonly PackChunk[];
  readonly grammar: readonly PackGrammar[];
}

const ALIGNMENTS: readonly SpanAlignment[] = ['EXACT', 'FUZZY', 'UNALIGNED'];

export const PackEntries = {
  /** All spans lie in `0 <= start <= end <= len`. */
  spansValidFor(e: PackEntry, len: number): boolean {
    const ok = (s: number, x: number) => s >= 0 && s <= x && x <= len;
    if (e.ruby.some((r) => !ok(r.start, r.end) || r.start === r.end)) return false;
    for (const c of e.chunks) {
      if (!ok(c.start, c.end)) return false;
      if (c.vocab.some((v) => !ok(v.start, v.end))) return false;
    }
    return e.grammar.every((g) => g.chunkIndices.every((i) => i >= 0 && i < e.chunks.length));
  },

  /** Re-hydrates the full explanation over [req].sentence (null on mismatch / bad spans). */
  toExplanation(e: PackEntry, req: ExplainRequest, id: string, model: string, promptVersion: string, createdAt: number): SentenceExplanation | null {
    const sentence = req.sentence;
    if (sentence.length !== e.sentenceLength || OfflineAiPack.hash64(sentence) !== e.sentenceHash) return null;
    if (!PackEntries.spansValidFor(e, sentence.length)) return null;
    const base: RubyToken[] = [];
    let pos = 0;
    const sortedRuby = e.ruby.map((r, i) => ({ r, i })).sort((a, b) => a.r.start - b.r.start || a.i - b.i).map((x) => x.r);
    for (const r of sortedRuby) {
      if (r.start < pos) continue;
      if (r.start > pos) base.push(...RubyBuilder.plainRuns(sentence.substring(pos, r.start), pos));
      base.push({ base: sentence.substring(r.start, r.end), ruby: r.reading, span: { start: r.start, end: r.end } });
      pos = r.end;
    }
    if (pos < sentence.length) base.push(...RubyBuilder.plainRuns(sentence.substring(pos), pos));
    const fullRuby = RubyBuilder.overlayScriptRuby(sentence, base, req.scriptRuby ?? []);
    const vocab: VocabEntry[] = [];
    const chunks: SemanticChunk[] = e.chunks.map((c, ci) => {
      const span: CharSpan = { start: c.start, end: c.end };
      const surface = c.alignment === 'UNALIGNED' ? c.unalignedSurface : sentence.substring(c.start, c.end);
      const reading = c.readingMode === READING_SURFACE ? surface : c.readingMode === READING_HIRAGANA ? JapaneseText.katakanaToHiragana(surface) : c.reading;
      const ids = c.vocab.map((v) => {
        const vSurface = v.alignment === 'UNALIGNED' ? v.unalignedSurface : sentence.substring(v.start, v.end);
        const lemma = v.lemma.length > 0 ? v.lemma : vSurface;
        const vid = `v${vocab.length}`;
        vocab.push({
          id: vid,
          span: { start: v.start, end: v.end },
          alignment: v.alignment,
          surface: vSurface,
          lemma,
          lemmaReading: v.lemmaReading,
          lemmaRuby: RubyBuilder.computeWordRuby(lemma, v.lemmaReading),
          partOfSpeech: v.pos,
          meaning: v.meaning,
          conjugation: v.conjugation,
          jlpt: v.jlpt,
          pitchAccent: v.pitchAccent,
          notes: v.notes,
        });
        return vid;
      });
      return {
        id: `c${ci}`,
        span,
        alignment: c.alignment,
        surface,
        reading,
        ruby: RubyBuilder.sliceRuby(fullRuby, span),
        textbookForm: c.textbookDiff.length > 0 ? c.textbookDiff : surface,
        spokenEvolution: c.spokenEvolution,
        role: c.role,
        meaning: c.meaning,
        nuance: c.nuance,
        vocabIds: ids,
      };
    });
    const grammar: GrammarPoint[] = e.grammar.map((g, gi) => ({
      id: `g${gi}`,
      pattern: g.pattern,
      chunkIds: [...new Set(g.chunkIndices.map((i) => `c${i}`))],
      explanation: g.explanation,
      jlpt: g.jlpt,
    }));
    const official = req.officialCnTranslation != null && !isBlank(req.officialCnTranslation) ? req.officialCnTranslation : null;
    const note =
      e.officialTranslationNote !== null && (e.noteCnHash === 0 || (official !== null && OfflineAiPack.noteScopeHash(official) === e.noteCnHash))
        ? e.officialTranslationNote
        : null;
    return {
      id,
      sentence,
      ruby: fullRuby,
      translation: e.translation,
      literalTranslation: e.literalTranslation,
      officialCnTranslation: official,
      officialTranslationNote: note,
      chunks,
      vocab,
      grammar,
      register: e.register,
      tone: e.tone,
      speakerJp: req.speakerJp ?? null,
      speakerCn: req.speakerCn ?? null,
      model,
      promptVersion,
      createdAt,
      fromCache: true,
      usage: null,
    };
  },

  /** Strips a full explanation down to its clean-room form. */
  fromExplanation(expl: SentenceExplanation, req: ExplainRequest, noteCnHash = 0): PackEntry {
    const sentence = expl.sentence;
    const script = (req.scriptRuby ?? []).filter((r) => r.span.start >= 0 && r.span.end <= sentence.length && r.span.end > r.span.start);
    const ruby: PackRuby[] = expl.ruby
      .filter(
        (t) =>
          t.ruby !== null &&
          JapaneseText.hasKanji(t.base) &&
          !Spans.isEmpty(t.span) &&
          !script.some((s) => s.span.start < t.span.end && t.span.start < s.span.end),
      )
      .map((t) => ({ start: t.span.start, end: t.span.end, reading: t.ruby! }));
    const vocabById = new Map(expl.vocab.map((v) => [v.id, v] as const));
    const chunkIndex = new Map(expl.chunks.map((c, i) => [c.id, i] as const));
    const chunks: PackChunk[] = expl.chunks.map((c) => {
      const readingMode = c.reading === c.surface ? READING_SURFACE : c.reading === JapaneseText.katakanaToHiragana(c.surface) ? READING_HIRAGANA : READING_EXPLICIT;
      return {
        start: c.span.start,
        end: c.span.end,
        alignment: c.alignment,
        unalignedSurface: c.alignment === 'UNALIGNED' ? c.surface : '',
        readingMode,
        reading: readingMode === READING_EXPLICIT ? c.reading : '',
        textbookDiff: c.textbookForm === c.surface ? '' : c.textbookForm,
        spokenEvolution: c.spokenEvolution,
        role: c.role,
        meaning: c.meaning,
        nuance: c.nuance,
        vocab: c.vocabIds
          .map((id) => vocabById.get(id))
          .filter((v): v is VocabEntry => v !== undefined)
          .map((v) => ({
            start: v.span.start,
            end: v.span.end,
            alignment: v.alignment,
            unalignedSurface: v.alignment === 'UNALIGNED' ? v.surface : '',
            lemma: v.lemma === v.surface ? '' : v.lemma,
            lemmaReading: v.lemmaReading,
            pos: v.partOfSpeech,
            meaning: v.meaning,
            conjugation: v.conjugation,
            jlpt: v.jlpt,
            pitchAccent: v.pitchAccent,
            notes: v.notes,
          })),
      };
    });
    const grammar: PackGrammar[] = expl.grammar.map((g) => ({
      pattern: g.pattern,
      chunkIndices: g.chunkIds.map((id) => chunkIndex.get(id)).filter((i): i is number => i !== undefined),
      explanation: g.explanation,
      jlpt: g.jlpt,
    }));
    return {
      sentenceHash: OfflineAiPack.hash64(sentence),
      sentenceLength: sentence.length,
      translation: expl.translation,
      literalTranslation: expl.literalTranslation,
      officialTranslationNote: expl.officialTranslationNote,
      noteCnHash: expl.officialTranslationNote !== null ? noteCnHash : 0,
      register: expl.register,
      tone: expl.tone,
      ruby,
      chunks,
      grammar,
    };
  },
};

// ------------------------------------------------------------------------------------------- binary codec

class Out {
  private buf = new Uint8Array(512);
  len = 0;
  private ensure(n: number): void {
    if (this.len + n <= this.buf.length) return;
    let cap = this.buf.length * 2;
    while (cap < this.len + n) cap *= 2;
    const b = new Uint8Array(cap);
    b.set(this.buf.subarray(0, this.len));
    this.buf = b;
  }
  byte(v: number): void {
    this.ensure(1);
    this.buf[this.len++] = v & 0xff;
  }
  bytes(b: Uint8Array): void {
    this.ensure(b.length);
    this.buf.set(b, this.len);
    this.len += b.length;
  }
  varint(v: number): void {
    let x = v >>> 0;
    while ((x & ~0x7f) !== 0) {
      this.byte((x & 0x7f) | 0x80);
      x >>>= 7;
    }
    this.byte(x);
  }
  str(s: string | null | undefined): void {
    const b = utf8Encode(s ?? '');
    this.varint(b.length);
    this.bytes(b);
  }
  long(v: bigint): void {
    for (let k = 7; k >= 0; k--) this.byte(Number((BigInt.asUintN(64, v) >> BigInt(k * 8)) & 0xffn));
  }
  int32(v: number): void {
    for (let k = 3; k >= 0; k--) this.byte((v >>> (k * 8)) & 0xff);
  }
  toBytes(): Uint8Array {
    return this.buf.slice(0, this.len);
  }
}

class In {
  constructor(
    readonly b: Uint8Array,
    public p: number,
    readonly end: number,
  ) {}
  byte(): number {
    if (this.p >= this.end) throw new Error('truncated entry');
    return this.b[this.p++]!;
  }
  varint(): number {
    let shift = 0;
    let r = 0;
    for (;;) {
      const x = this.byte();
      r |= (x & 0x7f) << shift;
      if ((x & 0x80) === 0) return r;
      shift += 7;
      if (shift > 28) throw new Error('bad varint');
    }
  }
  str(): string {
    const n = this.varint();
    if (n < 0 || this.p + n > this.end) throw new Error('bad string length');
    const s = utf8Decode(this.b, this.p, n);
    this.p += n;
    return s;
  }
  optStr(): string | null {
    const s = this.str();
    return s.length === 0 ? null : s;
  }
  long(): bigint {
    let v = 0n;
    for (let k = 0; k < 8; k++) v = (v << 8n) | BigInt(this.byte());
    return BigInt.asIntN(64, v);
  }
  int32(): number {
    let v = 0;
    for (let k = 0; k < 4; k++) v = (v << 8) | this.byte();
    return v | 0;
  }
}

function times<T>(n: number, f: () => T): T[] {
  const out: T[] = [];
  for (let k = 0; k < n; k++) out.push(f());
  return out;
}

/** Compact varint / UTF-8 entry serialisation used inside pack blocks (port of `PackCodec`). */
export const PackCodec = {
  encode(e: PackEntry): Uint8Array {
    const o = new Out();
    o.long(e.sentenceHash);
    o.varint(e.sentenceLength);
    o.str(e.translation);
    o.str(e.literalTranslation);
    o.str(e.officialTranslationNote);
    o.int32(e.noteCnHash);
    o.str(e.register !== null ? REGISTER_TAGS[e.register].wire : null);
    o.str(e.tone);
    o.varint(e.ruby.length);
    for (const r of e.ruby) {
      o.varint(r.start);
      o.varint(r.end);
      o.str(r.reading);
    }
    o.varint(e.chunks.length);
    for (const c of e.chunks) {
      o.varint(c.start);
      o.varint(c.end);
      o.byte(ALIGNMENTS.indexOf(c.alignment));
      o.str(c.unalignedSurface);
      o.byte(c.readingMode);
      o.str(c.reading);
      o.str(c.textbookDiff);
      const evo = c.spokenEvolution;
      if (evo === null) o.byte(0);
      else {
        o.byte(1);
        o.str(evo.kind);
        o.str(evo.derivation);
        o.varint(evo.formality !== null ? Math.trunc(Math.fround(Math.min(Math.max(evo.formality, 0), 1) * 1000)) + 1 : 0);
      }
      o.str(c.role);
      o.str(c.meaning);
      o.str(c.nuance);
      o.varint(c.vocab.length);
      for (const v of c.vocab) {
        o.varint(v.start);
        o.varint(v.end);
        o.byte(ALIGNMENTS.indexOf(v.alignment));
        o.str(v.unalignedSurface);
        o.str(v.lemma);
        o.str(v.lemmaReading);
        o.str(v.pos);
        o.str(v.meaning);
        o.str(v.conjugation);
        o.str(v.jlpt);
        o.varint(v.pitchAccent !== null ? Math.max(v.pitchAccent + 1, 0) : 0);
        o.str(v.notes);
      }
    }
    o.varint(e.grammar.length);
    for (const g of e.grammar) {
      o.str(g.pattern);
      o.varint(g.chunkIndices.length);
      for (const i of g.chunkIndices) o.varint(i);
      o.str(g.explanation);
      o.str(g.jlpt);
    }
    return o.toBytes();
  },

  decode(b: Uint8Array, off = 0, len = b.length - off): PackEntry {
    const i = new In(b, off, off + len);
    const hash = i.long();
    const slen = i.varint();
    const tr = i.str();
    const lt = i.optStr();
    const nt = i.optStr();
    const ntHash = i.int32();
    const reg = RegisterTags.parse(i.optStr());
    const tone = i.optStr();
    const ruby = times(i.varint(), () => ({ start: i.varint(), end: i.varint(), reading: i.str() }));
    const chunks = times(i.varint(), (): PackChunk => {
      const s = i.varint();
      const e = i.varint();
      const a = ALIGNMENTS[i.byte()] ?? 'UNALIGNED';
      const us = i.str();
      const rm = i.byte();
      const rd = i.str();
      const tb = i.str();
      let evo: SpokenEvolution | null = null;
      if (i.byte() === 1) {
        const k = i.str();
        const d = i.str();
        const f = i.varint();
        evo = { kind: k, derivation: d, formality: f === 0 ? null : Math.fround(Math.trunc((f - 1)) / 1000) };
      }
      const role = i.str();
      const meaning = i.str();
      const nuance = i.optStr();
      const vocab = times(i.varint(), (): PackVocab => {
        const start = i.varint();
        const end = i.varint();
        const alignment = ALIGNMENTS[i.byte()] ?? 'UNALIGNED';
        const unalignedSurface = i.str();
        const lemma = i.str();
        const lemmaReading = i.str();
        const pos = i.str();
        const vm = i.str();
        const conjugation = i.optStr();
        const jlpt = i.optStr();
        const pa = i.varint();
        const notes = i.optStr();
        return { start, end, alignment, unalignedSurface, lemma, lemmaReading, pos, meaning: vm, conjugation, jlpt, pitchAccent: pa === 0 ? null : pa - 1, notes };
      });
      return { start: s, end: e, alignment: a, unalignedSurface: us, readingMode: rm, reading: rd, textbookDiff: tb, spokenEvolution: evo, role, meaning, nuance, vocab };
    });
    const grammar = times(i.varint(), (): PackGrammar => {
      const p = i.str();
      const idx = times(i.varint(), () => i.varint());
      return { pattern: p, chunkIndices: idx, explanation: i.str(), jlpt: i.optStr() };
    });
    return { sentenceHash: hash, sentenceLength: slen, translation: tr, literalTranslation: lt, officialTranslationNote: nt, noteCnHash: ntHash, register: reg, tone, ruby, chunks, grammar };
  },

  deflate(raw: Uint8Array): Uint8Array {
    return deflateSync(raw, { level: 9 });
  },

  /** Inflates a raw DEFLATE stream (java.util.zip `Inflater(nowrap=false)` zlib streams are also accepted). */
  inflate(comp: Uint8Array, rawLen: number): Uint8Array {
    const out = inflateAny(comp, rawLen);
    if (out.length !== rawLen) throw new Error(`inflate: got ${out.length} of ${rawLen} bytes`);
    return out;
  },
};

/** java.util.zip.Inflater() default expects a zlib header; Deflater() default writes one. */
function inflateAny(comp: Uint8Array, rawLen: number): Uint8Array {
  const isZlib = comp.length >= 2 && (comp[0]! & 0x0f) === 8 && ((comp[0]! << 8) | comp[1]!) % 31 === 0;
  if (isZlib) {
    const body = comp.subarray(2);
    return inflateSync(body, { out: new Uint8Array(rawLen) }).subarray(0, rawLen);
  }
  return inflateSync(comp, { out: new Uint8Array(rawLen) }).subarray(0, rawLen);
}

/** zlib stream (java.util.zip.Deflater default framing: header + DEFLATE + Adler-32). */
export function zlibDeflate(raw: Uint8Array): Uint8Array {
  const body = deflateSync(raw, { level: 9 });
  let a = 1;
  let b = 0;
  for (const x of raw) {
    a = (a + x) % 65521;
    b = (b + a) % 65521;
  }
  const out = new Uint8Array(body.length + 6);
  out[0] = 0x78;
  out[1] = 0xda;
  out.set(body, 2);
  const adler = ((b << 16) | a) >>> 0;
  out[out.length - 4] = adler >>> 24;
  out[out.length - 3] = (adler >>> 16) & 0xff;
  out[out.length - 2] = (adler >>> 8) & 0xff;
  out[out.length - 1] = adler & 0xff;
  return out;
}

// ------------------------------------------------------------------------------------------- modified UTF-8

function writeUTF(o: Out, s: string): void {
  const bytes: number[] = [];
  for (let k = 0; k < s.length; k++) {
    const c = s.charCodeAt(k);
    if (c >= 1 && c <= 0x7f) bytes.push(c);
    else if (c <= 0x7ff) bytes.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  if (bytes.length > 65535) throw new Error('encoded string too long');
  o.byte(bytes.length >> 8);
  o.byte(bytes.length);
  o.bytes(Uint8Array.from(bytes));
}

function readUTF(b: Uint8Array, p: { i: number }): string {
  if (p.i + 2 > b.length) throw new Error('EOF');
  const n = (b[p.i]! << 8) | b[p.i + 1]!;
  p.i += 2;
  const end = p.i + n;
  if (end > b.length) throw new Error('EOF');
  let s = '';
  while (p.i < end) {
    const x = b[p.i]!;
    if (x < 0x80) {
      s += String.fromCharCode(x);
      p.i++;
    } else if ((x & 0xe0) === 0xc0) {
      s += String.fromCharCode(((x & 0x1f) << 6) | (b[p.i + 1]! & 0x3f));
      p.i += 2;
    } else {
      s += String.fromCharCode(((x & 0x0f) << 12) | ((b[p.i + 1]! & 0x3f) << 6) | (b[p.i + 2]! & 0x3f));
      p.i += 3;
    }
  }
  return s;
}

// ------------------------------------------------------------------------------------------- writer

/** One `(scene, token) → entry` row of the primary index. */
export interface TokenRef {
  readonly scene: string;
  readonly token: number;
  readonly entry: number;
}

function metaJson(m: AiPackMeta): string {
  const e: Array<[string, JsonElement]> = [
    ['packVersion', J.str(m.packVersion)],
    ['promptVersion', J.str(m.promptVersion)],
    ['model', J.str(m.model)],
    ['createdAt', J.int(m.createdAt)],
    ['sceneCount', J.int(m.sceneCount)],
    ['occurrenceCount', J.int(m.occurrenceCount)],
    ['entryCount', J.int(m.entryCount)],
    ['formatVersion', J.int(m.formatVersion)],
    ['cleanRoom', J.bool(m.cleanRoom)],
  ];
  if (m.description !== null) e.push(['description', J.str(m.description)]);
  return J.obj(e).toString();
}

function parseMeta(text: string): AiPackMeta {
  const el = parseJson(text, true);
  if (!(el instanceof JsonObject)) throw new Error('bad meta');
  const s = (k: string) => {
    const v = el.get(k);
    if (!(v instanceof JsonPrimitive) || v.isNull) throw new Error(`meta field ${k} missing`);
    return v.content;
  };
  const n = (k: string, def?: number) => {
    const v = el.get(k);
    if (v === undefined || (v instanceof JsonPrimitive && v.isNull)) {
      if (def !== undefined) return def;
      throw new Error(`meta field ${k} missing`);
    }
    const x = Number((v as JsonPrimitive).content);
    if (!Number.isFinite(x)) throw new Error(`meta field ${k} invalid`);
    return Math.trunc(x);
  };
  const d = el.get('description');
  const cr = el.get('cleanRoom');
  return {
    packVersion: s('packVersion'),
    promptVersion: s('promptVersion'),
    model: s('model'),
    createdAt: n('createdAt'),
    sceneCount: n('sceneCount'),
    occurrenceCount: n('occurrenceCount'),
    entryCount: n('entryCount'),
    formatVersion: n('formatVersion', OfflineAiPack.FORMAT_VERSION),
    cleanRoom: cr instanceof JsonPrimitive && !cr.isNull ? cr.content === 'true' : true,
    description: d instanceof JsonPrimitive && !d.isNull ? d.content : null,
  };
}

/** Builds a `.wa2ai` file image (port of `OfflineAiPackWriter`; used for fixtures and tooling). */
export const OfflineAiPackWriter = {
  write(meta: AiPackMeta, entries: readonly PackEntry[], tokens: readonly TokenRef[]): Uint8Array {
    const hashes = entries.map((e, i) => [e.sentenceHash, i] as const).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] - b[1]));
    for (let k = 1; k < hashes.length; k++) {
      if (hashes[k]![0] === hashes[k - 1]![0]) throw new Error(`duplicate sentence hash between entries ${hashes[k - 1]![1]} and ${hashes[k]![1]}`);
    }
    for (const t of tokens) if (t.entry < 0 || t.entry >= entries.length) throw new Error(`token ${t.scene}/${t.token} → bad entry ${t.entry}`);
    const byScene = new Map<string, TokenRef[]>();
    for (const t of tokens) {
      const k = t.scene.toUpperCase();
      let l = byScene.get(k);
      if (!l) {
        l = [];
        byScene.set(k, l);
      }
      l.push(t);
    }
    const sceneKeys = [...byScene.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const per = OfflineAiPack.ENTRIES_PER_BLOCK;
    const blocks: Array<[Uint8Array, number]> = [];
    for (let k = 0; k < entries.length; k += per) {
      const slice = entries.slice(k, Math.min(entries.length, k + per)).map((e) => PackCodec.encode(e));
      const raw = new Out();
      raw.varint(slice.length);
      for (const s of slice) raw.varint(s.length);
      for (const s of slice) raw.bytes(s);
      const rb = raw.toBytes();
      blocks.push([zlibDeflate(rb), rb.length]);
    }
    const metaBytes = utf8Encode(metaJson(meta));
    const idx = new Out();
    idx.int32(sceneKeys.length);
    for (const scene of sceneKeys) {
      const rows = byScene.get(scene)!.slice().sort((a, b) => a.token - b.token);
      for (let j = 1; j < rows.length; j++) if (rows[j]!.token === rows[j - 1]!.token) throw new Error(`duplicate token ${scene}/${rows[j]!.token}`);
      writeUTF(idx, scene);
      idx.int32(rows.length);
      for (const r of rows) idx.int32(r.token);
      for (const r of rows) idx.int32(r.entry);
    }
    idx.int32(hashes.length);
    for (const h of hashes) idx.long(h[0]);
    for (const h of hashes) idx.int32(h[1]);
    idx.int32(blocks.length);
    idx.int32(per);
    let off = 0;
    for (const [comp, rawLen] of blocks) {
      idx.long(BigInt(off));
      idx.int32(comp.length);
      idx.int32(rawLen);
      off += comp.length;
    }
    const rawIndex = idx.toBytes();
    const compIndex = zlibDeflate(rawIndex);
    const out = new Out();
    out.bytes(utf8Encode(OfflineAiPack.MAGIC));
    out.int32(OfflineAiPack.FORMAT_VERSION);
    out.int32(metaBytes.length);
    out.bytes(metaBytes);
    out.int32(rawIndex.length);
    out.int32(compIndex.length);
    out.bytes(compIndex);
    for (const [comp] of blocks) out.bytes(comp);
    return out.toBytes();
  },
};

// ------------------------------------------------------------------------------------------- reader

/** Random-access byte source of a pack (main-thread file / Blob / in-memory bytes). */
export interface PackByteSource {
  readonly size: number;
  read(offset: number, length: number): Promise<Uint8Array>;
  /** Optional synchronous read (in-memory sources) enabling [OfflineAiPack.entrySync] without prefetch. */
  readSync?(offset: number, length: number): Uint8Array;
}

export function memoryPackSource(bytes: Uint8Array): PackByteSource {
  const slice = (o: number, l: number) => bytes.subarray(o, Math.min(bytes.length, o + l));
  return { size: bytes.length, read: async (o, l) => slice(o, l), readSync: slice };
}

interface DecodedBlock {
  readonly raw: Uint8Array;
  readonly offsets: Int32Array;
  readonly lengths: Int32Array;
}

function binarySearchBig(arr: BigInt64Array, key: bigint): number {
  let lo = 0;
  let hi = arr.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const v = arr[mid]!;
    if (v < key) lo = mid + 1;
    else if (v > key) hi = mid - 1;
    else return mid;
  }
  return -(lo + 1);
}

function binarySearchInt(arr: Int32Array, key: number): number {
  let lo = 0;
  let hi = arr.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const v = arr[mid]!;
    if (v < key) lo = mid + 1;
    else if (v > key) hi = mid - 1;
    else return mid;
  }
  return -(lo + 1);
}

function binarySearchStr(arr: readonly string[], key: string): number {
  let lo = 0;
  let hi = arr.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const v = arr[mid]!;
    if (v < key) lo = mid + 1;
    else if (v > key) hi = mid - 1;
    else return mid;
  }
  return -(lo + 1);
}

/**
 * Read-only random-access reader of a `.wa2ai` pack (port of `OfflineAiPack`). Indices live in
 * memory; entry blocks are read lazily through [PackByteSource] and kept in a small LRU.
 */
export class OfflineAiPack {
  static readonly MAGIC = 'WA2AIPK1';
  static readonly FORMAT_VERSION = 1;
  static readonly ENTRIES_PER_BLOCK = 64;
  static readonly BLOCK_CACHE = 4;
  /** Upper bound of one decompressed block (real packs use ~64 entries ≈ tens of KiB). */
  static readonly MAX_BLOCK_RAW_BYTES = 16 * 1024 * 1024;
  static readonly MODEL_PREFIX = 'offline-pack:';
  /** Fixed release asset name. */
  static readonly FILE_NAME = 'wa2-ai-pack-v1.wa2ai';

  private closed = false;
  private readonly blockCache = new Map<number, DecodedBlock>();

  private constructor(
    private readonly src: PackByteSource,
    readonly meta: AiPackMeta,
    private readonly sceneNames: readonly string[],
    private readonly sceneTokens: readonly Int32Array[],
    private readonly sceneEntries: readonly Int32Array[],
    private readonly hashes: BigInt64Array,
    private readonly hashEntries: Int32Array,
    private readonly entryHash: BigInt64Array,
    private readonly blockOffset: readonly number[],
    private readonly blockComp: Int32Array,
    private readonly blockRaw: Int32Array,
    private readonly entriesPerBlock: number,
  ) {}

  get entryCount(): number {
    return this.entryHash.length;
  }

  get occurrenceCount(): number {
    return this.sceneTokens.reduce((a, t) => a + t.length, 0);
  }

  get isClosed(): boolean {
    return this.closed;
  }

  /** Model label stamped on re-hydrated explanations. */
  get modelLabel(): string {
    return `${OfflineAiPack.MODEL_PREFIX}${this.meta.packVersion}/${this.meta.model}`;
  }

  get stats(): AiPackStats {
    return {
      packVersion: this.meta.packVersion,
      sceneCount: this.sceneNames.length,
      occurrenceCount: this.occurrenceCount,
      entryCount: this.entryCount,
      fileBytes: this.src.size,
      model: this.meta.model,
      createdAt: this.meta.createdAt,
    };
  }

  get scenes(): readonly string[] {
    return this.sceneNames.slice();
  }

  private tokenEntry(scene: string | null | undefined, token: number | null | undefined): number {
    if (scene == null || token == null) return -1;
    const si = binarySearchStr(this.sceneNames, scene.toUpperCase());
    if (si < 0) return -1;
    const ti = binarySearchInt(this.sceneTokens[si]!, token);
    return ti >= 0 ? this.sceneEntries[si]![ti]! : -1;
  }

  private hashEntry(h: bigint): number {
    const k = binarySearchBig(this.hashes, h);
    return k >= 0 ? this.hashEntries[k]! : -1;
  }

  /** Primary `(scene, token)` index when built for exactly [sentence], else the hash index; -1 when absent. */
  entryIndexFor(scene: string | null | undefined, token: number | null | undefined, sentence: string): number {
    if (this.closed || sentence.length === 0) return -1;
    const h = OfflineAiPack.hash64(sentence);
    const t = this.tokenEntry(scene, token);
    if (t >= 0 && this.entryHash[t] === h) return t;
    return this.hashEntry(h);
  }

  contains(scene: string | null | undefined, token: number | null | undefined, sentence: string): boolean {
    return this.entryIndexFor(scene, token, sentence) >= 0;
  }

  private decodeBlock(bi: number, comp: Uint8Array): DecodedBlock {
    const raw = PackCodec.inflate(comp, this.blockRaw[bi]!);
    let p = 0;
    const varint = () => {
      let shift = 0;
      let r = 0;
      for (;;) {
        const x = raw[p++];
        if (x === undefined) throw new Error('truncated block');
        r |= (x & 0x7f) << shift;
        if ((x & 0x80) === 0) return r;
        shift += 7;
      }
    };
    const n = varint();
    const lengths = Int32Array.from({ length: n }, () => varint());
    const offsets = new Int32Array(n);
    let off = p;
    for (let j = 0; j < n; j++) {
      offsets[j] = off;
      off += lengths[j]!;
    }
    if (off > raw.length) throw new Error(`block ${bi} overflows`);
    return { raw, offsets, lengths };
  }

  private remember(bi: number, b: DecodedBlock): void {
    this.blockCache.delete(bi);
    this.blockCache.set(bi, b);
    while (this.blockCache.size > OfflineAiPack.BLOCK_CACHE) this.blockCache.delete(this.blockCache.keys().next().value!);
  }

  private cached(bi: number): DecodedBlock | null {
    const b = this.blockCache.get(bi);
    if (!b) return null;
    this.remember(bi, b);
    return b;
  }

  private entryFrom(block: DecodedBlock, idx: number, bi: number): PackEntry | null {
    const k = idx - bi * this.entriesPerBlock;
    if (k < 0 || k >= block.offsets.length) return null;
    try {
      return PackCodec.decode(block.raw, block.offsets[k]!, block.lengths[k]!);
    } catch {
      return null;
    }
  }

  /** Decoded entry [idx] (async block read), or null when out of range / closed / corrupt. */
  async entry(idx: number): Promise<PackEntry | null> {
    if (this.closed || idx < 0 || idx >= this.entryHash.length) return null;
    const bi = Math.trunc(idx / this.entriesPerBlock);
    let block = this.cached(bi);
    if (!block) {
      if (bi >= this.blockOffset.length) return null;
      try {
        block = this.decodeBlock(bi, await this.src.read(this.blockOffset[bi]!, this.blockComp[bi]!));
      } catch {
        return null;
      }
      if (this.closed) return null;
      this.remember(bi, block);
    }
    return this.entryFrom(block, idx, bi);
  }

  /** Synchronous variant: works for cached blocks or sources with `readSync`; null otherwise. */
  entrySync(idx: number): PackEntry | null {
    if (this.closed || idx < 0 || idx >= this.entryHash.length) return null;
    const bi = Math.trunc(idx / this.entriesPerBlock);
    let block = this.cached(bi);
    if (!block) {
      if (!this.src.readSync || bi >= this.blockOffset.length) return null;
      try {
        block = this.decodeBlock(bi, this.src.readSync(this.blockOffset[bi]!, this.blockComp[bi]!));
      } catch {
        return null;
      }
      this.remember(bi, block);
    }
    return this.entryFrom(block, idx, bi);
  }

  /** Full breakdown of the line re-hydrated over [req] (`fromCache = true`), or null when not covered. */
  async lookup(scene: string | null | undefined, token: number | null | undefined, req: ExplainRequest): Promise<SentenceExplanation | null> {
    const idx = this.entryIndexFor(scene, token, req.sentence);
    if (idx < 0) return null;
    const e = await this.entry(idx);
    if (!e) return null;
    return PackEntries.toExplanation(e, req, this.idFor(req), this.modelLabel, this.meta.promptVersion, this.meta.createdAt);
  }

  /** Stable explanation id (follow-up thread key), distinct from online cache keys. */
  idFor(req: ExplainRequest): string {
    return ExplainCache.keyOf(req, this.modelLabel);
  }

  /** Every decoded raw block (tests / clean-room leak audits). */
  async rawBlocks(): Promise<Uint8Array[]> {
    const out: Uint8Array[] = [];
    for (let bi = 0; bi < this.blockOffset.length; bi++) out.push(PackCodec.inflate(await this.src.read(this.blockOffset[bi]!, this.blockComp[bi]!), this.blockRaw[bi]!));
    return out;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.blockCache.clear();
  }

  // ---------------------------------------------------------------------------------------- statics

  /** First 8 bytes (big-endian, signed) of SHA-256 over the UTF-8 sentence. */
  static hash64(s: string): bigint {
    const d = sha256(utf8Encode(s));
    let v = 0n;
    for (let k = 0; k < 8; k++) v = (v << 8n) | BigInt(d[k]!);
    return BigInt.asIntN(64, v);
  }

  /** First 4 bytes of SHA-256 (never 0, which means "unscoped"). */
  static hash32(s: string): number {
    const d = sha256(utf8Encode(s));
    const v = ((d[0]! << 24) | (d[1]! << 16) | (d[2]! << 8) | d[3]!) | 0;
    return v === 0 ? 1 : v;
  }

  static noteScopeHash(cn: string): number {
    return OfflineAiPack.hash32(OfflineAiPack.cnKey(cn));
  }

  /** Whitespace-insensitive CK-GAL comparison key. */
  static cnKey(cn: string): string {
    let s = '';
    for (const ch of cn) if (!(isKtWhitespace(ch) || ch === '\u3000')) s += ch;
    return s;
  }

  static isPackExplanation(expl: SentenceExplanation | null | undefined): boolean {
    return expl?.model?.startsWith(OfflineAiPack.MODEL_PREFIX) === true;
  }

  private static async readHeader(src: PackByteSource): Promise<[AiPackMeta, number]> {
    if (src.size < 24) throw new Error(Wa2I18n.s.errPackTooSmall);
    const head = await src.read(0, 16);
    let magic = '';
    for (let k = 0; k < 8; k++) magic += String.fromCharCode(head[k]!);
    if (magic !== OfflineAiPack.MAGIC) throw new Error(Wa2I18n.s.errPackBadMagic);
    const dv = new DataView(head.buffer, head.byteOffset, head.byteLength);
    const version = dv.getInt32(8);
    if (version !== OfflineAiPack.FORMAT_VERSION) throw new Error(Wa2I18n.s.errPackUnsupportedVersion(version));
    const metaLen = dv.getInt32(12);
    if (!(metaLen >= 2 && metaLen <= 1 << 20 && 16 + metaLen <= src.size)) throw new Error(Wa2I18n.s.errPackBadMeta);
    const meta = parseMeta(utf8Decode(await src.read(16, metaLen)));
    return [meta, 16 + metaLen];
  }

  /** Reads only the JSON header (cheap structural probe); throws on a malformed file. */
  static async readMeta(src: PackByteSource): Promise<AiPackMeta> {
    return (await OfflineAiPack.readHeader(src))[0];
  }

  /** Opens and structurally validates a pack; throws when corrupt. */
  static async open(src: PackByteSource): Promise<OfflineAiPack> {
    const [meta, idxPos] = await OfflineAiPack.readHeader(src);
    const lens = await src.read(idxPos, 8);
    const ldv = new DataView(lens.buffer, lens.byteOffset, lens.byteLength);
    const rawLen = ldv.getInt32(0);
    const compLen = ldv.getInt32(4);
    if (!(rawLen >= 4 && rawLen <= 256 << 20 && compLen >= 1 && compLen <= 256 << 20 && idxPos + 8 + compLen <= src.size)) throw new Error(Wa2I18n.s.errPackBadIndex);
    const raw = PackCodec.inflate(await src.read(idxPos + 8, compLen), rawLen);
    const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    const p = { i: 0 };
    const readInt = () => {
      if (p.i + 4 > raw.length) throw new Error('EOF');
      const v = dv.getInt32(p.i);
      p.i += 4;
      return v;
    };
    const readLong = () => {
      if (p.i + 8 > raw.length) throw new Error('EOF');
      const v = dv.getBigInt64(p.i);
      p.i += 8;
      return v;
    };
    const sceneCount = readInt();
    if (!(sceneCount >= 0 && sceneCount <= 100_000)) throw new Error('bad scene count');
    const names: string[] = [];
    const toks: Int32Array[] = [];
    const ents: Int32Array[] = [];
    for (let s = 0; s < sceneCount; s++) {
      names.push(readUTF(raw, p));
      const n = readInt();
      if (!(n >= 0 && n <= 10_000_000)) throw new Error('bad token count');
      toks.push(Int32Array.from({ length: n }, () => readInt()));
      ents.push(Int32Array.from({ length: n }, () => readInt()));
    }
    const hc = readInt();
    if (!(hc >= 0 && hc <= 10_000_000)) throw new Error('bad hash count');
    const hs = new BigInt64Array(hc);
    for (let k = 0; k < hc; k++) hs[k] = readLong();
    const he = Int32Array.from({ length: hc }, () => readInt());
    const bc = readInt();
    const per = readInt();
    if (!(bc >= 0 && bc <= 1_000_000 && per >= 1 && per <= 4096)) throw new Error('bad block table');
    const dataBase = idxPos + 8 + compLen;
    const bo: number[] = [];
    const bcl = new Int32Array(bc);
    const brl = new Int32Array(bc);
    for (let b = 0; b < bc; b++) {
      bo.push(dataBase + Number(readLong()));
      bcl[b] = readInt();
      brl[b] = readInt();
      if (!(bo[b]! >= 0 && bcl[b]! >= 0 && bo[b]! + bcl[b]! <= src.size)) throw new Error(Wa2I18n.s.errPackBlockOutOfBounds(b));
      // Bound the per-block inflate buffer (local `.wa2ai` imports are untrusted input).
      if (!(brl[b]! >= 0 && brl[b]! <= OfflineAiPack.MAX_BLOCK_RAW_BYTES)) throw new Error(Wa2I18n.s.errPackBlockTooLarge);
    }
    const entryCount = hc;
    if (entryCount > bc * per) throw new Error('entry count exceeds blocks');
    const eh = new BigInt64Array(entryCount);
    for (let k = 0; k < hc; k++) {
      if (!(he[k]! >= 0 && he[k]! < entryCount)) throw new Error('bad hash entry');
      if (k > 0 && !(hs[k]! > hs[k - 1]!)) throw new Error('hash index not sorted');
      eh[he[k]!] = hs[k]!;
    }
    for (let s = 1; s < sceneCount; s++) if (!(names[s]! > names[s - 1]!)) throw new Error('scene index not sorted');
    for (let s = 0; s < sceneCount; s++) {
      const t = toks[s]!;
      for (let j = 1; j < t.length; j++) if (!(t[j]! > t[j - 1]!)) throw new Error('token index not sorted');
      if (!ents[s]!.every((e) => e >= 0 && e < entryCount)) throw new Error('bad token entry');
    }
    return new OfflineAiPack(src, meta, names, toks, ents, hs, he, eh, bo, bcl, brl, per);
  }
}

export type { RubyToken, CharSpan };
