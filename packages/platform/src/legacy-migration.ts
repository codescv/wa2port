import type { LegacyExportResult, LegacyMigrationReport, SettingsV2 } from './contracts.js';
import { redactSecrets } from './log-redactor.js';
import { SETTINGS_FILE_NAME, normalizeSettingsV2, serializeSettingsV2 } from './settings-store.js';
import { sha256Utf8HexSync } from './sha256.js';

export const MIGRATION_SENTINEL_PATH = 'migration_v2.json';

/**
 * SHA-256 of the trimmed, lowercased legacy default `vertexProject` string.
 * Matched strictly by hash so the legacy identifier never appears as a literal in v2 source.
 */
export const LEGACY_VERTEX_PROJECT_SHA256 =
  '669f0876c372d3cb4896bc947fe6fb2f5ad67ceb6aa01327d29d4b233b92ab67';

export const CANONICAL_SECRET_KEYS = {
  aiGeminiApiKey: 'ai.geminiApiKey',
  aiVertexServiceAccountJson: 'ai.vertexServiceAccountJson',
  aiVertexAccessToken: 'ai.vertexAccessToken',
  aiVertexApiKey: 'ai.vertexApiKey',
  aiOpenAIApiKey: 'ai.openAIApiKey',
  aiExtraHeaders: 'ai.extraHeaders',
  syncOAuthCredentialsJson: 'sync.oauthCredentialsJson',
  syncWebDavCredentialsJson: 'sync.webdavCredentialsJson',
} as const;

const SYNC_STATE_FILES = ['sync_state.json', 'sync_state_webdav.json'] as const;

export interface LegacyMigrationIO {
  readTextFile(relPath: string): Promise<string | null>;
  writeTextFileAtomic(relPath: string, content: string): Promise<void>;
  secureGet(key: string): Promise<string | null>;
  secureSet(key: string, value: string): Promise<void>;
  legacyExport(): Promise<LegacyExportResult>;
  markLegacyMigrated(): Promise<void>;
  nowMs?: () => number;
}

export function shouldResetLegacyVertexProject(
  vertexProject: string,
  targetSha256: string = LEGACY_VERTEX_PROJECT_SHA256,
): boolean {
  const normalized = vertexProject.trim().toLowerCase();
  if (!normalized) return false;
  return sha256Utf8HexSync(normalized) === targetSha256.toLowerCase();
}

/**
 * Normalizes an iOS `sync_state*.json` (`files{}` + `schemaVersion`) document into the
 * canonical Android `SyncModels.kt` shape (`version: 1`, `entries{}`).
 * Returns `{ normalizedJson, changed }` — `changed` is `false` if already canonical or unparseable.
 */
export function normalizeSyncStateJson(rawJson: string): {
  normalizedJson: string;
  changed: boolean;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { normalizedJson: rawJson, changed: false };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { normalizedJson: rawJson, changed: false };
  }
  const obj = parsed as Record<string, unknown>;
  const hasFiles = obj.files != null && typeof obj.files === 'object' && !Array.isArray(obj.files);
  const hasEntries =
    obj.entries != null && typeof obj.entries === 'object' && !Array.isArray(obj.entries);

  if (!hasFiles || (hasEntries && typeof obj.version === 'number' && obj.schemaVersion === undefined)) {
    return { normalizedJson: rawJson, changed: false };
  }

  const rawFiles = obj.files as Record<string, unknown>;
  const entries: Record<
    string,
    {
      baseMd5: string;
      remoteFileId: string;
      remoteModifiedMs: number;
      localSaveTsMs: number;
      remoteToken: string | null;
    }
  > = {};

  for (const [relPath, rawEntry] of Object.entries(rawFiles)) {
    if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) continue;
    const e = rawEntry as Record<string, unknown>;
    const baseMd5 = typeof e.baseMd5 === 'string' ? e.baseMd5.toLowerCase() : '';
    const remoteFileId = typeof e.remoteFileId === 'string' ? e.remoteFileId : '';
    if (!baseMd5 && !remoteFileId) continue;
    entries[relPath] = {
      baseMd5,
      remoteFileId,
      remoteModifiedMs: typeof e.remoteModifiedMs === 'number' ? Math.trunc(e.remoteModifiedMs) : 0,
      localSaveTsMs: typeof e.localSaveTsMs === 'number' ? Math.trunc(e.localSaveTsMs) : 0,
      remoteToken:
        typeof e.remoteToken === 'string' && e.remoteToken.length > 0
          ? e.remoteToken
          : baseMd5 || null,
    };
  }

  const canonical = {
    version: 1,
    serverUrl: typeof obj.serverUrl === 'string' ? obj.serverUrl : null,
    username: typeof obj.username === 'string' ? obj.username : null,
    rootFolderId: typeof obj.rootFolderId === 'string' ? obj.rootFolderId : null,
    savesFolderId: typeof obj.savesFolderId === 'string' ? obj.savesFolderId : null,
    etagMatchesContentMd5:
      typeof obj.etagMatchesContentMd5 === 'boolean' ? obj.etagMatchesContentMd5 : null,
    entries,
  };

  return {
    normalizedJson: `${JSON.stringify(canonical, null, 2)}\n`,
    changed: true,
  };
}

