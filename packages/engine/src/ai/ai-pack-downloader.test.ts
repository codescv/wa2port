import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AiPackDownloader, AiPackEndpointConfig, UpdateException, type PartFileStore, type StreamResponse, type StreamingFetch } from './ai-pack-downloader.js';
import { OfflineAiPack, OfflineAiPackWriter, memoryPackSource, type PackChunk } from './offline-ai-pack.js';
import { Wa2I18n } from '../i18n/strings.js';
import { sha256Hex } from '../util/sha256.js';
import { utf8Encode } from '../util/kt.js';
import { aiPackMeta, packEntry } from './__tests__/pack-fixtures.js';

/**
 * Port of `AiPackDownloaderTest.kt`. The JVM loopback `HttpServer` becomes an in-memory
 * [StreamingFetch] with the same routes and knobs; files become an in-memory [PartFileStore].
 */
const FILE = OfflineAiPack.FILE_NAME;
const base = 'http://127.0.0.1:8123';

class MemoryPartStore implements PartFileStore {
  readonly files = new Map<string, Uint8Array>();
  async size(p: string) {
    return this.files.get(p)?.length ?? -1;
  }
  async append(p: string, b: Uint8Array) {
    const cur = this.files.get(p) ?? new Uint8Array(0);
    const out = new Uint8Array(cur.length + b.length);
    out.set(cur);
    out.set(b, cur.length);
    this.files.set(p, out);
  }
  async truncate(p: string) {
    this.files.set(p, new Uint8Array(0));
  }
  async read(p: string, o: number, l: number) {
    return (this.files.get(p) ?? new Uint8Array(0)).slice(o, o + l);
  }
  async delete(p: string) {
    this.files.delete(p);
  }
  async rename(from: string, to: string) {
    const b = this.files.get(from);
    if (!b) throw new Error('missing');
    this.files.set(to, b);
    this.files.delete(from);
  }
  exists(p: string) {
    return this.files.has(p);
  }
  bytes(p: string) {
    return Array.from(this.files.get(p) ?? []);
  }
}

function buildPack(n: number): Uint8Array {
  const entries = Array.from({ length: n }, (_, i) => {
    const s = `「テスト文その${i}です」`;
    const chunk: PackChunk = { start: 1, end: s.length - 1, alignment: 'EXACT', unalignedSurface: '', readingMode: 0, reading: `てすと${i}`, textbookDiff: '', spokenEvolution: null, role: '整句', meaning: `测试 ${i}`, nuance: null, vocab: [] };
    return packEntry({ sentenceHash: OfflineAiPack.hash64(s), sentenceLength: s.length, translation: `测试${i} 号句子的翻译内容比较长一些以便压缩`, chunks: [chunk] });
  });
  return OfflineAiPackWriter.write(aiPackMeta('v1', 'p', 'm', 1, 1, n, n), entries, entries.map((_, i) => ({ scene: '1001', token: i, entry: i })));
}

const packBytes = buildPack(300);
const sha = (b: Uint8Array) => sha256Hex(b);

// Per-test server knobs.
let honorRange = true;
let dropAfter = -1;
let serveBytes: Uint8Array | null = null;
let apiStatus = 200;
let digest: string | null = null;
let sidecar: string | null = null;
let ranges: Array<string | null> = [];

function respond(status: number, body: Uint8Array, headers: Record<string, string> = {}): StreamResponse {
  const drop = dropAfter;
  async function* gen(): AsyncGenerator<Uint8Array> {
    if (drop > 0 && drop < body.length && status >= 200 && status <= 206) {
      yield body.slice(0, drop);
      throw new Error('Premature EOF');
    }
    for (let i = 0; i < body.length; i += 4096) yield body.slice(i, i + 4096);
  }
  return { status, headers: { 'content-length': String(body.length), ...headers }, body: gen() };
}

