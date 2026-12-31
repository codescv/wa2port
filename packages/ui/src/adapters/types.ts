import type {
  DialogueLine,
  LineRef,
  ResourceSource,
  SaveData,
  StageState,
  SystemData,
  VoiceRef,
  Wa2EngineApi,
} from '@wa2port/engine';
import type {
  ApkReleaseCheckResult,
  CloudSyncManager,
  FolderImportProgress,
  OtaStatus,
  PlatformServices,
  SettingsV2,
  StageRenderer,
  Wa2AudioEngine,
} from '@wa2port/platform';
import type { MovieController } from './movie-controller.js';

export const AUTO_SLOT = -2;
export const QUICK_SLOT = -1;
export const SAVE_SLOT_COUNT = 36;
export const CONTINUABLE_SLOTS: readonly number[] = [
  AUTO_SLOT,
  QUICK_SLOT,
  ...Array.from({ length: SAVE_SLOT_COUNT }, (_, i) => i + 1),
];

export interface PakPreflightRow {
  readonly id: string;
  readonly fileName: string;
  readonly descKey:
    | 'pakDescScriptJp'
    | 'pakDescScriptCn'
    | 'pakDescBak'
    | 'pakDescGrp'
    | 'pakDescChar'
    | 'pakDescBgm'
    | 'pakDescSe'
    | 'pakDescFont'
    | 'pakDescVoice'
    | 'pakDescMovies'
    | 'pakDescIc';
  readonly required: boolean;
  readonly present: boolean;
  readonly sizeBytes: number;
  readonly entryCount: number;
  readonly detail: string;
}

export interface SaveSlotMeta {
  readonly slot: number;
  readonly timestamp: number;
  readonly scene: string;
  readonly previewJp: string;
  readonly previewCn: string;
  readonly thumbnail: string | null; // Base64 JPEG 320x180 q80 (or data URL)
  readonly locked: boolean;
  readonly data: SaveData;
}

export type CgCategory = 'IC' | 'CC';

export interface CgCardEntry {
  readonly id: string;
  readonly record: number;
  readonly category: CgCategory;
  readonly variations: readonly string[];
  /** Synthetic/decoded preview generator URL or data URL for UI rendering. */
  readonly accentHue: number;
}

export type BgmPage = 'PAGE_1' | 'PAGE_2';
export type BgmPlayMode = 'LOOP_ALL' | 'LOOP_ONE' | 'SHUFFLE';

export interface BgmTrackItem {
  readonly slotNumber: number; // 1..63
  readonly bgmId: number;
  readonly page: BgmPage;
  readonly titleJp: string;
  readonly creditsJp: string;
  readonly hasIntroLoop: boolean;
}

export type ReplayCategory = 'IC' | 'CC' | 'CODA';

export interface SceneReplayItem {
  readonly slotNumber: number; // 1..24
  readonly scriptName: string;
  readonly gflagId: number;
  readonly thumbCgId: number;
  readonly category: ReplayCategory;
  readonly heroineJp: string;
  readonly heroineCn: string;
  readonly titleJp: string;
  readonly titleCn: string;
  readonly accentHue: number;
}

export interface RubyToken {
  readonly base: string;
  readonly ruby: string | null;
  readonly startChar: number;
  readonly endChar: number;
}

export interface SemanticChunk {
  readonly id: string;
  readonly surface: string;
  readonly startChar: number;
  readonly endChar: number;
  readonly textbookForm: string;
  readonly spokenEvolution: string;
  readonly formality: number; // 1..5
  readonly explanationCn: string;
}

export interface VocabEntry {
  readonly word: string;
  readonly reading: string;
  readonly partOfSpeech: string;
  readonly meaningCn: string;
}

export interface GrammarPoint {
  readonly pattern: string;
  readonly meaningCn: string;
  readonly nuanceCn: string;
}

export interface FollowUpMessage {
  readonly id: string;
  readonly role: 'user' | 'assistant';
  readonly text: string;
  readonly timestampMs: number;
}

export interface AiBreakdownData {
  readonly lineKey: string;
  readonly jpText: string;
  readonly cnText: string | null;
  readonly speakerJp: string | null;
  readonly speakerCn: string | null;
  readonly ruby: readonly RubyToken[];
  /** AI output always stays Simplified Chinese per spec. */
  readonly translationCn: string;
  readonly literalCn: string;
  readonly chunks: readonly SemanticChunk[];
  readonly vocab: readonly VocabEntry[];
  readonly grammar: readonly GrammarPoint[];
  readonly source: 'offline-pack' | 'cached' | 'online';
}

