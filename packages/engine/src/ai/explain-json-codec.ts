import type {
  CharSpan,
  ExplainRequest,
  FollowUpMessage,
  GrammarPoint,
  RegisterTag,
  RubyToken,
  SemanticChunk,
  SentenceExplanation,
  SpanAlignment,
  SpokenEvolution,
  TokenUsage,
  VocabEntry,
} from './ai-model.js';
import { AiException, JLPT_LEVELS, PARTS_OF_SPEECH, REGISTER_TAGS, RegisterTags, Spans } from './ai-model.js';
import { JapaneseText } from './japanese-text.js';
import { RubyBuilder, type RubyReadingSpan } from './ruby-builder.js';
import { SpanAlign } from './span-align.js';
import { PROMPT_VERSION, type GeminiContent } from './wa2-explain-prompts.js';
import { Wa2I18n } from '../i18n/strings.js';
import { J, JsonArray, JsonNull, JsonObject, JsonPrimitive, booleanOrNull, contentOrNull, parseJson, type JsonElement } from '../util/json.js';
import { jfloat } from '../util/kjson.js';
import { d2i, isBlank, kotlinTrim } from '../util/kt.js';

// ------------------------------------------------------------------------------------- raw model output

export interface RawRubyUnit {
  readonly base: string;
  readonly ruby: string | null;
}
export interface RawSpokenEvolution {
  readonly kind: string;
  readonly derivation: string;
  readonly formality: number | null;
}
export interface RawVocab {
  readonly surface: string;
  readonly lemma: string;
  readonly lemmaReading: string;
  readonly lemmaRuby: readonly RawRubyUnit[];
  readonly partOfSpeech: string;
  readonly meaning: string;
  readonly conjugation: string | null;
  readonly jlpt: string | null;
  readonly pitchAccent: number | null;
  readonly notes: string | null;
}
export interface RawChunk {
  readonly surface: string;
  readonly reading: string;
  readonly textbookForm: string;
  readonly spokenEvolution: RawSpokenEvolution | null;
  readonly role: string;
  readonly meaning: string;
  readonly nuance: string | null;
  readonly vocab: readonly RawVocab[];
}
export interface RawGrammar {
  readonly pattern: string;
  readonly chunkSurfaces: readonly string[];
  readonly explanation: string;
  readonly jlpt: string | null;
}

/** Validated, tolerant mirror of kotori's `RawExplanationSchema` (+ WA2 `officialTranslationNote`). */
export interface RawExplanation {
  readonly translation: string;
  readonly literalTranslation: string | null;
  readonly officialTranslationNote: string | null;
  readonly register: RegisterTag | null;
  readonly tone: string | null;
  readonly ruby: readonly RawRubyUnit[];
  readonly chunks: readonly RawChunk[];
  readonly grammar: readonly RawGrammar[];
}

/** Metadata stamped onto a [SentenceExplanation]. */
export interface ExplanationMeta {
  readonly id: string;
  readonly model: string;
  readonly usage?: TokenUsage | null;
  readonly now: number;
  readonly promptVersion?: string;
  readonly fromCache?: boolean;
}

// ------------------------------------------------------------------------------------- wire types

/** Provider-neutral request accepted by `AiClient.generate`. */
export interface GeminiRequest {
  readonly model: string;
  readonly systemInstruction: string | null;
  readonly contents: readonly GeminiContent[];
  readonly responseMimeType?: string | null;
  readonly responseSchema?: JsonObject | null;
  readonly temperature?: number | null;
  /** −1/null = model default; ≥ 0 sent as `thinkingConfig.thinkingBudget`. */
  readonly thinkingBudget?: number | null;
  readonly maxOutputTokens?: number | null;
  readonly timeoutMs?: number;
}

export interface GeminiResponse {
  readonly text: string;
  readonly model: string;
  readonly finishReason: string | null;
  readonly usage: TokenUsage | null;
}

const SAFETY_REASONS = new Set(['SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII', 'RECITATION', 'IMAGE_SAFETY']);

// ------------------------------------------------------------------------------------- schema
const str = () => J.obj([['type', J.str('STRING')]]);
const strings = (...v: string[]) => J.arr(v.map((x) => J.str(x)));
const enumOf = (values: readonly string[]) => J.obj([['type', J.str('STRING')], ['enum', J.arr(values.map((x) => J.str(x)))]]);
const rubyItems = () =>
  J.obj([
    ['type', J.str('ARRAY')],
    [
      'items',
      J.obj([
        ['type', J.str('OBJECT')],
        ['properties', J.obj([['base', str()], ['ruby', str()]])],
        ['required', strings('base')],
        ['propertyOrdering', strings('base', 'ruby')],
      ]),
    ],
  ]);

