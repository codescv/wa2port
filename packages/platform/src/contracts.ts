import type { PluginListenerHandle } from '@capacitor/core';
import {
  DEFAULT_AI_PROVIDER_CONFIG,
  type AiProviderConfig,
  type AppLanguage,
  type DisplayLang,
  type EngineEvent,
  type FuriganaMode,
  type HttpRequest,
  type HttpTransport,
  type OrientationMode,
  type ResourceEntry,
  type ResourceSource,
  type StageState,
  type VoiceRef,
  type WindowMode,
} from '@wa2port/engine';
import type { Yuv420Frame } from '@wa2port/movie-wasm';

export const WA2_APP_VERSION = '2.0.2';
export const WA2_BUILD_NUMBER = 202;

export const ANDROID_GOOGLE_CLIENT_ID =
  '304560912778-cnl01d27bu8jrunpdf5rjfuj3blh9v9a.apps.googleusercontent.com';
export const IOS_GOOGLE_CLIENT_ID =
  '304560912778-avj1tcj585kv0sv7o7f282o3mnvhudc2.apps.googleusercontent.com';

/** Canonical v2 settings.json schema (Android Settings.kt:46-101 verbatim + v2 additions; zero secrets). */
export interface SettingsV2 {
  readonly textSpeed: number; // 45 (>=120 instant)
  readonly autoDelayMs: number; // 1500
  readonly bgmVolume: number; // 70 (0..100)
  readonly seVolume: number; // 80 (0..100)
  readonly voiceVolume: number; // 100 (0..100)
  readonly skipAll: boolean; // false
  readonly appLanguage: AppLanguage; // 'SYSTEM'
  readonly lang: DisplayLang; // 'BOTH'
  readonly furiganaMode: FuriganaMode; // 'ALL'
  readonly windowMode: WindowMode; // 'ADV'
  readonly windowOpacity: number; // 70 (Int %)
  readonly textScale: number; // 100 (70..150)
  readonly deckTextScale: number; // 100 (70..150)
  readonly assetPath: string | null; // read-only display label
  readonly importTreeUri: string | null;
  readonly ai: AiProviderConfig;
  readonly aiPersonaId: string; // 'kazusa' | 'setsuna' | 'custom'
  readonly aiCustomPersonaName: string;
  readonly aiCustomPersonaSoul: string;
  readonly aiTapToAnalyze: boolean; // false
  readonly galleryShowAll: boolean; // false
  readonly viewedMovies: readonly string[];
  readonly aiPrefetchEnabled: boolean; // false
  readonly aiPrefetchDailyLimit: number; // 300
  readonly agentFeedbackEmail: string; // ''
  readonly cloudSyncAutoEnabled: boolean; // true
  readonly orientation: OrientationMode; // 'PORTRAIT'
  readonly portraitDefaultMigrated: boolean; // true
  readonly movieQuality: 'AUTO' | 'HD' | 'SD'; // 'AUTO'
  readonly movieAutoSdResolved: boolean | null; // persisted benchmark outcome
  readonly webGoogleClientId: string; // '' (overridden by VITE_WA2_WEB_CLIENT_ID if blank)
}

export const DEFAULT_SETTINGS_V2: SettingsV2 = {
  textSpeed: 45,
  autoDelayMs: 1500,
  bgmVolume: 70,
  seVolume: 80,
  voiceVolume: 100,
  skipAll: false,
  appLanguage: 'SYSTEM',
  lang: 'BOTH',
  furiganaMode: 'ALL',
  windowMode: 'ADV',
  windowOpacity: 70,
  textScale: 100,
  deckTextScale: 100,
  assetPath: null,
  importTreeUri: null,
  ai: DEFAULT_AI_PROVIDER_CONFIG,
  aiPersonaId: 'custom',
  aiCustomPersonaName: '',
  aiCustomPersonaSoul: '',
  aiTapToAnalyze: false,
  galleryShowAll: false,
  viewedMovies: [],
  aiPrefetchEnabled: false,
  aiPrefetchDailyLimit: 300,
  agentFeedbackEmail: '',
  cloudSyncAutoEnabled: true,
  orientation: 'PORTRAIT',
  portraitDefaultMigrated: true,
  movieQuality: 'AUTO',
  movieAutoSdResolved: null,
  webGoogleClientId: '',
};

