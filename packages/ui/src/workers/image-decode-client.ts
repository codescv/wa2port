import type { MainThreadIoProxyServer, WorkerIoClientHandle } from '../io/io-proxy-server.js';
import { isWorkerIoCancelRequest, isWorkerIoReadRequest, type WorkerIoMessageEndpoint } from '../io/protocol.js';
import type { DecodedRgbaImage } from './codecs.js';
import { ImageDecodeWorkerCore } from './image-decode-core.js';
import type {
  ImageDecodeWorkerCommand,
  ImageDecodeWorkerMessage,
  ImageFormat,
} from './image-decode-protocol.js';

/** Default per-job decode timeout (ms). */
export const DEFAULT_IMAGE_DECODE_TIMEOUT_MS = 15_000;
const MAX_EAGER_RECREATES = 3;

export interface ImageDecodeClientOptions {
  /** Optional main-thread I/O proxy server (required when using `decodeRange`). */
  readonly ioServer?: MainThreadIoProxyServer;
  /** Optional pre-created worker/endpoint (for tests or shared worker injection). */
  readonly endpoint?: WorkerIoMessageEndpoint;
  /** Optional terminate hook when supplying a custom `endpoint`. */
  readonly onDisposeEndpoint?: () => void;
  /** Optional factory used to create and recreate the worker after `error`/`messageerror`. */
  readonly endpointFactory?: () => {
    readonly endpoint: WorkerIoMessageEndpoint;
    readonly dispose?: () => void;
  };
  /** Disable spawning a real Web Worker (runs `ImageDecodeWorkerCore` in-process). */
  readonly inProcess?: boolean;
  /** Per-job timeout in ms (`0` disables timeouts). Defaults to 15,000 ms. */
  readonly jobTimeoutMs?: number;
}

interface PendingJob<T> {
  resolve: (value: T) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout> | null;
}

interface ErrorListenableEndpoint extends WorkerIoMessageEndpoint {
  addEventListener(type: 'message', listener: (ev: MessageEvent<unknown>) => void): void;
  addEventListener(type: 'error' | 'messageerror', listener: (ev: Event) => void): void;
  removeEventListener(type: 'message', listener: (ev: MessageEvent<unknown>) => void): void;
  removeEventListener(type: 'error' | 'messageerror', listener: (ev: Event) => void): void;
}

function cloneToArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function createInProcessWorker(): {
  endpoint: WorkerIoMessageEndpoint;
  dispose: () => void;
} {
  const mainListeners = new Set<(ev: MessageEvent<unknown>) => void>();
  const workerListeners = new Set<(ev: MessageEvent<unknown>) => void>();
  const mainSide: WorkerIoMessageEndpoint = {
    postMessage(message: unknown) {
      queueMicrotask(() => {
        const ev = { data: message } as MessageEvent<unknown>;
        for (const l of workerListeners) l(ev);
      });
    },
    addEventListener(type, l) {
      if (type === 'message') mainListeners.add(l);
    },
    removeEventListener(type, l) {
      if (type === 'message') mainListeners.delete(l);
    },
  };
  const workerSide: WorkerIoMessageEndpoint = {
    postMessage(message: unknown) {
      queueMicrotask(() => {
        const ev = { data: message } as MessageEvent<unknown>;
        for (const l of mainListeners) l(ev);
      });
    },
    addEventListener(type, l) {
      if (type === 'message') workerListeners.add(l);
    },
    removeEventListener(type, l) {
      if (type === 'message') workerListeners.delete(l);
    },
  };
  const core = new ImageDecodeWorkerCore(workerSide);
  return {
    endpoint: mainSide,
    dispose: () => core.dispose(),
  };
}

/**
 * Main-thread client managing the dedicated image-decode worker.
 * Returns `Uint8Array` (`ArrayBufferView`) backed by transferred `ArrayBuffer`s.
 *
 * Listens for `error` and `messageerror` events on the worker, rejects all
 * pending jobs, recreates the worker cleanly (when backed by a worker/factory),
 * and enforces per-job timeouts so callers never hang on a dead/wedged worker.
 */
