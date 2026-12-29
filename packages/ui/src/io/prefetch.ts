import type { WorkerIoClient } from './io-proxy-client.js';
import { BGM_PREFETCH_CHUNK_BYTES, MOVIE_PREFETCH_CHUNK_BYTES } from './protocol.js';

export interface RangePrefetchOptions {
  readonly path: string;
  /** Byte offset of the sub-slice inside `path` (0 for standalone files like `mv*.pak`). */
  readonly sliceOffset: number;
  /** Total byte length of the sub-slice. */
  readonly sliceLength: number;
  /** Aligned fetch chunk size in bytes. */
  readonly chunkSize: number;
  /** Number of chunks to prefetch ahead of the active chunk. Default 2. */
  readonly lookaheadChunks?: number;
}

interface CachedChunk {
  readonly index: number;
  readonly controller: AbortController;
  readonly promise: Promise<Uint8Array>;
  bytes: Uint8Array | null;
}

/**
 * Aligned, bounded-memory sequential/seekable prefetch reader backed by `WorkerIoClient`.
 * Hides main-thread message-hop latency for BGM (`64 KiB`) and movie (`256 KiB`) streams
 * while retaining only the active chunk plus `lookaheadChunks` ahead of the cursor.
 */
export class RangePrefetchReader {
  readonly path: string;
  readonly sliceOffset: number;
  readonly sliceLength: number;
  readonly chunkSize: number;
  readonly lookaheadChunks: number;

  private readonly chunks = new Map<number, CachedChunk>();
  private cursor = 0;
  private closed = false;

  constructor(
    private readonly client: WorkerIoClient,
    options: RangePrefetchOptions,
  ) {
    if (options.chunkSize < 1 || options.chunkSize > client.maxReadBytes) {
      throw new RangeError(`Invalid chunkSize: ${options.chunkSize}`);
    }
    this.path = options.path;
    this.sliceOffset = Math.max(0, options.sliceOffset);
    this.sliceLength = Math.max(0, options.sliceLength);
    this.chunkSize = options.chunkSize;
    this.lookaheadChunks = Math.max(0, Math.min(client.maxInflight, options.lookaheadChunks ?? 2));
  }

  get position(): number {
    return this.cursor;
  }

  get cachedChunkCount(): number {
    return this.chunks.size;
  }

  get totalChunks(): number {
    return Math.ceil(this.sliceLength / this.chunkSize);
  }

  seek(relOffset: number): void {
    const clamped = Math.max(0, Math.min(this.sliceLength, Math.floor(relOffset)));
    this.cursor = clamped;
    const baseIdx = Math.floor(clamped / this.chunkSize);
    this.evictOutside(baseIdx, baseIdx + this.lookaheadChunks);
  }

  /** Proactively starts loading chunks starting at `relOffset` without waiting. */
  prefetchFrom(relOffset = this.cursor): void {
    if (this.closed || this.sliceLength === 0) return;
    const baseIdx = Math.floor(Math.max(0, relOffset) / this.chunkSize);
    const maxIdx = Math.min(this.totalChunks - 1, baseIdx + this.lookaheadChunks);
    for (let idx = baseIdx; idx <= maxIdx; idx++) {
      this.ensureChunk(idx);
    }
    this.evictOutside(baseIdx, maxIdx);
  }

  async readSequential(length: number, signal?: AbortSignal): Promise<Uint8Array> {
    const data = await this.readAt(this.cursor, length, signal);
    this.cursor += data.byteLength;
    return data;
  }

