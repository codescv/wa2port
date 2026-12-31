import type {
  ChoiceOption,
  DialogueLine,
  EngineEvent,
  LineRef,
  OrientationMode,
  ResourceSource,
  SaveData,
  StageState,
  WaitState,
} from '@wa2port/engine';
import {
  DEFAULT_SETTINGS_V2,
  WA2_APP_VERSION,
  type ApkReleaseCheckResult,
  type FolderImportProgress,
  type OtaStatus,
  type SettingsV2,
} from '@wa2port/platform';
import {
  AUTO_SLOT,
  CONTINUABLE_SLOTS,
  QUICK_SLOT,
  extractAiSentenceFromRich,
  extractOfficialCnFromRich,
  extractPlainTextFromRich,
  extractSpeakerFromRich,
  type AiBreakdownData,
  type AiBreakdownSessionState,
  type AiCacheStats,
  type AiTestResult,
  type ApkUpdateUiState,
  type BgmPlayMode,
  type CloudSyncUiState,
  type ConflictChoice,
  type OfflinePackUiState,
  type PakPreflightRow,
  type RuntimeHydrationPayload,
  type SaveSlotMeta,
  type SyncConflictItem,
  type SyncProviderId,
  type Wa2UiRuntime,
} from '../adapters/types.js';
import {
  buildSyntheticPreflightRows,
  generateSyntheticSvgDataUrl,
  richTextToRubyTokens,
} from '../adapters/mock-runtime.js';
import { TextScale, TEXT_SPEED_INSTANT, toggleJpBoth } from '../features/game/game-layout.js';
import { MovieSkipGate } from '../features/game/movie-skip-gate.js';
import { createStore, type UseBoundStore } from './create-store.js';

function pickChunkIdForFocus(
  chunks: readonly { readonly id: string; readonly startChar: number; readonly endChar: number }[],
  focusCharIndex: number | null,
): string | null {
  if (chunks.length === 0) return null;
  if (focusCharIndex !== null) {
    const hit = chunks.find((c) => focusCharIndex >= c.startChar && focusCharIndex < c.endChar);
    if (hit) return hit.id;
  }
  return chunks[0]!.id;
}

function mapAiErrorCode(err: unknown): 'NOT_CONFIGURED' | 'NETWORK' | 'TIMEOUT' | 'OTHER' {
  const code = (err as { code?: string } | null)?.code;
  if (code === 'NOT_CONFIGURED') return 'NOT_CONFIGURED';
  if (code === 'TIMEOUT') return 'TIMEOUT';
  if (code === 'NETWORK') return 'NETWORK';
  return 'OTHER';
}

export function buildJsDiagnosticSummary(state: Pick<
  Wa2AppState,
  'runtime' | 'screen' | 'scene' | 'offlinePack' | 'aiBreakdown'
>): string {
  const platform = state.runtime.platform;
  return JSON.stringify(
    {
      appVersion: platform.appVersion,
      platform: platform.capabilities.platform,
      screen: state.screen,
      scene: state.scene,
      offlinePack: state.offlinePack,
      aiSource:
        state.aiBreakdown?.status.kind === 'ready'
          ? state.aiBreakdown.status.data.source
          : state.aiBreakdown?.status.kind ?? null,
      runtime: state.runtime.getDiagnostics?.() ?? null,
    },
    null,
    2,
  );
}

export type ScreenRoute = 'title' | 'assets' | 'game' | 'load' | 'cg' | 'bgm' | 'replay' | 'config';
export type ConfigCategory = 'ALL' | 'TEXT_DISPLAY' | 'AUDIO' | 'CLOUD_SYNC' | 'AI' | 'UPDATE';
export type GameOverlay = 'NONE' | 'MENU' | 'BACKLOG' | 'SAVE' | 'LOAD' | 'CONFIG';

export interface UndoActionState {
  readonly token: number;
  readonly message: string;
  readonly previousData: SaveData;
}

export interface TitleSyncFeedback {
  readonly id: number;
  readonly message: string;
  readonly isError: boolean;
}

export interface AiSecretsDraft {
  readonly geminiApiKey: string;
  readonly vertexServiceAccountJson: string;
  readonly vertexAccessToken: string;
  readonly vertexApiKey: string;
  readonly openAIApiKey: string;
  readonly extraHeaders: string;
}

export interface Wa2AppState {
  readonly runtime: Wa2UiRuntime;

  // Navigation
  readonly screen: ScreenRoute;
  readonly configCategory: ConfigCategory;
  readonly feedbackDialogOpen: boolean;
  readonly diagLogModalOpen: boolean;
  readonly diagLogText: string;

  // Settings & secure secrets (never serialized into settings.json)
  readonly settings: SettingsV2;
  readonly aiSecrets: AiSecretsDraft;

  // Assets & Preflight
  readonly assetsReady: boolean;
  readonly assetLabel: string | null;
  readonly preflightRows: readonly PakPreflightRow[];
  readonly importProgress: FolderImportProgress | null;

  // Saves & Locks
  readonly saves: Readonly<Record<number, SaveSlotMeta>>;
  readonly lockedSlots: Readonly<Record<number, boolean>>;
  readonly latestContinuable: SaveSlotMeta | null;

  // Active Game Session
  readonly scene: string;
  readonly stage: StageState;
  readonly currentLine: DialogueLine | null;
  readonly page: readonly DialogueLine[];
  readonly choices: readonly ChoiceOption[];
  readonly backlog: readonly LineRef[];
  readonly wait: WaitState | null;
  readonly visibleJp: number;
  readonly visibleCn: number;
  readonly revealDone: boolean;
  readonly autoMode: boolean;
  readonly skipToggle: boolean;
  readonly holdSkipping: boolean;
  readonly windowHidden: boolean;
  readonly inReplayMode: boolean;
  readonly overlay: GameOverlay;
  readonly movieStem: string | null;
  readonly movieSkipGate: MovieSkipGate | null;
  readonly movieHintVisible: boolean;
  readonly revealedRubyGroups: readonly number[];
  readonly revealedPageRubyGroups: Readonly<Record<string, readonly number[]>>;
  readonly toast: string | null;
  readonly undoAction: UndoActionState | null;

  // BGM Gallery Player state
  readonly bgmCurrentSlot: number;
  readonly bgmPlaying: boolean;
  readonly bgmPaused: boolean;
  readonly bgmPlayMode: BgmPlayMode;

  // CG Gallery viewer state (tracked so hardware back closes viewer first)
  readonly cgViewerOpen: boolean;

  // AI Breakdown & Offline Pack
  readonly aiBreakdown: AiBreakdownSessionState | null;
  readonly aiCache: Readonly<Record<string, AiBreakdownData>>;
  readonly aiCacheStats: AiCacheStats;
  readonly aiPrefetchedCount: number;
  readonly aiPrefetchHitCount: number;
  readonly aiTesting: boolean;
  readonly aiTestResult: AiTestResult | null;
  readonly offlinePack: OfflinePackUiState;

  // Cloud Sync & Conflicts
  readonly cloudSync: CloudSyncUiState;
  readonly conflictOverlayOpen: boolean;
  readonly titleSyncFeedback: TitleSyncFeedback | null;

  // Updates & Passive OTA
  readonly otaStatus: OtaStatus | null;
  readonly apkUpdate: ApkUpdateUiState;
  readonly apkUpdateDialogOpen: boolean;

  // Actions
  navigate(screen: ScreenRoute): void;
  openConfig(category?: ConfigCategory): void;
  backToTitle(autoSave?: boolean): void;
  updateSettings(updater: (prev: SettingsV2) => SettingsV2): void;
  updateAiSecret(key: keyof AiSecretsDraft, value: string): void;
  cycleOrientation(isCurrentlyPortrait: boolean): void;

  // Assets
  pickOrImportGameFolder(): Promise<void>;
  importWebkitDirectoryFiles(files: FileList): void;
  mountRealResourceSource(source: ResourceSource): Promise<boolean>;
  hydrateFromRealRuntime(payload: RuntimeHydrationPayload): void;
  applyCloudSyncState(cloudSync: CloudSyncUiState): void;
  refreshCurrentLine(): void;
  cancelFolderImport(): Promise<void>;
  rescanAssets(): Promise<void>;

  // Game lifecycle
  startGame(sceneName: string): void;
  continueLatest(): void;
  startReplay(slotNumber: number, scriptName: string): void;
  tickGame(deltaMs: number): void;
  onStageTap(): void;
  chooseOption(index: number): void;
  toggleAuto(): void;
  toggleSkip(): void;
  setHoldSkip(active: boolean): void;
  setWindowHidden(hidden: boolean): void;
  setOverlay(overlay: GameOverlay): void;
  toggleQuickLang(): void;
  replayCurrentVoice(): void;
  replayLineVoice(ref: LineRef): void;
  revealRubyGroup(groupId: number): void;
  revealPageRubyGroup(lineKey: string, groupId: number): void;
  playMovie(stem: string): void;
  requestMovieSkip(): void;
  finishMovie(): void;
  showToast(message: string): void;
  clearToast(): void;

  // Saves
  saveToSlot(slot: number): boolean;
  loadFromSlot(slot: number): boolean;
  quickSave(): void;
  quickLoad(): void;
  autoSave(captureThumb?: boolean): void;
  performUndo(): void;
  dismissUndo(): void;
  toggleSlotLock(slot: number): void;
  deleteSlot(slot: number): void;

