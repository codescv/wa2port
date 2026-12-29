import {
  isWorkerIoReadReply,
  WORKER_IO_MAX_INFLIGHT,
  WORKER_IO_MAX_READ_BYTES,
  type WorkerIoCancelRequest,
  type WorkerIoErrorCode,
  type WorkerIoMessageEndpoint,
  type WorkerIoReadReply,
  type WorkerIoReadRequest,
} from './protocol.js';

export class WorkerIoError extends Error {
  readonly code: WorkerIoErrorCode;
  readonly path: string;
  readonly offset: number;

  constructor(code: WorkerIoErrorCode, path: string, offset: number, message?: string) {
    super(message ?? `Worker I/O error (${code}) for "${path}" at offset ${offset}`);
    this.name = 'WorkerIoError';
    this.code = code;
    this.path = path;
    this.offset = offset;
  }
}

export interface WorkerIoClientOptions {
  readonly maxInflight?: number;
  readonly maxReadBytes?: number;
  /** If true, calls `endpoint.addEventListener('message', ...)` automatically. Default false. */
  readonly autoAttach?: boolean;
}

interface PendingRead {
  readonly id: number;
  readonly path: string;
  readonly offset: number;
  readonly length: number;
  readonly signal: AbortSignal | undefined;
  readonly onAbort: (() => void) | undefined;
  resolve: (bytes: Uint8Array) => void;
  reject: (err: WorkerIoError) => void;
  settled: boolean;
}

/**
 * Worker-side client for the main-thread I/O proxy.
 *
 * Queues concurrent requests so at most `WORKER_IO_MAX_INFLIGHT` (4) reads are
 * ever active on the wire simultaneously, even when callers abort an in-flight read
 * (the wire slot is released only once the main-thread reply arrives, preventing
 * spurious `LIMIT_EXCEEDED` rejections).
 */
export class WorkerIoClient {
  readonly maxInflight: number;
  readonly maxReadBytes: number;
  private nextId = 1;
  private readonly queue: PendingRead[] = [];
  private readonly inflight = new Map<number, PendingRead>();
  private readonly listener: ((ev: MessageEvent<unknown>) => void) | null = null;
  private disposed = false;

  constructor(
    private readonly endpoint: WorkerIoMessageEndpoint,
    options: WorkerIoClientOptions = {},
  ) {
    this.maxInflight = Math.max(
      1,
      Math.min(WORKER_IO_MAX_INFLIGHT, Math.floor(options.maxInflight ?? WORKER_IO_MAX_INFLIGHT)),
    );
    this.maxReadBytes = Math.max(
      1,
      Math.min(WORKER_IO_MAX_READ_BYTES, Math.floor(options.maxReadBytes ?? WORKER_IO_MAX_READ_BYTES)),
    );
    if (options.autoAttach) {
      this.listener = (ev: MessageEvent<unknown>) => {
        this.handleMessage(ev.data);
      };
      this.endpoint.addEventListener('message', this.listener);
    }
  }

  get inflightCount(): number {
    return this.inflight.size;
  }

  get queuedCount(): number {
    return this.queue.length;
  }

  read(path: string, offset: number, length: number, signal?: AbortSignal): Promise<Uint8Array> {
    if (this.disposed) {
      return Promise.reject(new WorkerIoError('ABORTED', path, offset, 'WorkerIoClient is disposed'));
    }
    if (signal?.aborted) {
      return Promise.reject(new WorkerIoError('ABORTED', path, offset));
    }
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length < 1) {
      return Promise.reject(new WorkerIoError('OUT_OF_RANGE', path, offset));
    }
    if (length > this.maxReadBytes) {
      return Promise.reject(new WorkerIoError('LIMIT_EXCEEDED', path, offset));
    }