/** Gemini `responseSchema` (OpenAPI subset): kotori's explain schema + optional `officialTranslationNote`. */
export const EXPLAIN_RESPONSE_SCHEMA: JsonObject = J.obj([
  ['type', J.str('OBJECT')],
  [
    'properties',
    J.obj([
      ['translation', str()],
      ['literalTranslation', str()],
      ['officialTranslationNote', str()],
      ['register', enumOf(RegisterTags.entries.map((t) => REGISTER_TAGS[t].wire))],
      ['tone', str()],
      ['ruby', rubyItems()],
      [
        'chunks',
        J.obj([
          ['type', J.str('ARRAY')],
          [
            'items',
            J.obj([
              ['type', J.str('OBJECT')],
              [
                'properties',
                J.obj([
                  ['surface', str()],
                  ['reading', str()],
                  ['textbookForm', str()],
                  [
                    'spokenEvolution',
                    J.obj([
                      ['type', J.str('OBJECT')],
                      ['properties', J.obj([['kind', str()], ['derivation', str()], ['formality', J.obj([['type', J.str('NUMBER')]])]])],
                      ['required', strings('kind', 'derivation')],
                      ['propertyOrdering', strings('kind', 'derivation', 'formality')],
                    ]),
                  ],
                  ['role', str()],
                  ['meaning', str()],
                  ['nuance', str()],
                  [
                    'vocab',
                    J.obj([
                      ['type', J.str('ARRAY')],
                      [
                        'items',
                        J.obj([
                          ['type', J.str('OBJECT')],
                          [
                            'properties',
                            J.obj([
                              ['surface', str()],
                              ['lemma', str()],
                              ['lemmaReading', str()],
                              ['partOfSpeech', enumOf(PARTS_OF_SPEECH)],
                              ['meaning', str()],
                              ['conjugation', str()],
                              ['jlpt', enumOf(JLPT_LEVELS)],
                              ['notes', str()],
                            ]),
                          ],
                          ['required', strings('surface', 'lemma', 'lemmaReading', 'partOfSpeech', 'meaning')],
                          ['propertyOrdering', strings('surface', 'lemma', 'lemmaReading', 'partOfSpeech', 'meaning', 'conjugation', 'jlpt', 'notes')],
                        ]),
                      ],
                    ]),
                  ],
                ]),
              ],
              ['required', strings('surface', 'reading', 'textbookForm', 'role', 'meaning', 'vocab')],
              ['propertyOrdering', strings('surface', 'reading', 'textbookForm', 'spokenEvolution', 'role', 'meaning', 'nuance', 'vocab')],
            ]),
          ],
        ]),
      ],
      [
        'grammar',
        J.obj([
          ['type', J.str('ARRAY')],
          [
            'items',
            J.obj([
              ['type', J.str('OBJECT')],
              [
                'properties',
                J.obj([
                  ['pattern', str()],
                  ['chunkSurfaces', J.obj([['type', J.str('ARRAY')], ['items', str()]])],
                  ['explanation', str()],
                  ['jlpt', enumOf(JLPT_LEVELS)],
                ]),
              ],
              ['required', strings('pattern', 'chunkSurfaces', 'explanation')],
              ['propertyOrdering', strings('pattern', 'chunkSurfaces', 'explanation', 'jlpt')],
            ]),
          ],
        ]),
      ],
    ]),
  ],
  ['required', strings('translation', 'ruby', 'chunks', 'grammar')],
  ['propertyOrdering', strings('translation', 'literalTranslation', 'officialTranslationNote', 'register', 'tone', 'ruby', 'chunks', 'grammar')],
]);

// ------------------------------------------------------------------------------------- tolerant parsing

const FENCE = /^```(?:json)?\s*([\s\S]*?)\s*```$/i;

function prim(e: JsonElement | undefined): JsonPrimitive | null {
  return e instanceof JsonPrimitive && !e.isNull ? e : null;
}
function reqString(o: JsonObject, k: string): string {
  return contentOrNull(prim(o.get(k))) ?? '';
}
function optString(o: JsonObject, k: string): string | null {
  const s = contentOrNull(prim(o.get(k)));
  return s !== null && !isBlank(s) ? s : null;
}
function optNumber(o: JsonObject, k: string): number | null {
  const p = prim(o.get(k));
  if (!p) return null;
  if (booleanOrNull(p) !== null && !p.isString) return null;
  const t = p.content.trim();
  if (!/^[+-]?((\d+\.?\d*|\.\d+)([eE][+-]?\d+)?|NaN|Infinity)[fFdD]?$/.test(t)) return null;
  const f = Math.fround(Number(t.replace(/[fFdD]$/, '')));
  return Number.isFinite(f) ? f : null;
}
function array(o: JsonObject, k: string): JsonElement[] {
  const a = o.get(k);
  return a instanceof JsonArray ? a.items : [];
}
function objects(o: JsonObject, k: string): JsonObject[] {
  return array(o, k).filter((e): e is JsonObject => e instanceof JsonObject);
}
function normJlpt(v: string | null): string | null {
  if (v === null) return null;
  const k = kotlinTrim(v).toUpperCase();
  return JLPT_LEVELS.includes(k) ? k : null;
}
const rubyList = (o: JsonObject, k: string): RawRubyUnit[] => objects(o, k).map((r) => ({ base: reqString(r, 'base'), ruby: optString(r, 'ruby') }));

