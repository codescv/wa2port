import type { CharSpan, ExplainRequest, RubyToken, SentenceExplanation } from './ai-model.js';
import { JLPT_LEVELS, RegisterTags } from './ai-model.js';
import { ExplainJsonCodec, type ExplanationMeta, type RawChunk, type RawExplanation, type RawGrammar, type RawRubyUnit, type RawSpokenEvolution, type RawVocab } from './explain-json-codec.js';
import { JapaneseText } from './japanese-text.js';
import { OfflineAiPack, PackCodec, PackEntries, READING_SURFACE, type PackEntry } from './offline-ai-pack.js';
import { JpSentence, type ScriptRuby } from './sentence-text.js';
import { SpanAlign } from './span-align.js';
import { PROMPT_VERSION, formatContextLine } from './wa2-explain-prompts.js';
import type { Wa2Assets } from '../archive/wa2-assets.js';
import type { FuncSpec } from '../script/function-table.js';
import { LscrProgram } from '../script/lscr-program.js';
import { ScenarioStore } from '../script/scenario-store.js';
import { BilingualTextDecoder, splitLines } from '../text/bilingual-text.js';
import { J, JsonArray, JsonObject, JsonPrimitive, intOrNull, parseJson, type JsonElement } from '../util/json.js';
import { isBlank, kotlinTrim, pad, toDoubleOrNull } from '../util/kt.js';

/*
 * Offline AI pack corpus pipeline (Method 3A; port of `AiPackCorpus.kt`): static extraction of
 * every playable line from the `.bnr` programs, dedup into generation units, the compact JSONL
 * schema parser and the strict per-item validator. (The authoring CLI itself is not ported.)
 */

/** One playable line: `SetMessage*(text, lineNo, …)` in [scene] with text token [token]. */
export interface CorpusOccurrence {
  readonly scene: string;
  readonly token: number;
  readonly order: number;
  readonly lineNo: number;
  readonly speakerToken: number;
  readonly speakerJp: string | null;
  readonly speakerCn: string | null;
  readonly jp: string;
  readonly cn: string | null;
  readonly scriptRuby: readonly ScriptRuby[];
  readonly context: readonly string[];
}

export function occurrenceRequest(o: CorpusOccurrence): ExplainRequest {
  return { sentence: o.jp, contextBefore: o.context, speakerJp: o.speakerJp, speakerCn: o.speakerCn, officialCnTranslation: o.cn, scriptRuby: o.scriptRuby };
}

/** One generation unit = one distinct plain Japanese sentence. */
export interface CorpusUnit {
  readonly id: string;
  readonly jp: string;
  readonly cn: string | null;
  readonly speakerJp: string | null;
  readonly scriptRuby: readonly ScriptRuby[];
  readonly context: readonly string[];
  readonly occurrences: number;
  readonly cnVariants: number;
  readonly lexical: boolean;
}

export interface CorpusAudit {
  readonly scenes: number;
  readonly tokens: number;
  readonly messageCalls: number;
  readonly nonLiteralMessageCalls: number;
  readonly messageTokens: number;
  readonly speakerOnlyTokens: number;
  readonly choiceTokens: number;
  readonly otherTextTokens: number;
  readonly unreferencedJapaneseTokens: ReadonlyArray<readonly [string, number]>;
  readonly otherJapaneseTokens: readonly string[];
}

export class CorpusExtraction {
  constructor(
    readonly occurrences: readonly CorpusOccurrence[],
    readonly audit: CorpusAudit,
  ) {}

  /** Distinct-sentence units, ids `u00000…` in first-appearance (story) order. */
  units(): CorpusUnit[] {
    const groups = new Map<string, CorpusOccurrence[]>();
    for (const o of this.occurrences) {
      let l = groups.get(o.jp);
      if (!l) {
        l = [];
        groups.set(o.jp, l);
      }
      l.push(o);
    }
    let n = 0;
    return [...groups].map(([jp, occ]) => {
      const key = (o: CorpusOccurrence) => OfflineAiPack.cnKey(o.cn ?? '');
      const counts = new Map<string, number>();
      for (const o of occ) counts.set(key(o), (counts.get(key(o)) ?? 0) + 1);
      const best = [...counts.entries()].sort((a, b) => b[1] - a[1] || occ.findIndex((o) => key(o) === a[0]) - occ.findIndex((o) => key(o) === b[0]))[0]![0];
      const canon = occ.find((o) => key(o) === best)!;
      return {
        id: `u${pad(n++, 5)}`,
        jp,
        cn: canon.cn,
        speakerJp: canon.speakerJp,
        scriptRuby: canon.scriptRuby,
        context: canon.context,
        occurrences: occ.length,
        cnVariants: counts.size,
        lexical: AiPackCorpus.isLexical(jp),
      };
    });
  }
}

