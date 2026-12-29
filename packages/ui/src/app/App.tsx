import { useEffect, useMemo } from 'react';
import type { SettingsV2 } from '@wa2port/platform';
import './Theme.css';
import { createMockUiRuntime } from '../adapters/mock-runtime.js';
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

declare global {
  interface Window {
    __wa2HandleBack?: () => boolean;
  }
}

function isSpikeRouteRequested(): boolean {
  if (typeof window === 'undefined') return false;
  const search = new URLSearchParams(window.location.search);
  if (search.get('spike') === '1' || search.get('spike') === 'true') return true;
  const hash = window.location.hash.toLowerCase();
  return hash === '#/spike' || hash === '#spike' || hash.startsWith('#/spike?');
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

function Wa2AppShell() {
  const store = useAppStoreApi();
  const screen = useAppStore((s) => s.screen);
  const platform = useAppStore((s) => s.runtime.platform);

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
}

export function App({
  initialRoute,
  runtime,
  store: providedStore,
  initialScreen,
  initialSettings,
  viewportOverride,
}: AppProps) {
  const showSpike = initialRoute === 'spike' || (initialRoute === undefined && isSpikeRouteRequested());

  const appStore = useMemo(() => {
    if (providedStore) return providedStore;
    const devPlatform = readDevPlatformParam();
    const resolvedRuntime =
      runtime ??
      createMockUiRuntime(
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
    const resolvedScreen = initialScreen ?? readDevScreenParam();
    return createWa2AppStore(resolvedRuntime, {
      ...(resolvedScreen ? { initialScreen: resolvedScreen } : {}),
      ...(initialSettings ? { initialSettings } : {}),
    });
  }, [providedStore, runtime, initialScreen, initialSettings]);

  if (showSpike) {
    return <SpikePage />;
  }

  return (
    <Wa2AppProvider
      store={appStore}
      {...(viewportOverride ? { viewportOverride } : {})}
    >
      <Wa2AppShell />
    </Wa2AppProvider>
  );
}