  async readAt(relOffset: number, length: number, signal?: AbortSignal): Promise<Uint8Array> {
    if (this.closed) {
      throw new Error('RangePrefetchReader is closed');
    }
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    const start = Math.max(0, Math.floor(relOffset));
    const available = Math.max(0, this.sliceLength - start);
    const toRead = Math.min(Math.max(0, Math.floor(length)), available);
    if (toRead === 0) return new Uint8Array(0);

    const firstIdx = Math.floor(start / this.chunkSize);
    const lastIdx = Math.floor((start + toRead - 1) / this.chunkSize);

    // Kick off prefetch ahead of the last requested chunk.
    const prefetchEnd = Math.min(this.totalChunks - 1, lastIdx + this.lookaheadChunks);
    for (let idx = firstIdx; idx <= prefetchEnd; idx++) {
      this.ensureChunk(idx);
    }

    const out = new Uint8Array(toRead);
    let written = 0;
    for (let idx = firstIdx; idx <= lastIdx; idx++) {
      if (signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      const chunkBytes = await this.awaitChunk(idx, signal);
      const chunkStart = idx * this.chunkSize;
      const copyFrom = Math.max(0, start - chunkStart);
      const remaining = toRead - written;
      const availInChunk = Math.max(0, chunkBytes.byteLength - copyFrom);
      const take = Math.min(remaining, availInChunk);
      if (take > 0) {
        out.set(chunkBytes.subarray(copyFrom, copyFrom + take), written);
        written += take;
      }
      if (availInChunk < Math.min(this.chunkSize - copyFrom, remaining)) {
        break;
      }
    }

    const keepFrom = Math.floor((start + written) / this.chunkSize);
    this.evictOutside(keepFrom, Math.min(this.totalChunks - 1, keepFrom + this.lookaheadChunks));
    return written === toRead ? out : out.subarray(0, written);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const chunk of this.chunks.values()) {
      chunk.controller.abort();
    }
    this.chunks.clear();
  }

  private ensureChunk(index: number): CachedChunk {
    const existing = this.chunks.get(index);
    if (existing) return existing;

    const relStart = index * this.chunkSize;
    const len = Math.min(this.chunkSize, this.sliceLength - relStart);
    const controller = new AbortController();
    const record: CachedChunk = {
      index,
      controller,
      promise: Promise.resolve(new Uint8Array(0)),
      bytes: null,
    };
    const promise = this.client
      .read(this.path, this.sliceOffset + relStart, len, controller.signal)
      .then(
        (bytes) => {
          record.bytes = bytes;
          return bytes;
        },
        (err: unknown) => {
          if (this.chunks.get(index) === record) {
            this.chunks.delete(index);
          }
          throw err;
        },
      );
    // Prevent unhandled rejection for speculative background prefetches.
    promise.catch(() => {});
    (record as { promise: Promise<Uint8Array> }).promise = promise;
    this.chunks.set(index, record);
    return record;
  }

  private awaitChunk(index: number, signal?: AbortSignal): Promise<Uint8Array> {
    const record = this.ensureChunk(index);
    if (record.bytes !== null) return Promise.resolve(record.bytes);
    if (!signal) return record.promise;
    return new Promise<Uint8Array>((resolve, reject) => {
      if (signal.aborted) {
        reject(new DOMException('Aborted', 'AbortError'));
        return;
      }
      const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
      signal.addEventListener('abort', onAbort, { once: true });
      record.promise.then(
        (b) => {
          signal.removeEventListener('abort', onAbort);
          resolve(b);
        },
        (e) => {
          signal.removeEventListener('abort', onAbort);
          reject(e);
        },
      );
    });
  }

  private evictOutside(minIdx: number, maxIdx: number): void {
    for (const [idx, chunk] of this.chunks.entries()) {
      if (idx < minIdx || idx > maxIdx) {
        if (chunk.bytes === null) {
          chunk.controller.abort();
        }
        this.chunks.delete(idx);
      }
    }
  }
}

/** Creates a prefetch reader tuned for BGM/SE streaming (`64 KiB` chunks). */
export function createBgmPrefetchReader(
  client: WorkerIoClient,
  path: string,
  sliceOffset: number,
  sliceLength: number,
  lookaheadChunks = 2,
): RangePrefetchReader {
  return new RangePrefetchReader(client, {
    path,
    sliceOffset,
    sliceLength,
    chunkSize: BGM_PREFETCH_CHUNK_BYTES,
    lookaheadChunks,
  });
}

/** Creates a prefetch reader tuned for ASF movie streaming (`256 KiB` chunks). */
export function createMoviePrefetchReader(
  client: WorkerIoClient,
  path: string,
  fileSize: number,
  lookaheadChunks = 2,
): RangePrefetchReader {
  return new RangePrefetchReader(client, {
    path,
    sliceOffset: 0,
    sliceLength: fileSize,
    chunkSize: MOVIE_PREFETCH_CHUNK_BYTES,
    lookaheadChunks,
  });
}
