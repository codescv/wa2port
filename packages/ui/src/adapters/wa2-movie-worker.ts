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
let activeSessionId = 0;
let inBenchmark = false;

interface PullAudioCapableRuntime {
  pullAudio?: (targetPtsMs: number) => Promise<void>;
}

const post = (msg: MovieWorkerMessage, transfer?: Transferable[]): void => {
  // Always let I/O proxy requests and benchmark results pass immediately.
  if (msg.type === 'read' || msg.type === 'benchmarkResult') {
    if (transfer && transfer.length > 0) {
      self.postMessage(msg, transfer);
    } else {
      self.postMessage(msg);
    }
    return;
  }
  // Allow errors raised during pre-open AUTO benchmark to reach the controller.
  if (msg.type === 'error' && inBenchmark && activeSessionId === 0) {
    self.postMessage(msg);
    return;
  }
  // Drop stale session replies emitted after `close`.
  if (activeSessionId === 0) return;
  const tagged = { ...msg, sessionId: activeSessionId };
  if (transfer && transfer.length > 0) {
    self.postMessage(tagged, transfer);
  } else {
    self.postMessage(tagged);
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

self.onmessage = (
  ev: MessageEvent<MovieWorkerCommand | { type: string; buffer?: ArrayBuffer; targetPtsMs?: number }>,
): void => {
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
    activeSessionId = 0;
    inBenchmark = false;
    io.cancelAll();
    runtime.close();
    commandChain = Promise.resolve();
    return;
  }
  if (cmd.type === 'open') {
    activeSessionId = cmd.id;
  }
  const cmdSession = activeSessionId;
  const rawType = raw.type;
  commandChain = commandChain.then(async () => {
    if (rawType !== 'benchmark' && cmdSession !== activeSessionId) return;
    try {
      if (rawType === 'pullAudio') {
        const rawTarget = (raw as { targetPtsMs?: unknown }).targetPtsMs;
        const targetPtsMs = typeof rawTarget === 'number' ? rawTarget : 0;
        const maybeAudio = runtime as unknown as PullAudioCapableRuntime;
        if (typeof maybeAudio.pullAudio === 'function') {
          await maybeAudio.pullAudio(targetPtsMs);
          if (cmdSession === activeSessionId && activeSessionId !== 0) {
            self.postMessage({ type: 'audioPulled', sessionId: activeSessionId });
          }
        } else {
          await runtime.pull(targetPtsMs, false);
        }
        return;
      }
      switch (cmd.type) {
        case 'open':
          await runtime.open(cmd.id, cmd.path, cmd.fileSize);
          break;
        case 'pull':
          await runtime.pull(cmd.targetPtsMs, cmd.skipToNextKeyframe);
          break;
        case 'benchmark':
          inBenchmark = true;
          try {
            await runtime.benchmark(cmd.path, cmd.fileSize, cmd.maxFrames);
          } finally {
            inBenchmark = false;
          }
          break;
      }
    } catch (err: unknown) {
      if (rawType !== 'benchmark' && cmdSession !== activeSessionId) return;
      const message = err instanceof Error ? err.message : String(err);
      post({ type: 'error', message });
    }
  });
};
