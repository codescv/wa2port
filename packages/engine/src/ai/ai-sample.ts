import type { ExplainRequest, SentenceExplanation } from './ai-model.js';
import { ExplainCache } from './explain-cache.js';
import { ExplainJsonCodec, type RawExplanation, type RawRubyUnit, type RawVocab } from './explain-json-codec.js';

const r = (base: string, ruby: string | null = null): RawRubyUnit => ({ base, ruby });
const v = (
  surface: string,
  lemma: string,
  lemmaReading: string,
  lemmaRuby: RawRubyUnit[],
  partOfSpeech: string,
  meaning: string,
  conjugation: string | null,
  jlpt: string | null,
  pitchAccent: number | null,
  notes: string | null,
): RawVocab => ({ surface, lemma, lemmaReading, lemmaRuby, partOfSpeech, meaning, conjugation, jlpt, pitchAccent, notes });

/**
 * Hand-written, fully aligned sample breakdown (port of `AiSampleExplanation.kt`) used by the
 * settings preview, the not-configured AI sheet and the unit tests. Built through the same
 * assembly path as real model output.
 */
export const AiSampleExplanation = {
  SENTENCE: '「……あ、雪だね。今年の冬も、きっと寒くなるね」',
  SPEAKER_JP: '雪菜',
  SPEAKER_CN: '雪菜',
  OFFICIAL_CN: '「……啊，下雪了呢。今年的冬天，好像也会很冷吧。」',
  MODEL: 'sample',

  RAW: {
    translation: '……啊，下雪了呢。今年冬天，也一定会很冷吧。',
    literalTranslation: '……啊，是雪呢。今年的冬天也，一定，会变冷呢。',
    officialTranslationNote: '官方汉化把「きっと」（一定、肯定）译成了「好像」，语气变弱了；原文是雪菜很笃定的预感。',
    register: 'CASUAL',
    tone: '轻声的自言自语，带一点感慨',
    ruby: [r('「……あ、'), r('雪', 'ゆき'), r('だね。'), r('今年', 'ことし'), r('の'), r('冬', 'ふゆ'), r('も、きっと'), r('寒', 'さむ'), r('くなるね」')],
    chunks: [
      {
        surface: 'あ',
        reading: 'あ',
        textbookForm: 'あ',
        spokenEvolution: null,
        role: '感叹词',
        meaning: '啊（突然注意到什么）',
        nuance: '前面的「……」表示停顿、出神',
        vocab: [v('あ', 'あ', 'あ', [], 'interjection', '啊', null, 'N5', null, null)],
      },
      {
        surface: '雪だね',
        reading: 'ゆきだね',
        textbookForm: '雪ですね',
        spokenEvolution: { kind: '常体', derivation: '雪ですね → 雪だね（です → だ）', formality: Math.fround(0.4) },
        role: '谓语（名词 + 断定 + 终助词）',
        meaning: '是雪呢',
        nuance: '「だね」是熟人之间的随意口吻',
        vocab: [
          v('雪', '雪', 'ゆき', [r('雪', 'ゆき')], 'noun', '雪', null, 'N5', 2, null),
          v('だ', 'だ', 'だ', [], 'auxiliary', '断定助动词（です的常体）', null, 'N5', null, null),
          v('ね', 'ね', 'ね', [], 'particle', '终助词：寻求共鸣', null, 'N5', null, null),
        ],
      },
      {
        surface: '今年の冬も',
        reading: 'ことしのふゆも',
        textbookForm: '今年の冬も',
        spokenEvolution: null,
        role: '主题（名词短语 + も）',
        meaning: '今年的冬天也',
        nuance: null,
        vocab: [
          v('今年', '今年', 'ことし', [r('今年', 'ことし')], 'noun', '今年', null, 'N5', 0, null),
          v('冬', '冬', 'ふゆ', [r('冬', 'ふゆ')], 'noun', '冬天', null, 'N5', 2, null),
          v('も', 'も', 'も', [], 'particle', '也', null, 'N5', null, null),
        ],
      },
      {
        surface: 'きっと',
        reading: 'きっと',
        textbookForm: 'きっと',
        spokenEvolution: null,
        role: '副词（推测）',
        meaning: '一定、肯定',
        nuance: '说话人很有把握的推测',
        vocab: [v('きっと', 'きっと', 'きっと', [], 'adverb', '一定', null, 'N4', 0, null)],
      },
      {
        surface: '寒くなるね',
        reading: 'さむくなるね',
        textbookForm: '寒くなりますね',
        spokenEvolution: { kind: '常体', derivation: '寒くなりますね → 寒くなるね（ます形 → 辞书形）', formality: Math.fround(0.4) },
        role: '谓语（い形容词连用形 + なる + ね）',
        meaning: '会变冷呢',
        nuance: null,
        vocab: [
          v('寒く', '寒い', 'さむい', [r('寒', 'さむ'), r('い')], 'i-adjective', '冷的', '寒い → 寒く + なる', 'N5', 2, null),
          v('なる', 'なる', 'なる', [], 'verb', '变成', null, 'N5', 1, null),
          v('ね', 'ね', 'ね', [], 'particle', '终助词：寻求共鸣', null, 'N5', null, null),
        ],
      },
    ],
    grammar: [
      { pattern: '〜くなる', chunkSurfaces: ['寒くなるね'], explanation: 'い形容词去「い」加「く」再接「なる」，表示状态变化：变得……', jlpt: 'N5' },
      { pattern: '終助詞「ね」', chunkSurfaces: ['雪だね', '寒くなるね'], explanation: '句末的「ね」向对方寻求共鸣或确认，语气柔和。', jlpt: 'N5' },
    ],
  } as RawExplanation,

  /** The sample request (speaker, CK-GAL line, scene hint). */
  request(focusCharIndex: number | null = null): ExplainRequest {
    return {
      sentence: AiSampleExplanation.SENTENCE,
      contextBefore: ['春希: ……寒いな', '雪菜: うん'],
      speakerJp: AiSampleExplanation.SPEAKER_JP,
      speakerCn: AiSampleExplanation.SPEAKER_CN,
      officialCnTranslation: AiSampleExplanation.OFFICIAL_CN,
      sceneHint: 'WHITE ALBUM 2 · 示例 Sample',
      focusCharIndex,
    };
  },

  build(now = 0): SentenceExplanation {
    const req = AiSampleExplanation.request();
    return ExplainJsonCodec.toSentenceExplanation(AiSampleExplanation.RAW, req, {
      id: ExplainCache.keyOf(req, AiSampleExplanation.MODEL),
      model: AiSampleExplanation.MODEL,
      now,
    });
  },
};
