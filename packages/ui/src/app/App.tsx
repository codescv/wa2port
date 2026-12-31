import { useEffect, useMemo, useRef } from 'react';
import type { ResourceSource } from '@wa2port/engine';
import {
  createPlatformServices,
  getPlatformServices,
  type SettingsV2,
} from '@wa2port/platform';
import './Theme.css';
import { createMockUiRuntime } from '../adapters/mock-runtime.js';
import type { MoviePlaybackStats } from '../adapters/movie-controller.js';
import { createRealUiRuntime } from '../adapters/real-runtime.js';
import type { Wa2UiRuntime } from '../adapters/types.js';
import { AiBreakdownOverlay } from '../features/ai/AiBreakdownOverlay.js';
import { AssetSetupScreen } from '../features/assets/AssetSetupScreen.js';
import { ConfigScreen } from '../features/config/ConfigScreen.js';
import { DiagLogModal } from '../features/config/DiagLogModal.js';
import { FeedbackDialog } from '../features/config/FeedbackDialog.js';
import { BgmGalleryScreen } from '../features/gallery/BgmGalleryScreen.js';
import { CgGalleryScreen } from '../features/gallery/CgGalleryScreen.js';
import { SceneReplayScreen } from '../features/gallery/SceneReplayScreen.js';
import { GameScreen } from '../features/game/GameScreen.js';
import { SaveLoadScreen } from '../features/saveload/SaveLoadScreen.js';
import { CloudSyncConflictOverlay } from '../features/sync/CloudSyncConflictOverlay.js';
import { TitleScreen } from '../features/title/TitleScreen.js';
import { SpikePage } from '../spike/SpikePage.js';
import { createWa2AppStore, type ScreenRoute, type Wa2AppState } from '../store/app-store.js';
import type { UseBoundStore } from '../store/create-store.js';
import { Wa2AppProvider, useAppStore, useAppStoreApi, type ViewportInfo } from './AppContext.js';

export interface Wa2RuntimeDebugBridge {
  mountResourceSource(source: ResourceSource): Promise<boolean>;
  flushPersistence(): Promise<void>;
  playMovie(stem: string): void;
  getDiagnostics(): Record<string, unknown>;
  getMovieStats(): MoviePlaybackStats | null;
  getStateSummary(): {
    readonly screen: ScreenRoute;
    readonly assetsReady: boolean;
    readonly scene: string;
    readonly hasLine: boolean;
    readonly lineToken: number | null;
    readonly stageBg: string | null;
    readonly spriteCount: number;
    readonly saveSlots: readonly number[];
    readonly movieStem: string | null;
  };
}

declare global {
  interface Window {
    __wa2HandleBack?: () => boolean;
    __wa2ActiveMovieStats?: () => MoviePlaybackStats | null;
    __wa2RuntimeBridge?: Wa2RuntimeDebugBridge;
  }
}

function isSpikeRouteRequested(): boolean {
  if (typeof window === 'undefined') return false;
  const search = new URLSearchParams(window.location.search);
  if (search.get('spike') === '1' || search.get('spike') === 'true') return true;
  const hash = window.location.hash.toLowerCase();
  return hash === '#/spike' || hash === '#spike' || hash.startsWith('#/spike?');
}

function isMockHarnessRequested(): boolean {
  if (typeof window === 'undefined') return false;
  const search = new URLSearchParams(window.location.search);
  return (
    search.get('mock') === '1' ||
    search.get('mock') === 'true' ||
    search.has('platform') ||
    search.has('demo')
  );
}

function readDevScreenParam(): ScreenRoute | undefined {
  if (typeof window === 'undefined') return undefined;
  const s = new URLSearchParams(window.location.search).get('screen');
  const allowed: readonly ScreenRoute[] = ['title', 'assets', 'game', 'load', 'cg', 'bgm', 'replay', 'config'];
  return allowed.includes(s as ScreenRoute) ? (s as ScreenRoute) : undefined;
}

function readDevPlatformParam(): 'android' | 'ios' | 'web' | undefined {
  if (typeof window === 'undefined') return undefined;
  const p = new URLSearchParams(window.location.search).get('platform');
  if (p === 'android' || p === 'ios' || p === 'web') return p;
  return undefined;
}