export class ImageDecodeClient {
  private readonly ioServer: MainThreadIoProxyServer | undefined;
  private readonly jobTimeoutMs: number;
  private readonly factory: (() => { readonly endpoint: WorkerIoMessageEndpoint; readonly dispose?: () => void }) | null;
  private endpoint: WorkerIoMessageEndpoint | null = null;
  private disposeEndpoint: (() => void) | null = null;
  private ioHandle: WorkerIoClientHandle | null = null;
  private readonly pending = new Map<number, PendingJob<unknown>>();
  private readonly messageListener: (ev: MessageEvent<unknown>) => void;
  private readonly errorListener: (ev: Event) => void;
  private readonly messageErrorListener: (ev: Event) => void;
  private nextId = 1;
  private consecutiveCrashes = 0;
  private disposed = false;

  constructor(options: ImageDecodeClientOptions = {}) {
    this.ioServer = options.ioServer;
    this.jobTimeoutMs =
      options.jobTimeoutMs !== undefined
        ? Math.max(0, options.jobTimeoutMs)
        : DEFAULT_IMAGE_DECODE_TIMEOUT_MS;

    this.messageListener = (ev: MessageEvent<unknown>) => this.onMessage(ev.data);
    this.errorListener = (ev: Event) => {
      // Guard against simple mock endpoints whose `addEventListener(_t, l)` ignores event type.
      if (ev && typeof ev === 'object' && 'type' in ev && ev.type !== 'error') return;
      if (ev && typeof ev === 'object' && !('type' in ev) && 'data' in ev) return;
      const msg =
        ev && typeof ev === 'object' && 'message' in ev && typeof (ev as ErrorEvent).message === 'string'
          ? (ev as ErrorEvent).message
          : 'worker error';
      this.handleWorkerFailure(`Image decode worker crashed: ${msg || 'worker error'}`);
    };
    this.messageErrorListener = (ev: Event) => {
      if (ev && typeof ev === 'object' && 'type' in ev && ev.type !== 'messageerror') return;
      if (ev && typeof ev === 'object' && !('type' in ev) && 'data' in ev) return;
      this.handleWorkerFailure('Image decode worker messageerror (deserialization failed)');
    };

    if (options.endpointFactory) {
      this.factory = options.endpointFactory;
      this.mountFromFactory();
    } else if (options.endpoint) {
      this.factory = null;
      this.mountEndpoint(options.endpoint, options.onDisposeEndpoint ?? null);
    } else if (options.inProcess || typeof Worker === 'undefined') {
      this.factory = () => createInProcessWorker();
      this.mountFromFactory();
    } else {
      this.factory = () => {
        const worker = new Worker(new URL('./image-decode-worker.ts', import.meta.url), {
          type: 'module',
        });
        return {
          endpoint: worker as unknown as WorkerIoMessageEndpoint,
          dispose: () => worker.terminate(),
        };
      };
      this.mountFromFactory();
    }
  }

  private mountFromFactory(): void {
    if (!this.factory || this.disposed) return;
    const created = this.factory();
    this.mountEndpoint(created.endpoint, created.dispose ?? null);
  }

  private mountEndpoint(endpoint: WorkerIoMessageEndpoint, dispose: (() => void) | null): void {
    this.endpoint = endpoint;
    this.disposeEndpoint = dispose;
    this.ioHandle = this.ioServer ? this.ioServer.attach(endpoint) : null;
    const ep = endpoint as ErrorListenableEndpoint;
    ep.addEventListener('message', this.messageListener);
    ep.addEventListener('error', this.errorListener);
    ep.addEventListener('messageerror', this.messageErrorListener);
  }

