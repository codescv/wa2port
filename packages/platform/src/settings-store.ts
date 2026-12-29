import {
  DEFAULT_AI_PROVIDER_CONFIG,
  type AiProviderConfig,
  type AiProviderType,
  type AppLanguage,
  type DisplayLang,
  type FuriganaMode,
  type OrientationMode,
  type ProxyAuthStyle,
  type VertexAuthMode,
  type WindowMode,
} from '@wa2port/engine';
import { DEFAULT_SETTINGS_V2, type PlatformServices, type SettingsV2 } from './contracts.js';
import { isLegacyMigrationComplete } from './legacy-migration.js';

export const SETTINGS_FILE_NAME = 'settings.json';
export const TEXT_SPEED_INSTANT = 120;
export const TEXT_SCALE_MIN = 70;
export const TEXT_SCALE_MAX = 150;
export const TEXT_SCALE_STEP = 5;
export const TEXT_SCALE_PRESETS = [85, 100, 115, 130, 145] as const;

const INVISIBLE_PASTE_CHARS_RE = /[\u200B-\u200F\uFEFF\u00A0]/g;
const RETIRED_GEMINI_MODEL_RE = /^gemini-(?:1\.[05]|2\.[05])(?:$|[-.].*)/i;

const SECRET_AI_FIELD_NAMES = new Set([
  'geminiApiKey',
  'vertexServiceAccountJson',
  'vertexAccessToken',
  'vertexAccessTokenValue',
  'vertexApiKey',
  'openAIApiKey',
  'extraHeaders',
]);

export function clampTextScale(percent: number): number {
  if (!Number.isFinite(percent)) return 100;
  return Math.min(TEXT_SCALE_MAX, Math.max(TEXT_SCALE_MIN, Math.round(percent)));
}

/** Next quick-bar font size: 100 -> 115 -> 130 -> 145 -> 85 -> 100 (off-preset -> next preset up). */
export function nextTextScalePreset(current: number): number {
  const clamped = clampTextScale(current);
  for (const preset of TEXT_SCALE_PRESETS) {
    if (preset > clamped) return preset;
  }
  return TEXT_SCALE_PRESETS[0];
}

export function normalizeFeedbackEmail(raw: string): string {
  return raw.replace(INVISIBLE_PASTE_CHARS_RE, '').trim();
}

export function sanitizeModelName(raw: string): string {
  let s = raw
    .replace(/[\u0000-\u001F\u007F-\u009F\u00A0\u180E\u2000-\u200F\u2028-\u202F\u205F-\u206F\u3000\uFEFF]/g, '')
    .replace(/\s+/g, '');
  if (s.toLowerCase().startsWith('models/')) {
    s = s.slice(7);
  }
  return s;
}