/**
 * Crash-safe, idempotent 6-step legacy migration runner (§(d.2)):
 * 1. Check `migration_v2.json` sentinel; if absent, call read-only `legacyExport()`.
 * 2. Write every non-empty secret via `secureSet` and read back via `secureGet` asserting exact equality.
 * 3. Merge/normalize settings + SHA-256 legacy `vertexProject` reset; atomically write secret-free `settings.json`.
 * 4. Normalize iOS `sync_state*.json` (`files{}` -> `entries{}`) in place.
 * 5. Atomically commit `migration_v2.json` sentinel (`schema: 2, completed: true`).
 * 6. Invoke `markLegacyMigrated()` ONLY after Steps 2–5 succeed and commit.
 */
export async function isLegacyMigrationComplete(
  io: Pick<LegacyMigrationIO, 'readTextFile'>,
): Promise<boolean> {
  const existingSentinel = await io.readTextFile(MIGRATION_SENTINEL_PATH);
  if (!existingSentinel) return false;
  try {
    const parsed = JSON.parse(existingSentinel) as Record<string, unknown>;
    return parsed.schema === 2 && parsed.completed === true;
  } catch {
    return false;
  }
}

export async function runLegacyMigration(io: LegacyMigrationIO): Promise<LegacyMigrationReport> {
  // Step 1: Sentinel check
  if (await isLegacyMigrationComplete(io)) {
    return {
      performed: false,
      fromPlatform: 'none',
      migratedSecretCount: 0,
      syncStatesNormalized: 0,
      legacyVertexProjectReset: false,
    };
  }

  let exported: LegacyExportResult;
  try {
    exported = await io.legacyExport();
  } catch (err) {
    return {
      performed: false,
      fromPlatform: 'none',
      migratedSecretCount: 0,
      syncStatesNormalized: 0,
      legacyVertexProjectReset: false,
      error: redactSecrets(err instanceof Error ? err.message : String(err)),
    };
  }

  const nowMs = io.nowMs ? io.nowMs() : Date.now();
  const hasAnyLegacyPayload =
    exported.hasLegacyData ||
    exported.settingsJson !== null ||
    exported.aiSettingsJson !== null ||
    exported.aiControllerPrefsJson !== null ||
    Object.keys(exported.secrets).length > 0;

  // Even on a fresh install, normalize any existing iOS sync_state if present, otherwise commit sentinel.
  if (!hasAnyLegacyPayload) {
    const syncStatesNormalized = await normalizeAllSyncStates(io);
    await io.writeTextFileAtomic(
      MIGRATION_SENTINEL_PATH,
      `${JSON.stringify({ schema: 2, completed: true, fromPlatform: 'none', migratedAtMs: nowMs })}\n`,
    );
    return {
      performed: syncStatesNormalized > 0,
      fromPlatform: syncStatesNormalized > 0 ? exported.platform : 'none',
      migratedSecretCount: 0,
      syncStatesNormalized,
      legacyVertexProjectReset: false,
    };
  }

  // Step 2: Collect all secrets (from native export + belt-and-suspenders extraction from legacy JSONs)
  const secretsToWrite = collectAllSecrets(exported);
  let migratedSecretCount = 0;
  try {
    for (const [key, value] of Object.entries(secretsToWrite)) {
      if (!value) continue;
      await io.secureSet(key, value);
      const readBack = await io.secureGet(key);
      if (readBack !== value) {
        throw new Error(`Secure store read-back verification failed for key "${key}"`);
      }
      migratedSecretCount += 1;
    }
  } catch (err) {
    // Abort BEFORE touching settings.json, sentinel, or calling markLegacyMigrated().
    return {
      performed: false,
      fromPlatform: exported.platform,
      migratedSecretCount: 0,
      syncStatesNormalized: 0,
      legacyVertexProjectReset: false,
      error: redactSecrets(err instanceof Error ? err.message : String(err)),
    };
  }

  // Step 3: Build secret-free canonical SettingsV2 and atomically write settings.json
  let legacyVertexProjectReset = false;
  try {
    const { settings, vertexProjectReset } = buildMigratedSettings(exported);
    legacyVertexProjectReset = vertexProjectReset;
    await io.writeTextFileAtomic(SETTINGS_FILE_NAME, serializeSettingsV2(settings));
  } catch (err) {
    return {
      performed: false,
      fromPlatform: exported.platform,
      migratedSecretCount,
      syncStatesNormalized: 0,
      legacyVertexProjectReset: false,
      error: redactSecrets(err instanceof Error ? err.message : String(err)),
    };
  }

  // Step 4: Normalize sync_state.json and sync_state_webdav.json (`files{}` -> `entries{}`)
  let syncStatesNormalized = 0;
  try {
    syncStatesNormalized = await normalizeAllSyncStates(io);
  } catch (err) {
    return {
      performed: false,
      fromPlatform: exported.platform,
      migratedSecretCount,
      syncStatesNormalized: 0,
      legacyVertexProjectReset,
      error: redactSecrets(err instanceof Error ? err.message : String(err)),
    };
  }

  // Step 5: Commit migration sentinel
  try {
    await io.writeTextFileAtomic(
      MIGRATION_SENTINEL_PATH,
      `${JSON.stringify(
        {
          schema: 2,
          completed: true,
          fromPlatform: exported.platform,
          migratedAtMs: nowMs,
          migratedSecretCount,
          syncStatesNormalized,
          legacyVertexProjectReset,
        },
        null,
        2,
      )}\n`,
    );
  } catch (err) {
    return {
      performed: false,
      fromPlatform: exported.platform,
      migratedSecretCount,
      syncStatesNormalized,
      legacyVertexProjectReset,
      error: redactSecrets(err instanceof Error ? err.message : String(err)),
    };
  }

  // Step 6: Cleanup legacy copies ONLY after Steps 2-5 succeeded and committed.
  try {
    await io.markLegacyMigrated();
  } catch (err) {
    return {
      performed: true,
      fromPlatform: exported.platform,
      migratedSecretCount,
      syncStatesNormalized,
      legacyVertexProjectReset,
      error: `Cleanup warning: ${redactSecrets(err instanceof Error ? err.message : String(err))}`,
    };
  }

  return {
    performed: true,
    fromPlatform: exported.platform,
    migratedSecretCount,
    syncStatesNormalized,
    legacyVertexProjectReset,
  };
}

