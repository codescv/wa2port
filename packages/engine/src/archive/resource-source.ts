export interface ResourceEntry {
  readonly name: string;
  readonly lowerName: string;
  readonly isDirectory: boolean;
  readonly size: number;
}

export interface ResourceSlice {
  readonly relPath: string; // e.g. "VOICE.PAK" or "IC/BGM.PAK" or "BGM/BGM_001.ogg"
  readonly offset: number; // safe int <= 2^53-1 (supports >4 GB)
  readonly length: number;
  readonly name: string;
}

export interface ResourceSource {
  readonly kind: 'capacitor-android' | 'capacitor-ios' | 'web-fsa' | 'web-filelist' | 'memory';
  readonly displayLabel: string;
  listDir(relDir: string): Promise<readonly ResourceEntry[]>;
  stat(relPath: string): Promise<{ size: number } | null>;
  readRange(relPath: string, offset: number, length: number): Promise<Uint8Array>;
  /** Native: https://localhost/_wa2_asset_/<relPath> or capacitor://localhost/_wa2_asset_/<relPath>; Web: null. */
  toRangeUrl?(relPath: string): string | null;
  /** Web only: returns File for zero-copy Worker Blob.slice reads without copying through main thread. */
  getFileObject?(relPath: string): Promise<File | null>;
  close(): Promise<void>;
}

export interface Wa2AssetsApi {
  readonly isValid: boolean;
  /** Synchronous lookups backed by in-memory AssetIndex built during Wa2Assets.open(). */
  exists(dir: string, name: string): boolean;
  audio(group: string, name: string): ResourceSlice | null;
  movie(stem: string, variant?: 0 | 1): { relPath: string; size: number } | null;
  looseMovieMp4(stem: string): { relPath: string; size: number } | null;
  allPakFiles(): readonly { relPath: string; size: number }[];
  /** Async byte payload reads (uses readRange; never buffers whole multi-GB PAKs). */
  read(dir: string, name: string): Promise<Uint8Array | null>;
  readRange(relPath: string, offset: number, length: number): Promise<Uint8Array>;
  close(): Promise<void>;
}

/** Deterministic in-memory ResourceSource for unit tests and contract stubs. */
export class MemoryResourceSource implements ResourceSource {
  readonly kind = 'memory' as const;
  readonly displayLabel: string;
  private readonly files = new Map<string, Uint8Array>();

  constructor(entries: Readonly<Record<string, Uint8Array>> = {}, displayLabel = 'memory://wa2') {
    this.displayLabel = displayLabel;
    for (const [k, v] of Object.entries(entries)) {
      this.files.set(normalizeRelPath(k), v);
    }
  }

  async listDir(relDir: string): Promise<readonly ResourceEntry[]> {
    const prefix = normalizeRelPath(relDir);
    const seenDirs = new Set<string>();
    const out: ResourceEntry[] = [];
    for (const [path, data] of this.files.entries()) {
      const rest = prefix ? (path.startsWith(`${prefix}/`) ? path.slice(prefix.length + 1) : null) : path;
      if (rest === null || !rest) continue;
      const slash = rest.indexOf('/');
      if (slash >= 0) {
        const dirName = rest.slice(0, slash);
        const lower = dirName.toLowerCase();
        if (!seenDirs.has(lower)) {
          seenDirs.add(lower);
          out.push({ name: dirName, lowerName: lower, isDirectory: true, size: 0 });
        }
      } else {
        out.push({ name: rest, lowerName: rest.toLowerCase(), isDirectory: false, size: data.byteLength });
      }
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  async stat(relPath: string): Promise<{ size: number } | null> {
    const data = this.files.get(normalizeRelPath(relPath));
    return data ? { size: data.byteLength } : null;
  }

  async readRange(relPath: string, offset: number, length: number): Promise<Uint8Array> {
    const data = this.files.get(normalizeRelPath(relPath));
    if (!data) throw new Error(`Resource not found: ${relPath}`);
    const start = Math.max(0, Math.min(offset, data.byteLength));
    const end = Math.max(start, Math.min(start + length, data.byteLength));
    return data.subarray(start, end);
  }

  async close(): Promise<void> {}
}

function normalizeRelPath(raw: string): string {
  return raw.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
}