export function normalizeAiProviderConfig(
  raw: Record<string, unknown> | undefined | null,
): AiProviderConfig {
  const src = raw && typeof raw === 'object' ? raw : {};
  const providerType = parseAiProviderType(src.providerType);
  const geminiApiVersion = src.geminiApiVersion === 'v1' ? 'v1' : 'v1beta';
  const proxyAuthStyle = parseProxyAuthStyle(src.proxyAuthStyle);
  const vertexAuthMode = parseVertexAuthMode(src.vertexAuthMode);

  const rawModel = typeof src.model === 'string' ? sanitizeModelName(src.model) : '';
  const model =
    !rawModel || (RETIRED_GEMINI_MODEL_RE.test(rawModel) && providerType !== 'openai-compatible')
      ? DEFAULT_AI_PROVIDER_CONFIG.model
      : rawModel;

  let timeoutMs = DEFAULT_AI_PROVIDER_CONFIG.timeoutMs;
  if (typeof src.timeoutMs === 'number' && Number.isFinite(src.timeoutMs) && src.timeoutMs > 0) {
    timeoutMs = Math.round(src.timeoutMs);
  } else if (
    typeof src.timeoutSeconds === 'number' &&
    Number.isFinite(src.timeoutSeconds) &&
    src.timeoutSeconds > 0
  ) {
    timeoutMs = Math.round(src.timeoutSeconds * 1000);
  }

  const temperature =
    typeof src.temperature === 'number' && Number.isFinite(src.temperature)
      ? Math.min(2, Math.max(0, src.temperature))
      : DEFAULT_AI_PROVIDER_CONFIG.temperature;

  const thinkingBudget =
    typeof src.thinkingBudget === 'number' && Number.isFinite(src.thinkingBudget)
      ? Math.round(src.thinkingBudget)
      : DEFAULT_AI_PROVIDER_CONFIG.thinkingBudget;

  return {
    providerType,
    geminiApiVersion,
    customBaseUrl: typeof src.customBaseUrl === 'string' ? src.customBaseUrl.trim() : '',
    proxyAuthStyle,
    vertexProject: typeof src.vertexProject === 'string' ? src.vertexProject.trim() : '',
    vertexLocation:
      typeof src.vertexLocation === 'string' && src.vertexLocation.trim()
        ? src.vertexLocation.trim()
        : DEFAULT_AI_PROVIDER_CONFIG.vertexLocation,
    vertexAuthMode,
    model,
    temperature,
    thinkingBudget,
    timeoutMs: Math.min(300_000, Math.max(5_000, timeoutMs)),
    cacheEnabled: typeof src.cacheEnabled === 'boolean' ? src.cacheEnabled : true,
  };
}

/**
 * Normalizes any parsed settings JSON object into a canonical secret-free `SettingsV2`.
 * Also handles the Android <= v1.4.12 `portraitDefaultMigrated` orientation migration.
 */