    return new Promise<Uint8Array>((resolve, reject) => {
      const id = this.nextId++;
      const entry: PendingRead = {
        id,
        path,
        offset,
        length,
        signal,
        onAbort: undefined,
        resolve,
        reject,
        settled: false,
      };
      if (signal) {
        const onAbort = () => this.abortEntry(entry);
        (entry as { onAbort: (() => void) | undefined }).onAbort = onAbort;
        signal.addEventListener('abort', onAbort, { once: true });
      }
      this.queue.push(entry);
      this.pump();
    });
  }

  /**
   * Reads an arbitrary-length range by splitting into `<= maxReadBytes` chunks
   * routed through the bounded proxy queue. Stops early on EOF.
   */
  async readFully(
    path: string,
    offset: number,
    length: number,
    signal?: AbortSignal,
  ): Promise<Uint8Array> {
    if (length === 0) return new Uint8Array(0);
    if (length <= this.maxReadBytes) {
      return this.read(path, offset, length, signal);
    }
    const out = new Uint8Array(length);
    let pos = 0;
    while (pos < length) {
      const step = Math.min(this.maxReadBytes, length - pos);
      const chunk = await this.read(path, offset + pos, step, signal);
      out.set(chunk, pos);
      pos += chunk.byteLength;
      if (chunk.byteLength < step) {
        return out.subarray(0, pos);
      }
    }
    return out;
  }

  /** Feed an incoming message from the main thread; returns true if consumed. */
  handleMessage(msg: unknown): boolean {
    if (!isWorkerIoReadReply(msg)) return false;
    this.onReply(msg);
    return true;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.listener) {
      this.endpoint.removeEventListener('message', this.listener);
    }
    for (const entry of this.queue.splice(0, this.queue.length)) {
      this.cleanupAbort(entry);
      if (!entry.settled) {
        entry.settled = true;
        entry.reject(new WorkerIoError('ABORTED', entry.path, entry.offset, 'WorkerIoClient disposed'));
      }
    }
    for (const entry of this.inflight.values()) {
      this.cleanupAbort(entry);
      if (!entry.settled) {
        entry.settled = true;
        const cancelMsg: WorkerIoCancelRequest = { type: 'readCancel', id: entry.id };
        try {
          this.endpoint.postMessage(cancelMsg);
        } catch {
          // Ignore closed endpoint.
        }
        entry.reject(new WorkerIoError('ABORTED', entry.path, entry.offset, 'WorkerIoClient disposed'));
      }
    }
    this.inflight.clear();
  }

  private pump(): void {
    if (this.disposed) return;
    while (this.inflight.size < this.maxInflight && this.queue.length > 0) {
      const entry = this.queue.shift()!;
      if (entry.settled) continue;
      this.inflight.set(entry.id, entry);
      const req: WorkerIoReadRequest = {
        type: 'read',
        id: entry.id,
        path: entry.path,
        offset: entry.offset,
        length: entry.length,
      };
      this.endpoint.postMessage(req);
    }
  }

  private abortEntry(entry: PendingRead): void {
    if (entry.settled) return;
    entry.settled = true;
    this.cleanupAbort(entry);

    const qIdx = this.queue.indexOf(entry);
    if (qIdx >= 0) {
      this.queue.splice(qIdx, 1);
      entry.reject(new WorkerIoError('ABORTED', entry.path, entry.offset));
      return;
    }

    if (this.inflight.has(entry.id)) {
      // Keep the slot reserved in `this.inflight` until the main thread sends its reply
      // so we never exceed the server's `maxInflight` cap.
      const cancelMsg: WorkerIoCancelRequest = { type: 'readCancel', id: entry.id };
      try {
        this.endpoint.postMessage(cancelMsg);
      } catch {
        // Ignore closed endpoint.
      }
      entry.reject(new WorkerIoError('ABORTED', entry.path, entry.offset));
    }
  }

  private onReply(reply: WorkerIoReadReply): void {
    const entry = this.inflight.get(reply.id);
    if (!entry) return;
    this.inflight.delete(reply.id);
    this.cleanupAbort(entry);

    if (!entry.settled) {
      entry.settled = true;
      if (reply.type === 'readResult') {
        entry.resolve(new Uint8Array(reply.buffer));
      } else {
        entry.reject(new WorkerIoError(reply.code, entry.path, entry.offset));
      }
    }
    this.pump();
  }

  private cleanupAbort(entry: PendingRead): void {
    if (entry.signal && entry.onAbort) {
      entry.signal.removeEventListener('abort', entry.onAbort);
    }
  }
}
