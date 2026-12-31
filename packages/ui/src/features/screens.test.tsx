import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DEFAULT_SETTINGS_V2, type PlatformServices } from '@wa2port/platform';
import { App } from '../app/App.js';
import { createMockUiRuntime } from '../adapters/mock-runtime.js';
import type { MovieController, MovieStartOptions } from '../adapters/movie-controller.js';
import { createRealUiRuntime } from '../adapters/real-runtime.js';
import { createWa2AppStore } from '../store/app-store.js';

afterEach(() => {
  cleanup();
});

describe('WA2Port v2 UI screens, platform constraints, i18n, galleries, AI, and sync', () => {
  it('enforces iOS passive-OTA-only rule (zero manual update / OTA buttons) vs Android manual APK updater', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);

    // iOS: NO UpdatePill on Title, NO manual APK check button in Config, passive OTA status line only
    const iosRuntime = createMockUiRuntime({
      platformCapabilities: {
        platform: 'ios',
        supportsNativeOta: true,
        supportsApkUpdate: false,
        supportsOrientationLock: true,
        supportsNativeFeedbackSheet: true,
      },
    });
    const iosStore = createWa2AppStore(iosRuntime, { initialScreen: 'title' });
    render(<App store={iosStore} />);
    expect(screen.queryByTestId('title-update-pill')).toBeNull();

    act(() => {
      iosStore.getState().openConfig('UPDATE');
    });
    expect(screen.queryByTestId('config-android-apk-check-btn')).toBeNull();
    expect(screen.getByTestId('ota-passive-status')).toBeTruthy();

    cleanup();

    // Android: HAS UpdatePill on Title, manual APK check button in Config, AND passive OTA status line
    const androidRuntime = createMockUiRuntime({
      platformCapabilities: {
        platform: 'android',
        supportsNativeOta: true,
        supportsApkUpdate: true,
        supportsOrientationLock: true,
        supportsNativeFeedbackEmail: true,
      },
    });
    const androidStore = createWa2AppStore(androidRuntime, { initialScreen: 'title' });
    render(<App store={androidStore} />);
    expect(screen.getByTestId('title-update-pill')).toBeTruthy();

    act(() => {
      androidStore.getState().openConfig('UPDATE');
    });
    expect(screen.getByTestId('config-android-apk-check-btn')).toBeTruthy();
    expect(screen.getByTestId('ota-passive-status')).toBeTruthy();
  });

  it('renders AssetSetupScreen with live PAK preflight checklist, zero manual path text input, and Web zero-copy note', () => {
    const webRuntime = createMockUiRuntime({ platformCapabilities: { platform: 'web' } });
    const store = createWa2AppStore(webRuntime, { initialScreen: 'assets' });
    render(<App store={store} />);

    expect(screen.getByTestId('asset-setup-screen')).toBeTruthy();
    expect(screen.getByTestId('pak-preflight-list').children.length).toBe(11);
    expect(screen.getByTestId('assets-web-zerocopy-note')).toBeTruthy();
    expect(screen.getByTestId('assets-pick-web-fsa')).toBeTruthy();
    expect(screen.getByTestId('assets-pick-web-dir')).toBeTruthy();
    // Strictly NO manual path text field
    expect(document.querySelector('input[type="text"]')).toBeNull();
  });

  it('supports GameScreen portrait Split-Stage Theater, landscape two-column CN/JP, TAP furigana, and movie 2200ms skip gate', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const runtime = createMockUiRuntime();
    const store = createWa2AppStore(runtime, {
      initialScreen: 'game',
      initialSettings: { furiganaMode: 'TAP', textSpeed: 120 },
    });

    const { rerender } = render(
      <App store={store} viewportOverride={{ width: 412, height: 915, isPortrait: true, isCompact: true }} />,
    );
    expect(screen.getByTestId('game-screen').getAttribute('data-orientation-mode')).toBe('portrait');
    expect(screen.getByTestId('quickbar-portrait')).toBeTruthy();
    expect(screen.getByTestId('msg-col-cn')).toBeTruthy();
    expect(screen.getByTestId('msg-col-jp')).toBeTruthy();

    // TAP furigana starts hidden and reveals on click
    const ruby0 = screen.getByTestId('ruby-group-0');
    expect(ruby0.getAttribute('data-ruby-revealed')).toBe('false');
    fireEvent.click(ruby0);
    expect(screen.getByTestId('ruby-group-0').getAttribute('data-ruby-revealed')).toBe('true');

    // Landscape mode switches to two-column CN/JP + SIDE quickbar
    rerender(
      <App store={store} viewportOverride={{ width: 915, height: 412, isPortrait: false, isCompact: false }} />,
    );
    expect(screen.getByTestId('game-screen').getAttribute('data-orientation-mode')).toBe('landscape');
    expect(screen.getByTestId('quickbar-side-left')).toBeTruthy();
    expect(screen.getByTestId('adv-pill-ai')).toBeTruthy();
    expect(screen.getByTestId('adv-pill-voice')).toBeTruthy();

    // Advance to trigger movie and verify 2-tap MovieSkipGate
    act(() => {
      // Step through script to reach movie
      store.getState().onStageTap(); // line 2
      store.getState().onStageTap(); // line 3
      store.getState().onStageTap(); // line 4 (choices)
      store.getState().chooseOption(0); // line 5 (has movieStem)
      store.getState().onStageTap(); // triggers movie
    });
    expect(screen.getByTestId('movie-overlay')).toBeTruthy();
    expect(screen.queryByTestId('movie-skip-pill')).toBeNull();
    // First tap reveals skip pill
    fireEvent.click(screen.getByTestId('movie-overlay'));
    expect(screen.getByTestId('movie-skip-pill')).toBeTruthy();
    // Second tap skips and records stem in viewedMovies
    fireEvent.click(screen.getByTestId('movie-overlay'));
    expect(screen.queryByTestId('movie-overlay')).toBeNull();
    expect(store.getState().settings.viewedMovies).toContain('mv000');
  });

  it('renders SaveLoadScreen with 36 slots + Quick + Auto (LOAD only) and enforces slot lock protection', () => {
    const runtime = createMockUiRuntime();
    const store = createWa2AppStore(runtime, { initialScreen: 'load' });
    render(<App store={store} />);

    // LOAD mode: AUTO + QUICK + 36 slots = 38 cards
    expect(screen.getByTestId('saveload-grid').children.length).toBe(38);
    // Slot 01 is seeded locked -> lock toggle unlocks it
    expect(screen.getByTestId('save-slot-01').getAttribute('data-locked')).toBe('true');
    // Attempting to save into locked slot fails
    expect(store.getState().saveToSlot(1)).toBe(false);
    fireEvent.click(screen.getByTestId('slot-lock-01'));
    expect(screen.getByTestId('save-slot-01').getAttribute('data-locked')).toBe('false');
    expect(store.getState().saveToSlot(1)).toBe(true);
  });

  it('renders CG (149 cards), BGM (63 tracks), and Scene Replay (24 slots) galleries honoring galleryShowAll', () => {
    const runtime = createMockUiRuntime();
    const store = createWa2AppStore(runtime, { initialScreen: 'cg' });
    render(<App store={store} />);

    // CG Gallery: 149 cards, spoiler-safe default galleryShowAll=false
    expect(screen.getByTestId('cg-grid').children.length).toBe(149);
    expect(screen.getByTestId('cg-card-v100500').getAttribute('data-unlocked')).toBe('false');
    fireEvent.click(screen.getByTestId('cg-show-all-toggle'));
    expect(store.getState().settings.galleryShowAll).toBe(true);
    expect(screen.getByTestId('cg-card-v100500').getAttribute('data-unlocked')).toBe('true');

    // Open CG Viewer & verify back closes viewer before gallery
    fireEvent.click(screen.getByTestId('cg-card-v100100'));
    expect(screen.getByTestId('cg-viewer')).toBeTruthy();
    act(() => {
      expect(window.__wa2HandleBack?.()).toBe(true);
    });
    expect(screen.queryByTestId('cg-viewer')).toBeNull();
    expect(screen.getByTestId('cg-gallery-screen')).toBeTruthy();

    // BGM Gallery: 63 tracks
    act(() => {
      store.getState().navigate('bgm');
    });
    expect(screen.getByTestId('bgm-list').children.length).toBe(63);
    fireEvent.click(screen.getByTestId('bgm-track-1'));
    expect(store.getState().bgmPlaying).toBe(true);
    fireEvent.click(screen.getByTestId('bgm-mode-btn'));
    expect(store.getState().bgmPlayMode).toBe('LOOP_ONE');

    // Scene Replay: 24 slots
    act(() => {
      store.getState().navigate('replay');
    });
    expect(screen.getByTestId('replay-grid').children.length).toBe(24);
  });

  it('supports ConfigScreen SettingsV2 matrix, 3 AI providers, Web Drive 304560912778 notice, expired GIS token, and live zh/en/ja i18n', () => {
    const runtime = createMockUiRuntime({ platformCapabilities: { platform: 'web' } });
    const store = createWa2AppStore(runtime, { initialScreen: 'config' });
    render(<App store={store} />);

    // Exact SettingsV2 defaults
    const s = store.getState().settings;
    expect(s.autoDelayMs).toBe(1500);
    expect(s.windowOpacity).toBe(70);
    expect(s.aiTapToAnalyze).toBe(false);
    expect(s.aiPrefetchDailyLimit).toBe(300);
    expect(s.cloudSyncAutoEnabled).toBe(true);
    expect(s.portraitDefaultMigrated).toBe(true);

    // Live zh -> en -> ja i18n switcher
    const langGroup = screen.getByTestId('config-app-lang-segmented');
    fireEvent.click(langGroup.querySelectorAll('button')[2]!); // EN
    expect(screen.getByText('Settings')).toBeTruthy();
    fireEvent.click(langGroup.querySelectorAll('button')[3]!); // JA
    expect(screen.getByText('環境設定')).toBeTruthy();
    fireEvent.click(langGroup.querySelectorAll('button')[1]!); // ZH
    expect(screen.getByText('系统设置')).toBeTruthy();

    // 3rd AI provider: openai-compatible + Web local .wa2ai import note
    fireEvent.click(screen.getByTestId('config-tab-AI'));
    const aiProv = screen.getByTestId('ai-provider-segmented');
    expect(aiProv.querySelectorAll('button').length).toBe(3);
    fireEvent.click(aiProv.querySelectorAll('button')[2]!);
    expect(screen.getByTestId('ai-openai-base-url')).toBeTruthy();
    expect(screen.getByTestId('pack-web-import-note')).toBeTruthy();
    expect(screen.queryByTestId('pack-download-btn')).toBeNull(); // Web uses local .wa2ai import

    // Cloud Sync Web same-project 304560912778 notice + "Sign in again" expired GIS token state
    fireEvent.click(screen.getByTestId('config-tab-CLOUD_SYNC'));
    expect(screen.getByTestId('web-drive-project-notice').textContent).toContain('304560912778');
    act(() => {
      store.getState().expireWebDriveTokenForDemo();
    });
    expect(screen.getByTestId('drive-token-expired-banner')).toBeTruthy();
    expect(screen.getByTestId('drive-signin-again-btn')).toBeTruthy();
  });

  it('renders AiBreakdownOverlay (Simplified Chinese output even in EN UI) and CloudSyncConflictOverlay', async () => {
    const runtime = createMockUiRuntime();
    const store = createWa2AppStore(runtime, {
      initialScreen: 'config',
      initialSettings: { appLanguage: 'EN' },
    });
    render(<App store={store} />);

    // Open AI Breakdown sample while UI is English -> AI explanations stay Simplified Chinese!
    await act(async () => {
      await store.getState().openAiSample();
    });
    await waitFor(() => expect(screen.getByTestId('ai-breakdown-overlay')).toBeTruthy());
    expect(screen.getByTestId('ai-ruby-sentence')).toBeTruthy();
    expect(screen.getByTestId('ai-chunk-detail').textContent).toContain('口语');

    // Follow-up reply stays Simplified Chinese
    fireEvent.change(screen.getByTestId('ai-followup-input'), { target: { value: 'Why だね?' } });
    fireEvent.click(screen.getByTestId('ai-followup-send'));
    await waitFor(() => {
      expect(screen.getByTestId('ai-followup-section').textContent).toContain('终助词');
    });

    // Inject & resolve Cloud Sync Conflict overlay
    act(() => {
      store.getState().closeAiBreakdown();
      store.getState().injectDemoConflict();
    });
    expect(screen.getByTestId('cloud-sync-conflict-overlay')).toBeTruthy();
    fireEvent.click(screen.getByTestId('conflict-keep-local'));
    await waitFor(() => {
      expect(screen.queryByTestId('cloud-sync-conflict-overlay')).toBeNull();
    });
  });

  it('auto-finishes MovieOverlay on error/missing archive and never restarts on AUTO benchmark or volume change (M-U2, M-U3)', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    let capturedOpts: MovieStartOptions | null = null;
    const startWasmOnCanvas = vi.fn((_canvas: HTMLCanvasElement, opts: MovieStartOptions) => {
      capturedOpts = opts;
    });
    const setVolume = vi.fn();
    const stop = vi.fn();
    const fakeCtrl = {
      resolveLooseMp4Url: vi.fn(async () => null),
      startWasmOnCanvas,
      setVolume,
      stop,
      getStats: vi.fn(() => ({
        stem: 'mv000',
        relPath: 'mv000.pak',
        mode: 'wasm' as const,
        width: 1280,
        height: 720,
        durationMs: 1000,
        sampleRate: 44100,
        channels: 2,
        framesRendered: 1,
        audioChunksScheduled: 1,
        lastPtsMs: 0,
        lastMeanLuma: 120,
        eof: false,
        error: null,
      })),
    } as unknown as MovieController;

    const base = createMockUiRuntime();
    const runtime = {
      ...base,
      createMovieController: () => fakeCtrl,
    };
    const store = createWa2AppStore(runtime, { initialScreen: 'game' });
    render(<App store={store} />);

    // Start movie and verify AUTO benchmark & volume updates do NOT restart playback (M-U3)
    act(() => {
      store.getState().playMovie('mv000');
    });
    await waitFor(() => expect(startWasmOnCanvas).toHaveBeenCalledTimes(1));

    act(() => {
      capturedOpts?.onAutoSdResolved?.(true);
      store.getState().updateSettings((s) => ({ ...s, bgmVolume: 40 }));
    });
    expect(store.getState().settings.movieAutoSdResolved).toBe(true);
    expect(startWasmOnCanvas).toHaveBeenCalledTimes(1);
    expect(setVolume).toHaveBeenCalledWith(0.4);

    // Decode error auto-finishes immediately (M-U2)
    act(() => {
      capturedOpts?.onError?.('decode failed', false);
    });
    expect(store.getState().movieStem).toBeNull();

    // Missing archive auto-finishes after 1500ms notice instead of sticking forever (M-U2)
    vi.useFakeTimers();
    try {
      startWasmOnCanvas.mockClear();
      act(() => {
        store.getState().playMovie('mv001');
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(startWasmOnCanvas).toHaveBeenCalledTimes(1);
      act(() => {
        capturedOpts?.onError?.('Movie archive not found', true);
      });
      expect(store.getState().movieStem).toBe('mv001');
      act(() => {
        vi.advanceTimersByTime(1500);
      });
      expect(store.getState().movieStem).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('defers App onBootReady until runtime.initialize() resolves and never fires on init rejection (M-P2)', async () => {
    let resolveInit!: () => void;
    const pendingInit = new Promise<void>((r) => {
      resolveInit = r;
    });
    const base1 = createMockUiRuntime();
    const runtimeOk = {
      ...base1,
      initialize: vi.fn(async () => {
        await pendingInit;
        return {
          settings: store1.getState().settings,
          aiSecrets: store1.getState().aiSecrets,
          saves: {},
          lockedSlots: [],
          otaStatus: null,
          offlinePack: store1.getState().offlinePack,
          cloudSync: store1.getState().cloudSync,
          assetsReady: false,
          assetLabel: null,
          preflightRows: [],
        };
      }),
    };
    const store1 = createWa2AppStore(runtimeOk, { initialScreen: 'title' });
    const onBootReady = vi.fn();
    render(<App store={store1} onBootReady={onBootReady} />);

    // Must NOT fire synchronously or before initialize resolves
    expect(onBootReady).not.toHaveBeenCalled();

    act(() => {
      resolveInit();
    });
    await waitFor(() => expect(onBootReady).toHaveBeenCalledTimes(1));

    cleanup();

    // Rejection path: onBootReady must NEVER be invoked so OTA rollback remains armed
    const base2 = createMockUiRuntime();
    const runtimeFail = {
      ...base2,
      initialize: vi.fn(async () => {
        throw new Error('corrupt bundle init');
      }),
    };
    const store2 = createWa2AppStore(runtimeFail, { initialScreen: 'title' });
    const onBootReadyFail = vi.fn();
    render(<App store={store2} onBootReady={onBootReadyFail} />);

    await new Promise((r) => setTimeout(r, 60));
    expect(onBootReadyFail).not.toHaveBeenCalled();
  });

  it('preserves legacy settings.json untouched when runLegacyMigrationIfNeeded reports an error (M-P3)', async () => {
    const legacySettingsJson = JSON.stringify({
      textSpeed: 60,
      ai: { provider: 'gemini', apiKey: 'LEGACY_SECRET_DO_NOT_STRIP' },
    });
    const writeTextFileAtomic = vi.fn(async (_rel: string, _content: string) => {});
    const fakePlatform = {
      capabilities: {
        platform: 'android',
        supportsNativeOta: true,
        supportsApkUpdate: true,
        supportsOrientationLock: true,
        supportsImmersiveMode: true,
        supportsNativeFeedbackSheet: false,
        supportsNativeFeedbackEmail: true,
        supportsCorsBypassHttp: true,
      },
      appVersion: '2.0.0',
      buildNumber: 200,
      http: {
        request: vi.fn(async () => ({ status: 200, headers: {}, body: new Uint8Array() })),
      },
      ota: null,
      apkUpdater: null,
      pickGameFolder: vi.fn(async () => null),
      getResourceSource: vi.fn(async () => null),
      readTextFile: vi.fn(async (rel: string) => (rel === 'settings.json' ? legacySettingsJson : null)),
      writeTextFileAtomic,
      readBinaryFile: vi.fn(async () => null),
      writeBinaryFileAtomic: vi.fn(async () => {}),
      deleteFile: vi.fn(async () => {}),
      listFiles: vi.fn(async () => []),
      secureGet: vi.fn(async () => null),
      secureSet: vi.fn(async () => {}),
      secureRemove: vi.fn(async () => {}),
      authSession: vi.fn(async () => ({ callbackUrl: '' })),
      setKeepAwake: vi.fn(async () => {}),
      setOrientation: vi.fn(async () => {}),
      setImmersive: vi.fn(async () => {}),
      onLifecycleChange: vi.fn(() => () => {}),
      onHardwareBack: vi.fn(() => () => {}),
      downloadFile: vi.fn(async () => ({ size: 0, sha256: '' })),
      cancelDownload: vi.fn(async () => false),
      collectDiagnosticLog: vi.fn(async () => ''),
      sendFeedback: vi.fn(async () => ({ launched: false, channel: 'none' })),
      runLegacyMigrationIfNeeded: vi.fn(async () => ({
        performed: false,
        fromPlatform: 'android' as const,
        migratedSecretCount: 0,
        syncStatesNormalized: 0,
        legacyVertexProjectReset: false,
        error: 'Keystore temporarily locked',
      })),
    } as unknown as PlatformServices;

    const runtime = createRealUiRuntime(fakePlatform);
    const hydrated = vi.fn();
    const payload = await runtime.initialize!({
      getSettings: () => DEFAULT_SETTINGS_V2,
      onHydrated: hydrated,
      onCloudSyncChange: () => {},
      onFuriganaReady: () => {},
    });

    // Parsed non-secret fields in memory, while NEVER writing/stripping settings.json on disk
    expect(payload.settings.textSpeed).toBe(60);
    expect(writeTextFileAtomic.mock.calls.filter(([p]) => p === 'settings.json')).toHaveLength(0);

    // Even a subsequent persistSettings must NOT overwrite unmigrated legacy settings.json
    await runtime.persistSettings!({ ...payload.settings, textSpeed: 80 });
    expect(writeTextFileAtomic.mock.calls.filter(([p]) => p === 'settings.json')).toHaveLength(0);
    runtime.dispose?.();
  });

  it('clears gallery blob cache on CgGalleryScreen unmount (M-U1) and exposes zero secrets via __wa2RuntimeBridge', () => {
    const clearGalleryImageCache = vi.fn();
    const base = createMockUiRuntime();
    const runtime = { ...base, clearGalleryImageCache };
    const store = createWa2AppStore(runtime, { initialScreen: 'cg' });
    render(<App store={store} />);

    // __wa2RuntimeBridge exposes only redacted diagnostics/state summary, zero secrets
    const diagJson = JSON.stringify({
      diag: window.__wa2RuntimeBridge?.getDiagnostics(),
      summary: window.__wa2RuntimeBridge?.getStateSummary(),
    });
    expect(diagJson).not.toMatch(/apiKey|accessToken|serviceAccount|password|secret/i);

    // Leaving CG gallery revokes gallery blob URLs cleanly
    act(() => {
      store.getState().navigate('title');
    });
    expect(clearGalleryImageCache).toHaveBeenCalledTimes(1);
  });

  it('triggers TitleScreen auto-sync at most once on failure and surfaces sync error text', async () => {
    const base = createMockUiRuntime();
    let syncCalls = 0;
    let store!: ReturnType<typeof createWa2AppStore>;
    const runtime = {
      ...base,
      cloudSyncManager: {
        syncNow: vi.fn(async () => {
          syncCalls += 1;
          store.setState((s) => ({
            cloudSync: { ...s.cloudSync, isSyncing: true, lastError: null },
          }));
          await Promise.resolve();
          store.setState((s) => ({
            cloudSync: {
              ...s.cloudSync,
              isSyncing: false,
              lastSyncedAtMs: 0,
              lastError: 'Path is outside allowed directories: saves/locks.json',
            },
          }));
          return {
            uploaded: 0,
            downloaded: 0,
            conflicts: 0,
            pendingConflicts: [],
            errors: ['Path is outside allowed directories: saves/locks.json'],
            savesUpdated: false,
            systemUpdated: false,
          };
        }),
      },
    } as unknown as ReturnType<typeof createMockUiRuntime>;
    store = createWa2AppStore(runtime, { initialScreen: 'title' });
    store.setState({
      settings: {
        ...store.getState().settings,
        cloudSyncAutoEnabled: true,
      },
      cloudSync: {
        ...store.getState().cloudSync,
        activeProvider: 'webdav',
        webDavConnected: true,
        isSyncing: false,
        lastSyncedAtMs: 0,
        lastError: null,
      },
    });

    render(<App store={store} />);
    await waitFor(() => expect(syncCalls).toBe(1));
    await new Promise((r) => setTimeout(r, 80));
    expect(syncCalls).toBe(1);
    expect(store.getState().titleSyncFeedback).toMatchObject({
      message: 'Path is outside allowed directories: saves/locks.json',
      isError: true,
    });
  });

  it('renders Continue card screenshot for raw JPEG, PNG, and line-wrapped Base64 thumbnails', () => {
    const runtime = createMockUiRuntime();
    const store = createWa2AppStore(runtime, { initialScreen: 'title' });
    const latest = store.getState().latestContinuable!;

    // Line-wrapped PNG base64 should decode with image/png MIME and stripped whitespace.
    const pngB64 = 'iVBORw0KGgoAAAANSUhEUgAA\nAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    store.setState({
      latestContinuable: { ...latest, thumbnail: pngB64 },
    });
    const { container, rerender } = render(<App store={store} />);
    const img1 = container.querySelector('.wa2-continue-thumb img') as HTMLImageElement | null;
    expect(img1).not.toBeNull();
    expect(img1!.getAttribute('src')).toBe(`data:image/png;base64,${pngB64.replace(/\s+/g, '')}`);

    // Raw JPEG base64 should decode with image/jpeg MIME.
    act(() => {
      store.setState({
        latestContinuable: { ...latest, thumbnail: '/9j/4AAQSkZJRgABAQAAAQABAAD/' },
      });
    });
    rerender(<App store={store} />);
    const img2 = container.querySelector('.wa2-continue-thumb img') as HTMLImageElement | null;
    expect(img2!.getAttribute('src')).toBe('data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/');
  });
});
