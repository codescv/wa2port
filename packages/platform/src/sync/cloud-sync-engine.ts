import type { PlatformServices } from '../contracts.js';
import { redactSecrets } from '../log-redactor.js';
import {
  QUICK_SLOT,
  SLOT_COUNT,
  decodeLocksDocument,
  encodeLocksDocument,
  lockFileNameForSlot,
  parseSavePreview,
  saveFileNameForSlot,
} from '../save-store.js';
import { md5Hex } from './md5.js';
import {
  CLOUD_SYNC_SCHEMA,
  GDriveAuthError,
  JSON_MIME,
  TIMESTAMP_TIE_GUARD_MS,
  deletedConflictSide,
  effectiveRemoteToken,
  isDriveFolder,
  isWebDavApi,
  mergeLocksDocuments,
  mergeSystemDataJson,
  relativePathForSlot,
  saveConflictSide,
  type ConflictChoice,
  type DriveApi,
  type DriveFile,
  type SyncBaselineEntry,
  type SyncBaselineState,
  type SyncConflict,
  type SyncResult,
} from './sync-models.js';

export interface ResolveConflictOutcome {
  readonly uploaded: number;
  readonly downloaded: number;
  readonly deletedLocal: number;
  readonly deletedRemote: number;
  readonly systemUpdated: boolean;
  readonly savesUpdated: boolean;
}

interface ItemOutcome {
  uploaded: number;
  downloaded: number;
  deletedLocal: number;
  deletedRemote: number;
  skipped: number;
  autoResolved: number;
  localChanged: boolean;
  conflict: SyncConflict | null;
}

function emptyItemOutcome(): ItemOutcome {
  return {
    uploaded: 0,
    downloaded: 0,
    deletedLocal: 0,
    deletedRemote: 0,
    skipped: 0,
    autoResolved: 0,
    localChanged: false,
    conflict: null,
  };
}

/**
 * Cross-platform 3-way cloud save sync engine (`WA2Port Sync/` wire-compatible with v1.4.23 Android & v1.4.33 iOS).
 */
export class CloudSyncEngine {
  private readonly driveApi: DriveApi;
  private readonly platform: PlatformServices;
  private readonly baselineFileName: string;
  private readonly expectedServerUrl: string | null;
  private readonly expectedUsername: string | null;
  private readonly nowMs: () => number;
  private readonly enc = new TextEncoder();
  private readonly dec = new TextDecoder();

  constructor(opts: {
    driveApi: DriveApi;
    platform: PlatformServices;
    baselineFileName?: string;
    expectedServerUrl?: string | null;
    expectedUsername?: string | null;
    nowMs?: () => number;
  }) {
    this.driveApi = opts.driveApi;
    this.platform = opts.platform;
    this.baselineFileName = opts.baselineFileName ?? CLOUD_SYNC_SCHEMA.SYNC_STATE_FILE_NAME;
    this.expectedServerUrl = opts.expectedServerUrl ?? null;
    this.expectedUsername = opts.expectedUsername ?? null;
    this.nowMs = opts.nowMs ?? Date.now;
  }