export interface FeedbackPayload {
  readonly to: string;
  readonly subject: string;
  readonly body: string;
  readonly diagnosticLog: string;
  readonly attachmentDataUrls?: readonly string[];
}

export interface LegacyMigrationReport {
  readonly performed: boolean;
  readonly fromPlatform: 'android' | 'ios' | 'none';
  readonly migratedSecretCount: number;
  readonly syncStatesNormalized: number;
  readonly legacyVertexProjectReset: boolean;
  readonly error?: string;
}

export interface ApkReleaseCheckResult {
  readonly hasUpdate: boolean;
  readonly currentVersion: string;
  readonly latestVersion: string;
  readonly releaseNotes: string;
  readonly htmlUrl: string;
  readonly apkUrl: string | null;
  readonly apkName: string | null;
  readonly apkSize: number;
  readonly expectedSha256: string | null; // parsed from SHA256SUMS.txt asset if published
}

export interface OtaStatus {
  readonly bundledVersion: string;
  readonly activeWebVersion: string;
  readonly pendingWebVersion: string | null;
  readonly nativeBridgeVersion: number;
  readonly state: 'bundled' | 'active-ota' | 'pending-restart' | 'rolled-back';
  readonly lastError: string | null;
}

export interface Wa2PortOtaClient {
  getStatus(): Promise<OtaStatus>;
  confirmBootHealthy(): Promise<void>;
  applyPendingUpdate(): Promise<{ applied: boolean }>;
  resetToBundled(): Promise<void>;
}

export interface AndroidApkUpdaterClient {
  checkForUpdate(customUpdateUrl?: string): Promise<ApkReleaseCheckResult>;
  downloadAndVerifyApk(
    release: ApkReleaseCheckResult,
    onProgress?: (bytes: number, totalBytes: number) => void,
  ): Promise<{ path: string; sha256: string }>;
  installApk(path: string): Promise<{ status: 'launched' | 'needs_permission' }>;
  getPendingInstall(): Promise<{ path: string | null; version: string | null }>;
}

export interface FolderImportProgress {
  readonly transferId: string; // 'game-folder-import'
  readonly phase: 'scanning' | 'copying' | 'verifying' | 'done' | 'cancelled';
  readonly currentFile: string;
  readonly filesDone: number;
  readonly filesTotal: number;
  readonly bytesDone: number;
  readonly bytesTotal: number;
}

export interface DownloadProgressEvent {
  readonly transferId: string;
  readonly bytes: number;
  readonly totalBytes: number;
}

export interface ResourceRootInfo {
  readonly available: boolean;
  readonly displayLabel: string | null;
  readonly baseUrl: string | null; // Android: https://localhost/_wa2_asset_/ ; iOS: capacitor://localhost/_wa2_asset_/
  readonly source: 'legacy-asset-path' | 'external-files' | 'local-tmp' | 'documents' | 'bookmark' | 'none';
}

export interface LegacyExportResult {
  readonly platform: 'android' | 'ios';
  readonly hasLegacyData: boolean;
  readonly settingsJson: string | null;
  readonly aiSettingsJson: string | null; // iOS ai_settings.json
  readonly aiControllerPrefsJson: string | null; // iOS ai_controller_prefs.json
  /** Normalized canonical secret key -> plaintext secret. NEVER logged anywhere. */
  readonly secrets: Readonly<Record<string, string>>;
  readonly prefs: {
    readonly agentFeedbackEmail?: string;
    readonly aiTapToAnalyze?: boolean;
    readonly hasGameFolderBookmark?: boolean;
    readonly gameFolderDisplayName?: string;
  };
}

/** Exact 15-method cross-platform custom plugin surface (no additional methods). */
export interface Wa2NativePlugin {
  importGameFolder(): Promise<ResourceRootInfo>;
  getResourceRoot(): Promise<ResourceRootInfo>;
  /** Jailed strictly to native-resolved resource root; rejects .. / symlinks escaping root. */
  listResources(options?: { subdir?: string }): Promise<{ entries: readonly ResourceEntry[] }>;

  setKeepAwake(options: { enabled: boolean }): Promise<void>;
  setOrientation(options: { mode: OrientationMode }): Promise<void>;
  setImmersive(options: { enabled: boolean }): Promise<void>;

  authSession(options: { url: string; callbackScheme: string }): Promise<{ callbackUrl: string }>;

