import { OfflineAiPack, type PackByteSource } from './offline-ai-pack.js';
import { Wa2I18n } from '../i18n/strings.js';
import { JsonArray, JsonObject, JsonPrimitive, longOrNull, parseJson, type JsonElement } from '../util/json.js';
import { utf8Decode } from '../util/kt.js';
import { Sha256 } from '../util/sha256.js';

/** Failure categories (port of `UpdateErrorCode`). */
export type UpdateErrorCode = 'NETWORK' | 'TIMEOUT' | 'HTTP' | 'INVALID_RESPONSE' | 'CORRUPT_DOWNLOAD' | 'CANCELLED' | 'INVALID_ARGUMENT';

/** Every downloader failure; [message] is user-facing. */
export class UpdateException extends Error {
  constructor(
    readonly code: UpdateErrorCode,
    message: string,
    override readonly cause?: unknown,
    readonly httpStatus = 0,
  ) {
    super(message);
    this.name = 'UpdateException';
  }
}

/**
 * Where the offline AI pack is published (port of `AiPackEndpointConfig`): fixed GitHub Release tag
 * [TAG]. An optional proxy prefix (ends with `/`) is prepended to both URLs.
 */
export class AiPackEndpointConfig {
  static readonly OWNER_REPO = 'codescv/wa2port';
  static readonly TAG = 'ai-pack-v1';
  static readonly DEFAULT_API_URL = `https://api.github.com/repos/codescv/wa2port/releases/tags/ai-pack-v1`;
  static readonly DEFAULT_ASSET_URL = `https://github.com/codescv/wa2port/releases/download/ai-pack-v1/${OfflineAiPack.FILE_NAME}`;
  static readonly SHA256_SUFFIX = '.sha256';

  constructor(
    readonly apiUrl: string = AiPackEndpointConfig.DEFAULT_API_URL,
    readonly assetUrl: string = AiPackEndpointConfig.DEFAULT_ASSET_URL,
    readonly assetName: string = OfflineAiPack.FILE_NAME,
    readonly proxyPrefix: string = '',
  ) {}

  private get prefix(): string {
    const p = this.proxyPrefix.trim();
    return p.endsWith('/') && (p.startsWith('https://') || p.startsWith('http://')) ? p : '';
  }

  resolvedApiUrl(): string {
    return this.route(this.apiUrl);
  }

  resolvedAssetUrl(): string {
    return this.route(this.assetUrl);
  }

  route(url: string): string {
    const p = this.prefix;
    return p.length > 0 && !url.startsWith(p) ? p + url : url;
  }

  sidecarUrl(url: string): string {
    return `${url}${AiPackEndpointConfig.SHA256_SUFFIX}`;
  }

  static fromUpdateUrl(customUpdateUrl: string | null | undefined): AiPackEndpointConfig {
    const t = customUpdateUrl?.trim() ?? '';
    return new AiPackEndpointConfig(undefined, undefined, undefined, t.endsWith('/') ? t : '');
  }
}

/** What the release offers for download. */
export interface AiPackRemoteInfo {
  readonly tag: string;
  readonly assetName: string;
  readonly downloadUrl: string;
  /** -1 when unknown. */
  readonly sizeBytes: number;
  readonly sha256: string | null;
  readonly updatedAt: string | null;
  readonly fromFallback?: boolean;
  readonly apiError?: string | null;
}

/** One non-redirect-following streaming HTTP GET (platform-provided; native `downloadFile` / fetch). */
export interface StreamResponse {
  readonly status: number;
  /** Lower-cased header names. */
  readonly headers: Readonly<Record<string, string>>;
  readonly body: AsyncIterable<Uint8Array>;
}

export type StreamingFetch = (req: { readonly url: string; readonly headers: Readonly<Record<string, string>>; readonly timeoutMs: number }, signal?: AbortSignal) => Promise<StreamResponse>;