async function normalizeAllSyncStates(io: LegacyMigrationIO): Promise<number> {
  let count = 0;
  for (const relPath of SYNC_STATE_FILES) {
    const raw = await io.readTextFile(relPath);
    if (!raw) continue;
    const { normalizedJson, changed } = normalizeSyncStateJson(raw);
    if (changed) {
      await io.writeTextFileAtomic(relPath, normalizedJson);
      count += 1;
    }
  }
  return count;
}

function collectAllSecrets(exported: LegacyExportResult): Record<string, string> {
  const merged: Record<string, string> = {};
  for (const [k, v] of Object.entries(exported.secrets)) {
    if (typeof v === 'string' && v.length > 0) {
      merged[k] = v;
    }
  }

  const liftAiSecrets = (aiObj: Record<string, unknown> | null) => {
    if (!aiObj) return;
    const pairs: Array<[string, string]> = [
      ['geminiApiKey', CANONICAL_SECRET_KEYS.aiGeminiApiKey],
      ['vertexServiceAccountJson', CANONICAL_SECRET_KEYS.aiVertexServiceAccountJson],
      ['vertexAccessToken', CANONICAL_SECRET_KEYS.aiVertexAccessToken],
      ['vertexAccessTokenValue', CANONICAL_SECRET_KEYS.aiVertexAccessToken],
      ['vertexApiKey', CANONICAL_SECRET_KEYS.aiVertexApiKey],
      ['openAIApiKey', CANONICAL_SECRET_KEYS.aiOpenAIApiKey],
      ['extraHeaders', CANONICAL_SECRET_KEYS.aiExtraHeaders],
    ];
    for (const [srcField, targetKey] of pairs) {
      const val = aiObj[srcField];
      if (!merged[targetKey] && typeof val === 'string' && val.trim().length > 0) {
        merged[targetKey] = val;
      }
    }
  };

  const settingsObj = tryParseJsonObject(exported.settingsJson);
  if (settingsObj && settingsObj.ai && typeof settingsObj.ai === 'object') {
    liftAiSecrets(settingsObj.ai as Record<string, unknown>);
  }
  liftAiSecrets(tryParseJsonObject(exported.aiSettingsJson));

  return merged;
}

