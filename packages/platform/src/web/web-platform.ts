import type { OrientationMode, ResourceSource } from '@wa2port/engine';
import type { FetchLike } from '../capacitor/cap-resource-source.js';
import {
  WA2_APP_VERSION,
  WA2_BUILD_NUMBER,
  type FeedbackPayload,
  type FolderImportProgress,
  type LegacyMigrationReport,
  type PlatformCapabilities,
  type PlatformServices,
} from '../contracts.js';
import { buildMailtoUri, sanitizeFeedbackLog } from '../feedback-helper.js';
import { redactSecrets } from '../log-redactor.js';
import { sha256Hex } from '../sha256.js';
import { FileListResourceSource } from './filelist-source.js';
import { FsaResourceSource, type FsaDirectoryHandleLike } from './fsa-resource-source.js';
import { WebAppStorage } from './web-app-storage.js';
import { createWebHttpTransport } from './web-http-transport.js';

const SAVED_DIR_HANDLE_KEY = 'wa2_game_folder_handle';
export const WEB_OFFLINE_AI_PACK_REL_PATH = 'ai_pack/wa2-ai-pack-v1.wa2ai';

export interface WebPlatformOptions {
  /** Build-time `VITE_WA2_WEB_CLIENT_ID` (defaults to `""`). */
  defaultGoogleClientId?: string;
  storage?: WebAppStorage;
  fetchImpl?: FetchLike;
  showDirectoryPicker?: () => Promise<FsaDirectoryHandleLike>;
  pickWebkitDirectoryFiles?: () => Promise<FileList | File[] | null>;
}

export interface WebPlatformServices extends PlatformServices {
  /** Imports a user-chosen local `.wa2ai` offline AI pack file into OPFS (Web offline-pack path). */
  importLocalAiPack(file: File): Promise<{ size: number; sha256: string }>;
  /** Mounts a session-only FileList from an `<input type="file" webkitdirectory>` element. */
  mountFileListFolder(files: Iterable<File>, displayLabel?: string): ResourceSource;
}