/** Minimal file store for the `.part` download (platform-provided). */
export interface PartFileStore {
  /** Byte size, or -1 when absent. */
  size(path: string): Promise<number>;
  append(path: string, bytes: Uint8Array): Promise<void>;
  /** Creates / truncates [path] to zero bytes. */
  truncate(path: string): Promise<void>;
  read(path: string, offset: number, length: number): Promise<Uint8Array>;
  delete(path: string): Promise<void>;
  /** Atomically replaces [to] with [from]. */
  rename(from: string, to: string): Promise<void>;
}

const SHA256_HEX = /^[0-9a-fA-F]{64}$/;
const REDIRECT_CODES = new Set([301, 302, 303, 307, 308]);
const USER_AGENT = 'wa2port-aipack';

function str(o: JsonObject, k: string): string | null {
  const v = o.get(k);
  return v instanceof JsonPrimitive && !v.isNull ? v.content : null;
}

/**
 * One-click download of the offline AI pack (port of `AiPackDownloader.kt`): release lookup with
 * direct-URL fallback, ≤ [MAX_REDIRECTS] redirects (never https → http), resumable `.part`
 * (`Range` → `206` appends, `200` overwrites), size + SHA-256 verification, structural validation
 * via [OfflineAiPack.open], then an atomic rename.
 */
export class AiPackDownloader {
  static readonly MAX_REDIRECTS = 5;
  static readonly MAX_JSON_BYTES = 2 * 1024 * 1024;
  static readonly MAX_UNKNOWN_SIZE_BYTES = 1024 * 1024 * 1024;
  static readonly PART_SUFFIX = '.part';
  static readonly PROGRESS_INTERVAL_MS = 100;
  static readonly PROGRESS_INTERVAL_BYTES = 256 * 1024;

  constructor(
    private readonly fetchStream: StreamingFetch,
    private readonly store: PartFileStore,
    private readonly now: () => number = Date.now,
  ) {}

  /** Parses a GitHub release JSON for [assetName]; null when the release has no such asset. */
  static parseRelease(text: string, assetName: string): AiPackRemoteInfo | null {
    let root: JsonElement | null = null;
    try {
      root = parseJson(text, true);
    } catch {
      root = null;
    }
    if (!(root instanceof JsonObject)) throw new UpdateException('INVALID_RESPONSE', Wa2I18n.s.errPackInvalidReleaseJson);
    const tag = str(root, 'tag_name') ?? AiPackEndpointConfig.TAG;
    const assets = root.get('assets');
    const asset = assets instanceof JsonArray ? assets.items.find((a): a is JsonObject => a instanceof JsonObject && str(a, 'name') === assetName) : undefined;
    if (!asset) return null;
    const url = str(asset, 'browser_download_url');
    if (url === null) return null;
    const digest = str(asset, 'digest')?.trim().toLowerCase() ?? null;
    const shaCand = digest?.startsWith('sha256:') ? digest.slice(7) : null;
    const sizeEl = asset.get('size');
    return {
      tag,
      assetName,
      downloadUrl: url,
      sizeBytes: (sizeEl instanceof JsonPrimitive ? longOrNull(sizeEl) : null) ?? -1,
      sha256: shaCand !== null && SHA256_HEX.test(shaCand) ? shaCand : null,
      updatedAt: str(asset, 'updated_at') ?? str(root, 'published_at'),
    };
  }

  /** First 64-hex token of a `sha256sum`-style sidecar, or null. */
  static parseSidecar(text: string): string | null {
    const first = text.trim().split(/\s+/)[0];
    return first !== undefined && SHA256_HEX.test(first) ? first.toLowerCase() : null;
  }

  partFile(destPath: string): string {
    return destPath + AiPackDownloader.PART_SUFFIX;
  }

