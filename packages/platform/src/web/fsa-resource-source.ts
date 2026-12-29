import type { ResourceEntry, ResourceSource } from '@wa2port/engine';

export interface FsaFileHandleLike {
  readonly kind: 'file';
  readonly name: string;
  getFile(): Promise<File>;
}

export interface FsaDirectoryHandleLike {
  readonly kind: 'directory';
  readonly name: string;
  entries(): AsyncIterableIterator<[string, FsaFileHandleLike | FsaDirectoryHandleLike]>;
  queryPermission?(opts?: { mode?: 'read' | 'readwrite' }): Promise<'granted' | 'denied' | 'prompt'>;
  requestPermission?(opts?: { mode?: 'read' | 'readwrite' }): Promise<'granted' | 'denied' | 'prompt'>;
}

function normalizeRelPath(raw: string): string {
  return raw.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
}

/**
 * Zero-copy File System Access API `ResourceSource` (`FileSystemDirectoryHandle` -> `File.slice`).
 * Never copies game PAKs into OPFS. Case-insensitive path lookup mirrors WA2 desktop/mobile archives.
 */
export class FsaResourceSource implements ResourceSource {
  readonly kind = 'web-fsa' as const;
  readonly displayLabel: string;
  private readonly root: FsaDirectoryHandleLike;
  private readonly dirHandles = new Map<string, FsaDirectoryHandleLike>();
  private readonly fileHandles = new Map<string, FsaFileHandleLike>();
  private readonly fileCache = new Map<string, File>();

  constructor(root: FsaDirectoryHandleLike) {
    this.root = root;
    this.displayLabel = root.name || 'Game Folder';
    this.dirHandles.set('', root);
  }

  async ensureReadPermission(allowPrompt: boolean): Promise<boolean> {
    if (typeof this.root.queryPermission === 'function') {
      const state = await this.root.queryPermission({ mode: 'read' });
      if (state === 'granted') return true;
      if (!allowPrompt) return false;
      if (typeof this.root.requestPermission === 'function') {
        const res = await this.root.requestPermission({ mode: 'read' });
        return res === 'granted';
      }
      return false;
    }
    return true;
  }

  async listDir(relDir: string): Promise<readonly ResourceEntry[]> {
    const dir = await this.resolveDir(relDir);
    if (!dir) return [];
    const prefix = normalizeRelPath(relDir).toLowerCase();
    const entries: ResourceEntry[] = [];
    for await (const [name, handle] of dir.entries()) {
      const lowerName = name.toLowerCase();
      const childKey = prefix ? `${prefix}/${lowerName}` : lowerName;
      if (handle.kind === 'directory') {
        this.dirHandles.set(childKey, handle);
        entries.push({ name, lowerName, isDirectory: true, size: 0 });
      } else {
        this.fileHandles.set(childKey, handle);
        const file = await this.getCachedFile(childKey, handle);
        entries.push({ name, lowerName, isDirectory: false, size: file.size });
      }
    }
    return entries.sort((a, b) => a.name.localeCompare(b.name));
  }

  async stat(relPath: string): Promise<{ size: number } | null> {
    const file = await this.getFileObject(relPath);
    return file ? { size: file.size } : null;
  }

  async readRange(relPath: string, offset: number, length: number): Promise<Uint8Array> {
    if (offset < 0 || !Number.isSafeInteger(offset)) {
      throw new RangeError(`Invalid readRange offset: ${offset}`);
    }
    if (length <= 0) return new Uint8Array(0);
    const file = await this.getFileObject(relPath);
    if (!file) throw new Error(`Resource not found: ${relPath}`);
    const start = Math.min(offset, file.size);
    const end = Math.min(offset + Math.trunc(length), file.size);
    if (end <= start) return new Uint8Array(0);
    const buf = await file.slice(start, end).arrayBuffer();
    return new Uint8Array(buf);
  }

  toRangeUrl(): null {
    return null;
  }

  async getFileObject(relPath: string): Promise<File | null> {
    const clean = normalizeRelPath(relPath);
    if (!clean) return null;
    const lowerKey = clean.toLowerCase();
    const cachedFile = this.fileCache.get(lowerKey);
    if (cachedFile) return cachedFile;

    const cachedHandle = this.fileHandles.get(lowerKey);
    if (cachedHandle) return this.getCachedFile(lowerKey, cachedHandle);

    const slash = clean.lastIndexOf('/');
    const parentPath = slash >= 0 ? clean.slice(0, slash) : '';
    const targetLower = (slash >= 0 ? clean.slice(slash + 1) : clean).toLowerCase();
    const parent = await this.resolveDir(parentPath);
    if (!parent) return null;
    for await (const [name, handle] of parent.entries()) {
      if (handle.kind === 'file' && name.toLowerCase() === targetLower) {
        this.fileHandles.set(lowerKey, handle);
        return this.getCachedFile(lowerKey, handle);
      }
    }
    return null;
  }

  async close(): Promise<void> {
    this.fileCache.clear();
  }

  private async getCachedFile(lowerKey: string, handle: FsaFileHandleLike): Promise<File> {
    const hit = this.fileCache.get(lowerKey);
    if (hit) return hit;
    const file = await handle.getFile();
    this.fileCache.set(lowerKey, file);
    return file;
  }

  private async resolveDir(relDir: string): Promise<FsaDirectoryHandleLike | null> {
    const clean = normalizeRelPath(relDir);
    if (!clean) return this.root;
    const lowerKey = clean.toLowerCase();
    const hit = this.dirHandles.get(lowerKey);
    if (hit) return hit;

    let current = this.root;
    let builtKey = '';
    for (const seg of clean.split('/')) {
      const segLower = seg.toLowerCase();
      builtKey = builtKey ? `${builtKey}/${segLower}` : segLower;
      const cached = this.dirHandles.get(builtKey);
      if (cached) {
        current = cached;
        continue;
      }
      let found: FsaDirectoryHandleLike | null = null;
      for await (const [name, handle] of current.entries()) {
        if (handle.kind === 'directory' && name.toLowerCase() === segLower) {
          found = handle;
          break;
        }
      }
      if (!found) return null;
      this.dirHandles.set(builtKey, found);
      current = found;
    }
    return current;
  }
}