  async syncAll(onProgress?: (msg: string) => void): Promise<SyncResult> {
    const initialState = await this.loadBaseline();
    const serverChanged =
      (this.expectedServerUrl !== null &&
        initialState.serverUrl !== null &&
        initialState.serverUrl !== this.expectedServerUrl) ||
      (this.expectedUsername !== null &&
        initialState.username !== null &&
        initialState.username !== this.expectedUsername);

    const entries: Record<string, SyncBaselineEntry> = serverChanged ? {} : { ...initialState.entries };
    let activeRootFolderId = serverChanged ? null : initialState.rootFolderId;
    let activeSavesFolderId = serverChanged ? null : initialState.savesFolderId;

    if (isWebDavApi(this.driveApi)) {
      if (serverChanged) {
        this.driveApi.etagMatchesContentMd5State = null;
      } else if (initialState.etagMatchesContentMd5 !== null) {
        this.driveApi.etagMatchesContentMd5State = initialState.etagMatchesContentMd5;
      }
    }

    let uploaded = 0;
    let downloaded = 0;
    let deletedLocal = 0;
    let deletedRemote = 0;
    let skipped = 0;
    let autoResolvedConflicts = 0;
    let systemUpdated = false;
    let savesUpdated = false;
    const pendingConflicts: SyncConflict[] = [];
    const errors: string[] = [];

    try {
      onProgress?.('Connecting to cloud storage...');
      const rootFolder = await this.driveApi.findOrCreateFolder(CLOUD_SYNC_SCHEMA.ROOT_FOLDER_NAME, null);
      if (activeRootFolderId && activeRootFolderId !== rootFolder.id) {
        for (const k of Object.keys(entries)) delete entries[k];
        activeSavesFolderId = null;
      }
      activeRootFolderId = rootFolder.id;

      const savesFolder = await this.driveApi.findOrCreateFolder(
        CLOUD_SYNC_SCHEMA.SAVES_FOLDER_NAME,
        rootFolder.id,
      );
      if (activeSavesFolderId && activeSavesFolderId !== savesFolder.id) {
        for (const k of Object.keys(entries)) {
          if (k.startsWith(`${CLOUD_SYNC_SCHEMA.SAVES_FOLDER_NAME}/`)) delete entries[k];
        }
      }
      activeSavesFolderId = savesFolder.id;

      const rootChildren = indexByNameLatest(await this.driveApi.listChildren(rootFolder.id));
      const savesChildren = indexByNameLatest(await this.driveApi.listChildren(savesFolder.id));

      const isPathBased = this.expectedServerUrl !== null || isWebDavApi(this.driveApi);
      const remoteHasSystem = Boolean(
        rootChildren.get(CLOUD_SYNC_SCHEMA.SYSTEM_FILE_NAME) &&
          !isDriveFolder(rootChildren.get(CLOUD_SYNC_SCHEMA.SYSTEM_FILE_NAME)!),
      );
      const remoteHasSaves = [...savesChildren.values()].some((f) => !isDriveFolder(f));
      if (isPathBased && Object.keys(entries).length > 0 && !remoteHasSystem && !remoteHasSaves) {
        for (const k of Object.keys(entries)) delete entries[k];
      }

      const localLocked = new Set(await this.readLocalLockedSlots());

      // 1. system.json (lossless union merge)
      onProgress?.('Syncing system data...');
      try {
        const remoteSys = rootChildren.get(CLOUD_SYNC_SCHEMA.SYSTEM_FILE_NAME);
        const out = await this.syncSystemFile(
          remoteSys && !isDriveFolder(remoteSys) ? remoteSys : null,
          rootFolder.id,
          entries,
        );
        uploaded += out.uploaded;
        downloaded += out.downloaded;
        skipped += out.skipped;
        autoResolvedConflicts += out.autoResolved;
        if (out.localChanged) systemUpdated = true;
        if (out.conflict) pendingConflicts.push(out.conflict);
      } catch (e) {
        if (e instanceof GDriveAuthError) throw e;
        errors.push(`system.json: ${redactSecrets(e instanceof Error ? e.message : String(e))}`);
      }

      // 2. Save slots (auto, quick, slot_01..slot_36 — NEVER undo.json or quick.prev.json)
      for (let i = 0; i < CLOUD_SYNC_SCHEMA.SYNCED_SLOTS.length; i++) {
        const slot = CLOUD_SYNC_SCHEMA.SYNCED_SLOTS[i]!;
        const fileName = saveFileNameForSlot(slot);
        const relPath = relativePathForSlot(slot)!;
        const remote = savesChildren.get(fileName);
        const remoteFile = remote && !isDriveFolder(remote) ? remote : null;
        const localBytes = await this.platform.readBinaryFile(relPath);
        if (!localBytes && !remoteFile && !entries[relPath]) continue;

        onProgress?.(`Syncing save ${i + 1}/${CLOUD_SYNC_SCHEMA.SYNCED_SLOTS.length}...`);
        try {
          const out = await this.syncSaveSlot(
            slot,
            fileName,
            relPath,
            localBytes,
            remoteFile,
            savesFolder.id,
            slot >= QUICK_SLOT && localLocked.has(slot),
            entries,
          );
          uploaded += out.uploaded;
          downloaded += out.downloaded;
          deletedLocal += out.deletedLocal;
          deletedRemote += out.deletedRemote;
          skipped += out.skipped;
          autoResolvedConflicts += out.autoResolved;
          if (out.localChanged) savesUpdated = true;
          if (out.conflict) pendingConflicts.push(out.conflict);
        } catch (e) {
          if (e instanceof GDriveAuthError) throw e;
          errors.push(`${fileName}: ${redactSecrets(e instanceof Error ? e.message : String(e))}`);
        }
      }

      // 3. saves/locks.json
      onProgress?.('Syncing save locks...');
      try {
        const remoteLocks = savesChildren.get(CLOUD_SYNC_SCHEMA.LOCKS_FILE_NAME);
        const out = await this.syncLocksFile(
          remoteLocks && !isDriveFolder(remoteLocks) ? remoteLocks : null,
          savesFolder.id,
          entries,
        );
        uploaded += out.uploaded;
        downloaded += out.downloaded;
        skipped += out.skipped;
        autoResolvedConflicts += out.autoResolved;
        if (out.localChanged) savesUpdated = true;
      } catch (e) {
        if (e instanceof GDriveAuthError) throw e;
        errors.push(`locks.json: ${redactSecrets(e instanceof Error ? e.message : String(e))}`);
      }
    } finally {
      const learnedEtag = isWebDavApi(this.driveApi)
        ? this.driveApi.etagMatchesContentMd5State
        : serverChanged
          ? null
          : initialState.etagMatchesContentMd5;
      await this.saveBaseline({
        version: 1,
        serverUrl: this.expectedServerUrl ?? initialState.serverUrl,
        username: this.expectedUsername ?? initialState.username,
        rootFolderId: activeRootFolderId,
        savesFolderId: activeSavesFolderId,
        etagMatchesContentMd5: learnedEtag,
        entries,
      });
    }

    return {
      uploaded,
      downloaded,
      deletedLocal,
      deletedRemote,
      skipped,
      autoResolvedConflicts,
      pendingConflicts,
      systemUpdated,
      savesUpdated,
      errors,
      syncedAtMs: this.nowMs(),
    };
  }