/** Model output parsing, schema, explanation assembly and Gemini REST (de)serialisation (port of `ExplainJsonCodec.kt`). */
export const ExplainJsonCodec = {
  EXPLAIN_RESPONSE_SCHEMA,

  /** Strips optional Markdown code fences and parses JSON (lenient); INVALID_RESPONSE on failure. */
  parseModelJson(text: string): JsonElement {
    const trimmed = kotlinTrim(text);
    const m = FENCE.exec(trimmed);
    const body = m ? m[1]! : trimmed;
    if (body.length === 0) throw new AiException('INVALID_RESPONSE', Wa2I18n.s.errAiEmptyModelOutput);
    try {
      return parseJson(body, true);
    } catch (e) {
      throw new AiException('INVALID_RESPONSE', Wa2I18n.s.errAiInvalidModelJson((e instanceof Error ? e.message : String(e)).slice(0, 120)), e);
    }
  },

  /** Lower-cased, `[\s_]+` → `-`; unknown → `other`. */
  normPartOfSpeech(v: string | null | undefined): string {
    if (v == null) return 'other';
    const k = kotlinTrim(v).toLowerCase().replace(/[\s_]+/g, '-');
    return PARTS_OF_SPEECH.includes(k) ? k : 'other';
  },

  /** Tolerant parse; INVALID_RESPONSE only when the root is not an object or `translation` is missing. */
  parseRawExplanation(el: JsonElement): RawExplanation {
    if (!(el instanceof JsonObject)) throw new AiException('INVALID_RESPONSE', Wa2I18n.s.errAiOutputNotObject);
    const root = el;
    const translation = contentOrNull(prim(root.get('translation')));
    if (translation === null) throw new AiException('INVALID_RESPONSE', Wa2I18n.s.errAiOutputMissingTranslation);
    const chunks: RawChunk[] = objects(root, 'chunks').map((c) => {
      const evoEl = c.get('spokenEvolution');
      const evo = evoEl instanceof JsonObject ? { kind: reqString(evoEl, 'kind'), derivation: reqString(evoEl, 'derivation'), formality: optNumber(evoEl, 'formality') } : null;
      return {
        surface: reqString(c, 'surface'),
        reading: reqString(c, 'reading'),
        textbookForm: reqString(c, 'textbookForm'),
        spokenEvolution: evo,
        role: reqString(c, 'role'),
        meaning: reqString(c, 'meaning'),
        nuance: optString(c, 'nuance'),
        vocab: objects(c, 'vocab').map((v) => ({
          surface: reqString(v, 'surface'),
          lemma: reqString(v, 'lemma'),
          lemmaReading: reqString(v, 'lemmaReading'),
          lemmaRuby: rubyList(v, 'lemmaRuby'),
          partOfSpeech: ExplainJsonCodec.normPartOfSpeech(optString(v, 'partOfSpeech')),
          meaning: reqString(v, 'meaning'),
          conjugation: optString(v, 'conjugation'),
          jlpt: normJlpt(optString(v, 'jlpt')),
          pitchAccent: optNumber(v, 'pitchAccent'),
          notes: optString(v, 'notes'),
        })),
      };
    });
    const grammar: RawGrammar[] = objects(root, 'grammar').map((g) => ({
      pattern: reqString(g, 'pattern'),
      chunkSurfaces: array(g, 'chunkSurfaces')
        .map((e) => contentOrNull(prim(e)))
        .filter((s): s is string => s !== null),
      explanation: reqString(g, 'explanation'),
      jlpt: normJlpt(optString(g, 'jlpt')),
    }));
    return {
      translation,
      literalTranslation: optString(root, 'literalTranslation'),
      officialTranslationNote: optString(root, 'officialTranslationNote'),
      register: RegisterTags.parse(optString(root, 'register')),
      tone: optString(root, 'tone'),
      ruby: rubyList(root, 'ruby'),
      chunks,
      grammar,
    };
  },

  /** Builds a [SentenceExplanation] from validated model output (kotori `explanation.ts`). */
  toSentenceExplanation(raw: RawExplanation, req: ExplainRequest, meta: ExplanationMeta): SentenceExplanation {
    const sentence = req.sentence;
    const chunkAlign = SpanAlign.alignSpans(sentence, raw.chunks.map((c) => c.surface));
    const chunkReadingSpans: RubyReadingSpan[] = [];
    const vocabReadingSpans: RubyReadingSpan[] = [];
    const vocab: VocabEntry[] = [];
    const chunkVocabIds: string[][] = [];
    raw.chunks.forEach((rc, ci) => {
      const span = chunkAlign.spans[ci]!;
      const alignment = chunkAlign.alignment[ci]!;
      chunkReadingSpans.push({ span, reading: rc.reading, alignment });
      const chunkText = sentence.substring(span.start, span.end);
      const vAlign = SpanAlign.alignSpans(chunkText, rc.vocab.map((v) => v.surface));
      const vocabIds: string[] = [];
      rc.vocab.forEach((rv, vi) => {
        const local = vAlign.spans[vi]!;
        const vAlignment: SpanAlignment = alignment === 'UNALIGNED' ? 'UNALIGNED' : vAlign.alignment[vi]!;
        const vSpan: CharSpan = { start: span.start + local.start, end: span.start + local.end };
        const vSurface = vAlignment === 'UNALIGNED' ? rv.surface : sentence.substring(vSpan.start, vSpan.end);
        const id = `v${vocab.length}`;
        vocabIds.push(id);
        const lemma = isBlank(rv.lemma) ? rv.surface : rv.lemma;
        const lemmaRuby =
          rv.lemmaRuby.length > 0
            ? RubyBuilder.normalizeJukujikunRuby(
                lemma,
                RubyBuilder.buildRuby(lemma, rv.lemmaRuby.map((r) => ({ base: r.base, ruby: r.ruby }))),
                [{ span: { start: 0, end: lemma.length }, reading: rv.lemmaReading }],
              )
            : RubyBuilder.computeWordRuby(lemma, rv.lemmaReading);
        vocabReadingSpans.push(...vocabReadingSpansFor(vSpan, vAlignment, vSurface, lemma, rv.lemmaReading, lemmaRuby));
        vocab.push({
          id,
          span: vSpan,
          alignment: vAlignment,
          surface: vSurface,
          lemma,
          lemmaReading: rv.lemmaReading,
          lemmaRuby,
          partOfSpeech: rv.partOfSpeech,
          meaning: rv.meaning,
          conjugation: rv.conjugation,
          jlpt: rv.jlpt,
          pitchAccent: rv.pitchAccent !== null ? d2i(rv.pitchAccent) : null,
          notes: rv.notes,
        });
      });
      chunkVocabIds.push(vocabIds);
    });
    const rawRuby = RubyBuilder.buildRuby(sentence, raw.ruby.map((r) => ({ base: r.base, ruby: r.ruby })));
    const normalizedRuby = RubyBuilder.backfillAndNormalizeRuby(sentence, rawRuby, chunkReadingSpans, vocabReadingSpans);
    const ruby = RubyBuilder.overlayScriptRuby(sentence, normalizedRuby, req.scriptRuby ?? []);
    const chunks: SemanticChunk[] = raw.chunks.map((rc, ci) => {
      const span = chunkAlign.spans[ci]!;
      const alignment = chunkAlign.alignment[ci]!;
      const surface = alignment === 'UNALIGNED' ? rc.surface : sentence.substring(span.start, span.end);
      const tf = kotlinTrim(rc.textbookForm);
      const textbookForm = tf.length > 0 ? tf : surface;
      return {
        id: `c${ci}`,
        span,
        alignment,
        surface,
        reading: rc.reading,
        ruby: RubyBuilder.sliceRuby(ruby, span),
        textbookForm,
        spokenEvolution: evolutionFor(surface, textbookForm, rc.spokenEvolution),
        role: rc.role,
        meaning: rc.meaning,
        nuance: rc.nuance,
        vocabIds: chunkVocabIds[ci]!,
      };
    });
    const grammar: GrammarPoint[] = raw.grammar.map((g, gi) => ({
      id: `g${gi}`,
      pattern: g.pattern,
      chunkIds: resolveChunkIds(g.chunkSurfaces, chunks),
      explanation: g.explanation,
      jlpt: g.jlpt,
    }));
    const off = req.officialCnTranslation;
    return {
      id: meta.id,
      sentence,
      ruby,
      translation: raw.translation,
      literalTranslation: raw.literalTranslation,
      officialCnTranslation: off != null && !isBlank(off) ? off : null,
      officialTranslationNote: raw.officialTranslationNote,
      chunks,
      vocab,
      grammar,
      register: raw.register,
      tone: raw.tone,
      speakerJp: req.speakerJp ?? null,
      speakerCn: req.speakerCn ?? null,
      model: meta.model,
      promptVersion: meta.promptVersion ?? PROMPT_VERSION,
      createdAt: meta.now,
      fromCache: meta.fromCache ?? false,
      usage: meta.usage ?? null,
    };
  },

  /** REST JSON body for `generateContent`; `thinkingConfig` only when the budget is ≥ 0. */
  buildGenerateBody(req: GeminiRequest): string {
    const e: Array<[string, JsonElement]> = [
      ['contents', J.arr(req.contents.map((c) => J.obj([['role', J.str(c.role)], ['parts', J.arr([J.obj([['text', J.str(c.text)]])])]])))],
    ];
    if (req.systemInstruction) e.push(['systemInstruction', J.obj([['parts', J.arr([J.obj([['text', J.str(req.systemInstruction)]])])]])]);
    const gen: Array<[string, JsonElement]> = [];
    if (req.temperature != null) gen.push(['temperature', jfloat(req.temperature)]);
    if (req.maxOutputTokens != null) gen.push(['maxOutputTokens', J.int(req.maxOutputTokens)]);
    if (req.responseMimeType != null) gen.push(['responseMimeType', J.str(req.responseMimeType)]);
    if (req.responseSchema != null) gen.push(['responseSchema', req.responseSchema]);
    if (req.thinkingBudget != null && req.thinkingBudget >= 0) gen.push(['thinkingConfig', J.obj([['thinkingBudget', J.int(req.thinkingBudget)]])]);
    if (gen.length > 0) e.push(['generationConfig', J.obj(gen)]);
    return J.obj(e).toString();
  },

  /** Parses a `generateContent` response (non-thought text of candidate 0, safety, usage). */
  parseGenerateResponse(body: string, requestedModel: string): GeminiResponse {
    let root: JsonObject | null = null;
    try {
      const el = parseJson(body, true);
      root = el instanceof JsonObject ? el : null;
    } catch {
      root = null;
    }
    if (!root) throw new AiException('INVALID_RESPONSE', Wa2I18n.s.errAiNonJsonBody(body.slice(0, 120)));
    const pf = root.get('promptFeedback');
    const block = pf instanceof JsonObject ? optString(pf, 'blockReason') : null;
    if (block !== null) throw new AiException('SAFETY', `Prompt blocked: ${block}`);
    const candidates = objects(root, 'candidates');
    const first = candidates[0] ?? null;
    const content = first?.get('content');
    const parts = content instanceof JsonObject ? objects(content, 'parts') : [];
    const text = parts
      .filter((p) => booleanOrNull(prim(p.get('thought'))) !== true)
      .map((p) => contentOrNull(prim(p.get('text'))))
      .filter((s): s is string => s !== null)
      .join('');
    const finish = first ? optString(first, 'finishReason') : null;
    if (finish !== null && SAFETY_REASONS.has(finish) && text.length === 0) throw new AiException('SAFETY', `Response blocked: ${finish}`);
    if (!first) throw new AiException('INVALID_RESPONSE', Wa2I18n.s.errAiNoCandidates);
    const u = root.get('usageMetadata');
    const n = (o: JsonObject, k: string) => {
      const v = optNumber(o, k);
      return v === null ? null : d2i(v);
    };
    const usage: TokenUsage | null =
      u instanceof JsonObject
        ? {
            promptTokens: n(u, 'promptTokenCount') ?? 0,
            outputTokens: ((n(u, 'candidatesTokenCount') ?? 0) + (n(u, 'thoughtsTokenCount') ?? 0)) | 0,
            cachedTokens: n(u, 'cachedContentTokenCount'),
          }
        : null;
    return { text, model: optString(root, 'modelVersion') ?? requestedModel, finishReason: finish, usage };
  },

  /** `error.message` of a Google API error body (array-wrapped tolerated), else first 300 chars / `HTTP status`. */
  extractErrorMessage(body: string, status: number): string {
    let msg: string | null = null;
    try {
      let el: JsonElement = parseJson(body, true);
      if (el instanceof JsonArray) el = el.items[0] ?? JsonNull;
      const err = el instanceof JsonObject ? el.get('error') : undefined;
      msg = err instanceof JsonObject ? optString(err, 'message') : null;
    } catch {
      msg = null;
    }
    if (msg !== null && !isBlank(msg)) return msg;
    const head = body.slice(0, 300);
    return isBlank(head) ? `HTTP ${status}` : head;
  },

  /** HTTP status (+ body) → error code. */
  mapHttpError(status: number, body: string): AiException['code'] {
    if (status === 401 || status === 403) return 'AUTH';
    if (status === 429) return 'QUOTA';
    if (status === 400 && /API_KEY_INVALID|API key not valid|UNAUTHENTICATED/i.test(body)) return 'AUTH';
    if (status === 400) return 'INVALID_ARGUMENT';
    if (status === 404) return 'NOT_FOUND';
    if (status === 408 || status === 504) return 'TIMEOUT';
    return 'NETWORK';
  },

  // ---- cache file JSON (kotlinx `AiJson`: encodeDefaults, explicitNulls = false, lenient decode)

  encodeExplanation(e: SentenceExplanation): string {
    return explanationJson(e).toString();
  },

  decodeExplanation(s: string): SentenceExplanation {
    return repairCachedRuby(decodeExplanationEl(parseJson(s, true)));
  },

  encodeThread(t: readonly FollowUpMessage[]): string {
    return J.arr(t.map(followUpJson)).toString();
  },

  decodeThread(s: string): FollowUpMessage[] {
    const el = parseJson(s, true);
    if (!(el instanceof JsonArray)) return [];
    const out: FollowUpMessage[] = [];
    for (const it of el.items) {
      try {
        out.push(decodeFollowUp(it));
      } catch {
        /* skip malformed turns */
      }
    }
    return out;
  },
};

