/**
 * Web app-data storage:
 * - **OPFS atomic writes (`.tmp` + `.move()` rename)** for saves, settings, sync state, and
 *   optional user-imported `.wa2ai` offline AI pack (NEVER game PAKs!).
 * - Automatic IndexedDB fallback when OPFS (`navigator.storage.getDirectory`) is unavailable.
 * - IndexedDB object stores for persisted `FileSystemDirectoryHandle` (FSA zero-copy folder) and
 *   browser-scoped secrets (AI / WebDAV ONLY — Google GIS OAuth tokens are NEVER persisted here!).
 */

const IDB_DB_NAME = 'wa2port_web_v2';
const IDB_DB_VERSION = 1;
const STORE_FILES = 'files';
const STORE_HANDLES = 'handles';
const STORE_SECRETS = 'secrets';
const OPFS_ROOT_SUBDIR = 'wa2port';

export interface OpfsWritableLike {
  write(data: Uint8Array | ArrayBuffer | string): Promise<void>;
  close(): Promise<void>;
  abort?(): Promise<void>;
}

export interface OpfsFileHandleLike {
  readonly kind: 'file';
  readonly name: string;
  getFile(): Promise<{
    arrayBuffer(): Promise<ArrayBuffer>;
    slice?(start?: number, end?: number): Blob;
    size: number;
    lastModified: number;
  }>;
  createWritable(): Promise<OpfsWritableLike>;
  move?(destination: OpfsDirectoryHandleLike, newName: string): Promise<void>;
}

export interface OpfsDirectoryHandleLike {
  readonly kind: 'directory';
  readonly name: string;
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<OpfsDirectoryHandleLike>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<OpfsFileHandleLike>;
  removeEntry(name: string, options?: { recursive?: boolean }): Promise<void>;
  entries(): AsyncIterableIterator<[string, OpfsFileHandleLike | OpfsDirectoryHandleLike]>;
}

function normalizeRelPath(raw: string): string {
  const cleaned = raw.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!cleaned) return '';
  for (const seg of cleaned.split('/')) {
    if (!seg || seg === '.' || seg === '..' || seg.includes('\0')) {
      throw new Error(`Invalid relative storage path: ${raw}`);
    }
  }
  return cleaned;
}

function splitParentAndName(relPath: string): { dirs: string[]; fileName: string } {
  const parts = normalizeRelPath(relPath).split('/').filter(Boolean);
  if (parts.length === 0) throw new Error('Empty file path');
  return { dirs: parts.slice(0, -1), fileName: parts[parts.length - 1]! };
}

/**
 * OPFS atomic file backend: writes bytes to `.<name>.<nonce>.tmp`, closes, then atomically renames
 * to `<name>` via `tmpHandle.move(parentDir, name)` (falling back cleanly to target `createWritable`
 * if `.move()` is unavailable in a given browser engine).
 */
export class OpfsAtomicStorage {
  private readonly getRootDir: () => Promise<OpfsDirectoryHandleLike>;
  private readonly enc = new TextEncoder();
  private readonly dec = new TextDecoder();

  constructor(getRootDir?: () => Promise<OpfsDirectoryHandleLike>) {
    this.getRootDir = getRootDir ?? defaultGetOpfsRoot;
  }

  async readBinary(relPath: string): Promise<Uint8Array | null> {
    const handle = await this.getFileHandle(relPath, false);
    if (!handle) return null;
    const file = await handle.getFile();
    return new Uint8Array(await file.arrayBuffer());
  }