  async resolveConflict(conflict: SyncConflict, choice: ConflictChoice): Promise<ResolveConflictOutcome> {
    const state = await this.loadBaseline();
    const entries: Record<string, SyncBaselineEntry> = { ...state.entries };
    const remoteFileName = conflict.relativePath.split('/').pop()!;
    let uploaded = 0;
    let downloaded = 0;
    let deletedLocal = 0;
    let deletedRemote = 0;
    let systemUpdated = false;
    let savesUpdated = false;

    if (choice === 'KEEP_LOCAL') {
      if (conflict.local.exists) {
        const bytes =
          (await this.platform.readBinaryFile(conflict.relativePath)) ?? conflict.local.bytes;
        if (!bytes) throw new Error(`Local file missing for ${conflict.relativePath}`);
        const md5 = md5Hex(bytes);
        const saveTs =
          conflict.slot !== null
            ? parseSavePreview(this.dec.decode(bytes), this.nowMs()).timestampMs
            : this.nowMs();
        const up = await this.driveApi.uploadFile({
          parentId: conflict.parentFolderId,
          name: remoteFileName,
          mimeType: JSON_MIME,
          content: bytes,
          existingFileId: conflict.remoteFileId,
          modifiedTimeMs: saveTs > 0 ? saveTs : null,
        });
        entries[conflict.relativePath] = {
          baseMd5: md5,
          remoteFileId: up.id,
          remoteModifiedMs: up.modifiedTimeMs,
          localSaveTsMs: saveTs,
          remoteToken: effectiveRemoteToken(up),
        };
        uploaded += 1;
      } else {
        if (conflict.remoteFileId) await this.driveApi.deleteFile(conflict.remoteFileId);
        delete entries[conflict.relativePath];
        deletedRemote += 1;
      }
    } else {
      if (conflict.remote.exists) {
        const remoteBytes =
          conflict.remote.bytes ??
          (conflict.remoteFileId ? await this.driveApi.downloadFile(conflict.remoteFileId) : null);
        if (!remoteBytes) throw new Error(`Cloud content missing for ${conflict.relativePath}`);
        const existingLocal = await this.platform.readBinaryFile(conflict.relativePath);
        if (existingLocal) await this.writeConflictBackup(conflict.relativePath, existingLocal);
        await this.platform.writeBinaryFileAtomic(conflict.relativePath, remoteBytes);
        const remoteMd5 = md5Hex(remoteBytes);
        const saveTs =
          conflict.slot !== null
            ? parseSavePreview(this.dec.decode(remoteBytes), conflict.remoteModifiedMs).timestampMs
            : conflict.remoteModifiedMs;
        entries[conflict.relativePath] = {
          baseMd5: remoteMd5,
          remoteFileId: conflict.remoteFileId ?? '',
          remoteModifiedMs: conflict.remoteModifiedMs,
          localSaveTsMs: saveTs,
          remoteToken: conflict.remoteToken ?? conflict.remote.md5,
        };
        downloaded += 1;
        if (conflict.relativePath === CLOUD_SYNC_SCHEMA.SYSTEM_REMOTE_PATH) systemUpdated = true;
        else savesUpdated = true;
      } else {
        const existingLocal = await this.platform.readBinaryFile(conflict.relativePath);
        if (existingLocal) {
          await this.writeConflictBackup(conflict.relativePath, existingLocal);
          await this.platform.deleteFile(conflict.relativePath);
          deletedLocal += 1;
        }
        if (conflict.slot !== null && conflict.slot >= QUICK_SLOT) {
          await this.platform.deleteFile(
            `${CLOUD_SYNC_SCHEMA.SAVES_FOLDER_NAME}/${lockFileNameForSlot(conflict.slot)}`,
          );
          const locked = await this.readLocalLockedSlots();
          await this.platform.writeTextFileAtomic(
            CLOUD_SYNC_SCHEMA.LOCKS_REMOTE_PATH,
            encodeLocksDocument({ version: 1, updatedAtMs: this.nowMs(), lockedSlots: locked }),
          );
        }
        delete entries[conflict.relativePath];
        if (conflict.relativePath === CLOUD_SYNC_SCHEMA.SYSTEM_REMOTE_PATH) systemUpdated = true;
        else savesUpdated = true;
      }
    }

    await this.saveBaseline({
      ...state,
      serverUrl: this.expectedServerUrl ?? state.serverUrl,
      username: this.expectedUsername ?? state.username,
      etagMatchesContentMd5: isWebDavApi(this.driveApi)
        ? this.driveApi.etagMatchesContentMd5State
        : state.etagMatchesContentMd5,
      entries,
    });

    return { uploaded, downloaded, deletedLocal, deletedRemote, systemUpdated, savesUpdated };
  }