function evolutionFor(surface: string, textbookForm: string, raw: RawSpokenEvolution | null): SpokenEvolution | null {
  if (raw === null || (isBlank(raw.kind) && isBlank(raw.derivation))) return null;
  if (JapaneseText.normalise(surface) === JapaneseText.normalise(textbookForm)) return null;
  return { kind: raw.kind, derivation: raw.derivation, formality: raw.formality !== null ? Math.fround(Math.min(Math.max(raw.formality, 0), 1)) : null };
}

function resolveChunkIds(surfaces: readonly string[], chunks: readonly SemanticChunk[]): string[] {
  const ids: string[] = [];
  for (const s of surfaces) {
    if (s.length === 0) continue;
    const n = JapaneseText.normalise(s);
    let hit = chunks.find((c) => c.surface === s) ?? chunks.find((c) => JapaneseText.normalise(c.surface) === n) ?? null;
    if (!hit && n.length > 0) {
      hit =
        chunks.find((c) => {
          const cn = JapaneseText.normalise(c.surface);
          return cn.length > 0 && (cn.includes(n) || n.includes(cn));
        }) ?? null;
    }
    if (hit && !ids.includes(hit.id)) ids.push(hit.id);
  }
  return ids;
}

function vocabReadingSpansFor(
  vSpan: CharSpan,
  vAlignment: SpanAlignment,
  vSurface: string,
  lemma: string,
  lemmaReading: string,
  lemmaRuby: readonly RubyToken[],
): RubyReadingSpan[] {
  if (vAlignment === 'UNALIGNED' || Spans.isEmpty(vSpan) || isBlank(lemmaReading) || !JapaneseText.hasKanji(vSurface)) return [];
  if (JapaneseText.normalise(vSurface) === JapaneseText.normalise(lemma)) return [{ span: vSpan, reading: lemmaReading, alignment: vAlignment }];
  if (lemma === '来る') return [];
  return lemmaRuby
    .filter((t) => t.ruby !== null && t.span.end <= lemma.length && t.span.end <= vSurface.length && lemma.substring(0, t.span.end) === vSurface.substring(0, t.span.end))
    .map((t) => ({ span: { start: vSpan.start + t.span.start, end: vSpan.start + t.span.end }, reading: t.ruby!, alignment: vAlignment }));
}

