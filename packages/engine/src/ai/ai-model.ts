import { Wa2I18n, type Wa2Strings } from '../i18n/strings.js';
import type { ScriptRuby } from './sentence-text.js';

/*
 * Data contract of the Kotori-style AI sentence breakdown (port of `AiTypes.kt`). All indices are
 * UTF-16 code-unit offsets into `SentenceExplanation.sentence`; spans are half-open.
 */

/** Half-open `[start, end)` range in the explained sentence. */
export interface CharSpan {
  readonly start: number;
  readonly end: number;
}

export const Spans = {
  of(start: number, end: number): CharSpan {
    return { start, end };
  },
  isEmpty: (s: CharSpan) => s.end <= s.start,
  length: (s: CharSpan) => Math.max(s.end - s.start, 0),
  contains: (s: CharSpan, i: number) => i >= s.start && i < s.end,
};

/** How a model-provided `surface` was located in the sentence. */
export type SpanAlignment = 'EXACT' | 'FUZZY' | 'UNALIGNED';

/** One furigana unit; concatenating [base] reproduces the covered text. [ruby] only on kanji. */
export interface RubyToken {
  readonly base: string;
  readonly ruby: string | null;
  readonly span: CharSpan;
}

/** 🔥 How the textbook form evolved into the spoken surface. */
export interface SpokenEvolution {
  readonly kind: string;
  readonly derivation: string;
  /** 0 (very rough) .. 1 (formal). */
  readonly formality: number | null;
}

/** 1..5 bar for the UI: `1 + round(formality × 4)`; 3 when unknown (Kotlin `roundToInt`). */
export function formalityLevel(e: SpokenEvolution): number {
  if (e.formality === null) return 3;
  const f = Math.min(Math.max(e.formality, 0), 1);
  return 1 + roundToInt(Math.fround(f * 4));
}

/** Kotlin `Float.roundToInt()` (`Math.round`: half up). */
export function roundToInt(x: number): number {
  if (Number.isNaN(x)) throw new Error('Cannot round NaN value.');
  return Math.floor(x + 0.5);
}

/** `SemanticChunk.isEvolved`: the spoken surface differs from the textbook form. */
export function isEvolved(c: Pick<SemanticChunk, 'spokenEvolution'>): boolean {
  return c.spokenEvolution !== null;
}

export interface SemanticChunk {
  readonly id: string;
  readonly span: CharSpan;
  readonly alignment: SpanAlignment;
  readonly surface: string;
  readonly reading: string;
  readonly ruby: readonly RubyToken[];
  readonly textbookForm: string;
  readonly spokenEvolution: SpokenEvolution | null;
  readonly role: string;
  readonly meaning: string;
  readonly nuance: string | null;
  readonly vocabIds: readonly string[];
}

export interface VocabEntry {
  readonly id: string;
  readonly span: CharSpan;
  readonly alignment: SpanAlignment;
  readonly surface: string;
  readonly lemma: string;
  readonly lemmaReading: string;
  readonly lemmaRuby: readonly RubyToken[];
  readonly partOfSpeech: string;
  readonly meaning: string;
  readonly conjugation: string | null;
  readonly jlpt: string | null;
  readonly pitchAccent: number | null;
  readonly notes: string | null;
}

export interface GrammarPoint {
  readonly id: string;
  readonly pattern: string;
  readonly chunkIds: readonly string[];
  readonly explanation: string;
  readonly jlpt: string | null;
}

/** Speech register of the whole sentence. */
export type RegisterTag = 'POLITE' | 'PLAIN' | 'CASUAL' | 'ROUGH' | 'HONORIFIC' | 'HUMBLE' | 'DIALECT' | 'LITERARY';

export const REGISTER_TAGS: Readonly<Record<RegisterTag, { readonly wire: string; readonly labelCn: string }>> = {
  POLITE: { wire: 'polite', labelCn: '丁宁体' },
  PLAIN: { wire: 'plain', labelCn: '常体' },
  CASUAL: { wire: 'casual', labelCn: '随意' },
  ROUGH: { wire: 'rough', labelCn: '粗野' },
  HONORIFIC: { wire: 'honorific', labelCn: '尊敬语' },
  HUMBLE: { wire: 'humble', labelCn: '谦让语' },
  DIALECT: { wire: 'dialect', labelCn: '方言' },
  LITERARY: { wire: 'literary', labelCn: '书面语' },
};

export const RegisterTags = {
  entries: Object.keys(REGISTER_TAGS) as RegisterTag[],
  wire: (t: RegisterTag) => REGISTER_TAGS[t].wire,
  /** Lower-cased / trimmed wire value → tag; null when unknown. */
  parse(s: string | null | undefined): RegisterTag | null {
    if (s == null) return null;
    const k = s.trim().toLowerCase();
    return RegisterTags.entries.find((t) => REGISTER_TAGS[t].wire === k || t.toLowerCase() === k) ?? null;
  },
  localizedLabel: (t: RegisterTag, strings: Wa2Strings = Wa2I18n.s) => strings.registerLabel(t),
};

export interface TokenUsage {
  readonly promptTokens: number;
  readonly outputTokens: number;
  readonly cachedTokens: number | null;
}

/** The full breakdown of one sentence. */
export interface SentenceExplanation {
  readonly id: string;
  readonly sentence: string;
  readonly ruby: readonly RubyToken[];
  readonly translation: string;
  readonly literalTranslation: string | null;
  readonly officialCnTranslation: string | null;
  readonly officialTranslationNote: string | null;
  readonly chunks: readonly SemanticChunk[];
  readonly vocab: readonly VocabEntry[];
  readonly grammar: readonly GrammarPoint[];
  readonly register: RegisterTag | null;
  readonly tone: string | null;
  readonly speakerJp: string | null;
  readonly speakerCn: string | null;
  readonly model: string;
  readonly promptVersion: string;
  readonly createdAt: number;
  readonly fromCache: boolean;
  readonly usage: TokenUsage | null;
}

