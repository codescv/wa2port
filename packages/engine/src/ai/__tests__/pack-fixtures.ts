/**
 * Shared test fixtures for the AI / offline-pack suites: a full [PackEntry] / [AiPackMeta] with
 * Kotlin-style default arguments.
 */
import type { AiPackMeta, PackEntry } from '../offline-ai-pack.js';
import { OfflineAiPack } from '../offline-ai-pack.js';

export function packEntry(p: Partial<PackEntry> & Pick<PackEntry, 'sentenceHash' | 'sentenceLength'>): PackEntry {
  return {
    translation: '',
    literalTranslation: null,
    officialTranslationNote: null,
    noteCnHash: 0,
    register: null,
    tone: null,
    ruby: [],
    chunks: [],
    grammar: [],
    ...p,
  };
}

/** `AiPackMeta(packVersion, promptVersion, model, createdAt, sceneCount, occurrenceCount, entryCount)`. */
export function aiPackMeta(
  packVersion: string,
  promptVersion: string,
  model: string,
  createdAt: number,
  sceneCount: number,
  occurrenceCount: number,
  entryCount: number,
  extra: Partial<AiPackMeta> = {},
): AiPackMeta {
  return {
    packVersion,
    promptVersion,
    model,
    createdAt,
    sceneCount,
    occurrenceCount,
    entryCount,
    formatVersion: OfflineAiPack.FORMAT_VERSION,
    cleanRoom: true,
    description: null,
    ...extra,
  };
}