function rubyEquals(a: readonly RubyToken[], b: readonly RubyToken[]): boolean {
  return a.length === b.length && a.every((t, i) => t.base === b[i]!.base && t.ruby === b[i]!.ruby && t.span.start === b[i]!.span.start && t.span.end === b[i]!.span.end);
}

/** Offline (no-provider) explanations use this model id (never repaired; `OfflineExplainer.MODEL`). */
export const OFFLINE_MODEL = 'offline';

function repairCachedRuby(e: SentenceExplanation): SentenceExplanation {
  if (e.model === OFFLINE_MODEL) return e;
  const needsVocabRepair = e.vocab.some((v) => JapaneseText.hasKanji(v.lemma) && !isBlank(v.lemmaReading) && !v.lemmaRuby.some((t) => t.ruby !== null));
  const needsSentenceRepair = e.ruby.some((t) => t.ruby === null && JapaneseText.hasKanji(t.base));
  if (!needsVocabRepair && !needsSentenceRepair) return e;
  let vocabChanged = false;
  const repairedVocab = needsVocabRepair
    ? e.vocab.map((v) => {
        if (JapaneseText.hasKanji(v.lemma) && !isBlank(v.lemmaReading) && !v.lemmaRuby.some((t) => t.ruby !== null)) {
          const lr = RubyBuilder.computeWordRuby(v.lemma, v.lemmaReading);
          if (!rubyEquals(lr, v.lemmaRuby)) vocabChanged = true;
          return { ...v, lemmaRuby: lr };
        }
        return v;
      })
    : e.vocab;
  if (!needsSentenceRepair) return vocabChanged ? { ...e, vocab: repairedVocab } : e;
  const chunkSpans: RubyReadingSpan[] = e.chunks.map((c) => ({ span: c.span, reading: c.reading, alignment: c.alignment }));
  const vocabSpans = repairedVocab.flatMap((v) => vocabReadingSpansFor(v.span, v.alignment, v.surface, v.lemma, v.lemmaReading, v.lemmaRuby));
  const repairedRuby = RubyBuilder.backfillMissingRuby(e.sentence, e.ruby, [...chunkSpans, ...vocabSpans]);
  const rubyChanged = !rubyEquals(repairedRuby, e.ruby);
  if (!rubyChanged && !vocabChanged) return e;
  const repairedChunks = rubyChanged ? e.chunks.map((c) => (c.alignment === 'UNALIGNED' ? c : { ...c, ruby: RubyBuilder.sliceRuby(repairedRuby, c.span) })) : e.chunks;
  return { ...e, ruby: repairedRuby, chunks: repairedChunks, vocab: repairedVocab };
}