export function normalizeSettingsV2(raw: Record<string, unknown> | undefined | null): {
  settings: SettingsV2;
  needsPersist: boolean;
  hadRawSecrets: boolean;
} {
  const src = raw && typeof raw === 'object' ? raw : {};
  const d = DEFAULT_SETTINGS_V2;

  const hadRawSecrets =
    src.ai != null &&
    typeof src.ai === 'object' &&
    Object.keys(src.ai as Record<string, unknown>).some(
      (k) => SECRET_AI_FIELD_NAMES.has(k) && Boolean((src.ai as Record<string, unknown>)[k]),
    );

  const textScale = clampTextScale(asNumber(src.textScale, d.textScale));
  const deckTextScale = clampTextScale(asNumber(src.deckTextScale, textScale));

  let orientation = parseOrientationMode(src.orientation, d.orientation);
  const alreadyMigrated = src.portraitDefaultMigrated === true;
  let needsPersist = hadRawSecrets;

  if (!alreadyMigrated) {
    if (orientation === 'LANDSCAPE' && Object.keys(src).length > 0) {
      orientation = 'PORTRAIT';
      needsPersist = true;
    } else if (Object.keys(src).length > 0) {
      needsPersist = true;
    }
  }

  const viewedMovies = Array.isArray(src.viewedMovies)
    ? [
        ...new Set(
          src.viewedMovies
            .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
            .map((v) => v.trim().toLowerCase()),
        ),
      ]
    : [];

  const cloudSyncAutoEnabled =
    typeof src.cloudSyncAutoEnabled === 'boolean'
      ? src.cloudSyncAutoEnabled
      : typeof src.cloudAutoSync === 'boolean'
        ? src.cloudAutoSync
        : d.cloudSyncAutoEnabled;

  const movieQuality =
    src.movieQuality === 'HD' || src.movieQuality === 'SD' || src.movieQuality === 'AUTO'
      ? src.movieQuality
      : d.movieQuality;

  const movieAutoSdResolved =
    typeof src.movieAutoSdResolved === 'boolean' ? src.movieAutoSdResolved : null;

  const settings: SettingsV2 = {
    textSpeed: clampInt(asNumber(src.textSpeed, d.textSpeed), 5, TEXT_SPEED_INSTANT),
    autoDelayMs: clampInt(asNumber(src.autoDelayMs, d.autoDelayMs), 300, 6000),
    bgmVolume: clampInt(asNumber(src.bgmVolume, d.bgmVolume), 0, 100),
    seVolume: clampInt(asNumber(src.seVolume, d.seVolume), 0, 100),
    voiceVolume: clampInt(asNumber(src.voiceVolume, d.voiceVolume), 0, 100),
    skipAll: typeof src.skipAll === 'boolean' ? src.skipAll : d.skipAll,
    appLanguage: parseAppLanguage(src.appLanguage, d.appLanguage),
    lang: parseDisplayLang(src.lang, d.lang),
    furiganaMode: parseFuriganaMode(src.furiganaMode, d.furiganaMode),
    windowMode: parseWindowMode(src.windowMode, d.windowMode),
    windowOpacity: clampInt(asNumber(src.windowOpacity, d.windowOpacity), 20, 100),
    textScale,
    deckTextScale,
    assetPath: typeof src.assetPath === 'string' && src.assetPath.trim() ? src.assetPath.trim() : null,
    importTreeUri:
      typeof src.importTreeUri === 'string' && src.importTreeUri.trim() ? src.importTreeUri.trim() : null,
    ai: normalizeAiProviderConfig(src.ai as Record<string, unknown> | undefined),
    aiPersonaId:
      typeof src.aiPersonaId === 'string' && src.aiPersonaId.trim()
        ? src.aiPersonaId.trim()
        : d.aiPersonaId,
    aiCustomPersonaName:
      typeof src.aiCustomPersonaName === 'string' ? src.aiCustomPersonaName : d.aiCustomPersonaName,
    aiCustomPersonaSoul:
      typeof src.aiCustomPersonaSoul === 'string' ? src.aiCustomPersonaSoul : d.aiCustomPersonaSoul,
    aiTapToAnalyze: typeof src.aiTapToAnalyze === 'boolean' ? src.aiTapToAnalyze : d.aiTapToAnalyze,
    galleryShowAll: typeof src.galleryShowAll === 'boolean' ? src.galleryShowAll : d.galleryShowAll,
    viewedMovies,
    aiPrefetchEnabled:
      typeof src.aiPrefetchEnabled === 'boolean' ? src.aiPrefetchEnabled : d.aiPrefetchEnabled,
    aiPrefetchDailyLimit: clampInt(asNumber(src.aiPrefetchDailyLimit, d.aiPrefetchDailyLimit), 0, 10_000),
    agentFeedbackEmail:
      typeof src.agentFeedbackEmail === 'string'
        ? normalizeFeedbackEmail(src.agentFeedbackEmail)
        : d.agentFeedbackEmail,
    cloudSyncAutoEnabled,
    orientation,
    portraitDefaultMigrated: true,
    movieQuality,
    movieAutoSdResolved,
    webGoogleClientId:
      typeof src.webGoogleClientId === 'string' ? src.webGoogleClientId.trim() : d.webGoogleClientId,
  };

  return { settings, needsPersist, hadRawSecrets };
}

/** Ensures zero secret keys are ever serialized into `settings.json`. */
export function serializeSettingsV2(settings: SettingsV2): string {
  const { settings: clean } = normalizeSettingsV2(settings as unknown as Record<string, unknown>);
  return `${JSON.stringify(clean, null, 2)}\n`;
}

export interface SettingsLoadOptions {
  /** Skip writing normalized settings back to disk during `load()`. */
  readonly skipAutoPersist?: boolean;
  /** Set true when `runLegacyMigrationIfNeeded()` reported an error so legacy secrets are never stripped. */
  readonly migrationFailed?: boolean;
}

export class SettingsStore {
  private readonly platform: PlatformServices;
  private readonly relPath: string;