const UNKNOWN = -1;
const INT_LIT = -2;

interface SceneScan {
  readonly messages: Array<[number, number, number]>;
  calls: number;
  nonLiteral: number;
  readonly speakerTokens: Set<number>;
  readonly choiceTokens: Set<number>;
  readonly otherTokens: Set<number>;
}

function scan(words: Int32Array, headerBytes: number, functions: ReadonlyMap<number, FuncSpec>): SceneScan {
  const r: SceneScan = { messages: [], calls: 0, nonLiteral: 0, speakerTokens: new Set(), choiceTokens: new Set(), otherTokens: new Set() };
  const stack: number[] = [];
  let speaker = -1;
  let i = Math.trunc(headerBytes / 4);
  const pop = () => (stack.length === 0 ? UNKNOWN : stack.pop()!);
  const at = (k: number, d: number) => (k >= 0 && k < words.length ? words[k]! : d);
  while (i < words.length) {
    switch (words[i]) {
      case 5:
        stack.push(INT_LIT);
        i += 3;
        break;
      case 3:
        stack.push(Math.max(at(i + 1, 0), 0));
        i += 2;
        break;
      case 1:
      case 2:
        stack.push(UNKNOWN);
        i += 2;
        break;
      case 6: {
        const op = at(i + 1, 30);
        if (op === 30) stack.length = 0;
        else if (op === 23 || op === 24 || op === 25 || op === 26) {
          pop();
          stack.push(UNKNOWN);
        } else {
          pop();
          pop();
          stack.push(UNKNOWN);
        }
        i += 2;
        break;
      }
      case 4: {
        const op = at(i + 1, -1);
        const spec = functions.get(op);
        const argc = spec?.argc ?? stack.length;
        const take = Math.min(argc, stack.length);
        const args = stack.slice(stack.length - take);
        stack.length -= take;
        const a0 = args[0] ?? UNKNOWN;
        if (AiPackCorpus.MESSAGE_OPS.has(op)) {
          r.calls++;
          if (a0 >= 0) r.messages.push([a0, -1, speaker]);
          else r.nonLiteral++;
        } else if (AiPackCorpus.SPEAKER_OPS.has(op)) {
          speaker = a0 >= 0 ? a0 : -1;
          if (a0 >= 0) r.speakerTokens.add(a0);
        } else if (op === AiPackCorpus.WINDOW_RESET_OP) speaker = -1;
        else if (op === AiPackCorpus.CHOICE_OP) {
          if (a0 >= 0) r.choiceTokens.add(a0);
        } else for (const a of args) if (a >= 0) r.otherTokens.add(a);
        stack.push(UNKNOWN);
        i += 2;
        break;
      }
      case 0: {
        const sub = at(i + 1, -1);
        if (sub === 13 || sub === 14 || sub === 15 || sub === 16) pop();
        else stack.length = 0;
        i += LscrProgram.controlLength(words, i);
        break;
      }
      default:
        i += 1;
    }
  }
  return r;
}

const jsonStr = (e: JsonElement | undefined): string | null => (e instanceof JsonPrimitive && !e.isNull ? e.content : null);
const sOrEmpty = (e: JsonElement | undefined) => jsonStr(e) ?? '';
const blankToNull = (e: JsonElement | undefined) => {
  const s = jsonStr(e);
  if (s === null) return null;
  const t = kotlinTrim(s);
  return t.length > 0 ? t : null;
};
const jlptOf = (e: JsonElement | undefined) => {
  const v = blankToNull(e)?.toUpperCase() ?? null;
  return v !== null && JLPT_LEVELS.includes(v) ? v : null;
};
const floatOf = (e: JsonElement | undefined): number | null => {
  const s = jsonStr(e);
  const d = s === null ? null : toDoubleOrNull(s);
  return d === null ? null : Math.fround(d);
};
const item = (a: JsonArray, i: number): JsonElement | undefined => a.items[i];

