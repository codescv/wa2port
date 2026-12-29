import type { ResourceSource } from '@wa2port/engine';
import {
  isWorkerIoCancelRequest,
  isWorkerIoReadRequest,
  WORKER_IO_MAX_INFLIGHT,
  WORKER_IO_MAX_READ_BYTES,
  type WorkerIoErrorCode,
  type WorkerIoMessageEndpoint,
  type WorkerIoReadReply,
  type WorkerIoReadRequest,
} from './protocol.js';

export interface IoProxyServerOptions {
  /** Per-worker concurrent read limit (clamped to 1..WORKER_IO_MAX_INFLIGHT). */
  readonly maxInflightPerWorker?: number;
  /** Maximum byte length per single read (clamped to 1..WORKER_IO_MAX_READ_BYTES). */
  readonly maxReadBytes?: number;
  /**
   * Always copy `Uint8Array` into a fresh `ArrayBuffer` before transferring.
   * Defaults to `true` when `source.kind === 'memory'` so in-memory backing stores
   * are never detached, and `false` otherwise (slices still copy when non-exact views).
   */
  readonly copyBeforeTransfer?: boolean;
}

export interface IoProxyClientStats {
  readonly inflight: number;
  readonly peakInflight: number;
  readonly totalReads: number;
  readonly totalBytes: number;
  readonly errors: number;
  readonly cancelled: number;
}

export interface WorkerIoClientHandle {
  cancelAll(): void;
  getInflightCount(): number;
  getStats(): IoProxyClientStats;
  detach(): void;
}

/**
 * Optional extension of `ResourceSource` that accepts a best-effort
 * `AbortSignal` as a 4th argument on `readRange` so cancelled proxy reads can
 * abort underlying network fetches without wasting bandwidth.
 */
export interface AbortableResourceSource extends ResourceSource {
  readRange(
    relPath: string,
    offset: number,
    length: number,
    options?: { readonly signal?: AbortSignal },
  ): Promise<Uint8Array>;
}

interface AttachedClient {
  readonly endpoint: WorkerIoMessageEndpoint;
  readonly inflight: Map<number, { cancelled: boolean; readonly controller: AbortController }>;
  readonly listener: (ev: MessageEvent<unknown>) => void;
  detached: boolean;
  peakInflight: number;
  totalReads: number;
  totalBytes: number;
  errors: number;
  cancelled: number;
}

function isSafeRelativePath(path: string): boolean {
  if (!path || path.includes('\0')) return false;
  const normalized = path.replace(/\\/g, '/');
  if (normalized.startsWith('/')) return false;
  const parts = normalized.split('/');
  for (const part of parts) {
    if (part === '..') return false;
  }
  return true;
}

function classifyReadError(err: unknown): WorkerIoErrorCode {
  if (typeof err === 'object' && err !== null) {
    const rec = err as Record<string, unknown>;
    if (
      rec.code === 'NOT_FOUND' ||
      rec.code === 'OUT_OF_RANGE' ||
      rec.code === 'LIMIT_EXCEEDED' ||
      rec.code === 'ABORTED' ||
      rec.code === 'IO_ERROR'
    ) {
      return rec.code;
    }
    if (rec.name === 'AbortError') return 'ABORTED';
    if (rec.status === 404 || rec.code === 'ENOENT') return 'NOT_FOUND';
    if (rec.status === 416) return 'OUT_OF_RANGE';
  }
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  if (msg.includes('abort') || msg.includes('cancel')) return 'ABORTED';
  if (msg.includes('not found') || msg.includes('enoent') || msg.includes('404')) return 'NOT_FOUND';
  if (msg.includes('out of range') || msg.includes('416') || msg.includes('range')) return 'OUT_OF_RANGE';
  return 'IO_ERROR';
}

