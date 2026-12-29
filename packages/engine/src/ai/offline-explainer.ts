import type { ExplainRequest, SemanticChunk, SentenceExplanation } from './ai-model.js';
import { ExplainCache } from './explain-cache.js';
import { JapaneseText } from './japanese-text.js';
import { RubyBuilder } from './ruby-builder.js';
import { PROMPT_VERSION } from './wa2-explain-prompts.js';
import { Wa2I18n } from '../i18n/strings.js';
import { isBlank } from '../util/kt.js';

/**
 * Offline fallback breakdown (no network, no key; port of `OfflineExplainer.kt`): splits the
 * sentence into punctuation-delimited phrases, keeps the script's own furigana and shows the
 * official CK-GAL translation.
 */
export const OfflineExplainer = {
  MODEL: 'offline',

  build(req: ExplainRequest, now = 0): SentenceExplanation {
    const s = req.sentence;
    const chunks: SemanticChunk[] = [];
    const ruby = RubyBuilder.overlayScriptRuby(s, RubyBuilder.plainRuns(s, 0), req.scriptRuby ?? []);
    let i = 0;
    const step = (k: number) => (s.codePointAt(k)! > 0xffff ? 2 : 1);
    while (i < s.length) {
      while (i < s.length && JapaneseText.isPunctuationOrSpace(s.codePointAt(i)!)) i += step(i);
      const start = i;
      while (i < s.length && !JapaneseText.isPunctuationOrSpace(s.codePointAt(i)!)) i += step(i);
      if (i > start) {
        const span = { start, end: i };
        const surface = s.substring(start, i);
        const chunkRuby = RubyBuilder.sliceRuby(ruby, span);
        chunks.push({
          id: `c${chunks.length}`,
          span,
          alignment: 'EXACT',
          surface,
          reading: chunkRuby.map((t) => t.ruby ?? t.base).join(''),
          ruby: chunkRuby,
          textbookForm: surface,
          spokenEvolution: null,
          role: Wa2I18n.s.aiOfflineChunkRole,
          meaning: Wa2I18n.s.aiOfflineChunkMeaning,
          nuance: null,
          vocabIds: [],
        });
      }
    }
    const off = req.officialCnTranslation ?? null;
    return {
      id: `offline_${ExplainCache.sha256Hex(s).slice(0, 16)}`,
      sentence: s,
      ruby,
      translation: off !== null && !isBlank(off) ? off : Wa2I18n.s.aiOfflineTranslationFallback,
      literalTranslation: null,
      officialCnTranslation: off,
      officialTranslationNote: null,
      chunks,
      vocab: [],
      grammar: [],
      register: null,
      tone: null,
      speakerJp: req.speakerJp ?? null,
      speakerCn: req.speakerCn ?? null,
      model: 'offline',
      promptVersion: PROMPT_VERSION,
      createdAt: now,
      fromCache: false,
      usage: null,
    };
  },
};
