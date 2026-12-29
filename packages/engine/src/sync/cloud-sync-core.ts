import type { SystemDataJson } from '../engine/types.js';
import { GFLAG_COUNT, parseSystemDataJson, systemDataJsonToString } from '../engine/save-data.js';
import { Wa2I18n, type Wa2Strings } from '../i18n/strings.js';
import { BitSet } from '../util/bitset.js';
import { base64Decode, base64Encode } from '../util/base64.js';
import { J, JsonObject, JsonPrimitive, contentOrNull, longOrNull, parseJson, type JsonElement } from '../util/json.js';
import { utf8Decode } from '../util/kt.js';
import { pad } from '../util/kt.js';

/**
 * Shared cross-platform cloud save sync schema (port of `CloudSyncCore.kt`; must match WA2Port iOS):
 * `WA2Port Sync/{system.json, saves/{auto,quick,slot_01..36,locks}.json}`.
 * Never synced: `undo.json`, `quick.prev.json`, `*.tmp`, `*.lock`, `*.bak`.
 */
export const CloudSyncSchema = {
  ROOT_FOLDER_NAME: 'WA2Port Sync',
  SAVES_FOLDER_NAME: 'saves',
  SYSTEM_FILE_NAME: 'system.json',
  SYSTEM_REMOTE_PATH: 'system.json',
  LOCKS_FILE_NAME: 'locks.json',
  LOCKS_REMOTE_PATH: 'saves/locks.json',
  SYNC_STATE_FILE_NAME: 'sync_state.json',
  WEBDAV_SYNC_STATE_FILE_NAME: 'sync_state_webdav.json',
  CONFLICTS_BACKUP_DIR_NAME: 'saves_conflicts',
  AUTO_SLOT: -1,
  QUICK_SLOT: 0,
  UNDO_SLOT: -2,
  MAX_USER_SLOT: 36,
  /** 5-second clock skew / simultaneous-save tie guard. */
  TIMESTAMP_TIE_GUARD_MS: 5_000,
  /** auto (-1), quick (0), and slots 1..36. */
  SYNCED_SLOTS: [-1, 0, ...Array.from({ length: 36 }, (_, i) => i + 1)] as readonly number[],
  EXCLUDED_SAVE_FILES: new Set(['undo.json', 'quick.prev.json']) as ReadonlySet<string>,

  saveFileNameForSlot(slot: number): string | null {
    if (slot === -1) return 'auto.json';
    if (slot === 0) return 'quick.json';
    if (slot >= 1 && slot <= 36) return `slot_${pad(slot, 2)}.json`;
    return null;
  },

  relativePathForSlot(slot: number): string | null {
    const n = CloudSyncSchema.saveFileNameForSlot(slot);
    return n === null ? null : `saves/${n}`;
  },

  slotForSaveFileName(fileName: string): number | null {
    if (CloudSyncSchema.EXCLUDED_SAVE_FILES.has(fileName)) return null;
    if (fileName === 'auto.json') return -1;
    if (fileName === 'quick.json') return 0;
    const m = /^slot_(\d{2})\.json$/.exec(fileName);
    if (!m) return null;
    const num = Number(m[1]);
    return num >= 1 && num <= 36 ? num : null;
  },

  slotForRelativePath(relativePath: string): number | null {
    if (!relativePath.startsWith('saves/')) return null;
    const name = relativePath.slice('saves/'.length);
    if (name.includes('/')) return null;
    return CloudSyncSchema.slotForSaveFileName(name);
  },

  isSyncedSaveFileName(fileName: string): boolean {
    return CloudSyncSchema.slotForSaveFileName(fileName) !== null;
  },

  displayLabelForPath(relativePath: string, strings: Wa2Strings = Wa2I18n.s): string {
    if (relativePath === 'system.json') return strings.syncPathSystem;
    if (relativePath === 'saves/locks.json') return strings.syncPathLocks;
    const slot = CloudSyncSchema.slotForRelativePath(relativePath);
    if (slot === -1) return strings.syncPathAuto;
    if (slot === 0) return strings.syncPathQuick;
    if (slot !== null && slot >= 1 && slot <= 36) return strings.syncPathSlot(slot);
    return relativePath;
  },
};

/** Cross-platform `saves/locks.json`: `{"version":1,"updatedAtMs":<epochMs>,"lockedSlots":[…]}`. */
export interface LocksDocument {
  readonly version: number;
  readonly updatedAtMs: number;
  readonly lockedSlots: readonly number[];
}

function distinctSorted(xs: readonly number[]): number[] {
  return [...new Set(xs)].sort((a, b) => a - b);
}