  private async syncSystemFile(
    remote: DriveFile | null,
    rootFolderId: string,
    entries: Record<string, SyncBaselineEntry>,
  ): Promise<ItemOutcome> {
    const relPath = CLOUD_SYNC_SCHEMA.SYSTEM_REMOTE_PATH;
    const localBytes = await this.platform.readBinaryFile(relPath);
    const baseEntry = entries[relPath];

    if (!localBytes && !remote) {
      delete entries[relPath];
      return emptyItemOutcome();
    }
    if (localBytes && !remote) {
      const localMd5 = md5Hex(localBytes);
      const up = await this.driveApi.uploadFile({
        parentId: rootFolderId,
        name: CLOUD_SYNC_SCHEMA.SYSTEM_FILE_NAME,
        mimeType: JSON_MIME,
        content: localBytes,
        modifiedTimeMs: this.nowMs(),
      });
      entries[relPath] = {
        baseMd5: localMd5,
        remoteFileId: up.id,
        remoteModifiedMs: up.modifiedTimeMs,
        localSaveTsMs: this.nowMs(),
        remoteToken: effectiveRemoteToken(up),
      };
      return { ...emptyItemOutcome(), uploaded: 1 };
    }
    if (!localBytes && remote) {
      const bytes = await this.driveApi.downloadFile(remote.id);
      await this.platform.writeBinaryFileAtomic(relPath, bytes);
      entries[relPath] = {
        baseMd5: md5Hex(bytes),
        remoteFileId: remote.id,
        remoteModifiedMs: remote.modifiedTimeMs,
        localSaveTsMs: remote.modifiedTimeMs,
        remoteToken: effectiveRemoteToken(remote),
      };
      return { ...emptyItemOutcome(), downloaded: 1, localChanged: true };
    }

    const r = remote!;
    const lBytes = localBytes!;
    const localMd5 = md5Hex(lBytes);
    const localUnchanged = Boolean(baseEntry && localMd5 === baseEntry.baseMd5.toLowerCase());
    const remoteUnchanged = isRemoteUnchanged(r, baseEntry);

    if (localUnchanged && remoteUnchanged) {
      entries[relPath] = {
        baseMd5: localMd5,
        remoteFileId: r.id,
        remoteModifiedMs: r.modifiedTimeMs,
        localSaveTsMs: this.nowMs(),
        remoteToken: effectiveRemoteToken(r),
      };
      return { ...emptyItemOutcome(), skipped: 1 };
    }
    if (localUnchanged) {
      const remoteBytes = await this.driveApi.downloadFile(r.id);
      const remoteMd5 = md5Hex(remoteBytes);
      if (remoteMd5 === localMd5) {
        entries[relPath] = {
          baseMd5: localMd5,
          remoteFileId: r.id,
          remoteModifiedMs: r.modifiedTimeMs,
          localSaveTsMs: this.nowMs(),
          remoteToken: effectiveRemoteToken(r),
        };
        return { ...emptyItemOutcome(), skipped: 1 };
      }
      await this.platform.writeBinaryFileAtomic(relPath, remoteBytes);
      entries[relPath] = {
        baseMd5: remoteMd5,
        remoteFileId: r.id,
        remoteModifiedMs: r.modifiedTimeMs,
        localSaveTsMs: r.modifiedTimeMs,
        remoteToken: effectiveRemoteToken(r),
      };
      return { ...emptyItemOutcome(), downloaded: 1, localChanged: true };
    }
    if (remoteUnchanged) {
      const up = await this.driveApi.uploadFile({
        parentId: rootFolderId,
        name: CLOUD_SYNC_SCHEMA.SYSTEM_FILE_NAME,
        mimeType: JSON_MIME,
        content: lBytes,
        existingFileId: r.id,
        modifiedTimeMs: this.nowMs(),
      });
      entries[relPath] = {
        baseMd5: localMd5,
        remoteFileId: up.id,
        remoteModifiedMs: up.modifiedTimeMs,
        localSaveTsMs: this.nowMs(),
        remoteToken: effectiveRemoteToken(up),
      };
      return { ...emptyItemOutcome(), uploaded: 1 };
    }

    const remoteBytes = await this.driveApi.downloadFile(r.id);
    const remoteMd5 = md5Hex(remoteBytes);
    if (remoteMd5 === localMd5) {
      entries[relPath] = {
        baseMd5: localMd5,
        remoteFileId: r.id,
        remoteModifiedMs: r.modifiedTimeMs,
        localSaveTsMs: this.nowMs(),
        remoteToken: effectiveRemoteToken(r),
      };
      return { ...emptyItemOutcome(), skipped: 1 };
    }

    const mergedText = mergeSystemDataJson(this.dec.decode(lBytes), this.dec.decode(remoteBytes));
    if (!mergedText) {
      return {
        ...emptyItemOutcome(),
        conflict: {
          relativePath: relPath,
          slot: null,
          reason: 'UNPARSEABLE',
          local: {
            exists: true,
            bytes: lBytes,
            md5: localMd5,
            timestampMs: this.nowMs(),
            timestampReliable: true,
            scene: '',
            previewJp: '',
            previewCn: `system.json (${lBytes.byteLength} B)`,
            thumbnailBase64: null,
            isLocked: false,
          },
          remote: {
            exists: true,
            bytes: remoteBytes,
            md5: remoteMd5,
            timestampMs: r.modifiedTimeMs,
            timestampReliable: r.modifiedTimeMs > 0,
            scene: '',
            previewJp: '',
            previewCn: `system.json (${remoteBytes.byteLength} B)`,
            thumbnailBase64: null,
            isLocked: false,
          },
          remoteFileId: r.id,
          remoteModifiedMs: r.modifiedTimeMs,
          parentFolderId: rootFolderId,
          remoteToken: effectiveRemoteToken(r),
        },
      };
    }

    const mergedBytes = this.enc.encode(mergedText);
    const mergedMd5 = md5Hex(mergedBytes);
    const localChanged = mergedMd5 !== localMd5;
    if (localChanged) await this.platform.writeBinaryFileAtomic(relPath, mergedBytes);
    const needsUpload = mergedMd5 !== remoteMd5;
    const finalRemote = needsUpload
      ? await this.driveApi.uploadFile({
          parentId: rootFolderId,
          name: CLOUD_SYNC_SCHEMA.SYSTEM_FILE_NAME,
          mimeType: JSON_MIME,
          content: mergedBytes,
          existingFileId: r.id,
          modifiedTimeMs: this.nowMs(),
        })
      : r;
    entries[relPath] = {
      baseMd5: mergedMd5,
      remoteFileId: finalRemote.id,
      remoteModifiedMs: finalRemote.modifiedTimeMs,
      localSaveTsMs: this.nowMs(),
      remoteToken: effectiveRemoteToken(finalRemote),
    };
    return {
      ...emptyItemOutcome(),
      uploaded: needsUpload ? 1 : 0,
      downloaded: localChanged && !needsUpload ? 1 : 0,
      autoResolved: 1,
      localChanged,
    };
  }

