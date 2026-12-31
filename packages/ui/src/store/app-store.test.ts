import { describe, expect, it } from 'vitest';
import { createMockUiRuntime } from '../adapters/mock-runtime.js';
import { AUTO_SLOT, QUICK_SLOT } from '../adapters/types.js';
import { createWa2AppStore } from './app-store.js';

describe('Wa2AppStore edge cases, Undo, Prefetch, WebDAV policy, and __wa2HandleBack stack', () => {
  it('supports QuickSave/QuickLoad Undo restore and skips AutoSave during Scene Replay', () => {
    const runtime = createMockUiRuntime();
    const store = createWa2AppStore(runtime, { initialScreen: 'title', seedDemoSaves: false });

    store.getState().startGame('1001');
    const line1Token = store.getState().currentLine?.ref.token;
    store.getState().quickSave();
    expect(store.getState().saves[QUICK_SLOT]).toBeTruthy();

    // At default textSpeed=45, first tap completes reveal; second tap advances to line 2
    expect(store.getState().revealDone).toBe(false);
    store.getState().onStageTap();
    expect(store.getState().revealDone).toBe(true);
    expect(store.getState().currentLine?.ref.token).toBe(line1Token);

    store.getState().onStageTap();
    const line2Token = store.getState().currentLine?.ref.token;
    expect(line2Token).not.toBe(line1Token);

    store.getState().quickLoad();
    expect(store.getState().currentLine?.ref.token).toBe(line1Token);
    expect(store.getState().undoAction).not.toBeNull();

    // Perform undo -> jumps back to line 2
    store.getState().performUndo();
    expect(store.getState().currentLine?.ref.token).toBe(line2Token);
    expect(store.getState().undoAction).toBeNull();

    // Start replay and exit -> story auto.json is NOT overwritten with replay scene
    const beforeAuto = store.getState().saves[AUTO_SLOT]?.scene;
    store.getState().startReplay(2, '2031');
    expect(store.getState().inReplayMode).toBe(true);
    store.getState().autoSave(false);
    expect(store.getState().saves[AUTO_SLOT]?.scene).toBe(beforeAuto);
  });

  it('caps study-burst prefetch strictly at settings.aiPrefetchDailyLimit (default 300)', async () => {
    const runtime = createMockUiRuntime();
    const store = createWa2AppStore(runtime, {
      initialScreen: 'game',
      initialSettings: { aiPrefetchEnabled: true, aiPrefetchDailyLimit: 12 },
    });

    // Populate backlog with lines
    store.getState().startGame('1001');
    for (let i = 0; i < 4; i++) store.getState().onStageTap();
    await store.getState().runStudyBurstPrefetch();
    await store.getState().runStudyBurstPrefetch();
    await store.getState().runStudyBurstPrefetch();
    await store.getState().runStudyBurstPrefetch();

    expect(store.getState().aiPrefetchedCount).toBeLessThanOrEqual(12);
    expect(store.getState().aiPrefetchedCount).toBe(12);
  });

  it('enforces HTTPS-only WebDAV (allowing localhost/127.0.0.1/10.0.2.2) and supports local .wa2ai import', async () => {
    const runtime = createMockUiRuntime();
    const store = createWa2AppStore(runtime, { initialScreen: 'config' });

    const bad = await store.getState().connectWebDav('http://dav.example.com/wa2', 'u', 'p');
    expect(bad).toBe(false);
    expect(store.getState().cloudSync.lastError).toContain('HTTPS');

    const localOk = await store.getState().connectWebDav('http://127.0.0.1:8080/dav', 'u', 'p');
    expect(localOk).toBe(true);
    expect(store.getState().cloudSync.webDavConnected).toBe(true);

    // Local .wa2ai import
    const fakePack = new File([new Uint8Array(1024)], 'wa2-ai-pack-v1.wa2ai');
    await store.getState().importLocalOfflinePack(fakePack);
    const pack = store.getState().offlinePack;
    expect(pack.kind).toBe('installed');
    if (pack.kind === 'installed') {
      expect(pack.source).toBe('local-import');
    }
  });

  it('unwinds handleBack in exact priority order across modals, game overlays, hidden window, and screens', async () => {
    const runtime = createMockUiRuntime({
      platformCapabilities: { platform: 'android', supportsApkUpdate: true, supportsNativeOta: true },
    });
    const store = createWa2AppStore(runtime, { initialScreen: 'game' });
    store.getState().startGame('1001');

    // Open layered modals & overlays
    store.getState().setWindowHidden(true);
    store.getState().setOverlay('BACKLOG');
    await store.getState().openAiSample();
    store.getState().injectDemoConflict();
    await store.getState().openFeedback();
    await store.getState().openDiagLog();

    expect(store.getState().handleBack()).toBe(true);
    expect(store.getState().diagLogModalOpen).toBe(false);

    expect(store.getState().handleBack()).toBe(true);
    expect(store.getState().feedbackDialogOpen).toBe(false);

    expect(store.getState().handleBack()).toBe(true);
    expect(store.getState().conflictOverlayOpen).toBe(false);

    expect(store.getState().handleBack()).toBe(true);
    expect(store.getState().aiBreakdown).toBeNull();

    expect(store.getState().handleBack()).toBe(true);
    expect(store.getState().overlay).toBe('NONE');

    expect(store.getState().handleBack()).toBe(true);
    expect(store.getState().windowHidden).toBe(false);

    // Next back in gameplay opens MENU
    expect(store.getState().handleBack()).toBe(true);
    expect(store.getState().overlay).toBe('MENU');

    // Return to title -> root back returns false
    store.getState().backToTitle(false);
    expect(store.getState().screen).toBe('title');
    expect(store.getState().handleBack()).toBe(false);
  });

  it('captures thumbnail on backToTitle/autoSave and preserves same-scene thumbnail when capture returns null', () => {
    const base = createMockUiRuntime();
    let nextThumb: string | null = '/9j/4AAQSkZJRgABAQAAAQABAAD/';
    const runtime = {
      ...base,
      renderer: {
        ...base.renderer,
        captureThumbnail: () => nextThumb,
      },
    };
    const store = createWa2AppStore(runtime, { initialScreen: 'title', seedDemoSaves: false });

    store.getState().startGame('1001');
    store.getState().backToTitle(true);
    expect(store.getState().saves[AUTO_SLOT]?.thumbnail).toBe('/9j/4AAQSkZJRgABAQAAAQABAAD/');
    expect(store.getState().latestContinuable?.thumbnail).toBe('/9j/4AAQSkZJRgABAQAAAQABAAD/');

    // Re-enter same scene; if a later autosave occurs when captureThumbnail returns null,
    // keep the existing same-scene thumbnail instead of clobbering it.
    store.getState().continueLatest();
    nextThumb = null;
    store.getState().autoSave(true);
    expect(store.getState().saves[AUTO_SLOT]?.thumbnail).toBe('/9j/4AAQSkZJRgABAQAAAQABAAD/');
    expect(store.getState().latestContinuable?.thumbnail).toBe('/9j/4AAQSkZJRgABAQAAAQABAAD/');
  });
});