/** One turn of the follow-up Q&A thread. */
export interface FollowUpMessage {
  readonly id: string;
  /** `user` | `model`. */
  readonly role: string;
  readonly text: string;
  readonly createdAt: number;
  readonly usage: TokenUsage | null;
}

export const ROLE_USER = 'user';
export const ROLE_MODEL = 'model';

/** Tutor persona used for follow-up answers. */
export interface AiPersonaSettings {
  readonly id: string;
  readonly name: string;
  readonly soul: string;
}

function substringBefore(s: string, ch: string): string {
  const i = s.indexOf(ch);
  return i < 0 ? s : s.slice(0, i);
}

const DEFAULT_CUSTOM_NAME = '小鳥';
const DEFAULT_CUSTOM_SOUL =
  '温柔耐心的日语家教。语气亲切、鼓励学习者，常用「〜ですね」「一緒に見てみましょう」这类表达。解释先给结论再给例句，简洁。';
const CUSTOM: AiPersonaSettings = { id: 'custom', name: DEFAULT_CUSTOM_NAME, soul: DEFAULT_CUSTOM_SOUL };
const KAZUSA: AiPersonaSettings = {
  id: 'kazusa',
  name: '冬马和纱',
  soul: '冬马和纱。口吻直率、略带傲娇、话少，偶尔用钢琴/音乐作比喻，会说「…別に」「ちゃんと聞いてる？」。讲解虽冷淡但一针见血、准确。',
};
const SETSUNA: AiPersonaSettings = {
  id: 'setsuna',
  name: '小木曾雪菜',
  soul: '小木曾雪菜。开朗体贴、爱笑，会鼓励人、偶尔提到唱歌和社团；用词温和，像学姐在旁边陪着学习。',
};

export const AiPersonas = {
  /** Appended to every soul by the prompt builder. */
  ACCURACY_CLAUSE: '无论何种人设，日语语法与词汇解释必须准确；用简体中文回答；日文原文逐字引用。',
  ID_CUSTOM: 'custom',
  DEFAULT_CUSTOM_NAME,
  DEFAULT_CUSTOM_SOUL,
  CUSTOM,
  /** Legacy alias: the former Kotori preset is now the default custom persona. */
  KOTORI: CUSTOM,
  KAZUSA,
  SETSUNA,
  PRESETS: [KAZUSA, SETSUNA, CUSTOM] as readonly AiPersonaSettings[],
  shortName(p: AiPersonaSettings): string {
    return substringBefore(substringBefore(p.name, '（'), '(');
  },
  custom(name: string, soul: string): AiPersonaSettings {
    const n = name.trim();
    const s = soul.trim();
    return { id: 'custom', name: n.length > 0 ? n : DEFAULT_CUSTOM_NAME, soul: s.length > 0 ? s : DEFAULT_CUSTOM_SOUL };
  },
  /** Built-in characters by id; `custom`, legacy `kotori`, unknown or null → custom persona. */
  resolve(id: string | null | undefined, customName = '', customSoul = ''): AiPersonaSettings {
    if (id === KAZUSA.id) return KAZUSA;
    if (id === SETSUNA.id) return SETSUNA;
    return AiPersonas.custom(customName, customSoul);
  },
  byId(id: string | null | undefined): AiPersonaSettings {
    return AiPersonas.resolve(id);
  },
};

/** Input of `AiClient.explainSentence`. */
export interface ExplainRequest {
  readonly sentence: string;
  readonly contextBefore?: readonly string[];
  readonly speakerJp?: string | null;
  readonly speakerCn?: string | null;
  readonly officialCnTranslation?: string | null;
  readonly sceneHint?: string | null;
  readonly focusCharIndex?: number | null;
  readonly scriptRuby?: readonly ScriptRuby[];
  readonly persona?: AiPersonaSettings;
  readonly force?: boolean;
}

export interface AiConnectionTestResult {
  readonly ok: boolean;
  readonly model: string;
  readonly latencyMs: number;
  readonly message: string;
}

export type AiErrorCode =
  | 'NOT_CONFIGURED'
  | 'AUTH'
  | 'QUOTA'
  | 'TIMEOUT'
  | 'NETWORK'
  | 'INVALID_ARGUMENT'
  | 'NOT_FOUND'
  | 'SAFETY'
  | 'INVALID_RESPONSE'
  | 'CANCELLED';

export class AiException extends Error {
  constructor(
    readonly code: AiErrorCode,
    message: string,
    override readonly cause?: unknown,
    readonly httpStatus: number | null = null,
  ) {
    super(message);
    this.name = 'AiException';
  }
}

/** Kotori's 17 coarse part-of-speech classes. */
export const PARTS_OF_SPEECH: readonly string[] = [
  'noun', 'verb', 'i-adjective', 'na-adjective', 'adverb', 'particle', 'auxiliary', 'conjunction',
  'pronoun', 'counter', 'interjection', 'expression', 'prefix', 'suffix', 'proper-noun', 'onomatopoeia', 'other',
];

export const JLPT_LEVELS: readonly string[] = ['N5', 'N4', 'N3', 'N2', 'N1'];

export function partOfSpeechLabel(pos: string, strings: Wa2Strings = Wa2I18n.s): string {
  return strings.posLabel(pos);
}