function toTransferableBuffer(bytes: Uint8Array, forceCopy: boolean): ArrayBuffer {
  if (
    !forceCopy &&
    bytes.buffer instanceof ArrayBuffer &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength
  ) {
    return bytes.buffer;
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

/**
 * Main-thread I/O proxy server backed by a single `ResourceSource`.
 *
 * Attach any dedicated worker endpoint (image decode, audio decode, movie worker).
 * Each attached worker is independently bounded to `<= WORKER_IO_MAX_INFLIGHT` (4)
 * concurrent reads and `<= WORKER_IO_MAX_READ_BYTES` (8 MiB) per read.
 */
export class MainThreadIoProxyServer {
  private readonly maxInflight: number;
  private readonly maxReadBytes: number;
  private readonly copyBeforeTransfer: boolean;
  private readonly clients = new Set<AttachedClient>();
  private disposed = false;

  constructor(
    private readonly source: ResourceSource,
    options: IoProxyServerOptions = {},
  ) {
    this.maxInflight = Math.max(
      1,
      Math.min(WORKER_IO_MAX_INFLIGHT, Math.floor(options.maxInflightPerWorker ?? WORKER_IO_MAX_INFLIGHT)),
    );
    this.maxReadBytes = Math.max(
      1,
      Math.min(WORKER_IO_MAX_READ_BYTES, Math.floor(options.maxReadBytes ?? WORKER_IO_MAX_READ_BYTES)),
    );
    this.copyBeforeTransfer = options.copyBeforeTransfer ?? source.kind === 'memory';
  }

  attach(endpoint: WorkerIoMessageEndpoint): WorkerIoClientHandle {
    if (this.disposed) {
      throw new Error('MainThreadIoProxyServer is disposed');
    }
    const client: AttachedClient = {
      endpoint,
      inflight: new Map(),
      listener: (ev: MessageEvent<unknown>) => {
        this.onMessage(client, ev.data);
      },
      detached: false,
      peakInflight: 0,
      totalReads: 0,
      totalBytes: 0,
      errors: 0,
      cancelled: 0,
    };
    endpoint.addEventListener('message', client.listener);
    this.clients.add(client);

    return {
      cancelAll: () => this.cancelClient(client),
      getInflightCount: () => client.inflight.size,
      getStats: () => ({
        inflight: client.inflight.size,
        peakInflight: client.peakInflight,
        totalReads: client.totalReads,
        totalBytes: client.totalBytes,
        errors: client.errors,
        cancelled: client.cancelled,
      }),
      detach: () => this.detachClient(client),
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const client of Array.from(this.clients)) {
      this.detachClient(client);
    }
  }

  private detachClient(client: AttachedClient): void {
    if (client.detached) return;
    client.detached = true;
    this.cancelClient(client);
    client.endpoint.removeEventListener('message', client.listener);
    this.clients.delete(client);
  }

  private cancelClient(client: AttachedClient): void {
    for (const token of client.inflight.values()) {
      if (!token.cancelled) {
        token.cancelled = true;
        client.cancelled++;
        token.controller.abort();
      }
    }
  }

  private postReply(client: AttachedClient, reply: WorkerIoReadReply, transfer?: Transferable[]): void {
    if (client.detached || this.disposed) return;
    try {
      if (transfer && transfer.length > 0) {
        client.endpoint.postMessage(reply, transfer);
      } else {
        client.endpoint.postMessage(reply);
      }
    } catch {
      // Ignore posting failures after worker termination.
    }
  }

  private onMessage(client: AttachedClient, data: unknown): void {
    if (client.detached || this.disposed) return;
    if (isWorkerIoCancelRequest(data)) {
      const token = client.inflight.get(data.id);
      if (token && !token.cancelled) {
        token.cancelled = true;
        client.cancelled++;
        token.controller.abort();
      }
      return;
    }
    if (!isWorkerIoReadRequest(data)) return;
    this.handleRead(client, data);
  }

  private handleRead(client: AttachedClient, req: WorkerIoReadRequest): void {
    if (!Number.isSafeInteger(req.id) || req.id < 0) {
      client.errors++;
      this.postReply(client, { type: 'readError', id: req.id, code: 'OUT_OF_RANGE' });
      return;
    }
    if (!isSafeRelativePath(req.path)) {
      client.errors++;
      this.postReply(client, { type: 'readError', id: req.id, code: 'OUT_OF_RANGE' });
      return;
    }
    if (!Number.isSafeInteger(req.offset) || req.offset < 0 || !Number.isSafeInteger(req.length) || req.length < 1) {
      client.errors++;
      this.postReply(client, { type: 'readError', id: req.id, code: 'OUT_OF_RANGE' });
      return;
    }
    if (req.length > this.maxReadBytes) {
      client.errors++;
      this.postReply(client, { type: 'readError', id: req.id, code: 'LIMIT_EXCEEDED' });
      return;
    }
    if (client.inflight.has(req.id) || client.inflight.size >= this.maxInflight) {
      client.errors++;
      this.postReply(client, { type: 'readError', id: req.id, code: 'LIMIT_EXCEEDED' });
      return;
    }

    const token = { cancelled: false, controller: new AbortController() };
    client.inflight.set(req.id, token);
    if (client.inflight.size > client.peakInflight) {
      client.peakInflight = client.inflight.size;
    }
    client.totalReads++;

    // Pass `{ signal }` as a best-effort 4th arg; 3-arg ResourceSource implementations ignore it.
    const abortableSource = this.source as AbortableResourceSource;
    void abortableSource
      .readRange(req.path, req.offset, req.length, { signal: token.controller.signal })
      .then(
        (bytes) => {
          client.inflight.delete(req.id);
          if (client.detached || this.disposed) return;
          if (token.cancelled) {
            this.postReply(client, { type: 'readError', id: req.id, code: 'ABORTED' });
            return;
          }
          const clamped = bytes.byteLength > req.length ? bytes.subarray(0, req.length) : bytes;
          const buffer = toTransferableBuffer(clamped, this.copyBeforeTransfer);
          client.totalBytes += buffer.byteLength;
          this.postReply(client, { type: 'readResult', id: req.id, buffer }, [buffer]);
        },
        (err: unknown) => {
          client.inflight.delete(req.id);
          if (client.detached || this.disposed) return;
          const code = token.cancelled ? 'ABORTED' : classifyReadError(err);
          if (!token.cancelled) client.errors++;
          this.postReply(client, { type: 'readError', id: req.id, code });
        },
      );
  }
}
