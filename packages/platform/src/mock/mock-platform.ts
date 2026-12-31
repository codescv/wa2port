import type { HttpRequest, HttpResponse, OrientationMode, ResourceSource } from '@wa2port/engine';
import {
  WA2_APP_VERSION,
  WA2_BUILD_NUMBER,
  type FeedbackPayload,
  type LegacyMigrationReport,
  type PlatformCapabilities,
  type PlatformServices,
} from '../contracts.js';

export function createMockPlatformServices(
  overrides: Partial<PlatformCapabilities> = {},
): PlatformServices {
  const files = new Map<string, { data: Uint8Array; mtimeMs: number }>();
  const secrets = new Map<string, string>();
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  const capabilities: PlatformCapabilities = {
    platform: 'web',
    supportsNativeOta: false,
    supportsApkUpdate: false,
    supportsOrientationLock: false,
    supportsImmersiveMode: false,
    supportsNativeFeedbackSheet: false,
    supportsNativeFeedbackEmail: false,
    supportsCorsBypassHttp: false,
    defaultGoogleClientId: '',
    ...overrides,
  };

  return {
    capabilities,
    appVersion: WA2_APP_VERSION,
    buildNumber: WA2_BUILD_NUMBER,
    http: {
      async send(_req: HttpRequest): Promise<HttpResponse> {
        return { status: 501, headers: {}, bodyBytes: new Uint8Array(0), bodyText: '' };
      },
    },
    async readTextFile(relPath: string): Promise<string | null> {
      const entry = files.get(relPath);
      return entry ? decoder.decode(entry.data) : null;
    },
    async writeTextFileAtomic(relPath: string, content: string): Promise<void> {
      files.set(relPath, { data: encoder.encode(content), mtimeMs: Date.now() });
    },
    async readBinaryFile(relPath: string): Promise<Uint8Array | null> {
      return files.get(relPath)?.data ?? null;
    },
    async openBinaryRangeSource(relPath: string) {
      const data = files.get(relPath)?.data;
      if (!data || data.byteLength === 0) return null;
      return {
        size: data.byteLength,
        read: async (offset: number, length: number) =>
          data.subarray(offset, Math.min(data.byteLength, offset + length)),
        readSync: (offset: number, length: number) =>
          data.subarray(offset, Math.min(data.byteLength, offset + length)),
      };
    },
    async writeBinaryFileAtomic(relPath: string, data: Uint8Array): Promise<void> {
      files.set(relPath, { data: new Uint8Array(data), mtimeMs: Date.now() });
    },
    async deleteFile(relPath: string): Promise<void> {
      files.delete(relPath);
    },
    async listFiles(relDir: string): Promise<string[]> {
      const prefix = relDir ? `${relDir.replace(/\/+$/, '')}/` : '';
      return [...files.keys()]
        .filter((k) => k.startsWith(prefix))
        .map((k) => k.slice(prefix.length))
        .sort();
    },
    async statFile(relPath: string): Promise<{ size: number; mtimeMs: number } | null> {
      const entry = files.get(relPath);
      return entry ? { size: entry.data.byteLength, mtimeMs: entry.mtimeMs } : null;
    },
    async downloadFileWithResume(): Promise<{ size: number; sha256: string }> {
      throw new Error('downloadFileWithResume not implemented in mock platform');
    },
    async getResourceSource(): Promise<ResourceSource | null> {
      return null;
    },
    async pickOrImportGameFolder(): Promise<ResourceSource | null> {
      return null;
    },
    async cancelFolderImport(): Promise<void> {},
    async secureGet(key: string): Promise<string | null> {
      return secrets.get(key) ?? null;
    },
    async secureSet(key: string, value: string): Promise<void> {
      secrets.set(key, value);
    },
    async secureRemove(key: string): Promise<void> {
      secrets.delete(key);
    },
    async runLegacyMigrationIfNeeded(): Promise<LegacyMigrationReport> {
      return {
        performed: false,
        fromPlatform: 'none',
        migratedSecretCount: 0,
        syncStatesNormalized: 0,
        legacyVertexProjectReset: false,
      };
    },
    async openAuthSession(): Promise<{ callbackUrl: string }> {
      throw new Error('openAuthSession not implemented in mock platform');
    },
    async setKeepAwake(_enabled: boolean): Promise<void> {},
    async setOrientation(_mode: OrientationMode): Promise<void> {},
    async setImmersive(_enabled: boolean): Promise<void> {},
    onLifecycleChange(): () => void {
      return () => {};
    },
    onHardwareBack(): () => void {
      return () => {};
    },
    async collectDiagnosticLog(): Promise<string> {
      return '';
    },
    async submitFeedback(_payload: FeedbackPayload): Promise<{ launched: boolean; channel: string }> {
      return { launched: false, channel: 'mock' };
    },
  };
}