  /** Release info from the REST API, else the fixed direct asset URL (unless cancelled). */
  async fetchInfo(endpoint: AiPackEndpointConfig = new AiPackEndpointConfig(), signal?: AbortSignal, timeoutMs = 15_000): Promise<AiPackRemoteInfo> {
    const apiUrl = endpoint.resolvedApiUrl();
    const headers = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': USER_AGENT };
    let apiError: string;
    try {
      const res = await this.openFollowingRedirects(apiUrl, headers, signal, timeoutMs);
      if (res.status >= 200 && res.status <= 299) {
        const info = AiPackDownloader.parseRelease(await this.readLimited(res.body, AiPackDownloader.MAX_JSON_BYTES, signal), endpoint.assetName);
        if (info !== null) return { ...info, downloadUrl: endpoint.route(info.downloadUrl) };
        apiError = Wa2I18n.s.errPackAssetMissing(endpoint.assetName);
      } else {
        apiError = (await this.httpError(res, Wa2I18n.s.errPackQueryFailed)).message;
      }
    } catch (e) {
      const mapped = this.mapError(e, signal, apiUrl, timeoutMs);
      if (mapped.code === 'CANCELLED') throw mapped;
      apiError = mapped.message || mapped.code;
    }
    return {
      tag: AiPackEndpointConfig.TAG,
      assetName: endpoint.assetName,
      downloadUrl: endpoint.resolvedAssetUrl(),
      sizeBytes: -1,
      sha256: null,
      updatedAt: null,
      fromFallback: true,
      apiError,
    };
  }

  /** Downloads [info] into `dest.part` (resuming), verifies, validates and installs [destPath]. */
  async download(
    info: AiPackRemoteInfo,
    destPath: string,
    opts: { signal?: AbortSignal; timeoutMs?: number; sidecarLookup?: boolean; onProgress?: (downloaded: number, total: number) => void } = {},
  ): Promise<string> {
    const part = this.partFile(destPath);
    const onProgress = opts.onProgress ?? (() => undefined);
    const timeoutMs = opts.timeoutMs ?? 60_000;
    if (info.sizeBytes > 0 && (await this.store.size(part)) > info.sizeBytes) await this.store.delete(part);
    let attempt = 0;
    for (;;) {
      const sz = await this.store.size(part);
      const existing = sz > 0 ? sz : 0;
      const complete = info.sizeBytes > 0 && existing === info.sizeBytes;
      if (!complete) {
        const restart = await this.transfer(info, part, existing, opts.signal, timeoutMs, onProgress);
        if (restart && attempt++ === 0) continue;
      } else onProgress(existing, info.sizeBytes);
      break;
    }
    try {
      await this.verifyAndInstall(info, part, destPath, opts.signal, timeoutMs, opts.sidecarLookup ?? true);
    } catch (e) {
      if (e instanceof UpdateException && e.code === 'CORRUPT_DOWNLOAD') await this.store.delete(part);
      throw e;
    }
    return destPath;
  }

  private async transfer(
    info: AiPackRemoteInfo,
    part: string,
    existing: number,
    signal: AbortSignal | undefined,
    timeoutMs: number,
    onProgress: (d: number, t: number) => void,
  ): Promise<boolean> {
    const headers: Record<string, string> = { Accept: 'application/octet-stream', 'Accept-Encoding': 'identity', 'User-Agent': USER_AGENT };
    if (existing > 0) headers['Range'] = `bytes=${existing}-`;
    try {
      const res = await this.openFollowingRedirects(info.downloadUrl, headers, signal, timeoutMs);
      let append: boolean;
      let total: number;
      const contentLength = Number(res.headers['content-length'] ?? '-1');
      if (res.status === 206) {
        const cr = parseContentRange(res.headers['content-range']);
        if (existing === 0 || cr === null || cr[0] !== existing) {
          await this.store.delete(part);
          return true;
        }
        append = true;
        total = cr[2] > 0 ? cr[2] : contentLength > 0 ? contentLength + existing : info.sizeBytes;
      } else if (res.status === 200) {
        append = false;
        total = contentLength > 0 ? contentLength : info.sizeBytes;
      } else if (res.status === 416) {
        const crTotal = res.headers['content-range']?.split('/')[1]?.trim();
        const t = crTotal !== undefined && /^\d+$/.test(crTotal) ? Number(crTotal) : null;
        if (t !== null && t === existing) {
          onProgress(existing, existing);
          return false;
        }
        await this.store.delete(part);
        return true;
      } else throw await this.httpError(res, Wa2I18n.s.errPackDownloadFailed);
      if ((res.headers['content-type'] ?? '').trim().toLowerCase().startsWith('text/html')) {
        throw new UpdateException('CORRUPT_DOWNLOAD', Wa2I18n.s.errServerReturnedWebPagePack);
      }
      if (info.sizeBytes > 0 && total > 0 && total !== info.sizeBytes) {
        await this.store.delete(part);
        throw new UpdateException('CORRUPT_DOWNLOAD', Wa2I18n.s.errSizeMismatch(total, info.sizeBytes));
      }
      await this.stream(res.body, part, append, append ? existing : 0, total, signal, onProgress);
      return false;
    } catch (e) {
      throw this.mapError(e, signal, info.downloadUrl, timeoutMs);
    }
  }