export function canonicalLocks(doc: LocksDocument): LocksDocument {
  return {
    version: 1,
    updatedAtMs: Math.max(doc.updatedAtMs, 0),
    lockedSlots: distinctSorted(doc.lockedSlots.filter((s) => s >= 0 && s <= 36)),
  };
}

/** kotlinx `coerceInputValues = true` decode of a lenient-typed field (wrong type / null → default). */
function coerceLong(o: JsonObject, key: string, def: number): number {
  const e = o.get(key);
  if (e === undefined) return def;
  if (!(e instanceof JsonPrimitive)) throw new Error(`Unexpected JSON for ${key}`);
  if (e.isNull) return def;
  const v = longOrNull(e);
  if (v === null) throw new Error(`Failed to parse '${key}'`);
  return v;
}

export const LocksCodec = {
  encode(doc: LocksDocument): string {
    const c = canonicalLocks(doc);
    return J.obj([
      ['version', J.int(c.version)],
      ['updatedAtMs', J.int(c.updatedAtMs)],
      ['lockedSlots', J.arr(c.lockedSlots.map((s) => J.int(s)))],
    ]).toString();
  },

  decodeOrNull(input: string | Uint8Array): LocksDocument | null {
    const text = typeof input === 'string' ? input : utf8Decode(input);
    try {
      const el = parseJson(text);
      if (!(el instanceof JsonObject)) return null;
      const version = coerceLong(el, 'version', 1);
      if (version > 2147483647 || version < -2147483648) return null;
      const updatedAtMs = coerceLong(el, 'updatedAtMs', 0);
      let lockedSlots: number[] = [];
      const ls = el.get('lockedSlots');
      if (ls !== undefined && !(ls instanceof JsonPrimitive && ls.isNull)) {
        if (!('items' in ls)) return null;
        lockedSlots = (ls as { items: JsonElement[] }).items.map((x) => {
          if (!(x instanceof JsonPrimitive)) throw new Error('bad slot');
          const v = longOrNull(x);
          if (v === null || v > 2147483647 || v < -2147483648) throw new Error('bad slot');
          return v;
        });
      }
      return canonicalLocks({ version, updatedAtMs, lockedSlots });
    } catch {
      return null;
    }
  },

  /**
   * Resolves a `saves/locks.json` conflict: both reliable and `|Δ| >= 5000 ms` → newer wins;
   * otherwise the sorted union of `lockedSlots`.
   */
  resolveConflict(local: LocksDocument, remote: LocksDocument, nowMs: number): LocksDocument {
    const l = canonicalLocks(local);
    const r = canonicalLocks(remote);
    if (l.lockedSlots.length === r.lockedSlots.length && l.lockedSlots.every((v, i) => v === r.lockedSlots[i])) {
      return { ...l, updatedAtMs: Math.max(l.updatedAtMs, r.updatedAtMs) };
    }
    const bothReliable = l.updatedAtMs > 0 && r.updatedAtMs > 0;
    if (bothReliable && Math.abs(l.updatedAtMs - r.updatedAtMs) >= CloudSyncSchema.TIMESTAMP_TIE_GUARD_MS) {
      return l.updatedAtMs > r.updatedAtMs ? l : r;
    }
    return { version: 1, updatedAtMs: Math.max(l.updatedAtMs, r.updatedAtMs, nowMs), lockedSlots: distinctSorted([...l.lockedSlots, ...r.lockedSlots]) };
  },
};

/** Lossless union merge for `system.json` (`gflags`, `read` bitsets, `cgFlags`, `bgmFlags`). */
export const SystemDataMerger = {
  /** Merges two payloads; null when either is not a valid [SystemDataJson] object. */
  mergeJson(localText: string, remoteText: string): string | null {
    const local = SystemDataMerger.parseStrictOrNull(localText);
    if (!local) return null;
    const remote = SystemDataMerger.parseStrictOrNull(remoteText);
    if (!remote) return null;
    return systemDataJsonToString(SystemDataMerger.merge(local, remote));
  },

  parseStrictOrNull(text: string): SystemDataJson | null {
    try {
      const el = parseJson(text);
      if (!(el instanceof JsonObject)) return null;
      return parseSystemDataJson(text);
    } catch {
      return null;
    }
  },

  merge(local: SystemDataJson, remote: SystemDataJson): SystemDataJson {
    const len = Math.max(GFLAG_COUNT, local.gflags.length, remote.gflags.length);
    const gf = new Array<number>(len);
    for (let i = 0; i < len; i++) gf[i] = mergeGflag(local.gflags[i] ?? 0, remote.gflags[i] ?? 0);

    const mergedRead = new Map<string, BitSet>();
    const absorb = (source: Readonly<Record<string, string>>) => {
      for (const [scene, b64] of Object.entries(source)) {
        const key = scene.toLowerCase();
        let decoded: Uint8Array;
        try {
          decoded = base64Decode(b64);
        } catch {
          continue;
        }
        const bits = BitSet.valueOf(decoded);
        const existing = mergedRead.get(key);
        if (!existing) mergedRead.set(key, bits);
        else existing.or(bits);
      }
    };
    absorb(local.read);
    absorb(remote.read);
    const read: Record<string, string> = {};
    for (const k of [...mergedRead.keys()].sort(cmpStr)) read[k] = base64Encode(mergedRead.get(k)!.toByteArray());

    const cg = [...new Set([...local.cgFlags, ...remote.cgFlags])].sort(cmpStr);
    const bgm = [...new Set([...local.bgmFlags, ...remote.bgmFlags])].sort((a, b) => a - b);
    for (const id of bgm) {
      if (id >= 1 && id <= 199 && 100 + id < gf.length) gf[100 + id] = mergeGflag(gf[100 + id]!, 1);
    }
    return { gflags: gf, read, cgFlags: cg, bgmFlags: bgm };
  },
};