  // Galleries
  setCgViewerOpen(open: boolean): void;
  playBgmTrack(slotNumber: number): void;
  toggleBgmPlayPause(): void;
  stopBgm(): void;
  stepBgmTrack(delta: number): void;
  cycleBgmPlayMode(): void;

  // AI
  openAiBreakdown(line: DialogueLine, focusCharIndex?: number | null, isSample?: boolean): Promise<void>;
  openAiSample(): Promise<void>;
  closeAiBreakdown(): void;
  selectAiChunk(chunkId: string): void;
  navigateAiLine(delta: -1 | 1): Promise<void>;
  regenerateAiBreakdown(): Promise<void>;
  sendAiFollowUp(question: string): Promise<void>;
  runStudyBurstPrefetch(): Promise<void>;
  testAiConnection(): Promise<void>;
  clearAiCache(): void;
  downloadOfflinePack(): Promise<void>;
  cancelOfflinePackDownload(): void;
  importLocalOfflinePack(file: File): Promise<void>;
  deleteOfflinePack(): void;

  // Cloud Sync
  selectSyncProvider(provider: SyncProviderId): void;
  signInDrive(): Promise<void>;
  cancelDriveSignIn(): void;
  signOutDrive(): void;
  expireWebDriveTokenForDemo(): void;
  connectWebDav(url: string, username: string, password: string | null): Promise<boolean>;
  disconnectWebDav(): void;
  syncNow(): Promise<void>;
  openConflictOverlay(): void;
  closeConflictOverlay(): void;
  resolveConflict(conflictId: string, choice: ConflictChoice): Promise<void>;
  resolveAllConflicts(choice: ConflictChoice): Promise<void>;
  injectDemoConflict(): void;
  dismissTitleSyncFeedback(): void;

  // Updates (Android-only APK manual check; passive OTA only on mobile)
  openApkUpdateDialog(autoCheck?: boolean): void;
  closeApkUpdateDialog(): void;
  checkForApkUpdate(): Promise<void>;
  downloadApkUpdate(): Promise<void>;
  installApkUpdate(): Promise<void>;
  cancelApkDownload(): void;

  // Feedback & Diagnostics
  openFeedback(): Promise<void>;
  closeFeedbackDialog(): void;
  openDiagLog(): Promise<void>;
  closeDiagLog(): void;

  // Android / Hardware Back (`window.__wa2HandleBack`)
  handleBack(): boolean;
}

function findLatestContinuable(saves: Readonly<Record<number, SaveSlotMeta>>): SaveSlotMeta | null {
  let best: SaveSlotMeta | null = null;
  for (const slot of CONTINUABLE_SLOTS) {
    const meta = saves[slot];
    if (meta && (!best || meta.timestamp > best.timestamp)) {
      best = meta;
    }
  }
  return best;
}

function nextOrientation(current: OrientationMode, isPortrait: boolean): OrientationMode {
  if (current === 'AUTO') return isPortrait ? 'LANDSCAPE' : 'PORTRAIT';
  return current === 'PORTRAIT' ? 'LANDSCAPE' : 'PORTRAIT';
}

function seedInitialSaves(runtime: Wa2UiRuntime): Readonly<Record<number, SaveSlotMeta>> {
  const now = Date.now();
  const data1 = runtime.engine.save(null);
  const autoThumb = generateSyntheticSvgDataUrl('IC · 1001', 'Winter Window · AUTO', 214);
  const slot1Thumb = generateSyntheticSvgDataUrl('IC · 1001', 'Locked Save · No.01', 230);
  const slotAuto: SaveSlotMeta = {
    slot: AUTO_SLOT,
    timestamp: now - 180_000,
    scene: '1001',
    previewJp: data1.previewJp,
    previewCn: data1.previewCn,
    thumbnail: autoThumb,
    locked: false,
    data: { ...data1, timestamp: now - 180_000, thumbnail: autoThumb },
  };
  const slot1: SaveSlotMeta = {
    slot: 1,
    timestamp: now - 900_000,
    scene: '1001',
    previewJp: data1.previewJp,
    previewCn: data1.previewCn,
    thumbnail: slot1Thumb,
    locked: true,
    data: { ...data1, timestamp: now - 900_000, thumbnail: slot1Thumb },
  };
  return {
    [AUTO_SLOT]: slotAuto,
    1: slot1,
  };
}

