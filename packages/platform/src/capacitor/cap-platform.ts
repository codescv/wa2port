import type { OrientationMode, ResourceSource } from '@wa2port/engine';
import { checkLatestApkRelease } from '../apk-updater-support.js';
import {
  ANDROID_GOOGLE_CLIENT_ID,
  IOS_GOOGLE_CLIENT_ID,
  WA2_APP_VERSION,
  WA2_BUILD_NUMBER,
  type AndroidApkUpdaterClient,
  type ApkReleaseCheckResult,
  type FeedbackPayload,
  type FolderImportProgress,
  type LegacyMigrationReport,
  type PlatformCapabilities,
  type PlatformServices,
  type Wa2AndroidUpdaterPlugin,
  type Wa2FeedbackPlugin,
  type Wa2NativePlugin,
  type Wa2PortOtaClient,
  type Wa2PortOtaPlugin,
} from '../contracts.js';
import { runLegacyMigration } from '../legacy-migration.js';
import { redactSecrets } from '../log-redactor.js';
import { decodeBase64Flexible, encodeBase64 } from '../sync/sync-models.js';
import { createCapacitorHttpTransport } from './cap-http-transport.js';
import {
  CapApp,
  CapFilesystem,
  Wa2AndroidUpdater,
  Wa2Feedback,
  Wa2Native,
  Wa2PortOta,
  getPlatformName,
  type CapAppPlugin,
  type CapFilesystemPlugin,
} from './cap-plugins.js';
import { CapacitorResourceSource, type FetchLike } from './cap-resource-source.js';

export interface CapacitorPlatformDeps {
  platform?: 'android' | 'ios';
  native?: Wa2NativePlugin;
  filesystem?: CapFilesystemPlugin;
  app?: CapAppPlugin;
  ota?: Wa2PortOtaPlugin;
  androidUpdater?: Wa2AndroidUpdaterPlugin;
  feedback?: Wa2FeedbackPlugin;
  fetchImpl?: FetchLike;
}

function isNotFoundError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  const code = (err as { code?: string })?.code ?? '';
  return (
    code === 'OS-PLUG-FILE-0008' ||
    /does not exist|not found|enoent/i.test(msg)
  );
}

function normalizeRelPath(relPath: string): string {
  const cleaned = relPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (cleaned.split('/').some((seg) => seg === '..')) {
    throw new Error(`Invalid relative path: ${relPath}`);
  }
  return cleaned;
}