// ---------------------------------------------------------------------------------- cache JSON

function spanJson(s: CharSpan): JsonObject {
  return J.obj([['start', J.int(s.start)], ['end', J.int(s.end)]]);
}
function rubyTokenJson(t: RubyToken): JsonObject {
  const e: Array<[string, JsonElement]> = [['base', J.str(t.base)]];
  if (t.ruby !== null) e.push(['ruby', J.str(t.ruby)]);
  e.push(['span', spanJson(t.span)]);
  return J.obj(e);
}
function usageJson(u: TokenUsage): JsonObject {
  const e: Array<[string, JsonElement]> = [['promptTokens', J.int(u.promptTokens)], ['outputTokens', J.int(u.outputTokens)]];
  if (u.cachedTokens !== null) e.push(['cachedTokens', J.int(u.cachedTokens)]);
  return J.obj(e);
}
function opt(e: Array<[string, JsonElement]>, k: string, v: JsonElement | null): void {
  if (v !== null) e.push([k, v]);
}

function explanationJson(x: SentenceExplanation): JsonObject {
  const e: Array<[string, JsonElement]> = [
    ['id', J.str(x.id)],
    ['sentence', J.str(x.sentence)],
    ['ruby', J.arr(x.ruby.map(rubyTokenJson))],
    ['translation', J.str(x.translation)],
  ];
  opt(e, 'literalTranslation', x.literalTranslation !== null ? J.str(x.literalTranslation) : null);
  opt(e, 'officialCnTranslation', x.officialCnTranslation !== null ? J.str(x.officialCnTranslation) : null);
  opt(e, 'officialTranslationNote', x.officialTranslationNote !== null ? J.str(x.officialTranslationNote) : null);
  e.push([
    'chunks',
    J.arr(
      x.chunks.map((c) => {
        const ce: Array<[string, JsonElement]> = [
          ['id', J.str(c.id)],
          ['span', spanJson(c.span)],
          ['alignment', J.str(c.alignment)],
          ['surface', J.str(c.surface)],
          ['reading', J.str(c.reading)],
          ['ruby', J.arr(c.ruby.map(rubyTokenJson))],
          ['textbookForm', J.str(c.textbookForm)],
        ];
        if (c.spokenEvolution) {
          const se: Array<[string, JsonElement]> = [['kind', J.str(c.spokenEvolution.kind)], ['derivation', J.str(c.spokenEvolution.derivation)]];
          if (c.spokenEvolution.formality !== null) se.push(['formality', jfloat(c.spokenEvolution.formality)]);
          ce.push(['spokenEvolution', J.obj(se)]);
        }
        ce.push(['role', J.str(c.role)], ['meaning', J.str(c.meaning)]);
        opt(ce, 'nuance', c.nuance !== null ? J.str(c.nuance) : null);
        ce.push(['vocabIds', J.arr(c.vocabIds.map((v) => J.str(v)))]);
        return J.obj(ce);
      }),
    ),
  ]);
  e.push([
    'vocab',
    J.arr(
      x.vocab.map((v) => {
        const ve: Array<[string, JsonElement]> = [
          ['id', J.str(v.id)],
          ['span', spanJson(v.span)],
          ['alignment', J.str(v.alignment)],
          ['surface', J.str(v.surface)],
          ['lemma', J.str(v.lemma)],
          ['lemmaReading', J.str(v.lemmaReading)],
          ['lemmaRuby', J.arr(v.lemmaRuby.map(rubyTokenJson))],
          ['partOfSpeech', J.str(v.partOfSpeech)],
          ['meaning', J.str(v.meaning)],
        ];
        opt(ve, 'conjugation', v.conjugation !== null ? J.str(v.conjugation) : null);
        opt(ve, 'jlpt', v.jlpt !== null ? J.str(v.jlpt) : null);
        opt(ve, 'pitchAccent', v.pitchAccent !== null ? J.int(v.pitchAccent) : null);
        opt(ve, 'notes', v.notes !== null ? J.str(v.notes) : null);
        return J.obj(ve);
      }),
    ),
  ]);
  e.push([
    'grammar',
    J.arr(
      x.grammar.map((g) => {
        const ge: Array<[string, JsonElement]> = [
          ['id', J.str(g.id)],
          ['pattern', J.str(g.pattern)],
          ['chunkIds', J.arr(g.chunkIds.map((c) => J.str(c)))],
          ['explanation', J.str(g.explanation)],
        ];
        opt(ge, 'jlpt', g.jlpt !== null ? J.str(g.jlpt) : null);
        return J.obj(ge);
      }),
    ),
  ]);
  opt(e, 'register', x.register !== null ? J.str(x.register) : null);
  opt(e, 'tone', x.tone !== null ? J.str(x.tone) : null);
  opt(e, 'speakerJp', x.speakerJp !== null ? J.str(x.speakerJp) : null);
  opt(e, 'speakerCn', x.speakerCn !== null ? J.str(x.speakerCn) : null);
  e.push(['model', J.str(x.model)], ['promptVersion', J.str(x.promptVersion)], ['createdAt', J.int(x.createdAt)], ['fromCache', J.bool(x.fromCache)]);
  opt(e, 'usage', x.usage !== null ? usageJson(x.usage) : null);
  return J.obj(e);
}