export function createWa2AppStore(
  runtime: Wa2UiRuntime,
  opts: {
    readonly initialScreen?: ScreenRoute;
    readonly initialSettings?: Partial<SettingsV2>;
    readonly seedDemoSaves?: boolean;
  } = {},
): UseBoundStore<Wa2AppState> {
  let revealAccumJp = 0;
  let revealAccumCn = 0;
  let autoElapsedMs = 0;
  let skipElapsedMs = 0;
  let toastSeq = 0;
  let undoSeq = 0;
  let syncFbSeq = 0;
  let movieHintTimer: ReturnType<typeof setTimeout> | null = null;
  let offlinePackDownloadAbort: AbortController | null = null;
  let offlinePackDownloadGen = 0;
  let aiBreakdownSessionGen = 0;
  let aiBreakdownReqGen = 0;

  const shouldSeedDemo = opts.seedDemoSaves ?? !runtime.isRealRuntime;
  const initialSaves = shouldSeedDemo ? seedInitialSaves(runtime) : {};
  const initialLocked: Record<number, boolean> = {};
  for (const [k, v] of Object.entries(initialSaves)) {
    if (v.locked) initialLocked[Number(k)] = true;
  }

  const initialSettings: SettingsV2 = {
    ...DEFAULT_SETTINGS_V2,
    ...opts.initialSettings,
  };

  const assetsReady = runtime.initialPreflight.some((r) => r.id === 'script' && r.present) ||
    runtime.initialPreflight.some((r) => r.id === 'ck-gal' && r.present);

  const initialScreen: ScreenRoute = opts.initialScreen ?? (assetsReady ? 'title' : 'assets');

  return createStore<Wa2AppState>((set, get) => {
    const syncFromEngine = (resetReveal = true, preDrainedEvents?: EngineEvent[]) => {
      const eng = runtime.engine;
      const line = eng.currentLine;
      const events = preDrainedEvents ? [...preDrainedEvents, ...eng.drainEvents()] : eng.drainEvents();
      let movieStem = get().movieStem;
      let movieSkipGate = get().movieSkipGate;
      let movieHintVisible = get().movieHintVisible;
      let sceneChanged = false;

      for (const ev of events) {
        if (ev.kind === 'PlayMovie') {
          movieStem = ev.stem;
          const lower = ev.stem.toLowerCase();
          const firstView = !get().settings.viewedMovies.includes(lower);
          movieSkipGate = new MovieSkipGate(firstView);
          movieHintVisible = false;
          runtime.audio.pause();
        } else if (ev.kind === 'SceneChanged') {
          sceneChanged = true;
          void runtime.persistSystemData?.().catch(() => {});
        } else if (ev.kind === 'GameEnded') {
          get().backToTitle(false);
          return;
        } else {
          runtime.audio.handle(ev);
        }
      }

      const stageReady = Promise.resolve(runtime.renderer.setStage(eng.stage));
      if (sceneChanged && !get().inReplayMode) {
        const targetScene = eng.scene;
        get().autoSave(false);
        void stageReady
          .then(() => {
            const cur = get();
            if (
              cur.screen === 'game' &&
              !cur.inReplayMode &&
              cur.scene === targetScene &&
              cur.movieStem === null
            ) {
              cur.autoSave(true);
            }
          })
          .catch(() => {});
      }

      const jpLen = line ? extractPlainTextFromRich(line.jp).length : 0;
      const cnLen = line ? extractPlainTextFromRich(line.cn).length : 0;
      const instant = get().settings.textSpeed >= TEXT_SPEED_INSTANT;
      let nextPage = get().page;
      if (line && (nextPage.length === 0 || nextPage[nextPage.length - 1]?.ref.token !== line.ref.token || nextPage[nextPage.length - 1]?.ref.scene !== line.ref.scene)) {
        nextPage = [...nextPage, line].slice(-6);
      }

      if (resetReveal) {
        revealAccumJp = instant ? jpLen : 0;
        revealAccumCn = instant ? cnLen : 0;
        autoElapsedMs = 0;
      }

      set({
        scene: eng.scene,
        stage: eng.stage,
        currentLine: line,
        page: nextPage,
        choices: eng.choices,
        backlog: eng.backlog,
        wait: eng.wait,
        visibleJp: instant ? jpLen : Math.floor(revealAccumJp),
        visibleCn: instant ? cnLen : Math.floor(revealAccumCn),
        revealDone: instant || (Math.floor(revealAccumJp) >= jpLen && Math.floor(revealAccumCn) >= cnLen),
        movieStem,
        movieSkipGate,
        movieHintVisible,
        revealedRubyGroups: resetReveal ? [] : get().revealedRubyGroups,
      });
    };

    const persistSettings = (next: SettingsV2) => {
      if (runtime.persistSettings) {
        void runtime.persistSettings(next).catch(() => {});
      } else {
        void runtime.platform.writeTextFileAtomic('settings.json', JSON.stringify(next, null, 2)).catch(() => {});
      }
      runtime.audio.setVolumes(next.bgmVolume, next.seVolume, next.voiceVolume);
      if (runtime.platform.capabilities.supportsOrientationLock) {
        void runtime.platform.setOrientation(next.orientation).catch(() => {});
      }
    };

    return {
      runtime,

      screen: initialScreen,
      configCategory: 'ALL',
      feedbackDialogOpen: false,
      diagLogModalOpen: false,
      diagLogText: '',

      settings: initialSettings,
      aiSecrets: {
        geminiApiKey: '',
        vertexServiceAccountJson: '',
        vertexAccessToken: '',
        vertexApiKey: '',
        openAIApiKey: '',
        extraHeaders: '',
      },

      assetsReady,
      assetLabel: runtime.initialResourceLabel,
      preflightRows: runtime.initialPreflight,
      importProgress: null,

      saves: initialSaves,
      lockedSlots: initialLocked,
      latestContinuable: findLatestContinuable(initialSaves),

      scene: runtime.engine.scene,
      stage: runtime.engine.stage,
      currentLine: runtime.engine.currentLine,
      page: runtime.engine.currentLine ? [runtime.engine.currentLine] : [],
      choices: runtime.engine.choices,
      backlog: runtime.engine.backlog,
      wait: runtime.engine.wait,
      visibleJp: 999,
      visibleCn: 999,
      revealDone: true,
      autoMode: false,
      skipToggle: false,
      holdSkipping: false,
      windowHidden: false,
      inReplayMode: false,
      overlay: 'NONE',
      movieStem: null,
      movieSkipGate: null,
      movieHintVisible: false,
      revealedRubyGroups: [],
      revealedPageRubyGroups: {},
      toast: null,
      undoAction: null,

      bgmCurrentSlot: 0,
      bgmPlaying: false,
      bgmPaused: false,
      bgmPlayMode: 'LOOP_ALL',

      cgViewerOpen: false,

      aiBreakdown: null,
      aiCache: {},
      aiCacheStats: { entries: 0, bytes: 0 },
      aiPrefetchedCount: 0,
      aiPrefetchHitCount: 0,
      aiTesting: false,
      aiTestResult: null,
      offlinePack: { kind: 'not-installed', partialBytes: 0 },

      cloudSync: {
        activeProvider: 'google-drive',
        driveSignedIn: false,
        driveSigningIn: false,
        driveTokenExpired: false,
        driveAccountEmail: '',
        webDavConnected: false,
        webDavTesting: false,
        webDavUrl: '',
        webDavUsername: '',
        hasWebDavPassword: false,
        isSyncing: false,
        progressMessage: null,
        lastSyncedAtMs: 0,
        lastSummary: null,
        lastError: null,
        conflicts: [],
        isResolvingConflict: false,
      },
      conflictOverlayOpen: false,
      titleSyncFeedback: null,

      otaStatus: runtime.initialOtaStatus,
      apkUpdate: { kind: 'idle' },
      apkUpdateDialogOpen: false,

      navigate(screen) {
        if (screen === 'game') {
          void runtime.platform.setKeepAwake(true).catch(() => {});
          void runtime.platform.setImmersive(true).catch(() => {});
        } else {
          void runtime.platform.setKeepAwake(false).catch(() => {});
          void runtime.platform.setImmersive(false).catch(() => {});
        }
        set({ screen, cgViewerOpen: false });
      },

      openConfig(category = 'ALL') {
        set({ screen: 'config', configCategory: category });
      },

      backToTitle(autoSave = true) {
        const s = get();
        if (s.screen === 'game' && autoSave && !s.inReplayMode) {
          s.autoSave(true);
        }
        void runtime.persistSystemData?.().catch(() => {});
        runtime.audio.stopAll();
        void runtime.platform.setKeepAwake(false).catch(() => {});
        void runtime.platform.setImmersive(false).catch(() => {});
        set({
          screen: 'title',
          overlay: 'NONE',
          autoMode: false,
          skipToggle: false,
          holdSkipping: false,
          windowHidden: false,
          movieStem: null,
          movieSkipGate: null,
          movieHintVisible: false,
          aiBreakdown: null,
          inReplayMode: false,
        });
      },

      updateSettings(updater) {
        const prev = get().settings;
        const next = updater(prev);
        const clampedScale = TextScale.clamp(next.textScale);
        const normalized: SettingsV2 = {
          ...next,
          textScale: clampedScale,
          deckTextScale: TextScale.clamp(next.deckTextScale),
          bgmVolume: Math.max(0, Math.min(100, Math.round(next.bgmVolume))),
          seVolume: Math.max(0, Math.min(100, Math.round(next.seVolume))),
          voiceVolume: Math.max(0, Math.min(100, Math.round(next.voiceVolume))),
          windowOpacity: Math.max(0, Math.min(100, Math.round(next.windowOpacity))),
          aiPrefetchDailyLimit: Math.max(10, Math.min(2000, Math.round(next.aiPrefetchDailyLimit))),
        };
        set({ settings: normalized });
        persistSettings(normalized);
      },

      updateAiSecret(key, value) {
        set((prev) => ({
          aiSecrets: { ...prev.aiSecrets, [key]: value },
        }));
        void runtime.platform.secureSet(`ai.${key}`, value).catch(() => {});
      },

      cycleOrientation(isCurrentlyPortrait) {
        get().updateSettings((s) => ({
          ...s,
          orientation: nextOrientation(s.orientation, isCurrentlyPortrait),
        }));
      },

      async pickOrImportGameFolder() {
        const onProgress = (p: FolderImportProgress) => {
          set({ importProgress: p });
        };
        try {
          const src = await runtime.platform.pickOrImportGameFolder(onProgress);
          if (src) {
            if (runtime.mountResourceSource) {
              const mounted = await runtime.mountResourceSource(src);
              set({
                assetsReady: mounted.assetsReady,
                assetLabel: mounted.assetLabel,
                preflightRows: mounted.preflightRows,
                importProgress: null,
              });
              return;
            }
            const entries = await src.listDir('');
            const names = new Set(entries.map((e) => e.lowerName));
            const rows = buildSyntheticPreflightRows(false).map((r) => {
              const found = names.has(r.fileName.toLowerCase()) || entries.length > 0;
              return { ...r, present: found, detail: found ? 'Detected' : 'Missing' };
            });
            set({
              assetsReady: rows.some((r) => (r.id === 'script' || r.id === 'ck-gal') && r.present),
              assetLabel: src.displayLabel,
              preflightRows: rows,
              importProgress: null,
            });
            return;
          }
          if (runtime.importFolderMock) {
            const rows = await runtime.importFolderMock(onProgress);
            set({
              assetsReady: true,
              assetLabel: runtime.initialResourceLabel ?? 'Selected WA2 Folder',
              preflightRows: rows,
            });
          }
        } catch {
          set({ importProgress: null });
        }
      },

      importWebkitDirectoryFiles(files) {
        if (!files || files.length === 0) return;
        if (runtime.mountWebkitFiles) {
          void runtime
            .mountWebkitFiles(files)
            .then((mounted) => {
              set({
                assetsReady: mounted.assetsReady,
                assetLabel: mounted.assetLabel,
                preflightRows: mounted.preflightRows,
              });
            })
            .catch(() => {});
          return;
        }
        const lowerNames = new Set<string>();
        let hasIc = false;
        let hasMv = false;
        for (let i = 0; i < files.length; i++) {
          const f = files[i]!;
          const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
          const base = f.name.toLowerCase();
          lowerNames.add(base);
          if (rel.toLowerCase().includes('/ic/')) hasIc = true;
          if (base.startsWith('mv') && base.endsWith('.pak')) hasMv = true;
        }
        const rows = buildSyntheticPreflightRows(false).map((r) => {
          let present = false;
          if (r.id === 'font') present = lowerNames.has('fnt.pak') || lowerNames.has('fon.pak');
          else if (r.id === 'ic') present = hasIc;
          else if (r.id === 'mv') present = hasMv;
          else present = lowerNames.has(r.fileName.toLowerCase());
          return {
            ...r,
            present,
            detail: present ? 'Mounted (Zero-Copy FileList)' : 'Missing',
          };
        });
        const valid = rows.some((r) => (r.id === 'script' || r.id === 'ck-gal') && r.present);
        set({
          assetsReady: valid,
          assetLabel: `Web Folder (${files.length} files · Zero-Copy)`,
          preflightRows: rows,
        });
      },

      async mountRealResourceSource(source) {
        if (!runtime.mountResourceSource) return false;
        const mounted = await runtime.mountResourceSource(source);
        set((s) => ({
          assetsReady: mounted.assetsReady,
          assetLabel: mounted.assetLabel,
          preflightRows: mounted.preflightRows,
          screen: !opts.initialScreen && mounted.assetsReady && s.screen === 'assets' ? 'title' : s.screen,
        }));
        return mounted.assetsReady;
      },

      hydrateFromRealRuntime(payload) {
        const mergedSettings: SettingsV2 = {
          ...payload.settings,
          ...opts.initialSettings,
        };
        runtime.audio.setVolumes(
          mergedSettings.bgmVolume,
          mergedSettings.seVolume,
          mergedSettings.voiceVolume,
        );
        if (runtime.platform.capabilities.supportsOrientationLock) {
          void runtime.platform.setOrientation(mergedSettings.orientation).catch(() => {});
        }
        set((s) => {
          const nextScreen =
            opts.initialScreen !== undefined
              ? s.screen
              : payload.assetsReady && s.screen === 'assets'
                ? 'title'
                : !payload.assetsReady && s.screen === 'title'
                  ? 'assets'
                  : s.screen;
          return {
            settings: mergedSettings,
            aiSecrets: payload.aiSecrets,
            saves: payload.saves,
            lockedSlots: payload.lockedSlots,
            latestContinuable: findLatestContinuable(payload.saves),
            otaStatus: payload.otaStatus,
            offlinePack: payload.offlinePack,
            cloudSync: payload.cloudSync,
            assetsReady: payload.assetsReady,
            assetLabel: payload.assetLabel,
            preflightRows: payload.preflightRows,
            screen: nextScreen,
          };
        });
      },

      applyCloudSyncState(cloudSync) {
        set({ cloudSync });
      },

      refreshCurrentLine() {
        const line = runtime.engine.currentLine;
        if (!line) return;
        set({ currentLine: line });
      },

      async cancelFolderImport() {
        await runtime.platform.cancelFolderImport().catch(() => {});
        set((s) => ({
          importProgress: s.importProgress ? { ...s.importProgress, phase: 'cancelled' } : null,
        }));
      },

      async rescanAssets() {
        const src = await runtime.platform.getResourceSource().catch(() => null);
        if (src) {
          if (runtime.mountResourceSource) {
            const mounted = await runtime.mountResourceSource(src);
            set({
              assetsReady: mounted.assetsReady,
              assetLabel: mounted.assetLabel,
              preflightRows: mounted.preflightRows,
            });
            return;
          }
          set({ assetsReady: true, assetLabel: src.displayLabel, preflightRows: buildSyntheticPreflightRows(true) });
        } else {
          set({
            assetsReady: runtime.initialPreflight.some((r) => (r.id === 'script' || r.id === 'ck-gal') && r.present),
            preflightRows: runtime.initialPreflight,
          });
        }
      },

      startGame(sceneName) {
        void runtime.audio.unlock().catch(() => {});
        void runtime.platform.setKeepAwake(true).catch(() => {});
        void runtime.platform.setImmersive(true).catch(() => {});
        runtime.engine.start(sceneName);
        set({
          screen: 'game',
          inReplayMode: false,
          overlay: 'NONE',
          page: [],
          autoMode: false,
          skipToggle: false,
          holdSkipping: false,
          windowHidden: false,
          revealedRubyGroups: [],
          revealedPageRubyGroups: {},
        });
        syncFromEngine(true);
      },

      continueLatest() {
        const latest = get().latestContinuable;
        if (!latest) {
          get().startGame('1001');
          return;
        }
        void runtime.audio.unlock().catch(() => {});
        void runtime.platform.setKeepAwake(true).catch(() => {});
        void runtime.platform.setImmersive(true).catch(() => {});
        runtime.engine.load(latest.data);
        set({
          screen: 'game',
          inReplayMode: false,
          overlay: 'NONE',
          page: [],
          autoMode: false,
          skipToggle: false,
          holdSkipping: false,
          windowHidden: false,
        });
        syncFromEngine(true);
      },

      startReplay(slotNumber, scriptName) {
        void runtime.audio.unlock().catch(() => {});
        void runtime.platform.setKeepAwake(true).catch(() => {});
        void runtime.platform.setImmersive(true).catch(() => {});
        runtime.engine.startReplay(slotNumber, scriptName);
        set({
          screen: 'game',
          inReplayMode: true,
          overlay: 'NONE',
          page: [],
          autoMode: false,
          skipToggle: false,
          holdSkipping: false,
          windowHidden: false,
        });
        syncFromEngine(true);
      },

      tickGame(deltaMs) {
        const s = get();
        if (s.screen !== 'game' || s.overlay !== 'NONE' || s.aiBreakdown !== null || s.movieStem !== null) {
          return;
        }
        const dt = Math.max(0, Math.min(100, deltaMs));
        const skipping = s.holdSkipping || s.skipToggle;

        // Drive real LSCR VM clock & timed/frame waits every frame.
        runtime.engine.skipUnread = s.settings.skipAll;
        runtime.engine.skipMode = skipping ? (s.settings.skipAll ? 'ALL' : 'READ_ONLY') : 'OFF';
        runtime.engine.update(dt);
        const drained = runtime.engine.drainEvents();
        const engLine = runtime.engine.currentLine;
        const lineChanged =
          engLine?.ref.token !== s.currentLine?.ref.token ||
          engLine?.ref.scene !== s.currentLine?.ref.scene ||
          (engLine === null) !== (s.currentLine === null);
        const engineChanged =
          drained.length > 0 ||
          lineChanged ||
          runtime.engine.stage.serial !== s.stage.serial ||
          runtime.engine.choices.length !== s.choices.length ||
          runtime.engine.wait !== s.wait ||
          runtime.engine.isEnded;

        if (engineChanged) {
          syncFromEngine(lineChanged, drained);
          if (get().screen !== 'game' || get().movieStem !== null) return;
        }

        const cur = get();
        const line = cur.currentLine;

        if (skipping && cur.choices.length === 0) {
          const canSkip = cur.settings.skipAll || (line?.read ?? false);
          if (canSkip) {
            skipElapsedMs += dt;
            if (skipElapsedMs >= 60) {
              skipElapsedMs = 0;
              runtime.engine.advance();
              syncFromEngine(true);
            }
            return;
          } else {
            set({ skipToggle: false, holdSkipping: false });
          }
        }

        if (line && !cur.revealDone) {
          const jpLen = extractPlainTextFromRich(line.jp).length;
          const cnLen = extractPlainTextFromRich(line.cn).length;
          const speed = cur.settings.textSpeed;
          if (speed >= TEXT_SPEED_INSTANT) {
            revealAccumJp = jpLen;
            revealAccumCn = cnLen;
          } else {
            const step = (speed * dt) / 1000;
            revealAccumJp = Math.min(jpLen, revealAccumJp + step);
            revealAccumCn = Math.min(cnLen, revealAccumCn + step);
          }
          const vJp = Math.floor(revealAccumJp);
          const vCn = Math.floor(revealAccumCn);
          const done = vJp >= jpLen && vCn >= cnLen;
          if (vJp !== cur.visibleJp || vCn !== cur.visibleCn || done !== cur.revealDone) {
            set({ visibleJp: vJp, visibleCn: vCn, revealDone: done });
          }
          return;
        }

        if (cur.autoMode && line && cur.revealDone && cur.choices.length === 0 && !runtime.audio.isVoicePlaying) {
          autoElapsedMs += dt;
          if (autoElapsedMs >= cur.settings.autoDelayMs) {
            autoElapsedMs = 0;
            runtime.engine.advance();
            syncFromEngine(true);
          }
        }
      },

      onStageTap() {
        const s = get();
        void runtime.audio.unlock().catch(() => {});
        if (s.windowHidden) {
          set({ windowHidden: false });
          return;
        }
        if (s.autoMode || s.skipToggle) {
          set({ autoMode: false, skipToggle: false });
          return;
        }
        if (!s.revealDone && s.currentLine) {
          const jpLen = extractPlainTextFromRich(s.currentLine.jp).length;
          const cnLen = extractPlainTextFromRich(s.currentLine.cn).length;
          revealAccumJp = jpLen;
          revealAccumCn = cnLen;
          set({ visibleJp: jpLen, visibleCn: cnLen, revealDone: true });
          return;
        }
        if (s.choices.length > 0) return;
        const prevToken = s.currentLine?.ref.token;
        const prevScene = s.currentLine?.ref.scene;
        runtime.engine.advance();
        const nextLine = runtime.engine.currentLine;
        const lineChanged =
          nextLine?.ref.token !== prevToken ||
          nextLine?.ref.scene !== prevScene ||
          (nextLine === null) !== (s.currentLine === null);
        syncFromEngine(lineChanged);
        if (get().settings.aiPrefetchEnabled) {
          void get().runStudyBurstPrefetch();
        }
      },

      chooseOption(index) {
        runtime.engine.choose(index);
        syncFromEngine(true);
      },

      toggleAuto() {
        autoElapsedMs = 0;
        set((s) => ({ autoMode: !s.autoMode, skipToggle: false }));
      },

      toggleSkip() {
        skipElapsedMs = 0;
        set((s) => ({ skipToggle: !s.skipToggle, autoMode: false }));
      },

      setHoldSkip(active) {
        skipElapsedMs = 0;
        set({ holdSkipping: active });
      },

      setWindowHidden(hidden) {
        set({ windowHidden: hidden });
      },

      setOverlay(overlay) {
        set({ overlay, holdSkipping: false });
      },

      toggleQuickLang() {
        const nextLang = toggleJpBoth(get().settings.lang);
        get().updateSettings((s) => ({ ...s, lang: nextLang }));
      },

      replayCurrentVoice() {
        const voice = get().currentLine?.ref.voice;
        if (voice) runtime.audio.replayVoice(voice);
      },

      replayLineVoice(ref) {
        if (ref.voice) runtime.audio.replayVoice(ref.voice);
      },

      revealRubyGroup(groupId) {
        set((s) =>
          s.revealedRubyGroups.includes(groupId)
            ? s
            : { revealedRubyGroups: [...s.revealedRubyGroups, groupId] },
        );
      },

      revealPageRubyGroup(lineKey, groupId) {
        set((s) => {
          const prev = s.revealedPageRubyGroups[lineKey] ?? [];
          if (prev.includes(groupId)) return s;
          return {
            revealedPageRubyGroups: {
              ...s.revealedPageRubyGroups,
              [lineKey]: [...prev, groupId],
            },
          };
        });
      },

      playMovie(stem) {
        const lower = stem.trim().toLowerCase();
        if (!lower) return;
        const firstView = !get().settings.viewedMovies.includes(lower);
        runtime.audio.pause();
        set({
          movieStem: stem.trim(),
          movieSkipGate: new MovieSkipGate(firstView),
          movieHintVisible: false,
        });
      },

      requestMovieSkip() {
        const gate = get().movieSkipGate;
        if (!gate) {
          get().finishMovie();
          return;
        }
        const shouldSkip = gate.requestSkip();
        if (shouldSkip) {
          get().finishMovie();
          return;
        }
        const token = gate.hintToken;
        set({ movieHintVisible: true });
        if (movieHintTimer) clearTimeout(movieHintTimer);
        movieHintTimer = setTimeout(() => {
          gate.expireHint(token);
          if (get().movieSkipGate === gate && !gate.hintVisible) {
            set({ movieHintVisible: false });
          }
        }, MovieSkipGate.HINT_MS);
      },

      finishMovie() {
        if (movieHintTimer) {
          clearTimeout(movieHintTimer);
          movieHintTimer = null;
        }
        const stem = get().movieStem?.toLowerCase();
        if (stem && !get().settings.viewedMovies.includes(stem)) {
          get().updateSettings((s) => ({
            ...s,
            viewedMovies: [...s.viewedMovies, stem],
          }));
        }
        runtime.audio.resume();
        set({ movieStem: null, movieSkipGate: null, movieHintVisible: false });
        runtime.engine.movieFinished();
        syncFromEngine(true);
      },

      showToast(message) {
        const mySeq = ++toastSeq;
        set({ toast: message });
        setTimeout(() => {
          if (toastSeq === mySeq) set({ toast: null });
        }, 1800);
      },

      clearToast() {
        set({ toast: null });
      },

      saveToSlot(slot) {
        const s = get();
        if (s.lockedSlots[slot]) return false;
        const thumb = runtime.renderer.captureThumbnail();
        const data = runtime.engine.save(thumb);
        const meta: SaveSlotMeta = {
          slot,
          timestamp: data.timestamp,
          scene: data.scene,
          previewJp: data.previewJp,
          previewCn: data.previewCn,
          thumbnail: data.thumbnail,
          locked: false,
          data,
        };
        const nextSaves = { ...s.saves, [slot]: meta };
        set({
          saves: nextSaves,
          latestContinuable: findLatestContinuable(nextSaves),
        });
        if (runtime.persistSaveSlot) {
          void runtime.persistSaveSlot(slot, data).catch(() => {});
        } else {
          const fileName =
            slot === AUTO_SLOT
              ? 'saves/auto.json'
              : slot === QUICK_SLOT
                ? 'saves/quick.json'
                : `saves/slot_${String(slot).padStart(2, '0')}.json`;
          void runtime.platform.writeTextFileAtomic(fileName, JSON.stringify(data)).catch(() => {});
        }
        return true;
      },

      loadFromSlot(slot) {
        const s = get();
        const meta = s.saves[slot];
        if (!meta) return false;
        void runtime.audio.unlock().catch(() => {});
        void runtime.platform.setKeepAwake(true).catch(() => {});
        void runtime.platform.setImmersive(true).catch(() => {});
        const prevSnapshot = s.screen === 'game' ? runtime.engine.save(null) : null;
        runtime.engine.load(meta.data);
        set({
          screen: 'game',
          overlay: 'NONE',
          inReplayMode: false,
          page: [],
          autoMode: false,
          skipToggle: false,
          holdSkipping: false,
        });
        syncFromEngine(true);
        if (prevSnapshot) {
          const token = ++undoSeq;
          set({
            undoAction: {
              token,
              message: slot === QUICK_SLOT ? 'Q.LOAD' : `LOAD #${slot}`,
              previousData: prevSnapshot,
            },
          });
        }
        return true;
      },

      quickSave() {
        const s = get();
        if (s.inReplayMode) return;
        const prevQuick = s.saves[QUICK_SLOT]?.data ?? null;
        const ok = s.saveToSlot(QUICK_SLOT);
        if (ok && prevQuick) {
          const token = ++undoSeq;
          set({
            undoAction: {
              token,
              message: 'Q.SAVE',
              previousData: prevQuick,
            },
          });
        }
      },

      quickLoad() {
        get().loadFromSlot(QUICK_SLOT);
      },

      autoSave(captureThumb = true) {
        const s = get();
        if (s.inReplayMode) return;
        const captured =
          captureThumb && s.movieStem === null ? runtime.renderer.captureThumbnail() : null;
        const prevAuto = s.saves[AUTO_SLOT];
        const fallbackThumb =
          prevAuto && prevAuto.scene === runtime.engine.scene ? prevAuto.thumbnail : null;
        const thumb = captured ?? fallbackThumb;
        const data = runtime.engine.save(thumb);
        const meta: SaveSlotMeta = {
          slot: AUTO_SLOT,
          timestamp: data.timestamp,
          scene: data.scene,
          previewJp: data.previewJp,
          previewCn: data.previewCn,
          thumbnail: data.thumbnail,
          locked: false,
          data,
        };
        const nextSaves = { ...s.saves, [AUTO_SLOT]: meta };
        set({
          saves: nextSaves,
          latestContinuable: findLatestContinuable(nextSaves),
        });
        if (runtime.persistSaveSlot) {
          void runtime.persistSaveSlot(AUTO_SLOT, data).catch(() => {});
        } else {
          void runtime.platform.writeTextFileAtomic('saves/auto.json', JSON.stringify(data)).catch(() => {});
        }
      },

      performUndo() {
        const undo = get().undoAction;
        if (!undo) return;
        runtime.engine.load(undo.previousData);
        set({ undoAction: null, page: [] });
        syncFromEngine(true);
      },

      dismissUndo() {
        set({ undoAction: null });
      },

      toggleSlotLock(slot) {
        const s = get();
        const meta = s.saves[slot];
        if (!meta || slot < 0) return;
        const nextLocked = !meta.locked;
        const nextLockedMap = { ...s.lockedSlots, [slot]: nextLocked };
        const nextSaves = {
          ...s.saves,
          [slot]: { ...meta, locked: nextLocked },
        };
        set({ lockedSlots: nextLockedMap, saves: nextSaves });
        if (runtime.persistSlotLock) {
          void runtime.persistSlotLock(slot, nextLocked).catch(() => {});
        } else {
          const lockedIds = Object.entries(nextLockedMap)
            .filter(([, v]) => v)
            .map(([k]) => Number(k))
            .sort((a, b) => a - b);
          void runtime.platform
            .writeTextFileAtomic(
              'saves/locks.json',
              JSON.stringify({ version: 1, updatedAtMs: Date.now(), lockedSlots: lockedIds }),
            )
            .catch(() => {});
        }
      },

      deleteSlot(slot) {
        const s = get();
        if (slot < 0 || s.lockedSlots[slot]) return;
        const nextSaves = { ...s.saves };
        delete nextSaves[slot];
        set({
          saves: nextSaves,
          latestContinuable: findLatestContinuable(nextSaves),
        });
        if (runtime.deleteSaveSlot) {
          void runtime.deleteSaveSlot(slot).catch(() => {});
        } else {
          const fileName = slot === QUICK_SLOT ? 'saves/quick.json' : `saves/slot_${String(slot).padStart(2, '0')}.json`;
          void runtime.platform.deleteFile(fileName).catch(() => {});
        }
      },

      setCgViewerOpen(open) {
        set({ cgViewerOpen: open });
      },

      playBgmTrack(slotNumber) {
        const entry = runtime.bgmCatalog.find((t) => t.slotNumber === slotNumber);
        if (!entry) return;
        void runtime.audio.unlock().catch(() => {});
        const resolved = runtime.resolveBgmPlayEvent?.(slotNumber);
        if (resolved) {
          runtime.audio.handle(resolved);
        } else {
          const trackNum = String(entry.bgmId).padStart(3, '0');
          runtime.audio.handle({
            kind: 'PlayBgm',
            track: entry.bgmId,
            intro: entry.hasIntroLoop ? `BGM_${trackNum}_A.OGG` : null,
            loop: entry.hasIntroLoop ? `BGM_${trackNum}_B.OGG` : `BGM_${trackNum}.OGG`,
            fadeMs: 0,
            volume: 255,
          });
        }
        set({ bgmCurrentSlot: slotNumber, bgmPlaying: true, bgmPaused: false });
      },

      toggleBgmPlayPause() {
        const s = get();
        if (!s.bgmPlaying) {
          const slot = s.bgmCurrentSlot > 0 ? s.bgmCurrentSlot : 1;
          s.playBgmTrack(slot);
          return;
        }
        if (s.bgmPaused) {
          runtime.audio.resume();
          set({ bgmPaused: false });
        } else {
          runtime.audio.pause();
          set({ bgmPaused: true });
        }
      },

      stopBgm() {
        runtime.audio.handle({ kind: 'StopBgm', fadeMs: 0 });
        set({ bgmPlaying: false, bgmPaused: false });
      },

      stepBgmTrack(delta) {
        const s = get();
        const showAll = s.settings.galleryShowAll;
        const sys = runtime.engine.system;
        const playable = runtime.bgmCatalog.filter(
          (t) => showAll || sys.gflags[100 + t.bgmId] !== 0 || sys.bgmFlags.has(t.bgmId),
        );
        if (playable.length === 0) return;
        if (s.bgmPlayMode === 'SHUFFLE' && playable.length > 1) {
          const nextIdx = (Math.floor(Math.random() * playable.length)) % playable.length;
          s.playBgmTrack(playable[nextIdx]!.slotNumber);
          return;
        }
        const curIdx = playable.findIndex((t) => t.slotNumber === s.bgmCurrentSlot);
        const nextIdx = curIdx < 0 ? 0 : (curIdx + delta + playable.length) % playable.length;
        s.playBgmTrack(playable[nextIdx]!.slotNumber);
      },

      cycleBgmPlayMode() {
        set((s) => ({
          bgmPlayMode:
            s.bgmPlayMode === 'LOOP_ALL'
              ? 'LOOP_ONE'
              : s.bgmPlayMode === 'LOOP_ONE'
                ? 'SHUFFLE'
                : 'LOOP_ALL',
        }));
      },

      async openAiBreakdown(line, focusCharIndex = null, isSample = false) {
        const sessionGen = ++aiBreakdownSessionGen;
        const reqGen = ++aiBreakdownReqGen;
        const key = `${line.ref.scene}:${line.ref.token}`;
        const jpText = extractAiSentenceFromRich(line.jp).text;
        const cnText = extractOfficialCnFromRich(line.cn);
        const speakerJp = extractSpeakerFromRich(line.speakerJp);
        const speakerCn = extractSpeakerFromRich(line.speakerCn);
        const scriptRuby = richTextToRubyTokens(line.jp);
        const cached = get().settings.ai.cacheEnabled ? get().aiCache[key] : undefined;
        const cachedData = cached
          ? cached.source === 'offline-pack'
            ? cached
            : { ...cached, source: 'cached' as const }
          : null;

        set({
          holdSkipping: false,
          autoMode: false,
          aiBreakdown: {
            lineRef: line.ref,
            voice: line.ref.voice,
            isSample,
            jpText,
            cnText,
            speakerJp,
            speakerCn,
            scriptRuby,
            status: cachedData ? { kind: 'ready', data: cachedData } : { kind: 'loading-skeleton' },
            activeChunkId: cachedData ? pickChunkIdForFocus(cachedData.chunks, focusCharIndex) : null,
            focusCharIndex,
            followUps: [],
            sendingFollowUp: false,
          },
          aiPrefetchHitCount: cachedData ? get().aiPrefetchHitCount + 1 : get().aiPrefetchHitCount,
        });

        if (cachedData) return;

        try {
          const data = await runtime.explainLine(line, {
            hasOfflinePack: get().offlinePack.kind === 'installed',
            personaId: get().settings.aiPersonaId,
            settings: get().settings,
            aiSecrets: get().aiSecrets,
          });
          const cur = get().aiBreakdown;
          if (reqGen !== aiBreakdownReqGen || sessionGen !== aiBreakdownSessionGen || !cur) return;
          const nextCache = get().settings.ai.cacheEnabled ? { ...get().aiCache, [key]: data } : get().aiCache;
          const entries = Object.keys(nextCache).length;
          set({
            aiBreakdown: {
              ...cur,
              status: { kind: 'ready', data },
              activeChunkId: pickChunkIdForFocus(data.chunks, cur.focusCharIndex),
            },
            aiCache: nextCache,
            aiCacheStats: { entries, bytes: entries * 2048 },
          });
        } catch (err) {
          const cur = get().aiBreakdown;
          if (reqGen !== aiBreakdownReqGen || sessionGen !== aiBreakdownSessionGen || !cur) return;
          set({
            aiBreakdown: {
              ...cur,
              status: {
                kind: 'error',
                code: mapAiErrorCode(err),
                message: err instanceof Error ? err.message : String(err),
              },
            },
          });
        }
      },

      async openAiSample() {
        const line = runtime.engine.currentLine ?? runtime.engine.resolve({
          scene: '1001',
          token: 1,
          lineNo: 1,
          speakerToken: 100,
          voice: null,
        });
        await get().openAiBreakdown(line, null, true);
      },

      closeAiBreakdown() {
        aiBreakdownSessionGen += 1;
        aiBreakdownReqGen += 1;
        set({ aiBreakdown: null });
      },

      selectAiChunk(chunkId) {
        set((s) => (s.aiBreakdown ? { aiBreakdown: { ...s.aiBreakdown, activeChunkId: chunkId } } : s));
      },

      async navigateAiLine(delta) {
        const cur = get().aiBreakdown;
        if (!cur || cur.isSample) return;
        const backlog = get().backlog;
        const idx = backlog.findIndex(
          (r) => r.scene === cur.lineRef.scene && r.token === cur.lineRef.token,
        );
        const targetIdx = idx >= 0 ? idx + delta : backlog.length - 1;
        const targetRef = backlog[targetIdx];
        if (!targetRef) return;
        const resolved = runtime.engine.resolve(targetRef);
        await get().openAiBreakdown(resolved, null, false);
      },

      async regenerateAiBreakdown() {
        const cur = get().aiBreakdown;
        if (!cur) return;
        const sessionGen = aiBreakdownSessionGen;
        const reqGen = ++aiBreakdownReqGen;
        const key = `${cur.lineRef.scene}:${cur.lineRef.token}`;
        const prevStatus = cur.status;
        const prevActiveChunkId = cur.activeChunkId;
        const line = runtime.engine.resolve(cur.lineRef);
        set({
          aiBreakdown: {
            ...cur,
            status: { kind: 'loading-skeleton' },
          },
        });
        try {
          const data = await runtime.explainLine(line, {
            forceOnline: true,
            hasOfflinePack: get().offlinePack.kind === 'installed',
            personaId: get().settings.aiPersonaId,
            settings: get().settings,
            aiSecrets: get().aiSecrets,
          });
          const latest = get().aiBreakdown;
          if (reqGen !== aiBreakdownReqGen || sessionGen !== aiBreakdownSessionGen || !latest) return;
          const nextCache = get().settings.ai.cacheEnabled ? { ...get().aiCache, [key]: data } : get().aiCache;
          const entries = Object.keys(nextCache).length;
          set({
            aiBreakdown: {
              ...latest,
              status: { kind: 'ready', data },
              activeChunkId: pickChunkIdForFocus(data.chunks, latest.focusCharIndex),
            },
            aiCache: nextCache,
            aiCacheStats: { entries, bytes: entries * 2048 },
          });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const latest = get().aiBreakdown;
          if (reqGen !== aiBreakdownReqGen || sessionGen !== aiBreakdownSessionGen || !latest) return;
          if (prevStatus.kind === 'ready') {
            set({
              aiBreakdown: {
                ...latest,
                status: prevStatus,
                activeChunkId: prevActiveChunkId,
              },
            });
            get().showToast(message);
          } else {
            set({
              aiBreakdown: {
                ...latest,
                status: {
                  kind: 'error',
                  code: mapAiErrorCode(err),
                  message,
                },
              },
            });
          }
        }
      },

      async sendAiFollowUp(question) {
        const trimmed = question.trim();
        const cur = get().aiBreakdown;
        if (!trimmed || !cur || cur.status.kind !== 'ready' || cur.sendingFollowUp) return;
        const sessionGen = aiBreakdownSessionGen;
        const userMsg = { id: `u-${Date.now()}`, role: 'user' as const, text: trimmed, timestampMs: Date.now() };
        set({
          aiBreakdown: {
            ...cur,
            followUps: [...cur.followUps, userMsg],
            sendingFollowUp: true,
          },
        });
        try {
          const reply = await runtime.askFollowUp(trimmed, cur.status.data, get().settings.aiPersonaId, {
            settings: get().settings,
            aiSecrets: get().aiSecrets,
          });
          const latest = get().aiBreakdown;
          if (sessionGen !== aiBreakdownSessionGen || !latest) return;
          set({
            aiBreakdown: {
              ...latest,
              followUps: [
                ...latest.followUps,
                { id: `a-${Date.now()}`, role: 'assistant', text: reply, timestampMs: Date.now() },
              ],
              sendingFollowUp: false,
            },
          });
        } catch (err) {
          const latest = get().aiBreakdown;
          if (sessionGen !== aiBreakdownSessionGen || !latest) return;
          set({
            aiBreakdown: {
              ...latest,
              followUps: latest.followUps.filter((m) => m.id !== userMsg.id),
              sendingFollowUp: false,
            },
          });
          get().showToast(err instanceof Error ? err.message : String(err));
        }
      },

      async runStudyBurstPrefetch() {
        const s = get();
        if (!s.settings.aiPrefetchEnabled) return;
        if (s.aiPrefetchedCount >= s.settings.aiPrefetchDailyLimit) return;
        // Study-burst 10-line prefetch window capped by aiPrefetchDailyLimit (default 300).
        const remaining = s.settings.aiPrefetchDailyLimit - s.aiPrefetchedCount;
        const burst = Math.min(10, remaining, Math.max(1, s.backlog.length));
        set({ aiPrefetchedCount: s.aiPrefetchedCount + burst });
      },

      async testAiConnection() {
        set({ aiTesting: true, aiTestResult: null });
        const result = await runtime.testAiConnection(get().settings.ai.model, {
          settings: get().settings,
          aiSecrets: get().aiSecrets,
        });
        set({ aiTesting: false, aiTestResult: result });
      },

      clearAiCache() {
        set({ aiCache: {}, aiCacheStats: { entries: 0, bytes: 0 } });
      },

      async downloadOfflinePack() {
        if (get().offlinePack.kind === 'downloading') return;
        if (!runtime.downloadOfflinePackFile) {
          const total = 36_144_480;
          set({ offlinePack: { kind: 'downloading', downloadedBytes: Math.round(total * 0.45), totalBytes: total } });
          set({
            offlinePack: {
              kind: 'installed',
              sceneCount: 187,
              lineCount: 48210,
              fileBytes: total,
              source: 'download',
            },
          });
          return;
        }
        const gen = ++offlinePackDownloadGen;
        const abort = new AbortController();
        offlinePackDownloadAbort = abort;
        const cur = get().offlinePack;
        const initialBytes =
          cur.kind === 'not-installed'
            ? cur.partialBytes
            : cur.kind === 'error'
              ? cur.resumableBytes
              : 0;
        set({
          offlinePack: {
            kind: 'downloading',
            downloadedBytes: initialBytes,
            totalBytes: 0,
          },
        });
        try {
          const installed = await runtime.downloadOfflinePackFile({
            signal: abort.signal,
            onProgress: (downloadedBytes, totalBytes) => {
              if (gen !== offlinePackDownloadGen) return;
              set({
                offlinePack: {
                  kind: 'downloading',
                  downloadedBytes,
                  totalBytes: Math.max(0, totalBytes),
                },
              });
            },
          });
          if (gen !== offlinePackDownloadGen) return;
          offlinePackDownloadAbort = null;
          set({ offlinePack: installed });
          const openSheet = get().aiBreakdown;
          if (openSheet && openSheet.status.kind === 'error') {
            const line = runtime.engine.resolve(openSheet.lineRef);
            void get().openAiBreakdown(line, openSheet.focusCharIndex, openSheet.isSample);
          }
        } catch (err) {
          if (offlinePackDownloadAbort === abort) {
            offlinePackDownloadAbort = null;
          }
          if (gen !== offlinePackDownloadGen) return;
          const curPack = get().offlinePack;
          const fallbackBytes = curPack.kind === 'downloading' ? curPack.downloadedBytes : 0;
          const partialBytes =
            (await runtime.getOfflinePackPartialBytes?.().catch(() => null)) ?? fallbackBytes;
          if (gen !== offlinePackDownloadGen) return;
          const isAbort =
            abort.signal.aborted ||
            (err instanceof Error && (err.name === 'AbortError' || /cancel/i.test(err.message)));
          if (isAbort) {
            set({ offlinePack: { kind: 'not-installed', partialBytes } });
            return;
          }
          set({
            offlinePack: {
              kind: 'error',
              message: err instanceof Error ? err.message : String(err),
              resumableBytes: partialBytes,
            },
          });
        }
      },

      cancelOfflinePackDownload() {
        offlinePackDownloadGen += 1;
        const abort = offlinePackDownloadAbort;
        offlinePackDownloadAbort = null;
        abort?.abort();
        const cur = get().offlinePack;
        if (cur.kind === 'downloading') {
          set({ offlinePack: { kind: 'not-installed', partialBytes: cur.downloadedBytes } });
        }
        if (runtime.getOfflinePackPartialBytes) {
          const genAtCancel = offlinePackDownloadGen;
          void runtime
            .getOfflinePackPartialBytes()
            .then((bytes) => {
              if (genAtCancel !== offlinePackDownloadGen) return;
              set((s) =>
                s.offlinePack.kind === 'not-installed'
                  ? { offlinePack: { kind: 'not-installed', partialBytes: bytes } }
                  : s,
              );
            })
            .catch(() => {});
        }
      },

      async importLocalOfflinePack(file) {
        const gen = ++offlinePackDownloadGen;
        offlinePackDownloadAbort?.abort();
        offlinePackDownloadAbort = null;
        const prevPack = get().offlinePack;
        if (runtime.importOfflinePackFile) {
          try {
            const installed = await runtime.importOfflinePackFile(file);
            if (gen !== offlinePackDownloadGen) return;
            set({ offlinePack: installed });
            const openSheet = get().aiBreakdown;
            if (openSheet && openSheet.status.kind === 'error') {
              const line = runtime.engine.resolve(openSheet.lineRef);
              void get().openAiBreakdown(line, openSheet.focusCharIndex, openSheet.isSample);
            }
          } catch (err) {
            if (gen !== offlinePackDownloadGen) return;
            const message = err instanceof Error ? err.message : String(err);
            // If a valid pack is already installed, keep it active instead of clobbering UI state.
            if (prevPack.kind === 'installed') {
              get().showToast(message);
              return;
            }
            const resumableBytes =
              (await runtime.getOfflinePackPartialBytes?.().catch(() => null)) ?? 0;
            if (gen !== offlinePackDownloadGen) return;
            set({
              offlinePack: {
                kind: 'error',
                message,
                resumableBytes,
              },
            });
          }
          return;
        }
        set({
          offlinePack: {
            kind: 'installed',
            sceneCount: 187,
            lineCount: 48210,
            fileBytes: file.size || 36_144_480,
            source: 'local-import',
          },
        });
      },

      deleteOfflinePack() {
        offlinePackDownloadGen += 1;
        offlinePackDownloadAbort?.abort();
        offlinePackDownloadAbort = null;
        void runtime.deleteOfflinePackFile?.().catch(() => {});
        set((s) => {
          const nextCache: Record<string, AiBreakdownData> = {};
          for (const [k, v] of Object.entries(s.aiCache)) {
            if (v.source !== 'offline-pack') nextCache[k] = v;
          }
          const entries = Object.keys(nextCache).length;
          return {
            offlinePack: { kind: 'not-installed', partialBytes: 0 },
            aiCache: nextCache,
            aiCacheStats: { entries, bytes: entries * 2048 },
          };
        });
      },

      selectSyncProvider(provider) {
        if (runtime.cloudSyncManager) {
          void runtime.cloudSyncManager.setActiveProvider(provider === 'webdav' ? 'WEBDAV' : 'GOOGLE_DRIVE');
          return;
        }
        set((s) => ({ cloudSync: { ...s.cloudSync, activeProvider: provider, lastError: null } }));
      },

      async signInDrive() {
        if (runtime.cloudSyncManager) {
          try {
            await runtime.cloudSyncManager.signInGoogleDrive(
              get().settings.webGoogleClientId.trim() || undefined,
            );
          } catch {
            // CloudSyncManager pushes sanitized lastError to subscription.
          }
          return;
        }
        set((s) => ({
          cloudSync: { ...s.cloudSync, driveSigningIn: true, lastError: null },
        }));
        set((s) => ({
          cloudSync: {
            ...s.cloudSync,
            driveSigningIn: false,
            driveSignedIn: true,
            driveTokenExpired: false,
            driveAccountEmail: 'player@example.com',
          },
        }));
      },

      cancelDriveSignIn() {
        set((s) => ({ cloudSync: { ...s.cloudSync, driveSigningIn: false } }));
      },

      signOutDrive() {
        if (runtime.cloudSyncManager) {
          void runtime.cloudSyncManager.signOutGoogleDrive();
          return;
        }
        set((s) => ({
          cloudSync: {
            ...s.cloudSync,
            driveSignedIn: false,
            driveTokenExpired: false,
            driveAccountEmail: '',
          },
        }));
      },

      expireWebDriveTokenForDemo() {
        set((s) => ({
          cloudSync: {
            ...s.cloudSync,
            driveSignedIn: false,
            driveTokenExpired: true,
          },
        }));
      },

      async connectWebDav(url, username, password) {
        const trimmed = url.trim();
        if (
          trimmed.startsWith('http://') &&
          !trimmed.startsWith('http://localhost') &&
          !trimmed.startsWith('http://127.0.0.1') &&
          !trimmed.startsWith('http://10.0.2.2')
        ) {
          set((s) => ({
            cloudSync: {
              ...s.cloudSync,
              webDavTesting: false,
              lastError: 'HTTPS required for non-localhost WebDAV servers',
            },
          }));
          return false;
        }
        if (runtime.cloudSyncManager) {
          try {
            await runtime.cloudSyncManager.connectWebDav(trimmed, username.trim(), password ?? '');
            return true;
          } catch {
            return false;
          }
        }
        set((s) => ({ cloudSync: { ...s.cloudSync, webDavTesting: true, lastError: null } }));
        if (password !== null) {
          void runtime.platform.secureSet('sync.webdavPassword', password).catch(() => {});
        }
        set((s) => ({
          cloudSync: {
            ...s.cloudSync,
            webDavTesting: false,
            webDavConnected: true,
            webDavUrl: trimmed,
            webDavUsername: username.trim(),
            hasWebDavPassword: s.cloudSync.hasWebDavPassword || Boolean(password),
          },
        }));
        return true;
      },

      disconnectWebDav() {
        if (runtime.cloudSyncManager) {
          void runtime.cloudSyncManager.disconnectWebDav();
          return;
        }
        set((s) => ({
          cloudSync: {
            ...s.cloudSync,
            webDavConnected: false,
            hasWebDavPassword: false,
          },
        }));
      },

      async syncNow() {
        const cs = get().cloudSync;
        const connected =
          cs.activeProvider === 'google-drive'
            ? cs.driveSignedIn && !cs.driveTokenExpired
            : cs.webDavConnected;
        if (!connected) {
          get().openConfig('CLOUD_SYNC');
          return;
        }
        if (runtime.cloudSyncManager) {
          try {
            const res = await runtime.cloudSyncManager.syncNow();
            if ((res.savesUpdated || res.systemUpdated) && runtime.reloadPersistentData) {
              const reloaded = await runtime.reloadPersistentData();
              set({
                saves: reloaded.saves,
                lockedSlots: reloaded.lockedSlots,
                latestContinuable: findLatestContinuable(reloaded.saves),
              });
            }
            set({
              titleSyncFeedback: {
                id: ++syncFbSeq,
                message:
                  res.pendingConflicts.length > 0
                    ? `Sync completed with ${res.pendingConflicts.length} conflict(s)`
                    : res.errors.length > 0
                      ? res.errors[0]!
                      : `Synced (↑${res.uploaded} ↓${res.downloaded})`,
                isError: res.errors.length > 0,
              },
            });
          } catch (err) {
            set({
              titleSyncFeedback: {
                id: ++syncFbSeq,
                message: err instanceof Error ? err.message : String(err),
                isError: true,
              },
            });
          }
          return;
        }
        set((s) => ({
          cloudSync: { ...s.cloudSync, isSyncing: true, progressMessage: 'Syncing saves…', lastError: null },
        }));
        const now = Date.now();
        set((s) => ({
          cloudSync: {
            ...s.cloudSync,
            isSyncing: false,
            progressMessage: null,
            lastSyncedAtMs: now,
            lastSummary: 'Synced system.json & saves',
          },
          titleSyncFeedback: {
            id: ++syncFbSeq,
            message: 'Synced saves',
            isError: false,
          },
        }));
      },

      openConflictOverlay() {
        if (get().cloudSync.conflicts.length > 0) {
          set({ conflictOverlayOpen: true });
        }
      },

      closeConflictOverlay() {
        set({ conflictOverlayOpen: false });
      },

      async resolveConflict(conflictId, choice) {
        if (runtime.cloudSyncManager) {
          const pending = runtime.cloudSyncManager.getState().pendingConflicts;
          const match = pending.find((c) => c.relativePath === conflictId);
          if (match) {
            await runtime.cloudSyncManager.resolveConflict(match, choice);
            if (runtime.reloadPersistentData) {
              const reloaded = await runtime.reloadPersistentData();
              set({
                saves: reloaded.saves,
                lockedSlots: reloaded.lockedSlots,
                latestContinuable: findLatestContinuable(reloaded.saves),
              });
            }
            set((s) => ({ conflictOverlayOpen: s.cloudSync.conflicts.length > 0 }));
            return;
          }
        }
        set((s) => ({ cloudSync: { ...s.cloudSync, isResolvingConflict: true } }));
        set((s) => {
          const remaining = s.cloudSync.conflicts.filter((c) => c.id !== conflictId);
          return {
            cloudSync: {
              ...s.cloudSync,
              conflicts: remaining,
              isResolvingConflict: false,
              lastSyncedAtMs: Date.now(),
            },
            conflictOverlayOpen: remaining.length > 0,
          };
        });
      },

      async resolveAllConflicts(choice) {
        if (runtime.cloudSyncManager) {
          const pending = [...runtime.cloudSyncManager.getState().pendingConflicts];
          for (const c of pending) {
            await runtime.cloudSyncManager.resolveConflict(c, choice);
          }
          if (runtime.reloadPersistentData) {
            const reloaded = await runtime.reloadPersistentData();
            set({
              saves: reloaded.saves,
              lockedSlots: reloaded.lockedSlots,
              latestContinuable: findLatestContinuable(reloaded.saves),
            });
          }
          set({ conflictOverlayOpen: false });
          return;
        }
        set((s) => ({
          cloudSync: {
            ...s.cloudSync,
            conflicts: [],
            isResolvingConflict: false,
            lastSyncedAtMs: Date.now(),
          },
          conflictOverlayOpen: false,
        }));
      },

      injectDemoConflict() {
        if (!runtime.createDemoConflict) return;
        const conflict = runtime.createDemoConflict(get().saves[1] ?? null);
        set((s) => ({
          cloudSync: { ...s.cloudSync, conflicts: [conflict] },
          conflictOverlayOpen: true,
        }));
      },

      dismissTitleSyncFeedback() {
        set({ titleSyncFeedback: null });
      },

      openApkUpdateDialog(autoCheck = false) {
        if (!runtime.platform.capabilities.supportsApkUpdate) return;
        set({ apkUpdateDialogOpen: true });
        if (autoCheck && (get().apkUpdate.kind === 'idle' || get().apkUpdate.kind === 'error')) {
          void get().checkForApkUpdate();
        }
      },

      closeApkUpdateDialog() {
        if (get().apkUpdate.kind === 'downloading') return;
        set({ apkUpdateDialogOpen: false });
      },

      async checkForApkUpdate() {
        if (!runtime.platform.capabilities.supportsApkUpdate) return;
        set({ apkUpdate: { kind: 'checking' } });
        try {
          const res: ApkReleaseCheckResult = runtime.platform.apkUpdater
            ? await runtime.platform.apkUpdater.checkForUpdate()
            : {
                hasUpdate: false,
                currentVersion: WA2_APP_VERSION,
                latestVersion: WA2_APP_VERSION,
                releaseNotes: '',
                htmlUrl: 'https://github.com/codescv/wa2port/releases',
                apkUrl: null,
                apkName: null,
                apkSize: 0,
                expectedSha256: null,
              };
          set({
            apkUpdate: res.hasUpdate
              ? { kind: 'available', latest: res }
              : { kind: 'up-to-date', latest: res },
          });
        } catch (err) {
          set({
            apkUpdate: { kind: 'error', message: err instanceof Error ? err.message : String(err) },
          });
        }
      },

      async downloadApkUpdate() {
        const cur = get().apkUpdate;
        if (cur.kind !== 'available') return;
        const latest = cur.latest;
        set({ apkUpdate: { kind: 'downloading', latest, bytes: 0, totalBytes: latest.apkSize } });
        try {
          if (runtime.platform.apkUpdater) {
            const dl = await runtime.platform.apkUpdater.downloadAndVerifyApk(latest, (bytes, totalBytes) => {
              set({ apkUpdate: { kind: 'downloading', latest, bytes, totalBytes } });
            });
            set({ apkUpdate: { kind: 'downloaded', latest, path: dl.path, sha256: dl.sha256 } });
          } else {
            set({
              apkUpdate: {
                kind: 'downloaded',
                latest,
                path: `updates/wa2port-v${latest.latestVersion}-release.apk`,
                sha256: latest.expectedSha256 ?? 'verified',
              },
            });
          }
        } catch (err) {
          set({ apkUpdate: { kind: 'error', message: err instanceof Error ? err.message : String(err) } });
        }
      },

      async installApkUpdate() {
        const cur = get().apkUpdate;
        if (cur.kind !== 'downloaded') return;
        if (runtime.platform.apkUpdater) {
          await runtime.platform.apkUpdater.installApk(cur.path);
        }
      },

      cancelApkDownload() {
        set({ apkUpdate: { kind: 'idle' } });
      },

      async openFeedback() {
        if (runtime.platform.capabilities.supportsNativeFeedbackSheet) {
          // iOS native feedback sheet collects VibeDiagnosticLog itself and embeds `diagnosticLog`
          // as the WEB/JS section; pass compact JS runtime diagnostics instead of duplicating native logs.
          const jsSummary = buildJsDiagnosticSummary(get());
          await runtime.platform.submitFeedback({
            to: get().settings.agentFeedbackEmail,
            subject: `wa2port: [v${runtime.platform.appVersion}] Feedback`,
            body: '',
            diagnosticLog: jsSummary,
          });
          return;
        }
        set({ feedbackDialogOpen: true });
      },

      closeFeedbackDialog() {
        set({ feedbackDialogOpen: false });
      },

      async openDiagLog() {
        const raw = await runtime.platform.collectDiagnosticLog(10).catch(() => '');
        set({
          diagLogModalOpen: true,
          diagLogText:
            raw ||
            `[WA2Port v${runtime.platform.appVersion} build ${runtime.platform.buildNumber}]\nplatform=${runtime.platform.capabilities.platform}\nscene=${get().scene}\n[secrets redacted]`,
        });
      },

      closeDiagLog() {
        set({ diagLogModalOpen: false });
      },

      handleBack(): boolean {
        const s = get();
        // 1. Top-most global modals/dialogs
        if (s.diagLogModalOpen) {
          set({ diagLogModalOpen: false });
          return true;
        }
        if (s.feedbackDialogOpen) {
          set({ feedbackDialogOpen: false });
          return true;
        }
        if (s.conflictOverlayOpen) {
          if (!s.cloudSync.isResolvingConflict) set({ conflictOverlayOpen: false });
          return true;
        }
        if (s.apkUpdateDialogOpen) {
          if (s.apkUpdate.kind !== 'downloading') set({ apkUpdateDialogOpen: false });
          return true;
        }

        // 2. GameScreen stack: movie skip gate -> AI sheet -> overlay -> hidden window -> open menu
        if (s.screen === 'game') {
          if (s.movieStem !== null) {
            s.requestMovieSkip();
            return true;
          }
          if (s.aiBreakdown !== null) {
            set({ aiBreakdown: null });
            return true;
          }
          if (s.overlay !== 'NONE') {
            set({ overlay: 'NONE' });
            return true;
          }
          if (s.windowHidden) {
            set({ windowHidden: false });
            return true;
          }
          set({ overlay: 'MENU' });
          return true;
        }

        // 3. AI sample preview over Config
        if (s.aiBreakdown !== null) {
          set({ aiBreakdown: null });
          return true;
        }

        // 4. CG full-screen viewer over CG Gallery
        if (s.screen === 'cg' && s.cgViewerOpen) {
          set({ cgViewerOpen: false });
          return true;
        }

        // 5. Any secondary screen -> Title
        if (s.screen !== 'title') {
          if (s.screen === 'bgm') s.stopBgm();
          set({ screen: 'title' });
          return true;
        }

        // 6. Root TitleScreen: let Android exit/minimize app
        return false;
      },
    };
  });
}