export type AiStatus =
  | { readonly kind: 'loading-skeleton' }
  | { readonly kind: 'ready'; readonly data: AiBreakdownData }
  | { readonly kind: 'error'; readonly code: 'NOT_CONFIGURED' | 'NETWORK' | 'TIMEOUT' | 'OTHER'; readonly message: string };

export interface AiBreakdownSessionState {
  readonly lineRef: LineRef;
  readonly voice: VoiceRef | null;
  readonly isSample: boolean;
  readonly jpText: string;
  readonly cnText: string | null;
  readonly speakerJp: string | null;
  readonly speakerCn: string | null;
  readonly scriptRuby: readonly RubyToken[];
  readonly status: AiStatus;
  readonly activeChunkId: string | null;
  readonly focusCharIndex: number | null;
  readonly followUps: readonly FollowUpMessage[];
  readonly sendingFollowUp: boolean;
}

export type OfflinePackUiState =
  | { readonly kind: 'not-installed'; readonly partialBytes: number }
  | { readonly kind: 'downloading'; readonly downloadedBytes: number; readonly totalBytes: number }
  | { readonly kind: 'installed'; readonly sceneCount: number; readonly lineCount: number; readonly fileBytes: number; readonly source: 'download' | 'local-import' }
  | { readonly kind: 'error'; readonly message: string; readonly resumableBytes: number };

export type SyncProviderId = 'google-drive' | 'webdav';

export interface ConflictSideInfo {
  readonly exists: boolean;
  readonly timestampMs: number;
  readonly timestampReliable: boolean;
  readonly scene: string;
  readonly previewJp: string;
  readonly previewCn: string;
  readonly thumbnailBase64: string | null;
  readonly isLocked: boolean;
}

export interface SyncConflictItem {
  readonly id: string;
  readonly relativePath: string;
  readonly displayLabel: string;
  readonly reason: string;
  readonly local: ConflictSideInfo;
  readonly remote: ConflictSideInfo;
}

export type ConflictChoice = 'KEEP_LOCAL' | 'USE_CLOUD';

export interface CloudSyncUiState {
  readonly activeProvider: SyncProviderId;
  readonly driveSignedIn: boolean;
  readonly driveSigningIn: boolean;
  /** True on Web when an in-memory GIS token expired and silent re-request failed. */
  readonly driveTokenExpired: boolean;
  readonly driveAccountEmail: string;
  readonly webDavConnected: boolean;
  readonly webDavTesting: boolean;
  readonly webDavUrl: string;
  readonly webDavUsername: string;
  readonly hasWebDavPassword: boolean;
  readonly isSyncing: boolean;
  readonly progressMessage: string | null;
  readonly lastSyncedAtMs: number;
  readonly lastSummary: string | null;
  readonly lastError: string | null;
  readonly conflicts: readonly SyncConflictItem[];
  readonly isResolvingConflict: boolean;
}

export type ApkUpdateUiState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'checking' }
  | { readonly kind: 'up-to-date'; readonly latest: ApkReleaseCheckResult }
  | { readonly kind: 'available'; readonly latest: ApkReleaseCheckResult }
  | { readonly kind: 'downloading'; readonly latest: ApkReleaseCheckResult; readonly bytes: number; readonly totalBytes: number }
  | { readonly kind: 'downloaded'; readonly latest: ApkReleaseCheckResult; readonly path: string; readonly sha256: string }
  | { readonly kind: 'error'; readonly message: string };

export interface AiTestResult {
  readonly ok: boolean;
  readonly model: string;
  readonly latencyMs: number;
  readonly message: string;
}

export interface AiCacheStats {
  readonly entries: number;
  readonly bytes: number;
}

export interface RuntimeHydrationPayload {
  readonly settings: SettingsV2;
  readonly aiSecrets: {
    readonly geminiApiKey: string;
    readonly vertexServiceAccountJson: string;
    readonly vertexAccessToken: string;
    readonly vertexApiKey: string;
    readonly openAIApiKey: string;
    readonly extraHeaders: string;
  };
  readonly saves: Readonly<Record<number, SaveSlotMeta>>;
  readonly lockedSlots: Readonly<Record<number, boolean>>;
  readonly otaStatus: OtaStatus | null;
  readonly offlinePack: OfflinePackUiState;
  readonly cloudSync: CloudSyncUiState;
  readonly assetsReady: boolean;
  readonly assetLabel: string | null;
  readonly preflightRows: readonly PakPreflightRow[];
}