function followUpJson(m: FollowUpMessage): JsonObject {
  const e: Array<[string, JsonElement]> = [
    ['id', J.str(m.id)],
    ['role', J.str(m.role)],
    ['text', J.str(m.text)],
    ['createdAt', J.int(m.createdAt)],
  ];
  if (m.usage !== null) e.push(['usage', usageJson(m.usage)]);
  return J.obj(e);
}

class Lenient {
  constructor(
    readonly o: JsonObject,
    readonly path: string,
  ) {}
  static of(e: JsonElement | undefined, path: string): Lenient {
    if (!(e instanceof JsonObject)) throw new Error(`Expected object at ${path}`);
    return new Lenient(e, path);
  }
  private p(k: string): JsonPrimitive | null {
    const v = this.o.get(k);
    if (v === undefined) return null;
    if (v instanceof JsonPrimitive) return v.isNull ? null : v;
    throw new Error(`Expected primitive at ${this.path}.${k}`);
  }
  str(k: string): string {
    const v = this.p(k);
    if (v === null) throw new Error(`Field '${k}' is required at ${this.path}`);
    return v.content;
  }
  strOr(k: string, def: string | null): string | null {
    const v = this.p(k);
    return v === null ? def : v.content;
  }
  num(k: string): number {
    const v = this.p(k);
    if (v === null) throw new Error(`Field '${k}' is required at ${this.path}`);
    const n = Number(v.content);
    if (!Number.isFinite(n)) throw new Error(`Bad number at ${this.path}.${k}`);
    return n;
  }
  numOr(k: string, def: number | null): number | null {
    const v = this.p(k);
    if (v === null) return def;
    const n = Number(v.content);
    if (!Number.isFinite(n)) throw new Error(`Bad number at ${this.path}.${k}`);
    return n;
  }
  bool(k: string, def: boolean): boolean {
    const v = this.p(k);
    if (v === null) return def;
    if (v.content === 'true') return true;
    if (v.content === 'false') return false;
    throw new Error(`Bad boolean at ${this.path}.${k}`);
  }
  arr<T>(k: string, fn: (e: JsonElement, p: string) => T, def?: T[]): T[] {
    const v = this.o.get(k);
    if (v === undefined || (v instanceof JsonPrimitive && v.isNull)) {
      if (def !== undefined) return def;
      throw new Error(`Field '${k}' is required at ${this.path}`);
    }
    if (!(v instanceof JsonArray)) throw new Error(`Expected array at ${this.path}.${k}`);
    return v.items.map((x, i) => fn(x, `${this.path}.${k}[${i}]`));
  }
  obj(k: string): Lenient | null {
    const v = this.o.get(k);
    if (v === undefined || (v instanceof JsonPrimitive && v.isNull)) return null;
    return Lenient.of(v, `${this.path}.${k}`);
  }
}

