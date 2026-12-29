import {
  WORKER_IO_MAX_INFLIGHT,
  WORKER_IO_MAX_READ_BYTES,
  type WorkerIoErrorCode,
  type WorkerIoReadReply,
  type WorkerIoReadRequest,
} from './protocol.js';
import type { AsyncRangeReader } from './asf/asf-demuxer.js';

export class WorkerIoError extends Error {
  readonly code: WorkerIoErrorCode;
  constructor(code: WorkerIoErrorCode, message?: string) {
    super(message ?? `Worker I/O read failed: ${code}`);
    this.name = 'WorkerIoError';
    this.code = code;
  }
}

interface QueuedRead {
  readonly id: number;
  readonly path: string;
  readonly offset: number;
  readonly length: number;
  readonly resolve: (buf: Uint8Array) => void;
  readonly reject: (err: Error) => void;
  settled: boolean;
}

/**
 * Worker-side client for the unified main-thread I/O proxy.
 * Workers never call `fetch()` or `File.slice()` directly for game assets;
 * instead this client issues bounded `{ type: 'read', id, path, offset, length }`
 * messages enforcing `<= WORKER_IO_MAX_INFLIGHT` (4) and
 * `<= WORKER_IO_MAX_READ_BYTES` (8 MiB) per request.
 *
 * When `cancelAll()` is called, already-dispatched in-flight requests keep
 * their wire slot reserved until their reply arrives so subsequent reads
 * never exceed the server's `WORKER_IO_MAX_INFLIGHT` cap (`LIMIT_EXCEEDED`).
 */
export class WorkerIoClient {
  private readonly send: (req: WorkerIoReadRequest) => void;
  private readonly sendCancel: ((id: number) => void) | undefined;
  private readonly maxInflight: number;
  private readonly maxReadBytes: number;
  private nextId = 1;
  private readonly inflight = new Map<number, QueuedRead>();
  private readonly pending: QueuedRead[] = [];

  constructor(
    send: (req: WorkerIoReadRequest) => void,
    maxInflight = WORKER_IO_MAX_INFLIGHT,
    maxReadBytes = WORKER_IO_MAX_READ_BYTES,
    sendCancel?: (id: number) => void,
  ) {
    this.send = send;
    this.sendCancel = sendCancel;
    this.maxInflight = Math.max(1, Math.min(maxInflight, WORKER_IO_MAX_INFLIGHT));
    this.maxReadBytes = Math.max(1, Math.min(maxReadBytes, WORKER_IO_MAX_READ_BYTES));
  }

  /** Number of wire slots currently occupied (including cancelled reads awaiting reply). */
  get inflightCount(): number {
    return this.inflight.size;
  }

  get queuedCount(): number {
    return this.pending.length;
  }

  read(path: string, offset: number, length: number): Promise<Uint8Array> {
    if (length === 0) return Promise.resolve(new Uint8Array(0));
    if (!Number.isSafeInteger(offset) || offset < 0) {
      return Promise.reject(new WorkerIoError('OUT_OF_RANGE', `Invalid offset: ${offset}`));
    }
    if (!Number.isSafeInteger(length) || length < 1) {
      return Promise.reject(new WorkerIoError('OUT_OF_RANGE', `Invalid length: ${length}`));
    }
    if (length <= this.maxReadBytes) {
      return this.enqueueSingle(path, offset, length);
    }
    // Split oversized reads into <= maxReadBytes bounded chunks automatically.
    return this.readChunked(path, offset, length);
  }

  private async readChunked(path: string, offset: number, length: number): Promise<Uint8Array> {
    const out = new Uint8Array(length);
    const tasks: Array<Promise<void>> = [];
    for (let pos = 0; pos < length; pos += this.maxReadBytes) {
      const chunkLen = Math.min(this.maxReadBytes, length - pos);
      const dstPos = pos;
      tasks.push(
        this.enqueueSingle(path, offset + dstPos, chunkLen).then((chunk) => {
          out.set(chunk, dstPos);
        }),
      );
    }
    await Promise.all(tasks);
    return out;
  }

  private enqueueSingle(path: string, offset: number, length: number): Promise<Uint8Array> {
    return new Promise<Uint8Array>((resolve, reject) => {
      this.pending.push({ id: this.nextId++, path, offset, length, resolve, reject, settled: false });
      this.pump();
    });
  }

  private pump(): void {
    while (this.inflight.size < this.maxInflight && this.pending.length > 0) {
      const job = this.pending.shift()!;
      if (job.settled) continue;
      this.inflight.set(job.id, job);
      this.send({
        type: 'read',
        id: job.id,
        path: job.path,
        offset: job.offset,
        length: job.length,
      });
    }
  }

  handleReply(reply: WorkerIoReadReply): boolean {
    const job = this.inflight.get(reply.id);
    if (!job) return false;
    this.inflight.delete(reply.id);
    this.pump();
    if (!job.settled) {
      job.settled = true;
      if (reply.type === 'readResult') {
        job.resolve(new Uint8Array(reply.buffer));
      } else {
        job.reject(new WorkerIoError(reply.code));
      }
    }
    return true;
  }

  cancelAll(): void {
    const err = new WorkerIoError('ABORTED');
    // Keep already-dispatched entries in `this.inflight` until their reply arrives
    // so new reads do not overrun the server's per-worker inflight cap.
    for (const job of this.inflight.values()) {
      if (!job.settled) {
        job.settled = true;
        try {
          this.sendCancel?.(job.id);
        } catch {
          // Ignore best-effort cancel errors.
        }
        job.reject(err);
      }
    }
    while (this.pending.length > 0) {
      const job = this.pending.shift()!;
      if (!job.settled) {
        job.settled = true;
        job.reject(err);
      }
    }
  }

  readerFor(path: string, fileSize: number): AsyncRangeReader {
    return {
      size: fileSize,
      read: (offset, length) => this.read(path, offset, length),
    };
  }
}