function Wa2AppShell({ onBootReady }: { readonly onBootReady?: () => void }) {
  const store = useAppStoreApi();
  const screen = useAppStore((s) => s.screen);
  const toast = useAppStore((s) => s.toast);
  const runtime = useAppStore((s) => s.runtime);
  const platform = runtime.platform;
  const onBootReadyRef = useRef(onBootReady);
  onBootReadyRef.current = onBootReady;
  const bootSignaledRef = useRef(false);

  // Wire Android hardware back button (`window.__wa2HandleBack`) + PlatformServices.onHardwareBack
  useEffect(() => {
    const handler = () => store.getState().handleBack();
    window.__wa2HandleBack = handler;
    const offNative = platform.onHardwareBack(handler);
    return () => {
      offNative();
      if (window.__wa2HandleBack === handler) {
        delete window.__wa2HandleBack;
      }
    };
  }, [store, platform]);

  // Hydrate real production runtime (engine data, 6-step legacy migration, settings, saves, sync, auto-mount)
  // and signal `onBootReady` ONLY after `runtime.initialize()` succeeds AND the first hydrated frame renders.
  useEffect(() => {
    let alive = true;
    let raf1 = 0;
    let raf2 = 0;
    let fallbackTimer: ReturnType<typeof setTimeout> | null = null;

    const signalBootAfterFirstPaint = () => {
      if (!alive || bootSignaledRef.current) return;
      const fire = () => {
        if (!alive || bootSignaledRef.current) return;
        bootSignaledRef.current = true;
        onBootReadyRef.current?.();
      };
      if (typeof requestAnimationFrame === 'function') {
        raf1 = requestAnimationFrame(() => {
          raf2 = requestAnimationFrame(fire);
        });
      } else {
        fallbackTimer = setTimeout(fire, 0);
      }
    };

    if (!runtime.initialize) {
      signalBootAfterFirstPaint();
    } else {
      void runtime
        .initialize({
          getSettings: () => store.getState().settings,
          onHydrated: (payload) => {
            if (!alive) return;
            store.getState().hydrateFromRealRuntime(payload);
          },
          onCloudSyncChange: (cloudSync) => {
            if (!alive) return;
            store.getState().applyCloudSyncState(cloudSync);
          },
          onFuriganaReady: () => {
            if (!alive) return;
            store.getState().refreshCurrentLine();
          },
        })
        .then(() => {
          signalBootAfterFirstPaint();
        })
        .catch(() => {
          // Intentionally keep boot unconfirmed on init failure so native OTA rollback stays armed.
        });
    }

    return () => {
      alive = false;
      if (raf1 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf1);
      if (raf2 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf2);
      if (fallbackTimer !== null) clearTimeout(fallbackTimer);
    };
  }, [runtime, store]);

  // Secret-free diagnostic & E2E verification bridge (zero credentials exposed).
  useEffect(() => {
    const bridge: Wa2RuntimeDebugBridge = {
      mountResourceSource: (source) => store.getState().mountRealResourceSource(source),
      flushPersistence: () => runtime.flushPersistence?.() ?? Promise.resolve(),
      playMovie: (stem) => store.getState().playMovie(stem),
      getDiagnostics: () => runtime.getDiagnostics?.() ?? {},
      getMovieStats: () => window.__wa2ActiveMovieStats?.() ?? null,
      getStateSummary: () => {
        const s = store.getState();
        return {
          screen: s.screen,
          assetsReady: s.assetsReady,
          scene: s.scene,
          hasLine: s.currentLine !== null,
          lineToken: s.currentLine?.ref.token ?? null,
          stageBg: s.stage.bg,
          spriteCount: s.stage.sprites.length,
          saveSlots: Object.keys(s.saves).map(Number),
          movieStem: s.movieStem,
        };
      },
    };
    window.__wa2RuntimeBridge = bridge;
    return () => {
      if (window.__wa2RuntimeBridge === bridge) {
        delete window.__wa2RuntimeBridge;
      }
    };
  }, [runtime, store]);

  // Optional dev/preview overlay triggers via query string (for Playwright visual checks)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const demo = params.get('demo');
    if (demo === 'conflict') {
      store.getState().injectDemoConflict();
    } else if (demo === 'ai') {
      void store.getState().openAiSample();
    } else if (demo === 'token-expired') {
      store.getState().expireWebDriveTokenForDemo();
    }
  }, [store]);

  return (
    <div className="wa2-app-root" data-testid="wa2-app-root">
      {screen === 'title' && <TitleScreen />}
      {screen === 'assets' && <AssetSetupScreen />}
      {screen === 'game' && <GameScreen />}
      {screen === 'load' && <SaveLoadScreen mode="LOAD" />}
      {screen === 'cg' && <CgGalleryScreen />}
      {screen === 'bgm' && <BgmGalleryScreen />}
      {screen === 'replay' && <SceneReplayScreen />}
      {screen === 'config' && <ConfigScreen />}

      {/* AI breakdown over non-game screens (e.g. Config sample preview) */}
      {screen !== 'game' && <AiBreakdownOverlay />}

      {/* Global overlays */}
      <CloudSyncConflictOverlay />
      <FeedbackDialog />
      <DiagLogModal />

      {/* Non-game toast (e.g. Config AI sample regenerate / local pack import errors) */}
      {screen !== 'game' && toast && (
        <div className="wa2-toast wa2-toast--landscape" data-testid="global-toast" role="status">
          {toast}
        </div>
      )}
    </div>
  );
}