function decodeSpan(e: JsonElement, p: string): CharSpan {
  const r = Lenient.of(e, p);
  return { start: Math.trunc(r.num('start')), end: Math.trunc(r.num('end')) };
}
function decodeRubyToken(e: JsonElement, p: string): RubyToken {
  const r = Lenient.of(e, p);
  return { base: r.str('base'), ruby: r.strOr('ruby', null), span: decodeSpan(r.o.get('span')!, `${p}.span`) };
}
function decodeAlignment(s: string | null): SpanAlignment {
  // kotlinx coerceInputValues: unknown enum → default (fields have no default here → keep EXACT fallback).
  return s === 'EXACT' || s === 'FUZZY' || s === 'UNALIGNED' ? s : 'EXACT';
}
function decodeUsage(r: Lenient | null): TokenUsage | null {
  if (!r) return null;
  return { promptTokens: Math.trunc(r.num('promptTokens')), outputTokens: Math.trunc(r.num('outputTokens')), cachedTokens: r.numOr('cachedTokens', null) };
}

function decodeExplanationEl(el: JsonElement): SentenceExplanation {
  const r = Lenient.of(el, '$');
  const reg = r.strOr('register', null);
  return {
    id: r.str('id'),
    sentence: r.str('sentence'),
    ruby: r.arr('ruby', decodeRubyToken),
    translation: r.str('translation'),
    literalTranslation: r.strOr('literalTranslation', null),
    officialCnTranslation: r.strOr('officialCnTranslation', null),
    officialTranslationNote: r.strOr('officialTranslationNote', null),
    chunks: r.arr(
      'chunks',
      (e, p): SemanticChunk => {
        const c = Lenient.of(e, p);
        const se = c.obj('spokenEvolution');
        return {
          id: c.str('id'),
          span: decodeSpan(c.o.get('span')!, `${p}.span`),
          alignment: decodeAlignment(c.strOr('alignment', null)),
          surface: c.str('surface'),
          reading: c.str('reading'),
          ruby: c.arr('ruby', decodeRubyToken),
          textbookForm: c.str('textbookForm'),
          spokenEvolution: se ? { kind: se.str('kind'), derivation: se.str('derivation'), formality: fround32OrNull(se.numOr('formality', null)) } : null,
          role: c.str('role'),
          meaning: c.str('meaning'),
          nuance: c.strOr('nuance', null),
          vocabIds: c.arr('vocabIds', (x) => (x instanceof JsonPrimitive ? x.content : ''), []),
        };
      },
      [],
    ),
    vocab: r.arr(
      'vocab',
      (e, p): VocabEntry => {
        const v = Lenient.of(e, p);
        const pa = v.numOr('pitchAccent', null);
        return {
          id: v.str('id'),
          span: decodeSpan(v.o.get('span')!, `${p}.span`),
          alignment: decodeAlignment(v.strOr('alignment', null)),
          surface: v.str('surface'),
          lemma: v.str('lemma'),
          lemmaReading: v.str('lemmaReading'),
          lemmaRuby: v.arr('lemmaRuby', decodeRubyToken, []),
          partOfSpeech: v.strOr('partOfSpeech', 'other') ?? 'other',
          meaning: v.str('meaning'),
          conjugation: v.strOr('conjugation', null),
          jlpt: v.strOr('jlpt', null),
          pitchAccent: pa === null ? null : Math.trunc(pa),
          notes: v.strOr('notes', null),
        };
      },
      [],
    ),
    grammar: r.arr(
      'grammar',
      (e, p): GrammarPoint => {
        const g = Lenient.of(e, p);
        return {
          id: g.str('id'),
          pattern: g.str('pattern'),
          chunkIds: g.arr('chunkIds', (x) => (x instanceof JsonPrimitive ? x.content : ''), []),
          explanation: g.str('explanation'),
          jlpt: g.strOr('jlpt', null),
        };
      },
      [],
    ),
    register: reg === null ? null : RegisterTags.entries.includes(reg as RegisterTag) ? (reg as RegisterTag) : null,
    tone: r.strOr('tone', null),
    speakerJp: r.strOr('speakerJp', null),
    speakerCn: r.strOr('speakerCn', null),
    model: r.str('model'),
    promptVersion: r.str('promptVersion'),
    createdAt: Math.trunc(r.num('createdAt')),
    fromCache: r.bool('fromCache', false),
    usage: decodeUsage(r.obj('usage')),
  };
}

function decodeFollowUp(e: JsonElement): FollowUpMessage {
  const r = Lenient.of(e, '$');
  return { id: r.str('id'), role: r.str('role'), text: r.str('text'), createdAt: Math.trunc(r.num('createdAt')), usage: decodeUsage(r.obj('usage')) };
}

/** Kotlin `Float?` field decode. */
function fround32OrNull(v: number | null): number | null {
  return v === null ? null : Math.fround(v);
}
