/// <reference lib="webworker" />

import { MovieRuntime } from './movie-runtime.js';
import { loadWa2MovieModule } from './movie-wasm-module.js';
import type { MovieWorkerCommand, MovieWorkerMessage } from './protocol.js';
import { WORKER_IO_MAX_INFLIGHT, WORKER_IO_MAX_READ_BYTES } from './protocol.js';
import { WorkerIoClient } from './worker-io-client.js';

declare const self: DedicatedWorkerGlobalScope;

type ExtendedMovieWorkerCommand = MovieWorkerCommand | { type: 'pullAudio'; targetPtsMs: number };

let activeSessionId: number | null = null;
let generation = 0;

const postRaw = (msg: MovieWorkerMessage, transfer?: Transferable[]): void => {
  if (transfer && transfer.length > 0) {
    self.postMessage(msg, transfer);
  } else {
    self.postMessage(msg);
  }
};

const post = (msg: MovieWorkerMessage, transfer?: Transferable[]): void => {
  // Drop stale session-scoped replies emitted after `close` or a newer `open`.
  if (
    (msg.type === 'videoFrame' ||
      msg.type === 'audioChunk' ||
      msg.type === 'audioPulled' ||
      msg.type === 'eof' ||
      msg.type === 'error') &&
    msg.sessionId !== undefined &&
    msg.sessionId !== activeSessionId
  ) {
    return;
  }
  postRaw(msg, transfer);
};

// All game asset reads flow through the main-thread I/O proxy (zero direct Worker fetch).
const io = new WorkerIoClient(
  (req) => postRaw(req),
  WORKER_IO_MAX_INFLIGHT,
  WORKER_IO_MAX_READ_BYTES,
  (id) => {
    try {
      self.postMessage({ type: 'readCancel', id });
    } catch {
      // Ignore closed worker port.
    }
  },
);
const runtime = new MovieRuntime({
  loadModule: () => loadWa2MovieModule(),
  createReader: (path, fileSize) => io.readerFor(path, fileSize),
  emit: post,
});

// Serialize control commands while letting I/O proxy replies resolve immediately.
let commandChain: Promise<void> = Promise.resolve();

self.onmessage = (ev: MessageEvent<ExtendedMovieWorkerCommand>): void => {
  const cmd = ev.data;
  if (cmd.type === 'readResult' || cmd.type === 'readError') {
    io.handleReply(cmd);
    return;
  }
  if (cmd.type === 'close') {
    generation++;
    activeSessionId = null;
    io.cancelAll();
    runtime.close();
    commandChain = Promise.resolve();
    return;
  }

  const cmdGen = cmd.type === 'open' ? ++generation : generation;
  const cmdSessionId = cmd.type === 'open' ? cmd.id : activeSessionId;
  if (cmd.type === 'open') {
    activeSessionId = cmd.id;
  }

  commandChain = commandChain.then(async () => {
    if (cmdGen !== generation) return;
    try {
      switch (cmd.type) {
        case 'open':
          await runtime.open(cmd.id, cmd.path, cmd.fileSize);
          break;
        case 'pull':
          await runtime.pull(cmd.targetPtsMs, cmd.skipToNextKeyframe);
          break;
        case 'pullAudio': {
          const res = await runtime.pullAudio(cmd.targetPtsMs);
          if (cmdGen === generation && cmdSessionId !== null) {
            post({
              type: 'audioPulled',
              sessionId: cmdSessionId,
              produced: res.produced,
              paused: res.paused,
            });
          }
          break;
        }
        case 'benchmark':
          await runtime.benchmark(cmd.path, cmd.fileSize, cmd.maxFrames);
          break;
      }
    } catch (err: unknown) {
      if (cmdGen !== generation) return;
      const message = err instanceof Error ? err.message : String(err);
      post(
        cmdSessionId !== null
          ? { type: 'error', message, sessionId: cmdSessionId }
          : { type: 'error', message },
      );
    }
  });
};