function buildMigratedSettings(exported: LegacyExportResult): {
  settings: SettingsV2;
  vertexProjectReset: boolean;
} {
  const settingsObj = tryParseJsonObject(exported.settingsJson) ?? {};
  const aiSettingsObj = tryParseJsonObject(exported.aiSettingsJson);
  const controllerPrefsObj = tryParseJsonObject(exported.aiControllerPrefsJson);

  const combined: Record<string, unknown> = { ...settingsObj };

  if (exported.platform === 'ios') {
    // Preserve iOS default skipAll=true only if legacy iOS settings existed without explicit skipAll
    if (exported.settingsJson !== null && combined.skipAll === undefined) {
      combined.skipAll = true;
    }
    if (combined.cloudSyncAutoEnabled === undefined && typeof combined.cloudAutoSync === 'boolean') {
      combined.cloudSyncAutoEnabled = combined.cloudAutoSync;
    }
    combined.portraitDefaultMigrated = true;

    if (aiSettingsObj) {
      combined.ai = { ...(combined.ai as Record<string, unknown> | undefined), ...aiSettingsObj };
      if (typeof aiSettingsObj.personaId === 'string' && aiSettingsObj.personaId.trim()) {
        combined.aiPersonaId = aiSettingsObj.personaId;
      }
      if (typeof aiSettingsObj.customPersonaName === 'string') {
        combined.aiCustomPersonaName = aiSettingsObj.customPersonaName;
      }
      if (typeof aiSettingsObj.customPersonaSoul === 'string') {
        combined.aiCustomPersonaSoul = aiSettingsObj.customPersonaSoul;
      }
    }
    if (controllerPrefsObj) {
      if (typeof controllerPrefsObj.aiPrefetchEnabled === 'boolean') {
        combined.aiPrefetchEnabled = controllerPrefsObj.aiPrefetchEnabled;
      }
      if (typeof controllerPrefsObj.aiPrefetchDailyLimit === 'number') {
        combined.aiPrefetchDailyLimit = controllerPrefsObj.aiPrefetchDailyLimit;
      }
    }
    if (combined.aiTapToAnalyze === undefined && typeof exported.prefs.aiTapToAnalyze === 'boolean') {
      combined.aiTapToAnalyze = exported.prefs.aiTapToAnalyze;
    }
  }

  // Merge native prefs mirror for agentFeedbackEmail if JSON field is absent/blank
  if (
    (typeof combined.agentFeedbackEmail !== 'string' || !combined.agentFeedbackEmail.trim()) &&
    typeof exported.prefs.agentFeedbackEmail === 'string' &&
    exported.prefs.agentFeedbackEmail.trim()
  ) {
    combined.agentFeedbackEmail = exported.prefs.agentFeedbackEmail;
  }

  const { settings: normalized } = normalizeSettingsV2(combined);
  let vertexProjectReset = false;
  let finalSettings = normalized;
  if (shouldResetLegacyVertexProject(normalized.ai.vertexProject)) {
    vertexProjectReset = true;
    finalSettings = {
      ...normalized,
      ai: {
        ...normalized.ai,
        vertexProject: '',
      },
    };
  }
  return { settings: finalSettings, vertexProjectReset };
}

function tryParseJsonObject(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}