  constructor(platform: PlatformServices, relPath = SETTINGS_FILE_NAME) {
    this.platform = platform;
    this.relPath = relPath;
  }

  async load(options?: SettingsLoadOptions): Promise<SettingsV2> {
    const raw = await this.platform.readTextFile(this.relPath);
    if (!raw) return DEFAULT_SETTINGS_V2;
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const { settings, needsPersist, hadRawSecrets } = normalizeSettingsV2(parsed);
      let allowAutoPersist =
        needsPersist && !options?.skipAutoPersist && !options?.migrationFailed;
      if (allowAutoPersist && this.platform.capabilities.platform !== 'web') {
        // On native platforms, never overwrite legacy settings.json (which may still hold
        // unmigrated plaintext ai.* keys) until migration_v2.json confirms completion.
        const migrated = await isLegacyMigrationComplete(this.platform);
        if (!migrated && (hadRawSecrets || needsPersist)) {
          allowAutoPersist = false;
        }
      }
      if (allowAutoPersist) {
        await this.save(settings);
      }
      return settings;
    } catch {
      return DEFAULT_SETTINGS_V2;
    }
  }

  async save(settings: SettingsV2): Promise<void> {
    await this.platform.writeTextFileAtomic(this.relPath, serializeSettingsV2(settings));
  }
}

function asNumber(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function clampInt(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(v)));
}

function parseAppLanguage(v: unknown, fallback: AppLanguage): AppLanguage {
  if (typeof v !== 'string') return fallback;
  switch (v.trim().toUpperCase()) {
    case 'SYSTEM':
      return 'SYSTEM';
    case 'ZH':
      return 'ZH';
    case 'EN':
      return 'EN';
    case 'JA':
      return 'JA';
    default:
      return fallback;
  }
}

function parseDisplayLang(v: unknown, fallback: DisplayLang): DisplayLang {
  if (typeof v !== 'string') return fallback;
  switch (v.trim().toUpperCase()) {
    case 'BOTH':
      return 'BOTH';
    case 'CN':
      return 'CN';
    case 'JP':
      return 'JP';
    default:
      return fallback;
  }
}

function parseFuriganaMode(v: unknown, fallback: FuriganaMode): FuriganaMode {
  if (typeof v !== 'string') return fallback;
  switch (v.trim().toUpperCase()) {
    case 'ALL':
      return 'ALL';
    case 'TAP':
      return 'TAP';
    case 'OFF':
      return 'OFF';
    default:
      return fallback;
  }
}

function parseWindowMode(v: unknown, fallback: WindowMode): WindowMode {
  if (typeof v !== 'string') return fallback;
  switch (v.trim().toUpperCase()) {
    case 'ADV':
      return 'ADV';
    case 'NOVEL':
      return 'NOVEL';
    default:
      return fallback;
  }
}

function parseOrientationMode(v: unknown, fallback: OrientationMode): OrientationMode {
  if (typeof v !== 'string') return fallback;
  switch (v.trim().toUpperCase()) {
    case 'PORTRAIT':
      return 'PORTRAIT';
    case 'LANDSCAPE':
      return 'LANDSCAPE';
    case 'AUTO':
      return 'AUTO';
    default:
      return fallback;
  }
}

function parseAiProviderType(v: unknown): AiProviderType {
  if (v === 'vertex-ai' || v === 'openai-compatible' || v === 'gemini-api') return v;
  return DEFAULT_AI_PROVIDER_CONFIG.providerType;
}

function parseProxyAuthStyle(v: unknown): ProxyAuthStyle {
  if (v === 'x-goog-api-key' || v === 'bearer' || v === 'query-key') return v;
  return DEFAULT_AI_PROVIDER_CONFIG.proxyAuthStyle;
}

function parseVertexAuthMode(v: unknown): VertexAuthMode {
  if (v === 'service-account' || v === 'access-token' || v === 'express-api-key') return v;
  return DEFAULT_AI_PROVIDER_CONFIG.vertexAuthMode;
}
