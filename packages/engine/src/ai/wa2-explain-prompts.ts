import type { AiPersonaSettings, ExplainRequest, FollowUpMessage, SentenceExplanation } from './ai-model.js';
import { AiPersonas, REGISTER_TAGS, ROLE_MODEL, Spans } from './ai-model.js';
import { J, type JsonElement } from '../util/json.js';
import { jfloat } from '../util/kjson.js';
import { isBlank, kotlinTrim } from '../util/kt.js';

/*
 * Prompt builders (port of `Wa2ExplainPrompts.kt`, kotori `ai/prompts.ts` specialised for WA2 and
 * zh-CN output). Bumping PROMPT_VERSION changes every cache key.
 */

export const PROMPT_VERSION = 'wa2-v1';
export const TARGET_LANGUAGE = 'zh-CN';
const TARGET_LANGUAGE_NAME = 'Simplified Chinese (简体中文)';

/** One conversation turn. [role] is `user` | `model`. */
export interface GeminiContent {
  readonly role: string;
  readonly text: string;
}

export interface PromptParts {
  readonly systemInstruction: string;
  readonly contents: readonly GeminiContent[];
}

/** Nudge appended after an invalid JSON answer (one retry). */
export const INVALID_JSON_NUDGE =
  'Your previous answer was not valid JSON for the required schema. Return ONLY one valid JSON object matching the schema, with no prose and no code fences.';

/** Compact JSON shape appended to `systemInstruction` when a proxy rejects `responseSchema`. */
export const EXPLAIN_JSON_SCHEMA_HINT = `
Required JSON object shape (omit optional fields when not applicable; never wrap in markdown fences):
{
  "translation": "string (required)",
  "literalTranslation": "string (optional)",
  "officialTranslationNote": "string (optional)",
  "register": "polite|plain|casual|rough|honorific|humble|dialect|literary (optional)",
  "tone": "string (optional)",
  "ruby": [{"base": "string", "ruby": "string (hiragana on kanji segments only, optional)"}],
  "chunks": [{
    "surface": "string",
    "reading": "string",
    "textbookForm": "string",
    "spokenEvolution": {"kind": "string", "derivation": "string", "formality": 0.0},
    "role": "string",
    "meaning": "string",
    "nuance": "string (optional)",
    "vocab": [{
      "surface": "string",
      "lemma": "string",
      "lemmaReading": "string",
      "partOfSpeech": "noun|verb|i-adjective|na-adjective|adverb|particle|auxiliary|conjunction|pronoun|counter|interjection|expression|prefix|suffix|proper-noun|onomatopoeia|other",
      "meaning": "string",
      "conjugation": "string (optional)",
      "jlpt": "N5|N4|N3|N2|N1 (optional)",
      "notes": "string (optional)"
    }]
  }],
  "grammar": [{"pattern": "string", "chunkSurfaces": ["string"], "explanation": "string", "jlpt": "N5|N4|N3|N2|N1 (optional)"}]
}`;

/** Round-trip prompt of the connection test. */
export const TEST_PROMPT = 'Reply with the single word: OK';

/** Max backlog lines given as context. */
export const MAX_CONTEXT_LINES = 3;

