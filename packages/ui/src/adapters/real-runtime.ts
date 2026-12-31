import {
  AiClient,
  AiPackDownloader,
  AiPackEndpointConfig,
  AiPersonas,
  BgmGallery,
  BilingualTextDecoder,
  CgGallery,
  CnCellTable,
  DEFAULT_STAGE,
  FuriganaOverlay,
  FuriganaPack,
  OfflineAiPack,
  OfflineExplainer,
  SceneReplayGallery,
  SystemDataImpl,
  Wa2Assets,
  Wa2Engine,
  Wa2I18n,
  emptyRichText,
  formalityLevel,
  memoryPackSource,
  saveDataFromJson,
  saveDataToJson,
  type AiPackRemoteInfo,
  type AiProviderSettings,
  type ChoiceOption,
  type DialogueLine,
  type EngineEvent,
  type LineRef,
  type PackByteSource,
  type ResourceSource,
  type RichText,
  type SaveData,
  type SentenceExplanation,
  type SkipMode,
  type StageState,
  type TextItem,
  type TextLang,
  type VoiceRef,
  type Wa2EngineApi,
  type WaitState,
} from '@wa2port/engine';
import type { Yuv420Frame } from '@wa2port/movie-wasm';
import wa2VorbisWasmUrl from '@wa2port/movie-wasm/dist/wa2vorbis.wasm?url';
import {
  AUTO_SLOT as STORE_AUTO_SLOT,
  CANONICAL_SECRET_KEYS,
  CloudSyncManager,
  DEFAULT_SETTINGS_V2,
  FileListResourceSource,
  QUICK_SLOT as STORE_QUICK_SLOT,
  SaveStore,
  SettingsStore,
  WEB_OFFLINE_AI_PACK_REL_PATH,
  normalizeSettingsV2,
  saveFileNameForSlot,
  type OtaStatus,
  type PlatformServices,
  type SettingsV2,
  type StageRenderer,
  type SyncUiState,
  type Wa2AudioEngine,
  type WebPlatformServices,
} from '@wa2port/platform';
import { WebAudioEngine } from '../audio/audio-engine.js';
import { MainThreadIoProxyServer } from '../io/io-proxy-server.js';
import type { WorkerIoMessageEndpoint } from '../io/protocol.js';
import { GlyphAtlasText } from '../stage/glyph-atlas.js';
import { WebGlStageRenderer } from '../stage/stage-renderer.js';
import { ImageDecodeClient } from '../workers/image-decode-client.js';
import {
  ensureEngineDataInstalled,
  getFuriganaDataVersion,
  onFuriganaDataReady,
} from './engine-data-loader.js';
import {
  buildSyntheticPreflightRows,
  generateSyntheticSvgDataUrl,
} from './mock-runtime.js';
import { MovieController } from './movie-controller.js';
import {
  AUTO_SLOT as UI_AUTO_SLOT,
  QUICK_SLOT as UI_QUICK_SLOT,
  extractAiSentenceFromRich,
  extractOfficialCnFromRich,
  extractPlainTextFromRich,
  extractSpeakerFromRich,
  type AiBreakdownData,
  type AiTestResult,
  type BgmTrackItem,
  type CgCardEntry,
  type CloudSyncUiState,
  type MountAssetsResult,
  type OfflinePackUiState,
  type PakPreflightRow,
  type RuntimeHydrationPayload,
  type SaveSlotMeta,
  type SceneReplayItem,
  type SyncConflictItem,
  type Wa2UiRuntime,
} from './types.js';

function uiSlotToStoreSlot(uiSlot: number): number {
  if (uiSlot === UI_AUTO_SLOT) return STORE_AUTO_SLOT;
  if (uiSlot === UI_QUICK_SLOT) return STORE_QUICK_SLOT;
  return uiSlot;
}

function storeSlotToUiSlot(storeSlot: number): number {
  if (storeSlot === STORE_AUTO_SLOT) return UI_AUTO_SLOT;
  if (storeSlot === STORE_QUICK_SLOT) return UI_QUICK_SLOT;
  return storeSlot;
}

function stringToCodePoints(str: string): Int32Array {
  const cps: number[] = [];
  for (const ch of str) {
    cps.push(ch.codePointAt(0) ?? 32);
  }
  return Int32Array.from(cps);
}

function decodeCodesToUnicode(codes: Int32Array, lang: TextLang, decoder: BilingualTextDecoder): Int32Array {
  let str = '';
  for (let i = 0; i < codes.length; i++) {
    str += decoder.char(codes[i]!, lang);
  }
  return stringToCodePoints(str);
}

/**
 * Converts engine-coded `RichText` (CP932 JP / pseudo-SJIS CN cell codes) into Unicode codepoint
 * `RichText` for React `<ruby>` / DOM rendering, applying `FuriganaOverlay` on JP body text first.
 */
function convertEngineRichText(
  raw: RichText | null,
  lang: TextLang,
  decoder: BilingualTextDecoder,
  applyFurigana: boolean,
  offlinePack: OfflineAiPack | null,
  scene: string | null,
  token: number | null,
): RichText | null {
  if (!raw) return null;
  const enriched =
    lang === 'JP' && applyFurigana
      ? FuriganaOverlay.apply(raw, FuriganaPack.shared, decoder, 'ALL', offlinePack, scene, token)
      : raw;

  const items: TextItem[] = [];
  for (const item of enriched.items) {
    if (item.kind === 'run') {
      items.push({
        kind: 'run',
        codes: decodeCodesToUnicode(item.codes, lang, decoder),
        size: item.size,
        style: item.style,
      });
    } else if (item.kind === 'ruby') {
      items.push({
        kind: 'ruby',
        base: decodeCodesToUnicode(item.base, lang, decoder),
        reading: decodeCodesToUnicode(item.reading, 'JP', decoder),
        size: item.size,
        auto: item.auto,
      });
    } else {
      items.push(item);
    }
  }
  return {
    items,
    isEmpty: items.length === 0,
    baseCodes: () => {
      const out: number[] = [];
      for (const it of items) {
        if (it.kind === 'run') {
          for (let i = 0; i < it.codes.length; i++) out.push(it.codes[i]!);
        } else if (it.kind === 'ruby') {
          for (let i = 0; i < it.base.length; i++) out.push(it.base[i]!);
        }
      }
      return Int32Array.from(out);
    },
  };
}

function decodeDialogueLine(
  raw: DialogueLine,
  decoder: BilingualTextDecoder,
  offlinePack: OfflineAiPack | null,
): DialogueLine {
  return {
    ref: raw.ref,
    jp:
      convertEngineRichText(
        raw.jp,
        'JP',
        decoder,
        true,
        offlinePack,
        raw.ref.scene,
        raw.ref.token,
      ) ?? emptyRichText(),
    cn: convertEngineRichText(raw.cn, 'CN', decoder, false, null, null, null),
    speakerJp: convertEngineRichText(raw.speakerJp, 'JP', decoder, false, null, null, null),
    speakerCn: convertEngineRichText(raw.speakerCn, 'CN', decoder, false, null, null, null),
    read: raw.read,
  };
}

function decodeChoiceOption(raw: ChoiceOption, decoder: BilingualTextDecoder): ChoiceOption {
  return {
    token: raw.token,
    jp: convertEngineRichText(raw.jp, 'JP', decoder, true, null, null, null) ?? emptyRichText(),
    cn: convertEngineRichText(raw.cn, 'CN', decoder, false, null, null, null),
  };
}

function formatMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function buildRealPreflightRows(assets: Wa2Assets): readonly PakPreflightRow[] {
  const kcapRow = (
    id: string,
    fileName: string,
    descKey: PakPreflightRow['descKey'],
    required: boolean,
    name: string,
  ): PakPreflightRow => {
    const f = assets.file(fileName);
    const arc = assets.kcap(name, false);
    const present = f !== null || arc !== null;
    const sizeBytes = f?.size ?? 0;
    const entryCount = arc?.entries.length ?? 0;
    return {
      id,
      fileName,
      descKey,
      required,
      present,
      sizeBytes,
      entryCount,
      detail: present
        ? `KCAP · ${entryCount} entries · ${formatMb(sizeBytes)}`
        : 'Missing',
    };
  };

  const lacRow = (
    id: string,
    fileName: string,
    descKey: PakPreflightRow['descKey'],
    required: boolean,
    name: string,
  ): PakPreflightRow => {
    const f = assets.file(fileName);
    const arc = assets.lac(name, false);
    const present = f !== null || arc !== null;
    const sizeBytes = f?.size ?? 0;
    const entryCount = arc?.entries.length ?? 0;
    return {
      id,
      fileName,
      descKey,
      required,
      present,
      sizeBytes,
      entryCount,
      detail: present
        ? `LAC · ${entryCount} entries · ${formatMb(sizeBytes)}`
        : 'Missing',
    };
  };

  const fnt = assets.file('fnt.pak');
  const fon = assets.file('fon.pak');
  const fontPresent = fnt !== null || fon !== null;
  const fontSize = (fnt?.size ?? 0) + (fon?.size ?? 0);
  const fontCount = (assets.kcap('fnt', false)?.files.length ?? 0) + (assets.kcap('fon', false)?.files.length ?? 0);

  const allPaks = assets.allPakFiles();
  const icPaks = allPaks.filter((p) => p.relPath.toLowerCase().startsWith('ic/'));
  const icBytes = icPaks.reduce((sum, p) => sum + p.size, 0);
  const mvPaks = allPaks.filter((p) => {
    const base = p.relPath.split('/').pop()?.toLowerCase() ?? '';
    return base.startsWith('mv') && base.endsWith('.pak');
  });
  const mvBytes = mvPaks.reduce((sum, p) => sum + p.size, 0);

  return [
    kcapRow('script', 'script.pak', 'pakDescScriptJp', true, 'script'),
    kcapRow('ck-gal', 'ck-gal.pak', 'pakDescScriptCn', false, 'ck-gal'),
    kcapRow('bak', 'bak.pak', 'pakDescBak', true, 'bak'),
    kcapRow('grp', 'grp.pak', 'pakDescGrp', true, 'grp'),
    kcapRow('char', 'char.pak', 'pakDescChar', true, 'char'),
    lacRow('bgm', 'BGM.PAK', 'pakDescBgm', true, 'bgm'),
    lacRow('se', 'SE.PAK', 'pakDescSe', true, 'se'),
    {
      id: 'font',
      fileName: 'fnt.pak / fon.pak',
      descKey: 'pakDescFont',
      required: true,
      present: fontPresent,
      sizeBytes: fontSize,
      entryCount: fontCount,
      detail: fontPresent
        ? `${[fnt ? 'fnt.pak' : '', fon ? 'fon.pak' : ''].filter(Boolean).join(' + ')} · ${formatMb(fontSize)}`
        : 'Missing',
    },
    lacRow('voice', 'VOICE.PAK', 'pakDescVoice', false, 'voice'),
    {
      id: 'ic',
      fileName: 'IC/*.pak',
      descKey: 'pakDescIc',
      required: false,
      present: icPaks.length > 0,
      sizeBytes: icBytes,
      entryCount: icPaks.length,
      detail: icPaks.length > 0 ? `${icPaks.length} archives · ${formatMb(icBytes)}` : 'Optional',
    },
    {
      id: 'mv',
      fileName: 'mv*.pak',
      descKey: 'pakDescMovies',
      required: false,
      present: mvPaks.length > 0,
      sizeBytes: mvBytes,
      entryCount: mvPaks.length,
      detail: mvPaks.length > 0 ? `${mvPaks.length} movies · ${formatMb(mvBytes)}` : 'Optional',
    },
  ];
}

function buildRealCgCatalog(assets: Wa2Assets): readonly CgCardEntry[] {
  const gallery = CgGallery.fromAssets(assets);
  return gallery.groups.map((g, i) => ({
    id: g.id,
    record: g.record >= 0 ? g.record : i,
    category: g.category === 'IC' ? 'IC' : 'CC',
    variations: g.variations,
    accentHue: (195 + i * 17) % 360,
  }));
}

function buildRealBgmCatalog(assets: Wa2Assets | null): readonly BgmTrackItem[] {
  return BgmGallery.tracks.map((t) => {
    const idStr = String(t.bgmId).padStart(3, '0');
    const hasIntroLoop = assets ? assets.audio('BGM', `BGM_${idStr}_A.OGG`) !== null : false;
    return {
      slotNumber: t.slotNumber,
      bgmId: t.bgmId,
      page: t.page,
      titleJp: t.titleJp,
      creditsJp: t.creditsJp,
      hasIntroLoop,
    };
  });
}

function buildRealReplayCatalog(): readonly SceneReplayItem[] {
  return SceneReplayGallery.entries.map((e, i) => ({
    slotNumber: e.slotNumber,
    scriptName: e.scriptName,
    gflagId: e.gflagId,
    thumbCgId: e.thumbCgId,
    category: e.category,
    heroineJp: e.heroineJp,
    heroineCn: e.heroineCn,
    titleJp: e.titleJp,
    titleCn: e.titleCn,
    accentHue: (205 + i * 19) % 360,
  }));
}

function mapSyncStateToUi(state: SyncUiState): CloudSyncUiState {
  const conflicts: SyncConflictItem[] = state.pendingConflicts.map((c) => {
    const displayLabel =
      c.slot === STORE_AUTO_SLOT
        ? 'AUTO'
        : c.slot === STORE_QUICK_SLOT
          ? 'QUICK'
          : c.slot !== null
            ? `No.${String(c.slot).padStart(2, '0')}`
            : c.relativePath;
    return {
      id: c.relativePath,
      relativePath: c.relativePath,
      displayLabel,
      reason: c.reason,
      local: {
        exists: c.local.exists,
        timestampMs: c.local.timestampMs,
        timestampReliable: c.local.timestampReliable,
        scene: c.local.scene,
        previewJp: c.local.previewJp,
        previewCn: c.local.previewCn,
        thumbnailBase64: c.local.thumbnailBase64,
        isLocked: c.local.isLocked,
      },
      remote: {
        exists: c.remote.exists,
        timestampMs: c.remote.timestampMs,
        timestampReliable: c.remote.timestampReliable,
        scene: c.remote.scene,
        previewJp: c.remote.previewJp,
        previewCn: c.remote.previewCn,
        thumbnailBase64: c.remote.thumbnailBase64,
        isLocked: c.remote.isLocked,
      },
    };
  });

  const lastSummary = state.lastResult
    ? `↑${state.lastResult.uploaded} ↓${state.lastResult.downloaded}`
    : null;

  return {
    activeProvider: state.activeProvider === 'WEBDAV' ? 'webdav' : 'google-drive',
    driveSignedIn: state.isSignedIn,
    driveSigningIn: state.isSigningIn,
    driveTokenExpired: state.needsSignIn,
    driveAccountEmail: state.accountEmail,
    webDavConnected: state.isWebDavConnected,
    webDavTesting: state.isTestingWebDav,
    webDavUrl: state.webDavUrl,
    webDavUsername: state.webDavUsername,
    hasWebDavPassword: state.hasWebDavPassword,
    isSyncing: state.isSyncing,
    progressMessage: state.progressMessage,
    lastSyncedAtMs: state.lastSyncedAtMs,
    lastSummary,
    lastError: state.lastError,
    conflicts,
    isResolvingConflict: state.isResolvingConflict,
  };
}