function cmpStr(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function mergeGflag(a: number, b: number): number {
  if (a === b) return a;
  if (a === 0) return b;
  if (b === 0) return a;
  return Math.max(a, b);
}

/** Lightweight metadata extracted from a save slot JSON for conflict resolution & UI. */
export interface SavePreviewMeta {
  readonly timestampMs: number;
  readonly timestampReliable: boolean;
  readonly scene: string;
  readonly previewJp: string;
  readonly previewCn: string;
  readonly thumbnailBase64: string | null;
}

export const SavePreviewParser = {
  parse(input: string | Uint8Array, fallbackMtimeMs = 0): SavePreviewMeta {
    const text = typeof input === 'string' ? input : utf8Decode(input);
    let obj: JsonObject | null = null;
    try {
      const el = parseJson(text);
      obj = el instanceof JsonObject ? el : null;
    } catch {
      obj = null;
    }
    const fallback = Math.max(fallbackMtimeMs, 0);
    if (!obj) return { timestampMs: fallback, timestampReliable: false, scene: '', previewJp: '', previewCn: '', thumbnailBase64: null };
    const prim = (k: string): JsonPrimitive | null => {
      const e = obj!.get(k);
      if (e === undefined) return null;
      if (!(e instanceof JsonPrimitive)) throw new Error(`Element ${k} is not a JsonPrimitive`);
      return e;
    };
    const tsP = prim('timestamp');
    const jsonTs = longOrNull(tsP) ?? toLong(contentOrNull(tsP)) ?? 0;
    const reliable = jsonTs > 0;
    const thumb = contentOrNull(prim('thumbnail'));
    return {
      timestampMs: reliable ? jsonTs : fallback,
      timestampReliable: reliable,
      scene: contentOrNull(prim('scene')) ?? '',
      previewJp: contentOrNull(prim('previewJp')) ?? '',
      previewCn: contentOrNull(prim('previewCn')) ?? '',
      thumbnailBase64: thumb !== null && thumb.trim().length > 0 ? thumb : null,
    };
  },
};

function toLong(s: string | null): number | null {
  if (s === null || !/^[+-]?\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) ? n : null;
}

export type ConflictReason = 'TIMESTAMP_TIE' | 'MISSING_TIMESTAMP' | 'LOCAL_LOCKED' | 'MODIFY_VS_DELETE' | 'UNPARSEABLE';

export function conflictReasonLabel(reason: ConflictReason, strings: Wa2Strings = Wa2I18n.s): string {
  return strings.syncConflictReason(reason);
}

export type SaveConflictDecision =
  | { readonly kind: 'AutoLocalWins' }
  | { readonly kind: 'AutoRemoteWins' }
  | { readonly kind: 'NeedsUserChoice'; readonly reason: ConflictReason };

export const SaveConflictEvaluator = {
  /**
   * Auto-resolve by timestamp iff both sides are reliable, `|Δ| >= 5000 ms`, and the local slot is
   * not locked when remote would win; otherwise interactive choice.
   */
  evaluate(localMeta: SavePreviewMeta, remoteMeta: SavePreviewMeta, isLocallyLocked: boolean): SaveConflictDecision {
    if (!localMeta.timestampReliable || !remoteMeta.timestampReliable) {
      return { kind: 'NeedsUserChoice', reason: isLocallyLocked ? 'LOCAL_LOCKED' : 'MISSING_TIMESTAMP' };
    }
    const diff = Math.abs(localMeta.timestampMs - remoteMeta.timestampMs);
    if (diff < CloudSyncSchema.TIMESTAMP_TIE_GUARD_MS) {
      return { kind: 'NeedsUserChoice', reason: isLocallyLocked ? 'LOCAL_LOCKED' : 'TIMESTAMP_TIE' };
    }
    if (localMeta.timestampMs > remoteMeta.timestampMs) return { kind: 'AutoLocalWins' };
    if (isLocallyLocked) return { kind: 'NeedsUserChoice', reason: 'LOCAL_LOCKED' };
    return { kind: 'AutoRemoteWins' };
  },
};

// ------------------------------------------------------------------------------ sync baselines

/** Per-file baseline entry stored inside `sync_state.json` / `sync_state_webdav.json` (Android schema). */
export interface SyncBaselineEntry {
  readonly baseMd5: string;
  readonly remoteFileId: string;
  readonly remoteModifiedMs: number;
  readonly localSaveTsMs: number;
  readonly remoteToken: string | null;
}

/** Canonical Android `SyncBaselineState` (`SyncModels.kt:60-78`). */
export interface SyncBaselineState {
  readonly version: number;
  readonly serverUrl: string | null;
  readonly username: string | null;
  readonly rootFolderId: string | null;
  readonly savesFolderId: string | null;
  readonly etagMatchesContentMd5: boolean | null;
  readonly entries: Readonly<Record<string, SyncBaselineEntry>>;
}

function optStr(o: JsonObject, k: string): string | null {
  const e = o.get(k);
  return e instanceof JsonPrimitive && e.isString ? e.content : null;
}

function optLong(o: JsonObject, k: string, def = 0): number {
  const e = o.get(k);
  return e instanceof JsonPrimitive ? longOrNull(e) ?? def : def;
}

/**
 * Normalizes a `sync_state*.json` payload from either platform into the canonical Android schema:
 * iOS `{"schemaVersion":1,"files":{path:{baseMd5,remoteFileId,remoteModifiedMs,localSaveTsMs}}}`
 * becomes `{"version":1,"entries":{…}}` (iOS lower-cases `baseMd5`). Android payloads pass through
 * (unknown keys dropped). Returns null for non-object / unparseable input.
 */
export function normalizeSyncStateJson(text: string): SyncBaselineState | null {
  let root: JsonElement;
  try {
    root = parseJson(text);
  } catch {
    return null;
  }
  if (!(root instanceof JsonObject)) return null;
  const isIos = !root.has('entries') && (root.has('files') || root.has('schemaVersion'));
  const src = root.get(isIos ? 'files' : 'entries');
  const entries: Record<string, SyncBaselineEntry> = {};
  if (src instanceof JsonObject) {
    for (const [path, e] of src.map) {
      if (!(e instanceof JsonObject)) continue;
      const baseMd5 = optStr(e, 'baseMd5');
      const remoteFileId = optStr(e, 'remoteFileId');
      if (baseMd5 === null || remoteFileId === null) continue;
      entries[path] = {
        baseMd5: isIos ? baseMd5.toLowerCase() : baseMd5,
        remoteFileId,
        remoteModifiedMs: optLong(e, 'remoteModifiedMs'),
        localSaveTsMs: optLong(e, 'localSaveTsMs'),
        remoteToken: optStr(e, 'remoteToken'),
      };
    }
  }
  const etag = root.get('etagMatchesContentMd5');
  return {
    version: isIos ? optLong(root, 'schemaVersion', 1) : optLong(root, 'version', 1),
    serverUrl: optStr(root, 'serverUrl'),
    username: optStr(root, 'username'),
    rootFolderId: optStr(root, 'rootFolderId'),
    savesFolderId: optStr(root, 'savesFolderId'),
    etagMatchesContentMd5: etag instanceof JsonPrimitive && !etag.isNull ? etag.content === 'true' : null,
    entries,
  };
}

/** Canonical Android JSON (kotlinx `encodeDefaults = true`) of a [SyncBaselineState]. */
export function syncStateToJson(s: SyncBaselineState): string {
  return J.obj([
    ['version', J.int(s.version)],
    ['serverUrl', J.str(s.serverUrl)],
    ['username', J.str(s.username)],
    ['rootFolderId', J.str(s.rootFolderId)],
    ['savesFolderId', J.str(s.savesFolderId)],
    ['etagMatchesContentMd5', J.bool(s.etagMatchesContentMd5)],
    [
      'entries',
      J.obj(
        Object.entries(s.entries).map(([k, e]) => [
          k,
          J.obj([
            ['baseMd5', J.str(e.baseMd5)],
            ['remoteFileId', J.str(e.remoteFileId)],
            ['remoteModifiedMs', J.int(e.remoteModifiedMs)],
            ['localSaveTsMs', J.int(e.localSaveTsMs)],
            ['remoteToken', J.str(e.remoteToken)],
          ]),
        ] as const),
      ),
    ],
  ]).toString();
}