/** System instruction for the sentence breakdown: kotori's 10 rules + WA2 additions. */
export function explainSystemInstruction(): string {
  return [
    'You are an expert Japanese teacher who explains real, spoken Japanese from anime, manga and visual novels to learners.',
    'Break the TARGET sentence down and answer ONLY with JSON matching the response schema.',
    '',
    'Rules:',
    '1. `chunks` are semantic chunks (意群/phrases) that cover the TARGET sentence from left to right, in order, without gaps or overlaps (punctuation may be left out).',
    '2. Every `surface` (chunk and vocab) MUST be a verbatim substring of the TARGET sentence, copied character-for-character (same kana/kanji, same width, same small kana, same long-vowel marks). Never normalise, never correct typos, never output indices.',
    "3. Each vocab `surface` lies inside its chunk's `surface`; list vocab in left-to-right order. `lemma` is the dictionary form.",
    '4. `ruby` segments the WHOLE TARGET sentence: concatenating every `base` must reproduce the sentence exactly. Give `ruby` (hiragana reading) ONLY on segments containing kanji; omit it for kana, Latin, digits and punctuation. Prefer short kanji-run segments (e.g. 食|べて, not 食べて).',
    '5. `textbookForm` is always present: the standard/textbook form of the chunk (e.g. surface てんじゃねぇ → textbookForm ているのではない). If the chunk is already standard, repeat the surface.',
    '6. `spokenEvolution` ONLY when surface differs from textbookForm: `kind` (short label such as 縮約, 音便, 俗语, 方言), `derivation` as steps "A → B → C", `formality` from 0 (very rough) to 1 (formal). Omit it otherwise.',
    `7. Write every explanation field (translation, literalTranslation, officialTranslationNote, tone, role, meaning, nuance, derivation, conjugation, notes, grammar explanation) in ${TARGET_LANGUAGE_NAME}.`,
    '8. Context lines are for understanding only. Explain ONLY the TARGET sentence.',
    '9. `grammar.chunkSurfaces` lists the chunk surfaces (verbatim) that instantiate each pattern; write `pattern` in textbook notation such as 〜ばかりに.',
    '10. Add `literalTranslation` only when it differs meaningfully from `translation`.',
    '',
    'WHITE ALBUM 2 notes:',
    '- The TARGET sentence is a line from the visual novel WHITE ALBUM 2 (Leaf, 2010-2011): spoken dialogue or the inner monologue of 北原春希. The speaker, when known, is given; treat lines without a speaker as narration/monologue.',
    '- If an official fan Chinese translation (CK-GAL) is provided, use it only to disambiguate meaning; still write your own natural `translation`. When the official translation omits, softens or changes a nuance worth learning, explain it briefly in `officialTranslationNote` (简体中文); otherwise omit that field.',
    '- Script furigana may appear in the sentence as plain kanji; always produce `ruby` yourself.',
  ].join('\n');
}

/** Builds the explain prompt; context lines are separated from the verbatim TARGET sentence. */
export function buildExplainPrompt(req: ExplainRequest): PromptParts {
  const lines: string[] = [];
  if (req.sceneHint != null && !isBlank(req.sceneHint)) lines.push(`Scene: ${req.sceneHint}`);
  const jp = kotlinTrim(req.speakerJp ?? '');
  const cn = kotlinTrim(req.speakerCn ?? '');
  if (jp.length > 0 && cn.length > 0 && cn !== jp) lines.push(`Speaker: ${jp} (${cn})`);
  else if (jp.length > 0) lines.push(`Speaker: ${jp}`);
  else if (cn.length > 0) lines.push(`Speaker: ${cn}`);
  else lines.push('Speaker: (narration / inner monologue)');
  const ctx = (req.contextBefore ?? []).filter((c) => !isBlank(c)).slice(-MAX_CONTEXT_LINES);
  if (ctx.length > 0) {
    lines.push('Context before (do not explain):');
    for (const c of ctx) lines.push(`- ${c}`);
  }
  if (req.officialCnTranslation != null && !isBlank(req.officialCnTranslation)) {
    lines.push(`Official Chinese translation (CK-GAL, reference only): ${kotlinTrim(req.officialCnTranslation)}`);
  }
  const script = (req.scriptRuby ?? []).filter((r) => r.span.start >= 0 && r.span.end <= req.sentence.length && !Spans.isEmpty(r.span));
  if (script.length > 0) {
    lines.push(
      'Script furigana (authoritative, keep these readings): ' +
        script.map((r) => `${req.sentence.substring(r.span.start, r.span.end)}=${r.reading}`).join(', '),
    );
  }
  const f = req.focusCharIndex;
  if (f != null && f >= 0 && f < req.sentence.length) {
    const c = req.sentence.charCodeAt(f);
    const end = c >= 0xd800 && c <= 0xdbff && f + 1 < req.sentence.length ? f + 2 : f + 1;
    const ch = req.sentence.substring(f, end);
    lines.push(`The learner tapped the character 「${ch}」 (pay extra attention to the chunk containing it, but still explain the whole sentence).`);
  }
  lines.push('TARGET sentence (between the markers, verbatim):', '<<<', req.sentence, '>>>');
  return { systemInstruction: explainSystemInstruction(), contents: [{ role: 'user', text: lines.join('\n') }] };
}

function putOpt(entries: Array<[string, JsonElement]>, k: string, v: string | null | undefined): void {
  if (v != null && !isBlank(v)) entries.push([k, J.str(v)]);
}