  private unmountEndpoint(): void {
    const ep = this.endpoint as ErrorListenableEndpoint | null;
    if (ep) {
      ep.removeEventListener('message', this.messageListener);
      ep.removeEventListener('error', this.errorListener);
      ep.removeEventListener('messageerror', this.messageErrorListener);
    }
    this.ioHandle?.detach();
    this.ioHandle = null;
    const dispose = this.disposeEndpoint;
    this.endpoint = null;
    this.disposeEndpoint = null;
    try {
      dispose?.();
    } catch {
      // Ignore termination failures on an already-crashed worker.
    }
  }

  private handleWorkerFailure(reason: string): void {
    if (this.disposed) return;
    const hadEndpoint = this.endpoint !== null;
    const err = new Error(reason);
    const jobs = Array.from(this.pending.values());
    this.pending.clear();
    for (const job of jobs) {
      if (job.timer !== null) clearTimeout(job.timer);
      job.reject(err);
    }
    if (!this.factory) {
      // Single externally supplied endpoint cannot be recreated; leave mounted if still usable.
      return;
    }
    if (hadEndpoint) {
      this.unmountEndpoint();
      this.consecutiveCrashes++;
      // Recreate eagerly up to MAX_EAGER_RECREATES; thereafter recreate lazily on next request
      // to avoid a tight crash loop if the worker script itself is permanently broken.
      if (this.consecutiveCrashes <= MAX_EAGER_RECREATES) {
        try {
          this.mountFromFactory();
        } catch {
          // Next decode call will retry mounting and report the failure cleanly.
        }
      }
    }
  }

  private ensureEndpoint(): WorkerIoMessageEndpoint {
    if (this.disposed) {
      throw new Error('ImageDecodeClient is disposed');
    }
    if (!this.endpoint) {
      if (!this.factory) {
        throw new Error('ImageDecodeClient endpoint is unavailable');
      }
      this.mountFromFactory();
    }
    return this.endpoint!;
  }

  decodeBytes(
    format: ImageFormat,
    bytes: Uint8Array,
    options: { readonly luts?: readonly Uint8Array[]; readonly premultiply?: boolean; readonly transferInput?: boolean } = {},
  ): Promise<DecodedRgbaImage> {
    if (this.disposed) return Promise.reject(new Error('ImageDecodeClient is disposed'));
    const id = this.nextId++;
    const canTransfer =
      options.transferInput === true &&
      bytes.buffer instanceof ArrayBuffer &&
      bytes.byteOffset === 0 &&
      bytes.byteLength === bytes.buffer.byteLength;
    const buffer = canTransfer ? bytes.buffer : cloneToArrayBuffer(bytes);
    const transfer: Transferable[] = [buffer];
    const lutBufs = options.luts?.map((l) => {
      const b = cloneToArrayBuffer(l);
      transfer.push(b);
      return b;
    });
    const cmd: ImageDecodeWorkerCommand =
      lutBufs !== undefined
        ? { type: 'decodeBytes', id, format, buffer, luts: lutBufs, premultiply: options.premultiply ?? true }
        : { type: 'decodeBytes', id, format, buffer, premultiply: options.premultiply ?? true };
    return this.send<DecodedRgbaImage>(id, cmd, transfer);
  }

  decodeRange(
    format: ImageFormat,
    path: string,
    offset: number,
    length: number,
    options: { readonly luts?: readonly Uint8Array[]; readonly premultiply?: boolean } = {},
  ): Promise<DecodedRgbaImage> {
    if (this.disposed) return Promise.reject(new Error('ImageDecodeClient is disposed'));
    const id = this.nextId++;
    const transfer: Transferable[] = [];
    const lutBufs = options.luts?.map((l) => {
      const b = cloneToArrayBuffer(l);
      transfer.push(b);
      return b;
    });
    const cmd: ImageDecodeWorkerCommand =
      lutBufs !== undefined
        ? { type: 'decodeRange', id, format, path, offset, length, luts: lutBufs, premultiply: options.premultiply ?? true }
        : { type: 'decodeRange', id, format, path, offset, length, premultiply: options.premultiply ?? true };
    return this.send<DecodedRgbaImage>(id, cmd, transfer);
  }