export interface AppProps {
  readonly initialRoute?: 'app' | 'spike';
  readonly runtime?: Wa2UiRuntime;
  readonly store?: UseBoundStore<Wa2AppState>;
  readonly initialScreen?: ScreenRoute;
  readonly initialSettings?: Partial<SettingsV2>;
  readonly viewportOverride?: ViewportInfo;
  readonly onBootReady?: () => void;
}

export function App({
  initialRoute,
  runtime,
  store: providedStore,
  initialScreen,
  initialSettings,
  viewportOverride,
  onBootReady,
}: AppProps) {
  const showSpike = initialRoute === 'spike' || (initialRoute === undefined && isSpikeRouteRequested());

  const { appStore, ownedRuntime } = useMemo(() => {
    if (providedStore) return { appStore: providedStore, ownedRuntime: null as Wa2UiRuntime | null };

    let resolvedRuntime: Wa2UiRuntime;
    let owned: Wa2UiRuntime | null = null;

    if (runtime) {
      resolvedRuntime = runtime;
    } else if (isMockHarnessRequested()) {
      const devPlatform = readDevPlatformParam();
      resolvedRuntime = createMockUiRuntime(
        devPlatform === 'android'
          ? {
              platformCapabilities: {
                platform: 'android',
                supportsNativeOta: true,
                supportsApkUpdate: true,
                supportsOrientationLock: true,
                supportsImmersiveMode: true,
                supportsNativeFeedbackEmail: true,
                supportsCorsBypassHttp: true,
              },
            }
          : devPlatform === 'ios'
            ? {
                platformCapabilities: {
                  platform: 'ios',
                  supportsNativeOta: true,
                  supportsApkUpdate: false,
                  supportsOrientationLock: true,
                  supportsImmersiveMode: true,
                  supportsNativeFeedbackSheet: true,
                  supportsCorsBypassHttp: true,
                },
              }
            : {},
      );
    } else {
      const platform = getPlatformServices() ?? createPlatformServices();
      resolvedRuntime = createRealUiRuntime(platform);
      owned = resolvedRuntime;
    }

    const resolvedScreen = initialScreen ?? readDevScreenParam();
    const createdStore = createWa2AppStore(resolvedRuntime, {
      ...(resolvedScreen ? { initialScreen: resolvedScreen } : {}),
      ...(initialSettings ? { initialSettings } : {}),
    });
    return { appStore: createdStore, ownedRuntime: owned };
  }, [providedStore, runtime, initialScreen, initialSettings]);

  useEffect(() => {
    if (!ownedRuntime) return;
    return () => {
      ownedRuntime.dispose?.();
    };
  }, [ownedRuntime]);

  if (showSpike) {
    return <SpikePage />;
  }

  return (
    <Wa2AppProvider
      store={appStore}
      {...(viewportOverride ? { viewportOverride } : {})}
    >
      <Wa2AppShell {...(onBootReady ? { onBootReady } : {})} />
    </Wa2AppProvider>
  );
}