function explanationToBreakdownData(
  expl: SentenceExplanation,
  line: DialogueLine,
  source: AiBreakdownData['source'],
): AiBreakdownData {
  return {
    lineKey: `${line.ref.scene}:${line.ref.token}`,
    jpText: expl.sentence,
    cnText: expl.officialCnTranslation ?? extractOfficialCnFromRich(line.cn),
    speakerJp: expl.speakerJp,
    speakerCn: expl.speakerCn,
    ruby: expl.ruby.map((r) => ({
      base: r.base,
      ruby: r.ruby,
      startChar: r.span.start,
      endChar: r.span.end,
    })),
    translationCn: expl.translation,
    literalCn: expl.literalTranslation ?? expl.translation,
    chunks: expl.chunks.map((c) => ({
      id: c.id,
      surface: c.surface,
      startChar: c.span.start,
      endChar: c.span.end,
      textbookForm: c.textbookForm,
      spokenEvolution: c.spokenEvolution ? `${c.spokenEvolution.kind} · ${c.spokenEvolution.derivation}` : c.surface,
      formality: c.spokenEvolution ? formalityLevel(c.spokenEvolution) : 3,
      explanationCn: c.nuance ? `${c.meaning}（${c.nuance}）` : c.meaning,
    })),
    vocab: expl.vocab.map((v) => ({
      word: v.lemma || v.surface,
      reading: v.lemmaReading,
      partOfSpeech: v.partOfSpeech,
      meaningCn: v.meaning,
    })),
    grammar: expl.grammar.map((g) => ({
      pattern: g.pattern,
      meaningCn: g.explanation,
      nuanceCn: g.jlpt ?? '',
    })),
    source,
  };
}

function buildAiProviderSettings(
  settings: SettingsV2,
  secrets: RuntimeHydrationPayload['aiSecrets'],
): AiProviderSettings {
  return {
    ...settings.ai,
    geminiApiKey: secrets.geminiApiKey,
    vertexServiceAccountJson: secrets.vertexServiceAccountJson,
    vertexAccessToken: secrets.vertexAccessToken,
    vertexApiKey: secrets.vertexApiKey,
    openaiApiKey: secrets.openAIApiKey,
    extraHeaders: secrets.extraHeaders,
  };
}

let cachedVorbisWasmBytes: Uint8Array | null = null;

async function fetchVorbisWasmBytesIfCapacitor(): Promise<ArrayBuffer | null> {
  if (typeof window === 'undefined' || window.location?.protocol !== 'capacitor:') {
    return null;
  }
  if (!cachedVorbisWasmBytes) {
    const url = new URL(wa2VorbisWasmUrl, window.location.href).href;
    const res = await fetch(url);
    if (!res.ok) return null;
    cachedVorbisWasmBytes = new Uint8Array(await res.arrayBuffer());
  }
  const copy = new Uint8Array(cachedVorbisWasmBytes.byteLength);
  copy.set(cachedVorbisWasmBytes);
  return copy.buffer;
}

function createRealAudioWorker(): { endpoint: WorkerIoMessageEndpoint; dispose: () => void } {
  const worker = new Worker(new URL('./wa2-audio-worker.ts', import.meta.url), { type: 'module' });
  if (typeof window !== 'undefined' && window.location?.protocol === 'capacitor:') {
    worker.postMessage({ type: 'wasmInitPending' });
    void fetchVorbisWasmBytesIfCapacitor()
      .then((buf) => {
        if (buf) {
          worker.postMessage({ type: 'wasmBinary', buffer: buf }, [buf]);
        }
      })
      .catch(() => {});
  }
  return {
    endpoint: worker as unknown as WorkerIoMessageEndpoint,
    dispose: () => worker.terminate(),
  };
}

/**
 * Production `Wa2UiRuntime` wiring all real WA2Port subsystems across Web, Android, and iOS:
 * - `@wa2port/engine` (`Wa2Engine`, `Wa2Assets`, `SystemDataImpl`, `ReadTrackerImpl`, `AiClient`, `OfflineAiPack`, galleries)
 * - WebGL2 `WebGlStageRenderer` + `ImageDecodeClient` + `GlyphAtlasText`
 * - Streaming 3-bus `WebAudioEngine` wired to real `wa2vorbis.wasm` via `MainThreadIoProxyServer`
 * - `MovieController` wired to `wa2movie.wasm` via `MainThreadIoProxyServer`
 * - `SettingsStore`, `SaveStore`, `CloudSyncManager`, 6-step `runLegacyMigrationIfNeeded`, passive OTA status
 */
