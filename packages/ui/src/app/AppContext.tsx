import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { getUiStrings, type UiStrings } from '../i18n/index.js';
import { ScreenClass } from '../features/game/game-layout.js';
import type { UseBoundStore } from '../store/create-store.js';
import type { Wa2AppState } from '../store/app-store.js';

const AppStoreContext = createContext<UseBoundStore<Wa2AppState> | null>(null);

export interface ViewportInfo {
  readonly width: number;
  readonly height: number;
  readonly isPortrait: boolean;
  readonly isCompact: boolean;
}

const ViewportContext = createContext<ViewportInfo>({
  width: 412,
  height: 915,
  isPortrait: true,
  isCompact: true,
});

function readViewport(): ViewportInfo {
  const w =
    typeof document !== 'undefined' && document.documentElement?.clientWidth
      ? document.documentElement.clientWidth
      : typeof window !== 'undefined'
        ? window.innerWidth
        : 412;
  const h =
    typeof document !== 'undefined' && document.documentElement?.clientHeight
      ? document.documentElement.clientHeight
      : typeof window !== 'undefined'
        ? window.innerHeight
        : 915;
  const isPortrait = ScreenClass.isPortrait(w, h);
  return { width: w, height: h, isPortrait, isCompact: ScreenClass.isCompact(isPortrait, w) };
}

export function Wa2AppProvider({
  store,
  viewportOverride,
  children,
}: {
  readonly store: UseBoundStore<Wa2AppState>;
  readonly viewportOverride?: ViewportInfo;
  readonly children: ReactNode;
}) {
  const [vp, setVp] = useState<ViewportInfo>(() => viewportOverride ?? readViewport());

  useEffect(() => {
    if (viewportOverride) {
      setVp(viewportOverride);
      return;
    }
    const onResize = () =>
      setVp((prev) => {
        const next = readViewport();
        return prev.width === next.width && prev.height === next.height ? prev : next;
      });
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    const vvp = window.visualViewport;
    vvp?.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
      vvp?.removeEventListener('resize', onResize);
    };
  }, [viewportOverride]);

  return (
    <AppStoreContext.Provider value={store}>
      <ViewportContext.Provider value={viewportOverride ?? vp}>{children}</ViewportContext.Provider>
    </AppStoreContext.Provider>
  );
}

export function useAppStoreApi(): UseBoundStore<Wa2AppState> {
  const store = useContext(AppStoreContext);
  if (!store) throw new Error('useAppStoreApi must be called inside Wa2AppProvider');
  return store;
}

export function useAppStore<U>(selector: (state: Wa2AppState) => U): U {
  const store = useAppStoreApi();
  return store(selector);
}

export function useStrings(): UiStrings {
  const appLanguage = useAppStore((s) => s.settings.appLanguage);
  return getUiStrings(appLanguage);
}

export function useViewport(): ViewportInfo {
  return useContext(ViewportContext);
}

export function formatRelativeTime(timestampMs: number, strings: UiStrings, nowMs = Date.now()): string {
  const diff = Math.max(0, nowMs - timestampMs);
  const min = Math.floor(diff / 60_000);
  if (min < 1) return strings.timeJustNow;
  if (min < 60) return strings.timeMinutesAgo(min);
  if (min < 24 * 60) return strings.timeHoursAgo(Math.floor(min / 60));
  if (min < 7 * 24 * 60) return strings.timeDaysAgo(Math.floor(min / (24 * 60)));
  return formatShortDate(timestampMs);
}

export function formatShortDate(timestampMs: number): string {
  const d = new Date(timestampMs);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatSceneLabel(scene: string, strings: UiStrings): string {
  const first = scene[0];
  if (first === '1') return strings.sceneLabelIc(scene);
  if (first === '2') return strings.sceneLabelCc(scene);
  if (first === '3') return strings.sceneLabelCoda(scene);
  return scene;
}

/**
 * Normalizes a persisted save thumbnail (raw Base64 JPEG/PNG/WebP or `data:` URI,
 * tolerating line-wrapped Base64 from legacy builds) into a browser-safe `<img>` `src`.
 */
export function thumbnailToDataUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('data:')) return trimmed;
  const compact = trimmed.replace(/\s+/g, '');
  if (!compact) return null;
  let mime = 'image/jpeg';
  if (compact.startsWith('iVBOR')) mime = 'image/png';
  else if (compact.startsWith('UklGR')) mime = 'image/webp';
  else if (compact.startsWith('R0lGOD')) mime = 'image/gif';
  else if (compact.startsWith('PHN2Zy') || compact.startsWith('PD94bW')) mime = 'image/svg+xml';
  return `data:${mime};base64,${compact}`;
}