  private async stream(
    body: AsyncIterable<Uint8Array>,
    part: string,
    append: boolean,
    start: number,
    total: number,
    signal: AbortSignal | undefined,
    onProgress: (d: number, t: number) => void,
  ): Promise<void> {
    if (!append) {
      try {
        await this.store.truncate(part);
      } catch (e) {
        throw storageError(e);
      }
    }
    let written = start;
    let lastBytes = -1;
    let lastAt = 0;
    try {
      for await (const chunk of body) {
        if (signal?.aborted) throw cancelled();
        if (chunk.length === 0) continue;
        try {
          await this.store.append(part, chunk);
        } catch (e) {
          throw storageError(e);
        }
        written += chunk.length;
        if (total > 0 && written > total) throw new UpdateException('CORRUPT_DOWNLOAD', Wa2I18n.s.errDownloadLarger(written, total));
        if (total <= 0 && written > AiPackDownloader.MAX_UNKNOWN_SIZE_BYTES) {
          throw new UpdateException('CORRUPT_DOWNLOAD', Wa2I18n.s.errDownloadTooLarge(AiPackDownloader.MAX_UNKNOWN_SIZE_BYTES >> 20));
        }
        const now = this.now();
        if (lastBytes < 0 || now - lastAt >= AiPackDownloader.PROGRESS_INTERVAL_MS || written - lastBytes >= AiPackDownloader.PROGRESS_INTERVAL_BYTES) {
          onProgress(written, total);
          lastBytes = written;
          lastAt = now;
        }
      }
    } catch (e) {
      if (e instanceof UpdateException) throw e;
      if (signal?.aborted) throw cancelled();
      throw new UpdateException('NETWORK', Wa2I18n.s.errPackConnectionDropped(written, total > 0 ? String(total) : '?'), e);
    }
    if (signal?.aborted) throw cancelled();
    if (lastBytes !== written) onProgress(written, total);
    if (total > 0 && written !== total) throw new UpdateException('NETWORK', Wa2I18n.s.errIncompleteDownloadResumable(written, total));
  }

  private async sha256Of(path: string): Promise<string> {
    const size = await this.store.size(path);
    const h = new Sha256();
    for (let off = 0; off < size; off += 1 << 20) h.update(await this.store.read(path, off, Math.min(1 << 20, size - off)));
    return h.hex();
  }

  private async verifyAndInstall(info: AiPackRemoteInfo, part: string, dest: string, signal: AbortSignal | undefined, timeoutMs: number, sidecarLookup: boolean): Promise<void> {
    const size = await this.store.size(part);
    if (size < 0) throw new UpdateException('CORRUPT_DOWNLOAD', Wa2I18n.s.errPackDownloadMissing);
    if (info.sizeBytes > 0 && size !== info.sizeBytes) throw new UpdateException('CORRUPT_DOWNLOAD', Wa2I18n.s.errSizeMismatch(size, info.sizeBytes));
    const expected = info.sha256 ?? (sidecarLookup ? await this.fetchSidecar(info.downloadUrl, signal, timeoutMs) : null);
    if (signal?.aborted) throw cancelled();
    if (expected !== null) {
      const actual = await this.sha256Of(part);
      if (actual.toLowerCase() !== expected.toLowerCase()) {
        throw new UpdateException('CORRUPT_DOWNLOAD', Wa2I18n.s.errPackSha256Mismatch(actual.slice(0, 12), expected.slice(0, 12)));
      }
    }
    try {
      const src: PackByteSource = { size, read: (o, l) => this.store.read(part, o, l) };
      const pack = await OfflineAiPack.open(src);
      try {
        if (pack.entryCount <= 0) throw new Error(Wa2I18n.s.errPackEmpty);
        if ((await pack.entry(0)) === null) throw new Error(Wa2I18n.s.errPackCorruptFirstBlock);
        if ((await pack.entry(pack.entryCount - 1)) === null) throw new Error(Wa2I18n.s.errPackCorruptLastBlock);
      } finally {
        pack.close();
      }
    } catch (e) {
      if (e instanceof UpdateException) throw e;
      throw new UpdateException('CORRUPT_DOWNLOAD', Wa2I18n.s.errPackInvalid(e instanceof Error ? e.message : String(e)), e);
    }
    try {
      await this.store.rename(part, dest);
    } catch (e) {
      throw new UpdateException('NETWORK', Wa2I18n.s.errCannotSavePack(dest.split('/').pop() ?? dest), e);
    }
  }