export function createWebPlatformServices(opts: WebPlatformOptions = {}): WebPlatformServices {
  const storage = opts.storage ?? new WebAppStorage();
  const http = createWebHttpTransport(opts.fetchImpl);
  let activeSource: ResourceSource | null = null;
  let wakeLockSentinel: { release(): Promise<void> } | null = null;

  const capabilities: PlatformCapabilities = {
    platform: 'web',
    supportsNativeOta: false,
    supportsApkUpdate: false,
    supportsOrientationLock: false,
    supportsImmersiveMode: false,
    supportsNativeFeedbackSheet: false,
    supportsNativeFeedbackEmail: false,
    supportsCorsBypassHttp: false,
    defaultGoogleClientId: (opts.defaultGoogleClientId ?? '').trim(),
  };

  return {
    capabilities,
    appVersion: WA2_APP_VERSION,
    buildNumber: WA2_BUILD_NUMBER,
    http,

    readTextFile: (relPath) => storage.readText(relPath),
    writeTextFileAtomic: (relPath, content) => storage.writeTextAtomic(relPath, content),
    readBinaryFile: (relPath) => storage.readBinary(relPath),
    openBinaryRangeSource: (relPath) => storage.openBinaryRangeSource(relPath),
    writeBinaryFileAtomic: (relPath, data) => storage.writeBinaryAtomic(relPath, data),
    deleteFile: (relPath) => storage.deleteFile(relPath),
    listFiles: (relDir) => storage.listFiles(relDir),
    statFile: (relPath) => storage.statFile(relPath),

    async downloadFileWithResume(dlOpts): Promise<{ size: number; sha256: string }> {
      const resp = await http.send(
        {
          method: 'GET',
          url: dlOpts.url,
          ...(dlOpts.headers ? { headers: dlOpts.headers } : {}),
          followRedirects: true,
          maxResponseBytes: Math.max(dlOpts.expectedSize ?? 0, 64 * 1024 * 1024),
        },
        dlOpts.signal,
      );
      if (resp.status < 200 || resp.status >= 300) {
        throw new Error(`Download failed (HTTP ${resp.status})`);
      }
      const bytes = resp.bodyBytes;
      if (dlOpts.expectedSize && dlOpts.expectedSize > 0 && bytes.byteLength !== dlOpts.expectedSize) {
        throw new Error(`Download size mismatch (${bytes.byteLength} != ${dlOpts.expectedSize})`);
      }
      const digest = await sha256Hex(bytes);
      if (dlOpts.sha256 && digest.toLowerCase() !== dlOpts.sha256.trim().toLowerCase()) {
        throw new Error('Download SHA-256 verification failed');
      }
      await storage.writeBinaryAtomic(dlOpts.destRelPath, bytes);
      dlOpts.onProgress?.(bytes.byteLength, bytes.byteLength);
      return { size: bytes.byteLength, sha256: digest };
    },

    async importLocalAiPack(file: File): Promise<{ size: number; sha256: string }> {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const digest = await sha256Hex(bytes);
      await storage.writeBinaryAtomic(WEB_OFFLINE_AI_PACK_REL_PATH, bytes);
      return { size: bytes.byteLength, sha256: digest };
    },

    mountFileListFolder(files: Iterable<File>, displayLabel?: string): ResourceSource {
      const src = new FileListResourceSource(files, displayLabel);
      activeSource = src;
      return src;
    },

    async getResourceSource(): Promise<ResourceSource | null> {
      if (activeSource) return activeSource;
      const savedHandle = await storage.loadDirectoryHandle<FsaDirectoryHandleLike>(
        SAVED_DIR_HANDLE_KEY,
      );
      if (!savedHandle) return null;
      const fsa = new FsaResourceSource(savedHandle);
      const granted = await fsa.ensureReadPermission(false);
      if (!granted) return null;
      activeSource = fsa;
      return fsa;
    },

    async pickOrImportGameFolder(
      onProgress?: (p: FolderImportProgress) => void,
    ): Promise<ResourceSource | null> {
      onProgress?.({
        transferId: 'game-folder-import',
        phase: 'scanning',
        currentFile: '',
        filesDone: 0,
        filesTotal: 0,
        bytesDone: 0,
        bytesTotal: 0,
      });

      const picker =
        opts.showDirectoryPicker ??
        (globalThis as { showDirectoryPicker?: (o?: { mode?: 'read' }) => Promise<FsaDirectoryHandleLike> })
          .showDirectoryPicker;

      if (typeof picker === 'function') {
        try {
          const handle = await picker({ mode: 'read' });
          const fsa = new FsaResourceSource(handle);
          const ok = await fsa.ensureReadPermission(true);
          if (!ok) return null;
          await storage.saveDirectoryHandle(SAVED_DIR_HANDLE_KEY, handle);
          activeSource = fsa;
          onProgress?.({
            transferId: 'game-folder-import',
            phase: 'done',
            currentFile: handle.name,
            filesDone: 1,
            filesTotal: 1,
            bytesDone: 0,
            bytesTotal: 0,
          });
          return fsa;
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') {
            onProgress?.({
              transferId: 'game-folder-import',
              phase: 'cancelled',
              currentFile: '',
              filesDone: 0,
              filesTotal: 0,
              bytesDone: 0,
              bytesTotal: 0,
            });
            return null;
          }
          throw err;
        }
      }

      // Fallback: zero-copy `<input type="file" webkitdirectory>` session FileList.
      const files = opts.pickWebkitDirectoryFiles
        ? await opts.pickWebkitDirectoryFiles()
        : await promptWebkitDirectoryInput();
      if (!files || files.length === 0) {
        onProgress?.({
          transferId: 'game-folder-import',
          phase: 'cancelled',
          currentFile: '',
          filesDone: 0,
          filesTotal: 0,
          bytesDone: 0,
          bytesTotal: 0,
        });
        return null;
      }
      const src = new FileListResourceSource(Array.from(files));
      activeSource = src;
      onProgress?.({
        transferId: 'game-folder-import',
        phase: 'done',
        currentFile: src.displayLabel,
        filesDone: files.length,
        filesTotal: files.length,
        bytesDone: 0,
        bytesTotal: 0,
      });
      return src;
    },

    async cancelFolderImport(): Promise<void> {
      // Zero-copy folder pick on Web has no background copy job to cancel.
    },

    secureGet: (key) => storage.getSecret(key),
    secureSet: (key, value) => storage.setSecret(key, value),
    secureRemove: (key) => storage.removeSecret(key),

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
      throw new Error('Use WebGisOAuthManager on Web (in-memory GIS Token Client)');
    },

    async setKeepAwake(enabled: boolean): Promise<void> {
      const wl = (
        globalThis.navigator as Navigator & {
          wakeLock?: { request(type: 'screen'): Promise<{ release(): Promise<void> }> };
        }
      )?.wakeLock;
      if (!wl) return;
      if (enabled) {
        if (!wakeLockSentinel) {
          wakeLockSentinel = await wl.request('screen').catch(() => null);
        }
      } else if (wakeLockSentinel) {
        await wakeLockSentinel.release().catch(() => {});
        wakeLockSentinel = null;
      }
    },

    async setOrientation(_mode: OrientationMode): Promise<void> {
      // Orientation lock is native-only (capabilities.supportsOrientationLock === false).
    },

    async setImmersive(enabled: boolean): Promise<void> {
      if (typeof document === 'undefined') return;
      try {
        if (enabled && !document.fullscreenElement) {
          await document.documentElement.requestFullscreen?.();
        } else if (!enabled && document.fullscreenElement) {
          await document.exitFullscreen?.();
        }
      } catch {
        // User gesture required or fullscreen unavailable.
      }
    },

    onLifecycleChange(cb: (state: 'active' | 'background') => void): () => void {
      if (typeof document === 'undefined') return () => {};
      const handler = () => {
        cb(document.visibilityState === 'visible' ? 'active' : 'background');
      };
      document.addEventListener('visibilitychange', handler);
      return () => document.removeEventListener('visibilitychange', handler);
    },

    onHardwareBack(): () => void {
      return () => {};
    },

    async collectDiagnosticLog(): Promise<string> {
      const ua = typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown';
      return redactSecrets(
        `# WA2Port Web Diagnostic Log\n# version: ${WA2_APP_VERSION} (${WA2_BUILD_NUMBER})\n# ua: ${ua}\n`,
      );
    },

    async submitFeedback(payload: FeedbackPayload): Promise<{ launched: boolean; channel: string }> {
      const safeLog = sanitizeFeedbackLog(payload.diagnosticLog);
      if (typeof document !== 'undefined' && safeLog) {
        try {
          const blob = new Blob([safeLog], { type: 'text/plain;charset=utf-8' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `wa2port-web-diag-${Date.now()}.txt`;
          a.click();
          setTimeout(() => URL.revokeObjectURL(url), 5_000);
        } catch {
          // Non-fatal in headless contexts.
        }
      }
      if (payload.to.trim()) {
        const uri = buildMailtoUri(payload.to, payload.subject, payload.body);
        if (typeof window !== 'undefined') {
          window.location.href = uri;
        }
        return { launched: true, channel: 'mailto' };
      }
      return { launched: true, channel: 'download' };
    },
  };
}

function promptWebkitDirectoryInput(): Promise<File[] | null> {
  if (typeof document === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.setAttribute('webkitdirectory', '');
    input.setAttribute('directory', '');
    input.style.display = 'none';
    const cleanup = () => {
      input.remove();
    };
    input.onchange = () => {
      const files = input.files ? Array.from(input.files) : null;
      cleanup();
      resolve(files && files.length > 0 ? files : null);
    };
    input.oncancel = () => {
      cleanup();
      resolve(null);
    };
    document.body.appendChild(input);
    input.click();
  });
}