export function createCapacitorPlatformServices(
  deps: CapacitorPlatformDeps = {},
): PlatformServices {
  const detected = deps.platform ?? (getPlatformName() === 'ios' ? 'ios' : 'android');
  const native = deps.native ?? Wa2Native;
  const fs = deps.filesystem ?? CapFilesystem;
  const app = deps.app ?? CapApp;
  const otaPlugin = deps.ota ?? Wa2PortOta;
  const androidUpdaterPlugin = deps.androidUpdater ?? Wa2AndroidUpdater;
  const feedbackPlugin = deps.feedback ?? Wa2Feedback;
  const http = createCapacitorHttpTransport(native);

  const isAndroid = detected === 'android';
  const capabilities: PlatformCapabilities = {
    platform: detected,
    supportsNativeOta: true,
    supportsApkUpdate: isAndroid,
    supportsOrientationLock: true,
    supportsImmersiveMode: true,
    supportsNativeFeedbackSheet: !isAndroid,
    supportsNativeFeedbackEmail: isAndroid,
    supportsCorsBypassHttp: true,
    defaultGoogleClientId: isAndroid ? ANDROID_GOOGLE_CLIENT_ID : IOS_GOOGLE_CLIENT_ID,
  };

  const backHandlers: Array<() => boolean> = [];
  const installGlobalBackBridge = () => {
    const win = globalThis as { __wa2HandleBack?: () => boolean };
    win.__wa2HandleBack = () => {
      for (let i = backHandlers.length - 1; i >= 0; i--) {
        if (backHandlers[i]!()) return true;
      }
      return false;
    };
  };

  // Passive Web OTA client on both Android and iOS (no manual check button exposed on iOS).
  const ota: Wa2PortOtaClient = {
    getStatus: () => otaPlugin.getStatus(),
    confirmBootHealthy: () => otaPlugin.confirmBootHealthy(),
    applyPendingUpdate: () => otaPlugin.applyPendingUpdate(),
    resetToBundled: () => otaPlugin.resetToBundled(),
  };

  // Android-only APK updater client (strictly undefined on iOS).
  const apkUpdater: AndroidApkUpdaterClient | undefined = isAndroid
    ? {
        checkForUpdate: (customUpdateUrl?: string) =>
          checkLatestApkRelease(http, WA2_APP_VERSION, customUpdateUrl ?? ''),
        async downloadAndVerifyApk(
          release: ApkReleaseCheckResult,
          onProgress?: (bytes: number, totalBytes: number) => void,
        ): Promise<{ path: string; sha256: string }> {
          if (!release.apkUrl) {
            throw new Error('Release does not contain an Android APK asset');
          }
          const handle = onProgress
            ? await androidUpdaterPlugin.addListener('apkDownloadProgress', (ev) =>
                onProgress(ev.bytes, ev.totalBytes),
              )
            : null;
          try {
            return await androidUpdaterPlugin.downloadAndVerifyApk({
              url: release.apkUrl,
              version: release.latestVersion,
              expectedSize: release.apkSize,
              ...(release.expectedSha256 ? { expectedSha256: release.expectedSha256 } : {}),
            });
          } finally {
            await handle?.remove().catch(() => {});
          }
        },
        installApk: (path: string) => androidUpdaterPlugin.installApk({ path }),
        getPendingInstall: () => androidUpdaterPlugin.getPendingApkInstall(),
      }
    : undefined;

  const services: PlatformServices = {
    capabilities,
    appVersion: WA2_APP_VERSION,
    buildNumber: WA2_BUILD_NUMBER,
    http,

    async readTextFile(relPath: string): Promise<string | null> {
      const path = normalizeRelPath(relPath);
      try {
        const { data } = await fs.readFile({ path, directory: 'DATA', encoding: 'utf8' });
        return data;
      } catch (e) {
        if (isNotFoundError(e)) return null;
        throw e;
      }
    },

    async writeTextFileAtomic(relPath: string, content: string): Promise<void> {
      const path = normalizeRelPath(relPath);
      await fs.writeFile({ path, data: content, directory: 'DATA', encoding: 'utf8', recursive: true });
    },

    async readBinaryFile(relPath: string): Promise<Uint8Array | null> {
      const path = normalizeRelPath(relPath);
      try {
        const { data } = await fs.readFile({ path, directory: 'DATA' });
        return decodeBase64Flexible(data);
      } catch (e) {
        if (isNotFoundError(e)) return null;
        throw e;
      }
    },

    async writeBinaryFileAtomic(relPath: string, data: Uint8Array): Promise<void> {
      const path = normalizeRelPath(relPath);
      await fs.writeFile({
        path,
        data: encodeBase64(data),
        directory: 'DATA',
        recursive: true,
      });
    },

    async deleteFile(relPath: string): Promise<void> {
      const path = normalizeRelPath(relPath);
      try {
        await fs.deleteFile({ path, directory: 'DATA' });
      } catch (e) {
        if (isNotFoundError(e)) return;
        throw e;
      }
    },

    async listFiles(relDir: string): Promise<string[]> {
      const path = normalizeRelPath(relDir);
      try {
        const { files } = await fs.readdir({ path, directory: 'DATA' });
        return files
          .filter((f) => f.type === 'file')
          .map((f) => f.name)
          .sort();
      } catch (e) {
        if (isNotFoundError(e)) return [];
        throw e;
      }
    },

    async statFile(relPath: string): Promise<{ size: number; mtimeMs: number } | null> {
      const path = normalizeRelPath(relPath);
      try {
        const st = await fs.stat({ path, directory: 'DATA' });
        return { size: st.size, mtimeMs: st.mtime };
      } catch (e) {
        if (isNotFoundError(e)) return null;
        throw e;
      }
    },

    async downloadFileWithResume(opts): Promise<{ size: number; sha256: string }> {
      if (opts.signal?.aborted) {
        throw new DOMException('Download aborted', 'AbortError');
      }
      const handle = opts.onProgress
        ? await native.addListener('downloadProgress', (ev) => {
            if (ev.transferId === opts.transferId) {
              opts.onProgress!(ev.bytes, ev.totalBytes);
            }
          })
        : null;
      const onAbort = () => {
        void native.cancelDownload({ transferId: opts.transferId }).catch(() => {});
      };
      opts.signal?.addEventListener('abort', onAbort, { once: true });
      try {
        return await native.downloadFile({
          transferId: opts.transferId,
          url: opts.url,
          destRelPath: normalizeRelPath(opts.destRelPath),
          resume: true,
          ...(opts.expectedSize !== undefined ? { expectedSize: opts.expectedSize } : {}),
          ...(opts.sha256 !== undefined ? { sha256: opts.sha256 } : {}),
          ...(opts.headers !== undefined ? { headers: opts.headers } : {}),
        });
      } finally {
        opts.signal?.removeEventListener('abort', onAbort);
        await handle?.remove().catch(() => {});
      }
    },

    async getResourceSource(): Promise<ResourceSource | null> {
      const rootInfo = await native.getResourceRoot();
      if (!rootInfo.available || !rootInfo.baseUrl) return null;
      return new CapacitorResourceSource({
        platform: detected,
        rootInfo,
        native,
        ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
      });
    },

    async pickOrImportGameFolder(
      onProgress?: (p: FolderImportProgress) => void,
    ): Promise<ResourceSource | null> {
      const handle = onProgress
        ? await native.addListener('importProgress', (ev) => onProgress(ev))
        : null;
      try {
        const rootInfo = await native.importGameFolder();
        if (!rootInfo.available || !rootInfo.baseUrl) return null;
        return new CapacitorResourceSource({
          platform: detected,
          rootInfo,
          native,
          ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
        });
      } finally {
        await handle?.remove().catch(() => {});
      }
    },

    async cancelFolderImport(): Promise<void> {
      await native.cancelDownload({ transferId: 'game-folder-import' });
    },

    async secureGet(key: string): Promise<string | null> {
      const { value } = await native.secureGet({ key });
      return value;
    },

    async secureSet(key: string, value: string): Promise<void> {
      await native.secureSet({ key, value });
    },

    async secureRemove(key: string): Promise<void> {
      await native.secureRemove({ key });
    },

    async runLegacyMigrationIfNeeded(): Promise<LegacyMigrationReport> {
      return runLegacyMigration({
        readTextFile: (p) => services.readTextFile(p),
        writeTextFileAtomic: (p, c) => services.writeTextFileAtomic(p, c),
        secureGet: (k) => services.secureGet(k),
        secureSet: (k, v) => services.secureSet(k, v),
        legacyExport: () => native.legacyExport(),
        markLegacyMigrated: () => native.markLegacyMigrated(),
      });
    },

    openAuthSession: (url: string, callbackScheme: string) =>
      native.authSession({ url, callbackScheme }),
    setKeepAwake: (enabled: boolean) => native.setKeepAwake({ enabled }),
    setOrientation: (mode: OrientationMode) => native.setOrientation({ mode }),
    setImmersive: (enabled: boolean) => native.setImmersive({ enabled }),

    onLifecycleChange(cb: (state: 'active' | 'background') => void): () => void {
      let active = true;
      let handlePromise = app
        .addListener('appStateChange', ({ isActive }) => {
          if (active) cb(isActive ? 'active' : 'background');
        })
        .catch(() => null);
      return () => {
        active = false;
        void handlePromise.then((h) => h?.remove().catch(() => {}));
      };
    },

    onHardwareBack(cb: () => boolean): () => void {
      backHandlers.push(cb);
      installGlobalBackBridge();
      return () => {
        const idx = backHandlers.indexOf(cb);
        if (idx >= 0) backHandlers.splice(idx, 1);
      };
    },

    ota,
    ...(apkUpdater ? { apkUpdater } : {}),

    async collectDiagnosticLog(maxMinutes = 10): Promise<string> {
      const { text } = await feedbackPlugin.collectNativeLogs({ minutes: maxMinutes });
      return redactSecrets(text);
    },

    async submitFeedback(payload: FeedbackPayload): Promise<{ launched: boolean; channel: string }> {
      const safeLog = redactSecrets(payload.diagnosticLog);
      if (isAndroid && feedbackPlugin.sendFeedbackEmail) {
        return feedbackPlugin.sendFeedbackEmail({
          to: payload.to,
          subject: redactSecrets(payload.subject),
          body: redactSecrets(payload.body),
          logText: safeLog,
          ...(payload.attachmentDataUrls ? { attachmentDataUrls: [...payload.attachmentDataUrls] } : {}),
        });
      }
      if (!isAndroid && feedbackPlugin.presentFeedbackSheet) {
        return feedbackPlugin.presentFeedbackSheet({
          appVersion: WA2_APP_VERSION,
          ...(payload.to ? { defaultRecipient: payload.to } : {}),
          diagnosticLog: safeLog,
        });
      }
      return { launched: false, channel: 'unavailable' };
    },
  };

  return services;
}
