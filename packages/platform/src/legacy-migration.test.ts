import { describe, expect, it } from 'vitest';
import {
  CANONICAL_SECRET_KEYS,
  LEGACY_VERTEX_PROJECT_SHA256,
  MIGRATION_SENTINEL_PATH,
  normalizeSyncStateJson,
  runLegacyMigration,
  sha256Utf8HexSync,
  shouldResetLegacyVertexProject,
  type LegacyExportResult,
  type LegacyMigrationIO,
} from './index.js';

function createHarness(
  exported: LegacyExportResult,
  opts?: {
    initialFiles?: Record<string, string>;
    corruptReadBackKey?: string;
  },
) {
  const files = new Map<string, string>(Object.entries(opts?.initialFiles ?? {}));
  const secrets = new Map<string, string>();
  let exportCalls = 0;
  let markMigratedCalls = 0;

  const io: LegacyMigrationIO = {
    async readTextFile(relPath) {
      return files.get(relPath) ?? null;
    },
    async writeTextFileAtomic(relPath, content) {
      files.set(relPath, content);
    },
    async secureGet(key) {
      if (opts?.corruptReadBackKey === key) return 'CORRUPTED';
      return secrets.get(key) ?? null;
    },
    async secureSet(key, value) {
      secrets.set(key, value);
    },
    async legacyExport() {
      exportCalls += 1;
      return exported;
    },
    async markLegacyMigrated() {
      markMigratedCalls += 1;
    },
    nowMs: () => 1_700_000_000_000,
  };

  return {
    io,
    files,
    secrets,
    getExportCalls: () => exportCalls,
    getMarkMigratedCalls: () => markMigratedCalls,
  };
}

