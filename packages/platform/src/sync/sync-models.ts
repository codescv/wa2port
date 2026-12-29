import {
  AUTO_SLOT,
  LOCKS_FILE,
  QUICK_SLOT,
  SLOT_COUNT,
  decodeLocksDocument,
  encodeLocksDocument,
  saveFileNameForSlot,
  type LocksDocument,
  type SavePreviewMeta,
} from '../save-store.js';

export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const DEFAULT_OAUTH_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
export const DEFAULT_OAUTH_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
export const DEFAULT_OAUTH_REVOKE_ENDPOINT = 'https://oauth2.googleapis.com/revoke';
export const DEFAULT_DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';
export const DEFAULT_DRIVE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3';

export const DRIVE_FOLDER_MIME = 'application/vnd.google-apps.folder';
export const JSON_MIME = 'application/json';

export const TIMESTAMP_TIE_GUARD_MS = 5_000;

export const CLOUD_SYNC_SCHEMA = {
  ROOT_FOLDER_NAME: 'WA2Port Sync',
  SAVES_FOLDER_NAME: 'saves',
  SYSTEM_FILE_NAME: 'system.json',
  SYSTEM_REMOTE_PATH: 'system.json',
  LOCKS_FILE_NAME: LOCKS_FILE,
  LOCKS_REMOTE_PATH: `saves/${LOCKS_FILE}`,
  SYNC_STATE_FILE_NAME: 'sync_state.json',
  WEBDAV_SYNC_STATE_FILE_NAME: 'sync_state_webdav.json',
  CONFLICTS_BACKUP_DIR_NAME: 'saves_conflicts',
  SYNCED_SLOTS: [AUTO_SLOT, QUICK_SLOT, ...Array.from({ length: SLOT_COUNT }, (_, i) => i + 1)] as readonly number[],
} as const;

export function relativePathForSlot(slot: number): string | null {
  if (slot !== AUTO_SLOT && (slot < QUICK_SLOT || slot > SLOT_COUNT)) return null;
  return `${CLOUD_SYNC_SCHEMA.SAVES_FOLDER_NAME}/${saveFileNameForSlot(slot)}`;
}

export type SyncProvider = 'GOOGLE_DRIVE' | 'WEBDAV';

export interface StoredWebDavCredentials {
  readonly serverUrl: string;
  readonly username: string;
  readonly password: string;
  readonly connected: boolean;
}

export interface StoredOAuthCredentials {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresAtMs: number;
  readonly accountEmail: string;
  readonly accountName: string;
  readonly activeProvider: SyncProvider;
  readonly webDav: StoredWebDavCredentials;
}

export const EMPTY_STORED_WEBDAV: StoredWebDavCredentials = {
  serverUrl: '',
  username: '',
  password: '',
  connected: false,
};

export const EMPTY_STORED_OAUTH: StoredOAuthCredentials = {
  clientId: '',
  clientSecret: '',
  accessToken: '',
  refreshToken: '',
  expiresAtMs: 0,
  accountEmail: '',
  accountName: '',
  activeProvider: 'GOOGLE_DRIVE',
  webDav: EMPTY_STORED_WEBDAV,
};

export interface DriveFile {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly md5Checksum: string | null;
  readonly modifiedTimeMs: number;
  readonly size: number;
  readonly parents: readonly string[];
  readonly remoteEtag?: string | null;
}

export function isDriveFolder(f: DriveFile): boolean {
  return f.mimeType === DRIVE_FOLDER_MIME;
}

export function effectiveRemoteToken(f: DriveFile): string | null {
  return f.remoteEtag ?? f.md5Checksum ?? null;
}

export interface DriveApi {
  findOrCreateFolder(name: string, parentId?: string | null): Promise<DriveFile>;
  listChildren(folderId: string): Promise<DriveFile[]>;
  downloadFile(fileId: string): Promise<Uint8Array>;
  uploadFile(opts: {
    parentId: string;
    name: string;
    mimeType: string;
    content: Uint8Array;
    existingFileId?: string | null;
    modifiedTimeMs?: number | null;
  }): Promise<DriveFile>;
  deleteFile(fileId: string): Promise<void>;
}

export interface WebDavApi extends DriveApi {
  testConnection(): Promise<void>;
  etagMatchesContentMd5State: boolean | null;
}

export function isWebDavApi(api: DriveApi): api is WebDavApi {
  return 'testConnection' in api && 'etagMatchesContentMd5State' in api;
}

export interface SyncBaselineEntry {
  readonly baseMd5: string;
  readonly remoteFileId: string;
  readonly remoteModifiedMs: number;
  readonly localSaveTsMs: number;
  readonly remoteToken: string | null;
}