export interface MountAssetsResult {
  readonly assetsReady: boolean;
  readonly assetLabel: string;
  readonly preflightRows: readonly PakPreflightRow[];
}

export interface Wa2UiRuntime {
  readonly platform: PlatformServices;
  readonly engine: Wa2EngineApi;
  readonly renderer: StageRenderer;
  readonly audio: Wa2AudioEngine;
  readonly cgCatalog: readonly CgCardEntry[];
  readonly bgmCatalog: readonly BgmTrackItem[];
  readonly replayCatalog: readonly SceneReplayItem[];
  readonly initialPreflight: readonly PakPreflightRow[];
  readonly initialResourceLabel: string | null;
  readonly initialOtaStatus: OtaStatus | null;
  /** True for production real runtime (skips demo save seeding). */
  readonly isRealRuntime?: boolean;
  /** Real CloudSyncManager when running with production platform services. */
  readonly cloudSyncManager?: CloudSyncManager;
  /** Render a synthetic or real CG card preview data URL (zero game assets in mock). */
  getCgPreviewUrl(card: CgCardEntry, variationIndex: number): string;
  getReplayPreviewUrl(item: SceneReplayItem): string;
  /** Optional async real TGA decoder for CG/Replay thumbnails & viewer. */
  loadCgImageUrl?(card: CgCardEntry, variationIndex: number): Promise<string | null>;
  loadReplayImageUrl?(item: SceneReplayItem): Promise<string | null>;
  /** Revokes cached gallery object URLs once the gallery screen unmounts. */
  clearGalleryImageCache?(): void;
  /** Explain a line (2-stage skeleton -> data; Simplified Chinese output). */
  explainLine(
    line: DialogueLine,
    opts: {
      forceOnline?: boolean;
      hasOfflinePack: boolean;
      personaId: string;
      settings?: SettingsV2;
      aiSecrets?: RuntimeHydrationPayload['aiSecrets'];
    },
  ): Promise<AiBreakdownData>;
  askFollowUp(
    question: string,
    data: AiBreakdownData,
    personaId: string,
    opts?: {
      settings?: SettingsV2;
      aiSecrets?: RuntimeHydrationPayload['aiSecrets'];
    },
  ): Promise<string>;
  testAiConnection(
    model: string,
    opts?: {
      settings?: SettingsV2;
      aiSecrets?: RuntimeHydrationPayload['aiSecrets'];
    },
  ): Promise<AiTestResult>;
  importFolderMock?(onProgress: (p: FolderImportProgress) => void): Promise<readonly PakPreflightRow[]>;
  /** Trigger synthetic conflict list for verification/demo. */
  createDemoConflict?(localSlot: SaveSlotMeta | null): SyncConflictItem;

  /** Real-runtime startup hydration (engine data, migration, settings, saves, sync, auto-mount). */
  initialize?(callbacks: {
    getSettings: () => SettingsV2;
    onHydrated: (payload: RuntimeHydrationPayload) => void;
    onCloudSyncChange: (state: CloudSyncUiState) => void;
    onFuriganaReady: () => void;
  }): Promise<RuntimeHydrationPayload>;
  /** Mounts a real `ResourceSource` (Android SAF / iOS bookmark / Web FSA / FileList / Range test). */
  mountResourceSource?(source: ResourceSource): Promise<MountAssetsResult>;
  /** Mounts a Web `<input webkitdirectory>` `FileList` through `FileListResourceSource`. */
  mountWebkitFiles?(files: FileList): Promise<MountAssetsResult>;
  /** Reloads saves & system.json from persistent storage (e.g. after Cloud Sync). */
  reloadPersistentData?(): Promise<{
    readonly saves: Readonly<Record<number, SaveSlotMeta>>;
    readonly lockedSlots: Readonly<Record<number, boolean>>;
  }>;
  persistSettings?(settings: SettingsV2): Promise<void>;
  persistSaveSlot?(uiSlot: number, data: SaveData): Promise<boolean>;
  persistSlotLock?(uiSlot: number, locked: boolean): Promise<void>;
  deleteSaveSlot?(uiSlot: number): Promise<void>;
  persistSystemData?(): Promise<void>;
  flushPersistence?(): Promise<void>;
  downloadOfflinePackFile?(opts?: {
    onProgress?: (downloadedBytes: number, totalBytes: number) => void;
    signal?: AbortSignal;
  }): Promise<OfflinePackUiState>;
  getOfflinePackPartialBytes?(): Promise<number>;
  importOfflinePackFile?(file: File): Promise<OfflinePackUiState>;
  deleteOfflinePackFile?(): Promise<void>;
  resolveBgmPlayEvent?(slotNumber: number): import('@wa2port/engine').EngineEvent | null;
  createMovieController?(): MovieController | null;
  getDiagnostics?(): Record<string, unknown>;
  dispose?(): void;
}