  secureGet(options: { key: string }): Promise<{ value: string | null }>;
  secureSet(options: { key: string; value: string }): Promise<void>;
  secureRemove(options: { key: string }): Promise<void>;

  /** Strictly read-only export of v1.x files, Keystore/Keychain secrets, and native prefs. */
  legacyExport(): Promise<LegacyExportResult>;
  /** Deletes legacy plaintext secrets / Keychain / SharedPreferences copies AFTER TS verify+commit. */
  markLegacyMigrated(): Promise<void>;

  /** Native HTTP (OkHttp on Android, URLSession delegate on iOS). Replaces CapacitorHttp. */
  httpRequest(options: {
    method: HttpRequest['method'];
    url: string;
    headers?: Record<string, string>;
    bodyBase64?: string;
    followRedirects?: boolean; // default false
    timeoutMs?: number;
    maxResponseBytes?: number;
  }): Promise<{ status: number; headers: Record<string, string>; bodyBase64: string }>;

  /**
   * Streaming resumable .part download jailed to app data root (e.g. ai_pack/wa2-ai-pack-v1.wa2ai).
   * Follows <= 5 HTTPS-only redirects ONLY when no credential headers are present.
   */
  downloadFile(options: {
    transferId: string;
    url: string;
    destRelPath: string;
    resume: boolean;
    expectedSize?: number;
    sha256?: string;
    headers?: Record<string, string>;
  }): Promise<{ size: number; sha256: string }>;

  /** Cancels an active downloadFile transfer OR active SAF importGameFolder ('game-folder-import'). */
  cancelDownload(options: { transferId: string }): Promise<{ cancelled: boolean }>;

  addListener(eventName: 'importProgress', cb: (ev: FolderImportProgress) => void): Promise<PluginListenerHandle>;
  addListener(eventName: 'downloadProgress', cb: (ev: DownloadProgressEvent) => void): Promise<PluginListenerHandle>;
}

/** Signed Web OTA plugin (Android + iOS; background check at launch, passive UI status only). */
export interface Wa2PortOtaPlugin {
  getStatus(): Promise<OtaStatus>;
  checkAndDownload(): Promise<{
    status: 'up-to-date' | 'downloaded' | 'requires-native-update' | 'error';
    webVersion?: string;
    error?: string;
  }>;
  applyPendingUpdate(): Promise<{ applied: boolean }>;
  confirmBootHealthy(): Promise<void>;
  resetToBundled(): Promise<void>;
}

/** Android-only APK updater plugin (not registered on iOS). */
export interface Wa2AndroidUpdaterPlugin {
  downloadAndVerifyApk(options: {
    url: string;
    version: string;
    expectedSize: number;
    expectedSha256?: string;
  }): Promise<{ path: string; sha256: string }>;
  installApk(options: { path: string }): Promise<{ status: 'launched' | 'needs_permission' }>;
  getPendingApkInstall(): Promise<{ path: string | null; version: string | null }>;
  addListener(
    eventName: 'apkDownloadProgress',
    cb: (ev: { bytes: number; totalBytes: number }) => void,
  ): Promise<PluginListenerHandle>;
}

/** Platform-native feedback & native log collector plugin. */
export interface Wa2FeedbackPlugin {
  collectNativeLogs(options?: { minutes?: number }): Promise<{ text: string }>;
  /** Android only: FeedbackEmailTargetResolver + FileProvider cacheDir/feedback/. */
  sendFeedbackEmail?(options: {
    to: string;
    subject: string;
    body: string;
    logText: string;
    attachmentDataUrls?: string[];
  }): Promise<{ launched: boolean; channel: string }>;
  /** iOS only: VibeFeedbackKit native modal sheet (Mail / Share / Gmail). */
  presentFeedbackSheet?(options: {
    appVersion: string;
    defaultRecipient?: string;
    diagnosticLog: string;
  }): Promise<{ launched: boolean; channel: string }>;
}