  private async syncSaveSlot(
    slot: number,
    fileName: string,
    relPath: string,
    localBytes: Uint8Array | null,
    remote: DriveFile | null,
    savesFolderId: string,
    isLocallyLocked: boolean,
    entries: Record<string, SyncBaselineEntry>,
  ): Promise<ItemOutcome> {
    const baseEntry = entries[relPath];

    if (!localBytes && !remote) {
      delete entries[relPath];
      return emptyItemOutcome();
    }

    if (localBytes && !remote) {
      const localMd5 = md5Hex(localBytes);
      const localMeta = parseSavePreview(this.dec.decode(localBytes), this.nowMs());
      if (!baseEntry) {
        const up = await this.driveApi.uploadFile({
          parentId: savesFolderId,
          name: fileName,
          mimeType: JSON_MIME,
          content: localBytes,
          modifiedTimeMs: localMeta.timestampMs > 0 ? localMeta.timestampMs : null,
        });
        entries[relPath] = {
          baseMd5: localMd5,
          remoteFileId: up.id,
          remoteModifiedMs: up.modifiedTimeMs,
          localSaveTsMs: localMeta.timestampMs,
          remoteToken: effectiveRemoteToken(up),
        };
        return { ...emptyItemOutcome(), uploaded: 1 };
      }

      if (localMd5 === baseEntry.baseMd5.toLowerCase()) {
        if (isLocallyLocked) {
          return {
            ...emptyItemOutcome(),
            conflict: {
              relativePath: relPath,
              slot,
              reason: 'LOCAL_LOCKED',
              local: saveConflictSide(localBytes, localMd5, localMeta, true),
              remote: deletedConflictSide(),
              remoteFileId: null,
              remoteModifiedMs: 0,
              parentFolderId: savesFolderId,
              remoteToken: null,
            },
          };
        }
        await this.writeConflictBackup(relPath, localBytes);
        await this.platform.deleteFile(relPath);
        delete entries[relPath];
        return { ...emptyItemOutcome(), deletedLocal: 1, localChanged: true };
      }

      return {
        ...emptyItemOutcome(),
        conflict: {
          relativePath: relPath,
          slot,
          reason: isLocallyLocked ? 'LOCAL_LOCKED' : 'MODIFY_VS_DELETE',
          local: saveConflictSide(localBytes, localMd5, localMeta, isLocallyLocked),
          remote: deletedConflictSide(),
          remoteFileId: null,
          remoteModifiedMs: 0,
          parentFolderId: savesFolderId,
          remoteToken: null,
        },
      };
    }

    if (!localBytes && remote) {
      if (!baseEntry) {
        const bytes = await this.driveApi.downloadFile(remote.id);
        await this.platform.writeBinaryFileAtomic(relPath, bytes);
        const actualMd5 = md5Hex(bytes);
        const meta = parseSavePreview(this.dec.decode(bytes), remote.modifiedTimeMs);
        entries[relPath] = {
          baseMd5: actualMd5,
          remoteFileId: remote.id,
          remoteModifiedMs: remote.modifiedTimeMs,
          localSaveTsMs: meta.timestampMs,
          remoteToken: effectiveRemoteToken(remote),
        };
        return { ...emptyItemOutcome(), downloaded: 1, localChanged: true };
      }

      if (isRemoteUnchanged(remote, baseEntry)) {
        await this.driveApi.deleteFile(remote.id);
        delete entries[relPath];
        return { ...emptyItemOutcome(), deletedRemote: 1 };
      }

      const remoteBytes = await this.driveApi.downloadFile(remote.id);
      const remoteMd5 = md5Hex(remoteBytes);
      if (remoteMd5 === baseEntry.baseMd5.toLowerCase()) {
        await this.driveApi.deleteFile(remote.id);
        delete entries[relPath];
        return { ...emptyItemOutcome(), deletedRemote: 1 };
      }
      const remoteMeta = parseSavePreview(this.dec.decode(remoteBytes), remote.modifiedTimeMs);
      return {
        ...emptyItemOutcome(),
        conflict: {
          relativePath: relPath,
          slot,
          reason: 'MODIFY_VS_DELETE',
          local: deletedConflictSide(),
          remote: saveConflictSide(remoteBytes, remoteMd5, remoteMeta),
          remoteFileId: remote.id,
          remoteModifiedMs: remote.modifiedTimeMs,
          parentFolderId: savesFolderId,
          remoteToken: effectiveRemoteToken(remote),
        },
      };
    }

    // Both local and remote exist
    const lBytes = localBytes!;
    const r = remote!;
    const localMd5 = md5Hex(lBytes);
    const localMeta = parseSavePreview(this.dec.decode(lBytes), this.nowMs());
    const localUnchanged = Boolean(baseEntry && localMd5 === baseEntry.baseMd5.toLowerCase());
    const remoteUnchanged = isRemoteUnchanged(r, baseEntry);

    if (localUnchanged && remoteUnchanged) {
      entries[relPath] = {
        baseMd5: localMd5,
        remoteFileId: r.id,
        remoteModifiedMs: r.modifiedTimeMs,
        localSaveTsMs: localMeta.timestampMs,
        remoteToken: effectiveRemoteToken(r),
      };
      return { ...emptyItemOutcome(), skipped: 1 };
    }

    if (remoteUnchanged) {
      const up = await this.driveApi.uploadFile({
        parentId: savesFolderId,
        name: fileName,
        mimeType: JSON_MIME,
        content: lBytes,
        existingFileId: r.id,
        modifiedTimeMs: localMeta.timestampMs > 0 ? localMeta.timestampMs : null,
      });
      entries[relPath] = {
        baseMd5: localMd5,
        remoteFileId: up.id,
        remoteModifiedMs: up.modifiedTimeMs,
        localSaveTsMs: localMeta.timestampMs,
        remoteToken: effectiveRemoteToken(up),
      };
      return { ...emptyItemOutcome(), uploaded: 1 };
    }

    const remoteBytes = await this.driveApi.downloadFile(r.id);
    const remoteMd5 = md5Hex(remoteBytes);
    if (remoteMd5 === localMd5) {
      entries[relPath] = {
        baseMd5: localMd5,
        remoteFileId: r.id,
        remoteModifiedMs: r.modifiedTimeMs,
        localSaveTsMs: localMeta.timestampMs,
        remoteToken: effectiveRemoteToken(r),
      };
      return { ...emptyItemOutcome(), skipped: 1 };
    }

    const remoteMeta = parseSavePreview(this.dec.decode(remoteBytes), r.modifiedTimeMs);

    if (localUnchanged) {
      if (isLocallyLocked) {
        return {
          ...emptyItemOutcome(),
          conflict: {
            relativePath: relPath,
            slot,
            reason: 'LOCAL_LOCKED',
            local: saveConflictSide(lBytes, localMd5, localMeta, true),
            remote: saveConflictSide(remoteBytes, remoteMd5, remoteMeta),
            remoteFileId: r.id,
            remoteModifiedMs: r.modifiedTimeMs,
            parentFolderId: savesFolderId,
            remoteToken: effectiveRemoteToken(r),
          },
        };
      }
      await this.platform.writeBinaryFileAtomic(relPath, remoteBytes);
      entries[relPath] = {
        baseMd5: remoteMd5,
        remoteFileId: r.id,
        remoteModifiedMs: r.modifiedTimeMs,
        localSaveTsMs: remoteMeta.timestampMs,
        remoteToken: effectiveRemoteToken(r),
      };
      return { ...emptyItemOutcome(), downloaded: 1, localChanged: true };
    }

    // Both modified (or first sync with differing contents)
    if (isLocallyLocked) {
      return {
        ...emptyItemOutcome(),
        conflict: {
          relativePath: relPath,
          slot,
          reason: 'LOCAL_LOCKED',
          local: saveConflictSide(lBytes, localMd5, localMeta, true),
          remote: saveConflictSide(remoteBytes, remoteMd5, remoteMeta),
          remoteFileId: r.id,
          remoteModifiedMs: r.modifiedTimeMs,
          parentFolderId: savesFolderId,
          remoteToken: effectiveRemoteToken(r),
        },
      };
    }

    if (!localMeta.timestampReliable || !remoteMeta.timestampReliable) {
      return {
        ...emptyItemOutcome(),
        conflict: {
          relativePath: relPath,
          slot,
          reason: 'MISSING_TIMESTAMP',
          local: saveConflictSide(lBytes, localMd5, localMeta, false),
          remote: saveConflictSide(remoteBytes, remoteMd5, remoteMeta),
          remoteFileId: r.id,
          remoteModifiedMs: r.modifiedTimeMs,
          parentFolderId: savesFolderId,
          remoteToken: effectiveRemoteToken(r),
        },
      };
    }

    const diff = localMeta.timestampMs - remoteMeta.timestampMs;
    if (Math.abs(diff) < TIMESTAMP_TIE_GUARD_MS) {
      return {
        ...emptyItemOutcome(),
        conflict: {
          relativePath: relPath,
          slot,
          reason: 'TIMESTAMP_TIE',
          local: saveConflictSide(lBytes, localMd5, localMeta, false),
          remote: saveConflictSide(remoteBytes, remoteMd5, remoteMeta),
          remoteFileId: r.id,
          remoteModifiedMs: r.modifiedTimeMs,
          parentFolderId: savesFolderId,
          remoteToken: effectiveRemoteToken(r),
        },
      };
    }

    if (diff > 0) {
      const up = await this.driveApi.uploadFile({
        parentId: savesFolderId,
        name: fileName,
        mimeType: JSON_MIME,
        content: lBytes,
        existingFileId: r.id,
        modifiedTimeMs: localMeta.timestampMs,
      });
      entries[relPath] = {
        baseMd5: localMd5,
        remoteFileId: up.id,
        remoteModifiedMs: up.modifiedTimeMs,
        localSaveTsMs: localMeta.timestampMs,
        remoteToken: effectiveRemoteToken(up),
      };
      return { ...emptyItemOutcome(), uploaded: 1, autoResolved: 1 };
    }

    await this.writeConflictBackup(relPath, lBytes);
    await this.platform.writeBinaryFileAtomic(relPath, remoteBytes);
    entries[relPath] = {
      baseMd5: remoteMd5,
      remoteFileId: r.id,
      remoteModifiedMs: r.modifiedTimeMs,
      localSaveTsMs: remoteMeta.timestampMs,
      remoteToken: effectiveRemoteToken(r),
    };
    return { ...emptyItemOutcome(), downloaded: 1, autoResolved: 1, localChanged: true };
  }