export interface SyncBaselineState {
  readonly version: number;
  readonly serverUrl: string | null;
  readonly username: string | null;
  readonly rootFolderId: string | null;
  readonly savesFolderId: string | null;
  readonly etagMatchesContentMd5: boolean | null;
  readonly entries: Record<string, SyncBaselineEntry>;
}

export type ConflictReason =
  | 'TIMESTAMP_TIE'
  | 'MISSING_TIMESTAMP'
  | 'LOCAL_LOCKED'
  | 'MODIFY_VS_DELETE'
  | 'UNPARSEABLE';

export type ConflictChoice = 'KEEP_LOCAL' | 'USE_CLOUD';

export interface ConflictSideInfo {
  readonly exists: boolean;
  readonly bytes: Uint8Array | null;
  readonly md5: string | null;
  readonly timestampMs: number;
  readonly timestampReliable: boolean;
  readonly scene: string;
  readonly previewJp: string;
  readonly previewCn: string;
  readonly thumbnailBase64: string | null;
  readonly isLocked: boolean;
}

export interface SyncConflict {
  readonly relativePath: string;
  readonly slot: number | null;
  readonly reason: ConflictReason;
  readonly local: ConflictSideInfo;
  readonly remote: ConflictSideInfo;
  readonly remoteFileId: string | null;
  readonly remoteModifiedMs: number;
  readonly parentFolderId: string;
  readonly remoteToken: string | null;
}

export interface SyncResult {
  readonly uploaded: number;
  readonly downloaded: number;
  readonly deletedLocal: number;
  readonly deletedRemote: number;
  readonly skipped: number;
  readonly autoResolvedConflicts: number;
  readonly pendingConflicts: readonly SyncConflict[];
  readonly systemUpdated: boolean;
  readonly savesUpdated: boolean;
  readonly errors: readonly string[];
  readonly syncedAtMs: number;
}

export interface SyncUiState {
  readonly activeProvider: SyncProvider;
  readonly isSignedIn: boolean;
  readonly needsSignIn: boolean;
  readonly accountEmail: string;
  readonly accountName: string;
  readonly clientId: string;
  readonly isSigningIn: boolean;
  readonly webDavUrl: string;
  readonly webDavUsername: string;
  readonly hasWebDavPassword: boolean;
  readonly isWebDavConnected: boolean;
  readonly isTestingWebDav: boolean;
  readonly isSyncing: boolean;
  readonly isResolvingConflict: boolean;
  readonly progressMessage: string | null;
  readonly lastResult: SyncResult | null;
  readonly lastSyncedAtMs: number;
  readonly lastError: string | null;
  readonly pendingConflicts: readonly SyncConflict[];
}

export class GDriveAuthError extends Error {
  readonly needsInteraction: boolean;
  constructor(message: string, needsInteraction = true) {
    super(message);
    this.name = 'GDriveAuthError';
    this.needsInteraction = needsInteraction;
  }
}

export class DriveApiError extends Error {
  readonly status: number;
  readonly reason: string | null;
  constructor(status: number, reason: string | null, message: string) {
    super(message);
    this.name = 'DriveApiError';
    this.status = status;
    this.reason = reason;
  }
}

export class DriveFileNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DriveFileNotFoundError';
  }
}

export function deletedConflictSide(): ConflictSideInfo {
  return {
    exists: false,
    bytes: null,
    md5: null,
    timestampMs: 0,
    timestampReliable: false,
    scene: '',
    previewJp: '',
    previewCn: '',
    thumbnailBase64: null,
    isLocked: false,
  };
}

export function saveConflictSide(
  bytes: Uint8Array,
  md5: string,
  meta: SavePreviewMeta,
  isLocked = false,
): ConflictSideInfo {
  return {
    exists: true,
    bytes,
    md5,
    timestampMs: meta.timestampMs,
    timestampReliable: meta.timestampReliable,
    scene: meta.scene,
    previewJp: meta.previewJp,
    previewCn: meta.previewCn,
    thumbnailBase64: meta.thumbnailBase64,
    isLocked,
  };
}

/**
 * Lossless union merge for `WA2Port Sync/system.json` (§(d.4)):
 * - `gflags[1024]`: max / non-zero wins
 * - `read`: Base64 Java `BitSet.toByteArray()` bitwise OR
 * - `cgFlags`: sorted union
 * - `bgmFlags`: sorted union + `gflags[100 + id] = 1`
 */