export interface PlatformCapabilities {
  readonly platform: 'android' | 'ios' | 'web';
  readonly supportsNativeOta: boolean; // android: true, ios: true, web: false
  readonly supportsApkUpdate: boolean; // android: true, ios: false, web: false
  readonly supportsOrientationLock: boolean; // android: true, ios: true, web: false
  readonly supportsImmersiveMode: boolean; // android: true, ios: true, web: fullscreen
  readonly supportsNativeFeedbackSheet: boolean; // ios: true
  readonly supportsNativeFeedbackEmail: boolean; // android: true
  readonly supportsCorsBypassHttp: boolean; // android/ios: true (Wa2Native.httpRequest), web: false
  readonly defaultGoogleClientId: string; // android/ios: existing ID; web: VITE_WA2_WEB_CLIENT_ID || ''
}

export interface BinaryRangeSource {
  readonly size: number;
  read(offset: number, length: number): Promise<Uint8Array>;
  readSync?(offset: number, length: number): Uint8Array;
}

export interface PlatformServices {
  readonly capabilities: PlatformCapabilities;
  readonly appVersion: string; // "2.0.0"
  readonly buildNumber: number; // 200
  readonly http: HttpTransport;

  readTextFile(relPath: string): Promise<string | null>;
  writeTextFileAtomic(relPath: string, content: string): Promise<void>;
  readBinaryFile(relPath: string): Promise<Uint8Array | null>;
  /**
   * Opens a random-access binary file under app data storage without copying multi-megabyte files
   * across a Base64 bridge (used for `ai_pack/wa2-ai-pack-v1.wa2ai`).
   */
  openBinaryRangeSource?(relPath: string): Promise<BinaryRangeSource | null>;
  writeBinaryFileAtomic(relPath: string, data: Uint8Array): Promise<void>;
  deleteFile(relPath: string): Promise<void>;
  listFiles(relDir: string): Promise<string[]>;
  statFile(relPath: string): Promise<{ size: number; mtimeMs: number } | null>;
  downloadFileWithResume(opts: {
    transferId: string;
    url: string;
    destRelPath: string;
    expectedSize?: number;
    sha256?: string;
    headers?: Record<string, string>;
    onProgress?: (bytes: number, totalBytes: number) => void;
    signal?: AbortSignal;
  }): Promise<{ size: number; sha256: string }>;

  getResourceSource(): Promise<ResourceSource | null>;
  pickOrImportGameFolder(onProgress?: (p: FolderImportProgress) => void): Promise<ResourceSource | null>;
  cancelFolderImport(): Promise<void>;

  secureGet(key: string): Promise<string | null>;
  secureSet(key: string, value: string): Promise<void>;
  secureRemove(key: string): Promise<void>;
  runLegacyMigrationIfNeeded(): Promise<LegacyMigrationReport>;

  openAuthSession(url: string, callbackScheme: string): Promise<{ callbackUrl: string }>;
  setKeepAwake(enabled: boolean): Promise<void>;
  setOrientation(mode: OrientationMode): Promise<void>;
  setImmersive(enabled: boolean): Promise<void>;
  onLifecycleChange(cb: (state: 'active' | 'background') => void): () => void;
  onHardwareBack(cb: () => boolean): () => void;

  readonly ota?: Wa2PortOtaClient;
  readonly apkUpdater?: AndroidApkUpdaterClient;
  collectDiagnosticLog(maxMinutes?: number): Promise<string>;
  submitFeedback(payload: FeedbackPayload): Promise<{ launched: boolean; channel: string }>;
}

export interface StageRenderer {
  attach(canvas: HTMLCanvasElement): void;
  detach(): void;
  setStage(stage: StageState): Promise<void>;
  renderFrame(nowMs: number): void;
  renderMovieFrame(frame: Yuv420Frame): void;
  clearMovieFrame(): void;
  /** Returns 320x180 JPEG q80 Base64 (SaveStore.kt:187-196). */
  captureThumbnail(): string | null;
  trimMemory(targetBytes: number): void;
  getMemoryStats(): { gpuBytes: number; cpuBytes: number; budgetBytes: number; textureCount: number };
}

export interface Wa2AudioEngine {
  unlock(): Promise<void>;
  /** Volumes are 0..100 Ints matching SettingsV2. */
  setVolumes(bgm: number, se: number, voice: number): void;
  handle(event: EngineEvent): void;
  replayVoice(ref: VoiceRef): void;
  readonly isVoicePlaying: boolean;
  pause(): void;
  resume(): void;
  stopAll(): void;
  getMemoryStats(): { pcmLruBytes: number; streamRingBytes: number; budgetBytes: number };
  dispose(): void;
}