const server: StreamingFetch = async (req, signal) => {
  if (signal?.aborted) throw new Error('aborted');
  const u = new URL(req.url);
  const path = u.pathname;
  const h = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k.toLowerCase(), v]));
  if (path === '/api') {
    if (apiStatus !== 200) return respond(apiStatus, utf8Encode('{"message":"API rate limit exceeded"}'), { 'x-ratelimit-remaining': '0' });
    const d = digest !== null ? `,"digest":"sha256:${digest}"` : '';
    const json = `{"tag_name":"ai-pack-v1","assets":[{"name":"other.bin","browser_download_url":"${base}/x","size":1},{"name":"${FILE}","browser_download_url":"${base}/download/${FILE}","size":${packBytes.length}${d},"updated_at":"2026-11-06T00:00:00Z"}]}`;
    return respond(200, utf8Encode(json));
  }
  if (path.startsWith('/download/')) {
    if (path.endsWith('.sha256')) return sidecar === null ? respond(404, new Uint8Array(0)) : respond(200, utf8Encode(sidecar));
    return respond(302, new Uint8Array(0), { location: '/cdn/hop1' });
  }
  if (path === '/cdn/hop1') return respond(307, new Uint8Array(0), { location: `${base}/cdn/file` });
  if (path === '/cdn/file') {
    const body = serveBytes ?? packBytes;
    const range = h['range'] ?? null;
    ranges.push(range);
    const m = range ? /bytes=(\d+)-/.exec(range) : null;
    const start = m ? Number(m[1]) : 0;
    if (range !== null && honorRange && start > 0) {
      if (start >= body.length) return respond(416, new Uint8Array(0), { 'content-range': `bytes */${body.length}` });
      return respond(206, body.slice(start), { 'content-range': `bytes ${start}-${body.length - 1}/${body.length}`, 'content-type': 'application/octet-stream' });
    }
    return respond(200, body, { 'content-type': 'application/octet-stream' });
  }
  if (path === '/evil') return respond(302, new Uint8Array(0), { location: 'file:///etc/passwd' });
  return respond(404, new Uint8Array(0));
};

const endpoint = () => new AiPackEndpointConfig(`${base}/api`, `${base}/download/${FILE}`);
let store: MemoryPartStore;
const downloader = () => new AiPackDownloader(server, store);

async function rejects(p: Promise<unknown>): Promise<UpdateException> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(UpdateException);
    return e as UpdateException;
  }
  throw new Error('expected UpdateException');
}

let prevLang: typeof Wa2I18n.currentLanguage;
beforeAll(() => {
  prevLang = Wa2I18n.currentLanguage;
  Wa2I18n.currentLanguage = 'EN';
});
afterAll(() => {
  Wa2I18n.currentLanguage = prevLang;
});

beforeEach(() => {
  honorRange = true;
  dropAfter = -1;
  serveBytes = null;
  apiStatus = 200;
  digest = null;
  sidecar = null;
  ranges = [];
  store = new MemoryPartStore();
});