  async openBinaryRangeSource(
    relPath: string,
  ): Promise<{
    readonly size: number;
    read(offset: number, length: number): Promise<Uint8Array>;
    readSync?(offset: number, length: number): Uint8Array;
  } | null> {
    const handle = await this.getFileHandle(relPath, false);
    if (!handle) return null;
    const file = await handle.getFile();
    if (file.size <= 0) return null;
    if (typeof file.slice === 'function') {
      const size = file.size;
      return {
        size,
        async read(offset: number, length: number): Promise<Uint8Array> {
          if (offset < 0 || !Number.isSafeInteger(offset)) {
            throw new RangeError(`Invalid binary range offset: ${offset}`);
          }
          if (!Number.isFinite(length) || length < 0) {
            throw new RangeError(`Invalid binary range length: ${length}`);
          }
          const clamped = Math.min(Math.trunc(length), Math.max(0, size - offset));
          if (clamped === 0) return new Uint8Array(0);
          return new Uint8Array(await file.slice!(offset, offset + clamped).arrayBuffer());
        },
      };
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const readSync = (offset: number, length: number): Uint8Array => {
      if (offset < 0 || !Number.isSafeInteger(offset)) {
        throw new RangeError(`Invalid binary range offset: ${offset}`);
      }
      if (!Number.isFinite(length) || length < 0) {
        throw new RangeError(`Invalid binary range length: ${length}`);
      }
      const clamped = Math.min(Math.trunc(length), Math.max(0, bytes.byteLength - offset));
      return bytes.subarray(offset, offset + clamped);
    };
    return {
      size: bytes.byteLength,
      read: async (offset, length) => readSync(offset, length),
      readSync,
    };
  }

  async readText(relPath: string): Promise<string | null> {
    const bytes = await this.readBinary(relPath);
    return bytes ? this.dec.decode(bytes) : null;
  }

  async writeBinaryAtomic(relPath: string, data: Uint8Array): Promise<void> {
    const { dirs, fileName } = splitParentAndName(relPath);
    const parent = await this.ensureDir(dirs, true);
    if (!parent) throw new Error('Failed to create parent directory in OPFS');

    const tmpName = `.${fileName}.${Date.now().toString(36)}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    const tmpHandle = await parent.getFileHandle(tmpName, { create: true });
    let completed = false;
    try {
      const writable = await tmpHandle.createWritable();
      try {
        await writable.write(data);
        await writable.close();
      } catch (err) {
        await writable.abort?.().catch(() => {});
        throw err;
      }

      if (typeof tmpHandle.move === 'function') {
        await tmpHandle.move(parent, fileName);
      } else {
        // Fallback when FileSystemFileHandle.move() is absent: copy into target writable and unlink tmp.
        const destHandle = await parent.getFileHandle(fileName, { create: true });
        const destWritable = await destHandle.createWritable();
        try {
          await destWritable.write(data);
          await destWritable.close();
        } catch (err) {
          await destWritable.abort?.().catch(() => {});
          throw err;
        }
        await parent.removeEntry(tmpName).catch(() => {});
      }
      completed = true;
    } finally {
      if (!completed) {
        await parent.removeEntry(tmpName).catch(() => {});
      }
    }
  }

  async writeTextAtomic(relPath: string, content: string): Promise<void> {
    await this.writeBinaryAtomic(relPath, this.enc.encode(content));
  }

  async deleteFile(relPath: string): Promise<void> {
    const { dirs, fileName } = splitParentAndName(relPath);
    const parent = await this.ensureDir(dirs, false);
    if (!parent) return;
    try {
      await parent.removeEntry(fileName);
    } catch (e) {
      if (!isNotFound(e)) throw e;
    }
  }

  async listFiles(relDir: string): Promise<string[]> {
    const dirs = normalizeRelPath(relDir).split('/').filter(Boolean);
    const dir = await this.ensureDir(dirs, false);
    if (!dir) return [];
    const out: string[] = [];
    for await (const [name, handle] of dir.entries()) {
      if (handle.kind === 'file' && !name.endsWith('.tmp')) {
        out.push(name);
      }
    }
    return out.sort();
  }

  async statFile(relPath: string): Promise<{ size: number; mtimeMs: number } | null> {
    const handle = await this.getFileHandle(relPath, false);
    if (!handle) return null;
    const f = await handle.getFile();
    return { size: f.size, mtimeMs: f.lastModified };
  }

  private async ensureDir(
    segments: readonly string[],
    create: boolean,
  ): Promise<OpfsDirectoryHandleLike | null> {
    let dir = await this.getRootDir();
    for (const seg of segments) {
      try {
        dir = await dir.getDirectoryHandle(seg, { create });
      } catch (e) {
        if (!create && isNotFound(e)) return null;
        throw e;
      }
    }
    return dir;
  }

  private async getFileHandle(relPath: string, create: boolean): Promise<OpfsFileHandleLike | null> {
    const { dirs, fileName } = splitParentAndName(relPath);
    const parent = await this.ensureDir(dirs, create);
    if (!parent) return null;
    try {
      return await parent.getFileHandle(fileName, { create });
    } catch (e) {
      if (!create && isNotFound(e)) return null;
      throw e;
    }
  }
}

async function defaultGetOpfsRoot(): Promise<OpfsDirectoryHandleLike> {
  const storage = globalThis.navigator?.storage as unknown as
    | { getDirectory?: () => Promise<OpfsDirectoryHandleLike> }
    | undefined;
  if (!storage || typeof storage.getDirectory !== 'function') {
    throw new Error('OPFS is not supported in this browser context');
  }
  const root = await storage.getDirectory();
  return root.getDirectoryHandle(OPFS_ROOT_SUBDIR, { create: true });
}

function isNotFound(err: unknown): boolean {
  return (
    err instanceof DOMException &&
    (err.name === 'NotFoundError' || err.name === 'TypeMismatchError')
  ) || /not found/i.test(err instanceof Error ? err.message : String(err));
}

interface StoredIdbFile {
  readonly data: Uint8Array;
  readonly mtimeMs: number;
}

export class WebAppStorage {
  private readonly opfs: OpfsAtomicStorage | null;
  private readonly memFiles = new Map<string, StoredIdbFile>();
  private readonly memSecrets = new Map<string, string>();
  private readonly memHandles = new Map<string, unknown>();
  private readonly enc = new TextEncoder();
  private readonly dec = new TextDecoder();
  private dbPromise: Promise<IDBDatabase> | null = null;

  constructor(opts?: { opfsRoot?: () => Promise<OpfsDirectoryHandleLike>; disableOpfs?: boolean }) {
    const hasNativeOpfs =
      !opts?.disableOpfs &&
      (Boolean(opts?.opfsRoot) ||
        typeof (globalThis.navigator?.storage as { getDirectory?: unknown } | undefined)
          ?.getDirectory === 'function');
    this.opfs = hasNativeOpfs ? new OpfsAtomicStorage(opts?.opfsRoot) : null;
  }

  async readText(relPath: string): Promise<string | null> {
    const clean = normalizeRelPath(relPath);
    if (this.opfs) {
      try {
        return await this.opfs.readText(clean);
      } catch {
        // Fallback to IDB/memory below.
      }
    }
    const bytes = await this.readIdbBinary(clean);
    return bytes ? this.dec.decode(bytes) : null;
  }

  async writeTextAtomic(relPath: string, content: string): Promise<void> {
    await this.writeBinaryAtomic(relPath, this.enc.encode(content));
  }

  async readBinary(relPath: string): Promise<Uint8Array | null> {
    const clean = normalizeRelPath(relPath);
    if (this.opfs) {
      try {
        return await this.opfs.readBinary(clean);
      } catch {
        // Fallback below.
      }
    }
    return this.readIdbBinary(clean);
  }

  async openBinaryRangeSource(
    relPath: string,
  ): Promise<{
    readonly size: number;
    read(offset: number, length: number): Promise<Uint8Array>;
    readSync?(offset: number, length: number): Uint8Array;
  } | null> {
    const clean = normalizeRelPath(relPath);
    if (this.opfs) {
      try {
        return await this.opfs.openBinaryRangeSource(clean);
      } catch {
        // Fallback below.
      }
    }
    const bytes = await this.readIdbBinary(clean);
    if (!bytes || bytes.byteLength === 0) return null;
    const readSync = (offset: number, length: number): Uint8Array => {
      if (offset < 0 || !Number.isSafeInteger(offset)) {
        throw new RangeError(`Invalid binary range offset: ${offset}`);
      }
      if (!Number.isFinite(length) || length < 0) {
        throw new RangeError(`Invalid binary range length: ${length}`);
      }
      const clamped = Math.min(Math.trunc(length), Math.max(0, bytes.byteLength - offset));
      return bytes.subarray(offset, offset + clamped);
    };
    return {
      size: bytes.byteLength,
      read: async (offset, length) => readSync(offset, length),
      readSync,
    };
  }

  async writeBinaryAtomic(relPath: string, data: Uint8Array): Promise<void> {
    const clean = normalizeRelPath(relPath);
    if (this.opfs) {
      try {
        await this.opfs.writeBinaryAtomic(clean, data);
        return;
      } catch {
        // Fallback below.
      }
    }
    await this.writeIdbBinary(clean, data);
  }

  async deleteFile(relPath: string): Promise<void> {
    const clean = normalizeRelPath(relPath);
    if (this.opfs) {
      try {
        await this.opfs.deleteFile(clean);
        return;
      } catch {
        // Fallback below.
      }
    }
    await this.deleteIdbKey(STORE_FILES, clean);
    this.memFiles.delete(clean);
  }

  async listFiles(relDir: string): Promise<string[]> {
    const clean = normalizeRelPath(relDir);
    if (this.opfs) {
      try {
        return await this.opfs.listFiles(clean);
      } catch {
        // Fallback below.
      }
    }
    const keys = await this.listIdbKeys(STORE_FILES);
    const prefix = clean ? `${clean}/` : '';
    const out = new Set<string>();
    for (const k of [...keys, ...this.memFiles.keys()]) {
      if (!k.startsWith(prefix)) continue;
      const rest = k.slice(prefix.length);
      if (rest && !rest.includes('/')) out.add(rest);
    }
    return [...out].sort();
  }

  async statFile(relPath: string): Promise<{ size: number; mtimeMs: number } | null> {
    const clean = normalizeRelPath(relPath);
    if (this.opfs) {
      try {
        return await this.opfs.statFile(clean);
      } catch {
        // Fallback below.
      }
    }
    const rec = await this.getIdbValue<StoredIdbFile>(STORE_FILES, clean);
    if (rec) return { size: rec.data.byteLength, mtimeMs: rec.mtimeMs };
    const mem = this.memFiles.get(clean);
    return mem ? { size: mem.data.byteLength, mtimeMs: mem.mtimeMs } : null;
  }

  async getSecret(key: string): Promise<string | null> {
    const v = await this.getIdbValue<string>(STORE_SECRETS, key);
    if (typeof v === 'string') return v;
    return this.memSecrets.get(key) ?? null;
  }

  async setSecret(key: string, value: string): Promise<void> {
    // Defense-in-depth: never persist Google GIS OAuth tokens on Web.
    if (key === 'sync.webGisAccessToken') {
      throw new Error('Web GIS access tokens must remain strictly in memory');
    }
    this.memSecrets.set(key, value);
    await this.putIdbValue(STORE_SECRETS, key, value);
  }

  async removeSecret(key: string): Promise<void> {
    this.memSecrets.delete(key);
    await this.deleteIdbKey(STORE_SECRETS, key);
  }

  async saveDirectoryHandle(key: string, handle: unknown): Promise<void> {
    this.memHandles.set(key, handle);
    await this.putIdbValue(STORE_HANDLES, key, handle);
  }

  async loadDirectoryHandle<T = unknown>(key: string): Promise<T | null> {
    const stored = await this.getIdbValue<T>(STORE_HANDLES, key);
    if (stored != null) return stored;
    return (this.memHandles.get(key) as T | undefined) ?? null;
  }

  async removeDirectoryHandle(key: string): Promise<void> {
    this.memHandles.delete(key);
    await this.deleteIdbKey(STORE_HANDLES, key);
  }

  private async openDb(): Promise<IDBDatabase | null> {
    if (typeof globalThis.indexedDB === 'undefined') return null;
    if (!this.dbPromise) {
      this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
        const req = globalThis.indexedDB.open(IDB_DB_NAME, IDB_DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_FILES)) db.createObjectStore(STORE_FILES);
          if (!db.objectStoreNames.contains(STORE_HANDLES)) db.createObjectStore(STORE_HANDLES);
          if (!db.objectStoreNames.contains(STORE_SECRETS)) db.createObjectStore(STORE_SECRETS);
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
      });
    }
    try {
      return await this.dbPromise;
    } catch {
      return null;
    }
  }

  private async readIdbBinary(key: string): Promise<Uint8Array | null> {
    const rec = await this.getIdbValue<StoredIdbFile>(STORE_FILES, key);
    if (rec?.data) return new Uint8Array(rec.data);
    const mem = this.memFiles.get(key);
    return mem ? new Uint8Array(mem.data) : null;
  }

  private async writeIdbBinary(key: string, data: Uint8Array): Promise<void> {
    const rec: StoredIdbFile = { data: new Uint8Array(data), mtimeMs: Date.now() };
    this.memFiles.set(key, rec);
    await this.putIdbValue(STORE_FILES, key, rec);
  }

  private async getIdbValue<T>(storeName: string, key: string): Promise<T | null> {
    const db = await this.openDb();
    if (!db) return null;
    return new Promise<T | null>((resolve) => {
      const tx = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).get(key);
      req.onsuccess = () => resolve((req.result as T | undefined) ?? null);
      req.onerror = () => resolve(null);
    });
  }

  private async putIdbValue(storeName: string, key: string, value: unknown): Promise<void> {
    const db = await this.openDb();
    if (!db) return;
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB write failed'));
    }).catch(() => {});
  }

  private async deleteIdbKey(storeName: string, key: string): Promise<void> {
    const db = await this.openDb();
    if (!db) return;
    await new Promise<void>((resolve) => {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  }

  private async listIdbKeys(storeName: string): Promise<string[]> {
    const db = await this.openDb();
    if (!db) return [];
    return new Promise<string[]>((resolve) => {
      const tx = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).getAllKeys();
      req.onsuccess = () =>
        resolve((req.result ?? []).filter((k): k is string => typeof k === 'string'));
      req.onerror = () => resolve([]);
    });
  }
}
