/**
 * Shared main-thread I/O proxy wire protocol used by all WA2Port workers
 * (image decode, audio decode, movie demux/decode).
 *
 * Workers never call `fetch()` or read files directly. Every byte range read
 * travels through the main-thread `ResourceSource` with strict per-worker bounds.
 *
 * Mirrors `docs/capacitor/MIGRATION_PLAN.md` §(c.5) so it aligns verbatim with
 * `@wa2port/movie-wasm/src/protocol.ts` once updated.
 */

import type {
  WorkerIoErrorCode,
  WorkerIoReadReply,
  WorkerIoReadRequest,
} from '@wa2port/movie-wasm';

export {
  WORKER_IO_MAX_INFLIGHT,
  WORKER_IO_MAX_READ_BYTES,
  type WorkerIoErrorCode,
  type WorkerIoReadReply,
  type WorkerIoReadRequest,
} from '@wa2port/movie-wasm';

/** Default streaming prefetch chunk size for BGM/SE audio streams (64 KiB). */
export const BGM_PREFETCH_CHUNK_BYTES = 64 * 1024;

/** Default streaming prefetch chunk size for movie ASF streams (256 KiB). */
export const MOVIE_PREFETCH_CHUNK_BYTES = 256 * 1024;

/** Worker -> Main Thread: advisory cancellation for an in-flight read request. */
export interface WorkerIoCancelRequest {
  readonly type: 'readCancel';
  readonly id: number;
}

export type WorkerIoToMainMessage = WorkerIoReadRequest | WorkerIoCancelRequest;

/** Minimal message-passing endpoint compatible with `Worker`, `MessagePort`, and worker `self`. */
export interface WorkerIoMessageEndpoint {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  addEventListener(type: 'message', listener: (ev: MessageEvent<unknown>) => void): void;
  removeEventListener(type: 'message', listener: (ev: MessageEvent<unknown>) => void): void;
}

export function isWorkerIoReadRequest(msg: unknown): msg is WorkerIoReadRequest {
  if (typeof msg !== 'object' || msg === null) return false;
  const m = msg as Record<string, unknown>;
  return (
    m.type === 'read' &&
    typeof m.id === 'number' &&
    typeof m.path === 'string' &&
    typeof m.offset === 'number' &&
    typeof m.length === 'number'
  );
}

export function isWorkerIoCancelRequest(msg: unknown): msg is WorkerIoCancelRequest {
  if (typeof msg !== 'object' || msg === null) return false;
  const m = msg as Record<string, unknown>;
  return m.type === 'readCancel' && typeof m.id === 'number';
}

export function isWorkerIoReadReply(msg: unknown): msg is WorkerIoReadReply {
  if (typeof msg !== 'object' || msg === null) return false;
  const m = msg as Record<string, unknown>;
  if (m.type === 'readResult') {
    return typeof m.id === 'number' && m.buffer instanceof ArrayBuffer;
  }
  if (m.type === 'readError') {
    return typeof m.id === 'number' && typeof m.code === 'string';
  }
  return false;
}