  private async syncLocksFile(
    remote: DriveFile | null,
    savesFolderId: string,
    entries: Record<string, SyncBaselineEntry>,
  ): Promise<ItemOutcome> {
    const relPath = CLOUD_SYNC_SCHEMA.LOCKS_REMOTE_PATH;
    const localRaw = await this.platform.readTextFile(relPath);
    const localLocked = await this.readLocalLockedSlots();
    const effectiveLocalRaw =
      localRaw ??
      (localLocked.length > 0
        ? encodeLocksDocument({ version: 1, updatedAtMs: this.nowMs(), lockedSlots: localLocked })
        : null);

    if (!effectiveLocalRaw && !remote) {
      delete entries[relPath];
      return emptyItemOutcome();
    }
    if (effectiveLocalRaw && !remote) {
      const bytes = this.enc.encode(effectiveLocalRaw);
      const up = await this.driveApi.uploadFile({
        parentId: savesFolderId,
        name: CLOUD_SYNC_SCHEMA.LOCKS_FILE_NAME,
        mimeType: JSON_MIME,
        content: bytes,
        modifiedTimeMs: this.nowMs(),
      });
      entries[relPath] = {
        baseMd5: md5Hex(bytes),
        remoteFileId: up.id,
        remoteModifiedMs: up.modifiedTimeMs,
        localSaveTsMs: this.nowMs(),
        remoteToken: effectiveRemoteToken(up),
      };
      return { ...emptyItemOutcome(), uploaded: 1 };
    }
    if (!effectiveLocalRaw && remote) {
      const bytes = await this.driveApi.downloadFile(remote.id);
      const text = this.dec.decode(bytes);
      await this.platform.writeTextFileAtomic(relPath, text);
      await this.materializeLockSidecars(decodeLocksDocument(text)?.lockedSlots ?? []);
      entries[relPath] = {
        baseMd5: md5Hex(bytes),
        remoteFileId: remote.id,
        remoteModifiedMs: remote.modifiedTimeMs,
        localSaveTsMs: remote.modifiedTimeMs,
        remoteToken: effectiveRemoteToken(remote),
      };
      return { ...emptyItemOutcome(), downloaded: 1, localChanged: true };
    }

    const r = remote!;
    const localBytes = this.enc.encode(effectiveLocalRaw!);
    const localMd5 = md5Hex(localBytes);
    const baseEntry = entries[relPath];
    if (baseEntry && localMd5 === baseEntry.baseMd5.toLowerCase() && isRemoteUnchanged(r, baseEntry)) {
      return { ...emptyItemOutcome(), skipped: 1 };
    }

    const remoteBytes = await this.driveApi.downloadFile(r.id);
    const remoteText = this.dec.decode(remoteBytes);
    const remoteMd5 = md5Hex(remoteBytes);
    if (remoteMd5 === localMd5) {
      entries[relPath] = {
        baseMd5: localMd5,
        remoteFileId: r.id,
        remoteModifiedMs: r.modifiedTimeMs,
        localSaveTsMs: this.nowMs(),
        remoteToken: effectiveRemoteToken(r),
      };
      return { ...emptyItemOutcome(), skipped: 1 };
    }

    const merged = mergeLocksDocuments(effectiveLocalRaw!, remoteText, this.nowMs());
    if (!merged) return { ...emptyItemOutcome(), skipped: 1 };
    const mergedBytes = this.enc.encode(merged.encoded);
    const mergedMd5 = md5Hex(mergedBytes);
    const localChanged = mergedMd5 !== localMd5;
    if (localChanged) {
      await this.platform.writeTextFileAtomic(relPath, merged.encoded);
      await this.materializeLockSidecars(merged.merged.lockedSlots);
    }
    const needsUpload = mergedMd5 !== remoteMd5;
    const finalRemote = needsUpload
      ? await this.driveApi.uploadFile({
          parentId: savesFolderId,
          name: CLOUD_SYNC_SCHEMA.LOCKS_FILE_NAME,
          mimeType: JSON_MIME,
          content: mergedBytes,
          existingFileId: r.id,
          modifiedTimeMs: this.nowMs(),
        })
      : r;
    entries[relPath] = {
      baseMd5: mergedMd5,
      remoteFileId: finalRemote.id,
      remoteModifiedMs: finalRemote.modifiedTimeMs,
      localSaveTsMs: this.nowMs(),
      remoteToken: effectiveRemoteToken(finalRemote),
    };
    return {
      ...emptyItemOutcome(),
      uploaded: needsUpload ? 1 : 0,
      downloaded: localChanged && !needsUpload ? 1 : 0,
      autoResolved: 1,
      localChanged,
    };
  }