describe('AiPackDownloader', () => {
  it('endpoint defaults are the fixed release tag', () => {
    const e = new AiPackEndpointConfig();
    expect(e.resolvedApiUrl()).toBe('https://api.github.com/repos/codescv/wa2port/releases/tags/ai-pack-v1');
    expect(e.resolvedAssetUrl()).toBe('https://github.com/codescv/wa2port/releases/download/ai-pack-v1/wa2-ai-pack-v1.wa2ai');
    expect(AiPackEndpointConfig.fromUpdateUrl('https://ghproxy.net/').resolvedAssetUrl()).toBe(
      'https://ghproxy.net/https://github.com/codescv/wa2port/releases/download/ai-pack-v1/wa2-ai-pack-v1.wa2ai',
    );
    expect(AiPackEndpointConfig.fromUpdateUrl('https://example.com/latest.json').proxyPrefix).toBe('');
  });

  it('fetchInfo parses release asset with digest', async () => {
    digest = sha(packBytes);
    const info = await downloader().fetchInfo(endpoint());
    expect(info.fromFallback ?? false).toBe(false);
    expect(info.sizeBytes).toBe(packBytes.length);
    expect(info.sha256).toBe(sha(packBytes));
    expect(info.downloadUrl.endsWith(`/download/${FILE}`)).toBe(true);
  });

  it('rate-limited API falls back to direct asset and still downloads', async () => {
    apiStatus = 403;
    const d = downloader();
    const info = await d.fetchInfo(endpoint());
    expect(info.fromFallback).toBe(true);
    expect(info.sizeBytes).toBe(-1);
    expect(info.apiError).toContain('rate limited');
    const dest = `ai_pack/${FILE}`;
    await d.download(info, dest);
    expect(store.bytes(dest)).toEqual(Array.from(packBytes));
  });

  it('download follows redirects, verifies SHA and installs atomically', async () => {
    digest = sha(packBytes);
    const d = downloader();
    const dest = `ai_pack/${FILE}`;
    const progress: Array<[number, number]> = [];
    await d.download(await d.fetchInfo(endpoint()), dest, { onProgress: (a, b) => progress.push([a, b]) });
    expect(store.bytes(dest)).toEqual(Array.from(packBytes));
    expect(store.exists(d.partFile(dest))).toBe(false);
    expect(progress[progress.length - 1]).toEqual([packBytes.length, packBytes.length]);
    const pack = await OfflineAiPack.open(memoryPackSource(new Uint8Array(store.bytes(dest))));
    expect(pack.entryCount).toBe(300);
    pack.close();
    expect(ranges).toEqual([null]);
  });

  it('resumes partial download with Range 206', async () => {
    digest = sha(packBytes);
    const d = downloader();
    const dest = FILE;
    store.files.set(d.partFile(dest), packBytes.slice(0, 1000));
    const progress: number[] = [];
    await d.download(await d.fetchInfo(endpoint()), dest, { onProgress: (a) => progress.push(a) });
    expect(ranges).toEqual(['bytes=1000-']);
    expect(store.bytes(dest)).toEqual(Array.from(packBytes));
    expect(progress[0]!).toBeGreaterThan(1000);
  });

  it('server ignoring Range overwrites cleanly', async () => {
    honorRange = false;
    const d = downloader();
    store.files.set(d.partFile(FILE), new Uint8Array(500).fill(9));
    await d.download(await d.fetchInfo(endpoint()), FILE);
    expect(store.bytes(FILE)).toEqual(Array.from(packBytes));
  });

  it('complete part is verified without redownload', async () => {
    digest = sha(packBytes);
    const d = downloader();
    store.files.set(d.partFile(FILE), packBytes.slice());
    await d.download(await d.fetchInfo(endpoint()), FILE);
    expect(ranges).toEqual([]);
    expect(store.bytes(FILE)).toEqual(Array.from(packBytes));
  });

  it('SHA mismatch deletes part and keeps old pack', async () => {
    digest = '0'.repeat(64);
    const d = downloader();
    store.files.set(FILE, Uint8Array.of(1, 2, 3));
    const e = await rejects(d.download(await d.fetchInfo(endpoint()), FILE));
    expect(e.code).toBe('CORRUPT_DOWNLOAD');
    expect(store.exists(d.partFile(FILE))).toBe(false);
    expect(store.bytes(FILE)).toEqual([1, 2, 3]);
  });

  it('sidecar checksum is used when no digest', async () => {
    apiStatus = 403;
    sidecar = `${'f'.repeat(64)}  ${FILE}\n`;
    const d = downloader();
    const e = await rejects(d.download(await d.fetchInfo(endpoint()), FILE));
    expect(e.code).toBe('CORRUPT_DOWNLOAD');
    sidecar = `${sha(packBytes)}  ${FILE}\n`;
    await d.download(await d.fetchInfo(endpoint()), FILE);
    expect(store.bytes(FILE)).toEqual(Array.from(packBytes));
  });

  it('dropped connection keeps resumable part', async () => {
    const d = downloader();
    const info = await d.fetchInfo(endpoint());
    dropAfter = 2000;
    const e = await rejects(d.download(info, FILE, { timeoutMs: 2_000 }));
    expect(e.code === 'NETWORK' || e.code === 'TIMEOUT', `${e.code}: ${e.message}`).toBe(true);
    expect(await store.size(d.partFile(FILE))).toBe(2000);
    dropAfter = -1;
    await d.download(info, FILE);
    expect(ranges[ranges.length - 1]).toBe('bytes=2000-');
    expect(store.bytes(FILE)).toEqual(Array.from(packBytes));
  });

  it('cancel keeps part and reports CANCELLED', async () => {
    const d = downloader();
    const ctl = new AbortController();
    const info = await d.fetchInfo(endpoint());
    ctl.abort();
    const e = await rejects(d.download(info, FILE, { signal: ctl.signal }));
    expect(e.code).toBe('CANCELLED');
    expect(store.exists(FILE)).toBe(false);
  });

  it('non-pack payload is rejected', async () => {
    serveBytes = Uint8Array.from({ length: 5000 }, (_, i) => i % 251);
    apiStatus = 403;
    const d = downloader();
    const e = await rejects(d.download(await d.fetchInfo(endpoint()), FILE));
    expect(e.code).toBe('CORRUPT_DOWNLOAD');
    expect(store.exists(d.partFile(FILE))).toBe(false);
    expect(store.exists(FILE)).toBe(false);
  });

  it('redirect to non-http scheme is refused', async () => {
    const d = downloader();
    const e = await rejects(d.download({ tag: 't', assetName: FILE, downloadUrl: `${base}/evil`, sizeBytes: -1, sha256: null, updatedAt: null }, 'x.wa2ai'));
    expect(e.message).toContain('Insecure redirect');
  });

  it('parses release and sidecar helpers', () => {
    const info = AiPackDownloader.parseRelease(
      `{"tag_name":"ai-pack-v1","assets":[{"name":"wa2-ai-pack-v1.wa2ai","browser_download_url":"https://x/y","size":12,"digest":"sha256:${'A'.repeat(64)}"}]}`,
      FILE,
    );
    expect(info).not.toBeNull();
    expect(info!.sha256).toBe('a'.repeat(64));
    expect(AiPackDownloader.parseRelease('{"tag_name":"t","assets":[]}', FILE)).toBeNull();
    expect(AiPackDownloader.parseSidecar(`${'B'.repeat(64)} *file`)).toBe('b'.repeat(64));
    expect(AiPackDownloader.parseSidecar('not a hash')).toBeNull();
  });
});