function parseRubyList(el: JsonElement | undefined): RawRubyUnit[] {
  if (!(el instanceof JsonArray)) return [];
  const out: RawRubyUnit[] = [];
  for (const e of el.items) {
    let r: RawRubyUnit | null = null;
    if (e instanceof JsonArray) r = { base: sOrEmpty(item(e, 0)), ruby: blankToNull(item(e, 1)) };
    else if (e instanceof JsonObject) r = { base: sOrEmpty(e.get('base') ?? e.get('b')), ruby: blankToNull(e.get('ruby') ?? e.get('r')) };
    else if (e instanceof JsonPrimitive && !e.isNull) {
      const t = e.content;
      const bar = t.indexOf('|');
      r = bar > 0 ? { base: t.substring(0, bar), ruby: isBlank(t.substring(bar + 1)) ? null : t.substring(bar + 1) } : { base: t, ruby: null };
    }
    if (r && r.base.length > 0) out.push(r);
  }
  return out;
}

function parseVocab(el: JsonElement): RawVocab | null {
  if (el instanceof JsonArray) {
    const surface = sOrEmpty(item(el, 0));
    const lemma = sOrEmpty(item(el, 1));
    return {
      surface,
      lemma: isBlank(lemma) ? surface : lemma,
      lemmaReading: sOrEmpty(item(el, 2)),
      lemmaRuby: [],
      partOfSpeech: ExplainJsonCodec.normPartOfSpeech(jsonStr(item(el, 3))),
      meaning: sOrEmpty(item(el, 4)),
      conjugation: blankToNull(item(el, 5)),
      jlpt: jlptOf(item(el, 6)),
      pitchAccent: null,
      notes: blankToNull(item(el, 7)),
    };
  }
  if (el instanceof JsonObject) {
    const surface = sOrEmpty(el.get('surface'));
    const lemma = sOrEmpty(el.get('lemma'));
    return {
      surface,
      lemma: isBlank(lemma) ? surface : lemma,
      lemmaReading: sOrEmpty(el.get('lemmaReading') ?? el.get('reading')),
      lemmaRuby: [],
      partOfSpeech: ExplainJsonCodec.normPartOfSpeech(jsonStr(el.get('partOfSpeech') ?? el.get('pos'))),
      meaning: sOrEmpty(el.get('meaning')),
      conjugation: blankToNull(el.get('conjugation')),
      jlpt: jlptOf(el.get('jlpt')),
      pitchAccent: floatOf(el.get('pitchAccent')),
      notes: blankToNull(el.get('notes')),
    };
  }
  return null;
}

function parseEvo(el: JsonElement | undefined): [string | null, RawSpokenEvolution | null] {
  if (el instanceof JsonArray) {
    const tb = blankToNull(item(el, 0));
    const kind = sOrEmpty(item(el, 1));
    const der = sOrEmpty(item(el, 2));
    return [tb, isBlank(kind) && isBlank(der) ? null : { kind, derivation: der, formality: floatOf(item(el, 3)) }];
  }
  if (el instanceof JsonObject) {
    const tb = blankToNull(el.get('textbookForm'));
    const kind = sOrEmpty(el.get('kind'));
    const der = sOrEmpty(el.get('derivation'));
    return [tb, isBlank(kind) && isBlank(der) ? null : { kind, derivation: der, formality: floatOf(el.get('formality')) }];
  }
  return [null, null];
}

function parseChunk(el: JsonElement): RawChunk | null {
  if (el instanceof JsonArray) {
    const surface = sOrEmpty(item(el, 0));
    const [tb, evo] = parseEvo(item(el, 2));
    const vocabEl = item(el, 5);
    return {
      surface,
      reading: sOrEmpty(item(el, 1)),
      textbookForm: tb ?? surface,
      spokenEvolution: evo,
      role: sOrEmpty(item(el, 3)),
      meaning: sOrEmpty(item(el, 4)),
      nuance: blankToNull(item(el, 6)),
      vocab: vocabEl instanceof JsonArray ? vocabEl.items.map(parseVocab).filter((v): v is RawVocab => v !== null) : [],
    };
  }
  if (el instanceof JsonObject) {
    const surface = sOrEmpty(el.get('surface'));
    const [tbEvo, evo] = parseEvo(el.get('spokenEvolution') ?? el.get('evo'));
    const vocabEl = el.get('vocab');
    return {
      surface,
      reading: sOrEmpty(el.get('reading')),
      textbookForm: blankToNull(el.get('textbookForm')) ?? tbEvo ?? surface,
      spokenEvolution: evo,
      role: sOrEmpty(el.get('role')),
      meaning: sOrEmpty(el.get('meaning')),
      nuance: blankToNull(el.get('nuance')),
      vocab: vocabEl instanceof JsonArray ? vocabEl.items.map(parseVocab).filter((v): v is RawVocab => v !== null) : [],
    };
  }
  return null;
}

