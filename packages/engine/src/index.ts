export const ENGINE_CONTRACT_VERSION = 1;

// ---- frozen contracts (coordinator-owned type modules)
export * from './text/types.js';
export * from './script/types.js';
export * from './engine/types.js';
export * from './archive/resource-source.js';
export * from './ai/ai-types.js';

// ---- bundled data
export * from './data/engine-data.js';

// ---- utilities
export { base64Decode, base64Encode, base64UrlDecode, base64UrlEncode } from './util/base64.js';
export { BitSet } from './util/bitset.js';
export * from './util/json.js';
export { utf8Decode, utf8Encode, utf8Length } from './util/kt.js';

// ---- archive
export * from './archive/okumura-lzss.js';
export * from './archive/kcap-archive.js';
export * from './archive/lac-archive.js';
export * from './archive/asset-index.js';
export * from './archive/wa2-assets.js';

// ---- text
export * from './text/cp932.js';
export * from './text/wa2-font-map.js';
export * from './text/bilingual-text.js';

// ---- script
export * from './script/value.js';
export * from './script/function-table.js';
export * from './script/lscr-program.js';
export * from './script/lscr-vm.js';
export * from './script/scenario-store.js';

// ---- image
export * from './image/wa2-image.js';
export * from './image/tga-decoder.js';
export * from './image/bmp-decoder.js';
export * from './image/amp-lut.js';

// ---- engine
export * from './engine/stage-state.js';
// `ReadTracker` / `SystemData` are frozen contract interfaces (engine/types.ts); the concrete
// Kotlin-equivalent classes are exported as `*Impl` so the contract names stay intact.
export {
  DEFAULT_AUDIO,
  GFLAG_COUNT,
  ReadTracker as ReadTrackerImpl,
  SaveDataCodec,
  SystemData as SystemDataImpl,
  decodeSaveData,
  loopKeys,
  loopsWith,
  normalizeCrossPlatformSaveJson,
  paramsWith,
  parseSystemDataJson,
  saveDataFromJson,
  saveDataToJson,
  saveDataToJsonElement,
  systemDataJsonToString,
} from './engine/save-data.js';
export * from './engine/wa2-engine.js';
export * from './engine/headless-runner.js';

// ---- text layout / furigana
export * from './text/message-layout.js';
export * from './text/deck-layout.js';
export * from './text/furigana-pack.js';

// ---- gallery
export * from './gallery/cg-gallery.js';
export * from './gallery/bgm-gallery.js';
export * from './gallery/scene-replay.js';

// ---- i18n
export * from './i18n/app-language.js';
export * from './i18n/strings.js';
export { Wa2StringsZh } from './i18n/strings-zh.js';
export { Wa2StringsEn } from './i18n/strings-en.js';
export { Wa2StringsJa } from './i18n/strings-ja.js';

// ---- sync
export * from './sync/md5.js';
export * from './sync/cloud-sync-core.js';
export * from './sync/latest-save-label.js';

// ---- diagnostics
export * from './diag/log-redactor.js';
export * from './diag/diagnostic-log.js';
export * from './diag/bridge-log-policy.js';

// ---- AI
export * from './ai/ai-model.js';
export * from './ai/japanese-text.js';
export * from './ai/sentence-text.js';
export * from './ai/glyph-hit.js';
export * from './ai/span-align.js';
export * from './ai/ruby-builder.js';
export * from './ai/wa2-explain-prompts.js';
export * from './ai/explain-json-codec.js';
export * from './ai/explain-cache.js';
export * from './ai/ai-endpoints.js';
export * from './ai/ai-settings-codec.js';
export * from './ai/service-account-jwt.js';
export * from './ai/ai-client.js';
export * from './ai/offline-ai-pack.js';
export * from './ai/offline-explainer.js';
export * from './ai/ai-sample.js';
export * from './ai/ai-pack-downloader.js';
export * from './ai/ai-pack-corpus.js';

// ---- misc utilities
export { sha256, sha256Hex, Sha256 } from './util/sha256.js';
export { KEY_ORDER, keyOrderOf, withKeyOrder } from './util/jhashmap.js';
export { zonedParts, formatIsoLocalOffset } from './util/time.js';