export function mergeSystemDataJson(localText: string, remoteText: string): string | null {
  try {
    const a = JSON.parse(localText) as Record<string, unknown>;
    const b = JSON.parse(remoteText) as Record<string, unknown>;
    if (!a || typeof a !== 'object' || !b || typeof b !== 'object') return null;

    const gflags = new Array<number>(1024).fill(0);
    const aFlags = Array.isArray(a.gflags) ? a.gflags : [];
    const bFlags = Array.isArray(b.gflags) ? b.gflags : [];
    for (let i = 0; i < 1024; i++) {
      const va = typeof aFlags[i] === 'number' ? Math.trunc(aFlags[i] as number) : 0;
      const vb = typeof bFlags[i] === 'number' ? Math.trunc(bFlags[i] as number) : 0;
      gflags[i] = Math.max(va, vb);
    }

    const cgSet = new Set<string>();
    for (const src of [a.cgFlags, b.cgFlags]) {
      if (Array.isArray(src)) {
        for (const v of src) if (typeof v === 'string' && v) cgSet.add(v);
      }
    }

    const bgmSet = new Set<number>();
    for (const src of [a.bgmFlags, b.bgmFlags]) {
      if (Array.isArray(src)) {
        for (const v of src) {
          if (typeof v === 'number' && Number.isInteger(v)) {
            bgmSet.add(v);
            if (100 + v >= 0 && 100 + v < 1024 && gflags[100 + v] === 0) {
              gflags[100 + v] = 1;
            }
          }
        }
      }
    }

    const readOut: Record<string, string> = {};
    const aRead = a.read && typeof a.read === 'object' ? (a.read as Record<string, unknown>) : {};
    const bRead = b.read && typeof b.read === 'object' ? (b.read as Record<string, unknown>) : {};
    const allScenes = new Set<string>();
    for (const k of [...Object.keys(aRead), ...Object.keys(bRead)]) {
      allScenes.add(k.toLowerCase());
    }
    for (const scene of [...allScenes].sort()) {
      const ba = decodeBase64Flexible(findCaseInsensitive(aRead, scene));
      const bb = decodeBase64Flexible(findCaseInsensitive(bRead, scene));
      const len = Math.max(ba.length, bb.length);
      const merged = new Uint8Array(len);
      for (let i = 0; i < len; i++) {
        merged[i] = (ba[i] ?? 0) | (bb[i] ?? 0);
      }
      // Trim trailing zero bytes (matching Java BitSet.toByteArray()).
      let trimmedLen = merged.length;
      while (trimmedLen > 0 && merged[trimmedLen - 1] === 0) trimmedLen--;
      readOut[scene] = encodeBase64(merged.subarray(0, trimmedLen));
    }

    const mergedDoc = {
      gflags,
      read: readOut,
      cgFlags: [...cgSet].sort(),
      bgmFlags: [...bgmSet].sort((x, y) => x - y),
    };
    return JSON.stringify(mergedDoc);
  } catch {
    return null;
  }
}

/**
 * Merges two `locks.json` documents (§(d.4)):
 * if one `updatedAtMs` is newer by `>= 5000 ms`, newer wins; else sorted union.
 */
export function mergeLocksDocuments(
  localRaw: string,
  remoteRaw: string,
  nowMs: number,
): { merged: LocksDocument; encoded: string } | null {
  const localDoc = decodeLocksDocument(localRaw);
  const remoteDoc = decodeLocksDocument(remoteRaw);
  if (!localDoc && !remoteDoc) return null;
  if (localDoc && !remoteDoc) {
    return { merged: localDoc, encoded: encodeLocksDocument(localDoc) };
  }
  if (!localDoc && remoteDoc) {
    return { merged: remoteDoc, encoded: encodeLocksDocument(remoteDoc) };
  }
  const l = localDoc!;
  const r = remoteDoc!;
  const diff = l.updatedAtMs - r.updatedAtMs;
  let merged: LocksDocument;
  if (l.updatedAtMs > 0 && r.updatedAtMs > 0 && Math.abs(diff) >= TIMESTAMP_TIE_GUARD_MS) {
    merged = diff > 0 ? l : r;
  } else {
    const union = [...new Set([...l.lockedSlots, ...r.lockedSlots])].sort((a, b) => a - b);
    merged = {
      version: 1,
      updatedAtMs: Math.max(l.updatedAtMs, r.updatedAtMs, nowMs),
      lockedSlots: union,
    };
  }
  return { merged, encoded: encodeLocksDocument(merged) };
}

function findCaseInsensitive(map: Record<string, unknown>, targetLower: string): string {
  for (const [k, v] of Object.entries(map)) {
    if (k.toLowerCase() === targetLower && typeof v === 'string') return v;
  }
  return '';
}

export function encodeBase64(bytes: Uint8Array): string {
  if (bytes.byteLength === 0) return '';
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.byteLength; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + chunk, bytes.byteLength)));
  }
  return btoa(binary);
}

export function decodeBase64Flexible(raw: string): Uint8Array {
  if (!raw) return new Uint8Array(0);
  const cleaned = raw.replace(/\s+/g, '');
  if (!cleaned) return new Uint8Array(0);
  const padded =
    cleaned.length % 4 === 0 ? cleaned : `${cleaned}${'='.repeat(4 - (cleaned.length % 4))}`;
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