describe('crash-safe 6-step legacy migration', () => {
  it('migrates Android legacy settings, lifts AI secrets + extraHeaders, and commits sentinel idempotently', async () => {
    const androidSettings = JSON.stringify({
      textSpeed: 60,
      bgmVolume: 45,
      furiganaMode: 'TAP',
      textScale: 115,
      orientation: 'LANDSCAPE',
      portraitDefaultMigrated: false,
      ai: {
        providerType: 'gemini-api',
        geminiApiKey: 'AIzaSyFakeAndroidKey123456789012',
        extraHeaders: 'X-Custom: {apiKey}',
        vertexProject: 'my-custom-project',
        model: 'gemini-2.5-flash',
      },
    });

    const h = createHarness({
      platform: 'android',
      hasLegacyData: true,
      settingsJson: androidSettings,
      aiSettingsJson: null,
      aiControllerPrefsJson: null,
      secrets: {
        [CANONICAL_SECRET_KEYS.syncOAuthCredentialsJson]: '{"refreshToken":"1//rt"}',
      },
      prefs: {
        agentFeedbackEmail: 'user@example.com',
      },
    });

    const report = await runLegacyMigration(h.io);
    expect(report.performed).toBe(true);
    expect(report.fromPlatform).toBe('android');
    expect(report.migratedSecretCount).toBe(3); // sync oauth + geminiApiKey + extraHeaders
    expect(report.legacyVertexProjectReset).toBe(false);
    expect(h.getMarkMigratedCalls()).toBe(1);

    expect(h.secrets.get(CANONICAL_SECRET_KEYS.aiGeminiApiKey)).toBe('AIzaSyFakeAndroidKey123456789012');
    expect(h.secrets.get(CANONICAL_SECRET_KEYS.aiExtraHeaders)).toBe('X-Custom: {apiKey}');
    expect(h.secrets.get(CANONICAL_SECRET_KEYS.syncOAuthCredentialsJson)).toBe('{"refreshToken":"1//rt"}');

    const writtenSettings = h.files.get('settings.json')!;
    expect(writtenSettings).not.toContain('AIzaSyFakeAndroidKey123456789012');
    expect(writtenSettings).not.toContain('X-Custom');
    const parsed = JSON.parse(writtenSettings);
    expect(parsed.bgmVolume).toBe(45);
    expect(parsed.furiganaMode).toBe('TAP');
    expect(parsed.textScale).toBe(115);
    expect(parsed.orientation).toBe('PORTRAIT'); // migrated from pre-v1.4.13 LANDSCAPE default
    expect(parsed.portraitDefaultMigrated).toBe(true);
    expect(parsed.agentFeedbackEmail).toBe('user@example.com');
    expect(parsed.ai.model).toBe('gemini-3.5-flash-lite'); // retired 2.5 migrated
    expect(parsed.ai.vertexProject).toBe('my-custom-project');

    expect(h.files.has(MIGRATION_SENTINEL_PATH)).toBe(true);

    // Second launch is a complete no-op (sentinel short-circuits before legacyExport).
    const second = await runLegacyMigration(h.io);
    expect(second.performed).toBe(false);
    expect(h.getExportCalls()).toBe(1);
    expect(h.getMarkMigratedCalls()).toBe(1);
  });

  it('migrates iOS split JSONs, preserves skipAll & deckTextScale, and normalizes sync_state files{} -> entries{}', async () => {
    const iosSyncState = JSON.stringify({
      schemaVersion: 1,
      rootFolderId: 'root-123',
      savesFolderId: 'saves-456',
      files: {
        'system.json': {
          baseMd5: 'ABCDEF0123456789ABCDEF0123456789',
          remoteFileId: 'file-sys',
          remoteModifiedMs: 12345,
          localSaveTsMs: 12340,
        },
      },
    });

    const h = createHarness(
      {
        platform: 'ios',
        hasLegacyData: true,
        settingsJson: JSON.stringify({
          lang: 'jp',
          furiganaMode: 'tap',
          windowMode: 'novel',
          orientation: 'landscape',
          appLanguage: 'ja',
          skipAll: true,
          deckTextScale: 130,
          cloudAutoSync: false,
        }),
        aiSettingsJson: JSON.stringify({
          providerType: 'openai-compatible',
          customBaseUrl: 'https://proxy.example.com',
          model: 'gpt-4o-mini',
          timeoutSeconds: 45,
          personaId: 'kazusa',
          extraHeaders: 'X-Org: wa2',
        }),
        aiControllerPrefsJson: JSON.stringify({
          aiPrefetchEnabled: true,
          aiPrefetchDailyLimit: 150,
        }),
        secrets: {
          [CANONICAL_SECRET_KEYS.aiOpenAIApiKey]: 'sk-ios-secret',
          [CANONICAL_SECRET_KEYS.syncWebDavCredentialsJson]: '{"serverUrl":"https://dav.example.com","password":"pw","connected":true}',
        },
        prefs: {
          aiTapToAnalyze: true,
          agentFeedbackEmail: 'ios@example.com',
          hasGameFolderBookmark: true,
        },
      },
      {
        initialFiles: {
          'sync_state.json': iosSyncState,
          'sync_state_webdav.json': iosSyncState,
        },
      },
    );

    const report = await runLegacyMigration(h.io);
    expect(report.performed).toBe(true);
    expect(report.fromPlatform).toBe('ios');
    expect(report.syncStatesNormalized).toBe(2);
    expect(report.migratedSecretCount).toBe(3); // openAIApiKey + webdav + extraHeaders

    const settings = JSON.parse(h.files.get('settings.json')!);
    expect(settings.lang).toBe('JP');
    expect(settings.furiganaMode).toBe('TAP');
    expect(settings.windowMode).toBe('NOVEL');
    expect(settings.orientation).toBe('LANDSCAPE');
    expect(settings.appLanguage).toBe('JA');
    expect(settings.skipAll).toBe(true);
    expect(settings.deckTextScale).toBe(130);
    expect(settings.cloudSyncAutoEnabled).toBe(false);
    expect(settings.ai.providerType).toBe('openai-compatible');
    expect(settings.ai.model).toBe('gpt-4o-mini');
    expect(settings.ai.timeoutMs).toBe(45_000);
    expect(settings.aiPersonaId).toBe('kazusa');
    expect(settings.aiPrefetchEnabled).toBe(true);
    expect(settings.aiPrefetchDailyLimit).toBe(150);
    expect(settings.aiTapToAnalyze).toBe(true);
    expect(settings.agentFeedbackEmail).toBe('ios@example.com');
    expect(h.files.get('settings.json')).not.toContain('X-Org');

    const normalizedSync = JSON.parse(h.files.get('sync_state.json')!);
    expect(normalizedSync.version).toBe(1);
    expect(normalizedSync.files).toBeUndefined();
    expect(normalizedSync.entries['system.json']).toEqual({
      baseMd5: 'abcdef0123456789abcdef0123456789',
      remoteFileId: 'file-sys',
      remoteModifiedMs: 12345,
      localSaveTsMs: 12340,
      remoteToken: 'abcdef0123456789abcdef0123456789',
    });
  });

  it('aborts safely before mutating settings or calling markLegacyMigrated when secureGet verification fails', async () => {
    const h = createHarness(
      {
        platform: 'android',
        hasLegacyData: true,
        settingsJson: JSON.stringify({ ai: { geminiApiKey: 'AIzaSyMustNotBeLost1234567890' } }),
        aiSettingsJson: null,
        aiControllerPrefsJson: null,
        secrets: {},
        prefs: {},
      },
      { corruptReadBackKey: CANONICAL_SECRET_KEYS.aiGeminiApiKey },
    );

    const report = await runLegacyMigration(h.io);
    expect(report.performed).toBe(false);
    expect(report.error).toContain('verification failed');
    expect(h.files.has('settings.json')).toBe(false);
    expect(h.files.has(MIGRATION_SENTINEL_PATH)).toBe(false);
    expect(h.getMarkMigratedCalls()).toBe(0);
  });

  it('matches legacy vertexProject strictly by SHA-256 hash without embedding literals', () => {
    expect(LEGACY_VERTEX_PROJECT_SHA256).toBe(
      '669f0876c372d3cb4896bc947fe6fb2f5ad67ceb6aa01327d29d4b233b92ab67',
    );
    const customHash = sha256Utf8HexSync('sample-legacy-project');
    expect(shouldResetLegacyVertexProject('  SAMPLE-LEGACY-PROJECT  ', customHash)).toBe(true);
    expect(shouldResetLegacyVertexProject('user-owned-gcp-project', customHash)).toBe(false);
    expect(shouldResetLegacyVertexProject('')).toBe(false);

    // Already canonical Android sync_state is left untouched.
    const canonical = JSON.stringify({ version: 1, entries: {} });
    expect(normalizeSyncStateJson(canonical).changed).toBe(false);
  });
});