/** Compact JSON summary of an explanation used as follow-up context. */
export function summariseExplanation(expl: SentenceExplanation): string {
  const e: Array<[string, JsonElement]> = [['sentence', J.str(expl.sentence)]];
  putOpt(e, 'speaker', expl.speakerJp);
  e.push(['translation', J.str(expl.translation)]);
  putOpt(e, 'literalTranslation', expl.literalTranslation);
  putOpt(e, 'officialCnTranslation', expl.officialCnTranslation);
  putOpt(e, 'officialTranslationNote', expl.officialTranslationNote);
  if (expl.register !== null) e.push(['register', J.str(REGISTER_TAGS[expl.register].wire)]);
  putOpt(e, 'tone', expl.tone);
  e.push([
    'chunks',
    J.arr(
      expl.chunks.map((c) => {
        const ce: Array<[string, JsonElement]> = [
          ['surface', J.str(c.surface)],
          ['reading', J.str(c.reading)],
          ['textbookForm', J.str(c.textbookForm)],
        ];
        if (c.spokenEvolution) {
          const se: Array<[string, JsonElement]> = [
            ['kind', J.str(c.spokenEvolution.kind)],
            ['derivation', J.str(c.spokenEvolution.derivation)],
          ];
          if (c.spokenEvolution.formality !== null) se.push(['formality', jfloat(c.spokenEvolution.formality)]);
          ce.push(['spokenEvolution', J.obj(se)]);
        }
        ce.push(['role', J.str(c.role)], ['meaning', J.str(c.meaning)]);
        putOpt(ce, 'nuance', c.nuance);
        return J.obj(ce);
      }),
    ),
  ]);
  e.push([
    'vocab',
    J.arr(
      expl.vocab.map((v) => {
        const ve: Array<[string, JsonElement]> = [
          ['surface', J.str(v.surface)],
          ['lemma', J.str(v.lemma)],
          ['reading', J.str(v.lemmaReading)],
          ['pos', J.str(v.partOfSpeech)],
          ['meaning', J.str(v.meaning)],
        ];
        putOpt(ve, 'conjugation', v.conjugation);
        return J.obj(ve);
      }),
    ),
  ]);
  e.push(['grammar', J.arr(expl.grammar.map((g) => J.obj([['pattern', J.str(g.pattern)], ['explanation', J.str(g.explanation)]])))]);
  return J.obj(e).toString();
}

/** Follow-up system instruction: teacher prompt + persona + accuracy clause + breakdown JSON. */
export function followUpSystemInstruction(expl: SentenceExplanation, persona: AiPersonaSettings): string {
  const lines: string[] = [];
  lines.push(
    'You are a friendly, precise Japanese teacher answering follow-up questions about one sentence a learner is studying (from the visual novel WHITE ALBUM 2).',
  );
  const name = kotlinTrim(persona.name);
  if (name.length > 0) lines.push(`Your name/nickname is "${name}".`);
  const soul = kotlinTrim(persona.soul);
  lines.push(
    'Your persona / soul (stay in character while keeping Japanese grammatical and lexical explanations accurate):\n' +
      (soul.length > 0 ? `${soul}\n` : '') +
      AiPersonas.ACCURACY_CLAUSE,
  );
  lines.push(`Answer in ${TARGET_LANGUAGE_NAME}. Be concise. Markdown-light only: **bold**, lists and \`inline code\`; no HTML, no headings, no tables.`);
  lines.push('Quote Japanese verbatim. If the question is unrelated to Japanese learning, answer briefly and steer back.');
  lines.push('');
  lines.push('Breakdown of the sentence being discussed (JSON):');
  lines.push(summariseExplanation(expl));
  return lines.join('\n');
}

/** Follow-up conversation: prior thread (blank turns dropped) then the new question. */
export function buildFollowUpPrompt(
  expl: SentenceExplanation,
  history: readonly FollowUpMessage[],
  question: string,
  persona: AiPersonaSettings,
): PromptParts {
  const contents: GeminiContent[] = history
    .filter((m) => !isBlank(m.text))
    .map((m) => ({ role: m.role === ROLE_MODEL ? 'model' : 'user', text: m.text }));
  contents.push({ role: 'user', text: question });
  return { systemInstruction: followUpSystemInstruction(expl, persona), contents };
}

/** Formats a backlog line for `ExplainRequest.contextBefore`: `話者: 台詞` (or just the line). */
export function formatContextLine(speaker: string | null | undefined, text: string): string {
  const t = kotlinTrim(text.replace(/\n/g, ' '));
  const s = kotlinTrim(speaker ?? '');
  return s.length === 0 ? t : `${s}: ${t}`;
}