  private async fetchSidecar(url: string, signal: AbortSignal | undefined, timeoutMs: number): Promise<string | null> {
    try {
      const res = await this.openFollowingRedirects(url + AiPackEndpointConfig.SHA256_SUFFIX, { 'Accept-Encoding': 'identity', 'User-Agent': USER_AGENT }, signal, timeoutMs);
      if (res.status !== 200) return null;
      return AiPackDownloader.parseSidecar(await this.readLimited(res.body, 4096, signal));
    } catch {
      if (signal?.aborted) throw cancelled();
      return null;
    }
  }

  private async openFollowingRedirects(url: string, headers: Record<string, string>, signal: AbortSignal | undefined, timeoutMs: number): Promise<StreamResponse> {
    let current = parseUrl(url, true);
    let hops = 0;
    for (;;) {
      if (signal?.aborted) throw cancelled();
      const res = await this.fetchStream({ url: current.href, headers, timeoutMs }, signal);
      if (!REDIRECT_CODES.has(res.status)) return res;
      const location = res.headers['location']?.trim();
      if (!location) throw new UpdateException('HTTP', Wa2I18n.s.errRedirectMissingLocation(res.status), undefined, res.status);
      if (++hops > AiPackDownloader.MAX_REDIRECTS) throw new UpdateException('NETWORK', Wa2I18n.s.errTooManyRedirects);
      let next: ParsedUrl;
      try {
        next = parseUrl(resolveUrl(current.href, location), false);
      } catch (e) {
        if (e instanceof UpdateException) throw e;
        throw new UpdateException('HTTP', Wa2I18n.s.errInvalidRedirect(location), e, res.status);
      }
      if (current.protocol === 'https' && next.protocol === 'http') throw new UpdateException('NETWORK', Wa2I18n.s.errInsecureRedirectHttps);
      current = next;
    }
  }

  private async httpError(res: StreamResponse, what: string): Promise<UpdateException> {
    let body = '';
    try {
      body = await this.readLimited(res.body, 4096, undefined, true);
    } catch {
      body = '';
    }
    const rateLimited = res.status === 429 || (res.status === 403 && ((res.headers['x-ratelimit-remaining'] ?? '').trim() === '0' || /rate limit/i.test(body)));
    let msg: string;
    if (rateLimited) msg = Wa2I18n.s.errRateLimited(res.status);
    else if (res.status === 404) msg = Wa2I18n.s.errPackNotFound404;
    else {
      const t = body.trim().slice(0, 160);
      msg = `${what} HTTP ${res.status}${t.length > 0 ? `: ${t}` : ''}`;
    }
    return new UpdateException('HTTP', msg, undefined, res.status);
  }