  decodeIndexedAlpha8(
    bytes: Uint8Array,
  ): Promise<{ width: number; height: number; alpha: Uint8Array }> {
    if (this.disposed) return Promise.reject(new Error('ImageDecodeClient is disposed'));
    const id = this.nextId++;
    const buffer = cloneToArrayBuffer(bytes);
    return this.send(id, { type: 'decodeIndexedBytes', id, buffer, toAlpha8: true }, [buffer]);
  }

  parseLut(name: string, bytes: Uint8Array): Promise<Uint8Array> {
    if (this.disposed) return Promise.reject(new Error('ImageDecodeClient is disposed'));
    const id = this.nextId++;
    const buffer = cloneToArrayBuffer(bytes);
    return this.send(id, { type: 'parseLut', id, name, buffer }, [buffer]);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const [id, job] of this.pending.entries()) {
      if (job.timer !== null) clearTimeout(job.timer);
      try {
        this.endpoint?.postMessage({ type: 'cancel', id } satisfies ImageDecodeWorkerCommand);
      } catch {
        // Ignore terminated worker.
      }
      job.reject(new Error('ImageDecodeClient disposed'));
    }
    this.pending.clear();
    this.unmountEndpoint();
  }

  private send<T>(id: number, cmd: ImageDecodeWorkerCommand, transfer: Transferable[]): Promise<T> {
    let endpoint: WorkerIoMessageEndpoint;
    try {
      endpoint = this.ensureEndpoint();
    } catch (err: unknown) {
      return Promise.reject(err instanceof Error ? err : new Error(String(err)));
    }
    return new Promise<T>((resolve, reject) => {
      const timer =
        this.jobTimeoutMs > 0
          ? setTimeout(() => {
              const entry = this.pending.get(id);
              if (!entry) return;
              this.pending.delete(id);
              try {
                this.endpoint?.postMessage({ type: 'cancel', id } satisfies ImageDecodeWorkerCommand);
              } catch {
                // Ignore terminated worker.
              }
              entry.reject(new Error(`Image decode job ${id} timed out after ${this.jobTimeoutMs}ms`));
            }, this.jobTimeoutMs)
          : null;
      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        timer,
      });
      try {
        if (transfer.length > 0) {
          endpoint.postMessage(cmd, transfer);
        } else {
          endpoint.postMessage(cmd);
        }
      } catch (err: unknown) {
        const entry = this.pending.get(id);
        if (entry) {
          this.pending.delete(id);
          if (entry.timer !== null) clearTimeout(entry.timer);
        }
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  private onMessage(raw: unknown): void {
    if (this.disposed) return;
    if (isWorkerIoReadRequest(raw) || isWorkerIoCancelRequest(raw)) return;
    if (typeof raw !== 'object' || raw === null) return;
    const msg = raw as ImageDecodeWorkerMessage;
    if (!('id' in msg) || typeof msg.id !== 'number') return;
    const job = this.pending.get(msg.id);
    if (!job) return;
    this.pending.delete(msg.id);
    if (job.timer !== null) clearTimeout(job.timer);
    this.consecutiveCrashes = 0;

    switch (msg.type) {
      case 'decoded':
        job.resolve({
          width: msg.width,
          height: msg.height,
          hasAlpha: msg.hasAlpha,
          premultiplied: msg.premultiplied,
          data: msg.pixels,
        } satisfies DecodedRgbaImage);
        break;
      case 'decodedIndexed':
        job.resolve({
          width: msg.width,
          height: msg.height,
          alpha: msg.indices,
        });
        break;
      case 'lutParsed':
        job.resolve(msg.rgbaStrip);
        break;
      case 'error':
        job.reject(new Error(msg.message));
        break;
      default:
        break;
    }
  }
}
