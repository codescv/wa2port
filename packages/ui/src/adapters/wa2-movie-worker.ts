/// <reference lib="webworker" />

import {
  MovieRuntime,
  WorkerIoClient,
  loadWa2MovieModule,
  type MovieWorkerCommand,
  type MovieWorkerMessage,
} from '@wa2port/movie-wasm';
import wa2MovieJsUrl from '@wa2port/movie-wasm/dist/wa2movie.js?url';
import wa2MovieWasmUrl from '@wa2port/movie-wasm/dist/wa2movie.wasm?url';

declare const self: DedicatedWorkerGlobalScope;

function resolveWorkerUrl(rawUrl: string): string {
  try {
    return new URL(rawUrl, self.location.href).href;
  } catch {
    return rawUrl;
  }
}

let preloadedWasmBinary: ArrayBuffer | null = null;
let resolveWasmInit: (() => void) | null = null;
let wasmInitPromise: Promise<void> | null = null;

const post = (msg: MovieWorkerMessage, transfer?: Transferable[]): void => {
  if (transfer && transfer.length > 0) {
    self.postMessage(msg, transfer);
  } else {
    self.postMessage(msg);
  }
};

// All game asset reads flow through the main-thread I/O proxy (zero direct Worker fetch).
const io = new WorkerIoClient((req) => post(req));
const runtime = new MovieRuntime({
  loadModule: async () => {
    if (wasmInitPromise) {
      await wasmInitPromise;
    }
    const jsUrl = resolveWorkerUrl(wa2MovieJsUrl);
    const wasmUrl = resolveWorkerUrl(wa2MovieWasmUrl);
    return loadWa2MovieModule(
      preloadedWasmBinary ? { jsUrl, wasmUrl, wasmBinary: preloadedWasmBinary } : { jsUrl, wasmUrl },
    );
  },
  createReader: (path, fileSize) => io.readerFor(path, fileSize),
  emit: post,
});

// Serialize control commands while letting I/O proxy replies resolve immediately.
let commandChain: Promise<void> = Promise.resolve();

self.onmessage = (ev: MessageEvent<MovieWorkerCommand | { type: string; buffer?: ArrayBuffer }>): void => {
  const raw = ev.data;
  if (typeof raw !== 'object' || raw === null) return;
  if (raw.type === 'wasmInitPending') {
    if (!wasmInitPromise) {
      wasmInitPromise = new Promise<void>((resolve) => {
        resolveWasmInit = resolve;
      });
    }
    return;
  }
  if (raw.type === 'wasmBinary' && 'buffer' in raw && raw.buffer instanceof ArrayBuffer) {
    preloadedWasmBinary = raw.buffer;
    if (resolveWasmInit) {
      resolveWasmInit();
      resolveWasmInit = null;
    }
    return;
  }

  const cmd = raw as MovieWorkerCommand;
  if (cmd.type === 'readResult' || cmd.type === 'readError') {
    io.handleReply(cmd);
    return;
  }
  if (cmd.type === 'close') {
    io.cancelAll();
    runtime.close();
    commandChain = Promise.resolve();
    return;
  }
  commandChain = commandChain.then(async () => {
    try {
      switch (cmd.type) {
        case 'open':
          await runtime.open(cmd.id, cmd.path, cmd.fileSize);
          break;
        case 'pull':
          await runtime.pull(cmd.targetPtsMs, cmd.skipToNextKeyframe);
          break;
        case 'benchmark':
          await runtime.benchmark(cmd.path, cmd.fileSize, cmd.maxFrames);
          break;
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      post({ type: 'error', message });
    }
  });
};