  private mapError(e: unknown, signal: AbortSignal | undefined, url: string, timeoutMs: number): UpdateException {
    if (signal?.aborted) return e instanceof UpdateException && e.code === 'CANCELLED' ? e : new UpdateException('CANCELLED', Wa2I18n.s.errCancelled, e);
    if (e instanceof UpdateException) return e;
    let host = '';
    try {
      host = parseUrl(url, true).host;
    } catch {
      host = '';
    }
    const where = host.length > 0 ? ` (${host})` : '';
    const msg = e instanceof Error ? e.message : String(e);
    const kind = (e as { kind?: string } | null)?.kind;
    if (kind === 'timeout' || (e instanceof Error && e.name === 'TimeoutError')) return new UpdateException('TIMEOUT', Wa2I18n.s.errTimedOutMs(timeoutMs, where), e);
    if (kind === 'unknown-host') return new UpdateException('NETWORK', Wa2I18n.s.errUnknownHost(where), e);
    return new UpdateException('NETWORK', Wa2I18n.s.errNetworkError(where, msg || 'Error'), e);
  }

  private async readLimited(body: AsyncIterable<Uint8Array>, limit: number, signal: AbortSignal | undefined, truncate = false): Promise<string> {
    const chunks: Uint8Array[] = [];
    let n = 0;
    for await (const c of body) {
      if (signal?.aborted) throw cancelled();
      chunks.push(c);
      n += c.length;
      if (n > limit) {
        if (truncate) break;
        throw new UpdateException('INVALID_RESPONSE', Wa2I18n.s.errResponseTooLarge);
      }
    }
    const all = new Uint8Array(n);
    let o = 0;
    for (const c of chunks) {
      all.set(c, o);
      o += c.length;
    }
    return utf8Decode(all);
  }
}

function cancelled(): UpdateException {
  return new UpdateException('CANCELLED', Wa2I18n.s.errCancelled);
}

function storageError(e: unknown): UpdateException {
  return new UpdateException('NETWORK', Wa2I18n.s.errStorageWrite(e instanceof Error ? e.message : String(e)), e);
}

/** `bytes start-end/total` → [start, end, total or -1]. */
function parseContentRange(v: string | undefined): [number, number, number] | null {
  if (!v) return null;
  const m = /bytes\s+(\d+)-(\d+)\/(\d+|\*)/i.exec(v);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), m[3] === '*' ? -1 : Number(m[3])];
}

interface ParsedUrl {
  readonly href: string;
  readonly protocol: string;
  readonly host: string;
}

function parseUrl(url: string, initial: boolean): ParsedUrl {
  const m = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^/?#]*)/.exec(url);
  if (!m) throw new UpdateException(initial ? 'INVALID_ARGUMENT' : 'HTTP', Wa2I18n.s.errInvalidUrl(url));
  const proto = m[1]!.toLowerCase();
  if (proto !== 'http' && proto !== 'https') {
    throw new UpdateException(initial ? 'INVALID_ARGUMENT' : 'NETWORK', initial ? Wa2I18n.s.errUnsupportedScheme(proto) : Wa2I18n.s.errInsecureRedirectScheme(proto));
  }
  const authority = m[2]!;
  const at = authority.lastIndexOf('@');
  const hostPort = at >= 0 ? authority.slice(at + 1) : authority;
  const host = hostPort.startsWith('[') ? hostPort.slice(0, hostPort.indexOf(']') + 1) : hostPort.split(':')[0]!;
  if (host.length === 0) throw new UpdateException('INVALID_ARGUMENT', Wa2I18n.s.errUrlNoHost(url));
  return { href: url, protocol: proto, host };
}

/** RFC 3986 reference resolution (`URL(base, location)`). */
function resolveUrl(base: string, location: string): string {
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(location)) return location;
  const m = /^([A-Za-z][A-Za-z0-9+.-]*:)(\/\/[^/?#]*)?([^?#]*)/.exec(base)!;
  const scheme = m[1]!;
  const authority = m[2] ?? '';
  if (location.startsWith('//')) return scheme + location;
  if (location.startsWith('/')) return scheme + authority + location;
  if (location.startsWith('?') || location.startsWith('#')) return scheme + authority + m[3]! + location;
  const dir = m[3]!.slice(0, m[3]!.lastIndexOf('/') + 1);
  const segs = (dir + location).split('/');
  const out: string[] = [];
  for (const s of segs) {
    if (s === '..') out.pop();
    else if (s !== '.') out.push(s);
  }
  return scheme + authority + out.join('/');
}