  private async readLocalLockedSlots(): Promise<number[]> {
    const locked = new Set<number>();
    const files = await this.platform.listFiles(CLOUD_SYNC_SCHEMA.SAVES_FOLDER_NAME);
    for (const f of files) {
      if (f === 'quick.lock') locked.add(QUICK_SLOT);
      else {
        const m = /^slot_(\d{2})\.lock$/.exec(f);
        if (m) {
          const n = Number(m[1]);
          if (n >= 1 && n <= SLOT_COUNT) locked.add(n);
        }
      }
    }
    const rawLocks = await this.platform.readTextFile(CLOUD_SYNC_SCHEMA.LOCKS_REMOTE_PATH);
    if (rawLocks) {
      const doc = decodeLocksDocument(rawLocks);
      if (doc) for (const s of doc.lockedSlots) locked.add(s);
    }
    return [...locked].sort((a, b) => a - b);
  }

  private async materializeLockSidecars(lockedSlots: readonly number[]): Promise<void> {
    const targetSet = new Set(lockedSlots);
    for (let slot = QUICK_SLOT; slot <= SLOT_COUNT; slot++) {
      const lockRel = `${CLOUD_SYNC_SCHEMA.SAVES_FOLDER_NAME}/${lockFileNameForSlot(slot)}`;
      if (targetSet.has(slot)) {
        await this.platform.writeTextFileAtomic(lockRel, '1');
      } else {
        await this.platform.deleteFile(lockRel);
      }
    }
  }

