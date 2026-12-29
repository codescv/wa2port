import type { MainThreadIoProxyServer, WorkerIoClientHandle } from '../io/io-proxy-server.js';
import { isWorkerIoCancelRequest, isWorkerIoReadRequest, type WorkerIoMessageEndpoint } from '../io/protocol.js';
import type { DecodedRgbaImage } from './codecs.js';
import { ImageDecodeWorkerCore } from './image-decode-core.js';
import type {
  ImageDecodeWorkerCommand,
  ImageDecodeWorkerMessage,
  ImageFormat,
} from './image-decode-protocol.js';

export interface ImageDecodeClientOptions {
  /** Optional main-thread I/O proxy server (required when using `decodeRange`). */
  readonly ioServer?: MainThreadIoProxyServer;
  /** Optional pre-created worker/endpoint (for tests or shared worker injection). */
  readonly endpoint?: WorkerIoMessageEndpoint;
  /** Optional terminate hook when supplying a custom `endpoint`. */
  readonly onDisposeEndpoint?: () => void;
  /** Disable spawning a real Web Worker (runs `ImageDecodeWorkerCore` in-process). */
  readonly inProcess?: boolean;
}

interface PendingJob<T> {
  resolve: (value: T) => void;
  reject: (err: Error) => void;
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
    addEventListener(_t, l) {
      mainListeners.add(l);
    },
    removeEventListener(_t, l) {
      mainListeners.delete(l);
    },
  };
  const workerSide: WorkerIoMessageEndpoint = {
    postMessage(message: unknown) {
      queueMicrotask(() => {
        const ev = { data: message } as MessageEvent<unknown>;
        for (const l of mainListeners) l(ev);
      });
    },
    addEventListener(_t, l) {
      workerListeners.add(l);
    },
    removeEventListener(_t, l) {
      workerListeners.delete(l);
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
 */
export class ImageDecodeClient {
  private readonly endpoint: WorkerIoMessageEndpoint;
  private readonly disposeEndpoint: (() => void) | null;
  private readonly ioHandle: WorkerIoClientHandle | null;
  private readonly pending = new Map<number, PendingJob<unknown>>();
  private readonly listener: (ev: MessageEvent<unknown>) => void;
  private nextId = 1;
  private disposed = false;

  constructor(options: ImageDecodeClientOptions = {}) {
    if (options.endpoint) {
      this.endpoint = options.endpoint;
      this.disposeEndpoint = options.onDisposeEndpoint ?? null;
    } else if (options.inProcess || typeof Worker === 'undefined') {
      const local = createInProcessWorker();
      this.endpoint = local.endpoint;
      this.disposeEndpoint = local.dispose;
    } else {
      const worker = new Worker(new URL('./image-decode-worker.ts', import.meta.url), {
        type: 'module',
      });
      this.endpoint = worker as unknown as WorkerIoMessageEndpoint;
      this.disposeEndpoint = () => worker.terminate();
    }

    this.ioHandle = options.ioServer ? options.ioServer.attach(this.endpoint) : null;
    this.listener = (ev: MessageEvent<unknown>) => this.onMessage(ev.data);
    this.endpoint.addEventListener('message', this.listener);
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
    this.endpoint.removeEventListener('message', this.listener);
    this.ioHandle?.detach();
    for (const [id, job] of this.pending.entries()) {
      try {
        this.endpoint.postMessage({ type: 'cancel', id } satisfies ImageDecodeWorkerCommand);
      } catch {
        // Ignore terminated worker.
      }
      job.reject(new Error('ImageDecodeClient disposed'));
    }
    this.pending.clear();
    this.disposeEndpoint?.();
  }

  private send<T>(id: number, cmd: ImageDecodeWorkerCommand, transfer: Transferable[]): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
      });
      if (transfer.length > 0) {
        this.endpoint.postMessage(cmd, transfer);
      } else {
        this.endpoint.postMessage(cmd);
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
