import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App } from '../app/App.js';
import { createMockUiRuntime } from '../adapters/mock-runtime.js';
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
});