  private async writeConflictBackup(relPath: string, bytes: Uint8Array): Promise<void> {
    const safeName = relPath.replace(/[^A-Za-z0-9._-]/g, '_');
    const backupRel = `${CLOUD_SYNC_SCHEMA.CONFLICTS_BACKUP_DIR_NAME}/${this.nowMs()}_${safeName}`;
    await this.platform.writeBinaryFileAtomic(backupRel, bytes);
  }

  private async loadBaseline(): Promise<SyncBaselineState> {
    const raw = await this.platform.readTextFile(this.baselineFileName);
    if (!raw) {
      return {
        version: 1,
        serverUrl: null,
        username: null,
        rootFolderId: null,
        savesFolderId: null,
        etagMatchesContentMd5: null,
        entries: {},
      };
    }
    try {
      const parsed = JSON.parse(raw) as Partial<SyncBaselineState>;
      return {
        version: typeof parsed.version === 'number' ? parsed.version : 1,
        serverUrl: typeof parsed.serverUrl === 'string' ? parsed.serverUrl : null,
        username: typeof parsed.username === 'string' ? parsed.username : null,
        rootFolderId: typeof parsed.rootFolderId === 'string' ? parsed.rootFolderId : null,
        savesFolderId: typeof parsed.savesFolderId === 'string' ? parsed.savesFolderId : null,
        etagMatchesContentMd5:
          typeof parsed.etagMatchesContentMd5 === 'boolean' ? parsed.etagMatchesContentMd5 : null,
        entries: parsed.entries && typeof parsed.entries === 'object' ? { ...parsed.entries } : {},
      };
    } catch {
      return {
        version: 1,
        serverUrl: null,
        username: null,
        rootFolderId: null,
        savesFolderId: null,
        etagMatchesContentMd5: null,
        entries: {},
      };
    }
  }

  private async saveBaseline(state: SyncBaselineState): Promise<void> {
    await this.platform.writeTextFileAtomic(this.baselineFileName, `${JSON.stringify(state, null, 2)}\n`);
  }
}

function indexByNameLatest(files: readonly DriveFile[]): Map<string, DriveFile> {
  const map = new Map<string, DriveFile>();
  for (const f of files) {
    const existing = map.get(f.name);
    if (!existing || f.modifiedTimeMs >= existing.modifiedTimeMs) {
      map.set(f.name, f);
    }
  }
  return map;
}

function isRemoteUnchanged(remote: DriveFile, baseEntry: SyncBaselineEntry | undefined): boolean {
  if (!baseEntry) return false;
  const tok = effectiveRemoteToken(remote);
  if (tok && baseEntry.remoteToken && tok.toLowerCase() === baseEntry.remoteToken.toLowerCase()) {
    return true;
  }
  if (remote.md5Checksum && remote.md5Checksum.toLowerCase() === baseEntry.baseMd5.toLowerCase()) {
    return true;
  }
  return false;
}