function parseGrammar(el: JsonElement): RawGrammar | null {
  if (el instanceof JsonArray) {
    const s = item(el, 1);
    const surfaces = s instanceof JsonArray ? s.items.map(jsonStr).filter((x): x is string => x !== null) : s instanceof JsonPrimitive && !s.isNull ? [s.content] : [];
    return { pattern: sOrEmpty(item(el, 0)), chunkSurfaces: surfaces, explanation: sOrEmpty(item(el, 2)), jlpt: jlptOf(item(el, 3)) };
  }
  if (el instanceof JsonObject) {
    const cs = el.get('chunkSurfaces');
    return {
      pattern: sOrEmpty(el.get('pattern')),
      chunkSurfaces: cs instanceof JsonArray ? cs.items.map(jsonStr).filter((x): x is string => x !== null) : [],
      explanation: sOrEmpty(el.get('explanation') ?? el.get('expl')),
      jlpt: jlptOf(el.get('jlpt')),
    };
  }
  return null;
}

const PLACEHOLDER = /^(todo|tbd|n\/?a|null|none|undefined|placeholder|translation|译文|翻译|中文翻译|同上|略|无|xxx+|\.+|…+|-+|\?+)$/i;
const PLACEHOLDER_INSIDE = /todo|placeholder|lorem ipsum|<[a-z_]+>|\{\{|中文翻译在此|此处填写/i;

function cpCount(s: string, pred: (cp: number) => boolean): number {
  let n = 0;
  for (const ch of s) if (pred(ch.codePointAt(0)!)) n++;
  return n;
}
const hanCount = (s: string) => cpCount(s, (c) => JapaneseText.isKanji(c) && c !== 0x3005 && c !== 0x3006);
const kanaCount = (s: string) => cpCount(s, (c) => JapaneseText.isKana(c) && c !== 0x30fc);

function isPlaceholder(s: string | null): boolean {
  if (s === null) return false;
  const t = kotlinTrim(s);
  return t.length === 0 || PLACEHOLDER.test(t) || PLACEHOLDER_INSIDE.test(t);
}

function proseFields(raw: RawExplanation): Array<[string, string]> {
  const out: Array<[string, string]> = [['tr', raw.translation]];
  if (raw.literalTranslation !== null) out.push(['lt', raw.literalTranslation]);
  if (raw.officialTranslationNote !== null) out.push(['nt', raw.officialTranslationNote]);
  if (raw.tone !== null) out.push(['tn', raw.tone]);
  raw.chunks.forEach((c, ci) => {
    out.push([`ch[${ci}].role`, c.role], [`ch[${ci}].meaning`, c.meaning]);
    if (c.nuance !== null) out.push([`ch[${ci}].nuance`, c.nuance]);
    if (c.textbookForm !== c.surface) out.push([`ch[${ci}].textbookForm`, c.textbookForm]);
    if (c.spokenEvolution) out.push([`ch[${ci}].evo`, `${c.spokenEvolution.kind} ${c.spokenEvolution.derivation}`]);
    c.vocab.forEach((v, vi) => {
      out.push([`ch[${ci}].v[${vi}].meaning`, v.meaning]);
      if (v.notes !== null) out.push([`ch[${ci}].v[${vi}].notes`, v.notes]);
      if (v.conjugation !== null) out.push([`ch[${ci}].v[${vi}].conj`, v.conjugation]);
    });
  });
  raw.grammar.forEach((g, gi) => out.push([`gr[${gi}].pattern`, g.pattern], [`gr[${gi}].expl`, g.explanation]));
  return out;
}

const rubyKey = (t: readonly RubyToken[]) =>
  JSON.stringify(t.filter((x) => x.ruby !== null).map((x) => [x.span.start, x.span.end, x.ruby]));
const spanEq = (a: CharSpan, b: CharSpan) => a.start === b.start && a.end === b.end;

export interface ItemResult {
  readonly id: string;
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
  readonly entry: PackEntry | null;
  readonly explanation: SentenceExplanation | null;
}

export const AiPackCorpus = {
  CONTEXT_LINES: 2,
  CONTEXT_MAX_CHARS: 80,
  MESSAGE_OPS: new Set([130, 131, 133]) as ReadonlySet<number>,
  SPEAKER_OPS: new Set([144, 223, 145, 224]) as ReadonlySet<number>,
  WINDOW_RESET_OP: 143,
  CHOICE_OP: 208,
  MIN_LEAK_LEN: 12,
  MIN_CHUNK_COVERAGE: Math.fround(0.85),

  /** A line with at least one letter / digit (kana, kanji, Latin…). */
  isLexical(s: string): boolean {
    for (const ch of s) {
      const cp = ch.codePointAt(0)!;
      if (/[\p{L}\p{Nd}]/u.test(ch) || JapaneseText.isKanji(cp)) return true;
    }
    return false;
  },

  /** Extracts every playable dialogue / narration line of every scene. */
  extract(assets: Wa2Assets, decoder: BilingualTextDecoder = new BilingualTextDecoder()): CorpusExtraction {
    const store = new ScenarioStore(assets);
    const out: CorpusOccurrence[] = [];
    let tokens = 0;
    let calls = 0;
    let nonLiteral = 0;
    let speakerOnly = 0;
    let choice = 0;
    let other = 0;
    const unreferenced: Array<[string, number]> = [];
    const otherJp: string[] = [];
    let order = 0;
    const hasJapanese = (t: string) => cpCount(t, (c) => JapaneseText.isKanji(c) || JapaneseText.isKana(c)) > 0;
    for (const name of store.sceneNames) {
      const sc = store.scene(name);
      if (!sc) continue;
      const s = scan(sc.program.words, sc.program.headerBytes, store.functions);
      calls += s.calls;
      nonLiteral += s.nonLiteral;
      tokens += sc.jp.size;
      const seen = new Set<number>();
      const msgTokens = new Set(s.messages.map((m) => m[0]));
      speakerOnly += [...s.speakerTokens].filter((t) => !msgTokens.has(t)).length;
      choice += s.choiceTokens.size;
      other += [...s.otherTokens].filter((t) => !msgTokens.has(t) && !s.speakerTokens.has(t) && !s.choiceTokens.has(t)).length;
      const history: string[] = [];
      for (const m of s.messages) {
        const tok = m[0];
        if (seen.has(tok)) continue;
        seen.add(tok);
        const sentence = JpSentence.fromRich(sc.jp.rich(tok), decoder);
        if (isBlank(sentence.text)) continue;
        const spTok = m[2];
        const spJp = spTok >= 0 ? JpSentence.speaker(sc.jp.rich(spTok), decoder, 'JP') : null;
        const spCn = spTok >= 0 && sc.cn ? JpSentence.speaker(sc.cn.rich(spTok), decoder, 'CN') : null;
        out.push({
          scene: name,
          token: tok,
          order: order++,
          lineNo: m[1],
          speakerToken: spTok,
          speakerJp: spJp,
          speakerCn: spCn,
          jp: sentence.text,
          cn: JpSentence.officialCn(sc.cn?.rich(tok) ?? null, decoder),
          scriptRuby: sentence.scriptRuby,
          context: history.slice(-AiPackCorpus.CONTEXT_LINES),
        });
        history.push(formatContextLine(spJp, sentence.text).slice(0, AiPackCorpus.CONTEXT_MAX_CHARS));
      }
      for (const t of [...s.otherTokens].sort((a, b) => a - b)) {
        if (msgTokens.has(t) || s.speakerTokens.has(t) || s.choiceTokens.has(t)) continue;
        const text = decoder.toPlain(sc.jp.rich(t), 'JP');
        if (hasJapanese(text)) otherJp.push(`${name}\t${t}\t${text}`);
      }
      for (let t = 0; t < sc.jp.size; t++) {
        if (msgTokens.has(t) || s.speakerTokens.has(t) || s.choiceTokens.has(t) || s.otherTokens.has(t)) continue;
        if (hasJapanese(decoder.toPlain(sc.jp.rich(t), 'JP'))) unreferenced.push([name, t]);
      }
    }
    return new CorpusExtraction(out, {
      scenes: store.sceneNames.length,
      tokens,
      messageCalls: calls,
      nonLiteralMessageCalls: nonLiteral,
      messageTokens: out.length,
      speakerOnlyTokens: speakerOnly,
      choiceTokens: choice,
      otherTextTokens: other,
      unreferencedJapaneseTokens: unreferenced,
      otherJapaneseTokens: otherJp,
    });
  },

  scriptRubyJson(list: readonly ScriptRuby[]): JsonArray {
    return J.arr(list.map((r) => J.arr([J.int(r.span.start), J.int(r.span.end), J.str(r.reading)])));
  },

  parseScriptRuby(el: JsonElement | undefined): ScriptRuby[] {
    if (!(el instanceof JsonArray)) return [];
    const out: ScriptRuby[] = [];
    for (const e of el.items) {
      if (!(e instanceof JsonArray)) continue;
      const s = intOrNull(item(e, 0) instanceof JsonPrimitive ? item(e, 0) : undefined);
      const t = intOrNull(item(e, 1) instanceof JsonPrimitive ? item(e, 1) : undefined);
      const rd = jsonStr(item(e, 2));
      if (s === null || t === null || rd === null) continue;
      out.push({ span: { start: s, end: t }, reading: rd });
    }
    return out;
  },

  /** `unique.jsonl` / batch line of [u] (the generator input). */
  unitJson(u: CorpusUnit): JsonObject {
    const e: Array<[string, JsonElement]> = [['i', J.str(u.id)], ['jp', J.str(u.jp)]];
    if (u.speakerJp !== null) e.push(['sp', J.str(u.speakerJp)]);
    if (u.cn !== null) e.push(['cn', J.str(u.cn)]);
    if (u.cnVariants > 1) e.push(['cnv', J.int(u.cnVariants)]);
    if (u.context.length > 0) e.push(['ctx', J.arr(u.context.map((c) => J.str(c)))]);
    if (u.scriptRuby.length > 0) e.push(['srb', AiPackCorpus.scriptRubyJson(u.scriptRuby)]);
    e.push(['n', J.int(u.occurrences)]);
    if (!u.lexical) e.push(['auto', J.bool(true)]);
    return J.obj(e);
  },

  parseUnit(o: JsonObject): CorpusUnit {
    const id = jsonStr(o.get('i'));
    if (id === null) throw new Error('unit without i');
    const jp = jsonStr(o.get('jp'));
    if (jp === null) throw new Error('unit without jp');
    const ctx = o.get('ctx');
    const n = o.get('n');
    const cnv = o.get('cnv');
    return {
      id,
      jp,
      cn: jsonStr(o.get('cn')),
      speakerJp: jsonStr(o.get('sp')),
      scriptRuby: AiPackCorpus.parseScriptRuby(o.get('srb')),
      context: ctx instanceof JsonArray ? ctx.items.map(jsonStr).filter((x): x is string => x !== null) : [],
      occurrences: intOrNull(n instanceof JsonPrimitive ? n : undefined) ?? 1,
      cnVariants: intOrNull(cnv instanceof JsonPrimitive ? cnv : undefined) ?? 1,
      lexical: jsonStr(o.get('auto')) !== 'true',
    };
  },

  unitRequest(u: CorpusUnit): ExplainRequest {
    return { sentence: u.jp, contextBefore: u.context, speakerJp: u.speakerJp, officialCnTranslation: u.cn, scriptRuby: u.scriptRuby };
  },

  /** Parses one generator output: compact schema (`i,tr,lt,nt,rg,tn,rb,ch,gr`) or the full schema. */
  parseOutput(o: JsonObject): RawExplanation {
    if (o.has('translation')) return ExplainJsonCodec.parseRawExplanation(o);
    const ch = o.get('ch');
    const gr = o.get('gr');
    return {
      translation: kotlinTrim(sOrEmpty(o.get('tr'))),
      literalTranslation: blankToNull(o.get('lt')),
      officialTranslationNote: blankToNull(o.get('nt')),
      register: RegisterTags.parse(jsonStr(o.get('rg'))),
      tone: blankToNull(o.get('tn')),
      ruby: parseRubyList(o.get('rb')),
      chunks: ch instanceof JsonArray ? ch.items.map(parseChunk).filter((c): c is RawChunk => c !== null) : [],
      grammar: gr instanceof JsonArray ? gr.items.map(parseGrammar).filter((g): g is RawGrammar => g !== null) : [],
    };
  },

  /** Strict validation of one generator output for [unit] (clean-room + lossless pack round trip). */
  validateItem(unit: CorpusUnit, o: JsonObject, now = 0): ItemResult {
    const errors: string[] = [];
    const warnings: string[] = [];
    let raw: RawExplanation;
    try {
      raw = AiPackCorpus.parseOutput(o);
    } catch (e) {
      return { id: unit.id, errors: [`unparseable item: ${e instanceof Error ? e.message : String(e)}`], warnings: [], entry: null, explanation: null };
    }
    const jp = unit.jp;
    const tr = kotlinTrim(raw.translation);
    if (tr.length === 0) errors.push('tr is blank (Simplified Chinese translation required)');
    else if (isPlaceholder(tr)) errors.push(`tr looks like a placeholder: "${tr}"`);
    else {
      if (hanCount(tr) === 0 && kanaCount(jp) + hanCount(jp) > 0) errors.push(`tr has no Chinese characters: "${tr}"`);
      if (kanaCount(tr) > 2 && kanaCount(tr) > hanCount(tr)) errors.push(`tr looks Japanese, not Chinese: "${tr}"`);
      if (tr === jp) errors.push('tr just copies the Japanese sentence');
    }
    for (const [k, v] of proseFields(raw)) {
      if (k !== 'tr' && isPlaceholder(v) && !isBlank(v)) errors.push(`${k} looks like a placeholder: "${v}"`);
      if (jp.length >= AiPackCorpus.MIN_LEAK_LEN && v.includes(jp)) errors.push(`${k} quotes the whole Japanese line verbatim (clean-room): remove the quote`);
      const cn = unit.cn;
      if (cn !== null && cn.length >= AiPackCorpus.MIN_LEAK_LEN && v.includes(cn)) errors.push(`${k} quotes the official CK-GAL line verbatim (clean-room): paraphrase instead`);
    }
    const rg = jsonStr(o.get('rg'));
    if (o.has('rg') && raw.register === null && rg !== null && !isBlank(rg)) warnings.push(`rg "${rg}" is not a valid register (ignored)`);
    if (raw.chunks.length === 0) errors.push('ch is empty: chunks must cover the sentence');
    raw.chunks.forEach((c, ci) => {
      if (isBlank(c.surface)) errors.push(`ch[${ci}] has a blank surface`);
      if (isBlank(c.meaning)) errors.push(`ch[${ci}] "${c.surface}" has a blank meaning`);
      if (isBlank(c.role)) warnings.push(`ch[${ci}] "${c.surface}" has a blank role`);
    });
    const req = AiPackCorpus.unitRequest(unit);
    const meta: ExplanationMeta = { id: 'validate', model: 'validate', now, promptVersion: PROMPT_VERSION };
    let full: SentenceExplanation;
    try {
      full = ExplainJsonCodec.toSentenceExplanation(raw, req, meta);
    } catch (e) {
      errors.push(`assembly failed: ${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}`);
      return { id: unit.id, errors, warnings, entry: null, explanation: null };
    }
    full.chunks.forEach((c, ci) => {
      if (c.alignment === 'UNALIGNED') errors.push(`ch[${ci}] surface "${c.surface}" is not a verbatim substring of the sentence (in order)`);
    });
    const coverage = SpanAlign.coverage(jp, full.chunks.filter((c) => c.alignment !== 'UNALIGNED').map((c) => c.span));
    if (raw.chunks.length > 0 && coverage < AiPackCorpus.MIN_CHUNK_COVERAGE) {
      errors.push(
        `chunks cover only ${Math.trunc(Math.fround(coverage * 100))}% of the sentence (need ≥ ${Math.trunc(Math.fround(AiPackCorpus.MIN_CHUNK_COVERAGE * 100))}%): cover it left→right without gaps`,
      );
    }
    const unalignedVocab = full.vocab.filter((v) => v.alignment === 'UNALIGNED');
    if (unalignedVocab.length > 0) {
      const msg = `vocab not found verbatim inside its chunk: ${unalignedVocab.map((v) => `"${v.surface}"`).join(', ')}`;
      if (unalignedVocab.length >= 2 && unalignedVocab.length * 4 > full.vocab.length) errors.push(msg);
      else warnings.push(msg);
    }
    for (const v of full.vocab) {
      if (isBlank(v.meaning)) errors.push(`vocab "${v.surface}" has a blank meaning`);
      if (JapaneseText.hasKanji(v.lemma) && isBlank(v.lemmaReading)) errors.push(`vocab "${v.lemma}" needs a hiragana reading`);
    }
    full.grammar.forEach((g, gi) => {
      if (isBlank(g.pattern) || isBlank(g.explanation)) errors.push(`gr[${gi}] needs pattern and explanation`);
    });
    const missing: string[] = [];
    for (const t of full.ruby) if (t.ruby === null && JapaneseText.hasKanji(t.base)) missing.push(t.base);
    if (missing.length > 0) errors.push(`kanji without reading: ${[...new Set(missing)].map((m) => `"${m}"`).join(', ')} — add ["漢字","かな"] pairs to rb`);
    if (full.ruby.map((t) => t.base).join('') !== jp) errors.push('internal: ruby does not reproduce the sentence');
    const storageReq = { ...req, scriptRuby: [] };
    const storageExpl = ExplainJsonCodec.toSentenceExplanation(raw, storageReq, meta);
    const noteHash = unit.cnVariants > 1 && unit.cn !== null ? OfflineAiPack.noteScopeHash(unit.cn) : 0;
    const entry = PackEntries.fromExplanation(storageExpl, storageReq, noteHash);
    const decoded = PackCodec.decode(PackCodec.encode(entry));
    const back = PackEntries.toExplanation(decoded, req, 'validate', 'validate', PROMPT_VERSION, now);
    if (back === null) errors.push('internal: pack round trip failed (span bounds)');
    else {
      if (rubyKey(back.ruby) !== rubyKey(full.ruby)) errors.push('internal: ruby changed in pack round trip');
      const chunkSig = (e: SentenceExplanation) => e.chunks.map((c) => [c.span.start, c.span.end, c.surface, c.textbookForm]);
      if (JSON.stringify(chunkSig(back)) !== JSON.stringify(chunkSig(full))) errors.push('internal: chunks changed in pack round trip');
      const vocabSig = (e: SentenceExplanation) => e.vocab.map((v) => [v.span.start, v.span.end, v.surface, v.lemma, v.lemmaReading, v.meaning]);
      if (JSON.stringify(vocabSig(back)) !== JSON.stringify(vocabSig(full))) errors.push('internal: vocab changed in pack round trip');
      if (JSON.stringify(back.grammar.map((g) => g.chunkIds)) !== JSON.stringify(full.grammar.map((g) => g.chunkIds))) errors.push('internal: grammar links changed in pack round trip');
    }
    void spanEq;
    return { id: unit.id, errors, warnings, entry: errors.length === 0 ? entry : null, explanation: full };
  },

  /** Deterministic clean-room entry for a non-lexical line (punctuation only): one pause chunk. */
  silentEntry(jp: string): PackEntry {
    const q = jp.includes('？') || jp.includes('?');
    const e = jp.includes('！') || jp.includes('!');
    const dash = jp.includes('―') || jp.includes('—') || jp.includes('─');
    const tr = q && e ? '（……？！ 惊愕得说不出话）' : q ? '（……？ 带着疑惑的沉默）' : e ? '（……！ 一时语塞的惊讶）' : dash ? '（——话语中断 / 欲言又止）' : '（……沉默）';
    const meaning =
      q && e
        ? '省略号＋「？！」：惊讶又困惑到说不出话，只发出无声的反应。'
        : q
          ? '省略号＋「？」：用沉默表达疑问或不解，相当于「嗯？」「怎么了？」的无声版本。'
          : e
            ? '省略号＋「！」：被吓到或受到冲击，一时说不出话。'
            : dash
              ? '破折号「――」表示话说到一半被打断、停住，或情绪上无法继续说下去。'
              : '省略号「……」表示沉默、迟疑或无言以对，是视觉小说中常见的无声反应。';
    let startIdx = -1;
    for (let k = 0; k < jp.length; k++) if (!'「『（('.includes(jp[k]!)) {
      startIdx = k;
      break;
    }
    const start = Math.max(startIdx, 0);
    let lastIdx = -1;
    for (let k = jp.length - 1; k >= 0; k--) if (!'」』）)'.includes(jp[k]!)) {
      lastIdx = k;
      break;
    }
    const end = Math.min(Math.max(lastIdx + 1, start), jp.length);
    return {
      sentenceHash: OfflineAiPack.hash64(jp),
      sentenceLength: jp.length,
      translation: tr,
      literalTranslation: null,
      officialTranslationNote: null,
      noteCnHash: 0,
      register: null,
      tone: '无声的停顿 · 沉默',
      ruby: [],
      chunks: [
        {
          start,
          end,
          alignment: 'EXACT',
          unalignedSurface: '',
          readingMode: READING_SURFACE,
          reading: '',
          textbookDiff: '',
          spokenEvolution: null,
          role: '标点 · 无声停顿',
          meaning,
          nuance: null,
          vocab: [],
        },
      ],
      grammar: [],
    };
  },

  /** Parses a JSONL text of objects, reporting malformed lines as `[lineNo, message]`. */
  readJsonl(text: string): [JsonObject[], Array<[number, string]>] {
    const ok: JsonObject[] = [];
    const bad: Array<[number, string]> = [];
    splitLines(text).forEach((line, n) => {
      let t = kotlinTrim(line);
      if (t.length === 0 || t.startsWith('```') || t.startsWith('//')) return;
      if (t.endsWith(',')) t = t.slice(0, -1);
      let el: JsonElement;
      try {
        el = parseJson(t, true);
      } catch (e) {
        bad.push([n + 1, `invalid JSON: ${(e instanceof Error ? e.message : String(e)).slice(0, 100)}`]);
        return;
      }
      if (el instanceof JsonObject) ok.push(el);
      else if (el instanceof JsonArray) {
        for (const x of el.items) {
          if (x instanceof JsonObject) ok.push(x);
          else bad.push([n + 1, 'array element is not an object']);
        }
      } else bad.push([n + 1, 'line is not a JSON object']);
    });
    return [ok, bad];
  },
};
