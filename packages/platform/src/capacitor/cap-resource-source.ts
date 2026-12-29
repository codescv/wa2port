import type { ResourceEntry, ResourceSource } from '@wa2port/engine';
import type { ResourceRootInfo, Wa2NativePlugin } from '../contracts.js';

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

function normalizeRelPath(raw: string): string {
  const cleaned = raw.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!cleaned) return '';
  for (const seg of cleaned.split('/')) {
    if (seg === '..' || seg.includes('\0')) {
      throw new Error(`Unsafe resource path: ${raw}`);
    }
  }
  return cleaned;
}

function encodeRelPath(relPath: string): string {
  return normalizeRelPath(relPath)
    .split('/')
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

/**
 * Main-thread-only native `ResourceSource`:
 * - **Android (`capacitor-android`)**: fetches `<baseUrl><relPath>?start=<start>&end=<end>` with
 *   **NO `Range:` header on the wire** (bypasses Android WebView `AndroidStreamReaderURLLoader`
 *   32-bit `available()` / `skip()` rejection on >2 GiB files).
 * - **iOS (`capacitor-ios`)**: fetches `<baseUrl><relPath>` (`capacitor://localhost/_wa2_asset_/`)
 *   with standard HTTP `Range: bytes=<start>-<end>` header.
 */
export class CapacitorResourceSource implements ResourceSource {
  readonly kind: 'capacitor-android' | 'capacitor-ios';
  readonly displayLabel: string;
  private readonly baseUrl: string;
  private readonly native: Pick<Wa2NativePlugin, 'listResources'>;
  private readonly fetchImpl: FetchLike;
  private readonly dirCache = new Map<string, readonly ResourceEntry[]>();

  constructor(opts: {
    platform: 'android' | 'ios';
    rootInfo: ResourceRootInfo;
    native: Pick<Wa2NativePlugin, 'listResources'>;
    fetchImpl?: FetchLike;
  }) {
    if (!opts.rootInfo.available || !opts.rootInfo.baseUrl) {
      throw new Error('Native resource root is not available');
    }
    this.kind = opts.platform === 'android' ? 'capacitor-android' : 'capacitor-ios';
    this.displayLabel = opts.rootInfo.displayLabel || opts.rootInfo.source;
    this.baseUrl = opts.rootInfo.baseUrl.endsWith('/')
      ? opts.rootInfo.baseUrl
      : `${opts.rootInfo.baseUrl}/`;
    this.native = opts.native;
    this.fetchImpl = opts.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  }

  async listDir(relDir: string): Promise<readonly ResourceEntry[]> {
    const clean = normalizeRelPath(relDir);
    const cached = this.dirCache.get(clean);
    if (cached) return cached;
    const { entries } = await this.native.listResources(clean ? { subdir: clean } : {});
    this.dirCache.set(clean, entries);
    return entries;
  }

  async stat(relPath: string): Promise<{ size: number } | null> {
    const clean = normalizeRelPath(relPath);
    if (!clean) return null;
    const slash = clean.lastIndexOf('/');
    const parent = slash >= 0 ? clean.slice(0, slash) : '';
    const fileName = slash >= 0 ? clean.slice(slash + 1) : clean;
    const lowerName = fileName.toLowerCase();

    try {
      const entries = await this.listDir(parent);
      const hit = entries.find((e) => !e.isDirectory && e.lowerName === lowerName);
      if (hit) return { size: hit.size };
    } catch {
      // Fall back to HEAD probe below.
    }

    const url = this.toRangeUrl(clean);
    if (!url) return null;
    const resp = await this.fetchImpl(url, { method: 'HEAD', cache: 'no-store' });
    if (!resp.ok) return null;
    const cl = Number(resp.headers.get('content-length'));
    return Number.isFinite(cl) && cl >= 0 ? { size: cl } : null;
  }

  async readRange(relPath: string, offset: number, length: number): Promise<Uint8Array> {
    if (offset < 0 || !Number.isSafeInteger(offset)) {
      throw new RangeError(`Invalid readRange offset: ${offset}`);
    }
    if (length <= 0) return new Uint8Array(0);
    const encoded = encodeRelPath(relPath);
    if (!encoded) throw new Error('Empty resource path');
    const start = offset;
    const end = offset + Math.trunc(length) - 1;

    let resp: Response;
    if (this.kind === 'capacitor-android') {
      // CRITICAL M0 finding: Android WebView MUST use ?start=&end= with NO Range: header.
      const url = `${this.baseUrl}${encoded}?start=${start}&end=${end}`;
      resp = await this.fetchImpl(url, {
        method: 'GET',
        cache: 'no-store',
      });
    } else {
      const url = `${this.baseUrl}${encoded}`;
      resp = await this.fetchImpl(url, {
        method: 'GET',
        cache: 'no-store',
        headers: {
          Range: `bytes=${start}-${end}`,
        },
      });
    }

    if (resp.status === 416) {
      return new Uint8Array(0);
    }
    if (resp.status !== 206 && resp.status !== 200) {
      throw new Error(`Asset range fetch failed (HTTP ${resp.status}) for ${relPath}`);
    }
    const buf = new Uint8Array(await resp.arrayBuffer());
    if (resp.status === 200) {
      return buf.subarray(Math.min(start, buf.byteLength), Math.min(end + 1, buf.byteLength));
    }
    return buf;
  }

  toRangeUrl(relPath: string): string | null {
    const encoded = encodeRelPath(relPath);
    return encoded ? `${this.baseUrl}${encoded}` : null;
  }

  async close(): Promise<void> {
    this.dirCache.clear();
  }
}