export function createRealUiRuntime(platform: PlatformServices): Wa2UiRuntime {
  const isIos = platform.capabilities.platform === 'ios';
  const settingsStore = new SettingsStore(platform);
  const saveStore = new SaveStore(platform);
  const system = new SystemDataImpl();
  const textDecoder = new BilingualTextDecoder();

  let currentSettings: SettingsV2 = DEFAULT_SETTINGS_V2;
  let currentSecrets: RuntimeHydrationPayload['aiSecrets'] = {
    geminiApiKey: '',
    vertexServiceAccountJson: '',
    vertexAccessToken: '',
    vertexApiKey: '',
    openAIApiKey: '',
    extraHeaders: '',
  };

  let assets: Wa2Assets | null = null;
  let ioServer: MainThreadIoProxyServer | null = null;
  let imageDecoder: ImageDecodeClient | null = null;
  let activeRenderer: WebGlStageRenderer | null = null;
  let attachedCanvas: HTMLCanvasElement | null = null;
  let activeAudio: WebAudioEngine | null = null;
  let glyphAtlas: GlyphAtlasText | null = null;
  let rawEngine: Wa2Engine | null = null;
  let offlinePack: OfflineAiPack | null = null;
  let offlinePackLastError: string | null = null;
  let packOpGen = 0;
  let pendingPackDelete: Promise<void> = Promise.resolve();

  const OFFLINE_PACK_PART_REL_PATH = `${WEB_OFFLINE_AI_PACK_REL_PATH}.part`;
  const OFFLINE_PACK_ETAG_REL_PATH = `${WEB_OFFLINE_AI_PACK_REL_PATH}.part.etag`;

  let cgCatalog: readonly CgCardEntry[] = [];
  let bgmCatalog: readonly BgmTrackItem[] = buildRealBgmCatalog(null);
  const replayCatalog: readonly SceneReplayItem[] = buildRealReplayCatalog();

  let persistenceChain: Promise<void> = Promise.resolve();
  let lastDecodedLineKey = '';
  let lastDecodedLineVersion = -1;
  let lastDecodedLine: DialogueLine | null = null;
  let lastChoicesRef: readonly ChoiceOption[] | null = null;
  let lastDecodedChoices: readonly ChoiceOption[] = [];
  let offFurigana: (() => void) | null = null;
  let offSync: (() => void) | null = null;
  let offVisibility: (() => void) | null = null;

  // Gallery thumbnail object URL cache: large enough (>= 320) to hold all 149 CG cards / 272 variants
  // + 24 replay thumbnails simultaneously without revoking mounted `<img>` URLs mid-scroll; cleared on
  // gallery unmount (`clearGalleryImageCache`) and asset unmount (`disposeMountedAssets`).
  const galleryBlobUrls = new Map<string, string>();
  const galleryBlobInflight = new Map<string, Promise<string | null>>();
  const GALLERY_URL_MAX = 320;
  let legacyMigrationFailed = false;

  const lastExplanationByKey = new Map<string, SentenceExplanation>();

  const cloudSyncManager = new CloudSyncManager({
    platform,
    getWebClientId: () =>
      currentSettings.webGoogleClientId.trim() || platform.capabilities.defaultGoogleClientId,
  });

  const enqueuePersist = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = persistenceChain.then(fn, fn);
    persistenceChain = next.then(
      () => {},
      () => {},
    );
    return next;
  };

  const clearGalleryBlobUrls = () => {
    for (const url of galleryBlobUrls.values()) {
      URL.revokeObjectURL(url);
    }
    galleryBlobUrls.clear();
    galleryBlobInflight.clear();
  };

  const decodeTgaToBlobUrl = (dir: string, file: string): Promise<string | null> => {
    const key = `${dir.toLowerCase()}/${file.toLowerCase()}`;
    const cached = galleryBlobUrls.get(key);
    if (cached) {
      galleryBlobUrls.delete(key);
      galleryBlobUrls.set(key, cached);
      return Promise.resolve(cached);
    }
    const inflight = galleryBlobInflight.get(key);
    if (inflight) return inflight;
    if (!assets || !imageDecoder || typeof document === 'undefined') {
      return Promise.resolve(null);
    }

    const activeAssets = assets;
    const activeDecoder = imageDecoder;
    const task = (async (): Promise<string | null> => {
      try {
        const raw = await activeAssets.read(dir, file);
        if (!raw) return null;
        const decoded = await activeDecoder.decodeBytes('tga', raw, { premultiply: false });
        const canvas = document.createElement('canvas');
        canvas.width = decoded.width;
        canvas.height = decoded.height;
        const ctx = canvas.getContext('2d');
        if (!ctx) return null;
        const imgData = ctx.createImageData(decoded.width, decoded.height);
        imgData.data.set(decoded.data);
        ctx.putImageData(imgData, 0, 0);
        const blob = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.85),
        );
        if (!blob) return null;
        const url = URL.createObjectURL(blob);
        galleryBlobUrls.set(key, url);
        while (galleryBlobUrls.size > GALLERY_URL_MAX) {
          const oldestKey = galleryBlobUrls.keys().next().value;
          if (oldestKey !== undefined) {
            const oldestUrl = galleryBlobUrls.get(oldestKey);
            galleryBlobUrls.delete(oldestKey);
            if (oldestUrl) URL.revokeObjectURL(oldestUrl);
          }
        }
        return url;
      } catch {
        return null;
      } finally {
        galleryBlobInflight.delete(key);
      }
    })();
    galleryBlobInflight.set(key, task);
    return task;
  };

  const disposeMountedAssets = () => {
    clearGalleryBlobUrls();
    activeAudio?.dispose();
    activeAudio = null;
    if (activeRenderer) {
      activeRenderer.detach();
      activeRenderer = null;
    }
    glyphAtlas?.dispose();
    glyphAtlas = null;
    imageDecoder?.dispose();
    imageDecoder = null;
    ioServer?.dispose();
    ioServer = null;
    rawEngine = null;
    assets = null;
    lastDecodedLineKey = '';
    lastDecodedLine = null;
    lastChoicesRef = null;
    lastDecodedChoices = [];
  };

  // Stable proxy StageRenderer so React components keep one identity across dynamic asset mounts.
  const rendererProxy: StageRenderer = {
    attach(canvas: HTMLCanvasElement): void {
      attachedCanvas = canvas;
      if (activeRenderer) {
        activeRenderer.attach(canvas);
        if (rawEngine) {
          void activeRenderer.setStage(rawEngine.stage);
        }
      }
    },
    detach(): void {
      attachedCanvas = null;
      activeRenderer?.detach();
    },
    async setStage(stage: StageState): Promise<void> {
      if (activeRenderer) {
        await activeRenderer.setStage(stage);
      }
    },
    renderFrame(nowMs: number): void {
      activeRenderer?.renderFrame(nowMs);
    },
    renderMovieFrame(frame: Yuv420Frame): void {
      activeRenderer?.renderMovieFrame(frame);
    },
    clearMovieFrame(): void {
      activeRenderer?.clearMovieFrame();
    },
    captureThumbnail(): string | null {
      return activeRenderer?.captureThumbnail() ?? null;
    },
    trimMemory(targetBytes: number): void {
      activeRenderer?.trimMemory(targetBytes);
    },
    getMemoryStats() {
      return (
        activeRenderer?.getMemoryStats() ?? {
          gpuBytes: 0,
          cpuBytes: 0,
          budgetBytes: isIos ? 96 * 1024 * 1024 : 128 * 1024 * 1024,
          textureCount: 0,
        }
      );
    },
  };

  // Stable proxy Wa2AudioEngine so store actions always hit the currently mounted audio graph.
  const audioProxy: Wa2AudioEngine = {
    async unlock(): Promise<void> {
      await activeAudio?.unlock();
    },
    setVolumes(bgm: number, se: number, voice: number): void {
      activeAudio?.setVolumes(bgm, se, voice);
    },
    handle(event: EngineEvent): void {
      activeAudio?.handle(event);
    },
    replayVoice(ref: VoiceRef): void {
      activeAudio?.replayVoice(ref);
    },
    get isVoicePlaying(): boolean {
      return activeAudio?.isVoicePlaying ?? false;
    },
    pause(): void {
      activeAudio?.pause();
    },
    resume(): void {
      activeAudio?.resume();
    },
    stopAll(): void {
      activeAudio?.stopAll();
    },
    getMemoryStats() {
      return (
        activeAudio?.getMemoryStats() ?? {
          pcmLruBytes: 0,
          streamRingBytes: 0,
          budgetBytes: 48 * 1024 * 1024,
        }
      );
    },
    dispose(): void {
      activeAudio?.dispose();
    },
  };

  // Stable proxy Wa2EngineApi decoding engine glyph codes to Unicode + FuriganaOverlay.
  const engineProxy: Wa2EngineApi = {
    start(sceneName: string): boolean {
      if (!rawEngine) return false;
      const ok = rawEngine.start(sceneName);
      if (ok) rawEngine.update(0);
      lastDecodedLineKey = '';
      lastDecodedLine = null;
      return ok;
    },
    startReplay(slotNumber: number, fallbackScript?: string): boolean {
      if (!rawEngine) return false;
      const ok = rawEngine.startReplay(slotNumber, fallbackScript);
      if (ok) rawEngine.update(0);
      lastDecodedLineKey = '';
      lastDecodedLine = null;
      return ok;
    },
    update(deltaMs: number): WaitState | null {
      if (!rawEngine) return null;
      return rawEngine.update(deltaMs);
    },
    advance(): void {
      if (!rawEngine) return;
      rawEngine.advance();
      rawEngine.update(0);
    },
    choose(index: number): void {
      if (!rawEngine) return;
      rawEngine.choose(index);
      rawEngine.update(0);
    },
    movieFinished(): void {
      if (!rawEngine) return;
      rawEngine.movieFinished();
      rawEngine.update(0);
    },
    drainEvents(): EngineEvent[] {
      return rawEngine ? rawEngine.drainEvents() : [];
    },
    resolve(ref: LineRef): DialogueLine {
      if (!rawEngine) {
        return {
          ref,
          jp: emptyRichText(),
          cn: null,
          speakerJp: null,
          speakerCn: null,
          read: false,
        };
      }
      return decodeDialogueLine(rawEngine.resolve(ref), textDecoder, offlinePack);
    },
    plain(text: RichText | null, lang: TextLang, ruby?: boolean): string {
      return rawEngine ? rawEngine.plain(text, lang, ruby) : extractPlainTextFromRich(text);
    },
    save(thumbnailBase64?: string | null): SaveData {
      if (!rawEngine) {
        return {
          version: 1,
          timestamp: Date.now(),
          scene: '1001',
          previewJp: '',
          previewCn: '',
          vm: {
            script: '1001',
            pc: 0,
            callStack: [],
            switchStack: [],
            globals: [],
            locals: {},
            wait: null,
          },
          stage: DEFAULT_STAGE,
          audio: { bgmTrack: 0, bgmVolume: 255, loops: {} },
          message: null,
          voiceScene: 0,
          speakerToken: -1,
          pendingChoices: [],
          backlog: [],
          thumbnail: thumbnailBase64 ?? null,
        };
      }
      return rawEngine.save(thumbnailBase64 ?? null);
    },
    load(data: SaveData): void {
      if (!rawEngine) return;
      rawEngine.load(data);
      rawEngine.update(0);
      lastDecodedLineKey = '';
      lastDecodedLine = null;
    },
    get scene(): string {
      return rawEngine?.scene ?? '1001';
    },
    get stage(): StageState {
      return rawEngine?.stage ?? DEFAULT_STAGE;
    },
    get currentLine(): DialogueLine | null {
      const raw = rawEngine?.currentLine ?? null;
      if (!raw) return null;
      const key = `${raw.ref.scene}:${raw.ref.token}:${raw.ref.lineNo}:${raw.read ? 1 : 0}`;
      const fVer = getFuriganaDataVersion();
      if (key === lastDecodedLineKey && fVer === lastDecodedLineVersion && lastDecodedLine) {
        return lastDecodedLine;
      }
      lastDecodedLineKey = key;
      lastDecodedLineVersion = fVer;
      lastDecodedLine = decodeDialogueLine(raw, textDecoder, offlinePack);
      return lastDecodedLine;
    },
    get choices(): readonly ChoiceOption[] {
      const raw = rawEngine?.choices ?? [];
      if (raw === lastChoicesRef) return lastDecodedChoices;
      lastChoicesRef = raw;
      lastDecodedChoices = raw.map((c) => decodeChoiceOption(c, textDecoder));
      return lastDecodedChoices;
    },
    get backlog(): readonly LineRef[] {
      return rawEngine?.backlog ?? [];
    },
    get wait(): WaitState | null {
      return rawEngine?.wait ?? null;
    },
    get isEnded(): boolean {
      return rawEngine?.isEnded ?? false;
    },
    get willAutoAdvance(): boolean {
      return rawEngine?.willAutoAdvance ?? false;
    },
    get skipMode(): SkipMode {
      return rawEngine?.skipMode ?? 'OFF';
    },
    set skipMode(v: SkipMode) {
      if (rawEngine) rawEngine.skipMode = v;
    },
    get skipUnread(): boolean {
      return rawEngine?.skipUnread ?? false;
    },
    set skipUnread(v: boolean) {
      if (rawEngine) rawEngine.skipUnread = v;
    },
    get replayMode(): number {
      return rawEngine?.replayMode ?? 0;
    },
    set replayMode(v: number) {
      if (rawEngine) rawEngine.replayMode = v;
    },
    get eroMode(): number {
      return rawEngine?.eroMode ?? 0;
    },
    set eroMode(v: number) {
      if (rawEngine) rawEngine.eroMode = v;
    },
    get system() {
      return system;
    },
  };

  const loadAllSavesAndSystem = async (): Promise<{
    readonly saves: Readonly<Record<number, SaveSlotMeta>>;
    readonly lockedSlots: Readonly<Record<number, boolean>>;
  }> => {
    const sysRaw = await platform.readTextFile('system.json').catch(() => null);
    if (sysRaw) {
      try {
        system.loadJson(sysRaw);
      } catch {
        // Keep clean SystemData if system.json is corrupt.
      }
    }

    const lockedList = await saveStore.lockedSlots().catch(() => [] as number[]);
    const lockedSet = new Set(lockedList.map(storeSlotToUiSlot));
    const lockedSlots: Record<number, boolean> = {};
    for (const s of lockedSet) {
      if (s >= 0) lockedSlots[s] = true;
    }

    const metas = await saveStore.listMeta().catch(() => new Map());
    const saves: Record<number, SaveSlotMeta> = {};
    for (const [storeSlot, meta] of metas.entries()) {
      const uiSlot = storeSlotToUiSlot(storeSlot);
      const rel = `saves/${saveFileNameForSlot(storeSlot)}`;
      const raw = await platform.readTextFile(rel).catch(() => null);
      if (!raw) continue;
      let parsed: SaveData;
      try {
        parsed = saveDataFromJson(raw);
      } catch {
        continue;
      }
      saves[uiSlot] = {
        slot: uiSlot,
        timestamp: parsed.timestamp || meta.timestamp,
        scene: parsed.scene || meta.scene,
        previewJp: parsed.previewJp || meta.previewJp,
        previewCn: parsed.previewCn || meta.previewCn,
        thumbnail: parsed.thumbnail ?? meta.thumbnailBase64,
        locked: uiSlot >= 0 && Boolean(lockedSlots[uiSlot]),
        data: parsed,
      };
    }

    return { saves, lockedSlots };
  };

  const mountResourceSource = async (source: ResourceSource): Promise<MountAssetsResult> => {
    await ensureEngineDataInstalled();
    disposeMountedAssets();

    const openedAssets = await Wa2Assets.open(source);
    assets = openedAssets;

    const preflightRows = buildRealPreflightRows(openedAssets);
    const assetsReady = openedAssets.isValid;

    ioServer = new MainThreadIoProxyServer(source);
    imageDecoder = new ImageDecodeClient({ ioServer });
    activeRenderer = new WebGlStageRenderer({
      assets: openedAssets,
      decoder: imageDecoder,
      isIos,
    });
    if (attachedCanvas) {
      activeRenderer.attach(attachedCanvas);
    }

    activeAudio = new WebAudioEngine({
      assets: openedAssets,
      ioServer,
      ...(typeof Worker !== 'undefined'
        ? { createWorkerEndpoint: createRealAudioWorker }
        : { inProcessWorker: true }),
    });
    activeAudio.setVolumes(
      currentSettings.bgmVolume,
      currentSettings.seVolume,
      currentSettings.voiceVolume,
    );

    const activeDecoder = imageDecoder;
    glyphAtlas = new GlyphAtlasText({
      loadAtlasFile: (dir, name) => openedAssets.read(dir, name),
      decodeIndexedAlpha8: (bytes) => activeDecoder.decodeIndexedAlpha8(bytes),
      mapCnCell: (cell) => CnCellTable.shared.atlasCell(cell),
      decodeFallbackChar: (code, lang) => textDecoder.char(code, lang),
    });

    rawEngine = new Wa2Engine(openedAssets, {
      system,
      decoder: textDecoder,
    });

    cgCatalog = buildRealCgCatalog(openedAssets);
    bgmCatalog = buildRealBgmCatalog(openedAssets);

    return {
      assetsReady,
      assetLabel: source.displayLabel,
      preflightRows,
    };
  };

  const getOfflinePackPartialBytes = async (): Promise<number> => {
    if (typeof platform.statFile !== 'function') return 0;
    const partStat = await platform.statFile(OFFLINE_PACK_PART_REL_PATH).catch(() => null);
    return partStat && partStat.size > 0 ? partStat.size : 0;
  };

  const validateOpenedPack = async (pack: OfflineAiPack, checkBlocks: boolean): Promise<void> => {
    if (pack.entryCount <= 0) {
      throw new Error(Wa2I18n.s.errPackEmpty);
    }
    if (checkBlocks) {
      if ((await pack.entry(0)) === null) {
        throw new Error(Wa2I18n.s.errPackCorruptFirstBlock);
      }
      if ((await pack.entry(pack.entryCount - 1)) === null) {
        throw new Error(Wa2I18n.s.errPackCorruptLastBlock);
      }
    }
  };

  const openOfflinePackFromPlatform = async (checkBlocks: boolean): Promise<OfflineAiPack | null> => {
    let source: PackByteSource | null = null;
    if (typeof platform.openBinaryRangeSource === 'function') {
      source = await platform.openBinaryRangeSource(WEB_OFFLINE_AI_PACK_REL_PATH);
    } else {
      const bytes = await platform.readBinaryFile(WEB_OFFLINE_AI_PACK_REL_PATH);
      if (bytes && bytes.byteLength > 0) {
        source = memoryPackSource(bytes);
      }
    }
    if (!source || source.size <= 0) return null;
    const opened = await OfflineAiPack.open(source);
    try {
      await validateOpenedPack(opened, checkBlocks);
    } catch (err) {
      opened.close();
      throw err;
    }
    return opened;
  };

  const resolveRemoteAiPackInfo = async (signal?: AbortSignal): Promise<AiPackRemoteInfo> => {
    const endpoint = new AiPackEndpointConfig();
    const apiUrl = endpoint.resolvedApiUrl();
    try {
      const res = await platform.http.send(
        {
          method: 'GET',
          url: apiUrl,
          headers: {
            Accept: 'application/vnd.github+json',
            'X-GitHub-Api-Version': '2022-11-28',
            'User-Agent': 'wa2port-aipack',
          },
          followRedirects: true,
          timeoutMs: 15_000,
          maxResponseBytes: AiPackDownloader.MAX_JSON_BYTES,
        },
        signal,
      );
      if (res.status >= 200 && res.status <= 299) {
        const info = AiPackDownloader.parseRelease(res.bodyText, endpoint.assetName);
        if (info) {
          return { ...info, downloadUrl: endpoint.route(info.downloadUrl) };
        }
      }
    } catch (err) {
      if (signal?.aborted) throw err;
      // Fall through to the fixed GitHub Release asset URL when API is rate-limited or unreachable.
    }
    return {
      tag: AiPackEndpointConfig.TAG,
      assetName: endpoint.assetName,
      downloadUrl: endpoint.resolvedAssetUrl(),
      sizeBytes: -1,
      sha256: null,
      updatedAt: null,
      fromFallback: true,
    };
  };

  const fetchRemoteAiPackSha256 = async (
    downloadUrl: string,
    signal?: AbortSignal,
  ): Promise<string | null> => {
    try {
      const res = await platform.http.send(
        {
          method: 'GET',
          url: `${downloadUrl}${AiPackEndpointConfig.SHA256_SUFFIX}`,
          headers: {
            Accept: 'text/plain',
            'User-Agent': 'wa2port-aipack',
          },
          followRedirects: true,
          timeoutMs: 15_000,
          maxResponseBytes: 4096,
        },
        signal,
      );
      if (res.status !== 200) return null;
      return AiPackDownloader.parseSidecar(res.bodyText);
    } catch (err) {
      if (signal?.aborted) throw err;
      return null;
    }
  };

  const loadOfflinePackIfPresent = async (): Promise<OfflinePackUiState> => {
    try {
      const st = await platform.statFile(WEB_OFFLINE_AI_PACK_REL_PATH);
      if (!st || st.size <= 0) {
        const partialBytes = await getOfflinePackPartialBytes();
        return { kind: 'not-installed', partialBytes };
      }
      const opened = await openOfflinePackFromPlatform(false);
      if (!opened) {
        const partialBytes = await getOfflinePackPartialBytes();
        return { kind: 'not-installed', partialBytes };
      }
      offlinePack?.close();
      offlinePack = opened;
      offlinePackLastError = null;
      lastDecodedLineVersion = -1;
      const stats = opened.stats;
      return {
        kind: 'installed',
        sceneCount: stats.sceneCount,
        lineCount: stats.occurrenceCount,
        fileBytes: stats.fileBytes,
        source: platform.capabilities.platform === 'web' ? 'local-import' : 'download',
      };
    } catch (err) {
      offlinePack?.close();
      offlinePack = null;
      offlinePackLastError = err instanceof Error ? err.message : String(err);
      const partialBytes = await getOfflinePackPartialBytes();
      return { kind: 'not-installed', partialBytes };
    }
  };

  const runtime: Wa2UiRuntime = {
    platform,
    engine: engineProxy,
    renderer: rendererProxy,
    audio: audioProxy,
    get cgCatalog() {
      return cgCatalog;
    },
    get bgmCatalog() {
      return bgmCatalog;
    },
    replayCatalog,
    initialPreflight: buildSyntheticPreflightRows(false),
    initialResourceLabel: null,
    initialOtaStatus: null,
    isRealRuntime: true,
    cloudSyncManager,

    getCgPreviewUrl(card: CgCardEntry, variationIndex: number): string {
      const file = card.variations[variationIndex] ?? card.id;
      const key = `grp/${file.toLowerCase()}`;
      const cached = galleryBlobUrls.get(key);
      if (cached) return cached;
      return generateSyntheticSvgDataUrl(
        `${card.category} · ${card.id}`,
        `${file} (${variationIndex + 1}/${card.variations.length})`,
        card.accentHue,
      );
    },

    getReplayPreviewUrl(item: SceneReplayItem): string {
      const thumbFile = `tv${String(item.thumbCgId).padStart(6, '0')}.tga`;
      const cgFile = `v${String(item.thumbCgId).padStart(6, '0')}.tga`;
      const cached =
        galleryBlobUrls.get(`grp/${thumbFile.toLowerCase()}`) ??
        galleryBlobUrls.get(`grp/${cgFile.toLowerCase()}`);
      if (cached) return cached;
      return generateSyntheticSvgDataUrl(
        `#${String(item.slotNumber).padStart(2, '0')} · ${item.category}`,
        `${item.heroineCn} · ${item.scriptName}`,
        item.accentHue,
      );
    },

    async loadCgImageUrl(card: CgCardEntry, variationIndex: number): Promise<string | null> {
      const file = card.variations[variationIndex] ?? `${card.id}.tga`;
      return decodeTgaToBlobUrl('grp', file);
    },

    async loadReplayImageUrl(item: SceneReplayItem): Promise<string | null> {
      if (!assets) return null;
      const entry = SceneReplayGallery.bySlot(item.slotNumber);
      const file = entry?.resolveThumbnail(assets);
      if (!file) return null;
      return decodeTgaToBlobUrl('grp', file);
    },

    clearGalleryImageCache(): void {
      clearGalleryBlobUrls();
    },

    async explainLine(line, opts): Promise<AiBreakdownData> {
      const activeSettings = opts.settings ?? currentSettings;
      const activeSecrets = opts.aiSecrets ?? currentSecrets;
      currentSettings = activeSettings;
      currentSecrets = activeSecrets;

      const extractedJp = extractAiSentenceFromRich(line.jp);
      const jpText = extractedJp.text;
      const cnText = extractOfficialCnFromRich(line.cn);
      const speakerJp = extractSpeakerFromRich(line.speakerJp);
      const speakerCn = extractSpeakerFromRich(line.speakerCn);
      const persona = AiPersonas.resolve(
        opts.personaId,
        activeSettings.aiCustomPersonaName,
        activeSettings.aiCustomPersonaSoul,
      );

      const req = {
        sentence: jpText,
        speakerJp,
        speakerCn,
        officialCnTranslation: cnText,
        sceneHint: line.ref.scene,
        scriptRuby: extractedJp.scriptRuby,
        persona,
        force: opts.forceOnline ?? false,
      };

      if (!opts.forceOnline && offlinePack && !offlinePack.isClosed) {
        const hit = await offlinePack.lookup(line.ref.scene, line.ref.token, req);
        if (hit) {
          lastExplanationByKey.set(`${line.ref.scene}:${line.ref.token}`, hit);
          return explanationToBreakdownData(hit, line, 'offline-pack');
        }
      }

      const providerSettings = buildAiProviderSettings(activeSettings, activeSecrets);
      const client = new AiClient(() => providerSettings, platform.http);
      const expl = await client.explainSentence(req, null);
      lastExplanationByKey.set(`${line.ref.scene}:${line.ref.token}`, expl);
      return explanationToBreakdownData(expl, line, 'online');
    },

    async askFollowUp(question, data, personaId, opts): Promise<string> {
      const activeSettings = opts?.settings ?? currentSettings;
      const activeSecrets = opts?.aiSecrets ?? currentSecrets;
      currentSettings = activeSettings;
      currentSecrets = activeSecrets;
      const providerSettings = buildAiProviderSettings(activeSettings, activeSecrets);
      const persona = AiPersonas.resolve(
        personaId,
        activeSettings.aiCustomPersonaName,
        activeSettings.aiCustomPersonaSoul,
      );
      const expl =
        lastExplanationByKey.get(data.lineKey) ??
        OfflineExplainer.build(
          {
            sentence: data.jpText,
            speakerJp: data.speakerJp,
            speakerCn: data.speakerCn,
            officialCnTranslation: data.cnText,
          },
          Date.now(),
        );
      const client = new AiClient(() => providerSettings, platform.http);
      const reply = await client.askFollowUp(expl, [], question, persona, null);
      return reply.text;
    },

    async testAiConnection(model, opts): Promise<AiTestResult> {
      const activeSettings = opts?.settings ?? currentSettings;
      const activeSecrets = opts?.aiSecrets ?? currentSecrets;
      currentSettings = activeSettings;
      currentSecrets = activeSecrets;
      const providerSettings: AiProviderSettings = {
        ...buildAiProviderSettings(activeSettings, activeSecrets),
        model,
      };
      const client = new AiClient(() => providerSettings, platform.http);
      return client.testConnection();
    },

    async initialize(callbacks): Promise<RuntimeHydrationPayload> {
      await ensureEngineDataInstalled();
      legacyMigrationFailed = false;
      try {
        const report = await platform.runLegacyMigrationIfNeeded();
        if (report.error) {
          legacyMigrationFailed = true;
        }
      } catch {
        legacyMigrationFailed = true;
      }

      // If legacy migration failed, NEVER let SettingsStore.load() rewrite/strip legacy settings.json
      // (it may still hold unmigrated v1.x ai.* secrets that must stay intact for retry on next launch).
      const loadSettingsSafe = async (): Promise<SettingsV2> => {
        if (!legacyMigrationFailed) {
          return settingsStore.load().catch(() => DEFAULT_SETTINGS_V2);
        }
        const raw = await platform.readTextFile('settings.json').catch(() => null);
        if (!raw) return DEFAULT_SETTINGS_V2;
        try {
          const parsed = JSON.parse(raw) as Record<string, unknown>;
          return normalizeSettingsV2(parsed).settings;
        } catch {
          return DEFAULT_SETTINGS_V2;
        }
      };

      const [loadedSettings, geminiKey, saJson, vertexToken, vertexKey, openAiKey, extraHeaders] =
        await Promise.all([
          loadSettingsSafe(),
          platform.secureGet(CANONICAL_SECRET_KEYS.aiGeminiApiKey).catch(() => null),
          platform.secureGet(CANONICAL_SECRET_KEYS.aiVertexServiceAccountJson).catch(() => null),
          platform.secureGet(CANONICAL_SECRET_KEYS.aiVertexAccessToken).catch(() => null),
          platform.secureGet(CANONICAL_SECRET_KEYS.aiVertexApiKey).catch(() => null),
          platform.secureGet(CANONICAL_SECRET_KEYS.aiOpenAIApiKey).catch(() => null),
          platform.secureGet(CANONICAL_SECRET_KEYS.aiExtraHeaders).catch(() => null),
        ]);

      currentSettings = loadedSettings;
      currentSecrets = {
        geminiApiKey: geminiKey ?? '',
        vertexServiceAccountJson: saJson ?? '',
        vertexAccessToken: vertexToken ?? '',
        vertexApiKey: vertexKey ?? '',
        openAIApiKey: openAiKey ?? '',
        extraHeaders: extraHeaders ?? '',
      };

      Wa2I18n.applyPreference(loadedSettings.appLanguage);

      const [{ saves, lockedSlots }, otaStatus, offlinePackState, syncState, existingSource] =
        await Promise.all([
          loadAllSavesAndSystem(),
          platform.ota ? platform.ota.getStatus().catch(() => null) : Promise.resolve<OtaStatus | null>(null),
          loadOfflinePackIfPresent(),
          cloudSyncManager.initialize().catch(() => cloudSyncManager.getState()),
          platform.getResourceSource().catch(() => null),
        ]);

      let assetsReady = false;
      let assetLabel: string | null = null;
      let preflightRows: readonly PakPreflightRow[] = buildSyntheticPreflightRows(false);

      if (existingSource) {
        try {
          const mounted = await mountResourceSource(existingSource);
          assetsReady = mounted.assetsReady;
          assetLabel = mounted.assetLabel;
          preflightRows = mounted.preflightRows;
        } catch {
          // Leave user on AssetSetupScreen if saved handle became invalid.
        }
      }

      if (offSync) offSync();
      offSync = cloudSyncManager.subscribe((s) => {
        callbacks.onCloudSyncChange(mapSyncStateToUi(s));
      });

      if (offFurigana) offFurigana();
      offFurigana = onFuriganaDataReady(() => {
        lastDecodedLineVersion = -1;
        callbacks.onFuriganaReady();
      });

      if (offVisibility) offVisibility();
      offVisibility = platform.onLifecycleChange((state) => {
        if (state === 'background') {
          activeRenderer?.onVisibilityChange(true);
          void runtime.persistSystemData?.();
        } else {
          activeRenderer?.onVisibilityChange(false);
        }
      });

      const payload: RuntimeHydrationPayload = {
        settings: loadedSettings,
        aiSecrets: currentSecrets,
        saves,
        lockedSlots,
        otaStatus,
        offlinePack: offlinePackState,
        cloudSync: mapSyncStateToUi(syncState),
        assetsReady,
        assetLabel,
        preflightRows,
      };
      callbacks.onHydrated(payload);
      return payload;
    },

    mountResourceSource,

    async mountWebkitFiles(files: FileList): Promise<MountAssetsResult> {
      const maybeWeb = platform as Partial<WebPlatformServices>;
      const source: ResourceSource =
        typeof maybeWeb.mountFileListFolder === 'function'
          ? maybeWeb.mountFileListFolder(Array.from(files))
          : new FileListResourceSource(Array.from(files));
      return mountResourceSource(source);
    },

    reloadPersistentData: loadAllSavesAndSystem,

    persistSettings(settings: SettingsV2): Promise<void> {
      currentSettings = settings;
      Wa2I18n.applyPreference(settings.appLanguage);
      if (legacyMigrationFailed) {
        return Promise.resolve();
      }
      return enqueuePersist(() => settingsStore.save(settings));
    },

    persistSaveSlot(uiSlot: number, data: SaveData): Promise<boolean> {
      const storeSlot = uiSlotToStoreSlot(uiSlot);
      return enqueuePersist(async () => {
        if (storeSlot >= STORE_QUICK_SLOT && (await saveStore.isLocked(storeSlot))) {
          return false;
        }
        const rel = `saves/${saveFileNameForSlot(storeSlot)}`;
        if (storeSlot === STORE_QUICK_SLOT) {
          const prev = await platform.readTextFile(rel);
          if (prev !== null) {
            await platform.writeTextFileAtomic('saves/quick.prev.json', prev);
          } else {
            await platform.deleteFile('saves/quick.prev.json');
          }
        }
        await platform.writeTextFileAtomic(rel, saveDataToJson(data));
        await platform.writeTextFileAtomic('system.json', system.toJson());
        return true;
      });
    },

    persistSlotLock(uiSlot: number, locked: boolean): Promise<void> {
      const storeSlot = uiSlotToStoreSlot(uiSlot);
      return enqueuePersist(() => saveStore.setLocked(storeSlot, locked));
    },

    deleteSaveSlot(uiSlot: number): Promise<void> {
      const storeSlot = uiSlotToStoreSlot(uiSlot);
      return enqueuePersist(async () => {
        await saveStore.delete(storeSlot);
      });
    },

    persistSystemData(): Promise<void> {
      return enqueuePersist(() => platform.writeTextFileAtomic('system.json', system.toJson()));
    },

    flushPersistence(): Promise<void> {
      return persistenceChain;
    },

    async downloadOfflinePackFile(opts): Promise<OfflinePackUiState> {
      const signal = opts?.signal;
      const onProgress = opts?.onProgress;
      if (signal?.aborted) {
        throw new DOMException('Download cancelled', 'AbortError');
      }
      const myOpGen = ++packOpGen;
      // Wait for any in-flight deleteOfflinePackFile() IPCs to settle before creating a new .part file.
      await pendingPackDelete;
      if (signal?.aborted || myOpGen !== packOpGen) {
        throw new DOMException('Download cancelled', 'AbortError');
      }
      offlinePackLastError = null;
      try {
        const info = await resolveRemoteAiPackInfo(signal);
        if (signal?.aborted || myOpGen !== packOpGen) {
          throw new DOMException('Download cancelled', 'AbortError');
        }
        const sha256 = info.sha256 ?? (await fetchRemoteAiPackSha256(info.downloadUrl, signal));
        if (signal?.aborted || myOpGen !== packOpGen) {
          throw new DOMException('Download cancelled', 'AbortError');
        }

        let existingPartBytes = await getOfflinePackPartialBytes();
        if (info.sizeBytes > 0 && existingPartBytes > info.sizeBytes) {
          await platform.deleteFile(OFFLINE_PACK_PART_REL_PATH).catch(() => {});
          await platform.deleteFile(OFFLINE_PACK_ETAG_REL_PATH).catch(() => {});
          existingPartBytes = 0;
        }
        onProgress?.(existingPartBytes, info.sizeBytes > 0 ? info.sizeBytes : 0);

        await platform.downloadFileWithResume({
          transferId: 'offline-ai-pack',
          url: info.downloadUrl,
          destRelPath: WEB_OFFLINE_AI_PACK_REL_PATH,
          ...(info.sizeBytes > 0 ? { expectedSize: info.sizeBytes } : {}),
          ...(sha256 ? { sha256 } : {}),
          headers: {
            Accept: 'application/octet-stream',
            'User-Agent': 'wa2port-aipack',
          },
          ...(onProgress ? { onProgress } : {}),
          ...(signal ? { signal } : {}),
        });

        if (signal?.aborted || myOpGen !== packOpGen) {
          throw new DOMException('Download cancelled', 'AbortError');
        }

        let opened: OfflineAiPack | null = null;
        try {
          opened = await openOfflinePackFromPlatform(true);
          if (!opened) {
            throw new Error(Wa2I18n.s.errPackDownloadMissing);
          }
        } catch (validateErr) {
          // Only delete the downloaded pack if this operation is still current (never wipe a concurrent import).
          if (!signal?.aborted && myOpGen === packOpGen) {
            await platform.deleteFile(WEB_OFFLINE_AI_PACK_REL_PATH).catch(() => {});
          }
          throw validateErr;
        }

        if (signal?.aborted || myOpGen !== packOpGen) {
          opened.close();
          throw new DOMException('Download cancelled', 'AbortError');
        }

        offlinePack?.close();
        offlinePack = opened;
        offlinePackLastError = null;
        lastDecodedLineVersion = -1;
        const stats = opened.stats;
        return {
          kind: 'installed',
          sceneCount: stats.sceneCount,
          lineCount: stats.occurrenceCount,
          fileBytes: stats.fileBytes,
          source: 'download',
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        // Defensively discard corrupt .part/.part.etag on SHA-256 / size mismatch (also covers older v2.0.0 OTA shells).
        if (!signal?.aborted && myOpGen === packOpGen && /sha-?256|digest|mismatch|corrupt/i.test(msg)) {
          await platform.deleteFile(OFFLINE_PACK_PART_REL_PATH).catch(() => {});
          await platform.deleteFile(OFFLINE_PACK_ETAG_REL_PATH).catch(() => {});
        }
        if (!signal?.aborted && myOpGen === packOpGen) {
          offlinePackLastError = msg;
        }
        throw err;
      }
    },

    getOfflinePackPartialBytes,

    async importOfflinePackFile(file: File): Promise<OfflinePackUiState> {
      const myOpGen = ++packOpGen;
      await pendingPackDelete;
      const bytes = new Uint8Array(await file.arrayBuffer());
      let validated: OfflineAiPack | null = null;
      try {
        validated = await OfflineAiPack.open(memoryPackSource(bytes));
        await validateOpenedPack(validated, true);
      } catch (err) {
        validated?.close();
        if (!offlinePack || offlinePack.isClosed) {
          offlinePackLastError = err instanceof Error ? err.message : String(err);
        }
        throw err;
      }

      if (myOpGen !== packOpGen) {
        validated.close();
        throw new DOMException('Import superseded', 'AbortError');
      }

      try {
        const maybeWeb = platform as Partial<WebPlatformServices>;
        if (typeof maybeWeb.importLocalAiPack === 'function') {
          await maybeWeb.importLocalAiPack(file);
        } else {
          await platform.writeBinaryFileAtomic(WEB_OFFLINE_AI_PACK_REL_PATH, bytes);
        }
        await platform.deleteFile(OFFLINE_PACK_PART_REL_PATH).catch(() => {});
        await platform.deleteFile(OFFLINE_PACK_ETAG_REL_PATH).catch(() => {});
      } catch (err) {
        validated.close();
        if (!offlinePack || offlinePack.isClosed) {
          offlinePackLastError = err instanceof Error ? err.message : String(err);
        }
        throw err;
      }

      if (myOpGen !== packOpGen) {
        validated.close();
        throw new DOMException('Import superseded', 'AbortError');
      }

      let activePack: OfflineAiPack = validated;
      if (typeof platform.openBinaryRangeSource === 'function') {
        const reopened = await openOfflinePackFromPlatform(false).catch(() => null);
        if (myOpGen !== packOpGen) {
          reopened?.close();
          validated.close();
          throw new DOMException('Import superseded', 'AbortError');
        }
        if (reopened) {
          validated.close();
          activePack = reopened;
        }
      }

      offlinePack?.close();
      offlinePack = activePack;
      offlinePackLastError = null;
      lastDecodedLineVersion = -1;
      const stats = activePack.stats;
      return {
        kind: 'installed',
        sceneCount: stats.sceneCount,
        lineCount: stats.occurrenceCount,
        fileBytes: stats.fileBytes,
        source: 'local-import',
      };
    },

    async deleteOfflinePackFile(): Promise<void> {
      packOpGen += 1;
      offlinePack?.close();
      offlinePack = null;
      offlinePackLastError = null;
      lastDecodedLineVersion = -1;
      const task = pendingPackDelete.then(async () => {
        await platform.deleteFile(WEB_OFFLINE_AI_PACK_REL_PATH).catch(() => {});
        await platform.deleteFile(OFFLINE_PACK_PART_REL_PATH).catch(() => {});
        await platform.deleteFile(OFFLINE_PACK_ETAG_REL_PATH).catch(() => {});
      });
      pendingPackDelete = task.catch(() => {});
      return task;
    },

    resolveBgmPlayEvent(slotNumber: number): EngineEvent | null {
      if (!assets) return null;
      const entry = BgmGallery.tracks.find((t) => t.slotNumber === slotNumber);
      if (!entry) return null;
      return BgmGallery.resolvePlayEvent(assets, entry, system);
    },

    createMovieController(): MovieController | null {
      if (!assets || !ioServer) return null;
      return new MovieController(assets, ioServer, isIos);
    },

    getDiagnostics(): Record<string, unknown> {
      return {
        assetsMounted: assets !== null,
        assetsValid: assets?.isValid ?? false,
        scene: rawEngine?.scene ?? null,
        stageSerial: rawEngine?.stage.serial ?? 0,
        stageBg: rawEngine?.stage.bg ?? null,
        spriteCount: rawEngine?.stage.sprites.length ?? 0,
        audio: activeAudio?.getDebugState() ?? null,
        audioMem: activeAudio?.getMemoryStats() ?? null,
        gpuMem: activeRenderer?.getMemoryStats() ?? null,
        glyphAtlasReady: glyphAtlas !== null,
        furiganaEntries: FuriganaPack.shared.entryCount,
        cnCells: CnCellTable.shared.size,
        offlinePackLoaded: offlinePack !== null && !offlinePack.isClosed,
        offlinePackEntries: offlinePack?.entryCount ?? 0,
        offlinePackScenes: offlinePack?.stats.sceneCount ?? 0,
        offlinePackLastError,
      };
    },

    dispose(): void {
      offFurigana?.();
      offFurigana = null;
      offSync?.();
      offSync = null;
      offVisibility?.();
      offVisibility = null;
      offlinePack?.close();
      offlinePack = null;
      disposeMountedAssets();
    },
  };

  return runtime;
}