export interface ExtractedAiSentence {
  readonly text: string;
  readonly scriptRuby: readonly {
    readonly span: { readonly start: number; readonly end: number };
    readonly reading: string;
  }[];
}

export function extractPlainTextFromRich(rich: { items: readonly { kind: string; codes?: Int32Array; base?: Int32Array }[] } | null): string {
  if (!rich) return '';
  let out = '';
  for (const item of rich.items) {
    if (item.kind === 'run' && item.codes) {
      for (let i = 0; i < item.codes.length; i++) {
        out += String.fromCodePoint(item.codes[i]!);
      }
    } else if (item.kind === 'ruby' && item.base) {
      for (let i = 0; i < item.base.length; i++) {
        out += String.fromCodePoint(item.base[i]!);
      }
    } else if (item.kind === 'newline' || item.kind === 'pageBreak') {
      out += '\n';
    }
  }
  return out;
}

/**
 * Extracts the canonical AI-pack lookup sentence and authoritative script rubies (`<Rbase|reading>`)
 * from a Unicode-decoded `RichText`, matching `JpSentence.fromRich()` verbatim:
 * - Control items (`newline`, `pageBreak`, `wait`) emit NO characters so `OfflineAiPack.hash64` and
 *   `sentenceLength` match multi-line WA2 dialogue lines.
 * - Author rubies (`!item.auto`) are preserved as half-open UTF-16 spans into `text`.
 */
export function extractAiSentenceFromRich(
  rich: {
    items: readonly {
      kind: string;
      codes?: Int32Array;
      base?: Int32Array;
      reading?: Int32Array;
      auto?: boolean;
    }[];
  } | null,
): ExtractedAiSentence {
  if (!rich) return { text: '', scriptRuby: [] };
  let text = '';
  const scriptRuby: { span: { start: number; end: number }; reading: string }[] = [];
  for (const item of rich.items) {
    if (item.kind === 'run' && item.codes) {
      for (let i = 0; i < item.codes.length; i++) {
        text += String.fromCodePoint(item.codes[i]!);
      }
    } else if (item.kind === 'ruby' && item.base) {
      const start = text.length;
      for (let i = 0; i < item.base.length; i++) {
        text += String.fromCodePoint(item.base[i]!);
      }
      const end = text.length;
      if (!item.auto && item.reading && end > start) {
        let reading = '';
        for (let i = 0; i < item.reading.length; i++) {
          reading += String.fromCodePoint(item.reading[i]!);
        }
        const trimmed = reading.trim();
        if (trimmed.length > 0) {
          scriptRuby.push({ span: { start, end }, reading: trimmed });
        }
      }
    }
  }
  return { text, scriptRuby };
}

/** Matches `JpSentence.officialCn`: `\n` -> space, collapse repeated spaces, trimmed; null when empty. */
export function extractOfficialCnFromRich(
  rich: { items: readonly { kind: string; codes?: Int32Array; base?: Int32Array }[] } | null,
): string | null {
  if (!rich) return null;
  const s = extractPlainTextFromRich(rich).replace(/\n/g, ' ').replace(/ {2,}/g, ' ').trim();
  return s.length > 0 ? s : null;
}

/** Matches `JpSentence.speaker`: `\n` -> space, trimmed; null when empty. */
export function extractSpeakerFromRich(
  rich: { items: readonly { kind: string; codes?: Int32Array; base?: Int32Array }[] } | null,
): string | null {
  if (!rich) return null;
  const s = extractPlainTextFromRich(rich).replace(/\n/g, ' ').trim();
  return s.length > 0 ? s : null;
}
